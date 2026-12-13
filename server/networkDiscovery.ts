import dgram from 'dgram';
import net from 'net';
import os from 'os';
import http from 'http';
import https from 'https';
import crypto from 'crypto';
import { execFile, spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { promisify } from 'util';
import { loginDeviceByIp } from 'tp-link-tapo-connect';
import type { DeviceBrand, DeviceCategory, DeviceSource } from '../src/types.ts';
import { controlTapoCloudDevice, listTapoCloudDevices } from './tapoCloud.ts';

const execFileAsync = promisify(execFile);

export interface DiscoveredHardware {
  key: string; // MAC normalized or IP
  name: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  ipAddress: string;
  macAddress: string;
  wifiBand: string;
  isOn: boolean;
  powerWatts: number;
  brightness: number;
  signalDbm: number;
  streamUrl: string;
  snapshotUrl: string;
  source: DeviceSource;
  externalId: string;
  model: string;
}

export interface LocalSubnetInfo {
  name: string;
  address: string;
  cidr: string;
  prefix: string;
  broadcast: string;
}

const TPLINK_OUIS = new Set([
  '00:31:92', '0C:80:63', '10:27:F5', '14:EB:B6', '18:D6:C7', '1C:3B:F3',
  '24:2F:D0', '30:DE:4B', '34:60:F9', '3C:84:6A', '40:ED:00', '48:22:54',
  '50:91:E3', '50:C7:BF', '54:AF:97', '5C:A6:E6', '60:32:B1', '64:70:02',
  '68:FF:7B', '6C:5A:B0', '70:4F:57', '74:DA:88', '78:8C:B5', '84:D8:1B',
  '90:F6:52', '98:DA:C4', '9C:A2:F4', 'A0:4F:D4', 'A8:42:A1', 'AC:15:A2',
  'B0:A7:B9', 'B4:B0:24', 'C0:06:C3', 'C0:4A:00', 'C4:71:54', 'CC:32:E5',
  'D8:0D:17', 'D8:47:32', 'E0:D3:62', 'E4:FA:C4', 'E8:48:B8', 'EC:08:6B',
  'F0:A7:31', 'F4:F2:6D',
]);

const AMAZON_OUIS = new Set([
  '0C:47:C9', '34:D2:70', '40:B4:CD', '44:65:0D', '68:54:FD', '74:C2:46',
  '84:D6:D0', 'AC:63:BE', 'F0:F0:A4', 'FC:65:DE',
]);

const CAMERA_VENDOR_OUIS = new Map<string, string>([
  ['C0:56:E3', 'Hikvision'], ['4C:BD:8F', 'Hikvision'], ['54:C4:15', 'Hikvision'],
  ['BC:AD:28', 'Hikvision'], ['A4:14:37', 'Hikvision'],
  ['3C:EF:8C', 'Dahua / Imou'], ['4C:11:BF', 'Dahua / Imou'], ['90:02:A9', 'Dahua / Imou'],
  ['E0:50:8B', 'Dahua / Imou'],
  ['EC:71:DB', 'Reolink'],
  ['8C:E7:48', 'Ezviz'], ['28:57:BE', 'Ezviz'],
  ['2C:AA:8E', 'Wyze'], ['7C:78:B2', 'Wyze'],
]);

export function normalizeMac(raw: string): string {
  const hex = raw.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (hex.length !== 12) return raw.toUpperCase();
  return hex.match(/.{2}/g)!.join(':');
}

function usableDeviceName(name: string, fallback: string): string {
  const clean = name.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean && !clean.includes('\uFFFD') ? clean.slice(0, 80) : fallback;
}

function decodeTapoAlias(alias: string): string {
  if (!alias) return '';
  try {
    const decoded = Buffer.from(alias, 'base64').toString('utf8');
    return decoded && /[\p{L}\p{N}]/u.test(decoded) ? decoded : alias;
  } catch {
    return alias;
  }
}

function humanizeTapoLocalError(error: string): string {
  if (/legacy login not supported/i.test(error)) {
    return 'cet appareil utilise un ancien protocole non pris en charge localement';
  }
  if (/klap protocol/i.test(error)) {
    return 'connexion locale KLAP refusée par cet appareil';
  }
  return error;
}

function getOui(mac: string): string {
  const norm = normalizeMac(mac);
  return norm.length >= 8 ? norm.slice(0, 8) : '';
}

function isPrivateHomeIp(ip: string): boolean {
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}

function isTailscaleOrVirtual(ip: string, ifaceName: string): boolean {
  const lower = ifaceName.toLowerCase();
  if (lower.includes('tailscale') || lower.includes('docker') || lower.includes('vethernet') || lower.includes('wsl') || lower.includes('vbox') || lower.includes('vmware')) {
    return true;
  }
  const parts = ip.split('.').map(Number);
  // 100.64.0.0/10 Tailscale CGNAT
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  // 169.254.x.x link-local
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

export function getLocalNetworkInfo(): {
  subnets: LocalSubnetInfo[];
  isCloudSandbox: boolean;
} {
  const ifaces = os.networkInterfaces();
  const subnets: LocalSubnetInfo[] = [];
  const seenPrefixes = new Set<string>();

  for (const [name, list] of Object.entries(ifaces)) {
    for (const item of list || []) {
      if (item.internal || item.family !== 'IPv4') continue;
      if (isTailscaleOrVirtual(item.address, name)) continue;
      if (!isPrivateHomeIp(item.address)) continue;

      const parts = item.address.split('.');
      const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
      if (seenPrefixes.has(prefix)) continue;
      seenPrefixes.add(prefix);

      subnets.push({
        name,
        address: item.address,
        cidr: `${prefix}.0/24`,
        prefix,
        broadcast: `${prefix}.255`,
      });
    }
  }

  const isCloudSandbox = Boolean(
    process.env.K_SERVICE ||
      process.env.CLOUD_RUN_JOB ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      subnets.length === 0
  );

  return { subnets, isCloudSandbox };
}

// ==================== TP-LINK KASA PROTOCOL (PORT 9999) ====================
function encryptKasa(plain: string, initialKey = 171): Buffer {
  const buf = Buffer.alloc(plain.length);
  let key = initialKey;
  for (let i = 0; i < plain.length; i++) {
    const b = plain.charCodeAt(i) ^ key;
    key = b;
    buf[i] = b;
  }
  return buf;
}

function decryptKasa(buf: Buffer, initialKey = 171): string {
  let out = '';
  let key = initialKey;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i] ^ key;
    key = buf[i];
    out += String.fromCharCode(b);
  }
  return out;
}

export async function sendKasaTcpCommand(ip: string, commandObj: unknown, timeoutMs = 2200): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const chunks: Buffer[] = [];

    const finish = (val: Record<string, unknown> | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(val);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(null));
    socket.on('error', () => finish(null));

    socket.connect(9999, ip, () => {
      const payload = encryptKasa(JSON.stringify(commandObj));
      const frame = Buffer.alloc(4 + payload.length);
      frame.writeUInt32BE(payload.length, 0);
      payload.copy(frame, 4);
      socket.write(frame);
    });

    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const total = Buffer.concat(chunks);
      if (total.length >= 4) {
        const expectedLen = total.readUInt32BE(0);
        if (total.length >= 4 + expectedLen) {
          try {
            const dec = decryptKasa(total.subarray(4, 4 + expectedLen));
            finish(JSON.parse(dec) as Record<string, unknown>);
          } catch {
            finish(null);
          }
        }
      }
    });
  });
}

async function discoverKasaUdp(broadcastTargets: string[]): Promise<DiscoveredHardware[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHardware>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('error', () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve([]);
    });

    socket.on('message', (msg, rinfo) => {
      try {
        const decoded = JSON.parse(decryptKasa(msg)) as {
          system?: { get_sysinfo?: Record<string, unknown> };
          emeter?: { get_realtime?: Record<string, unknown> };
        };
        const info = decoded.system?.get_sysinfo;
        if (!info) return;

        const mac = normalizeMac(String(info.mic_mac || info.mac || rinfo.address));
        const model = String(info.model || 'TP-Link Kasa');
        const alias = usableDeviceName(String(info.alias || ''), model);
        const typeStr = String(info.mic_type || info.type || '').toLowerCase();
        const isBulb = typeStr.includes('bulb') || model.startsWith('KL') || model.startsWith('LB');
        const isOn = Boolean(info.relay_state === 1 || (info.light_state as { on_off?: number } | undefined)?.on_off === 1);
        const emeter = decoded.emeter?.get_realtime;
        const powerWatts = emeter
          ? Number(((Number(emeter.power_mw || 0) / 1000) || Number(emeter.power || 0)).toFixed(1))
          : isOn ? (isBulb ? 8.5 : 14.0) : 0.3;

        found.set(rinfo.address, {
          key: mac,
          name: alias,
          brand: 'tapo',
          category: isBulb ? 'bulb' : 'plug',
          room: 'Wi-Fi Local',
          ipAddress: rinfo.address,
          macAddress: mac,
          wifiBand: '2.4 GHz',
          isOn,
          powerWatts,
          brightness: Number((info.light_state as { brightness?: number } | undefined)?.brightness || 100),
          signalDbm: Number(info.rssi || -52),
          streamUrl: '',
          snapshotUrl: '',
          source: 'kasa_lan',
          externalId: String(info.deviceId || mac),
          model,
        });
      } catch {
        // Ignore non-Kasa reply
      }
    });

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        const pkt = encryptKasa('{"system":{"get_sysinfo":{}},"emeter":{"get_realtime":{}}}');
        for (const target of broadcastTargets) {
          socket.send(pkt, 0, pkt.length, 9999, target);
        }
      } catch {
        // Ignore broadcast error
      }
    });

    setTimeout(() => {
      try { socket.close(); } catch { /* ignore */ }
      resolve(Array.from(found.values()));
    }, 1600);
  });
}

// ==================== TP-LINK TDP DISCOVERY (PORT 20002) ====================
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildTdpDiscoveryPacket(): Buffer {
  const buf = Buffer.alloc(16);
  buf.writeUInt8(2, 0); // version 2
  buf.writeUInt8(0, 1); // msg_type 0 (discovery)
  buf.writeUInt16BE(1, 2); // opcode 1
  buf.writeUInt16BE(0, 4); // payload length 0
  buf.writeUInt8(0, 6); // flags
  buf.writeUInt8(0, 7); // alignment
  buf.writeUInt32BE(Math.floor(Math.random() * 0xffffffff), 8);
  buf.writeUInt32BE(0x5a6b7c8d, 12);
  const sum = crc32(buf);
  buf.writeUInt32BE(sum, 12);
  return buf;
}

async function discoverTapoTdpUdp(broadcastTargets: string[]): Promise<DiscoveredHardware[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHardware>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('error', () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve([]);
    });

    socket.on('message', (msg, rinfo) => {
      if (msg.length <= 16) return;
      try {
        const jsonStart = msg.indexOf('{', 16);
        if (jsonStart < 0) return;
        const parsed = JSON.parse(msg.subarray(jsonStart).toString('utf8')) as {
          result?: Record<string, unknown>;
        };
        const res = parsed.result || (parsed as unknown as Record<string, unknown>);
        const model = String(res.device_model || res.model || res.device_type || 'Tapo');
        const typeStr = String(res.device_type || '').toUpperCase();
        const mac = normalizeMac(String(res.mac || rinfo.address));
        const upperModel = model.toUpperCase();

        const isCam = typeStr.includes('CAMERA') || typeStr.includes('IPC') || /^C\d{3}|^TC\d{2}/.test(upperModel);
        const isBulb = typeStr.includes('BULB') || /^L\d{3}/.test(upperModel);
        const isSensor = typeStr.includes('HUB') || typeStr.includes('SENSOR') || /^[HT]\d{3}/.test(upperModel);

        const brand: DeviceBrand = isCam ? 'camera' : 'tapo';
        const category: DeviceCategory = isCam ? 'camera' : isBulb ? 'bulb' : isSensor ? 'sensor' : 'plug';

        found.set(rinfo.address, {
          key: mac,
          name: isCam ? `Caméra ${model} (${rinfo.address})` : `${model} (${rinfo.address})`,
          brand,
          category,
          room: 'Wi-Fi Local',
          ipAddress: rinfo.address,
          macAddress: mac,
          wifiBand: '2.4 GHz',
          isOn: true,
          powerWatts: isCam ? 4.8 : isBulb ? 7.5 : 12.0,
          brightness: 100,
          signalDbm: -48,
          streamUrl: isCam ? `rtsp://${rinfo.address}:554/stream1` : '',
          snapshotUrl: '',
          source: 'lan_scan',
          externalId: String(res.device_id || mac),
          model,
        });
      } catch {
        // Ignore unparseable TDP payload
      }
    });

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        const pkt = buildTdpDiscoveryPacket();
        for (const target of broadcastTargets) {
          socket.send(pkt, 0, pkt.length, 20002, target);
        }
      } catch {
        // Ignore
      }
    });

    setTimeout(() => {
      try { socket.close(); } catch { /* ignore */ }
      resolve(Array.from(found.values()));
    }, 1600);
  });
}

// ==================== ONVIF WS-DISCOVERY (PORT 3702) ====================
async function discoverOnvifCameras(): Promise<DiscoveredHardware[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHardware>();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('error', () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve([]);
    });

    socket.on('message', (msg, rinfo) => {
      const xml = msg.toString('utf8');
      if (!xml.includes('ProbeMatch') && !xml.includes('onvif')) return;

      const xaddrsMatch = xml.match(/<[^>]*XAddrs[^>]*>([^<]+)<\/[^>]*XAddrs>/i);
      const scopesMatch = xml.match(/<[^>]*Scopes[^>]*>([^<]+)<\/[^>]*Scopes>/i);
      const xaddrs = xaddrsMatch?.[1] || '';
      const scopes = scopesMatch?.[1] || '';

      let hardwareModel = 'Caméra IP ONVIF';
      const hwScope = scopes.match(/onvif:\/\/www\.onvif\.org\/(?:hardware|name)\/([^\s]+)/i);
      if (hwScope?.[1]) {
        hardwareModel = decodeURIComponent(hwScope[1]).replace(/_/g, ' ');
      }

      const ip = rinfo.address;
      const isTapo = hardwareModel.toLowerCase().includes('tapo') || xaddrs.includes(':2020');
      const displayName = isTapo && !hardwareModel.toLowerCase().includes('tapo')
        ? `Caméra Tapo ${hardwareModel}`
        : hardwareModel;

      found.set(ip, {
        key: ip,
        name: `${displayName} (${ip})`,
        brand: 'camera',
        category: 'camera',
        room: 'Wi-Fi Local',
        ipAddress: ip,
        macAddress: ip,
        wifiBand: '2.4 GHz',
        isOn: true,
        powerWatts: 4.5,
        brightness: 100,
        signalDbm: -50,
        streamUrl: `rtsp://${ip}:554/stream1`,
        snapshotUrl: '',
        source: 'onvif',
        externalId: `onvif-${ip}`,
        model: hardwareModel,
      });
    });

    const buildProbe = (withType: boolean) => `<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope"
            xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
            xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
            xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <e:Header>
    <w:MessageID>urn:uuid:${crypto.randomUUID()}</w:MessageID>
    <w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
    <w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>
  </e:Header>
  <e:Body>
    <d:Probe>${withType ? '<d:Types>dn:NetworkVideoTransmitter</d:Types>' : ''}</d:Probe>
  </e:Body>
</e:Envelope>`;

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastTTL(2);
        const p1 = Buffer.from(buildProbe(true));
        const p2 = Buffer.from(buildProbe(false));
        socket.send(p1, 0, p1.length, 3702, '239.255.255.250');
        socket.send(p2, 0, p2.length, 3702, '239.255.255.250');
      } catch {
        // Ignore multicast send failure
      }
    });

    setTimeout(() => {
      try { socket.close(); } catch { /* ignore */ }
      resolve(Array.from(found.values()));
    }, 1800);
  });
}

// ==================== SSDP DISCOVERY (PORT 1900) ====================
function fetchXmlSummary(locationUrl: string): Promise<{ friendlyName?: string; manufacturer?: string; modelName?: string }> {
  return new Promise((resolve) => {
    try {
      const client = locationUrl.startsWith('https://') ? https : http;
      const req = client.get(locationUrl, { timeout: 900, rejectUnauthorized: false }, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          if (data.length < 16384) data += chunk.toString();
        });
        res.on('end', () => {
          const friendlyName = data.match(/<friendlyName>([^<]+)<\/friendlyName>/i)?.[1]?.trim();
          const manufacturer = data.match(/<manufacturer>([^<]+)<\/manufacturer>/i)?.[1]?.trim();
          const modelName = data.match(/<modelName>([^<]+)<\/modelName>/i)?.[1]?.trim();
          resolve({ friendlyName, manufacturer, modelName });
        });
      });
      req.on('error', () => resolve({}));
      req.on('timeout', () => {
        req.destroy();
        resolve({});
      });
    } catch {
      resolve({});
    }
  });
}

async function discoverSsdpDevices(): Promise<Map<string, { friendlyName?: string; manufacturer?: string; modelName?: string }>> {
  const locations = new Map<string, string>();
  await new Promise<void>((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', () => {
      try { socket.close(); } catch { /* ignore */ }
      resolve();
    });
    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      const locMatch = text.match(/^LOCATION:\s*(.+)$/im);
      if (locMatch?.[1]) {
        locations.set(rinfo.address, locMatch[1].trim());
      }
    });
    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        const query = [
          'M-SEARCH * HTTP/1.1',
          'HOST: 239.255.255.250:1900',
          'MAN: "ssdp:discover"',
          'MX: 1',
          'ST: upnp:rootdevice',
          '',
          '',
        ].join('\r\n');
        const buf = Buffer.from(query);
        socket.send(buf, 0, buf.length, 1900, '239.255.255.250');
      } catch {
        // Ignore
      }
    });
    setTimeout(() => {
      try { socket.close(); } catch { /* ignore */ }
      resolve();
    }, 1500);
  });

  const infoMap = new Map<string, { friendlyName?: string; manufacturer?: string; modelName?: string }>();
  await Promise.all(
    Array.from(locations.entries()).slice(0, 24).map(async ([ip, url]) => {
      const meta = await fetchXmlSummary(url);
      if (meta.friendlyName || meta.manufacturer || meta.modelName) {
        infoMap.set(ip, meta);
      }
    })
  );
  return infoMap;
}

// ==================== ACTIVE TCP PORT PROBE + ARP TABLE ====================
function probeTcpPort(ip: string, port: number, timeoutMs = 210): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, ip);
  });
}

async function probeHostPorts(ip: string): Promise<number[]> {
  const ports = [80, 443, 554, 2020, 9999, 8000, 8080, 8554];
  const results = await Promise.all(ports.map(async (p) => ((await probeTcpPort(ip, p)) ? p : null)));
  return results.filter((p): p is number => p !== null);
}

async function probeHttpTitle(ip: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    try {
      const client = port === 443 ? https : http;
      const req = client.get(`${port === 443 ? 'https' : 'http'}://${ip}:${port}/`, { timeout: 600, rejectUnauthorized: false }, (res) => {
        const serverHdr = String(res.headers.server || '');
        let body = '';
        res.on('data', (chunk) => {
          if (body.length < 4096) body += chunk.toString();
        });
        res.on('end', () => {
          const title = body.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim() || '';
          resolve(`${title} ${serverHdr}`.trim());
        });
      });
      req.on('error', () => resolve(''));
      req.on('timeout', () => {
        req.destroy();
        resolve('');
      });
    } catch {
      resolve('');
    }
  });
}

async function readSystemArpTable(): Promise<Map<string, string>> {
  const macByIp = new Map<string, string>();
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('arp', ['-a'], { timeout: 4000 });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F-]{17})\s+/);
        if (m) {
          const mac = normalizeMac(m[2]);
          if (mac !== 'FF:FF:FF:FF:FF:FF' && !mac.startsWith('01:00:5E')) {
            macByIp.set(m[1], mac);
          }
        }
      }
    } else {
      const { stdout } = await execFileAsync('ip', ['neigh', 'show'], { timeout: 3000 }).catch(() => ({ stdout: '' }));
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^(\d{1,3}(?:\.\d{1,3}){3})\s+.*lladdr\s+([0-9a-fA-F:]{17})/);
        if (m) macByIp.set(m[1], normalizeMac(m[2]));
      }
    }
  } catch {
    // Ignore ARP read errors
  }
  return macByIp;
}

// ==================== COMBINED LAN WIFI SCAN ====================
export async function scanLocalNetwork(): Promise<{
  devices: DiscoveredHardware[];
  scannedSubnets: string[];
  isCloudSandbox: boolean;
  notes: string[];
}> {
  const { subnets, isCloudSandbox } = getLocalNetworkInfo();
  const notes: string[] = [];

  if (isCloudSandbox) {
    notes.push('Serveur exécuté dans un conteneur Cloud distant : le scan Wi-Fi local ne peut pas voir votre box domestique depuis le cloud. Exécutez SysNest sur votre PC Windows ou utilisez la synchronisation Compte TP-Link Tapo ci-dessous.');
  }

  const broadcastTargets = ['255.255.255.255', ...subnets.map((s) => s.broadcast)];
  const activeSubnets = isCloudSandbox ? [] : subnets.slice(0, 2);

  // Run UDP discoveries + SSDP in parallel with subnet TCP sweep
  const subnetPorts = new Map<string, number[]>();
  const sweepPromise = (async () => {
    for (const sub of activeSubnets) {
      const ips: string[] = [];
      for (let i = 1; i <= 254; i++) {
        const ip = `${sub.prefix}.${i}`;
        if (ip !== sub.address) ips.push(ip);
      }
      // Batch 64 concurrent host probes to complete a /24 in ~1.2s
      for (let i = 0; i < ips.length; i += 64) {
        const batch = ips.slice(i, i + 64);
        const batchResults = await Promise.all(
          batch.map(async (ip) => ({ ip, ports: await probeHostPorts(ip) }))
        );
        for (const r of batchResults) {
          if (r.ports.length > 0) subnetPorts.set(r.ip, r.ports);
        }
      }
    }
  })();

  const [kasaDevices, tdpDevices, onvifCameras, ssdpMeta] = await Promise.all([
    isCloudSandbox ? Promise.resolve([]) : discoverKasaUdp(broadcastTargets),
    isCloudSandbox ? Promise.resolve([]) : discoverTapoTdpUdp(broadcastTargets),
    isCloudSandbox ? Promise.resolve([]) : discoverOnvifCameras(),
    isCloudSandbox ? Promise.resolve(new Map()) : discoverSsdpDevices(),
    sweepPromise,
  ]);

  const arpMacs = isCloudSandbox ? new Map<string, string>() : await readSystemArpTable();
  const byIp = new Map<string, DiscoveredHardware>();

  const mergeDevice = (dev: DiscoveredHardware) => {
    const arpMac = arpMacs.get(dev.ipAddress);
    if (arpMac && (dev.macAddress === dev.ipAddress || !dev.macAddress.includes(':'))) {
      dev.macAddress = arpMac;
      if (dev.key === dev.ipAddress) dev.key = arpMac;
    }
    const prev = byIp.get(dev.ipAddress);
    if (!prev) {
      byIp.set(dev.ipAddress, dev);
    } else {
      byIp.set(dev.ipAddress, {
        ...prev,
        ...dev,
        name: dev.source === 'kasa_lan' || dev.source === 'onvif' ? dev.name : prev.name,
        macAddress: dev.macAddress.includes(':') ? dev.macAddress : prev.macAddress,
        streamUrl: dev.streamUrl || prev.streamUrl,
        model: dev.model || prev.model,
      });
    }
  };

  for (const d of tdpDevices) mergeDevice(d);
  for (const d of kasaDevices) mergeDevice(d);
  for (const d of onvifCameras) mergeDevice(d);

  // Inspect ARP + Open Port hosts not yet categorized by UDP
  const candidateIps = new Set<string>([...subnetPorts.keys(), ...arpMacs.keys()]);
  await Promise.all(
    Array.from(candidateIps).map(async (ip) => {
      if (byIp.has(ip)) return;
      const ports = subnetPorts.get(ip) || [];
      const mac = arpMacs.get(ip) || ip;
      const oui = mac.includes(':') ? getOui(mac) : '';
      const ssdp = ssdpMeta.get(ip);

      let httpHint = '';
      if (ports.includes(80) || ports.includes(443)) {
        httpHint = await probeHttpTitle(ip, ports.includes(80) ? 80 : 443);
      }

      const lowerHint = `${httpHint} ${ssdp?.friendlyName || ''} ${ssdp?.manufacturer || ''} ${ssdp?.modelName || ''}`.toLowerCase();
      const isCameraPort = ports.includes(554) || ports.includes(2020) || ports.includes(8554);
      const isTpLinkOui = TPLINK_OUIS.has(oui);
      const isAmazonOui = AMAZON_OUIS.has(oui);
      const cameraVendor = CAMERA_VENDOR_OUIS.get(oui);
      const isRouterIp = ip.endsWith('.1') || ip.endsWith('.254');

      if (isCameraPort || cameraVendor || lowerHint.includes('camera') || lowerHint.includes('ipcam') || lowerHint.includes('nvr')) {
        const camModel = cameraVendor || ssdp?.modelName || (isTpLinkOui ? 'Caméra Tapo Wi-Fi' : 'Caméra IP Wi-Fi');
        const rtspPort = ports.includes(8554) && !ports.includes(554) ? 8554 : 554;
        mergeDevice({
          key: mac,
          name: ssdp?.friendlyName || `${camModel} (${ip})`,
          brand: 'camera',
          category: 'camera',
          room: 'Wi-Fi Local',
          ipAddress: ip,
          macAddress: mac,
          wifiBand: '2.4 GHz',
          isOn: true,
          powerWatts: 4.5,
          brightness: 100,
          signalDbm: -52,
          streamUrl: `rtsp://${ip}:${rtspPort}/stream1`,
          snapshotUrl: '',
          source: 'lan_scan',
          externalId: `cam-${mac}`,
          model: camModel,
        });
        return;
      }

      if (isTpLinkOui || lowerHint.includes('tp-link') || lowerHint.includes('archer') || lowerHint.includes('deco') || lowerHint.includes('tapo')) {
        const isRouter = isRouterIp || lowerHint.includes('archer') || lowerHint.includes('deco') || lowerHint.includes('router') || lowerHint.includes('gateway');
        if (isRouter) {
          mergeDevice({
            key: mac,
            name: ssdp?.friendlyName || (httpHint && httpHint.length < 40 ? httpHint : `Routeur TP-Link (${ip})`),
            brand: 'tplink',
            category: 'router',
            room: 'Réseau Principal',
            ipAddress: ip,
            macAddress: mac,
            wifiBand: 'Ethernet',
            isOn: true,
            powerWatts: 14.0,
            brightness: 100,
            signalDbm: -32,
            streamUrl: '',
            snapshotUrl: '',
            source: 'lan_scan',
            externalId: `tplink-${mac}`,
            model: ssdp?.modelName || 'Routeur TP-Link',
          });
        } else if (lowerHint.includes('tapo')) {
          mergeDevice({
            key: mac,
            name: usableDeviceName(ssdp?.friendlyName || '', `Appareil Tapo (${ip})`),
            brand: 'tapo',
            category: 'plug',
            room: 'Wi-Fi Local',
            ipAddress: ip,
            macAddress: mac,
            wifiBand: '2.4 GHz',
            isOn: true,
            powerWatts: 10.0,
            brightness: 100,
            signalDbm: -50,
            streamUrl: '',
            snapshotUrl: '',
            source: 'lan_scan',
            externalId: `tapo-${mac}`,
            model: usableDeviceName(ssdp?.modelName || '', 'TP-Link Tapo'),
          });
        } else {
          mergeDevice({
            key: mac,
            name: usableDeviceName(ssdp?.friendlyName || '', `Appareil TP-Link (${ip})`),
            brand: 'wifi_client',
            category: 'client',
            room: 'Wi-Fi Local',
            ipAddress: ip,
            macAddress: mac,
            wifiBand: '2.4 GHz',
            isOn: true,
            powerWatts: 0,
            brightness: 100,
            signalDbm: -50,
            streamUrl: '',
            snapshotUrl: '',
            source: 'lan_scan',
            externalId: `lan-${mac}`,
            model: usableDeviceName(ssdp?.modelName || '', 'Appareil TP-Link'),
          });
        }
        return;
      }

      if (isAmazonOui || lowerHint.includes('alexa') || lowerHint.includes('echo')) {
        mergeDevice({
          key: mac,
          name: ssdp?.friendlyName || `Amazon Echo (${ip})`,
          brand: 'alexa',
          category: 'echo',
          room: 'Wi-Fi Local',
          ipAddress: ip,
          macAddress: mac,
          wifiBand: '5 GHz',
          isOn: true,
          powerWatts: 4.5,
          brightness: 70,
          signalDbm: -48,
          streamUrl: '',
          snapshotUrl: '',
          source: 'lan_scan',
          externalId: `alexa-${mac}`,
          model: ssdp?.modelName || 'Amazon Echo',
        });
        return;
      }

      if (ports.length > 0) {
        mergeDevice({
          key: mac,
          name: ssdp?.friendlyName || (isRouterIp ? `Passerelle / Routeur (${ip})` : `Équipement Wi-Fi (${ip})`),
          brand: isRouterIp ? 'tplink' : 'wifi_client',
          category: isRouterIp ? 'router' : 'client',
          room: 'Wi-Fi Local',
          ipAddress: ip,
          macAddress: mac,
          wifiBand: '5 GHz',
          isOn: true,
          powerWatts: isRouterIp ? 14.0 : 12.0,
          brightness: 100,
          signalDbm: -52,
          streamUrl: '',
          snapshotUrl: '',
          source: 'lan_scan',
          externalId: `lan-${mac}`,
          model: ssdp?.modelName || (ports.includes(443) ? 'Hôte HTTPS' : 'Client Wi-Fi'),
        });
      }
    })
  );

  return {
    devices: Array.from(byIp.values()),
    scannedSubnets: activeSubnets.map((s) => s.cidr),
    isCloudSandbox,
    notes,
  };
}

// ==================== TP-LINK TAPO CLOUD + LOCAL KLAP SYNC ====================
export async function syncTapoCloudDevices(email: string, password: string): Promise<{
  devices: DiscoveredHardware[];
  cloudTotal: number;
}> {
  const rawDevices = await listTapoCloudDevices(email, password);
  const arpMacs = await readSystemArpTable();

  const ipByMac = new Map<string, string>();
  for (const [ip, mac] of arpMacs.entries()) {
    ipByMac.set(normalizeMac(mac), ip);
  }

  const mapped: DiscoveredHardware[] = [];
  for (const d of rawDevices) {
    const mac = normalizeMac(d.deviceMac || d.deviceId);
    const localIp = d.ip || ipByMac.get(mac) || '';
    const model = d.deviceModel || d.deviceName || 'Tapo';
    const dType = (d.deviceType || '').toUpperCase();
    const upperModel = model.toUpperCase();

    const isCamera = dType.includes('IPCAMERA') || dType.includes('CAMERA') || /^C\d{3}|^TC\d{2}/.test(upperModel);
    const isBulb = dType.includes('BULB') || /^L\d{3}/.test(upperModel);
    const isSensor = dType.includes('HUB') || dType.includes('SENSOR') || /^[HT]\d{3}|^S200/.test(upperModel);

    let isOn = d.status === 1;
    let powerWatts = isCamera ? 4.8 : isBulb ? 7.5 : 14.0;
    let brightness = 100;
    let signalDbm = -48;
    let resolvedIp = localIp || 'Tapo Cloud';

    // Try reading live local KLAP/Passthrough telemetry if reachable on LAN
    if (!isCamera && !isSensor && localIp) {
      try {
        const localDev = await loginDeviceByIp(email, password, localIp);
        const info = await localDev.getDeviceInfo();
        isOn = Boolean(info.device_on);
        signalDbm = Number(info.rssi || -48);
        resolvedIp = info.ip || localIp;
        if ('brightness' in info && typeof (info as { brightness?: number }).brightness === 'number') {
          brightness = Number((info as { brightness?: number }).brightness);
        }
        if (upperModel.includes('P110') || upperModel.includes('P115')) {
          try {
            const energy = await localDev.getEnergyUsage() as unknown as { current_power?: number };
            if (typeof energy?.current_power === 'number') {
              powerWatts = Number((energy.current_power / 1000).toFixed(1));
            }
          } catch {
            // Energy endpoint optional
          }
        }
      } catch {
        // Device unreachable on LAN (e.g. cloud run or Third-Party Compatibility disabled)
      }
    }

    const brand: DeviceBrand = isCamera ? 'camera' : 'tapo';
    const category: DeviceCategory = isCamera ? 'camera' : isBulb ? 'bulb' : isSensor ? 'sensor' : 'plug';

    const alias = typeof d.alias === 'string' ? decodeTapoAlias(d.alias.trim()) : '';

    mapped.push({
      key: mac,
      name: usableDeviceName(alias, `${model} (${mac.slice(-5)})`),
      brand,
      category,
      room: 'Compte Tapo',
      ipAddress: resolvedIp,
      macAddress: mac,
      wifiBand: '2.4 GHz',
      isOn,
      powerWatts: isOn ? powerWatts : 0.3,
      brightness,
      signalDbm,
      streamUrl: isCamera && localIp ? `rtsp://${localIp}:554/stream1` : '',
      snapshotUrl: '',
      source: 'tapo_cloud',
      externalId: d.deviceId,
      model,
    });
  }

  return { devices: mapped, cloudTotal: rawDevices.length };
}

export async function controlPhysicalDevice(opts: {
  source: DeviceSource;
  brand: DeviceBrand;
  category: DeviceCategory;
  ipAddress: string;
  macAddress: string;
  externalId: string;
  deviceName: string;
  model: string;
  tapoEmail: string;
  tapoPassword: string;
  patch: { isOn?: boolean; brightness?: number; colorTemp?: number };
}): Promise<{ applied: boolean; detail?: string }> {
  const {
    source,
    brand,
    category,
    ipAddress,
    macAddress,
    externalId,
    deviceName,
    model,
    tapoEmail,
    tapoPassword,
    patch,
  } = opts;
  let localError = '';

  if (source === 'kasa_lan' && net.isIPv4(ipAddress)) {
    if (typeof patch.isOn === 'boolean') {
      const resp = await sendKasaTcpCommand(ipAddress, {
        system: { set_relay_state: { state: patch.isOn ? 1 : 0 } },
      });
      const system = resp?.system as Record<string, unknown> | undefined;
      const result = system?.set_relay_state as Record<string, unknown> | undefined;
      const applied = Number(result?.err_code) === 0;
      if (applied) return { applied: true, detail: 'Kasa LAN' };
      localError = resp ? 'commande refusée par Kasa' : 'hôte Kasa injoignable';
    }
    if ((typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number') && category === 'bulb') {
      const resp = await sendKasaTcpCommand(ipAddress, {
        'smartlife.iot.smartbulb.lightingservice': {
          transition_light_state: {
            on_off: 1,
            ...(typeof patch.brightness === 'number' ? { brightness: patch.brightness } : {}),
            ...(typeof patch.colorTemp === 'number' ? { color_temp: patch.colorTemp } : {}),
          },
        },
      });
      const service = resp?.['smartlife.iot.smartbulb.lightingservice'] as Record<string, unknown> | undefined;
      const result = service?.transition_light_state as Record<string, unknown> | undefined;
      const applied = Number(result?.err_code) === 0;
      if (applied) return { applied: true, detail: 'Kasa LAN' };
      localError = resp ? 'commande refusée par l’ampoule Kasa' : 'ampoule Kasa injoignable';
    }
  }

  if ((brand === 'tapo' || source === 'tapo_cloud' || source === 'kasa_lan') && tapoEmail && tapoPassword) {
    if (net.isIPv4(ipAddress)) {
      try {
        const dev = await loginDeviceByIp(tapoEmail, tapoPassword, ipAddress);
        if (typeof patch.isOn === 'boolean') {
          if (patch.isOn) await dev.turnOn();
          else await dev.turnOff();
        }
        if (typeof patch.brightness === 'number' && category === 'bulb') {
          await dev.setBrightness(patch.brightness);
        }
        if (typeof patch.colorTemp === 'number' && category === 'bulb') {
          await dev.setColour(patch.colorTemp < 3000 ? 'warmwhite' : patch.colorTemp < 5000 ? 'white' : 'daylightwhite');
        }
        return { applied: true, detail: 'Tapo KLAP local' };
      } catch (error) {
        localError = error instanceof Error ? error.message : String(error);
      }
    }

    try {
      await controlTapoCloudDevice({
        email: tapoEmail,
        password: tapoPassword,
        category,
        externalId,
        macAddress,
        ipAddress,
        deviceName,
        model,
        patch,
      });
      return { applied: true, detail: 'TP-Link Cloud' };
    } catch (error) {
      const cloudError = error instanceof Error ? error.message : String(error);
      const localDetail = localError ? ` (réseau local : ${humanizeTapoLocalError(localError)})` : '';
      return { applied: false, detail: `TP-Link Cloud : ${cloudError}${localDetail}` };
    }
  }

  if ((brand === 'tapo' || source === 'tapo_cloud' || source === 'kasa_lan') && (!tapoEmail || !tapoPassword)) {
    return {
      applied: false,
      detail: 'Configurez votre adresse courriel et votre mot de passe TP-Link/Tapo dans les intégrations.',
    };
  }

  if (brand === 'tplink') {
    return { applied: false, detail: 'Le contrôle de cet appareil TP-Link n’est pas encore pris en charge.' };
  }

  return { applied: false };
}

// ==================== LIVE CAMERA SNAPSHOT / RTSP FRAME ====================
export function injectRtspCredentials(rtspUrl: string, user: string, pass: string): string {
  if (!user || !rtspUrl.startsWith('rtsp://')) return rtspUrl;
  try {
    const parsed = new URL(rtspUrl);
    if (!parsed.username) {
      parsed.username = user;
      parsed.password = pass;
    }
    return parsed.toString();
  } catch {
    return rtspUrl;
  }
}

function fetchHttpBinary(urlStr: string, authHeader?: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    try {
      const client = urlStr.startsWith('https://') ? https : http;
      const headers: Record<string, string> = {};
      if (authHeader) headers.Authorization = authHeader;

      const req = client.get(urlStr, { headers, timeout: 2200, rejectUnauthorized: false }, (res) => {
        if ((res.statusCode || 500) >= 400) {
          res.resume();
          resolve(null);
          return;
        }
        const ct = String(res.headers['content-type'] || '');
        if (!ct.includes('image') && !ct.includes('octet-stream')) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

export async function grabCameraLiveJpeg(opts: {
  ipAddress: string;
  streamUrl: string;
  snapshotUrl: string;
  authUser: string;
  authPass: string;
}): Promise<{ buffer: Buffer | null; reason?: string }> {
  const { ipAddress, streamUrl, snapshotUrl, authUser, authPass } = opts;
  const basicAuth = authUser ? `Basic ${Buffer.from(`${authUser}:${authPass}`).toString('base64')}` : undefined;

  // 1. Direct HTTP snapshot URL if explicitly configured
  if (snapshotUrl.startsWith('http://') || snapshotUrl.startsWith('https://')) {
    const img = await fetchHttpBinary(snapshotUrl, basicAuth);
    if (img && img.length > 100) return { buffer: img };
  }

  // 2. Try RTSP frame capture via ffmpeg (supports Tapo C210/C320WS, Reolink, Hikvision, Dahua, etc.)
  if (streamUrl.startsWith('rtsp://')) {
    const authedRtsp = injectRtspCredentials(streamUrl, authUser, authPass);
    try {
      const { stdout } = await execFileAsync(
        ffmpegPath || 'ffmpeg',
        ['-y', '-rtsp_transport', 'tcp', '-i', authedRtsp, '-frames:v', '1', '-q:v', '4', '-f', 'image2', 'pipe:1'],
        { encoding: 'buffer', timeout: 4500, maxBuffer: 5 * 1024 * 1024 }
      );
      if (stdout && stdout.length > 100) {
        return { buffer: stdout };
      }
    } catch {
      // ffmpeg unavailable or RTSP auth rejected — fallback to common HTTP snapshot URLs
    }
  }

  // 3. Common HTTP JPEG snapshot paths on Wi-Fi / IP Webcam cameras
  if (net.isIPv4(ipAddress)) {
    const candidates = [
      `http://${ipAddress}/snapshot.jpg`,
      `http://${ipAddress}:8080/shot.jpg`,
      `http://${ipAddress}/jpg/image.jpg`,
      `http://${ipAddress}/cgi-bin/snapshot.cgi`,
    ];
    for (const candidate of candidates) {
      const img = await fetchHttpBinary(candidate, basicAuth);
      if (img && img.length > 100) return { buffer: img };
    }
  }

  return {
    buffer: null,
    reason: !authUser && streamUrl.startsWith('rtsp://')
      ? 'Identifiant caméra requis (dans l’app Tapo : Paramètres > Avancés > Compte caméra) ou ffmpeg manquant sur l’hôte.'
      : 'Flux vidéo local injoignable depuis cet hôte.',
  };
}

export function startCameraMjpegStream(opts: {
  streamUrl: string;
  authUser: string;
  authPass: string;
}) {
  if (!opts.streamUrl.startsWith('rtsp://')) {
    throw new Error('Une adresse de flux RTSP est requise pour la vidéo en direct.');
  }

  const streamUrl = injectRtspCredentials(opts.streamUrl, opts.authUser, opts.authPass);
  return spawn(ffmpegPath || 'ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    '-analyzeduration', '1000000',
    '-probesize', '32768',
    '-rtsp_transport', 'tcp',
    '-i', streamUrl,
    '-an',
    '-map', '0:v:0',
    '-vf', "fps=10,scale='min(800,iw)':-2",
    '-q:v', '6',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

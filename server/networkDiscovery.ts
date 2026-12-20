import dgram from 'dgram';
import net from 'net';
import os from 'os';
import http from 'http';
import https from 'https';
import crypto from 'crypto';
import { execFile, spawn } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { promisify } from 'util';
import * as securePassthroughTransportModule from 'tp-link-tapo-connect/dist/secure-passthrough-transport.js';
import * as klapTransportModule from 'tp-link-tapo-connect/dist/klap-transport.js';
import type { DeviceBrand, DeviceCategory, DeviceSource } from '../src/types.ts';
import {
  controlTapoCloudCameraPrivacy,
  controlTapoCloudDevice,
  getTapoCloudDeviceState,
  hsvToHex,
  listTapoCloudDevices,
  listTapoCloudWithRoomsAndGroups,
  resolveColorHsv,
  type TapoCloudGroupInfo,
} from './tapoCloud.ts';
import {
  controlAlexaSmarthomeDevice,
  findAndControlAlexaDeviceByName,
  isAlexaConfigured,
} from './alexaRemote.ts';

interface TapoLocalDeviceClient {
  turnOn: (deviceId?: string) => Promise<void>;
  turnOff: (deviceId?: string) => Promise<void>;
  setBrightness: (brightnessLevel?: number) => Promise<void>;
  setColour: (colour?: string) => Promise<void>;
  setHSL: (hue: number, sat: number, lum: number) => Promise<void>;
  getDeviceInfo: () => Promise<Record<string, unknown>>;
  getEnergyUsage: () => Promise<Record<string, unknown>>;
  rawSend?: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close?: () => void;
}

interface TapoLocalTransport {
  loginDeviceByIp: (email: string, password: string, deviceIp: string) => Promise<TapoLocalDeviceClient>;
}

const securePassthroughTransport = securePassthroughTransportModule as unknown as TapoLocalTransport;
const klapTransport = klapTransportModule as unknown as TapoLocalTransport;

function sha1Buf(data: string | Buffer): Buffer {
  return crypto.createHash('sha1').update(data).digest();
}

function sha256Buf(data: string | Buffer): Buffer {
  return crypto.createHash('sha256').update(data).digest();
}

function md5Buf(data: string | Buffer): Buffer {
  return crypto.createHash('md5').update(data).digest();
}

function klapHttpPost(
  deviceIp: string,
  reqPath: string,
  body: Buffer,
  options: { contentType?: string; cookie?: string; timeoutMs?: number; agent?: http.Agent } = {}
): Promise<{ status: number; body: Buffer; setCookie: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      Host: deviceIp,
      Accept: '*/*',
      'Content-Length': body.length,
      Connection: options.agent ? 'keep-alive' : 'close',
    };
    if (options.contentType) {
      headers['Content-Type'] = options.contentType;
    }
    if (options.cookie) {
      headers.Cookie = options.cookie;
    }
    const req = http.request(
      {
        hostname: deviceIp,
        port: 80,
        path: reqPath,
        method: 'POST',
        headers,
        agent: options.agent,
        timeout: options.timeoutMs ?? 3_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const rawCookie = res.headers['set-cookie']?.[0] || '';
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks),
            setCookie: rawCookie ? rawCookie.split(';')[0] : '',
          });
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Délai local Tapo expiré'));
    });
    // Send headers and body together to avoid fragmenting small KLAP frames on embedded stacks.
    req.end(body);
  });
}

function createKlapClient(
  deviceIp: string,
  localSeed: Buffer,
  remoteSeed: Buffer,
  authHash: Buffer,
  sessionCookie: string,
  agent?: http.Agent
): TapoLocalDeviceClient {
  const key = sha256Buf(Buffer.concat([Buffer.from('lsk', 'utf8'), localSeed, remoteSeed, authHash])).subarray(0, 16);
  const fullIv = sha256Buf(Buffer.concat([Buffer.from('iv', 'utf8'), localSeed, remoteSeed, authHash]));
  const ivPrefix = fullIv.subarray(0, 12);
  const sig = sha256Buf(Buffer.concat([Buffer.from('ldk', 'utf8'), localSeed, remoteSeed, authHash])).subarray(0, 28);
  let seq = fullIv.readInt32BE(fullIv.length - 4);

  const send = async (deviceRequest: Record<string, unknown>): Promise<Record<string, unknown>> => {
    seq = (seq + 1) | 0;
    const seqBuf = Buffer.alloc(4);
    seqBuf.writeInt32BE(seq, 0);
    const reqIv = Buffer.concat([ivPrefix, seqBuf]);
    const cipher = crypto.createCipheriv('aes-128-cbc', key, reqIv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(deviceRequest), 'utf8'), cipher.final()]);
    const signature = sha256Buf(Buffer.concat([sig, seqBuf, ciphertext]));
    const payload = Buffer.concat([signature, ciphertext]);

    const res = await klapHttpPost(deviceIp, `/app/request?seq=${seq}`, payload, {
      contentType: 'application/octet-stream',
      cookie: sessionCookie,
      timeoutMs: 3_000,
      agent,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`KLAP request HTTP ${res.status}`);
    }
    const respBytes = res.body;
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, reqIv);
    const decryptedText = Buffer.concat([decipher.update(respBytes.subarray(32)), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decryptedText) as { error_code?: number; result?: Record<string, unknown> };
    const code = Number(parsed.error_code ?? 0);
    if (code !== 0) {
      throw new Error(`Tapo local error code ${code}`);
    }
    return parsed.result ?? {};
  };

  return {
    turnOn: async () => { await send({ method: 'set_device_info', params: { device_on: true } }); },
    turnOff: async () => { await send({ method: 'set_device_info', params: { device_on: false } }); },
    setBrightness: async (brightnessLevel = 100) => {
      await send({ method: 'set_device_info', params: { brightness: Math.max(1, Math.min(100, Math.round(brightnessLevel))) } });
    },
    setColour: async (colour = '4000k') => {
      const parsedTemp = parseInt(String(colour), 10);
      if (Number.isFinite(parsedTemp) && parsedTemp >= 2500 && parsedTemp <= 6500) {
        await send({ method: 'set_device_info', params: { color_temp: parsedTemp } });
        return;
      }
      await send({ method: 'set_device_info', params: { color_temp: 4000 } });
    },
    setHSL: async (hue: number, sat: number, lum: number) => {
      const normHue = ((Math.round(hue) % 360) + 360) % 360;
      const normSat = Math.max(0, Math.min(100, Math.round(sat)));
      const normLum = Math.max(1, Math.min(100, Math.round(lum)));
      await send({
        method: 'set_device_info',
        params: { hue: normHue, saturation: normSat, brightness: normLum, color_temp: 0 },
      });
    },
    getDeviceInfo: async () => send({ method: 'get_device_info' }),
    getEnergyUsage: async () => send({ method: 'get_energy_usage' }),
    rawSend: send,
    close: () => { agent?.destroy(); },
  };
}

async function loginTapoKlapUnified(email: string, password: string, deviceIp: string): Promise<TapoLocalDeviceClient> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const localSeed = crypto.randomBytes(16);
    let res1 = await klapHttpPost(deviceIp, '/app/handshake1', localSeed, {
      contentType: 'application/octet-stream',
      timeoutMs: 3_000,
      agent,
    });
    // Some Tapo L535/Matter firmwares reject unexpected Content-Type headers on handshake1 with HTTP 400
    if (res1.status === 400) {
      res1 = await klapHttpPost(deviceIp, '/app/handshake1', localSeed, {
        timeoutMs: 3_000,
        agent,
      });
    }
    if (res1.status === 404) {
      throw new Error('Klap protocol not supported');
    }
    if (res1.status < 200 || res1.status >= 300) {
      const snippet = res1.body.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 80);
      throw new Error(`handshake1 failed: HTTP ${res1.status}${snippet ? ` (${snippet})` : ''}`);
    }
    const respBytes = res1.body;
    if (respBytes.length < 48) {
      throw new Error('handshake1 invalid response length');
    }
    const sessionCookie = res1.setCookie;
    const remoteSeed = respBytes.subarray(0, 16);
    const serverHash = respBytes.subarray(16, 48);

    const emailCandidates = Array.from(
      new Set([email.trim(), email.trim().toLowerCase(), email.trim().toUpperCase()].filter(Boolean))
    );
    const candidates: Array<{ version: 1 | 2; authHash: Buffer; expected: Buffer; reply: Buffer }> = [];
    for (const candidateEmail of emailCandidates) {
      const v2Hash = sha256Buf(Buffer.concat([sha1Buf(candidateEmail), sha1Buf(password)]));
      candidates.push({
        version: 2,
        authHash: v2Hash,
        expected: sha256Buf(Buffer.concat([localSeed, remoteSeed, v2Hash])),
        reply: sha256Buf(Buffer.concat([remoteSeed, localSeed, v2Hash])),
      });
      const v1Hash = md5Buf(Buffer.concat([md5Buf(candidateEmail), md5Buf(password)]));
      candidates.push({
        version: 1,
        authHash: v1Hash,
        expected: sha256Buf(Buffer.concat([localSeed, v1Hash])),
        reply: sha256Buf(Buffer.concat([remoteSeed, v1Hash])),
      });
      candidates.push({
        version: 1,
        authHash: v1Hash,
        expected: sha256Buf(Buffer.concat([localSeed, remoteSeed, v1Hash])),
        reply: sha256Buf(Buffer.concat([remoteSeed, localSeed, v1Hash])),
      });
    }

    const matched = candidates.find((c) => c.expected.equals(serverHash));
    if (!matched) {
      const blankV2 = sha256Buf(Buffer.concat([sha1Buf(''), sha1Buf('')]));
      const blankV2Expected = sha256Buf(Buffer.concat([localSeed, remoteSeed, blankV2]));
      const isZeroHash = serverHash.every((byte) => byte === 0);
      if (isZeroHash || blankV2Expected.equals(serverHash)) {
        throw new Error('third-party compatibility disabled');
      }
      throw new Error('email or password incorrect');
    }

    const res2 = await klapHttpPost(deviceIp, '/app/handshake2', matched.reply, {
      contentType: 'application/octet-stream',
      cookie: sessionCookie,
      timeoutMs: 3_000,
      agent,
    });
    if (res2.status < 200 || res2.status >= 300) {
      throw new Error(`handshake2 failed: HTTP ${res2.status}`);
    }

    return createKlapClient(deviceIp, localSeed, remoteSeed, matched.authHash, sessionCookie, agent);
  } catch (err) {
    agent.destroy();
    throw err;
  }
}

async function loginTapoLocalStrict(email: string, password: string, deviceIp: string): Promise<TapoLocalDeviceClient> {
  try {
    return await loginTapoKlapUnified(email, password, deviceIp);
  } catch (klapErr) {
    const msg = klapErr instanceof Error ? klapErr.message : String(klapErr);
    const emailCandidates = Array.from(new Set([email.trim(), email.trim().toLowerCase()].filter(Boolean)));
    if (/handshake1 failed:\s*http\s*400/i.test(msg)) {
      for (const candidateEmail of emailCandidates) {
        try {
          return await klapTransport.loginDeviceByIp(candidateEmail, password, deviceIp);
        } catch {
          // Try next email variant or secure passthrough transport
        }
      }
    }
    if (/klap protocol not supported|handshake1 failed:\s*http\s*400/i.test(msg)) {
      let lastErr: unknown = klapErr;
      for (const candidateEmail of emailCandidates) {
        try {
          return await securePassthroughTransport.loginDeviceByIp(candidateEmail, password, deviceIp);
        } catch (err) {
          lastErr = err;
          if (!/email or password incorrect|invalid credentials/i.test(err instanceof Error ? err.message : String(err))) {
            throw err;
          }
        }
      }
      throw lastErr instanceof Error ? lastErr : klapErr;
    }
    throw klapErr;
  }
}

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
  colorTemp?: number;
  colorHex?: string;
  hue?: number | null;
  saturation?: number | null;
  privacyMode?: boolean;
  groups?: string[];
  signalDbm: number;
  streamUrl: string;
  snapshotUrl: string;
  source: DeviceSource;
  externalId: string;
  model: string;
  vendor?: string;
  protocol?: string;
  confidence?: 'high' | 'medium' | 'low';
  ports?: number[];
  hasLiveState?: boolean;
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

const SMART_VENDOR_OUIS = new Map<string, { vendor: string; defaultCategory: DeviceCategory; defaultBrand: DeviceBrand; protocolHint: string }>([
  // Philips Hue / Signify
  ['00:17:88', { vendor: 'Philips Hue', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Hue Bridge / API' }],
  ['EC:B5:FA', { vendor: 'Philips Hue', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Hue Bridge / API' }],
  // WiZ Connected
  ['44:4F:8E', { vendor: 'WiZ', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'WiZ UDP' }],
  ['6C:29:90', { vendor: 'WiZ', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'WiZ UDP' }],
  ['A8:BB:50', { vendor: 'WiZ', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'WiZ UDP' }],
  ['CC:40:85', { vendor: 'WiZ', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'WiZ UDP' }],
  // Shelly / Allterco
  ['3C:61:05', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  ['84:CC:A8', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  ['E8:DB:84', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  ['C4:5B:BE', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  ['98:CD:AC', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  ['44:17:93', { vendor: 'Shelly', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Shelly HTTP' }],
  // Tuya / Smart Life
  ['50:8A:06', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['D8:1F:12', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['10:D5:61', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['70:89:76', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['A0:92:08', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['C4:DD:57', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['38:1F:8D', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  ['1C:90:FF', { vendor: 'Tuya / Smart Life', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Tuya TCP' }],
  // Meross
  ['48:E1:E9', { vendor: 'Meross', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Meross HTTP' }],
  ['C4:E7:AE', { vendor: 'Meross', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Meross HTTP' }],
  // LIFX
  ['D0:73:D5', { vendor: 'LIFX', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'LIFX UDP' }],
  // Govee
  ['D4:AD:FC', { vendor: 'Govee', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Govee LAN' }],
  ['60:74:F4', { vendor: 'Govee', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Govee LAN' }],
  ['A4:C1:38', { vendor: 'Govee', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Govee LAN' }],
  // Sonoff / eWeLink
  ['60:01:94', { vendor: 'Sonoff / eWeLink', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Sonoff DIY' }],
  ['DC:4F:22', { vendor: 'Sonoff / eWeLink', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Sonoff DIY' }],
  ['D4:8A:FC', { vendor: 'Sonoff / eWeLink', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'Sonoff DIY' }],
  // Xiaomi / Yeelight / Aqara
  ['28:6C:07', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['34:CE:00', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['50:EC:50', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['64:09:80', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['78:11:DC', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['7C:49:EB', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['04:CF:8C', { vendor: 'Xiaomi / Yeelight', defaultCategory: 'bulb', defaultBrand: 'wifi_client', protocolHint: 'Yeelight LAN' }],
  ['54:48:E6', { vendor: 'Aqara / Xiaomi', defaultCategory: 'sensor', defaultBrand: 'wifi_client', protocolHint: 'Xiaomi LAN' }],
  // Espressif (Tasmota / ESPHome / prises & ampoules Wi-Fi)
  ['24:0A:C4', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['30:AE:A4', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['7C:9E:BD', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['A4:CF:12', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['BC:DD:C2', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['CC:50:E3', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['D8:F1:5B', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['EC:FA:BC', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['10:52:1C', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
  ['48:3F:DA', { vendor: 'Espressif (IoT Wi-Fi)', defaultCategory: 'plug', defaultBrand: 'wifi_client', protocolHint: 'ESP / HTTP' }],
]);

export interface SmartWifiClassification {
  brand: DeviceBrand;
  category: DeviceCategory;
  vendor: string;
  protocol: string;
  confidence: 'high' | 'medium' | 'low';
  model: string;
  suggestedName: string;
  streamUrl?: string;
}

export function classifySmartWifiDevice(input: {
  ip: string;
  mac: string;
  ports?: number[];
  httpHint?: string;
  ssdp?: { friendlyName?: string; manufacturer?: string; modelName?: string };
  model?: string;
  hasWizResponse?: boolean;
}): SmartWifiClassification {
  const ports = input.ports || [];
  const oui = input.mac.includes(':') ? getOui(input.mac) : '';
  const modelUpper = (input.model || input.ssdp?.modelName || '').toUpperCase().trim();
  const lowerHint = `${input.httpHint || ''} ${input.ssdp?.friendlyName || ''} ${input.ssdp?.manufacturer || ''} ${input.ssdp?.modelName || ''} ${input.model || ''}`.toLowerCase();
  const isRouterIp = input.ip.endsWith('.1') || input.ip.endsWith('.254');

  // Tapo / TP-Link Kasa explicit model classification
  const isTpLinkOui = TPLINK_OUIS.has(oui);
  const isTpLinkBrand = isTpLinkOui || /\b(tapo|kasa|tp-link|tplink)\b/.test(lowerHint);
  if (modelUpper) {
    if (/^(L5|L6|L9|KL|LB)\d/.test(modelUpper) || (isTpLinkBrand && /\b(bulb|lamp|light|strip|ampoule|lumiere|lumière)\b/.test(lowerHint))) {
      const brand: DeviceBrand = /^K|^LB/.test(modelUpper) ? 'tplink' : 'tapo';
      return {
        brand,
        category: 'bulb',
        vendor: brand === 'tapo' ? 'TP-Link Tapo' : 'TP-Link Kasa',
        protocol: brand === 'tapo' ? 'Tapo LAN/Cloud' : 'Kasa UDP/TCP',
        confidence: 'high',
        model: input.model || input.ssdp?.modelName || modelUpper,
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Ampoule ${modelUpper}`),
      };
    }
    if (/^(P1|P3|P4|HS|KP|EP|S2|S5)\d/.test(modelUpper)) {
      const brand: DeviceBrand = /^(HS|KP|EP)/.test(modelUpper) ? 'tplink' : 'tapo';
      return {
        brand,
        category: 'plug',
        vendor: brand === 'tapo' ? 'TP-Link Tapo' : 'TP-Link Kasa',
        protocol: brand === 'tapo' ? 'Tapo LAN/Cloud' : 'Kasa UDP/TCP',
        confidence: 'high',
        model: input.model || input.ssdp?.modelName || modelUpper,
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Prise ${modelUpper}`),
      };
    }
    if (/^(T1|T3)\d/.test(modelUpper)) {
      return {
        brand: 'tapo',
        category: 'sensor',
        vendor: 'TP-Link Tapo',
        protocol: 'Tapo Hub/Cloud',
        confidence: 'high',
        model: input.model || input.ssdp?.modelName || modelUpper,
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Capteur ${modelUpper}`),
      };
    }
    if (/^C[1-5]\d/.test(modelUpper)) {
      const rtspPort = ports.includes(8554) && !ports.includes(554) ? 8554 : 554;
      return {
        brand: 'camera',
        category: 'camera',
        vendor: 'TP-Link Tapo',
        protocol: 'RTSP / ONVIF',
        confidence: 'high',
        model: input.model || input.ssdp?.modelName || modelUpper,
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Caméra ${modelUpper}`),
        streamUrl: `rtsp://${input.ip}:${rtspPort}/stream1`,
      };
    }
  }

  // Camera detection (ports, OUI, hint)
  const isCameraPort = ports.includes(554) || ports.includes(2020) || ports.includes(8554);
  const cameraVendor = CAMERA_VENDOR_OUIS.get(oui);
  if (isCameraPort || cameraVendor || /\b(camera|ipcam|nvr|dvr|onvif|rtsp)\b/.test(lowerHint)) {
    const camModel = cameraVendor || input.ssdp?.modelName || (isTpLinkOui ? 'Caméra Tapo Wi-Fi' : 'Caméra IP Wi-Fi');
    const rtspPort = ports.includes(8554) && !ports.includes(554) ? 8554 : 554;
    return {
      brand: 'camera',
      category: 'camera',
      vendor: cameraVendor || (isTpLinkOui ? 'TP-Link Tapo' : 'Caméra IP'),
      protocol: isCameraPort ? 'RTSP / ONVIF' : 'LAN / OUI',
      confidence: isCameraPort || cameraVendor ? 'high' : 'medium',
      model: camModel,
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${camModel} (${input.ip})`),
      streamUrl: `rtsp://${input.ip}:${rtspPort}/stream1`,
    };
  }

  // WiZ smart lighting (UDP 38899 or hint)
  if (input.hasWizResponse || lowerHint.includes('wiz')) {
    return {
      brand: 'wifi_client',
      category: 'bulb',
      vendor: 'WiZ',
      protocol: 'WiZ UDP 38899',
      confidence: 'high',
      model: input.model || input.ssdp?.modelName || 'Ampoule WiZ',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Ampoule WiZ (${input.ip})`),
    };
  }

  // Yeelight smart lighting (TCP 55443 or hint)
  if (ports.includes(55443) || lowerHint.includes('yeelight')) {
    return {
      brand: 'wifi_client',
      category: 'bulb',
      vendor: 'Yeelight',
      protocol: 'Yeelight TCP 55443',
      confidence: 'high',
      model: input.model || input.ssdp?.modelName || 'Ampoule Yeelight',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Ampoule Yeelight (${input.ip})`),
    };
  }

  // Philips Hue / LIFX / Govee hints
  if (/\b(philips hue|hue bridge|lifx|govee)\b/.test(lowerHint)) {
    const vendor = lowerHint.includes('lifx') ? 'LIFX' : lowerHint.includes('govee') ? 'Govee' : 'Philips Hue';
    return {
      brand: 'wifi_client',
      category: 'bulb',
      vendor,
      protocol: `${vendor} LAN`,
      confidence: 'high',
      model: input.model || input.ssdp?.modelName || vendor,
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Lumière ${vendor} (${input.ip})`),
    };
  }

  // Shelly / Tasmota / ESPHome
  if (/\b(shelly|tasmota|esphome)\b/.test(lowerHint)) {
    const vendor = lowerHint.includes('shelly') ? 'Shelly' : lowerHint.includes('tasmota') ? 'Tasmota' : 'ESPHome';
    const isLight = /\b(bulb|lamp|light|dimmer|rgb|led|ampoule|lumiere|lumière)\b/.test(lowerHint);
    return {
      brand: 'wifi_client',
      category: isLight ? 'bulb' : 'plug',
      vendor,
      protocol: `${vendor} HTTP`,
      confidence: 'high',
      model: input.model || input.ssdp?.modelName || vendor,
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${isLight ? 'Lumière' : 'Prise'} ${vendor} (${input.ip})`),
    };
  }

  // Tuya / Smart Life (port 6668 or hint)
  if (ports.includes(6668) || /\b(tuya|smart life|smartlife)\b/.test(lowerHint)) {
    const isLight = /\b(bulb|lamp|light|rgb|strip|led|ampoule|lumiere|lumière)\b/.test(lowerHint);
    return {
      brand: 'wifi_client',
      category: isLight ? 'bulb' : 'plug',
      vendor: 'Tuya / Smart Life',
      protocol: ports.includes(6668) ? 'Tuya TCP 6668' : 'Tuya / OUI',
      confidence: ports.includes(6668) ? 'high' : 'medium',
      model: input.model || input.ssdp?.modelName || 'Appareil Tuya Wi-Fi',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${isLight ? 'Lumière' : 'Prise'} Tuya (${input.ip})`),
    };
  }

  // Sonoff / eWeLink (port 8081 or hint)
  if (ports.includes(8081) || /\b(sonoff|ewelink)\b/.test(lowerHint)) {
    const isLight = /\b(bulb|lamp|light|led|ampoule|lumiere|lumière)\b/.test(lowerHint);
    return {
      brand: 'wifi_client',
      category: isLight ? 'bulb' : 'plug',
      vendor: 'Sonoff / eWeLink',
      protocol: ports.includes(8081) ? 'Sonoff TCP 8081' : 'eWeLink / OUI',
      confidence: ports.includes(8081) ? 'high' : 'medium',
      model: input.model || input.ssdp?.modelName || 'Appareil Sonoff Wi-Fi',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${isLight ? 'Lumière' : 'Prise'} Sonoff (${input.ip})`),
    };
  }

  // TP-Link router / Tapo generic / Kasa port 9999
  if (ports.includes(9999)) {
    const isLight = /\b(bulb|lamp|light|strip|ampoule|lumiere|lumière)\b/.test(lowerHint);
    return {
      brand: 'tplink',
      category: isLight ? 'bulb' : 'plug',
      vendor: 'TP-Link Kasa',
      protocol: 'Kasa TCP 9999',
      confidence: 'high',
      model: input.model || input.ssdp?.modelName || 'TP-Link Kasa',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${isLight ? 'Ampoule' : 'Prise'} Kasa (${input.ip})`),
    };
  }

  if (isTpLinkOui || /\b(tp-link|archer|deco|tapo)\b/.test(lowerHint)) {
    const isRouter = isRouterIp || /\b(archer|deco|router|gateway|routeur)\b/.test(lowerHint);
    if (isRouter) {
      return {
        brand: 'tplink',
        category: 'router',
        vendor: 'TP-Link',
        protocol: 'HTTP / SSDP',
        confidence: 'high',
        model: input.ssdp?.modelName || 'Routeur TP-Link',
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || (input.httpHint && input.httpHint.length < 40 ? input.httpHint : ''), `Routeur TP-Link (${input.ip})`),
      };
    }
    if (lowerHint.includes('tapo')) {
      const isLight = /\b(bulb|lamp|light|strip|ampoule|lumiere|lumière)\b/.test(lowerHint);
      return {
        brand: 'tapo',
        category: isLight ? 'bulb' : 'plug',
        vendor: 'TP-Link Tapo',
        protocol: 'Tapo LAN',
        confidence: 'medium',
        model: usableDeviceName(input.ssdp?.modelName || '', 'TP-Link Tapo'),
        suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Appareil Tapo (${input.ip})`),
      };
    }
    return {
      brand: 'wifi_client',
      category: 'client',
      vendor: 'TP-Link',
      protocol: 'OUI / LAN',
      confidence: 'low',
      model: usableDeviceName(input.ssdp?.modelName || '', 'Appareil TP-Link'),
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Appareil TP-Link (${input.ip})`),
    };
  }

  // Amazon Echo / Alexa
  if (AMAZON_OUIS.has(oui) || /\b(alexa|echo)\b/.test(lowerHint)) {
    return {
      brand: 'alexa',
      category: 'echo',
      vendor: 'Amazon',
      protocol: 'Echo / LAN',
      confidence: AMAZON_OUIS.has(oui) ? 'high' : 'medium',
      model: input.ssdp?.modelName || 'Amazon Echo',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Amazon Echo (${input.ip})`),
    };
  }

  // Generic IoT Vendor OUI lookup
  const smartVendor = SMART_VENDOR_OUIS.get(oui);
  if (smartVendor) {
    const isLight = smartVendor.defaultCategory === 'bulb' || /\b(bulb|lamp|light|led|ampoule|lumiere|lumière)\b/.test(lowerHint);
    const category: DeviceCategory = isLight ? 'bulb' : smartVendor.defaultCategory;
    const catLabel = category === 'bulb' ? 'Lumière' : category === 'sensor' ? 'Capteur' : 'Prise';
    return {
      brand: smartVendor.defaultBrand,
      category,
      vendor: smartVendor.vendor,
      protocol: smartVendor.protocolHint,
      confidence: 'medium',
      model: input.model || input.ssdp?.modelName || smartVendor.vendor,
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `${catLabel} ${smartVendor.vendor} (${input.ip})`),
    };
  }

  // Fallback router or generic Wi-Fi client
  if (isRouterIp || /\b(router|gateway|livebox|freebox|bbox|home hub|giga hub)\b/.test(lowerHint)) {
    return {
      brand: 'tplink',
      category: 'router',
      vendor: input.ssdp?.manufacturer || 'Passerelle Wi-Fi',
      protocol: 'HTTP / SSDP',
      confidence: isRouterIp ? 'medium' : 'low',
      model: input.ssdp?.modelName || 'Routeur / Passerelle',
      suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Passerelle / Routeur (${input.ip})`),
    };
  }

  return {
    brand: 'wifi_client',
    category: 'client',
    vendor: input.ssdp?.manufacturer || 'Client Wi-Fi',
    protocol: ports.includes(443) ? 'HTTPS' : ports.includes(80) ? 'HTTP' : 'ARP / LAN',
    confidence: 'low',
    model: input.ssdp?.modelName || (ports.includes(443) ? 'Hôte HTTPS' : 'Client Wi-Fi'),
    suggestedName: usableDeviceName(input.ssdp?.friendlyName || '', `Équipement Wi-Fi (${input.ip})`),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
    return 'protocole local KLAP requis (activez « Compatibilité tierce » dans l’app Tapo → Moi → Services tiers)';
  }
  if (/handshake1 failed:\s*http\s*400/i.test(error)) {
    return 'requête locale KLAP rejetée (HTTP 400) — vérifiez « Compatibilité tierce » dans l’app Tapo (Moi → Services tiers) et l’IP locale de l’ampoule';
  }
  if (/403|forbidden/i.test(error)) {
    return 'accès local KLAP refusé par l’appareil (activez « Compatibilité tierce » dans l’app Tapo → Moi → Services tiers)';
  }
  if (/third-party compatibility disabled/i.test(error)) {
    return '« Compatibilité tierce » désactivée sur l’ampoule (app Tapo → Moi → Services tiers → activer Compatibilité tierce)';
  }
  if (/email or password incorrect|invalid credentials/i.test(error)) {
    return 'identifiants locaux refusés par l’appareil (vérifiez le mot de passe TP-Link et activez « Compatibilité tierce » dans l’app Tapo → Moi → Services tiers)';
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

export function isUsableLanIpv4(ip: string): boolean {
  if (!net.isIPv4(ip)) return false;
  const first = Number(ip.split('.')[0]);
  if (first === 0 || first === 127 || first >= 224) return false;
  if (ip.startsWith('169.254.')) return false;
  return true;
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
      if (!isUsableLanIpv4(rinfo.address)) return;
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
      if (msg.length <= 16 || !isUsableLanIpv4(rinfo.address)) return;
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

// ==================== ONVIF WS-DISCOVERY (PORT 3702) & STREAM URI ====================
function buildOnvifSoapEnvelope(bodyXml: string, user = '', pass = ''): string {
  let securityHeader = '';
  if (user) {
    const nonceBytes = crypto.randomBytes(16);
    const nonceB64 = nonceBytes.toString('base64');
    const created = new Date().toISOString();
    const digest = crypto
      .createHash('sha1')
      .update(Buffer.concat([nonceBytes, Buffer.from(created, 'utf8'), Buffer.from(pass || '', 'utf8')]))
      .digest('base64');
    securityHeader = `<s:Header><Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${user.replace(/[<>&]/g, '')}</Username><Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd#Base64Binary">${nonceB64}</Nonce><Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
            xmlns:trt="http://www.onvif.org/ver10/media/wsdl"
            xmlns:tt="http://www.onvif.org/ver10/schema"
            xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
  ${securityHeader}
  <s:Body>${bodyXml}</s:Body>
</s:Envelope>`;
}

function postOnvifSoap(targetUrl: string, soapXml: string, action: string, timeoutMs = 1800): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(targetUrl);
      const client = parsed.protocol === 'https:' ? https : http;
      const payload = Buffer.from(soapXml, 'utf8');
      const req = client.request(
        parsed,
        {
          method: 'POST',
          timeout: timeoutMs,
          rejectUnauthorized: false,
          headers: {
            'Content-Type': `application/soap+xml; charset=utf-8; action="${action}"`,
            'Content-Length': payload.length,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => {
            if (chunks.reduce((acc, b) => acc + b.length, 0) < 65536) chunks.push(c);
          });
          res.on('end', () => {
            if ((res.statusCode || 500) >= 400) {
              resolve(null);
              return;
            }
            resolve(Buffer.concat(chunks).toString('utf8'));
          });
        }
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.write(payload);
      req.end();
    } catch {
      resolve(null);
    }
  });
}

export async function discoverOnvifStreamUri(
  xaddrOrIp: string,
  user = '',
  pass = ''
): Promise<{ streamUrl: string; snapshotUrl: string }> {
  const candidates = xaddrOrIp.startsWith('http://') || xaddrOrIp.startsWith('https://')
    ? [xaddrOrIp]
    : [
        `http://${xaddrOrIp}:2020/onvif/device_service`,
        `http://${xaddrOrIp}:80/onvif/device_service`,
        `http://${xaddrOrIp}:8000/onvif/device_service`,
        `http://${xaddrOrIp}:8080/onvif/device_service`,
      ];

  for (const deviceUrl of candidates) {
    const capsXml = await postOnvifSoap(
      deviceUrl,
      buildOnvifSoapEnvelope(
        '<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>',
        user,
        pass
      ),
      'http://www.onvif.org/ver10/device/wsdl/GetCapabilities',
      1500
    );
    const mediaXAddr =
      capsXml?.match(/<[^>]*Media[^>]*>[\s\S]*?<[^>]*XAddr[^>]*>([^<]+)<\/[^>]*XAddr>/i)?.[1]?.trim() ||
      deviceUrl.replace(/device_service$/i, 'media_service');

    const profilesXml = await postOnvifSoap(
      mediaXAddr,
      buildOnvifSoapEnvelope('<trt:GetProfiles/>', user, pass),
      'http://www.onvif.org/ver10/media/wsdl/GetProfiles',
      1600
    );
    if (!profilesXml) continue;

    const tokenMatches = Array.from(profilesXml.matchAll(/<[^>]*Profiles[^>]*token="([^"]+)"/gi)).map((m) => m[1]);
    if (tokenMatches.length === 0) continue;

    let foundStream = '';
    let foundSnap = '';
    for (const token of tokenMatches.slice(0, 2)) {
      if (!foundStream) {
        const uriXml = await postOnvifSoap(
          mediaXAddr,
          buildOnvifSoapEnvelope(
            `<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup><trt:ProfileToken>${token}</trt:ProfileToken></trt:GetStreamUri>`,
            user,
            pass
          ),
          'http://www.onvif.org/ver10/media/wsdl/GetStreamUri',
          1600
        );
        const uri = uriXml?.match(/<[^>]*Uri[^>]*>([^<]+)<\/[^>]*Uri>/i)?.[1]?.trim().replace(/&amp;/g, '&');
        if (uri && uri.startsWith('rtsp://')) {
          foundStream = uri;
        }
      }
      if (!foundSnap) {
        const snapXml = await postOnvifSoap(
          mediaXAddr,
          buildOnvifSoapEnvelope(
            `<trt:GetSnapshotUri><trt:ProfileToken>${token}</trt:ProfileToken></trt:GetSnapshotUri>`,
            user,
            pass
          ),
          'http://www.onvif.org/ver10/media/wsdl/GetSnapshotUri',
          1200
        );
        const snap = snapXml?.match(/<[^>]*Uri[^>]*>([^<]+)<\/[^>]*Uri>/i)?.[1]?.trim().replace(/&amp;/g, '&');
        if (snap && (snap.startsWith('http://') || snap.startsWith('https://'))) {
          foundSnap = snap;
        }
      }
      if (foundStream && foundSnap) break;
    }

    if (foundStream || foundSnap) {
      return { streamUrl: foundStream, snapshotUrl: foundSnap };
    }
  }

  return { streamUrl: '', snapshotUrl: '' };
}

async function discoverOnvifCameras(): Promise<DiscoveredHardware[]> {
  const discoveredRaw = await new Promise<Array<{ ip: string; xaddr: string; hardwareModel: string; isTapo: boolean }>>((resolve) => {
    const found = new Map<string, { ip: string; xaddr: string; hardwareModel: string; isTapo: boolean }>();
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
      if (!isUsableLanIpv4(ip)) return;
      const firstXAddr = xaddrs.trim().split(/\s+/).find((u) => u.startsWith('http')) || '';
      const isTapo = hardwareModel.toLowerCase().includes('tapo') || xaddrs.includes(':2020');

      found.set(ip, { ip, xaddr: firstXAddr, hardwareModel, isTapo });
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

  const resolvedCameras = await Promise.all(
    discoveredRaw.map(async (entry): Promise<DiscoveredHardware> => {
      const displayName = entry.isTapo && !entry.hardwareModel.toLowerCase().includes('tapo')
        ? `Caméra Tapo ${entry.hardwareModel}`
        : entry.hardwareModel;
      const probed = entry.xaddr ? await discoverOnvifStreamUri(entry.xaddr) : { streamUrl: '', snapshotUrl: '' };

      return {
        key: entry.ip,
        name: `${displayName} (${entry.ip})`,
        brand: 'camera',
        category: 'camera',
        room: 'Wi-Fi Local',
        ipAddress: entry.ip,
        macAddress: entry.ip,
        wifiBand: '2.4 GHz',
        isOn: true,
        powerWatts: 4.5,
        brightness: 100,
        signalDbm: -50,
        streamUrl: probed.streamUrl || `rtsp://${entry.ip}:554/stream1`,
        snapshotUrl: probed.snapshotUrl || '',
        source: 'onvif',
        externalId: `onvif-${entry.ip}`,
        model: entry.hardwareModel,
      };
    })
  );

  return resolvedCameras;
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

async function discoverWizUdp(broadcastTargets: string[], timeoutMs = 1300): Promise<DiscoveredHardware[]> {
  return new Promise((resolve) => {
    const found = new Map<string, DiscoveredHardware>();
    const socket = dgram.createSocket('udp4');
    const payload = Buffer.from(JSON.stringify({ method: 'getPilot', params: {} }));

    const done = () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(Array.from(found.values()));
    };

    socket.on('error', () => done());
    socket.on('message', (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString('utf8')) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || !isRecord(parsed.result)) return;
        const result = parsed.result;
        const mac = typeof result.mac === 'string' && result.mac ? normalizeMac(result.mac) : rinfo.address;
        const stateOn = typeof result.state === 'boolean' ? result.state : true;
        const dimming = typeof result.dimming === 'number' ? Math.max(1, Math.min(100, Math.round(result.dimming))) : 100;
        const moduleName = typeof result.moduleName === 'string' ? result.moduleName : 'Ampoule WiZ';
        const isPlug = /socket|plug/i.test(moduleName);
        found.set(rinfo.address, {
          key: mac,
          name: `${isPlug ? 'Prise' : 'Ampoule'} WiZ (${rinfo.address})`,
          brand: 'wifi_client',
          category: isPlug ? 'plug' : 'bulb',
          room: 'Wi-Fi Local',
          ipAddress: rinfo.address,
          macAddress: mac,
          wifiBand: '2.4 GHz',
          isOn: stateOn,
          powerWatts: isPlug ? 0 : 8.5,
          brightness: dimming,
          signalDbm: typeof result.rssi === 'number' ? result.rssi : -50,
          streamUrl: '',
          snapshotUrl: '',
          source: 'lan_scan',
          externalId: `wiz-${mac}`,
          model: moduleName,
          vendor: 'WiZ',
          protocol: 'WiZ UDP 38899',
          confidence: 'high',
          ports: [38899],
        });
      } catch {
        // ignore malformed packets
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        for (const target of broadcastTargets) {
          socket.send(payload, 0, payload.length, 38899, target, () => {
            // ignore send errors
          });
        }
      } catch {
        // ignore
      }
      setTimeout(done, timeoutMs);
    });
  });
}

async function probeHostPorts(ip: string): Promise<number[]> {
  const ports = [80, 443, 554, 2020, 6668, 8000, 8080, 8081, 8554, 9999, 55443];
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

  const [kasaDevices, tdpDevices, onvifCameras, wizDevices, ssdpMeta] = await Promise.all([
    isCloudSandbox ? Promise.resolve([]) : discoverKasaUdp(broadcastTargets),
    isCloudSandbox ? Promise.resolve([]) : discoverTapoTdpUdp(broadcastTargets),
    isCloudSandbox ? Promise.resolve([]) : discoverOnvifCameras(),
    isCloudSandbox ? Promise.resolve([]) : discoverWizUdp(broadcastTargets),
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
      const mergedPorts = Array.from(new Set([...(prev.ports || []), ...(dev.ports || [])]));
      byIp.set(dev.ipAddress, {
        ...prev,
        ...dev,
        name: dev.source === 'kasa_lan' || dev.source === 'onvif' ? dev.name : prev.name,
        macAddress: dev.macAddress.includes(':') ? dev.macAddress : prev.macAddress,
        streamUrl: dev.streamUrl || prev.streamUrl,
        snapshotUrl: dev.snapshotUrl || prev.snapshotUrl,
        model: dev.model || prev.model,
        vendor: dev.vendor || prev.vendor,
        protocol: dev.protocol || prev.protocol,
        confidence: dev.confidence || prev.confidence,
        ports: mergedPorts,
      });
    }
  };

  for (const d of tdpDevices) {
    mergeDevice({
      ...d,
      vendor: d.vendor || 'TP-Link Tapo',
      protocol: d.protocol || 'Tapo TDP UDP',
      confidence: d.confidence || 'high',
      ports: d.ports || subnetPorts.get(d.ipAddress) || [],
    });
  }
  for (const d of kasaDevices) {
    mergeDevice({
      ...d,
      vendor: d.vendor || 'TP-Link Kasa',
      protocol: d.protocol || 'Kasa UDP 9999',
      confidence: d.confidence || 'high',
      ports: d.ports || subnetPorts.get(d.ipAddress) || [9999],
    });
  }
  for (const d of onvifCameras) {
    mergeDevice({
      ...d,
      vendor: d.vendor || 'ONVIF',
      protocol: d.protocol || 'ONVIF / RTSP',
      confidence: d.confidence || 'high',
      ports: d.ports || subnetPorts.get(d.ipAddress) || [],
    });
  }
  for (const d of wizDevices) mergeDevice(d);

  // Inspect ARP + Open Port hosts not yet categorized by UDP
  const candidateIps = new Set<string>([...subnetPorts.keys(), ...arpMacs.keys()]);
  await Promise.all(
    Array.from(candidateIps).map(async (ip) => {
      if (byIp.has(ip)) return;
      const ports = subnetPorts.get(ip) || [];
      const mac = arpMacs.get(ip) || ip;
      const ssdp = ssdpMeta.get(ip);

      let httpHint = '';
      if (ports.includes(80) || ports.includes(443)) {
        httpHint = await probeHttpTitle(ip, ports.includes(80) ? 80 : 443);
      } else if (ports.includes(8081)) {
        httpHint = await probeHttpTitle(ip, 8081);
      }

      const cls = classifySmartWifiDevice({ ip, mac, ports, httpHint, ssdp });
      if (ports.length === 0 && cls.confidence === 'low' && cls.category === 'client') {
        return;
      }

      const isRouter = cls.category === 'router';
      const externalPrefix =
        cls.brand === 'camera'
          ? 'cam'
          : cls.brand === 'tplink'
            ? 'tplink'
            : cls.brand === 'tapo'
              ? 'tapo'
              : cls.brand === 'alexa'
                ? 'alexa'
                : 'lan';

      mergeDevice({
        key: mac,
        name: cls.suggestedName,
        brand: cls.brand,
        category: cls.category,
        room: isRouter ? 'Réseau Principal' : 'Wi-Fi Local',
        ipAddress: ip,
        macAddress: mac,
        wifiBand: isRouter ? 'Ethernet' : cls.category === 'echo' ? '5 GHz' : '2.4 GHz',
        isOn: true,
        powerWatts: isRouter ? 14.0 : cls.category === 'bulb' ? 8.5 : cls.category === 'camera' || cls.category === 'echo' ? 4.5 : cls.category === 'plug' ? 10.0 : 0,
        brightness: cls.category === 'echo' ? 70 : 100,
        signalDbm: isRouter ? -32 : -50,
        streamUrl: cls.streamUrl || '',
        snapshotUrl: '',
        source: 'lan_scan',
        externalId: `${externalPrefix}-${mac}`,
        model: cls.model,
        vendor: cls.vendor,
        protocol: cls.protocol,
        confidence: cls.confidence,
        ports,
      });
    })
  );

  return {
    devices: Array.from(byIp.values()),
    scannedSubnets: activeSubnets.map((s) => s.cidr),
    isCloudSandbox,
    notes,
  };
}

// ==================== TAPO CAMERA LOCAL HTTPS (:443) PRIVACY MODE ====================
export interface TapoCameraSession {
  stok: string;
  encrypted: boolean;
  lsk?: Buffer;
  ivb?: Buffer;
  seq?: number;
  passwordHash?: string;
  cnonce?: string;
}

export function deriveTapoCameraKeys(
  password: string,
  cnonce: string,
  nonce: string,
  startSeq: number
): { passwordHash: string; hashedKey: string; lsk: Buffer; ivb: Buffer; seq: number } {
  const sha256Upper = (val: string) => crypto.createHash('sha256').update(val).digest('hex').toUpperCase();
  const passwordHash = sha256Upper(password);
  const hashedKey = sha256Upper(`${cnonce}${passwordHash}${nonce}`);
  const lsk = crypto.createHash('sha256').update(`lsk${cnonce}${nonce}${hashedKey}`).digest().subarray(0, 16);
  const ivb = crypto.createHash('sha256').update(`ivb${cnonce}${nonce}${hashedKey}`).digest().subarray(0, 16);
  return { passwordHash, hashedKey, lsk, ivb, seq: startSeq };
}

export function encryptTapoCameraRequest(
  session: Required<Pick<TapoCameraSession, 'lsk' | 'ivb' | 'passwordHash' | 'cnonce'>> & { seq: number },
  command: Record<string, unknown>
): { body: Record<string, unknown>; payload: string; tapoTag: string; seq: number } {
  const sha256Upper = (val: string) => crypto.createHash('sha256').update(val).digest('hex').toUpperCase();
  const plaintext = JSON.stringify(command);
  const cipher = crypto.createCipheriv('aes-128-cbc', session.lsk, session.ivb);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
  const body = { method: 'securePassthrough', params: { request: encrypted } };
  const payload = JSON.stringify(body);
  const seq = session.seq;
  const tagKey = sha256Upper(`${session.passwordHash}${session.cnonce}`);
  const tapoTag = sha256Upper(`${tagKey}${payload}${seq}`);
  return { body, payload, tapoTag, seq };
}

export function decryptTapoCameraResponse(
  session: Pick<TapoCameraSession, 'lsk' | 'ivb'>,
  encryptedB64: string
): Record<string, unknown> {
  if (!session.lsk || !session.ivb) {
    throw new Error('Clés de session Tapo manquantes pour déchiffrer la réponse.');
  }
  const decipher = crypto.createDecipheriv('aes-128-cbc', session.lsk, session.ivb);
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedB64, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(decrypted) as Record<string, unknown>;
}

function postTapoCameraHttps(
  ip: string,
  stokPath: string,
  body: Record<string, unknown>,
  timeoutMs = 2500,
  extraHeaders?: Record<string, string>
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        hostname: ip,
        port: 443,
        path: stokPath,
        method: 'POST',
        rejectUnauthorized: false,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(extraHeaders || {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            const parsed = JSON.parse(text) as Record<string, unknown>;
            resolve(parsed);
          } catch {
            reject(new Error('Réponse invalide de la caméra Tapo'));
          }
        });
      }
    );
    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy(new Error('Délai expiré lors de la connexion HTTPS caméra Tapo'));
    });
    req.write(payload);
    req.end();
  });
}

async function sendTapoCameraCommand(
  ip: string,
  session: TapoCameraSession,
  command: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const stokPath = `/stok=${encodeURIComponent(session.stok)}/ds`;
  if (!session.encrypted || !session.lsk || !session.ivb || !session.passwordHash || !session.cnonce) {
    return postTapoCameraHttps(ip, stokPath, command);
  }
  const currentSeq = session.seq ?? 0;
  const wrapped = encryptTapoCameraRequest(
    {
      lsk: session.lsk,
      ivb: session.ivb,
      passwordHash: session.passwordHash,
      cnonce: session.cnonce,
      seq: currentSeq,
    },
    command
  );
  session.seq = currentSeq + 1;
  const rawResp = await postTapoCameraHttps(ip, stokPath, wrapped.body, 2500, {
    Tapo_tag: wrapped.tapoTag,
    Seq: String(wrapped.seq),
  });
  const result = isRecord(rawResp.result) ? rawResp.result : {};
  if (typeof result.response === 'string' && result.response) {
    try {
      return decryptTapoCameraResponse(session, result.response);
    } catch {
      return rawResp;
    }
  }
  return rawResp;
}

const cameraAuthCooldowns = new Map<string, { until: number; reason: string; isLockout?: boolean }>();

function extractCameraSecLeft(resp: Record<string, unknown>): number {
  const result = isRecord(resp.result) ? resp.result : {};
  const data = isRecord(result.data) ? result.data : (isRecord(resp.data) ? resp.data : {});
  const sec = Number(data.sec_left ?? result.sec_left ?? 0);
  return Number.isFinite(sec) && sec > 0 ? Math.min(sec, 3600) : 0;
}

function formatCameraLockoutError(secLeft: number): string {
  if (secLeft > 0) {
    const mins = Math.max(1, Math.ceil(secLeft / 60));
    return `Caméra Tapo temporairement verrouillée (-40404) suite à trop de tentatives. Patientez ~${mins} min avant de réessayer.`;
  }
  return 'Caméra Tapo temporairement verrouillée (-40404) suite à des tentatives refusées. Patientez quelques minutes ou vérifiez le mot de passe TP-Link.';
}

function recordCameraLockout(ip: string, secLeft: number): string {
  const waitMs = secLeft > 0 ? secLeft * 1000 : 5 * 60_000;
  const reason = formatCameraLockoutError(secLeft);
  cameraAuthCooldowns.set(ip, { until: Date.now() + waitMs, reason, isLockout: true });
  return reason;
}

function recordCameraAuthRejection(ip: string, code: number): string {
  const reason = `Authentification caméra Tapo refusée (code ${code}). Vérifiez le mot de passe TP-Link avant de réessayer.`;
  cameraAuthCooldowns.set(ip, { until: Date.now() + 3 * 60_000, reason, isLockout: false });
  return reason;
}

function getActiveCameraCooldown(ip: string): string | null {
  const entry = cameraAuthCooldowns.get(ip);
  if (!entry) return null;
  if (Date.now() >= entry.until) {
    cameraAuthCooldowns.delete(ip);
    return null;
  }
  if (entry.isLockout === false) {
    return entry.reason;
  }
  const secLeft = Math.ceil((entry.until - Date.now()) / 1000);
  return formatCameraLockoutError(secLeft);
}

async function loginTapoCameraHttps(ip: string, password: string): Promise<TapoCameraSession> {
  const activeCooldown = getActiveCameraCooldown(ip);
  if (activeCooldown) {
    throw new Error(activeCooldown);
  }

  const md5Upper = (val: string) => crypto.createHash('md5').update(val).digest('hex').toUpperCase();
  const sha256Upper = (val: string) => crypto.createHash('sha256').update(val).digest('hex').toUpperCase();

  // Tapo's local HTTPS control API on port 443 always uses username "admin" with the TP-Link account password.
  const resp = await postTapoCameraHttps(ip, '/', {
    method: 'login',
    params: {
      hashed: true,
      username: 'admin',
      password: md5Upper(password),
    },
  });

  const errCode = Number(resp.error_code ?? -1);
  const result = isRecord(resp.result) ? resp.result : {};
  const data = isRecord(result.data) ? result.data : {};
  const directStok =
    typeof result.stok === 'string' && result.stok
      ? result.stok
      : typeof data.stok === 'string' && data.stok
        ? data.stok
        : '';
  if (errCode === 0 && directStok) {
    cameraAuthCooldowns.delete(ip);
    return { stok: directStok, encrypted: false };
  }

  const innerCode = Number(data.code ?? 0);
  if (errCode === -40404 || innerCode === -40404) {
    throw new Error(recordCameraLockout(ip, extractCameraSecLeft(resp)));
  }

  const nonce = typeof data.nonce === 'string' ? data.nonce : '';
  const encTypes = Array.isArray(data.encrypt_type) ? data.encrypt_type.map(String) : [];

  if (nonce && (encTypes.length === 0 || encTypes.includes('3'))) {
    const passHash = sha256Upper(password);
    const cnonce = crypto.randomBytes(8).toString('hex').toUpperCase();
    const digestPasswd = `${sha256Upper(`${passHash}${cnonce}${nonce}`)}${cnonce}${nonce}`;
    const shaResp = await postTapoCameraHttps(ip, '/', {
      method: 'login',
      params: {
        encrypt_type: '3',
        username: 'admin',
        digest_passwd: digestPasswd,
        cnonce,
      },
    });
    const shaCode = Number(shaResp.error_code ?? -1);
    const shaResult = isRecord(shaResp.result) ? shaResp.result : {};
    const shaData = isRecord(shaResult.data) ? shaResult.data : {};
    const shaStok =
      typeof shaResult.stok === 'string' && shaResult.stok
        ? shaResult.stok
        : typeof shaData.stok === 'string' && shaData.stok
          ? shaData.stok
          : '';
    if (shaCode === 0 && shaStok) {
      cameraAuthCooldowns.delete(ip);
      const rawStartSeq = shaResult.start_seq ?? shaData.start_seq;
      const startSeq = Number(rawStartSeq);
      if (rawStartSeq !== undefined && Number.isFinite(startSeq)) {
        const derived = deriveTapoCameraKeys(password, cnonce, nonce, startSeq);
        return {
          stok: shaStok,
          encrypted: true,
          lsk: derived.lsk,
          ivb: derived.ivb,
          seq: derived.seq,
          passwordHash: derived.passwordHash,
          cnonce,
        };
      }
      return { stok: shaStok, encrypted: false };
    }
    if (shaCode === -40404 || Number(shaData.code ?? 0) === -40404) {
      throw new Error(recordCameraLockout(ip, extractCameraSecLeft(shaResp)));
    }
    if (shaCode === -40401 || shaCode === -40413) {
      throw new Error(recordCameraAuthRejection(ip, shaCode));
    }
    throw new Error(`Caméra Tapo code ${shaCode}`);
  }

  if (errCode === -40401 || errCode === -40413) {
    throw new Error(recordCameraAuthRejection(ip, errCode));
  }
  throw new Error(`Caméra Tapo code ${errCode}`);
}

export async function readTapoLocalCameraPrivacy(
  ip: string,
  tapoPassword: string,
  _cameraUser = ''
): Promise<boolean | null> {
  if (!isUsableLanIpv4(ip) || !tapoPassword) return null;
  if (getActiveCameraCooldown(ip)) return null;
  try {
    if (!(await probeTcpPort(ip, 443, 500))) return null;
    const session = await loginTapoCameraHttps(ip, tapoPassword);
    const resp = await sendTapoCameraCommand(ip, session, {
      method: 'get',
      lens_mask: { name: ['lens_mask_info'] },
    });
    if (Number(resp.error_code ?? 0) !== 0) return null;
    const resultObj = isRecord(resp.result) ? resp.result : {};
    const lensMask = isRecord(resp.lens_mask)
      ? resp.lens_mask
      : isRecord(resultObj.lens_mask)
        ? resultObj.lens_mask
        : {};
    const info = isRecord(lensMask.lens_mask_info) ? lensMask.lens_mask_info : {};
    if (typeof info.enabled === 'string') {
      return info.enabled.toLowerCase() === 'on';
    }
  } catch {
    // Best-effort probe; cooldown is already recorded on -40404
  }
  return null;
}

export async function controlTapoLocalCameraPrivacy(
  ip: string,
  password: string,
  privacyMode: boolean,
  _cameraUser = ''
): Promise<void> {
  const session = await loginTapoCameraHttps(ip, password);
  const enabledStr = privacyMode ? 'on' : 'off';
  const resp = await sendTapoCameraCommand(ip, session, {
    method: 'set',
    lens_mask: {
      lens_mask_info: {
        enabled: enabledStr,
      },
    },
  });
  let code = Number(resp.error_code ?? 0);
  if (code !== 0) {
    if (code === -40404) {
      throw new Error(recordCameraLockout(ip, extractCameraSecLeft(resp)));
    }
    if (code === -40401 || code === -40413) {
      throw new Error(`Session caméra Tapo refusée (code ${code}).`);
    }
    const fallbackResp = await sendTapoCameraCommand(ip, session, {
      method: 'setLensMaskConfig',
      params: {
        lens_mask: {
          enabled: enabledStr,
        },
      },
    }).catch(() => ({} as Record<string, unknown>));
    code = Number(fallbackResp.error_code ?? code);
    if (code !== 0) {
      throw new Error(`La caméra Tapo a refusé le changement de mode privé (code ${code}).`);
    }
  }
}

export interface LocalTapoFirmwareCheckResult {
  supported: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseDate: string;
  releaseNote: string;
  canInstall: boolean;
  detail: string;
  model?: string;
  source: 'tapo_local' | 'tapo_camera';
}

export async function checkTapoLocalFirmware(opts: {
  ipAddress: string;
  category: DeviceCategory;
  tapoEmail: string;
  tapoPassword: string;
}): Promise<LocalTapoFirmwareCheckResult> {
  if (!isUsableLanIpv4(opts.ipAddress)) {
    throw new Error('Adresse IP locale indisponible.');
  }
  if (!opts.tapoPassword) {
    throw new Error('Identifiants TP-Link Tapo requis pour vérifier ce firmware localement.');
  }

  if (opts.category === 'camera') {
    const session = await loginTapoCameraHttps(opts.ipAddress, opts.tapoPassword);
    let currentVersion = '';
    let model = '';
    try {
      const infoResp = await sendTapoCameraCommand(opts.ipAddress, session, {
        method: 'get',
        device_info: { name: ['basic_info'] },
      });
      const resObj = isRecord(infoResp.result) ? infoResp.result : infoResp;
      const devInfo = isRecord(resObj.device_info) ? resObj.device_info : {};
      const basic = isRecord(devInfo.basic_info) ? devInfo.basic_info : {};
      if (typeof basic.sw_version === 'string') currentVersion = basic.sw_version.trim();
      if (typeof basic.device_model === 'string') model = basic.device_model.trim();
    } catch {
      // Optional device info query
    }

    const fwResp = await sendTapoCameraCommand(opts.ipAddress, session, {
      method: 'get',
      cloud_config: { name: ['check_fw_version', 'upgrade_info'] },
    }).catch(() => ({} as Record<string, unknown>));
    const resObj = isRecord(fwResp.result) ? fwResp.result : fwResp;
    const cloudCfg = isRecord(resObj.cloud_config) ? resObj.cloud_config : {};
    const upgradeInfo = isRecord(cloudCfg.upgrade_info) ? cloudCfg.upgrade_info : {};
    const latestVersion = typeof upgradeInfo.version === 'string'
      ? upgradeInfo.version.trim()
      : typeof upgradeInfo.fw_ver === 'string'
        ? upgradeInfo.fw_ver.trim()
        : '';
    const releaseDate = typeof upgradeInfo.release_date === 'string' ? upgradeInfo.release_date.trim() : '';
    const releaseNote = typeof upgradeInfo.release_log === 'string'
      ? upgradeInfo.release_log.trim().slice(0, 600)
      : '';
    const needFlag = upgradeInfo.need_to_upgrade === true || upgradeInfo.need_to_upgrade === 1;
    const updateAvailable = Boolean(
      needFlag || (latestVersion && currentVersion && latestVersion.split(/\s+/)[0] !== currentVersion.split(/\s+/)[0])
    );

    if (!latestVersion && !needFlag && Number(fwResp.error_code ?? 0) !== 0) {
      return {
        supported: false,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseDate: '',
        releaseNote: '',
        canInstall: false,
        model,
        source: 'tapo_camera',
        detail: currentVersion
          ? `Version actuelle lue en local (${currentVersion}). Vérification distante non exposée.`
          : 'La caméra n’a pas exposé son statut de mise à jour en local.',
      };
    }

    return {
      supported: true,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      updateAvailable,
      releaseDate,
      releaseNote,
      canInstall: updateAvailable,
      model,
      source: 'tapo_camera',
      detail: updateAvailable
        ? `Nouveau firmware caméra disponible (${latestVersion || 'nouvelle version'}).`
        : 'Firmware caméra à jour.',
    };
  }

  const client = await loginTapoLocalStrict(opts.tapoEmail, opts.tapoPassword, opts.ipAddress);
  try {
    const info = await client.getDeviceInfo();
    const currentVersion = typeof info.fw_ver === 'string' ? info.fw_ver.trim() : '';
    const model = typeof info.model === 'string' ? info.model.trim() : '';
    if (!client.rawSend) {
      return {
        supported: false,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseDate: '',
        releaseNote: '',
        canInstall: false,
        model,
        source: 'tapo_local',
        detail: currentVersion
          ? `Version actuelle : ${currentVersion}. Transport KLAP requis pour vérifier la dernière version.`
          : 'Transport KLAP requis pour vérifier la dernière version.',
      };
    }
    const fw = await client.rawSend({ method: 'get_latest_fw' });
    const latestVersion = typeof fw.fw_ver === 'string' ? fw.fw_ver.trim() : '';
    const releaseDate = typeof fw.release_date === 'string' ? fw.release_date.trim() : '';
    const releaseNote = typeof fw.release_note === 'string' ? fw.release_note.trim().slice(0, 600) : '';
    const needFlag = fw.need_to_upgrade === true || fw.need_to_upgrade === 1;
    const updateAvailable = Boolean(
      needFlag || (latestVersion && currentVersion && latestVersion.split(/\s+/)[0] !== currentVersion.split(/\s+/)[0])
    );

    return {
      supported: true,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      updateAvailable,
      releaseDate,
      releaseNote,
      canInstall: updateAvailable,
      model,
      source: 'tapo_local',
      detail: updateAvailable
        ? `Mise à jour disponible (${currentVersion || '?'} → ${latestVersion}).`
        : 'Firmware à jour.',
    };
  } finally {
    client.close?.();
  }
}

export async function installTapoLocalFirmware(opts: {
  ipAddress: string;
  category: DeviceCategory;
  tapoEmail: string;
  tapoPassword: string;
}): Promise<{ ok: boolean; detail: string }> {
  if (!isUsableLanIpv4(opts.ipAddress) || !opts.tapoPassword) {
    throw new Error('Adresse IP locale et mot de passe Tapo requis.');
  }

  if (opts.category === 'camera') {
    const session = await loginTapoCameraHttps(opts.ipAddress, opts.tapoPassword);
    const resp = await sendTapoCameraCommand(opts.ipAddress, session, {
      method: 'do',
      cloud_config: { firmware_download: {} },
    });
    if (Number(resp.error_code ?? 0) !== 0) {
      throw new Error(`La caméra Tapo a refusé la mise à jour (code ${Number(resp.error_code)}).`);
    }
    return {
      ok: true,
      detail: 'Téléchargement et installation du firmware lancés sur la caméra Tapo.',
    };
  }

  const client = await loginTapoLocalStrict(opts.tapoEmail, opts.tapoPassword, opts.ipAddress);
  try {
    if (!client.rawSend) {
      throw new Error('Ce protocole local ne permet pas de lancer fw_download.');
    }
    await client.rawSend({ method: 'fw_download' });
    return {
      ok: true,
      detail: 'Téléchargement et installation du firmware lancés en local sur l’appareil Tapo.',
    };
  } finally {
    client.close?.();
  }
}

export async function getTapoLocalFirmwareProgress(opts: {
  ipAddress: string;
  category: DeviceCategory;
  tapoEmail: string;
  tapoPassword: string;
}): Promise<{
  status: 'idle' | 'downloading' | 'upgrading' | 'complete' | 'error';
  progressPercent: number | null;
  detail: string;
}> {
  if (opts.category === 'camera') {
    const session = await loginTapoCameraHttps(opts.ipAddress, opts.tapoPassword);
    const resp = await sendTapoCameraCommand(opts.ipAddress, session, {
      method: 'get',
      cloud_config: { name: ['upgrade_status'] },
    });
    const resObj = isRecord(resp.result) ? resp.result : resp;
    const cloudCfg = isRecord(resObj.cloud_config) ? resObj.cloud_config : {};
    const st = isRecord(cloudCfg.upgrade_status) ? cloudCfg.upgrade_status : {};
    const rawProgress = Number(st.download_progress ?? st.progress ?? NaN);
    const progressPercent = Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress)))
      : null;
    const rawStatus = String(st.status ?? st.state ?? '').toLowerCase();
    if (/fail|error/.test(rawStatus)) {
      return { status: 'error', progressPercent, detail: 'Échec de la mise à jour caméra.' };
    }
    if (/complete|success/.test(rawStatus) || progressPercent === 100) {
      return { status: 'complete', progressPercent: 100, detail: 'Mise à jour caméra terminée.' };
    }
    return {
      status: rawStatus.includes('upgrad') ? 'upgrading' : 'downloading',
      progressPercent,
      detail: progressPercent !== null
        ? `Mise à jour caméra en cours (${progressPercent} %)`
        : 'Mise à jour caméra en cours…',
    };
  }

  const client = await loginTapoLocalStrict(opts.tapoEmail, opts.tapoPassword, opts.ipAddress);
  try {
    if (!client.rawSend) {
      return { status: 'idle', progressPercent: null, detail: 'Suivi local indisponible.' };
    }
    const res = await client.rawSend({ method: 'get_fw_download_state' });
    const rawStatus = Number(res.status ?? 0);
    const rawProgress = Number(res.download_progress ?? NaN);
    const progressPercent = Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress)))
      : null;
    if (rawStatus < 0) {
      return { status: 'error', progressPercent, detail: `Échec firmware (code ${rawStatus}).` };
    }
    if (rawStatus === 1) {
      return {
        status: 'downloading',
        progressPercent,
        detail: progressPercent !== null ? `Téléchargement (${progressPercent} %)` : 'Téléchargement en cours…',
      };
    }
    if (rawStatus === 2) {
      return {
        status: 'upgrading',
        progressPercent: progressPercent ?? 90,
        detail: 'Installation et redémarrage en cours…',
      };
    }
    if (rawStatus === 3) {
      return { status: 'complete', progressPercent: 100, detail: 'Firmware installé avec succès.' };
    }
    return { status: 'idle', progressPercent, detail: 'Aucune mise à jour en cours.' };
  } finally {
    client.close?.();
  }
}

export async function controlCameraPrivacyMode(opts: {
  ipAddress: string;
  macAddress: string;
  externalId: string;
  deviceName: string;
  model: string;
  authUser: string;
  authPass: string;
  tapoEmail: string;
  tapoPassword: string;
  privacyMode: boolean;
}): Promise<{ applied: boolean; detail?: string }> {
  const { isCloudSandbox } = getLocalNetworkInfo();
  if (net.isIPv4(opts.ipAddress) && !isUsableLanIpv4(opts.ipAddress)) {
    return {
      applied: false,
      detail: `Adresse IP invalide (${opts.ipAddress}). Supprimez cette caméra factice et ajoutez l’IP locale réelle de la caméra.`,
    };
  }
  // Tapo local HTTPS (:443) uses the TP-Link account password, not the RTSP camera account password.
  // Trying authPass after tapoPassword fails accelerates -40404 lockouts.
  const passwords = opts.tapoPassword
    ? [opts.tapoPassword]
    : opts.authPass
      ? [opts.authPass]
      : [];
  let localError = '';

  if (isUsableLanIpv4(opts.ipAddress) && !isCloudSandbox && passwords.length > 0) {
    const activeCooldown = getActiveCameraCooldown(opts.ipAddress);
    if (activeCooldown) {
      localError = activeCooldown;
    } else {
      const port443Open = await probeTcpPort(opts.ipAddress, 443, 550);
      if (port443Open) {
        const tryLocalWithBudget = async (): Promise<boolean> => {
          for (const pwd of passwords) {
            try {
              await controlTapoLocalCameraPrivacy(opts.ipAddress, pwd, opts.privacyMode, opts.authUser);
              return true;
            } catch (err) {
              localError = err instanceof Error ? err.message : String(err);
              if (/ECONNREFUSED|EHOSTUNREACH|Délai expiré|-40404|verrouillée/i.test(localError)) break;
            }
          }
          return false;
        };
        try {
          const okLocal = await Promise.race([
            tryLocalWithBudget(),
            new Promise<boolean>((_, reject) =>
              setTimeout(() => reject(new Error('Délai local HTTPS caméra expiré')), 7_000)
            ),
          ]);
          if (okLocal) {
            return { applied: true, detail: 'Caméra Tapo LAN (HTTPS)' };
          }
        } catch (budgetErr) {
          if (!localError) {
            localError = budgetErr instanceof Error ? budgetErr.message : String(budgetErr);
          }
        }
      } else {
        localError = `Port HTTPS 443 fermé sur ${opts.ipAddress}`;
      }
    }
  }

  if (opts.tapoEmail && opts.tapoPassword) {
    try {
      await controlTapoCloudCameraPrivacy({
        email: opts.tapoEmail,
        password: opts.tapoPassword,
        externalId: opts.externalId,
        macAddress: opts.macAddress,
        ipAddress: opts.ipAddress,
        deviceName: opts.deviceName,
        model: opts.model,
        privacyMode: opts.privacyMode,
      });
      return { applied: true, detail: 'TP-Link Tapo Cloud' };
    } catch (cloudErr) {
      const cloudMsg = cloudErr instanceof Error ? cloudErr.message : String(cloudErr);
      return {
        applied: false,
        detail: localError
          ? `Impossible de modifier le mode privé (${localError} · Cloud : ${cloudMsg}).`
          : `Impossible de modifier le mode privé via TP-Link Cloud (${cloudMsg}).`,
      };
    }
  }

  return {
    applied: false,
    detail: localError
      ? `Mode privé local échoué (${localError}). Connectez votre compte TP-Link Tapo dans Domotique pour le contrôle cloud.`
      : 'Connectez votre compte TP-Link Tapo dans Domotique (ou vérifiez l’IP locale) pour contrôler le mode privé.',
  };
}

// ==================== TP-LINK TAPO CLOUD + LOCAL KLAP SYNC ====================
export async function syncTapoCloudDevices(email: string, password: string): Promise<{
  devices: DiscoveredHardware[];
  cloudTotal: number;
  groups: TapoCloudGroupInfo[];
}> {
  const { subnets, isCloudSandbox } = getLocalNetworkInfo();
  const broadcastTargets = ['255.255.255.255', ...subnets.map((s) => s.broadcast)];
  const [cloudSnapshot, arpMacs, tdpDevices] = await Promise.all([
    listTapoCloudWithRoomsAndGroups(email, password),
    isCloudSandbox ? Promise.resolve(new Map<string, string>()) : readSystemArpTable(),
    isCloudSandbox ? Promise.resolve([] as DiscoveredHardware[]) : discoverTapoTdpUdp(broadcastTargets),
  ]);
  const rawDevices = cloudSnapshot.devices;

  const ipByMac = new Map<string, string>();
  for (const [ip, mac] of arpMacs.entries()) {
    ipByMac.set(normalizeMac(mac), ip);
  }
  for (const tdp of tdpDevices) {
    const tdpMac = normalizeMac(tdp.macAddress);
    if (tdpMac.includes(':') && net.isIPv4(tdp.ipAddress)) {
      ipByMac.set(tdpMac, tdp.ipAddress);
    }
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
    let colorTemp = 4000;
    let hue: number | null = null;
    let saturation: number | null = null;
    let colorHex = '';
    let privacyMode = false;
    let signalDbm = -48;
    let resolvedIp = localIp || 'Tapo Cloud';
    let hasLiveState = false;

    // 1. Try reading live local KLAP telemetry if reachable on LAN
    if (!isCamera && !isSensor && localIp && !isCloudSandbox) {
      try {
        const localDev = await Promise.race([
          loginTapoLocalStrict(email, password, localIp),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3_000)),
        ]);
        const info = await localDev.getDeviceInfo() as unknown as Record<string, unknown>;
        isOn = Boolean(info.device_on);
        hasLiveState = true;
        signalDbm = Number(info.rssi || -48);
        resolvedIp = typeof info.ip === 'string' && info.ip ? info.ip : localIp;
        if (typeof info.brightness === 'number') {
          brightness = Math.max(1, Math.min(100, Math.round(Number(info.brightness))));
        }
        if (typeof info.color_temp === 'number' && info.color_temp >= 2200) {
          colorTemp = Number(info.color_temp);
        }
        if (typeof info.hue === 'number' && typeof info.saturation === 'number' && Number(info.color_temp || 0) === 0) {
          hue = ((Math.round(Number(info.hue)) % 360) + 360) % 360;
          saturation = Math.max(0, Math.min(100, Math.round(Number(info.saturation))));
          colorHex = hsvToHex(hue, saturation, 100);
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

    // 2. Fallback: read real live power/brightness/color from Tapo Cloud passthrough
    const category: DeviceCategory = isCamera ? 'camera' : isBulb ? 'bulb' : isSensor ? 'sensor' : 'plug';
    if (!hasLiveState && !isCamera && !isSensor && d.status === 1) {
      try {
        const cloudState = await Promise.race([
          getTapoCloudDeviceState({
            email,
            password,
            category,
            externalId: d.deviceId,
            macAddress: mac,
            ipAddress: localIp,
            deviceName: d.alias || model,
            model,
          }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
        ]);
        if (cloudState) {
          hasLiveState = true;
          isOn = cloudState.isOn;
          if (typeof cloudState.brightness === 'number') brightness = cloudState.brightness;
          if (typeof cloudState.colorTemp === 'number') colorTemp = cloudState.colorTemp;
          if (cloudState.colorHex) {
            colorHex = cloudState.colorHex;
            hue = cloudState.hue ?? null;
            saturation = cloudState.saturation ?? null;
          } else if (typeof cloudState.colorTemp === 'number') {
            colorHex = '';
            hue = null;
            saturation = null;
          }
          if (typeof cloudState.signalDbm === 'number') signalDbm = cloudState.signalDbm;
          if (cloudState.ip) resolvedIp = cloudState.ip;
        }
      } catch {
        // Leave existing DB state intact when cloud passthrough isn't available
      }
    }

    if (isCamera && localIp && !isCloudSandbox) {
      const localPrivacy = await readTapoLocalCameraPrivacy(localIp, password);
      if (typeof localPrivacy === 'boolean') {
        privacyMode = localPrivacy;
        hasLiveState = true;
        if (localPrivacy) isOn = false;
      }
    }

    const brand: DeviceBrand = isCamera ? 'camera' : 'tapo';

    const alias = typeof d.alias === 'string' ? decodeTapoAlias(d.alias.trim()) : '';
    const syncedRoom = cloudSnapshot.roomsByDeviceId[d.deviceId] || d.roomName?.trim() || 'Compte Tapo';
    const syncedGroups = cloudSnapshot.groupsByDeviceId[d.deviceId] || [];

    mapped.push({
      key: mac,
      name: usableDeviceName(alias, `${model} (${mac.slice(-5)})`),
      brand,
      category,
      room: syncedRoom,
      groups: syncedGroups,
      ipAddress: resolvedIp,
      macAddress: mac,
      wifiBand: '2.4 GHz',
      isOn,
      powerWatts: isOn ? powerWatts : 0.3,
      brightness,
      colorTemp,
      colorHex,
      hue,
      saturation,
      privacyMode,
      signalDbm,
      streamUrl: isCamera && localIp ? `rtsp://${localIp}:554/stream1` : '',
      snapshotUrl: '',
      source: 'tapo_cloud',
      externalId: d.deviceId,
      model,
      hasLiveState,
    });
  }

  return { devices: mapped, cloudTotal: rawDevices.length, groups: cloudSnapshot.groups };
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
  skipAlexaFallback?: boolean;
  patch: {
    isOn?: boolean;
    brightness?: number;
    colorTemp?: number;
    colorHex?: string;
    hue?: number;
    saturation?: number;
  };
}): Promise<{
  applied: boolean;
  detail?: string;
  resolvedIp?: string;
  resolvedExternalId?: string;
  resolvedModel?: string;
}> {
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
    skipAlexaFallback = false,
    patch,
  } = opts;
  const startedAt = Date.now();
  let localError = '';
  const { isCloudSandbox } = getLocalNetworkInfo();
  const color = resolveColorHsv(patch);

  if (brand === 'alexa') {
    let alexaErrDetail = '';
    if (isAlexaConfigured()) {
      if (externalId) {
        try {
          await controlAlexaSmarthomeDevice(externalId, patch, deviceName);
          return { applied: true, detail: 'Amazon Alexa Smart Home', resolvedExternalId: externalId };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Erreur Alexa Smart Home';
          alexaErrDetail = msg;
          if (/introuvable|no_such_endpoint|manquant/i.test(msg) && Date.now() - startedAt < 12_000) {
            const byName = await findAndControlAlexaDeviceByName(deviceName, externalId, patch);
            if (byName.matched && byName.applied && byName.entityId) {
              return { applied: true, detail: byName.detail, resolvedExternalId: byName.entityId };
            }
            if (byName.detail) alexaErrDetail = byName.detail;
          }
        }
      } else {
        const byName = await findAndControlAlexaDeviceByName(deviceName, '', patch);
        if (byName.matched && byName.applied && byName.entityId) {
          return { applied: true, detail: byName.detail, resolvedExternalId: byName.entityId };
        }
        alexaErrDetail = byName.detail || 'Appareil introuvable dans Amazon Alexa Smart Home. Synchronisez Alexa puis réessayez.';
      }
    } else {
      alexaErrDetail = 'Connectez votre compte Amazon Alexa dans Domotique pour commander cet appareil.';
    }

    // Fallback to TP-Link Tapo Cloud if this Alexa-imported bulb/plug is also linked to a configured Tapo account
    if ((category === 'bulb' || category === 'plug') && tapoEmail && tapoPassword && Date.now() - startedAt < 14_000) {
      try {
        const cloudRes = await controlTapoCloudDevice({
          email: tapoEmail,
          password: tapoPassword,
          category,
          externalId: '',
          macAddress,
          ipAddress: net.isIPv4(ipAddress) ? ipAddress : '',
          deviceName,
          model,
          patch,
        });
        return {
          applied: true,
          detail: 'TP-Link Cloud (relais Tapo)',
          resolvedIp: cloudRes.ip && net.isIPv4(cloudRes.ip) ? cloudRes.ip : undefined,
          resolvedModel: cloudRes.model || undefined,
        };
      } catch {
        // Keep primary Alexa diagnostic if Tapo Cloud fallback did not match
      }
    }

    return { applied: false, detail: alexaErrDetail };
  }

  if (brand === 'tplink' && category !== 'plug' && category !== 'bulb' && category !== 'sensor') {
    return { applied: false, detail: 'Les routeurs/répéteurs TP-Link ne peuvent pas être allumés ou éteints à distance.' };
  }

  let resolvedIp = net.isIPv4(ipAddress) ? ipAddress : '';
  if (!resolvedIp && !isCloudSandbox && macAddress && normalizeMac(macAddress).includes(':')) {
    const arp = await Promise.race([
      readSystemArpTable(),
      new Promise<Map<string, string>>((resolve) => setTimeout(() => resolve(new Map()), 1_800)),
    ]);
    const targetMac = normalizeMac(macAddress);
    for (const [ip, arpMac] of arp.entries()) {
      if (normalizeMac(arpMac) === targetMac) {
        resolvedIp = ip;
        break;
      }
    }
  }

  const isKasaModel = /^(HS|KP|KL|LB|EP|KS|KT)\d{2,3}/i.test(model.trim());
  const shouldTryKasaLan =
    Boolean(resolvedIp) &&
    !isCloudSandbox &&
    (source === 'kasa_lan' || isKasaModel || brand === 'tplink' || source === 'manual');

  if (shouldTryKasaLan && resolvedIp) {
    const kasaPortOpen = await probeTcpPort(resolvedIp, 9999, 650);
    if (kasaPortOpen) {
      if (category === 'bulb') {
        const lightState: Record<string, number> = {};
        if (typeof patch.isOn === 'boolean') lightState.on_off = patch.isOn ? 1 : 0;
        else if (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || color) lightState.on_off = 1;
        if (typeof patch.brightness === 'number') lightState.brightness = patch.brightness;
        if (color) {
          lightState.hue = color.hue;
          lightState.saturation = color.saturation;
          lightState.color_temp = 0;
        } else if (typeof patch.colorTemp === 'number') {
          lightState.color_temp = Math.max(2500, Math.min(6500, patch.colorTemp));
        }
        const resp = await sendKasaTcpCommand(resolvedIp, {
          'smartlife.iot.smartbulb.lightingservice': {
            transition_light_state: lightState,
          },
        });
        const service = resp?.['smartlife.iot.smartbulb.lightingservice'] as Record<string, unknown> | undefined;
        const result = service?.transition_light_state as Record<string, unknown> | undefined;
        if (resp && Number(result?.err_code ?? 0) === 0) {
          return { applied: true, detail: 'Kasa LAN', resolvedIp };
        }
        localError = resp ? 'commande refusée par l’ampoule Kasa' : 'ampoule Kasa injoignable';
      } else if (typeof patch.isOn === 'boolean') {
        const resp = await sendKasaTcpCommand(resolvedIp, {
          system: { set_relay_state: { state: patch.isOn ? 1 : 0 } },
        });
        const system = resp?.system as Record<string, unknown> | undefined;
        const result = system?.set_relay_state as Record<string, unknown> | undefined;
        if (resp && Number(result?.err_code ?? 0) === 0) {
          return { applied: true, detail: 'Kasa LAN', resolvedIp };
        }
        localError = resp ? 'commande refusée par Kasa' : 'hôte Kasa injoignable';
      }
    }
  }

  if (brand === 'tapo' || brand === 'tplink' || source === 'tapo_cloud' || source === 'kasa_lan') {
    if (tapoEmail && tapoPassword && resolvedIp && !isCloudSandbox) {
      const tapoPortOpen = await probeTcpPort(resolvedIp, 80, 1_200);
      if (tapoPortOpen) {
        const executeLocalTapo = async () => {
          const dev = await loginTapoLocalStrict(tapoEmail, tapoPassword, resolvedIp);
          try {
            if (patch.isOn === false) {
              await dev.turnOff();
            } else if (patch.isOn === true || typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || color) {
              await dev.turnOn();
            }
            if (category === 'bulb' && color) {
              try {
                const targetLum = typeof patch.brightness === 'number' ? patch.brightness : 100;
                await dev.setHSL(color.hue, color.saturation, targetLum);
              } catch (colorErr) {
                if (typeof patch.isOn !== 'boolean' && typeof patch.brightness !== 'number') {
                  throw colorErr;
                }
              }
            } else {
              if (typeof patch.brightness === 'number' && category === 'bulb') {
                await dev.setBrightness(patch.brightness);
              }
              if (typeof patch.colorTemp === 'number' && category === 'bulb') {
                const clampedTemp = Math.max(2500, Math.min(6500, Math.round(patch.colorTemp)));
                try {
                  await dev.setColour(`${clampedTemp}k`);
                } catch (colorErr) {
                  if (typeof patch.isOn !== 'boolean' && typeof patch.brightness !== 'number') {
                    throw colorErr;
                  }
                }
              }
            }
          } finally {
            dev.close?.();
          }
        };

        const runWithTimeout = (fn: () => Promise<void>, timeoutMs: number) =>
          Promise.race([
            fn(),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Délai local Tapo expiré')), timeoutMs)),
          ]);

        try {
          await runWithTimeout(executeLocalTapo, 5_000);
          return { applied: true, detail: 'Tapo KLAP local', resolvedIp };
        } catch (error) {
          localError = error instanceof Error ? error.message : String(error);
        }
      } else if (!localError) {
        localError = `appareil injoignable sur ${resolvedIp}`;
      }
    }

    let cloudError = '';
    if (tapoEmail && tapoPassword) {
      try {
        const cloudRes = await controlTapoCloudDevice({
          email: tapoEmail,
          password: tapoPassword,
          category,
          externalId,
          macAddress,
          ipAddress: resolvedIp || ipAddress,
          deviceName,
          model,
          patch,
        });
        return {
          applied: true,
          detail: 'TP-Link Cloud',
          resolvedIp: cloudRes.ip && net.isIPv4(cloudRes.ip) ? cloudRes.ip : resolvedIp || undefined,
          resolvedExternalId: cloudRes.deviceId || undefined,
          resolvedModel: cloudRes.model || undefined,
        };
      } catch (error) {
        cloudError = error instanceof Error ? error.message : String(error);
      }
    }

    // Automatic cloud fallback through linked Amazon Alexa Smart Home if Tapo Cloud/LAN couldn't reach it
    let alexaError = '';
    if (!skipAlexaFallback && isAlexaConfigured() && Date.now() - startedAt < 24_000) {
      const alexaFallback = await findAndControlAlexaDeviceByName(deviceName, externalId, patch);
      if (alexaFallback.matched && alexaFallback.applied) {
        return {
          applied: true,
          detail: 'Amazon Alexa (relais Cloud)',
        };
      }
      if (alexaFallback.matched && !alexaFallback.applied && alexaFallback.detail) {
        alexaError = alexaFallback.detail;
      }
    }

    if (!tapoEmail || !tapoPassword) {
      return {
        applied: false,
        detail: localError
          ? `Contrôle local échoué (${humanizeTapoLocalError(localError)}). Connectez votre compte TP-Link Tapo ou Amazon Alexa dans les intégrations.`
          : 'Configurez votre compte TP-Link Tapo (ou Amazon Alexa) dans les intégrations pour commander cet appareil.',
      };
    }

    const formattedCloudError = /-20571|device is offline/i.test(cloudError)
      ? 'appareil hors ligne sur TP-Link Cloud (-20571)'
      : (cloudError || 'échec');
    const localDetail = localError ? ` · réseau local : ${humanizeTapoLocalError(localError)}` : '';
    const alexaDetail = alexaError ? ` · Alexa : ${alexaError}` : '';
    return { applied: false, detail: `TP-Link Cloud : ${formattedCloudError}${localDetail}${alexaDetail}` };
  }

  return { applied: false };
}

export async function probeAndSyncAddedDevice(opts: {
  name: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  ipAddress: string;
  macAddress: string;
  model: string;
  streamUrl: string;
  tapoEmail: string;
  tapoPassword: string;
}): Promise<{
  name: string;
  macAddress: string;
  ipAddress: string;
  model: string;
  isOn: boolean;
  brightness: number;
  signalDbm: number;
  powerWatts: number;
  streamUrl: string;
  source: DeviceSource;
  externalId: string;
  syncedWith: string;
}> {
  const { isCloudSandbox } = getLocalNetworkInfo();
  let resolvedName = opts.name;
  let resolvedMac = normalizeMac(opts.macAddress);
  let resolvedIp = opts.ipAddress.trim();
  let resolvedModel = opts.model.trim();
  let isOn = true;
  let brightness = 100;
  let signalDbm = -48;
  let powerWatts = opts.category === 'plug' ? 18.0 : opts.category === 'bulb' ? 7.5 : 4.5;
  let resolvedStreamUrl = opts.streamUrl.trim();
  let resolvedSource: DeviceSource = 'manual';
  let resolvedExternalId = '';
  let syncedWith = 'Local SysNest';

  // 1. Probe LAN Kasa TCP (port 9999)
  if ((opts.brand === 'tapo' || opts.brand === 'tplink') && net.isIPv4(resolvedIp) && !isCloudSandbox) {
    if (await probeTcpPort(resolvedIp, 9999, 650)) {
      const infoRes = await sendKasaTcpCommand(resolvedIp, { system: { get_sysinfo: {} } }, 1500);
      const info = (infoRes?.system as { get_sysinfo?: Record<string, unknown> } | undefined)?.get_sysinfo;
      if (info) {
        resolvedSource = 'kasa_lan';
        resolvedModel = String(info.model || resolvedModel || 'TP-Link Kasa');
        if (typeof info.alias === 'string' && info.alias.trim() && !opts.name) resolvedName = info.alias.trim();
        if (typeof info.mac === 'string') resolvedMac = normalizeMac(info.mac);
        if (typeof info.deviceId === 'string') resolvedExternalId = info.deviceId;
        if (typeof info.relay_state === 'number') isOn = info.relay_state === 1;
        else if (isRecord(info.light_state)) isOn = Number(info.light_state.on_off ?? 1) === 1;
        if (typeof info.rssi === 'number') signalDbm = info.rssi;
        syncedWith = 'TP-Link Kasa LAN';
      }
    }

    // 2. Probe LAN Tapo KLAP (port 80)
    if (resolvedSource === 'manual' && opts.tapoEmail && opts.tapoPassword && (await probeTcpPort(resolvedIp, 80, 750))) {
      try {
        const dev = await Promise.race([
          loginTapoLocalStrict(opts.tapoEmail, opts.tapoPassword, resolvedIp),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
        ]);
        const info = await dev.getDeviceInfo();
        resolvedSource = 'tapo_cloud';
        resolvedModel = String(info.model || resolvedModel || 'Tapo');
        if (typeof info.mac === 'string' && info.mac) resolvedMac = normalizeMac(info.mac);
        if (typeof info.device_id === 'string' && info.device_id) resolvedExternalId = info.device_id;
        isOn = Boolean(info.device_on);
        if ('brightness' in info && typeof (info as { brightness?: number }).brightness === 'number') {
          brightness = Number((info as { brightness?: number }).brightness);
        }
        if (typeof info.rssi === 'number') signalDbm = info.rssi;
        syncedWith = 'TP-Link Tapo LAN';
      } catch {
        // Fallback to cloud below
      }
    }
  }

  // 3. Match against TP-Link Cloud account if connected
  if ((opts.brand === 'tapo' || opts.brand === 'tplink' || opts.brand === 'camera') && opts.tapoEmail && opts.tapoPassword && !resolvedExternalId) {
    try {
      const cloudList = await listTapoCloudDevices(opts.tapoEmail, opts.tapoPassword);
      const normMac = resolvedMac.replace(/[^A-F0-9]/g, '');
      const normName = opts.name.trim().toLocaleLowerCase();
      const match = cloudList.find((c) => {
        const cMac = normalizeMac(c.deviceMac || '').replace(/[^A-F0-9]/g, '');
        const cAlias = c.alias ? decodeTapoAlias(c.alias).trim().toLocaleLowerCase() : '';
        const cName = (c.deviceName || '').trim().toLocaleLowerCase();
        return (
          (net.isIPv4(resolvedIp) && c.ip === resolvedIp) ||
          (normMac.length === 12 && cMac === normMac) ||
          (normName && (cAlias === normName || cName === normName))
        );
      });
      if (match) {
        resolvedSource = 'tapo_cloud';
        resolvedExternalId = match.deviceId;
        if (match.deviceMac) resolvedMac = normalizeMac(match.deviceMac);
        if (match.ip && net.isIPv4(match.ip)) resolvedIp = match.ip;
        if (match.deviceModel) resolvedModel = match.deviceModel;
        isOn = match.status === 1;
        syncedWith = 'TP-Link Tapo Cloud';
      }
    } catch {
      // Cloud lookup optional
    }
  }

  // 4. Match against Amazon Alexa Smart Home (and run Alexa discovery if brand === 'alexa')
  if ((opts.brand === 'alexa' || ((opts.brand === 'tapo' || opts.brand === 'tplink') && !resolvedExternalId)) && isAlexaConfigured()) {
    try {
      const { getAlexaSmarthomeDevices, discoverAlexaSmarthomeDevices } = await import('./alexaRemote.ts');
      const smartList = opts.brand === 'alexa'
        ? await discoverAlexaSmarthomeDevices().catch(() => getAlexaSmarthomeDevices())
        : await getAlexaSmarthomeDevices();
      const normName = opts.name.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const match = smartList.find((d) =>
        d.name.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === normName
      );
      if (match) {
        resolvedExternalId = match.entityId;
        if (match.model) resolvedModel = match.model;
        if (typeof match.isOn === 'boolean') isOn = match.isOn;
        if (typeof match.brightness === 'number') brightness = match.brightness;
        syncedWith = 'Amazon Alexa Smart Home';
      }
    } catch {
      // Alexa lookup optional
    }
  }

  // 5. Probe Camera RTSP ports if camera
  if (opts.brand === 'camera' && net.isIPv4(resolvedIp) && !isCloudSandbox && !resolvedStreamUrl) {
    const port554 = await probeTcpPort(resolvedIp, 554, 650);
    const port8554 = !port554 ? await probeTcpPort(resolvedIp, 8554, 650) : false;
    if (port554 || port8554) {
      resolvedStreamUrl = `rtsp://${resolvedIp}:${port554 ? 554 : 8554}/stream1`;
      syncedWith = 'Caméra RTSP LAN';
    }
  }

  powerWatts = isOn ? (opts.category === 'plug' ? 18.0 : opts.category === 'bulb' ? Number(((brightness / 100) * 9.5).toFixed(1)) : 4.5) : 0.3;

  return {
    name: resolvedName,
    macAddress: resolvedMac,
    ipAddress: resolvedIp || 'Tapo Cloud',
    model: resolvedModel,
    isOn,
    brightness,
    signalDbm,
    powerWatts,
    streamUrl: resolvedStreamUrl,
    source: resolvedSource,
    externalId: resolvedExternalId,
    syncedWith,
  };
}

// ==================== LIVE CAMERA SNAPSHOT / RTSP FRAME ====================
export function redactRtspCredentials(text: string): string {
  return text.replace(/rtsp:\/\/[^@\s/]+@/gi, 'rtsp://***@');
}

export function injectRtspCredentials(rtspUrl: string, user: string, pass: string): string {
  const trimmed = rtspUrl.trim();
  if (!user || !trimmed.toLowerCase().startsWith('rtsp://')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.username) {
      parsed.username = user;
      parsed.password = pass;
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

export interface RtspStreamCandidate {
  streamUrl: string;
  transport: 'tcp' | 'udp';
}

export function buildCameraRtspCandidates(streamUrl: string, ipAddress: string): RtspStreamCandidate[] {
  const urls: string[] = [];
  const addUrl = (u: string) => {
    const clean = u.trim();
    if (clean.toLowerCase().startsWith('rtsp://') && !urls.includes(clean)) {
      urls.push(clean);
    }
  };

  if (streamUrl) addUrl(streamUrl);
  if (net.isIPv4(ipAddress)) {
    if (urls.length === 0) {
      addUrl(`rtsp://${ipAddress}:554/stream1`);
      addUrl(`rtsp://${ipAddress}:554/stream2`);
    }
  }

  // Generate secondary / substream URL variants for the primary URL
  const base = urls[0];
  if (base) {
    if (/\/stream1(?:$|\?)/i.test(base)) {
      addUrl(base.replace(/\/stream1/i, '/stream2'));
    } else if (/\/h264Preview_01_main/i.test(base)) {
      addUrl(base.replace(/\/h264Preview_01_main/i, '/h264Preview_01_sub'));
    } else if (/\/Streaming\/Channels\/101/i.test(base)) {
      addUrl(base.replace(/\/Streaming\/Channels\/101/i, '/Streaming/Channels/102'));
    } else {
      try {
        const parsed = new URL(base);
        if (!parsed.pathname || parsed.pathname === '/') {
          parsed.pathname = '/stream1';
          addUrl(parsed.toString());
          parsed.pathname = '/stream2';
          addUrl(parsed.toString());
        }
      } catch {
        // Ignore malformed URL
      }
    }
  }

  const candidates: RtspStreamCandidate[] = [];
  for (const url of urls) {
    candidates.push({ streamUrl: url, transport: 'tcp' });
    candidates.push({ streamUrl: url, transport: 'udp' });
  }
  return candidates;
}

export function classifyCameraFfmpegError(rawStderr: string, hasAuthUser: boolean): {
  message: string;
  isAuthError: boolean;
  isNetworkUnreachable: boolean;
} {
  const lower = redactRtspCredentials(rawStderr).toLowerCase();
  if (lower.includes('401') || lower.includes('unauthorized') || lower.includes('authentication')) {
    return {
      message: hasAuthUser
        ? 'Identifiants caméra refusés (401). Vérifiez le Compte caméra dans les paramètres (⚙).'
        : 'Compte caméra requis : créez un Compte caméra dans l’app Tapo (Paramètres → Avancés → Compte de la caméra) et saisissez-le via ⚙.',
      isAuthError: true,
      isNetworkUnreachable: false,
    };
  }
  if (lower.includes('connection refused') || lower.includes('econnrefused')) {
    return {
      message: 'Port RTSP refusé par la caméra. Activez le Compte caméra / ONVIF / RTSP sur la caméra.',
      isAuthError: false,
      isNetworkUnreachable: true,
    };
  }
  if (lower.includes('no route to host') || lower.includes('network is unreachable') || lower.includes('timed out') || lower.includes('etimedout')) {
    return {
      message: 'Caméra injoignable sur le réseau local depuis cet hôte.',
      isAuthError: false,
      isNetworkUnreachable: true,
    };
  }
  if (lower.includes('404') || lower.includes('not found')) {
    return {
      message: 'Chemin de flux RTSP introuvable sur la caméra (vérifiez /stream1 ou /stream2).',
      isAuthError: false,
      isNetworkUnreachable: false,
    };
  }
  return {
    message: !hasAuthUser
      ? 'Flux RTSP indisponible. Renseignez les identifiants Compte caméra via ⚙ ou vérifiez le réseau local.'
      : 'Flux RTSP indisponible. Vérifiez l’adresse RTSP, le réseau local et le compte caméra.',
    isAuthError: false,
    isNetworkUnreachable: false,
  };
}

function isJpegOrImageBuffer(buf: Buffer): boolean {
  if (buf.length < 16) return false;
  // JPEG SOI (FF D8) or PNG (89 50 4E 47)
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  return isJpeg || isPng;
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
        const ct = String(res.headers['content-type'] || '').toLowerCase();
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (c: Buffer) => {
          total += c.length;
          if (total <= 8 * 1024 * 1024) chunks.push(c);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (isJpegOrImageBuffer(buf) || (buf.length > 100 && (ct.includes('image') || ct.includes('octet-stream')))) {
            resolve(buf);
          } else {
            resolve(null);
          }
        });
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

  // 2. Try RTSP frame capture via ffmpeg across primary/substream + TCP/UDP candidates
  let lastStderr = '';
  const candidates = buildCameraRtspCandidates(streamUrl, ipAddress);
  for (const candidate of candidates) {
    const authedRtsp = injectRtspCredentials(candidate.streamUrl, authUser, authPass);
    try {
      const { stdout } = await execFileAsync(
        ffmpegPath || 'ffmpeg',
        [
          '-hide_banner',
          '-loglevel', 'error',
          '-allowed_media_types', 'video',
          '-timeout', '5000000',
          '-analyzeduration', '3500000',
          '-probesize', '2000000',
          '-rtsp_transport', candidate.transport,
          '-i', authedRtsp,
          '-an',
          '-map', '0:v:0',
          '-frames:v', '1',
          '-vf', "scale='min(1280,iw)':-2,format=yuvj420p",
          '-strict', 'unofficial',
          '-q:v', '4',
          '-f', 'image2pipe',
          '-vcodec', 'mjpeg',
          'pipe:1',
        ],
        { encoding: 'buffer', timeout: 6500, maxBuffer: 6 * 1024 * 1024 }
      );
      if (stdout && stdout.length > 100) {
        return { buffer: stdout };
      }
    } catch (err) {
      const stderrBuf = (err as { stderr?: Buffer | string } | null)?.stderr;
      const errMsg = Buffer.isBuffer(stderrBuf) ? stderrBuf.toString('utf8') : String(stderrBuf || '');
      if (errMsg) lastStderr = errMsg;
      const classified = classifyCameraFfmpegError(errMsg, Boolean(authUser));
      // Stop immediately on 401/unreachable so we don't lock out credentials or waste timeouts
      if (classified.isAuthError || classified.isNetworkUnreachable) {
        break;
      }
    }
  }

  // 3. Common HTTP JPEG snapshot paths on Wi-Fi / IP Webcam cameras
  if (net.isIPv4(ipAddress)) {
    const httpCandidates = [
      `http://${ipAddress}/snapshot.jpg`,
      `http://${ipAddress}:8080/shot.jpg`,
      `http://${ipAddress}/jpg/image.jpg`,
      `http://${ipAddress}/cgi-bin/snapshot.cgi`,
      `http://${ipAddress}/snap.jpg`,
    ];
    for (const candidate of httpCandidates) {
      const img = await fetchHttpBinary(candidate, basicAuth);
      if (img && img.length > 100) return { buffer: img };
    }
  }

  const classified = classifyCameraFfmpegError(lastStderr, Boolean(authUser));
  return {
    buffer: null,
    reason: classified.message,
  };
}

export function startCameraMjpegStream(opts: {
  streamUrl: string;
  authUser: string;
  authPass: string;
  transport?: 'tcp' | 'udp';
}) {
  if (!opts.streamUrl.trim().toLowerCase().startsWith('rtsp://')) {
    throw new Error('Une adresse de flux RTSP est requise pour la vidéo en direct.');
  }

  const streamUrl = injectRtspCredentials(opts.streamUrl, opts.authUser, opts.authPass);
  return spawn(ffmpegPath || 'ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-fflags', '+genpts+discardcorrupt+nobuffer',
    '-flags', 'low_delay',
    '-allowed_media_types', 'video',
    '-timeout', '6000000',
    '-analyzeduration', '1500000',
    '-probesize', '1000000',
    '-rtsp_transport', opts.transport || 'tcp',
    '-i', streamUrl,
    '-an',
    '-map', '0:v:0',
    '-vf', "fps=15,scale='min(800,iw)':-2,format=yuvj420p",
    '-strict', 'unofficial',
    '-q:v', '6',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    'pipe:1',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

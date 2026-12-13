import crypto from 'node:crypto';

const API_PATH = '/cgi/json-req';
const API_TIMEOUT_MS = 45_000;

type JsonRecord = Record<string, unknown>;

export interface GigaHubWifiDevice {
  name: string;
  ip: string;
  mac: string;
  band: string | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  downloadedGb: number | null;
  uploadedGb: number | null;
  signalDbm: number | null;
}

export interface GigaHubWifiTraffic {
  source: string;
  updatedAt: string;
  devices: GigaHubWifiDevice[];
}

class GigaHubApiError extends Error {
  constructor(message: string, readonly code = '') {
    super(message);
    this.name = 'GigaHubApiError';
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sha512(value: string): string {
  return crypto.createHash('sha512').update(value, 'utf8').digest('hex');
}

function asString(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 ||
    (typeof value === 'string' && ['1', 'true', 'on', 'active', 'enabled'].includes(value.toLowerCase()));
}

function normalizeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase(),
      normalizeKeys(child),
    ])
  );
}

function recordsFrom(value: unknown, wrapper: string): JsonRecord[] {
  let unwrapped = value;
  if (isRecord(unwrapped) && Object.keys(unwrapped).length === 1 && wrapper in unwrapped) {
    unwrapped = unwrapped[wrapper];
  }
  if (Array.isArray(unwrapped)) return unwrapped.filter(isRecord);
  return isRecord(unwrapped) ? [unwrapped] : [];
}

function normalizeMac(value: unknown): string {
  return asString(value).replace(/[^a-fA-F0-9]/g, '').toUpperCase();
}

function bandFromReference(value: unknown): string | null {
  const reference = asString(value).toUpperCase();
  if (reference.includes('[RADIO2G4]')) return '2.4 GHz';
  if (reference.includes('[RADIO5G]')) return '5 GHz';
  if (reference.includes('[RADIO6G]')) return '6 GHz';
  return null;
}

function encodeXpath(xpath: string): string {
  return encodeURIComponent(xpath)
    .replace(/%2F/gi, '/')
    .replace(/%5B/gi, '[')
    .replace(/%5D/gi, ']')
    .replace(/%40/gi, '@')
    .replace(/%22/gi, '"');
}

function getParameters(response: unknown, index = 0): JsonRecord {
  if (!isRecord(response) || !isRecord(response.reply) || !Array.isArray(response.reply.actions)) {
    throw new GigaHubApiError('Le routeur a renvoyé une réponse invalide.');
  }
  const action = response.reply.actions[index];
  if (!isRecord(action) || !Array.isArray(action.callbacks) || !isRecord(action.callbacks[0])) {
    throw new GigaHubApiError('Le routeur a renvoyé une réponse de session invalide.');
  }
  const parameters = action.callbacks[0].parameters;
  if (!isRecord(parameters)) throw new GigaHubApiError('Le routeur a renvoyé des paramètres invalides.');
  return parameters;
}

function ipFromHost(host: JsonRecord): string {
  return asString(host.ip_address).trim();
}

function hostName(host: JsonRecord, mac: string): string {
  const candidate = [host.user_friendly_name, host.user_host_name, host.host_name]
    .map((name) => asString(name).trim())
    .find((name) => name && !name.includes('\uFFFD'));
  return candidate || mac;
}

interface ClientCounters {
  mac: string;
  name: string;
  band: string | null;
  connectedSince: string;
  signalDbm: number | null;
  sent: number | null;
  received: number | null;
}

interface CounterSample {
  sent: number;
  received: number;
  at: number;
  connectedSince: string;
}

export class GigaHubClient {
  private sessionId: number | null = null;
  private serverNonce = '';
  private requestId = -1;
  private readonly cookies = new Map<string, string>();
  private readonly previousCounters = new Map<string, CounterSample>();
  private pendingRequest = Promise.resolve();

  constructor(
    private readonly host: string,
    private readonly username: string,
    private readonly password: string
  ) {}

  async getWifiTraffic(): Promise<GigaHubWifiTraffic> {
    const request = this.pendingRequest.then(() => this.fetchWifiTraffic());
    this.pendingRequest = request.then(() => undefined, () => undefined);
    return request;
  }

  private async post(actions: JsonRecord[], priority = false): Promise<unknown> {
    const id = ++this.requestId;
    const nonce = crypto.randomInt(0, 500_000);
    const credentialHash = sha512(`${this.username}:${this.serverNonce}:${sha512(this.password)}`);
    const authKey = sha512(`${credentialHash}:${id}:${nonce}:JSON:${API_PATH}`);
    const payload = {
      request: {
        id,
        'session-id': this.sessionId ?? 0,
        priority,
        actions,
        cnonce: nonce,
        'auth-key': authKey,
      },
    };
    const cookieHeader = Array.from(this.cookies.entries()).map(([key, value]) => `${key}=${value}`).join('; ');
    const response = await fetch(`http://${this.host}${API_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SysNest',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: new URLSearchParams({ req: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    const headers = response.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies = headers.getSetCookie?.() ?? [response.headers.get('set-cookie') || ''];
    for (const setCookie of setCookies) {
      const pair = setCookie.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }

    if (response.status === 401 || response.status === 403) {
      throw new GigaHubApiError('Identifiants du Giga Hub refusés.', 'auth');
    }
    if (!response.ok) {
      throw new GigaHubApiError(`Le Giga Hub a répondu avec le statut HTTP ${response.status}.`);
    }

    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new GigaHubApiError('Réponse JSON invalide du Giga Hub; vérifiez son adresse locale.');
    }
    const reply = isRecord(result) && isRecord(result.reply) ? result.reply : null;
    const error = reply && isRecord(reply.error) ? reply.error : null;
    const description = asString(error?.description);
    if (description === 'XMO_INVALID_SESSION_ERR') {
      throw new GigaHubApiError('La session du Giga Hub a expiré.', 'session');
    }
    if (description === 'XMO_AUTHENTICATION_ERR' || description === 'XMO_ACCESS_RESTRICTION_ERR') {
      throw new GigaHubApiError('Identifiants du Giga Hub refusés ou accès administrateur requis.', 'auth');
    }
    if (description && !['XMO_REQUEST_NO_ERR', 'XMO_NO_ERR', 'Ok'].includes(description)) {
      throw new GigaHubApiError(`Erreur du Giga Hub : ${description}`);
    }
    return result;
  }

  private async login(): Promise<void> {
    const result = await this.post([{
      id: 0,
      method: 'logIn',
      parameters: {
        user: this.username,
        persistent: true,
        'session-options': {
          nss: [{ name: 'gtw', uri: 'http://sagemcom.com/gateway-data' }],
          language: 'ident',
          'context-flags': { 'get-content-name': true, 'local-time': true },
          'capability-depth': 2,
          'capability-flags': { name: true, 'default-value': false, restriction: true, description: false },
          'time-format': 'ISO_8601',
          'write-only-string': '_XMO_WRITE_ONLY_',
          'undefined-write-only-string': '_XMO_UNDEFINED_WRITE_ONLY_',
        },
      },
    }], true);
    const parameters = getParameters(result);
    const sessionId = asNumber(parameters.id);
    const serverNonce = asString(parameters.nonce);
    if (sessionId === null || !serverNonce) {
      throw new GigaHubApiError('Connexion au Giga Hub refusée; vérifiez le nom d’utilisateur et le mot de passe.', 'auth');
    }
    this.sessionId = sessionId;
    this.serverNonce = serverNonce;
  }

  private async getValues(paths: Record<string, string>): Promise<Record<string, unknown>> {
    if (this.sessionId === null) await this.login();
    const actions = Object.values(paths).map((xpath, index) => ({
      id: index,
      method: 'getValue',
      xpath: encodeXpath(xpath),
      options: {},
    }));
    try {
      const response = await this.post(actions);
      return Object.fromEntries(
        Object.keys(paths).map((key, index) => {
          const value = getParameters(response, index).value;
          return [key, normalizeKeys(value)];
        })
      );
    } catch (error) {
      if (!(error instanceof GigaHubApiError) || error.code !== 'session') throw error;
      this.sessionId = null;
      this.serverNonce = '';
      this.requestId = -1;
      this.cookies.clear();
      await this.login();
      const response = await this.post(actions);
      return Object.fromEntries(
        Object.keys(paths).map((key, index) => [key, normalizeKeys(getParameters(response, index).value)])
      );
    }
  }

  private async fetchWifiTraffic(): Promise<GigaHubWifiTraffic> {
    const identity = await this.getValues({
      ssids: 'Device/WiFi/SSIDs',
    });
    const ssids = recordsFrom(identity.ssids, 'ssid');
    const accessPoints = ssids.flatMap((ssid) => {
      const uid = asNumber(ssid.uid);
      const band = bandFromReference(ssid.lower_layers);
      return uid !== null && band && asBoolean(ssid.enable) && !asString(ssid.alias).toUpperCase().includes('IPTV')
        ? [{ uid, band }]
        : [];
    });

    const paths: Record<string, string> = {
      hosts: 'Device/Hosts/Hosts',
      dhcpLeases: "Device/DHCPv4/Server/Pools/Pool[@uid='1']/Clients",
    };
    for (const accessPoint of accessPoints) {
      paths[`ap_${accessPoint.uid}`] =
        `Device/WiFi/AccessPoints/AccessPoint[@uid='${accessPoint.uid}']/AssociatedDevices`;
    }

    const hostsAndLeases = await this.getValues({
      hosts: paths.hosts,
      dhcpLeases: paths.dhcpLeases,
    });
    const apValues = accessPoints.length
      ? await this.getValues(Object.fromEntries(Object.entries(paths).filter(([key]) => key.startsWith('ap_'))))
      : {};

    const ipByMac = new Map<string, string>();
    const hostByMac = new Map<string, JsonRecord>();
    for (const host of recordsFrom(hostsAndLeases.hosts, 'host')) {
      const mac = normalizeMac(host.phys_address);
      if (!mac) continue;
      hostByMac.set(mac, host);
      const ip = ipFromHost(host);
      if (ip) ipByMac.set(mac, ip);
    }
    for (const lease of recordsFrom(hostsAndLeases.dhcpLeases, 'client')) {
      const mac = normalizeMac(lease.mac_address);
      const ip = ipFromHost(lease);
      if (mac && ip) ipByMac.set(mac, ip);
    }

    const clients = new Map<string, ClientCounters>();
    for (const accessPoint of accessPoints) {
      const rawDevices = recordsFrom(apValues[`ap_${accessPoint.uid}`], 'associated_device');
      for (const device of rawDevices) {
        if (!asBoolean(device.active)) continue;
        const mac = normalizeMac(device.mac_address);
        if (!mac) continue;
        const stats = isRecord(device.stats) ? device.stats : {};
        const current: ClientCounters = {
          mac,
          name: hostName(hostByMac.get(mac) || {}, mac),
          band: accessPoint.band,
          connectedSince: asString(device.association_time),
          signalDbm: asNumber(device.signal_strength),
          sent: asNumber(stats.bytes_sent),
          received: asNumber(stats.bytes_received),
        };
        const previous = clients.get(mac);
        if (previous) {
          current.sent = current.sent === null || previous.sent === null ? null : current.sent + previous.sent;
          current.received = current.received === null || previous.received === null
            ? null
            : current.received + previous.received;
          current.band = `${previous.band}, ${current.band}`;
        }
        clients.set(mac, current);
      }
    }

    const now = Date.now();
    const devices: GigaHubWifiDevice[] = [];
    for (const client of clients.values()) {
      const ip = ipByMac.get(client.mac);
      if (!ip) continue;
      const previous = this.previousCounters.get(client.mac);
      const reconnected = Boolean(
        previous?.connectedSince && client.connectedSince && previous.connectedSince !== client.connectedSince
      );
      const associationTime = reconnected ? Date.parse(client.connectedSince) : Number.NaN;
      const seconds = previous
        ? reconnected && Number.isFinite(associationTime) && associationTime <= now
          ? (now - associationTime) / 1000
          : (now - previous.at) / 1000
        : 0;
      const delta = (current: number | null, old: number | undefined) =>
        current === null ? null : old === undefined || current < old || reconnected ? current : current - old;
      const downloadBytes = delta(client.sent, previous?.sent);
      const uploadBytes = delta(client.received, previous?.received);
      const toMbps = (bytes: number | null) =>
        bytes === null || seconds <= 0 ? null : Math.round((bytes * 8 / seconds / 1_000_000) * 1000) / 1000;

      if (client.sent !== null && client.received !== null) {
        this.previousCounters.set(client.mac, {
          sent: client.sent,
          received: client.received,
          at: now,
          connectedSince: client.connectedSince,
        });
      }
      devices.push({
        name: client.name,
        ip,
        mac: client.mac,
        band: client.band,
        downloadMbps: toMbps(downloadBytes),
        uploadMbps: toMbps(uploadBytes),
        downloadedGb: client.sent === null ? null : Math.round(client.sent / 1e7) / 100,
        uploadedGb: client.received === null ? null : Math.round(client.received / 1e7) / 100,
        signalDbm: client.signalDbm,
      });
    }
    devices.sort(
      (a, b) => ((b.downloadMbps || 0) + (b.uploadMbps || 0)) - ((a.downloadMbps || 0) + (a.uploadMbps || 0))
    );
    return { source: 'Bell Giga Hub (connexion directe)', updatedAt: new Date(now).toISOString(), devices };
  }
}

let activeClientKey = '';
let activeClient: GigaHubClient | null = null;

export function getGigaHubWifiTraffic(host: string, username: string, password: string): Promise<GigaHubWifiTraffic> {
  const key = crypto.createHash('sha256').update(`${host}\0${username}\0${password}`).digest('hex');
  if (key !== activeClientKey) {
    activeClientKey = key;
    activeClient = new GigaHubClient(host, username, password);
  }
  if (!activeClient) throw new Error('Connexion au Giga Hub non initialisée.');
  return activeClient.getWifiTraffic();
}

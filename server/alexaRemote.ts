import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { db, getOrCreateSessionSecret } from './db.ts';
import { hsvToHex, resolveColorHsv } from './tapoCloud.ts';

const require = createRequire(path.join(process.cwd(), 'package.json'));

interface AlexaRegistrationData {
  localCookie: string;
  csrf: string;
  refreshToken: string;
  tokenDate: number;
  amazonPage: string;
  dataVersion: number;
  macDms: Record<string, unknown>;
  [key: string]: unknown;
}

interface AlexaDeviceRecord {
  serialNumber: string;
  accountName?: string;
  deviceTypeFriendlyName?: string;
  deviceType?: string;
  deviceFamily?: string;
  deviceOwnerCustomerId?: string;
  capabilities?: string[];
  online?: boolean;
  hasMusicPlayer?: boolean;
  isControllable?: boolean;
}

interface AlexaSmarthomeFeature {
  name?: string;
  operations?: Array<{ name?: string }>;
}

interface AlexaSmarthomeLegacyAppliance {
  applianceId?: string;
  applianceTypes?: string[];
  friendlyName?: string;
  friendlyDescription?: string;
  manufacturerName?: string;
  modelName?: string;
  entityId?: string;
  actions?: string[];
  capabilities?: Array<{ interfaceName?: string }>;
  isEnabled?: boolean;
}

interface AlexaSmarthomeEndpointV2 {
  endpointId?: string;
  id?: string;
  friendlyName?: string;
  enablement?: string;
  displayCategories?: { primary?: { value?: string } };
  model?: { value?: { text?: string } };
  manufacturer?: { value?: { text?: string } };
  features?: AlexaSmarthomeFeature[];
  legacyIdentifiers?: {
    dmsIdentifier?: {
      deviceType?: { value?: { text?: string } };
    };
  };
  legacyAppliance?: AlexaSmarthomeLegacyAppliance;
}

export interface AlexaSmarthomeDevice {
  entityId: string;
  applianceId: string;
  endpointId: string;
  name: string;
  description: string;
  manufacturer: string;
  model: string;
  category: 'bulb' | 'plug' | 'switch' | 'other';
  online: boolean;
  enabled: boolean;
  isOn: boolean | null;
  brightness: number | null;
  colorTemp: number | null;
  colorHex: string | null;
  hue: number | null;
  saturation: number | null;
  supportsPower: boolean;
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
  supportsColor: boolean;
  groups: string[];
}

export interface AlexaSmarthomeGroup {
  groupId: string;
  name: string;
  groupType: string;
  memberIds: string[];
}

export interface AlexaAccountRoutine {
  automationId: string;
  name: string;
  utterance: string;
  enabled: boolean;
}

export type AlexaCommandPatch = {
  isOn?: boolean;
  brightness?: number;
  colorTemp?: number;
  colorHex?: string;
  hue?: number;
  saturation?: number;
};

interface AlexaRemoteClient {
  cookieData?: unknown;
  serialNumbers: Record<string, AlexaDeviceRecord>;
  init(
    options: Record<string, unknown>,
    callback: (error?: Error | null) => void,
    refreshCallback?: (error?: Error | null) => void
  ): void;
  initDeviceState(callback: (error?: Error | null) => void): void;
  getDevices(callback: (error?: Error | null, result?: unknown) => void): void;
  sendCommand(
    serialNumber: string,
    command: string,
    value: number | string,
    callback: (error?: Error | null) => void
  ): void;
  sendSequenceCommand(
    serialNumber: string,
    command: string,
    value: unknown,
    callback: (error?: Error | null) => void
  ): void;
  getSmarthomeDevices(callback: (error?: Error | null, result?: unknown) => void): void;
  getSmarthomeDevicesV2(callback: (error?: Error | null, result?: AlexaSmarthomeEndpointV2[]) => void): void;
  getSmarthomeGroups(callback: (error?: Error | null, result?: unknown) => void): void;
  getAutomationRoutines(limit: number, callback: (error?: Error | null, result?: unknown) => void): void;
  executeAutomationRoutine(serialOrName: string, routine: unknown, callback: (error?: Error | null) => void): void;
  querySmarthomeDevices(
    toQuery: string[],
    entityType: string,
    maxTimeout: number,
    callback: (error?: Error | null, result?: {
      deviceStates?: Array<{ entity?: { entityId?: string }; capabilityStates?: string[] }>;
      errors?: Array<{ code?: string; entity?: { entityId?: string }; message?: string | null }>;
    }) => void
  ): void;
  executeSmarthomeDeviceAction(
    entityIds: string | string[],
    parameters: Record<string, unknown>,
    entityType: string,
    callback: (error?: Error | null, result?: {
      controlResponses?: Array<Record<string, unknown>>;
      errors?: Array<{ code?: string; entity?: { entityId?: string }; message?: string | null }>;
    }) => void
  ): void;
  discoverSmarthomeDevice(callback: (error?: Error | null, result?: unknown) => void): void;
  httpsGet?: (
    noCheck: boolean,
    path: string,
    callback: (error?: (Error & { statusCode?: number; retryAfter?: string }) | null, result?: {
      controlResponses?: Array<Record<string, unknown>>;
      errors?: Array<{ code?: string; entity?: { entityId?: string }; message?: string | null }>;
    } | null) => void,
    flags?: Record<string, unknown>
  ) => void;
  on(event: 'cookie', listener: () => void): void;
  stop(): void;
}

interface AlexaCookieClient {
  generateAlexaCookie(
    options: Record<string, unknown>,
    callback: (error?: Error | null, result?: unknown) => void
  ): void;
  stopProxyServer(callback?: () => void): void;
}

export type AlexaRemoteCommand = 'volume' | 'play' | 'pause' | 'next' | 'previous';
type AlexaAmazonPage = 'amazon.ca' | 'amazon.com' | 'amazon.co.uk' | 'amazon.de' | 'amazon.fr';

const AlexaRemote = require('alexa-remote2') as new () => AlexaRemoteClient;
const alexaCookie = require('alexa-cookie2') as AlexaCookieClient;

let remoteClient: AlexaRemoteClient | null = null;
let remotePromise: Promise<AlexaRemoteClient> | null = null;
let loginState: 'idle' | 'waiting' | 'connected' | 'error' = 'idle';
let loginError = '';
let loginAmazonPage: AlexaAmazonPage = 'amazon.ca';
let loginStarting = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let cachedSmarthomeDirectory: { devices: AlexaSmarthomeDevice[]; expiresAt: number } | null = null;
let cachedSmarthomeLive: { devices: AlexaSmarthomeDevice[]; expiresAt: number } | null = null;
let inFlightSmarthomeLive: Promise<AlexaSmarthomeDevice[]> | null = null;
let cachedEchoDevices: { devices: Array<{ serialNumber: string; name: string; model: string; online: boolean; controllable: boolean }>; expiresAt: number } | null = null;
let alexaRateLimitUntil = 0;
let alexaPhoenixRateLimitUntil = 0;

function parseRetryAfterMs(retryAfter: unknown): number {
  if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(5 * 60_000, Math.max(15_000, retryAfter * 1000));
  }
  if (typeof retryAfter === 'string' && retryAfter.trim()) {
    const asSeconds = Number(retryAfter.trim());
    if (Number.isFinite(asSeconds) && asSeconds > 0) {
      return Math.min(5 * 60_000, Math.max(15_000, asSeconds * 1000));
    }
    const asDate = Date.parse(retryAfter.trim());
    if (Number.isFinite(asDate) && asDate > Date.now()) {
      return Math.min(5 * 60_000, Math.max(15_000, asDate - Date.now()));
    }
  }
  return 3 * 60_000;
}

function recordAlexaPhoenixRateLimit(retryAfter?: unknown): Error {
  const waitMs = parseRetryAfterMs(retryAfter);
  alexaPhoenixRateLimitUntil = Math.max(alexaPhoenixRateLimitUntil, Date.now() + waitMs);
  const secs = Math.max(10, Math.ceil((alexaPhoenixRateLimitUntil - Date.now()) / 1000));
  return new Error(`Amazon Alexa limite temporairement l’API Phoenix (HTTP 429). Patientez ~${secs} s avant de réessayer.`);
}

function getActiveAlexaPhoenixRateLimitError(): Error | null {
  if (Date.now() >= alexaPhoenixRateLimitUntil) return null;
  const secs = Math.max(1, Math.ceil((alexaPhoenixRateLimitUntil - Date.now()) / 1000));
  return new Error(`Amazon Alexa limite temporairement l’API Phoenix (HTTP 429). Patientez ~${secs} s avant de réessayer.`);
}

function getActiveAlexaRateLimitError(): Error | null {
  if (Date.now() >= alexaRateLimitUntil) return null;
  const secs = Math.max(1, Math.ceil((alexaRateLimitUntil - Date.now()) / 1000));
  return new Error(`Amazon Alexa limite temporairement les requêtes (HTTP 429). Patientez ~${secs} s avant de réessayer.`);
}

function isAlexaRateLimitedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /429|limite temporairement|throttl|rate exceeded|too many requests/i.test(msg);
}

function isAlexaTimeoutOrThrottleError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return isAlexaRateLimitedError(err) || /délai dépassé|timeout|service amazon alexa temporairement/i.test(msg);
}

function updateCachedSmarthomeState(entityIds: string[], patch: AlexaCommandPatch): void {
  const idSet = new Set(entityIds.map((id) => id.trim()).filter(Boolean));
  if (idSet.size === 0) return;
  const apply = (list: AlexaSmarthomeDevice[] | null) => {
    if (!list) return;
    for (const dev of list) {
      if (!idSet.has(dev.entityId) && !idSet.has(dev.applianceId) && !idSet.has(dev.endpointId)) continue;
      if (typeof patch.isOn === 'boolean') dev.isOn = patch.isOn;
      else if (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || patch.colorHex) dev.isOn = true;
      if (typeof patch.brightness === 'number') dev.brightness = patch.brightness;
      if (typeof patch.colorTemp === 'number') dev.colorTemp = patch.colorTemp;
      if (typeof patch.colorHex === 'string' && patch.colorHex) dev.colorHex = patch.colorHex;
      if (typeof patch.hue === 'number') dev.hue = patch.hue;
      if (typeof patch.saturation === 'number') dev.saturation = patch.saturation;
    }
  };
  apply(cachedSmarthomeLive?.devices ?? null);
  apply(cachedSmarthomeDirectory?.devices ?? null);
}

function withAlexaTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function clearReconnectTimer(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleAlexaReconnect(): void {
  if (reconnectTimer || loginState === 'waiting' || remoteClient) return;
  const config = getStoredAlexaConfig();
  if (!config?.registration_data_encrypted) return;
  const delayMs = Math.min(5 * 60 * 1000, 30_000 * Math.pow(2, Math.min(reconnectAttempt, 4)));
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (loginState === 'waiting' || remoteClient) return;
    if (!getStoredAlexaConfig()?.registration_data_encrypted) return;
    void initializeRemote().catch(() => {
      scheduleAlexaReconnect();
    });
  }, delayMs);
}

function getEncryptionKey(): Buffer {
  return crypto.createHash('sha256').update(getOrCreateSessionSecret()).digest();
}

function encryptRegistrationData(data: AlexaRegistrationData): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptRegistrationData(value: string): AlexaRegistrationData {
  const [version, ivHex, tagHex, dataHex] = value.split(':');
  if (version !== 'v1' || !ivHex || !tagHex || !dataHex) {
    throw new Error('Données d’authentification Alexa chiffrées invalides.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decoded = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]).toString('utf8');
  const data: unknown = JSON.parse(decoded);
  if (!isAlexaRegistrationData(data)) {
    throw new Error('Données d’authentification Amazon invalides.');
  }
  return data;
}

function isAlexaRegistrationData(value: unknown): value is AlexaRegistrationData {
  return (
    typeof value === 'object' &&
    value !== null &&
    'localCookie' in value &&
    typeof value.localCookie === 'string' &&
    value.localCookie.length > 0 &&
    'csrf' in value &&
    typeof value.csrf === 'string' &&
    value.csrf.length > 0 &&
    'refreshToken' in value &&
    typeof value.refreshToken === 'string' &&
    value.refreshToken.length > 0 &&
    'tokenDate' in value &&
    typeof value.tokenDate === 'number' &&
    Number.isFinite(value.tokenDate) &&
    'amazonPage' in value &&
    typeof value.amazonPage === 'string' &&
    'macDms' in value &&
    typeof value.macDms === 'object' &&
    value.macDms !== null
  );
}

function getStoredAlexaConfig(): { amazon_page: string; registration_data_encrypted: string } | undefined {
  return db.prepare(
    'SELECT amazon_page, registration_data_encrypted FROM alexa_remote_config WHERE id = 1'
  ).get() as { amazon_page: string; registration_data_encrypted: string } | undefined;
}

function persistRegistrationData(data: AlexaRegistrationData): void {
  db.prepare(`
    INSERT INTO alexa_remote_config (id, amazon_page, registration_data_encrypted, updated_at)
    VALUES (1, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      amazon_page = excluded.amazon_page,
      registration_data_encrypted = excluded.registration_data_encrypted,
      updated_at = datetime('now')
  `).run(data.amazonPage, encryptRegistrationData(data));
}

function initializeRemote(): Promise<AlexaRemoteClient> {
  if (remotePromise) return remotePromise;
  if (remoteClient) return Promise.resolve(remoteClient);
  const config = getStoredAlexaConfig();
  if (!config?.registration_data_encrypted) {
    return Promise.reject(new Error('Connectez d’abord votre compte Amazon Alexa.'));
  }
  const registrationData = decryptRegistrationData(config.registration_data_encrypted);
  const remote = new AlexaRemote();
  const pending = new Promise<AlexaRemoteClient>((resolve, reject) => {
    let settled = false;
    const saveRefreshedRegistration = () => {
      const current = remote.cookieData;
      if (isAlexaRegistrationData(current)) {
        persistRegistrationData(current);
      }
    };
    remote.on('cookie', saveRefreshedRegistration);
    const finish = (error?: Error | null) => {
      if (error) {
        if (!settled) {
          settled = true;
          remotePromise = null;
          remote.stop();
          loginState = 'error';
          loginError = 'Reconnexion à Amazon Alexa en attente. Vérifiez la connexion Internet.';
          scheduleAlexaReconnect();
          reject(new Error('Connexion à Amazon Alexa impossible. Vérifiez la connexion Internet et reconnectez le compte si nécessaire.'));
        }
        return;
      }
      saveRefreshedRegistration();
      clearReconnectTimer();
      reconnectAttempt = 0;
      if (!settled) {
        settled = true;
        remoteClient = remote;
        loginState = 'connected';
        loginError = '';
        resolve(remote);
      }
    };
    remote.init({
      cookie: registrationData,
      formerRegistrationData: registrationData,
      amazonPage: config.amazon_page,
      proxyOnly: true,
      proxyOwnIp: '127.0.0.1',
      proxyListenBind: '127.0.0.1',
      proxyPort: 3456,
      cookieRefreshInterval: 7 * 24 * 60 * 60 * 1000,
      usePushConnection: false,
      logger: () => {},
    }, finish, finish);
  });
  const initialized = withAlexaTimeout(
    pending,
    8_500,
    'Délai dépassé lors de la connexion à Amazon Alexa.'
  ).catch((error: unknown) => {
    if (remoteClient === remote) remoteClient = null;
    remotePromise = null;
    remote.stop();
    throw error;
  });
  remotePromise = initialized;
  return initialized;
}

export function initAlexaAutoReconnect(): void {
  const config = getStoredAlexaConfig();
  if (!config?.registration_data_encrypted) return;
  if (remoteClient || remotePromise || loginState === 'waiting') return;
  void initializeRemote().catch(() => {
    scheduleAlexaReconnect();
  });
}

export function isAlexaConfigured(): boolean {
  return Boolean(getStoredAlexaConfig()?.registration_data_encrypted);
}

export function getAlexaRemoteStatus(): {
  configured: boolean;
  connected: boolean;
  loginState: 'idle' | 'waiting' | 'connected' | 'error';
  loginUrl: string | null;
  error: string;
  amazonPage: string;
} {
  const config = getStoredAlexaConfig();
  const configured = Boolean(config?.registration_data_encrypted);
  if (configured && !remoteClient && !remotePromise && loginState !== 'waiting') {
    initAlexaAutoReconnect();
  }
  return {
    configured,
    connected: Boolean(remoteClient),
    loginState,
    loginUrl: loginState === 'waiting' ? 'http://127.0.0.1:3456/' : null,
    error: loginError,
    amazonPage: config?.amazon_page || loginAmazonPage,
  };
}

export async function startAlexaLogin(amazonPage: string): Promise<{ loginUrl: string }> {
  const supportedPages: AlexaAmazonPage[] = [
    'amazon.ca',
    'amazon.com',
    'amazon.co.uk',
    'amazon.de',
    'amazon.fr',
  ];
  if (!supportedPages.includes(amazonPage as AlexaAmazonPage)) {
    throw new Error('Sélectionnez une région Amazon prise en charge.');
  }
  if (loginStarting || loginState === 'waiting') {
    throw new Error('Une connexion Amazon est déjà en cours.');
  }
  clearReconnectTimer();
  reconnectAttempt = 0;
  if (remoteClient) {
    remoteClient.stop();
    remoteClient = null;
    remotePromise = null;
  }
  loginStarting = true;
  loginState = 'idle';
  loginError = '';
  loginAmazonPage = amazonPage as AlexaAmazonPage;
  const proxyOptions = {
    amazonPage: loginAmazonPage,
    baseAmazonPage: 'amazon.com',
    acceptLanguage: 'fr-CA',
    amazonPageProxyLanguage: 'en_CA',
    proxyOnly: true,
    setupProxy: true,
    proxyOwnIp: '127.0.0.1',
    proxyListenBind: '127.0.0.1',
    proxyPort: 3456,
    proxyLogLevel: 'silent',
    deviceAppName: 'SysNest Alexa',
    logger: () => {},
  };
  const proxyReady = new Promise<void>((resolve, reject) => {
    let ready = false;
    alexaCookie.generateAlexaCookie(proxyOptions, (error, result) => {
      if (!ready) {
        if (error && /Please open http:\/\/127\.0\.0\.1:3456\//.test(error.message)) {
          ready = true;
          loginState = 'waiting';
          resolve();
          return;
        }
        if (error) {
          loginState = 'error';
          loginError = 'Le portail Amazon n’a pas pu démarrer. Vérifiez que le port local 3456 est disponible.';
          reject(new Error(loginError));
          return;
        }
        reject(new Error('Amazon n’a pas démarré le portail de connexion.'));
        return;
      }
      if (error || !isAlexaRegistrationData(result)) {
        loginState = 'error';
        loginError = 'Amazon n’a pas terminé la connexion. Réessayez et vérifiez la validation en deux étapes.';
        return;
      }
      try {
        persistRegistrationData(result);
        loginError = '';
        alexaCookie.stopProxyServer();
        void initializeRemote().catch(() => {
          loginState = 'error';
          loginError = 'Compte lié, mais Alexa ne répond pas. Reconnexion automatique en cours…';
          scheduleAlexaReconnect();
        });
      } catch {
        loginState = 'error';
        loginError = 'Impossible d’enregistrer la session Amazon de façon sécurisée.';
        alexaCookie.stopProxyServer();
      }
    });
  }).finally(() => {
    loginStarting = false;
  });
  await proxyReady;
  return { loginUrl: 'http://127.0.0.1:3456/' };
}

export async function getAlexaDevices(): Promise<Array<{
  serialNumber: string;
  name: string;
  model: string;
  online: boolean;
  controllable: boolean;
}>> {
  if (cachedEchoDevices && cachedEchoDevices.expiresAt > Date.now()) {
    return cachedEchoDevices.devices;
  }
  if (getActiveAlexaRateLimitError() && cachedEchoDevices) {
    return cachedEchoDevices.devices;
  }
  const remote = await initializeRemote();
  const devices = Object.values(remote.serialNumbers)
    .filter((device) => {
      const family = (device.deviceFamily || '').toLowerCase();
      const model = (device.deviceTypeFriendlyName || '').toLowerCase();
      return family.includes('echo') || model.includes('echo') || (device.hasMusicPlayer && family.includes('alexa'));
    })
    .map((device) => {
      const family = (device.deviceFamily || '').toLowerCase();
      const caps = Array.isArray(device.capabilities) ? device.capabilities : [];
      const controllable =
        device.isControllable === true ||
        caps.some((c) => ['AUDIO_PLAYER', 'VOLUME_SETTING', 'SPEAKER', 'AMAZON_MUSIC', 'TUNE_IN', 'AUDIBLE'].includes(c)) ||
        family.includes('echo');
      return {
        serialNumber: device.serialNumber,
        name: device.accountName || device.deviceTypeFriendlyName || 'Echo',
        model: device.deviceTypeFriendlyName || 'Amazon Echo',
        online: device.online !== false,
        controllable,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  if (devices.length === 0 && Object.keys(remote.serialNumbers).length === 0) {
    throw new Error('Amazon est connecté, mais n’a retourné aucun appareil. Vérifiez la région de votre compte Alexa et actualisez.');
  }
  cachedEchoDevices = { devices, expiresAt: Date.now() + 2 * 60_000 };
  return devices;
}

export async function sendAlexaCommand(
  serialNumber: string,
  command: AlexaRemoteCommand,
  value: number | undefined
): Promise<void> {
  if (command === 'volume' && (value === undefined || !Number.isInteger(value) || value < 0 || value > 100)) {
    throw new Error('Le volume doit être compris entre 0 et 100.');
  }
  const commandValue = command === 'volume' ? value : '';
  const execute = async (forceReinit = false): Promise<void> => {
    if (forceReinit) {
      if (remoteClient) {
        remoteClient.stop();
        remoteClient = null;
      }
      remotePromise = null;
    }
    const remote = await initializeRemote();
    if (!remote.serialNumbers[serialNumber]) {
      throw new Error('Appareil Alexa introuvable dans le compte lié.');
    }
    try {
      await new Promise<void>((resolve, reject) => {
        remote.sendCommand(serialNumber, command, commandValue ?? '', (error) => error ? reject(error) : resolve());
      });
    } catch (primaryErr) {
      if (command === 'volume' && typeof value === 'number') {
        await new Promise<void>((resolve, reject) => {
          remote.sendSequenceCommand(serialNumber, 'volume', value, (error) => error ? reject(error) : resolve());
        });
      } else {
        throw primaryErr;
      }
    }
  };
  try {
    await execute(false);
  } catch (err) {
    if (err instanceof Error && err.message === 'Appareil Alexa introuvable dans le compte lié.') {
      throw err;
    }
    await execute(true);
  }
}

export async function speakOnAlexaDevice(serialOrName: string, text: string): Promise<void> {
  const cleanText = text.trim().slice(0, 240);
  if (!cleanText) return;
  const remote = await initializeRemote();
  await new Promise<void>((resolve, reject) => {
    remote.sendSequenceCommand(serialOrName, 'speak', cleanText, (error) => error ? reject(error) : resolve());
  });
}

export function normalizeSmarthomeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function stripDeviceModelSuffix(value: string): string {
  return value
    .replace(/\s*[-–—]\s*(?:tapo|tp-?link|kasa|alexa|smart\s*home)\b.*$/iu, '')
    .replace(/\s*\((?:tapo|tp-?link|kasa)[^)]*\)\s*$/iu, '')
    .trim();
}

function categorizeSmarthomeDevice(
  primaryCategory: string,
  applianceTypes: string[],
  name: string,
  description: string
): 'bulb' | 'plug' | 'switch' | 'other' {
  const combined = `${primaryCategory} ${applianceTypes.join(' ')} ${name} ${description}`.toUpperCase();
  if (combined.includes('LIGHT') || combined.includes('BULB') || combined.includes('LAMP') || combined.includes('LUMI')) {
    return 'bulb';
  }
  if (combined.includes('SMARTPLUG') || combined.includes('PLUG') || combined.includes('OUTLET') || combined.includes('PRISE')) {
    return 'plug';
  }
  if (combined.includes('SWITCH') || combined.includes('INTERRUPTEUR')) {
    return 'switch';
  }
  return 'other';
}

function mapPhoenixError(code?: string, message?: string | null): string {
  switch (code) {
    case 'ENDPOINT_UNREACHABLE':
    case 'BRIDGE_UNREACHABLE':
      return 'Appareil hors ligne ou injoignable depuis Alexa.';
    case 'NO_SUCH_ENDPOINT':
      return 'Appareil introuvable dans votre compte Alexa.';
    case 'NOT_SUPPORTED_IN_CURRENT_MODE':
      return 'Action non prise en charge dans le mode actuel de l’appareil.';
    case 'INVALID_VALUE':
      return 'Valeur de commande refusée par l’appareil Alexa.';
    default:
      return message || (code ? `Erreur Alexa (${code})` : 'La commande Alexa Smart Home a échoué.');
  }
}

function parseAlexaSmarthomeGroupsPayload(raw: unknown): AlexaSmarthomeGroup[] {
  const container = (raw && typeof raw === 'object' ? raw : {}) as {
    applianceGroups?: Array<Record<string, unknown>>;
    groups?: Array<Record<string, unknown>>;
  };
  const list = Array.isArray(container.applianceGroups)
    ? container.applianceGroups
    : Array.isArray(container.groups)
      ? container.groups
      : [];

  const groups: AlexaSmarthomeGroup[] = [];
  for (const g of list) {
    if (!g || typeof g !== 'object') continue;
    const identity = (g.groupIdentity && typeof g.groupIdentity === 'object' ? g.groupIdentity : {}) as {
      groupId?: unknown;
    };
    const groupId = String(identity.groupId || g.groupId || g.id || '').trim();
    const name = String(g.groupName || g.name || '').trim();
    const groupType = String(g.groupType || 'APPLIANCE_GROUP').trim();
    if (!groupId || !name) continue;

    const memberSet = new Set<string>();
    for (const key of ['applianceIds', 'endpointIds', 'associatedUnitIds', 'childGroupIds']) {
      const arr = g[key];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (typeof item === 'string' && item.trim()) memberSet.add(item.trim());
          else if (item && typeof item === 'object') {
            const obj = item as { entityId?: unknown; endpointId?: unknown; applianceId?: unknown };
            const val = String(obj.entityId || obj.endpointId || obj.applianceId || '').trim();
            if (val) memberSet.add(val);
          }
        }
      }
    }
    const members = g.members;
    if (Array.isArray(members)) {
      for (const m of members) {
        if (typeof m === 'string' && m.trim()) memberSet.add(m.trim());
        else if (m && typeof m === 'object') {
          const obj = m as { entityId?: unknown; endpointId?: unknown; applianceId?: unknown; id?: unknown };
          const val = String(obj.entityId || obj.endpointId || obj.applianceId || obj.id || '').trim();
          if (val) memberSet.add(val);
        }
      }
    }

    groups.push({
      groupId,
      name,
      groupType,
      memberIds: Array.from(memberSet),
    });
  }
  return groups;
}

export async function getAlexaSmarthomeGroups(): Promise<AlexaSmarthomeGroup[]> {
  const remote = await initializeRemote();
  const raw = await new Promise<unknown>((resolve, reject) => {
    remote.getSmarthomeGroups((err, res) => (err ? reject(err) : resolve(res)));
  });
  return parseAlexaSmarthomeGroupsPayload(raw);
}

export async function getAlexaSmarthomeDevices(
  options: { includeLiveState?: boolean; forceRefresh?: boolean } = {}
): Promise<AlexaSmarthomeDevice[]> {
  const includeLiveState = options.includeLiveState !== false;
  const forceRefresh = options.forceRefresh === true;
  const now = Date.now();

  if (!includeLiveState && !forceRefresh && cachedSmarthomeDirectory && cachedSmarthomeDirectory.expiresAt > now) {
    return cachedSmarthomeDirectory.devices;
  }
  if (includeLiveState && !forceRefresh && cachedSmarthomeLive && cachedSmarthomeLive.expiresAt > now) {
    return cachedSmarthomeLive.devices;
  }

  // While Amazon is rate-limiting us, serve cached data instead of extending the HTTP 429 window.
  if (getActiveAlexaRateLimitError()) {
    if (cachedSmarthomeLive) return cachedSmarthomeLive.devices;
    if (cachedSmarthomeDirectory) return cachedSmarthomeDirectory.devices;
    throw getActiveAlexaRateLimitError()!;
  }

  if (includeLiveState && !forceRefresh && inFlightSmarthomeLive) {
    return inFlightSmarthomeLive;
  }

  const loadDevices = async (): Promise<AlexaSmarthomeDevice[]> => {
    const remote = await initializeRemote();

    let endpoints: AlexaSmarthomeEndpointV2[] = [];
    const groupsPromise = withAlexaTimeout(
      new Promise<AlexaSmarthomeGroup[]>((resolve) => {
        remote.getSmarthomeGroups((err, res) => {
          if (err) resolve([]);
          else resolve(parseAlexaSmarthomeGroupsPayload(res));
        });
      }),
      4_000,
      'timeout'
    ).catch(() => [] as AlexaSmarthomeGroup[]);

  try {
    endpoints = await withAlexaTimeout(
      new Promise<AlexaSmarthomeEndpointV2[]>((resolve, reject) => {
        remote.getSmarthomeDevicesV2((err, items) => {
          if (err) reject(err);
          else resolve(Array.isArray(items) ? items : []);
        });
      }),
      5_500,
      'Délai dépassé lors de la lecture des appareils Alexa Smart Home.'
    );
  } catch (v2Err) {
    const v2Msg = v2Err instanceof Error ? v2Err.message : '';
    if (/délai dépassé|timeout/i.test(v2Msg)) {
      throw v2Err;
    }
    const legacy = await withAlexaTimeout(
      new Promise<unknown>((resolve, reject) => {
        remote.getSmarthomeDevices((err, res) => err ? reject(err) : resolve(res));
      }),
      4_500,
      'Délai dépassé lors de la lecture des appareils Alexa.'
    );
    const bridges = (
      (legacy as { locationDetails?: { Default_Location?: { amazonBridgeDetails?: { amazonBridgeDetails?: Record<string, { applianceDetails?: { applianceDetails?: Record<string, AlexaSmarthomeLegacyAppliance> } }> } } } })
        ?.locationDetails?.Default_Location?.amazonBridgeDetails?.amazonBridgeDetails || {}
    );
    for (const bridge of Object.values(bridges)) {
      for (const app of Object.values(bridge.applianceDetails?.applianceDetails || {})) {
        endpoints.push({
          endpointId: app.entityId || app.applianceId,
          id: app.entityId || app.applianceId,
          friendlyName: app.friendlyName,
          enablement: app.isEnabled === false ? 'DISABLED' : 'ENABLED',
          legacyAppliance: app,
        });
      }
    }
  }

  const groupsList = await groupsPromise;
  const groupsByMemberId = new Map<string, Set<string>>();
  for (const grp of groupsList) {
    for (const mId of grp.memberIds) {
      let set = groupsByMemberId.get(mId);
      if (!set) {
        set = new Set<string>();
        groupsByMemberId.set(mId, set);
      }
      set.add(grp.name);
    }
  }

  const mapped: AlexaSmarthomeDevice[] = [];
  const seenIds = new Set<string>();

  for (const item of endpoints) {
    const dmsDeviceType = item.legacyIdentifiers?.dmsIdentifier?.deviceType?.value?.text;
    if (dmsDeviceType === 'A2IVLV5VM2W81' || dmsDeviceType === 'A2TF17PFR55MTB') {
      continue; // Skip Alexa mobile app virtual devices
    }

    const legacy = item.legacyAppliance || {};
    const entityId = legacy.entityId || legacy.applianceId || item.id || item.endpointId || '';
    if (!entityId || seenIds.has(entityId)) continue;

    const primaryCat = (item.displayCategories?.primary?.value || '').toUpperCase();
    const applianceTypes = Array.isArray(legacy.applianceTypes) ? legacy.applianceTypes.map((t) => String(t).toUpperCase()) : [];
    const actions = Array.isArray(legacy.actions) ? legacy.actions : [];
    const caps = Array.isArray(legacy.capabilities) ? legacy.capabilities.map((c) => c.interfaceName || '') : [];
    const featureNames = Array.isArray(item.features) ? item.features.map((f) => (f.name || '').toLowerCase()) : [];
    const featureOps = Array.isArray(item.features)
      ? item.features.flatMap((f) => (f.operations || []).map((o) => (o.name || '').toLowerCase()))
      : [];

    const supportsPower =
      actions.includes('turnOn') ||
      actions.includes('turnOff') ||
      caps.some((c) => c.includes('PowerController')) ||
      featureNames.includes('power') ||
      featureOps.includes('turnon') ||
      featureOps.includes('turnoff');

    const supportsBrightness =
      actions.includes('setBrightness') ||
      caps.some((c) => c.includes('BrightnessController')) ||
      featureNames.includes('brightness') ||
      featureOps.includes('setbrightness');

    const supportsColorTemp =
      actions.includes('setColorTemperature') ||
      caps.some((c) => c.includes('ColorTemperatureController')) ||
      featureNames.includes('colortemperature') ||
      featureOps.includes('setcolortemperature');

    const supportsColor =
      actions.includes('setColor') ||
      caps.some((c) => c.includes('ColorController')) ||
      featureNames.includes('color') ||
      featureOps.includes('setcolor');

    if (!supportsPower && !supportsBrightness && !supportsColor && !['LIGHT', 'SMARTPLUG', 'SWITCH'].some((t) => primaryCat.includes(t) || applianceTypes.includes(t))) {
      continue;
    }

    const name = item.friendlyName || legacy.friendlyName || legacy.modelName || 'Appareil Alexa';
    const description = legacy.friendlyDescription || '';
    const category = categorizeSmarthomeDevice(primaryCat, applianceTypes, name, description);

    const memberGroupNames = new Set<string>();
    for (const candidateId of [entityId, legacy.applianceId || '', item.endpointId || '', item.id || '']) {
      if (!candidateId) continue;
      const gSet = groupsByMemberId.get(candidateId);
      if (gSet) {
        for (const gName of gSet) memberGroupNames.add(gName);
      }
    }

    seenIds.add(entityId);
    mapped.push({
      entityId,
      applianceId: legacy.applianceId || entityId,
      endpointId: item.endpointId || item.id || entityId,
      name,
      description,
      manufacturer: item.manufacturer?.value?.text || legacy.manufacturerName || '',
      model: item.model?.value?.text || legacy.modelName || '',
      category,
      online: true,
      enabled: item.enablement !== 'DISABLED' && legacy.isEnabled !== false,
      isOn: null,
      brightness: null,
      colorTemp: null,
      colorHex: null,
      hue: null,
      saturation: null,
      supportsPower,
      supportsBrightness,
      supportsColorTemp,
      supportsColor,
      groups: Array.from(memberGroupNames),
    });
  }

  // Query live power/brightness/color/connectivity states in batches (skip while Phoenix API is rate-limited)
  if (includeLiveState && !getActiveAlexaPhoenixRateLimitError()) {
    const queryIds = mapped.map((d) => d.entityId).filter(Boolean);
    for (let i = 0; i < queryIds.length; i += 25) {
      const batch = queryIds.slice(i, i + 25);
      try {
        const stateRes = await withAlexaTimeout(
          new Promise<{
            deviceStates?: Array<{ entity?: { entityId?: string }; capabilityStates?: string[] }>;
            errors?: Array<{ code?: string; entity?: { entityId?: string } }>;
          }>((resolve) => {
            remote.querySmarthomeDevices(batch, 'APPLIANCE', 6000, (_err, res) => resolve(res || {}));
          }),
          6_500,
          'timeout'
        );

      const unreachableIds = new Set(
        (stateRes.errors || [])
          .filter((e) => e.code === 'ENDPOINT_UNREACHABLE' || e.code === 'BRIDGE_UNREACHABLE')
          .map((e) => e.entity?.entityId)
          .filter((id): id is string => Boolean(id))
      );

      for (const dev of mapped) {
        if (unreachableIds.has(dev.entityId)) dev.online = false;
      }

      for (const st of stateRes.deviceStates || []) {
        const target = mapped.find((d) => d.entityId === st.entity?.entityId);
        if (!target || !Array.isArray(st.capabilityStates)) continue;
        for (const rawCap of st.capabilityStates) {
          try {
            const parsed = typeof rawCap === 'string' ? JSON.parse(rawCap) as {
              namespace?: string;
              name?: string;
              value?: unknown;
            } : rawCap as { namespace?: string; name?: string; value?: unknown };
            if (parsed.namespace === 'Alexa.PowerController' && parsed.name === 'powerState') {
              target.isOn = String(parsed.value).toUpperCase() === 'ON';
            } else if (parsed.namespace === 'Alexa.BrightnessController' && parsed.name === 'brightness') {
              const num = Number(parsed.value);
              if (Number.isFinite(num)) target.brightness = Math.max(1, Math.min(100, Math.round(num <= 1 && num > 0 ? num * 100 : num)));
            } else if (parsed.namespace === 'Alexa.ColorTemperatureController' && parsed.name === 'colorTemperatureInKelvin') {
              const kelvin = Number(parsed.value);
              if (Number.isFinite(kelvin)) target.colorTemp = Math.round(kelvin);
            } else if (parsed.namespace === 'Alexa.ColorController' && parsed.name === 'color' && parsed.value && typeof parsed.value === 'object') {
              const col = parsed.value as { hue?: unknown; saturation?: unknown; brightness?: unknown };
              const hueVal = Number(col.hue);
              const satVal = Number(col.saturation);
              if (Number.isFinite(hueVal) && Number.isFinite(satVal)) {
                const normHue = ((Math.round(hueVal) % 360) + 360) % 360;
                const normSat = Math.max(0, Math.min(100, Math.round(satVal <= 1 ? satVal * 100 : satVal)));
                target.hue = normHue;
                target.saturation = normSat;
                target.colorHex = hsvToHex(normHue, normSat, 100);
              }
            } else if (parsed.namespace === 'Alexa.EndpointHealth' && parsed.name === 'connectivity') {
              const val = typeof parsed.value === 'object' && parsed.value !== null
                ? (parsed.value as { value?: string }).value
                : parsed.value;
              if (String(val).toUpperCase() === 'UNREACHABLE') target.online = false;
              else if (String(val).toUpperCase() === 'OK') target.online = true;
            }
          } catch {
            // Ignore malformed capability state
          }
        }
      }
      } catch {
        // State polling is best-effort
      }
    }
  }

    const sorted = mapped.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    cachedSmarthomeDirectory = { devices: sorted, expiresAt: Date.now() + 5 * 60_000 };
    if (includeLiveState) {
      cachedSmarthomeLive = { devices: sorted, expiresAt: Date.now() + 2 * 60_000 };
    }
    return sorted;
  };

  if (includeLiveState && !forceRefresh) {
    const promise = loadDevices().finally(() => {
      if (inFlightSmarthomeLive === promise) inFlightSmarthomeLive = null;
    });
    inFlightSmarthomeLive = promise;
    return promise;
  }

  return loadDevices();
}

function nearestAlexaColorName(hue: number, saturation: number): string {
  if (saturation < 15) return 'white';
  const h = ((hue % 360) + 360) % 360;
  if (h < 18 || h >= 340) return 'red';
  if (h < 42) return 'orange';
  if (h < 72) return 'yellow';
  if (h < 155) return 'green';
  if (h < 200) return 'cyan';
  if (h < 258) return 'blue';
  if (h < 298) return 'purple';
  return 'pink';
}

function nearestAlexaColorNameFrench(hue: number, saturation: number): string {
  if (saturation < 15) return 'blanc';
  const h = ((hue % 360) + 360) % 360;
  if (h < 18 || h >= 340) return 'rouge';
  if (h < 42) return 'orange';
  if (h < 72) return 'jaune';
  if (h < 155) return 'vert';
  if (h < 200) return 'cyan';
  if (h < 258) return 'bleu';
  if (h < 298) return 'violet';
  return 'rose';
}

function resolveAlexaLocale(): string {
  const page = String(getStoredAlexaConfig()?.amazon_page || loginAmazonPage || 'amazon.ca').toLowerCase();
  if (page.includes('amazon.fr')) return 'fr-FR';
  if (page.includes('amazon.ca')) return 'fr-CA';
  if (page.includes('amazon.co.uk')) return 'en-GB';
  if (page.includes('amazon.de')) return 'de-DE';
  return 'en-US';
}

function pickEchoForTextCommand(remote: AlexaRemoteClient): AlexaDeviceRecord | null {
  const records = Object.values(remote.serialNumbers || {}).filter(
    (d) =>
      d &&
      typeof d.serialNumber === 'string' &&
      d.serialNumber.trim().length > 0 &&
      typeof d.deviceType === 'string' &&
      d.deviceType.trim().length > 0 &&
      typeof d.deviceOwnerCustomerId === 'string' &&
      d.deviceOwnerCustomerId.trim().length > 0 &&
      d.deviceType !== 'A2IVLV5VM2W81' &&
      d.deviceType !== 'A2TF17PFR55MTB'
  );
  if (records.length === 0) return null;
  const isEcho = (d: AlexaDeviceRecord) => {
    const family = String(d.deviceFamily || '').toLowerCase();
    const model = String(d.deviceTypeFriendlyName || '').toLowerCase();
    return family.includes('echo') || model.includes('echo');
  };
  return (
    records.find((d) => isEcho(d) && d.online !== false) ||
    records.find((d) => isEcho(d)) ||
    records.find((d) => d.online !== false) ||
    records[0]
  );
}

function buildAlexaTextUtterances(targetLabel: string, patch: AlexaCommandPatch, locale: string): string[] {
  const cleanName = targetLabel.trim();
  if (!cleanName) return [];
  const isFrench = locale.startsWith('fr');
  const utterances: string[] = [];
  const color = resolveColorHsv(patch);

  if (typeof patch.isOn === 'boolean') {
    utterances.push(
      isFrench
        ? `${patch.isOn ? 'allume' : 'éteins'} ${cleanName}`
        : `turn ${patch.isOn ? 'on' : 'off'} ${cleanName}`
    );
  }
  if (typeof patch.brightness === 'number') {
    const clamped = Math.max(1, Math.min(100, Math.round(patch.brightness)));
    utterances.push(
      isFrench
        ? `mets ${cleanName} à ${clamped} pour cent`
        : `set ${cleanName} to ${clamped} percent`
    );
  }
  if (color) {
    utterances.push(
      isFrench
        ? `mets ${cleanName} en ${nearestAlexaColorNameFrench(color.hue, color.saturation)}`
        : `set ${cleanName} to ${nearestAlexaColorName(color.hue, color.saturation)}`
    );
  } else if (typeof patch.colorTemp === 'number') {
    const tempWord = isFrench
      ? patch.colorTemp <= 3200 ? 'blanc chaud' : patch.colorTemp >= 5000 ? 'blanc froid' : 'blanc neutre'
      : patch.colorTemp <= 3200 ? 'warm white' : patch.colorTemp >= 5000 ? 'cool white' : 'daylight white';
    utterances.push(isFrench ? `mets ${cleanName} en ${tempWord}` : `set ${cleanName} to ${tempWord}`);
  }
  return utterances;
}

function findCachedAlexaDeviceName(entityId: string): string {
  const sources = [cachedSmarthomeLive?.devices, cachedSmarthomeDirectory?.devices];
  for (const list of sources) {
    const match = list?.find(
      (d) => d.entityId === entityId || d.applianceId === entityId || d.endpointId === entityId
    );
    if (match?.name) return match.name;
  }
  return '';
}

async function sendAlexaBehaviorTextCommand(
  remote: AlexaRemoteClient,
  utterance: string
): Promise<void> {
  const echo = pickEchoForTextCommand(remote);
  if (!echo) {
    throw new Error('Aucun appareil Echo disponible pour relayer la commande Alexa.');
  }
  const locale = resolveAlexaLocale();
  const sequence = {
    '@type': 'com.amazon.alexa.behaviors.model.Sequence',
    startNode: {
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.TextCommand',
      skillId: 'amzn1.ask.1p.tellalexa',
      operationPayload: {
        deviceType: echo.deviceType,
        deviceSerialNumber: echo.serialNumber,
        locale,
        customerId: echo.deviceOwnerCustomerId,
        text: utterance.trim().toLowerCase(),
      },
    },
  };
  const payload = JSON.stringify({
    behaviorId: 'PREVIEW',
    sequenceJson: JSON.stringify(sequence),
    status: 'ENABLED',
  });

  await withAlexaTimeout(
    new Promise<void>((resolve, reject) => {
      if (typeof remote.httpsGet === 'function') {
        remote.httpsGet(
          true,
          '/api/behaviors/preview',
          (err) => {
            if (err) reject(err);
            else resolve();
          },
          {
            method: 'POST',
            data: payload,
            timeout: 10_000,
            failOnHttpError: true,
          }
        );
      } else {
        remote.sendSequenceCommand(echo.serialNumber, 'textCommand', utterance, (err) => {
          if (err) reject(err);
          else resolve();
        });
      }
    }),
    10_000,
    'Délai dépassé lors de l’envoi de la commande vocale Alexa.'
  );
}

async function executeAlexaTextCommandFallback(
  remote: AlexaRemoteClient,
  targetLabel: string,
  patch: AlexaCommandPatch
): Promise<boolean> {
  const locale = resolveAlexaLocale();
  const utterances = buildAlexaTextUtterances(targetLabel, patch, locale);
  if (utterances.length === 0) return false;
  for (const utterance of utterances) {
    try {
      await sendAlexaBehaviorTextCommand(remote, utterance);
    } catch (err) {
      throw normalizeAlexaRequestError(err, 'behaviors');
    }
  }
  return true;
}

function normalizeAlexaRequestError(err: unknown, channel: 'phoenix' | 'behaviors' = 'phoenix'): Error {
  const errObj = err && typeof err === 'object' ? (err as { statusCode?: unknown; retryAfter?: unknown }) : {};
  const statusCode = Number(errObj.statusCode);
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  if (statusCode === 429 || /throttl|rate exceeded|too many requests/i.test(rawMessage)) {
    if (channel === 'phoenix') {
      return recordAlexaPhoenixRateLimit(errObj.retryAfter);
    }
    const waitMs = Math.min(90_000, parseRetryAfterMs(errObj.retryAfter));
    alexaRateLimitUntil = Math.max(alexaRateLimitUntil, Date.now() + waitMs);
    const secs = Math.max(10, Math.ceil((alexaRateLimitUntil - Date.now()) / 1000));
    return new Error(`Amazon Alexa limite temporairement les requêtes (HTTP 429). Patientez ~${secs} s avant de réessayer.`);
  }
  if (statusCode === 401 || statusCode === 403 || /401|403|unauth|cookie invalid|csrf/i.test(rawMessage)) {
    return new Error(`Session Amazon Alexa expirée (${Number.isFinite(statusCode) ? `HTTP ${statusCode}` : 'auth'}). Reconnectez votre compte Alexa.`);
  }
  if (statusCode === 503 || statusCode === 502 || statusCode === 504) {
    return new Error(`Service Amazon Alexa temporairement indisponible (HTTP ${statusCode}).`);
  }
  if (/^timeout$/i.test(rawMessage.trim()) || /etimedout/i.test(rawMessage)) {
    return new Error('Délai dépassé lors de l’envoi de la commande Alexa.');
  }
  if (/connection closed/i.test(rawMessage)) {
    return new Error('Connexion interrompue avec Amazon Alexa. Réessayez dans un instant.');
  }
  return err instanceof Error ? err : new Error(rawMessage || 'Erreur Alexa inconnue.');
}

async function runPhoenixAction(
  remote: AlexaRemoteClient,
  entityIds: string | string[],
  parameters: Record<string, unknown>,
  entityType: 'APPLIANCE' | 'GROUP' = 'APPLIANCE',
  timeoutMs = 10_000
): Promise<void> {
  const targets = (Array.isArray(entityIds) ? entityIds : [entityIds]).map((id) => id.trim()).filter(Boolean);
  if (targets.length === 0) return;

  const activePhoenixLimit = getActiveAlexaPhoenixRateLimitError();
  if (activePhoenixLimit) {
    throw activePhoenixLimit;
  }

  type PhoenixResponse = {
    controlResponses?: Array<Record<string, unknown>>;
    errors?: Array<{ code?: string; message?: string | null }>;
  };

  let result: PhoenixResponse;
  try {
    result = await withAlexaTimeout(
      new Promise<PhoenixResponse>((resolve, reject) => {
        if (typeof remote.httpsGet === 'function') {
          const controlRequests = targets.map((entityId) => ({
            entityId,
            entityType,
            parameters,
          }));
          remote.httpsGet(
            true,
            '/api/phoenix/state',
            (err, res) => {
              if (err) reject(err);
              else resolve(res || {});
            },
            {
              method: 'PUT',
              data: JSON.stringify({ controlRequests }),
              timeout: timeoutMs,
              // Prevent alexa-remote2 from silently sleeping 10–40s on 503/throttling
              failOnHttpError: true,
            }
          );
        } else {
          remote.executeSmarthomeDeviceAction(targets, parameters, entityType, (err, res) => {
            if (err) reject(err);
            else resolve(res || {});
          });
        }
      }),
      timeoutMs,
      'Délai dépassé lors de l’envoi de la commande Alexa.'
    );
  } catch (err) {
    throw normalizeAlexaRequestError(err);
  }

  if (Array.isArray(result.errors) && result.errors.length > 0) {
    const hasControlResponse = Array.isArray(result.controlResponses) && result.controlResponses.length > 0;
    if (!hasControlResponse || targets.length === 1) {
      const first = result.errors[0];
      throw new Error(mapPhoenixError(first.code, first.message));
    }
  }
}

async function executePhoenixPatch(
  remote: AlexaRemoteClient,
  entityIds: string | string[],
  patch: AlexaCommandPatch,
  entityType: 'APPLIANCE' | 'GROUP',
  timeoutMs = 10_000
): Promise<void> {
  const color = resolveColorHsv(patch);

  if (typeof patch.isOn === 'boolean') {
    await runPhoenixAction(remote, entityIds, { action: patch.isOn ? 'turnOn' : 'turnOff' }, entityType, timeoutMs);
  } else if (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || color) {
    await runPhoenixAction(remote, entityIds, { action: 'turnOn' }, entityType, timeoutMs);
  }

  if (typeof patch.brightness === 'number') {
    const clamped = Math.max(1, Math.min(100, Math.round(patch.brightness)));
    try {
      await runPhoenixAction(remote, entityIds, {
        action: 'setBrightness',
        brightness: Number((clamped / 100).toFixed(2)),
      }, entityType, timeoutMs);
    } catch {
      await runPhoenixAction(remote, entityIds, {
        action: 'setBrightness',
        brightness: clamped,
      }, entityType, timeoutMs);
    }
  }

  if (color) {
    const briVal = typeof patch.brightness === 'number'
      ? Math.max(0.05, Math.min(1, Number((patch.brightness / 100).toFixed(2))))
      : 1;
    try {
      await runPhoenixAction(remote, entityIds, {
        action: 'setColor',
        color: {
          hue: color.hue,
          saturation: Number((color.saturation / 100).toFixed(3)),
          brightness: briVal,
        },
      }, entityType, timeoutMs);
    } catch (colorErr) {
      try {
        await runPhoenixAction(remote, entityIds, {
          action: 'setColor',
          colorName: nearestAlexaColorName(color.hue, color.saturation),
        }, entityType, timeoutMs);
      } catch {
        if (typeof patch.isOn !== 'boolean' && typeof patch.brightness !== 'number') {
          throw colorErr;
        }
      }
    }
  } else if (typeof patch.colorTemp === 'number') {
    const kelvin = Math.max(2200, Math.min(6500, Math.round(patch.colorTemp)));
    try {
      await runPhoenixAction(remote, entityIds, {
        action: 'setColorTemperature',
        colorTemperatureInKelvin: kelvin,
      }, entityType, timeoutMs);
    } catch (err) {
      if (typeof patch.isOn !== 'boolean' && typeof patch.brightness !== 'number') {
        throw err;
      }
    }
  }
}

export async function controlAlexaSmarthomeDevice(
  entityId: string,
  patch: AlexaCommandPatch,
  deviceName = ''
): Promise<void> {
  if (!entityId.trim()) {
    throw new Error('Identifiant d’appareil Alexa Smart Home manquant.');
  }
  const execute = async (forceReinit = false): Promise<void> => {
    if (forceReinit) {
      if (remoteClient) {
        remoteClient.stop();
        remoteClient = null;
      }
      remotePromise = null;
    }
    const remote = await initializeRemote();
    const label = deviceName.trim() || findCachedAlexaDeviceName(entityId);
    if (getActiveAlexaPhoenixRateLimitError() && label) {
      await executeAlexaTextCommandFallback(remote, label, patch);
      return;
    }
    try {
      await executePhoenixPatch(remote, entityId, patch, 'APPLIANCE', 10_000);
    } catch (err) {
      if (label && isAlexaTimeoutOrThrottleError(err)) {
        const sent = await executeAlexaTextCommandFallback(remote, label, patch);
        if (sent) return;
      }
      throw err;
    }
  };

  try {
    await execute(false);
    updateCachedSmarthomeState([entityId], patch);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isAuthOrSessionError = /unauth|401|403|csrf|cookie|session|expirée|connectez|not initialized/i.test(msg);
    if (!isAuthOrSessionError) {
      throw err;
    }
    await execute(true);
    updateCachedSmarthomeState([entityId], patch);
  }
}

export async function controlAlexaSmarthomeGroup(
  groupId: string,
  patch: AlexaCommandPatch,
  fallbackMemberEntityIds: string[] = [],
  groupName = ''
): Promise<{ method: 'group' | 'members' | 'voice'; controlledCount: number }> {
  if (!groupId.trim()) {
    throw new Error('Identifiant de groupe Alexa manquant.');
  }
  const runOnce = async (forceReinit: boolean): Promise<{ method: 'group' | 'members' | 'voice'; controlledCount: number }> => {
    if (forceReinit) {
      if (remoteClient) {
        remoteClient.stop();
        remoteClient = null;
      }
      remotePromise = null;
    }
    const remote = await initializeRemote();
    const cleanGroupName = groupName.trim();

    // When Amazon's legacy Phoenix API is rate-limiting (HTTP 429), immediately relay
    // through /api/behaviors/preview (Alexa.TextCommand) instead of failing in a loop.
    if (getActiveAlexaPhoenixRateLimitError() && cleanGroupName) {
      const sent = await executeAlexaTextCommandFallback(remote, cleanGroupName, patch);
      if (sent) {
        updateCachedSmarthomeState(fallbackMemberEntityIds, patch);
        return { method: 'voice', controlledCount: Math.max(1, fallbackMemberEntityIds.length) };
      }
    }

    try {
      await executePhoenixPatch(remote, groupId, patch, 'GROUP', 6_000);
      updateCachedSmarthomeState(fallbackMemberEntityIds, patch);
      return {
        method: 'group',
        controlledCount: Math.max(1, fallbackMemberEntityIds.length),
      };
    } catch (groupErr) {
      const groupErrMsg = groupErr instanceof Error ? groupErr.message : '';
      if (/unauth|401|403|csrf|cookie|session|expirée|connectez|not initialized/i.test(groupErrMsg)) {
        throw groupErr;
      }
      if (isAlexaRateLimitedError(groupErr) || isAlexaTimeoutOrThrottleError(groupErr)) {
        if (cleanGroupName) {
          const sent = await executeAlexaTextCommandFallback(remote, cleanGroupName, patch);
          if (sent) {
            updateCachedSmarthomeState(fallbackMemberEntityIds, patch);
            return { method: 'voice', controlledCount: Math.max(1, fallbackMemberEntityIds.length) };
          }
        }
        throw groupErr;
      }
      let memberIds = Array.from(new Set(fallbackMemberEntityIds.map((id) => id.trim()).filter(Boolean)));
      if (memberIds.length === 0) {
        try {
          const [groups, smartDevices] = await Promise.all([
            withAlexaTimeout(getAlexaSmarthomeGroups(), 4_000, 'timeout').catch(() => [] as AlexaSmarthomeGroup[]),
            getAlexaSmarthomeDevices({ includeLiveState: false }).catch(() => [] as AlexaSmarthomeDevice[]),
          ]);
          const targetGroup = groups.find((g) => g.groupId === groupId);
          if (targetGroup) {
            const validById = new Map<string, string>();
            for (const sd of smartDevices) {
              if (!sd.enabled) continue;
              validById.set(sd.entityId, sd.entityId);
              validById.set(sd.applianceId, sd.entityId);
              validById.set(sd.endpointId, sd.entityId);
            }
            memberIds = Array.from(
              new Set(
                targetGroup.memberIds
                  .map((mId) => validById.get(mId) || '')
                  .filter(Boolean)
              )
            );
          }
        } catch {
          // Fallback discovery optional
        }
      }

      if (memberIds.length > 0) {
        // Send a single batched APPLIANCE PUT per action instead of N parallel requests
        // to avoid Amazon throttling and cascading timeouts.
        await executePhoenixPatch(remote, memberIds, patch, 'APPLIANCE', 10_000);
        updateCachedSmarthomeState(memberIds, patch);
        return { method: 'members', controlledCount: memberIds.length };
      }

      throw groupErr;
    }
  };

  try {
    return await runOnce(false);
  } catch (err) {
    if (isAlexaRateLimitedError(err)) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : '';
    const isAuthOrSessionError = /unauth|401|403|csrf|cookie|session|expirée|connectez|not initialized/i.test(msg);
    if (!isAuthOrSessionError) {
      throw err;
    }
    return await runOnce(true);
  }
}

export async function getAlexaAccountRoutines(): Promise<AlexaAccountRoutine[]> {
  const remote = await initializeRemote();
  const raw = await new Promise<unknown>((resolve, reject) => {
    remote.getAutomationRoutines(200, (err, res) => (err ? reject(err) : resolve(res)));
  });
  if (!Array.isArray(raw)) return [];
  const routines: AlexaAccountRoutine[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const automationId = String(rec.automationId || '').trim();
    if (!automationId) continue;
    const name = String(rec.name || '').trim();
    let utterance = '';
    const triggers = Array.isArray(rec.triggers) ? rec.triggers : [];
    for (const t of triggers) {
      if (t && typeof t === 'object') {
        const payload = (t as { payload?: { utterance?: unknown } }).payload;
        if (typeof payload?.utterance === 'string' && payload.utterance.trim()) {
          utterance = payload.utterance.trim();
          break;
        }
      }
    }
    routines.push({
      automationId,
      name: name || (utterance ? `Alexa : ${utterance}` : `Routine Alexa (${automationId.slice(0, 8)})`),
      utterance: utterance ? `Alexa, ${utterance}` : 'Routine Amazon Alexa',
      enabled: rec.status === undefined || String(rec.status).toUpperCase() === 'ENABLED',
    });
  }
  return routines;
}

export async function executeAlexaAccountRoutine(automationId: string): Promise<void> {
  const remote = await initializeRemote();
  const raw = await new Promise<unknown>((resolve, reject) => {
    remote.getAutomationRoutines(200, (err, res) => (err ? reject(err) : resolve(res)));
  });
  const list = Array.isArray(raw) ? raw : [];
  const match = list.find(
    (item) => item && typeof item === 'object' && String((item as { automationId?: unknown }).automationId || '') === automationId
  );
  if (!match) {
    throw new Error('Routine Alexa introuvable dans le compte Amazon.');
  }
  const firstSerial = Object.keys(remote.serialNumbers || {})[0] || '';
  await new Promise<void>((resolve, reject) => {
    remote.executeAutomationRoutine(firstSerial, match, (err) => (err ? reject(err) : resolve()));
  });
}

export async function discoverAlexaSmarthomeDevices(): Promise<AlexaSmarthomeDevice[]> {
  const remote = await initializeRemote();
  await new Promise<void>((resolve) => {
    remote.discoverSmarthomeDevice(() => resolve());
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  return getAlexaSmarthomeDevices();
}

export async function findAndControlAlexaDeviceByName(
  targetName: string,
  externalId: string,
  patch: AlexaCommandPatch
): Promise<{ matched: boolean; applied?: boolean; entityId?: string; detail?: string }> {
  if (!isAlexaConfigured()) {
    return { matched: false, applied: false };
  }
  try {
    const smartDevices = await getAlexaSmarthomeDevices({ includeLiveState: false });
    const normTarget = normalizeSmarthomeName(targetName);
    const normStrippedTarget = normalizeSmarthomeName(stripDeviceModelSuffix(targetName));

    let match = smartDevices.find(
      (d) =>
        (externalId && (d.entityId === externalId || d.applianceId === externalId || d.endpointId === externalId)) ||
        (normTarget && normalizeSmarthomeName(d.name) === normTarget)
    );

    if (!match && normStrippedTarget) {
      match = smartDevices.find((d) => {
        const normD = normalizeSmarthomeName(d.name);
        const normStrippedD = normalizeSmarthomeName(stripDeviceModelSuffix(d.name));
        return normD === normStrippedTarget || normStrippedD === normStrippedTarget;
      });
    }

    if (!match && normStrippedTarget.length >= 5) {
      const prefixMatches = smartDevices.filter((d) => {
        if (!d.enabled) return false;
        const normD = normalizeSmarthomeName(d.name);
        if (normD.length < 5) return false;
        return normStrippedTarget.startsWith(normD) || normD.startsWith(normStrippedTarget);
      });
      if (prefixMatches.length === 1) {
        match = prefixMatches[0];
      }
    }

    if (!match) {
      return { matched: false, applied: false };
    }
    await controlAlexaSmarthomeDevice(match.entityId, patch, match.name || targetName);
    return { matched: true, applied: true, entityId: match.entityId, detail: 'Amazon Alexa Smart Home' };
  } catch (err) {
    return {
      matched: true,
      applied: false,
      detail: err instanceof Error ? err.message : 'Erreur Alexa Smart Home',
    };
  }
}

export function disconnectAlexa(): void {
  clearReconnectTimer();
  reconnectAttempt = 0;
  alexaRateLimitUntil = 0;
  alexaPhoenixRateLimitUntil = 0;
  cachedSmarthomeDirectory = null;
  cachedSmarthomeLive = null;
  inFlightSmarthomeLive = null;
  cachedEchoDevices = null;
  if (remoteClient) remoteClient.stop();
  remoteClient = null;
  remotePromise = null;
  alexaCookie.stopProxyServer();
  db.prepare('DELETE FROM alexa_remote_config WHERE id = 1').run();
  loginState = 'idle';
  loginError = '';
  loginStarting = false;
}

async function alexaHttpsJson(
  remote: AlexaRemoteClient,
  method: 'POST' | 'PUT' | 'DELETE',
  endpointPath: string,
  body?: Record<string, unknown>,
  timeoutMs = 8_000
): Promise<unknown> {
  if (typeof remote.httpsGet !== 'function') {
    throw new Error('Client Alexa indisponible pour cette opération.');
  }
  const activeLimit = getActiveAlexaPhoenixRateLimitError();
  if (activeLimit) throw activeLimit;
  try {
    return await withAlexaTimeout(
      new Promise<unknown>((resolve, reject) => {
        remote.httpsGet!(
          true,
          endpointPath,
          (err, res) => {
            if (err) reject(err);
            else resolve(res ?? {});
          },
          {
            method,
            ...(body ? { data: JSON.stringify(body) } : {}),
            timeout: timeoutMs,
            failOnHttpError: true,
          }
        );
      }),
      timeoutMs,
      'Délai dépassé lors de la synchronisation avec Amazon Alexa.'
    );
  } catch (err) {
    throw normalizeAlexaRequestError(err, 'phoenix');
  }
}

export async function createAlexaSmarthomeGroup(
  name: string,
  memberEntityIds: string[]
): Promise<{ synced: boolean; groupId?: string; detail: string }> {
  const cleanName = name.trim().slice(0, 60);
  if (!cleanName) return { synced: false, detail: 'Nom de groupe invalide.' };
  if (!isAlexaConfigured()) {
    return { synced: false, detail: 'Compte Amazon Alexa non connecté.' };
  }
  const applianceIds = Array.from(new Set(memberEntityIds.map((id) => id.trim()).filter(Boolean)));
  try {
    const remote = await initializeRemote();
    const res = await alexaHttpsJson(remote, 'POST', '/api/phoenix/group', {
      groupName: cleanName,
      groupType: 'APPLIANCE_GROUP',
      applianceIds,
    }) as {
      groupId?: unknown;
      groupIdentity?: { groupId?: unknown };
      applianceGroup?: { groupId?: unknown; groupIdentity?: { groupId?: unknown } };
    };
    const groupId = String(
      res?.groupIdentity?.groupId ||
      res?.groupId ||
      res?.applianceGroup?.groupIdentity?.groupId ||
      res?.applianceGroup?.groupId ||
      ''
    ).trim();
    cachedSmarthomeDirectory = null;
    cachedSmarthomeLive = null;
    return {
      synced: Boolean(groupId),
      groupId: groupId || undefined,
      detail: groupId
        ? 'Groupe créé et synchronisé avec Amazon Alexa.'
        : 'Amazon Alexa n’a pas confirmé d’identifiant de groupe (enregistré localement).',
    };
  } catch (err) {
    return {
      synced: false,
      detail: `Alexa : ${err instanceof Error ? err.message : 'création du groupe refusée'}.`,
    };
  }
}

export async function updateAlexaSmarthomeGroup(
  groupId: string,
  name: string,
  memberEntityIds: string[],
  groupType = 'APPLIANCE_GROUP'
): Promise<{ synced: boolean; detail: string }> {
  const cleanGroupId = groupId.trim();
  const cleanName = name.trim().slice(0, 60);
  if (!cleanGroupId || !cleanName) {
    return { synced: false, detail: 'Identifiant ou nom de groupe Alexa invalide.' };
  }
  if (!isAlexaConfigured()) {
    return { synced: false, detail: 'Compte Amazon Alexa non connecté.' };
  }
  const applianceIds = Array.from(new Set(memberEntityIds.map((id) => id.trim()).filter(Boolean)));
  try {
    const remote = await initializeRemote();
    await alexaHttpsJson(
      remote,
      'PUT',
      `/api/phoenix/group/${encodeURIComponent(cleanGroupId)}`,
      {
        groupId: cleanGroupId,
        groupName: cleanName,
        groupType,
        applianceIds,
      }
    );
    cachedSmarthomeDirectory = null;
    cachedSmarthomeLive = null;
    return { synced: true, detail: 'Groupe mis à jour dans Amazon Alexa.' };
  } catch (err) {
    return {
      synced: false,
      detail: `Alexa : ${err instanceof Error ? err.message : 'mise à jour du groupe refusée'}.`,
    };
  }
}

export async function deleteAlexaSmarthomeGroup(
  groupId: string
): Promise<{ synced: boolean; detail: string }> {
  const cleanGroupId = groupId.trim();
  if (!cleanGroupId) return { synced: false, detail: 'Identifiant de groupe Alexa manquant.' };
  if (!isAlexaConfigured()) {
    return { synced: false, detail: 'Compte Amazon Alexa non connecté.' };
  }
  try {
    const remote = await initializeRemote();
    await alexaHttpsJson(
      remote,
      'DELETE',
      `/api/phoenix/group/${encodeURIComponent(cleanGroupId)}`
    );
    cachedSmarthomeDirectory = null;
    cachedSmarthomeLive = null;
    return { synced: true, detail: 'Groupe supprimé d’Amazon Alexa.' };
  } catch (err) {
    return {
      synced: false,
      detail: `Alexa : ${err instanceof Error ? err.message : 'suppression du groupe refusée'}.`,
    };
  }
}

export async function renameAlexaDevice(
  externalId: string,
  currentName: string,
  newName: string
): Promise<{ synced: boolean; detail: string }> {
  const cleanName = newName.trim().slice(0, 80);
  if (!cleanName || !isAlexaConfigured()) {
    return { synced: false, detail: 'Compte Amazon Alexa non connecté.' };
  }
  try {
    const remote = await initializeRemote();
    const echoMatch =
      (externalId && remote.serialNumbers[externalId]) ||
      Object.values(remote.serialNumbers || {}).find(
        (d) =>
          currentName &&
          normalizeSmarthomeName(d.accountName || '') === normalizeSmarthomeName(currentName)
      );

    if (echoMatch?.serialNumber) {
      await alexaHttpsJson(
        remote,
        'PUT',
        `/api/devices-v2/device/${encodeURIComponent(echoMatch.serialNumber)}`,
        {
          accountName: cleanName,
          serialNumber: echoMatch.serialNumber,
          deviceType: echoMatch.deviceType,
        }
      );
      cachedEchoDevices = null;
      return { synced: true, detail: 'Enceinte Echo renommée sur Amazon Alexa.' };
    }

    const smartDevices = await getAlexaSmarthomeDevices({ includeLiveState: false }).catch(() => [] as AlexaSmarthomeDevice[]);
    const normCurrent = normalizeSmarthomeName(currentName);
    const match = smartDevices.find(
      (d) =>
        (externalId && (d.entityId === externalId || d.applianceId === externalId || d.endpointId === externalId)) ||
        (normCurrent && normalizeSmarthomeName(d.name) === normCurrent)
    );
    if (!match) {
      return {
        synced: false,
        detail: 'Appareil absent du compte Amazon Alexa (renommé localement uniquement).',
      };
    }

    await alexaHttpsJson(
      remote,
      'PUT',
      `/api/phoenix/appliance/${encodeURIComponent(match.applianceId || match.entityId)}`,
      { friendlyName: cleanName }
    );
    cachedSmarthomeDirectory = null;
    cachedSmarthomeLive = null;
    return { synced: true, detail: 'Appareil renommé dans Amazon Alexa Smart Home.' };
  } catch (err) {
    return {
      synced: false,
      detail: `Alexa : ${err instanceof Error ? err.message : 'renommage refusé par Amazon'}.`,
    };
  }
}

export async function triggerAlexaDiscoveryQuiet(): Promise<boolean> {
  if (!isAlexaConfigured() || getActiveAlexaPhoenixRateLimitError()) return false;
  try {
    const remote = await initializeRemote();
    await alexaHttpsJson(remote, 'POST', '/api/phoenix/discovery', undefined, 5_000);
    cachedSmarthomeDirectory = null;
    cachedSmarthomeLive = null;
    return true;
  } catch {
    return false;
  }
}

export interface AlexaRoutineSyncInput {
  automationId?: string;
  name: string;
  enabled: boolean;
  triggerPhrase?: string;
  timeTrigger?: { time: string; days: number[] };
  speakMessage?: string;
  textCommands?: string[];
  echoName?: string;
}

export interface AlexaRoutineSyncOutcome {
  synced: boolean;
  status: 'synced' | 'error' | 'not_connected' | 'unsupported';
  automationId?: string;
  detail: string;
}

function buildAlexaDaysOfWeek(days: number[]): string[] {
  const map: Record<number, string> = {
    1: 'MONDAY',
    2: 'TUESDAY',
    3: 'WEDNESDAY',
    4: 'THURSDAY',
    5: 'FRIDAY',
    6: 'SATURDAY',
    7: 'SUNDAY',
  };
  const unique = Array.from(new Set(days.filter((d) => d >= 1 && d <= 7)));
  if (unique.length === 0 || unique.length === 7) return ['EVERYDAY'];
  return unique.map((d) => map[d]).filter(Boolean);
}

function pickEchoDeviceForRoutine(
  remote: AlexaRemoteClient,
  preferredName?: string
): AlexaDeviceRecord | null {
  const all = Object.values(remote.serialNumbers || {});
  if (all.length === 0) return null;
  if (preferredName && preferredName.trim()) {
    const norm = normalizeSmarthomeName(preferredName);
    const exact = all.find(
      (d) =>
        d.serialNumber === preferredName.trim() ||
        normalizeSmarthomeName(d.accountName || '') === norm
    );
    if (exact) return exact;
  }
  const echo = all.find((d) => {
    const family = (d.deviceFamily || '').toLowerCase();
    return (family.includes('echo') || d.hasMusicPlayer) && d.online !== false;
  });
  return echo || all[0] || null;
}

function buildAlexaRoutinePayload(
  remote: AlexaRemoteClient,
  input: AlexaRoutineSyncInput
): Record<string, unknown> {
  const cleanName = input.name.trim().slice(0, 80);
  const echo = pickEchoDeviceForRoutine(remote, input.echoName);
  const deviceType = echo?.deviceType || 'A3S5BH2HU6VAYF';
  const deviceSerialNumber = echo?.serialNumber || '';
  const customerId = echo?.deviceOwnerCustomerId || 'ALEXA_CURRENT_CUSTOMER_ID';
  const locale = (getStoredAlexaConfig()?.amazon_page === 'amazon.fr') ? 'fr-FR' : 'fr-CA';

  const triggers: Array<Record<string, unknown>> = [];
  const rawUtterance = (input.triggerPhrase || cleanName)
    .replace(/^alexa[,!\s]+/i, '')
    .trim()
    .slice(0, 100);

  if (input.timeTrigger && /^\d{2}:\d{2}$/.test(input.timeTrigger.time)) {
    const [hh, mm] = input.timeTrigger.time.split(':');
    const timeOfDay = `${hh}:${mm}:00.000`;
    const recur = buildAlexaDaysOfWeek(input.timeTrigger.days);
    triggers.push({
      payload: {
        customerId,
        timeOfDay,
        schedule: {
          '@type': 'com.amazon.alexa.behaviors.model.Schedule',
          startTime: timeOfDay,
          recurrence: recur.includes('EVERYDAY')
            ? ['EVERYDAY']
            : recur,
        },
      },
      id: `amzn1.alexa.automation.trigger.${crypto.randomUUID()}`,
      type: 'ScheduledAbsoluteTime',
      timeLapse: null,
      skillId: 'amzn1.ask.1p.routines.time',
    });
  } else {
    triggers.push({
      payload: {
        customerId,
        utterance: rawUtterance || cleanName,
        locale,
        marketplaceId: 'ALEXA_CURRENT_MARKETPLACE_ID',
      },
      id: `amzn1.alexa.automation.trigger.${crypto.randomUUID()}`,
      type: 'CustomUtterance',
      timeLapse: null,
      skillId: 'amzn1.ask.1p.customutterance',
    });
  }

  const nodesToRun: Array<Record<string, unknown>> = [];
  for (const cmd of (input.textCommands || []).slice(0, 6)) {
    const cleanCmd = cmd.trim().slice(0, 140);
    if (!cleanCmd) continue;
    nodesToRun.push({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.TextCommand',
      skillId: 'amzn1.ask.1p.tellalexa',
      operationPayload: {
        deviceType,
        deviceSerialNumber,
        locale,
        customerId,
        text: cleanCmd,
      },
    });
  }

  if (input.speakMessage && input.speakMessage.trim()) {
    nodesToRun.push({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.Speak',
      skillId: 'amzn1.ask.1p.saysomething',
      operationPayload: {
        deviceType,
        deviceSerialNumber,
        locale,
        customerId,
        textToSpeak: input.speakMessage.trim().slice(0, 240),
      },
    });
  }

  if (nodesToRun.length === 0) {
    nodesToRun.push({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.Speak',
      skillId: 'amzn1.ask.1p.saysomething',
      operationPayload: {
        deviceType,
        deviceSerialNumber,
        locale,
        customerId,
        textToSpeak: `${cleanName} exécuté.`,
      },
    });
  }

  const sequence = {
    '@type': 'com.amazon.alexa.behaviors.model.Sequence',
    startNode: {
      '@type': 'com.amazon.alexa.behaviors.model.SerialNode',
      nodesToExecute: nodesToRun,
    },
  };

  return {
    '@type': 'com.amazon.alexa.behaviors.model.Automation',
    name: cleanName,
    triggers,
    sequence,
    status: input.enabled ? 'ENABLED' : 'DISABLED',
    ...(input.automationId ? { automationId: input.automationId } : {}),
  };
}

export async function createOrUpdateAlexaRoutine(
  input: AlexaRoutineSyncInput
): Promise<AlexaRoutineSyncOutcome> {
  if (!isAlexaConfigured()) {
    return {
      synced: false,
      status: 'not_connected',
      detail: 'Compte Amazon Alexa non connecté.',
    };
  }
  try {
    const remote = await initializeRemote();
    const payload = buildAlexaRoutinePayload(remote, input);
    const isUpdate = Boolean(input.automationId && input.automationId.trim());
    const endpoint = isUpdate
      ? `/api/behaviors/automations/${encodeURIComponent(input.automationId!.trim())}`
      : '/api/behaviors/automations';
    const res = await alexaHttpsJson(
      remote,
      isUpdate ? 'PUT' : 'POST',
      endpoint,
      payload,
      10_000
    ) as Record<string, unknown> | null;

    const returnedId =
      (res && typeof res.automationId === 'string' && res.automationId.trim()) ||
      input.automationId?.trim() ||
      '';

    if (returnedId) {
      return {
        synced: true,
        status: 'synced',
        automationId: returnedId,
        detail: isUpdate
          ? 'Routine mise à jour dans Amazon Alexa.'
          : 'Routine créée et synchronisée dans Amazon Alexa.',
      };
    }
    return {
      synced: false,
      status: 'unsupported',
      detail: 'Amazon Alexa n’a pas confirmé la création distante (action conservée dans SysNest).',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Erreur inconnue';
    const unsupported = /403|404|405|not allowed|forbidden/i.test(msg);
    return {
      synced: false,
      status: unsupported ? 'unsupported' : 'error',
      detail: `Alexa : ${msg}`,
    };
  }
}

export async function deleteAlexaRoutine(automationId: string): Promise<AlexaRoutineSyncOutcome> {
  const cleanId = automationId.trim();
  if (!cleanId) {
    return { synced: false, status: 'unsupported', detail: 'Aucune routine Alexa associée.' };
  }
  if (!isAlexaConfigured()) {
    return { synced: false, status: 'not_connected', detail: 'Compte Amazon Alexa non connecté.' };
  }
  try {
    const remote = await initializeRemote();
    await alexaHttpsJson(
      remote,
      'DELETE',
      `/api/behaviors/automations/${encodeURIComponent(cleanId)}`,
      undefined,
      8_000
    );
    return {
      synced: true,
      status: 'synced',
      automationId: cleanId,
      detail: 'Routine supprimée dans Amazon Alexa.',
    };
  } catch (err) {
    return {
      synced: false,
      status: 'error',
      detail: `Alexa : ${err instanceof Error ? err.message : 'suppression refusée'}.`,
    };
  }
}



import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { db, getOrCreateSessionSecret } from './db.ts';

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
  supportsPower: boolean;
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
}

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
    value: number | string,
    callback: (error?: Error | null) => void
  ): void;
  getSmarthomeDevices(callback: (error?: Error | null, result?: unknown) => void): void;
  getSmarthomeDevicesV2(callback: (error?: Error | null, result?: AlexaSmarthomeEndpointV2[]) => void): void;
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
  const initialized = pending.catch((error: unknown) => {
    if (remoteClient === remote) remoteClient = null;
    remotePromise = null;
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

function normalizeSmarthomeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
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

export async function getAlexaSmarthomeDevices(): Promise<AlexaSmarthomeDevice[]> {
  const remote = await initializeRemote();

  let endpoints: AlexaSmarthomeEndpointV2[] = [];
  try {
    endpoints = await new Promise<AlexaSmarthomeEndpointV2[]>((resolve, reject) => {
      remote.getSmarthomeDevicesV2((err, items) => {
        if (err) reject(err);
        else resolve(Array.isArray(items) ? items : []);
      });
    });
  } catch {
    const legacy = await new Promise<unknown>((resolve, reject) => {
      remote.getSmarthomeDevices((err, res) => err ? reject(err) : resolve(res));
    });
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

    if (!supportsPower && !supportsBrightness && !['LIGHT', 'SMARTPLUG', 'SWITCH'].some((t) => primaryCat.includes(t) || applianceTypes.includes(t))) {
      continue;
    }

    const name = item.friendlyName || legacy.friendlyName || legacy.modelName || 'Appareil Alexa';
    const description = legacy.friendlyDescription || '';
    const category = categorizeSmarthomeDevice(primaryCat, applianceTypes, name, description);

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
      supportsPower,
      supportsBrightness,
      supportsColorTemp,
    });
  }

  // Query live power/brightness/connectivity states in batches
  const queryIds = mapped.map((d) => d.entityId).filter(Boolean);
  for (let i = 0; i < queryIds.length; i += 25) {
    const batch = queryIds.slice(i, i + 25);
    try {
      const stateRes = await new Promise<{
        deviceStates?: Array<{ entity?: { entityId?: string }; capabilityStates?: string[] }>;
        errors?: Array<{ code?: string; entity?: { entityId?: string } }>;
      }>((resolve) => {
        remote.querySmarthomeDevices(batch, 'APPLIANCE', 12000, (_err, res) => resolve(res || {}));
      });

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

  return mapped.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

async function runPhoenixAction(
  remote: AlexaRemoteClient,
  entityId: string,
  parameters: Record<string, unknown>
): Promise<void> {
  const result = await new Promise<{
    controlResponses?: Array<Record<string, unknown>>;
    errors?: Array<{ code?: string; message?: string | null }>;
  }>((resolve, reject) => {
    remote.executeSmarthomeDeviceAction([entityId], parameters, 'APPLIANCE', (err, res) => {
      if (err) reject(err);
      else resolve(res || {});
    });
  });

  if (Array.isArray(result.errors) && result.errors.length > 0) {
    const first = result.errors[0];
    throw new Error(mapPhoenixError(first.code, first.message));
  }
}

export async function controlAlexaSmarthomeDevice(
  entityId: string,
  patch: { isOn?: boolean; brightness?: number; colorTemp?: number }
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

    if (typeof patch.isOn === 'boolean') {
      await runPhoenixAction(remote, entityId, { action: patch.isOn ? 'turnOn' : 'turnOff' });
    } else if (typeof patch.brightness === 'number') {
      await runPhoenixAction(remote, entityId, { action: 'turnOn' });
    }

    if (typeof patch.brightness === 'number') {
      const clamped = Math.max(1, Math.min(100, Math.round(patch.brightness)));
      try {
        await runPhoenixAction(remote, entityId, {
          action: 'setBrightness',
          brightness: Number((clamped / 100).toFixed(2)),
        });
      } catch {
        await runPhoenixAction(remote, entityId, {
          action: 'setBrightness',
          brightness: clamped,
        });
      }
    }

    if (typeof patch.colorTemp === 'number') {
      const kelvin = Math.max(2200, Math.min(6500, Math.round(patch.colorTemp)));
      try {
        await runPhoenixAction(remote, entityId, {
          action: 'setColorTemperature',
          colorTemperatureInKelvin: kelvin,
        });
      } catch (err) {
        // Color temp is optional if combined with power/brightness on a dimmable-only bulb
        if (typeof patch.isOn !== 'boolean' && typeof patch.brightness !== 'number') {
          throw err;
        }
      }
    }
  };

  try {
    await execute(false);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/introuvable|hors ligne|injoignable|refusée/i.test(msg)) {
      throw err;
    }
    await execute(true);
  }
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
  patch: { isOn?: boolean; brightness?: number; colorTemp?: number }
): Promise<{ matched: boolean; entityId?: string; detail?: string }> {
  if (!isAlexaConfigured()) {
    return { matched: false };
  }
  try {
    const smartDevices = await getAlexaSmarthomeDevices();
    const normTarget = normalizeSmarthomeName(targetName);
    const match = smartDevices.find(
      (d) =>
        (externalId && (d.entityId === externalId || d.applianceId === externalId || d.endpointId === externalId)) ||
        (normTarget && normalizeSmarthomeName(d.name) === normTarget)
    );
    if (!match) {
      return { matched: false };
    }
    await controlAlexaSmarthomeDevice(match.entityId, patch);
    return { matched: true, entityId: match.entityId, detail: 'Amazon Alexa Smart Home' };
  } catch (err) {
    return {
      matched: true,
      detail: err instanceof Error ? err.message : 'Erreur Alexa Smart Home',
    };
  }
}

export function disconnectAlexa(): void {
  clearReconnectTimer();
  reconnectAttempt = 0;
  if (remoteClient) remoteClient.stop();
  remoteClient = null;
  remotePromise = null;
  alexaCookie.stopProxyServer();
  db.prepare('DELETE FROM alexa_remote_config WHERE id = 1').run();
  loginState = 'idle';
  loginError = '';
  loginStarting = false;
}

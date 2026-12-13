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
  online?: boolean;
  hasMusicPlayer?: boolean;
  isControllable?: boolean;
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
    command: AlexaRemoteCommand,
    value: number | string,
    callback: (error?: Error | null) => void
  ): void;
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
          reject(new Error('Connexion à Amazon Alexa impossible. Vérifiez la connexion Internet et reconnectez le compte si nécessaire.'));
        }
        return;
      }
      saveRefreshedRegistration();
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

export function getAlexaRemoteStatus(): {
  configured: boolean;
  connected: boolean;
  loginState: 'idle' | 'waiting' | 'connected' | 'error';
  loginUrl: string | null;
  error: string;
  amazonPage: string;
} {
  const config = getStoredAlexaConfig();
  return {
    configured: Boolean(config?.registration_data_encrypted),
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
          loginError = 'Compte lié, mais Alexa ne répond pas. Réessayez d’actualiser les appareils.';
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
    .map((device) => ({
      serialNumber: device.serialNumber,
      name: device.accountName || device.deviceTypeFriendlyName || 'Echo',
      model: device.deviceTypeFriendlyName || 'Amazon Echo',
      online: device.online !== false,
      controllable: device.isControllable === true,
    }))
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
  const remote = await initializeRemote();
  if (!remote.serialNumbers[serialNumber]) {
    throw new Error('Appareil Alexa introuvable dans le compte lié.');
  }
  const commandValue = command === 'volume' ? value : '';
  if (command === 'volume' && (value === undefined || !Number.isInteger(value) || value < 0 || value > 100)) {
    throw new Error('Le volume doit être compris entre 0 et 100.');
  }
  await new Promise<void>((resolve, reject) => {
    remote.sendCommand(serialNumber, command, commandValue ?? '', (error) => error ? reject(error) : resolve());
  });
}

export function disconnectAlexa(): void {
  if (remoteClient) remoteClient.stop();
  remoteClient = null;
  remotePromise = null;
  alexaCookie.stopProxyServer();
  db.prepare('DELETE FROM alexa_remote_config WHERE id = 1').run();
  loginState = 'idle';
  loginError = '';
  loginStarting = false;
}

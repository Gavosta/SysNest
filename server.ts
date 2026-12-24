import 'dotenv/config';
import express from 'express';
import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import dns from 'node:dns/promises';
import net from 'node:net';
import { readDiskUsage, readNetworkCounters, type NetworkCounters } from './server/systemTelemetry.ts';
import { WebSocketServer, WebSocket } from 'ws';
import {
  db,
  DATA_DIR,
  CLOUD_DIR,
  MEDIA_DIR,
  createSqliteSnapshotBackup,
  getBackupSummary,
  getOrCreateSessionSecret,
} from './server/db.ts';
import { getGigaHubWifiTraffic } from './server/gigaHub.ts';
import {
  CameraPrivacyModeError,
  deleteCameraRecording,
  forceStopCameraRecording,
  getCameraRecordingFilePath,
  getCameraRecordingState,
  initializeCameraRecordingService,
  setCameraRecordingNotifier,
  setCameraRecordingStorage,
  startCameraRecording,
  stopCameraRecording,
} from './server/cameraRecording.ts';
import {
  controlAlexaSmarthomeDevice,
  controlAlexaSmarthomeGroup,
  createAlexaSmarthomeGroup,
  createOrUpdateAlexaRoutine,
  deleteAlexaRoutine,
  deleteAlexaSmarthomeGroup,
  disconnectAlexa,
  discoverAlexaSmarthomeDevices,
  executeAlexaAccountRoutine,
  getAlexaAccountRoutines,
  getAlexaDevices,
  getAlexaRemoteStatus,
  getAlexaSmarthomeDevices,
  getAlexaSmarthomeGroups,
  initAlexaAutoReconnect,
  isAlexaConfigured,
  normalizeSmarthomeName,
  renameAlexaDevice,
  sendAlexaCommand,
  speakOnAlexaDevice,
  startAlexaLogin,
  stripDeviceModelSuffix,
  triggerAlexaDiscoveryQuiet,
  updateAlexaSmarthomeGroup,
  type AlexaCommandPatch,
  type AlexaRemoteCommand,
  type AlexaSmarthomeDevice,
} from './server/alexaRemote.ts';
import {
  hashPassword,
  verifyPassword,
  verifyEnvPasscode,
  signAuthToken,
  verifyAuthToken,
  requireAuth,
  requireMediaQueryOrBearerAuth,
  requireAdmin,
  detectClientPlatform,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  buildCameraRtspCandidates,
  classifyCameraFfmpegError,
  classifySmartWifiDevice,
  controlCameraPrivacyMode,
  controlPhysicalDevice,
  discoverOnvifStreamUri,
  getLocalNetworkInfo,
  grabCameraLiveJpeg,
  isUsableLanIpv4,
  normalizeMac,
  probeAndSyncAddedDevice,
  readTapoLocalCameraPrivacy,
  scanLocalNetwork,
  startCameraMjpegStream,
  syncTapoCloudDevices,
  type DiscoveredHardware,
} from './server/networkDiscovery.ts';
import {
  listTapoCloudSmartActions,
  renameTapoCloudDevice,
  resolveColorHsv,
  trySyncTapoCloudGroup,
  trySyncTapoCloudSmartAction,
} from './server/tapoCloud.ts';
import {
  checkAllDevicesFirmware,
  checkSingleDeviceFirmware,
  getCachedFirmwareScan,
  getDeviceFirmwareProgress,
  installDeviceFirmware,
} from './server/firmware.ts';
import {
  buildAlexaTextCommandsForAction,
  evaluateSmartActionConditions,
  getMinuteBucketKey,
  isEffectiveTimeActive,
  isSmartActionScheduledNow,
  mapSmartActionRow,
  sanitizeSmartActionInput,
} from './server/smartActions.ts';
import {
  controlFireTv,
  pairSamsungTv,
  sendSamsungTvCommand,
  wakeTvByMac,
  type TvAction,
} from './server/tvRemote.ts';
import {
  extractTailscaleHostFromRequest,
  isPlaceholderTailscaleHost,
  listLocalDockerContainers,
  normalizeTailscaleHostInput,
  probeContainerEndpoint,
  probeLocalTailscaleCli,
  runDockerContainerAction,
  validateContainerHttpsUrl,
} from './server/containersAndTailscale.ts';
import type {
  ClientPlatform,
  ConnectedClient,
  ContainerCategory,
  ContainerMonitor,
  ContainerStatus,
  DeviceBrand,
  DeviceCategory,
  DeviceGroupSummary,
  DeviceSource,
  DeviceStatus,
  GroupSyncConfig,
  DiscoveredDeviceCandidate,
  DiscoveryState,
  HomeDevice,
  QosPriority,
  SmartAction,
  SmartActionStep,
  SmartActionSyncStatusMap,
  UserRole,
} from './src/types.ts';

const PORT = Number(process.env.HUB_PORT || process.env.PORT || 3000);
initializeCameraRecordingService();
const APP_STARTED_AT = new Date().toISOString();
let previousNetworkCounters: NetworkCounters | null = null;
let previousNetworkSampleAt = 0;
const app = express();
app.set('trust proxy', 1);
const MOBILE_WEB_ORIGIN = 'https://appassets.androidplatform.net';
const SERVER_RELEASE_VERSION = process.env.SYSNEST_RELEASE_VERSION || '0.0.0';
app.use((req, res, next) => {
  if (req.headers.origin !== MOBILE_WEB_ORIGIN) {
    next();
    return;
  }
  res.setHeader('Access-Control-Allow-Origin', MOBILE_WEB_ORIGIN);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, Range, X-Requested-With, X-Media-Filename, X-Media-Title, X-Media-Auto-Enrich, X-Media-Target-Directory'
  );
  res.setHeader('Vary', 'Origin');
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use(express.json({ limit: '2mb' }));

const PLAYON_INTEGRATION_PATH = path.join(DATA_DIR, 'playon-integration.json');

app.get('/api/version', (_req, res) => {
  res.json({ version: SERVER_RELEASE_VERSION });
});

function encryptGigaHubPassword(password: string): string {
  const key = crypto.createHash('sha256').update(getOrCreateSessionSecret()).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptGigaHubPassword(value: string): string {
  const [ivHex, tagHex, dataHex] = value.split(':');
  if (!ivHex || !tagHex || !dataHex) throw new Error('Configuration chiffrée du Giga Hub invalide.');
  const key = crypto.createHash('sha256').update(getOrCreateSessionSecret()).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

function encryptTvSecret(value: string): string {
  const key = crypto.createHash('sha256').update(getOrCreateSessionSecret()).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptTvSecret(value: string): string {
  const [ivHex, tagHex, dataHex] = value.split(':');
  if (!ivHex || !tagHex || !dataHex) throw new Error('Données d’association du téléviseur invalides.');
  const key = crypto.createHash('sha256').update(getOrCreateSessionSecret()).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

function isPrivateIpv4Address(value: string): boolean {
  if (net.isIP(value) !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

interface PlayOnIntegrationConfig {
  baseUrl: string;
  token: string;
}

interface PlayOnMonitoringPayload {
  serverName: string;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  updateCheckedAt: string;
  updateSource: 'github' | 'local';
  releaseUrl: string;
  startedAt: number;
  startedAtIso: string;
  uptimeSeconds: number;
  downloadBytesPerSec: number;
  uploadBytesPerSec: number;
  totalDownloadBytes: number;
  totalUploadBytes: number;
  connectedUsers: Array<{
    displayName: string;
    deviceName: string;
    deviceType: string;
    lastSeenAt: number;
    isPlaying: boolean;
    currentMediaTitle?: string;
  }>;
  activeStreams: number;
  ram?: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
  };
  storageDisks?: Array<{
    id: string;
    mountLabel: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPlayOnMonitoringPayload(value: unknown): value is PlayOnMonitoringPayload {
  if (
    !isRecord(value) ||
    typeof value.serverName !== 'string' ||
    typeof value.currentVersion !== 'string' ||
    typeof value.latestVersion !== 'string' ||
    typeof value.hasUpdate !== 'boolean' ||
    typeof value.updateCheckedAt !== 'string' ||
    (value.updateSource !== 'github' && value.updateSource !== 'local') ||
    typeof value.releaseUrl !== 'string' ||
    typeof value.startedAtIso !== 'string' ||
    !isFiniteNumber(value.startedAt) ||
    !isFiniteNumber(value.uptimeSeconds) ||
    !isFiniteNumber(value.downloadBytesPerSec) ||
    !isFiniteNumber(value.uploadBytesPerSec) ||
    !isFiniteNumber(value.totalDownloadBytes) ||
    !isFiniteNumber(value.totalUploadBytes) ||
    !isFiniteNumber(value.activeStreams) ||
    !Array.isArray(value.connectedUsers) ||
    !value.connectedUsers.every(
      (user) =>
        isRecord(user) &&
        typeof user.displayName === 'string' &&
        typeof user.deviceName === 'string' &&
        typeof user.deviceType === 'string' &&
        isFiniteNumber(user.lastSeenAt) &&
        typeof user.isPlaying === 'boolean' &&
        (user.currentMediaTitle === undefined || typeof user.currentMediaTitle === 'string')
    )
  ) {
    return false;
  }
  if (
    value.ram !== undefined &&
    (!isRecord(value.ram) ||
      !isFiniteNumber(value.ram.totalBytes) ||
      !isFiniteNumber(value.ram.usedBytes) ||
      !isFiniteNumber(value.ram.freeBytes) ||
      !isFiniteNumber(value.ram.usedPercent))
  ) {
    return false;
  }
  return (
    value.storageDisks === undefined ||
    (Array.isArray(value.storageDisks) &&
      value.storageDisks.every(
        (disk) =>
          isRecord(disk) &&
          typeof disk.id === 'string' &&
          typeof disk.mountLabel === 'string' &&
          isFiniteNumber(disk.totalBytes) &&
          isFiniteNumber(disk.usedBytes) &&
          isFiniteNumber(disk.freeBytes) &&
          isFiniteNumber(disk.usedPercent)
      ))
  );
}

function readPlayOnIntegrationConfig(): PlayOnIntegrationConfig | null {
  if (!fs.existsSync(PLAYON_INTEGRATION_PATH)) return null;
  const parsed = JSON.parse(fs.readFileSync(PLAYON_INTEGRATION_PATH, 'utf8')) as Partial<PlayOnIntegrationConfig>;
  if (typeof parsed.baseUrl !== 'string' || typeof parsed.token !== 'string') {
    throw new Error('Configuration PlayOn invalide.');
  }
  return { baseUrl: parsed.baseUrl, token: parsed.token };
}

function writePlayOnIntegrationConfig(config: PlayOnIntegrationConfig): void {
  fs.writeFileSync(PLAYON_INTEGRATION_PATH, JSON.stringify(config), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function isPrivateIntegrationIp(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(normalized)) {
    const [a, b] = normalized.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (net.isIPv6(normalized)) {
    return normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd');
  }
  return false;
}

async function validatePlayOnBaseUrl(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL PlayOn invalide.');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/'
  ) {
    throw new Error('Utilisez une URL PlayOn HTTP(S) sans identifiants ni chemin.');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.ts.net') || hostname.endsWith('.local')) {
    return parsed.origin;
  }
  if (net.isIP(hostname)) {
    if (!isPrivateIntegrationIp(hostname)) {
      throw new Error('PlayOn doit être sur le réseau local ou Tailscale.');
    }
    return parsed.origin;
  }
  const addresses = await dns.lookup(hostname, { all: true });
  if (addresses.length === 0 || addresses.some((entry) => !isPrivateIntegrationIp(entry.address))) {
    throw new Error('PlayOn doit résoudre vers une adresse du réseau local ou Tailscale.');
  }
  return parsed.origin;
}

async function fetchPlayOn(
  config: PlayOnIntegrationConfig,
  endpoint: string,
  init: RequestInit = {}
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    headers.set('Authorization', `Bearer ${config.token}`);
    return await fetch(new URL(endpoint, `${config.baseUrl.replace(/\/+$/, '')}/`), {
      ...init,
      redirect: 'manual',
      signal: controller.signal,
      headers,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function forwardPlayOnResponse(response: Response, res: import('express').Response): Promise<void> {
  const body = await response.text();
  res.status(response.status);
  const contentType = response.headers.get('content-type');
  if (contentType) res.setHeader('Content-Type', contentType);
  res.send(body);
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const reqPath = (req.url || '').split('?')[0];
  if (reqPath === '/ws') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  }
});

interface WsSession {
  ws: WebSocket;
  client: ConnectedClient;
  userId: number;
  phoneRelay: boolean;
}
const activeSessions = new Map<string, WsSession>();
const phoneAppsByUser = new Map<number, Array<{ packageName: string; label: string }>>();
const phoneDisplaysByUser = new Map<number, { jpeg: Buffer; capturedAt: number }>();

function getConnectedClients(): ConnectedClient[] {
  return Array.from(activeSessions.values()).map((s) => s.client);
}

function broadcastEvent(type: string, payload: unknown): void {
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  for (const session of activeSessions.values()) {
    if (session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(message);
    }
  }
}

function broadcastUserEvent(userId: number, type: string, payload: unknown): void {
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  for (const session of activeSessions.values()) {
    if (session.userId === userId && session.ws.readyState === WebSocket.OPEN) {
      session.ws.send(message);
    }
  }
}

setCameraRecordingNotifier((recording) => broadcastEvent('camera:recording', recording));

function logActivity(actor: string, clientType: string, category: string, message: string): void {
  const info = db
    .prepare('INSERT INTO activity_logs (actor, client_type, category, message) VALUES (?, ?, ?, ?)')
    .run(actor, clientType, category, message);
  const row = db.prepare('SELECT id, actor, client_type, category, message, created_at FROM activity_logs WHERE id = ?').get(info.lastInsertRowid) as {
    id: number;
    actor: string;
    client_type: string;
    category: string;
    message: string;
    created_at: string;
  };
  if (row) {
    broadcastEvent('activity:new', {
      id: row.id,
      actor: row.actor,
      clientType: row.client_type,
      category: row.category,
      message: row.message,
      createdAt: row.created_at,
    });
  }
}

function parseGroupsJson(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((s) => s.trim()))
    );
  } catch {
    return [];
  }
}

const GENERIC_ROOMS = new Set(['', 'Salon', 'Compte Tapo', 'Alexa Smart Home', 'Wi-Fi Local']);

function mapDeviceRow(r: Record<string, unknown>): HomeDevice {
  const storedName = String(r.name_override || r.name);
  const model = String(r.model || '');
  const rawHue = r.hue === null || r.hue === undefined ? null : Number(r.hue);
  const rawSat = r.saturation === null || r.saturation === undefined ? null : Number(r.saturation);
  return {
    id: Number(r.id),
    name: storedName.includes('\uFFFD') ? (model && !model.includes('\uFFFD') ? model : 'Appareil réseau') : storedName,
    brand: r.brand as DeviceBrand,
    category: r.category as DeviceCategory,
    room: String(r.room),
    ipAddress: String(r.ip_address),
    macAddress: String(r.mac_address),
    status: r.status as DeviceStatus,
    isOn: Boolean(r.is_on),
    powerWatts: Number(r.power_watts),
    brightness: Number(r.brightness),
    colorTemp: Number(r.color_temp),
    colorHex: String(r.color_hex || ''),
    hue: rawHue !== null && Number.isFinite(rawHue) ? rawHue : null,
    saturation: rawSat !== null && Number.isFinite(rawSat) ? rawSat : null,
    signalDbm: Number(r.signal_dbm),
    wifiBand: String(r.wifi_band),
    bandwidthMbps: Number(r.bandwidth_mbps),
    streamUrl: String(r.stream_url || ''),
    snapshotUrl: String(r.snapshot_url || ''),
    motionEnabled: Boolean(r.motion_enabled),
    privacyMode: Boolean(r.privacy_mode),
    ptzPan: Number(r.ptz_pan),
    ptzTilt: Number(r.ptz_tilt),
    nightMode: Boolean(r.night_mode),
    qosPriority: (r.qos_priority as QosPriority) || 'normal',
    source: ((r.source as DeviceSource) || 'manual'),
    externalId: String(r.external_id || ''),
    model,
    groups: parseGroupsJson(r.groups_json),
    authUser: String(r.auth_user || ''),
    hasAuthPass: Boolean(r.auth_pass),
    description: String(r.description || ''),
    updatedAt: String(r.updated_at),
  };
}

function getAllDevices(): HomeDevice[] {
  const rows = db.prepare('SELECT * FROM devices ORDER BY brand, id').all() as Record<string, unknown>[];
  return rows.map(mapDeviceRow);
}

function upsertSyncedDeviceGroups(
  ecosystem: 'tapo' | 'alexa' | 'home_assistant',
  entries: Array<{ externalId: string; name: string; memberIds: number[]; alexaEntityIds?: string[] }>
): void {
  const txn = db.transaction(() => {
    db.prepare('DELETE FROM device_groups WHERE ecosystem = ?').run(ecosystem);
    const stmt = db.prepare(`
      INSERT INTO device_groups (id, external_id, name, ecosystem, member_ids_json, alexa_entity_ids_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        external_id = excluded.external_id,
        name = excluded.name,
        member_ids_json = excluded.member_ids_json,
        alexa_entity_ids_json = excluded.alexa_entity_ids_json,
        updated_at = datetime('now')
    `);
    for (const entry of entries) {
      const cleanName = entry.name.trim().slice(0, 60);
      if (!cleanName) continue;
      const key = `${ecosystem}:${entry.externalId || cleanName.toLowerCase()}`;
      stmt.run(
        key,
        entry.externalId.slice(0, 180),
        cleanName,
        ecosystem,
        JSON.stringify(Array.from(new Set(entry.memberIds))),
        JSON.stringify(Array.from(new Set(entry.alexaEntityIds || [])))
      );
    }
  });
  txn();
}

function parseJsonNumberArray(raw: unknown): number[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)));
  } catch {
    return [];
  }
}

function parseJsonStringArray(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter((s): s is string => typeof s === 'string' && Boolean(s.trim())).map((s) => s.trim().slice(0, 120))));
  } catch {
    return [];
  }
}

function sanitizeGroupNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .filter((g): g is string => typeof g === 'string' && Boolean(g.trim()))
        .map((g) => g.trim().slice(0, 60))
    )
  );
}

function syncDeviceMembershipAcrossGroups(deviceId: number, desiredNames: string[]): void {
  const desiredLower = new Set(desiredNames.map((n) => n.toLocaleLowerCase()));
  const storedGroups = db.prepare('SELECT id, name, ecosystem, member_ids_json FROM device_groups').all() as Array<{
    id: string;
    name: string;
    ecosystem: string;
    member_ids_json: string;
  }>;

  const updateStmt = db.prepare("UPDATE device_groups SET member_ids_json = ?, updated_at = datetime('now') WHERE id = ?");
  for (const grp of storedGroups) {
    const norm = grp.name.trim().toLocaleLowerCase();
    const members = parseJsonNumberArray(grp.member_ids_json);
    const hasMember = members.includes(deviceId);
    const shouldHaveMember = desiredLower.has(norm);
    if (shouldHaveMember && !hasMember) {
      updateStmt.run(JSON.stringify([...members, deviceId]), grp.id);
    } else if (!shouldHaveMember && hasMember && grp.ecosystem === 'local') {
      updateStmt.run(JSON.stringify(members.filter((m) => m !== deviceId)), grp.id);
    }
  }
}

function removeDevicesFromStoredGroups(deviceIds: number[], externalIds: string[] = []): void {
  if (deviceIds.length === 0 && externalIds.length === 0) return;
  const removedIdSet = new Set(deviceIds);
  const removedExternalSet = new Set(externalIds.filter(Boolean));
  const storedGroups = db.prepare('SELECT id, member_ids_json, alexa_entity_ids_json FROM device_groups').all() as Array<{
    id: string;
    member_ids_json: string;
    alexa_entity_ids_json: string;
  }>;
  const updateStmt = db.prepare(
    "UPDATE device_groups SET member_ids_json = ?, alexa_entity_ids_json = ?, updated_at = datetime('now') WHERE id = ?"
  );
  for (const grp of storedGroups) {
    const members = parseJsonNumberArray(grp.member_ids_json);
    const nextMembers = members.filter((m) => !removedIdSet.has(m));
    const alexaIds = parseJsonStringArray(grp.alexa_entity_ids_json);
    const nextAlexaIds = alexaIds.filter((eid) => !removedExternalSet.has(eid));
    if (nextMembers.length !== members.length || nextAlexaIds.length !== alexaIds.length) {
      updateStmt.run(JSON.stringify(nextMembers), JSON.stringify(nextAlexaIds), grp.id);
    }
  }
}

function sanitizeGroupSyncConfig(input: unknown): GroupSyncConfig | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  const rawBrightness = obj.brightness;
  const brightness =
    typeof rawBrightness === 'number' && Number.isFinite(rawBrightness)
      ? Math.max(1, Math.min(100, Math.round(rawBrightness)))
      : null;
  const rawColorMode = obj.colorMode;
  const colorMode: GroupSyncConfig['colorMode'] =
    rawColorMode === 'temp' || rawColorMode === 'color' ? rawColorMode : 'none';
  const rawColorTemp = obj.colorTemp;
  const colorTemp =
    typeof rawColorTemp === 'number' && Number.isFinite(rawColorTemp)
      ? Math.max(2200, Math.min(6500, Math.round(rawColorTemp)))
      : null;
  const rawHex = typeof obj.colorHex === 'string' ? obj.colorHex.trim() : '';
  const colorHex = /^#[0-9a-fA-F]{6}$/.test(rawHex) ? rawHex.toLowerCase() : null;
  const scheduleEnabled = Boolean(obj.scheduleEnabled);
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  const onTime = typeof obj.onTime === 'string' && timeRe.test(obj.onTime.trim()) ? obj.onTime.trim() : '';
  const offTime = typeof obj.offTime === 'string' && timeRe.test(obj.offTime.trim()) ? obj.offTime.trim() : '';
  const rawDays = Array.isArray(obj.days) ? obj.days : [0, 1, 2, 3, 4, 5, 6];
  const days = Array.from(
    new Set(rawDays.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
  ).sort((a, b) => a - b);

  return {
    brightness,
    colorMode,
    colorTemp,
    colorHex,
    scheduleEnabled,
    onTime,
    offTime,
    days: days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6],
  };
}

function parseGroupSyncConfig(raw: unknown): GroupSyncConfig | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim() === '{}') return null;
  try {
    return sanitizeGroupSyncConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

function buildDeviceGroupsSummary(): DeviceGroupSummary[] {
  const devices = getAllDevices();
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const storedGroups = db.prepare('SELECT * FROM device_groups ORDER BY ecosystem, name').all() as Array<Record<string, unknown>>;
  const byId = new Map<string, DeviceGroupSummary>();
  const storedNames = new Set<string>();

  for (const row of storedGroups) {
    const id = String(row.id);
    const name = String(row.name || '').trim();
    if (!name) continue;
    const ecosystem = (row.ecosystem as DeviceGroupSummary['ecosystem']) || 'local';
    const memberIds = parseJsonNumberArray(row.member_ids_json);
    const alexaEntityIds = parseJsonStringArray(row.alexa_entity_ids_json);
    const syncConfig = parseGroupSyncConfig(row.sync_config_json);

    // For synced cloud groups, also attach matching devices that list this room/group.
    // For custom local groups, respect member_ids_json strictly so removals persist.
    const normGroup = name.toLocaleLowerCase();
    if (ecosystem !== 'local') {
      for (const dev of devices) {
        if (
          (dev.room.toLocaleLowerCase() === normGroup || dev.groups.some((g) => g.toLocaleLowerCase() === normGroup)) &&
          !memberIds.includes(dev.id)
        ) {
          memberIds.push(dev.id);
        }
      }
    }

    const members = memberIds.map((mid) => deviceById.get(mid)).filter((d): d is HomeDevice => Boolean(d));
    const controllableCount = members.filter((d) => ['bulb', 'plug'].includes(d.category) || d.brand === 'alexa').length + (alexaEntityIds.length > 0 && members.length === 0 ? alexaEntityIds.length : 0);

    storedNames.add(normGroup);
    byId.set(id, {
      id,
      externalId: String(row.external_id || ''),
      name,
      ecosystem,
      deviceCount: Math.max(members.length, alexaEntityIds.length),
      onlineCount: members.filter((d) => d.status === 'online').length,
      activeCount: members.filter((d) => d.isOn).length,
      controllableCount,
      deviceIds: members.map((m) => m.id),
      alexaEntityIds,
      syncConfig,
      updatedAt: String(row.updated_at || new Date().toISOString()),
    });
  }

  // Add room/group aggregations from devices not yet represented in device_groups
  for (const dev of devices) {
    const labels = Array.from(new Set([dev.room, ...dev.groups].map((s) => s.trim()).filter(Boolean)));
    for (const label of labels) {
      if (GENERIC_ROOMS.has(label) && dev.room !== label) continue;
      const key = label.toLocaleLowerCase();
      const virtualId = `room:${key}`;
      if (!storedNames.has(key) && !byId.has(virtualId)) {
        const members = devices.filter(
          (d) => d.room.toLocaleLowerCase() === key || d.groups.some((g) => g.toLocaleLowerCase() === key)
        );
        const ecosystem: DeviceGroupSummary['ecosystem'] = members.some((m) => m.brand === 'alexa')
          ? 'alexa'
          : members.some((m) => m.brand === 'tapo')
            ? 'tapo'
            : 'local';
        byId.set(virtualId, {
          id: virtualId,
          externalId: '',
          name: label,
          ecosystem,
          deviceCount: members.length,
          onlineCount: members.filter((d) => d.status === 'online').length,
          activeCount: members.filter((d) => d.isOn).length,
          controllableCount: members.filter((d) => ['bulb', 'plug'].includes(d.category) || d.brand === 'alexa').length,
          deviceIds: members.map((m) => m.id),
          alexaEntityIds: members.filter((m) => m.brand === 'alexa' && m.externalId).map((m) => m.externalId),
          updatedAt: new Date().toISOString(),
        });
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => b.deviceCount - a.deviceCount || a.name.localeCompare(b.name, 'fr'));
}

function upsertDiscoveredHardware(items: DiscoveredHardware[]): { addedCount: number; updatedCount: number } {
  let addedCount = 0;
  let updatedCount = 0;

  const txn = db.transaction((list: DiscoveredHardware[]) => {
    for (const dev of list) {
      const normMac = normalizeMac(dev.macAddress);
      const existing = (dev.externalId
        ? db.prepare('SELECT * FROM devices WHERE external_id = ?').get(dev.externalId)
        : undefined) as Record<string, unknown> | undefined
        || (normMac.includes(':')
          ? (db.prepare('SELECT * FROM devices WHERE UPPER(mac_address) = ?').get(normMac) as Record<string, unknown> | undefined)
          : undefined)
        || (dev.ipAddress && dev.ipAddress !== 'Tapo Cloud'
          ? (db.prepare('SELECT * FROM devices WHERE ip_address = ?').get(dev.ipAddress) as Record<string, unknown> | undefined)
          : undefined);

      const nextGroups = Array.isArray(dev.groups) ? dev.groups.filter(Boolean) : [];
      if (existing) {
        const currentRoom = String(existing.room || '');
        const shouldReplaceRoom = Boolean(dev.room && !GENERIC_ROOMS.has(dev.room) && (GENERIC_ROOMS.has(currentRoom) || dev.source === 'tapo_cloud'));
        const nextRoom = shouldReplaceRoom ? dev.room : currentRoom || dev.room;
        const mergedGroups = nextGroups.length > 0
          ? JSON.stringify(Array.from(new Set(nextGroups)))
          : String(existing.groups_json || '[]');
        const keepExistingState = dev.hasLiveState === false;
        db.prepare(`
          UPDATE devices
          SET name = ?, brand = ?, category = ?, room = ?,
              ip_address = CASE WHEN ? IN ('', 'Tapo Cloud') THEN ip_address ELSE ? END,
              mac_address = ?, status = 'online',
              is_on = CASE WHEN ? = 1 THEN is_on ELSE ? END,
              power_watts = CASE WHEN ? = 1 THEN power_watts ELSE ? END,
              brightness = CASE WHEN ? = 1 THEN brightness ELSE ? END,
              color_temp = CASE WHEN ? = 1 THEN color_temp ELSE COALESCE(?, color_temp) END,
              color_hex = CASE WHEN ? = 1 THEN color_hex ELSE ? END,
              hue = CASE WHEN ? = 1 THEN hue ELSE ? END,
              saturation = CASE WHEN ? = 1 THEN saturation ELSE ? END,
              privacy_mode = COALESCE(?, privacy_mode),
              groups_json = ?,
              signal_dbm = ?, wifi_band = ?,
              stream_url = CASE WHEN ? != '' THEN ? ELSE stream_url END,
              source = ?, external_id = CASE WHEN ? != '' THEN ? ELSE external_id END,
              model = CASE WHEN ? != '' THEN ? ELSE model END,
              updated_at = datetime('now')
          WHERE id = ?
        `).run(
          dev.name,
          dev.brand,
          dev.category,
          nextRoom,
          dev.ipAddress,
          dev.ipAddress,
          normMac,
          keepExistingState ? 1 : 0,
          dev.isOn ? 1 : 0,
          keepExistingState ? 1 : 0,
          dev.powerWatts,
          keepExistingState ? 1 : 0,
          dev.brightness,
          keepExistingState ? 1 : 0,
          typeof dev.colorTemp === 'number' ? dev.colorTemp : null,
          keepExistingState ? 1 : 0,
          dev.colorHex || '',
          keepExistingState ? 1 : 0,
          typeof dev.hue === 'number' ? dev.hue : null,
          keepExistingState ? 1 : 0,
          typeof dev.saturation === 'number' ? dev.saturation : null,
          typeof dev.privacyMode === 'boolean' ? (dev.privacyMode ? 1 : 0) : null,
          mergedGroups,
          dev.signalDbm,
          dev.wifiBand,
          dev.streamUrl,
          dev.streamUrl,
          dev.source,
          dev.externalId,
          dev.externalId,
          dev.model,
          dev.model,
          Number(existing.id)
        );
        updatedCount++;
      } else {
        db.prepare(`
          INSERT INTO devices (
            name, brand, category, room, ip_address, mac_address, status, is_on,
            power_watts, brightness, color_temp, color_hex, hue, saturation, privacy_mode, groups_json,
            signal_dbm, wifi_band, bandwidth_mbps, stream_url, snapshot_url, motion_enabled, qos_priority, source, external_id, model
          ) VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'normal', ?, ?, ?)
        `).run(
          dev.name,
          dev.brand,
          dev.category,
          dev.room,
          dev.ipAddress,
          normMac,
          dev.isOn ? 1 : 0,
          dev.powerWatts,
          dev.brightness,
          typeof dev.colorTemp === 'number' ? dev.colorTemp : 4000,
          dev.colorHex || '',
          typeof dev.hue === 'number' ? dev.hue : null,
          typeof dev.saturation === 'number' ? dev.saturation : null,
          dev.privacyMode ? 1 : 0,
          JSON.stringify(nextGroups),
          dev.signalDbm,
          dev.wifiBand,
          dev.brand === 'camera' ? 4.2 : 0.4,
          dev.streamUrl,
          dev.snapshotUrl,
          dev.source,
          dev.externalId,
          dev.model
        );
        addedCount++;
      }
    }
  });

  txn(items);
  return { addedCount, updatedCount };
}

function safeResolveInside(baseDir: string, relativePath: string): string | null {
  const cleaned = relativePath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(baseDir, cleaned);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    return null;
  }
  return resolved;
}

function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName).replace(/[^a-zA-Z0-9._\-\s]/g, '_').trim();
  return base || `fichier_${Date.now()}`;
}

function parsePositiveIdList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<number>();
  for (const item of raw) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0) {
      unique.add(n);
      if (unique.size >= 500) break;
    }
  }
  return Array.from(unique);
}

function isSafeHttpOrRtspUrl(urlStr: string): boolean {
  if (!urlStr) return true;
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'rtsp:';
  } catch {
    return false;
  }
}

function isRequestViaTailscale(req: http.IncomingMessage): boolean {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const hasTsHeader = Boolean(req.headers['tailscale-user-login']);
  return hasTsHeader || host.includes('.ts.net');
}

const REMEMBER_COOKIE_NAME = 'sysnest_remember';

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function hashRememberSecret(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function isHttpsRequest(req: express.Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || xfProto.includes('https');
}

const PERSISTENT_COOKIE_MAX_AGE_SEC = 365 * 24 * 60 * 60;
const PERSISTENT_TOKEN_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000;

function setRememberCookie(req: express.Request, res: express.Response, rawToken: string): void {
  const maxAge = PERSISTENT_COOKIE_MAX_AGE_SEC;
  const encoded = encodeURIComponent(rawToken);
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${REMEMBER_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${REMEMBER_COOKIE_NAME}=${encoded}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`
    );
  }
}

function clearRememberCookie(req: express.Request, res: express.Response): void {
  if (isHttpsRequest(req)) {
    res.setHeader(
      'Set-Cookie',
      `${REMEMBER_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  } else {
    res.setHeader(
      'Set-Cookie',
      `${REMEMBER_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`
    );
  }
}

function createRememberSession(req: express.Request, res: express.Response, userId: number, username: string, platform: ClientPlatform): void {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashRememberSecret(rawToken);
  const expiresAt = new Date(Date.now() + PERSISTENT_TOKEN_TTL_MS).toISOString();
  db.prepare('DELETE FROM remember_tokens WHERE expires_at <= datetime(\'now\')').run();
  db.prepare(
    'INSERT INTO remember_tokens (user_id, username, token_hash, platform, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, username, tokenHash, platform, expiresAt);
  setRememberCookie(req, res, rawToken);
}

function findRememberedUserFromCookie(req: express.Request, refreshExpiry = false, res?: express.Response): {
  tokenHash: string;
  user: { id: number; username: string; displayName: string; role: UserRole };
} | null {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[REMEMBER_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = hashRememberSecret(rawToken);
  const row = db
    .prepare('SELECT user_id, username, expires_at FROM remember_tokens WHERE token_hash = ?')
    .get(tokenHash) as { user_id: number; username: string; expires_at: string } | undefined;
  if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }

  if (refreshExpiry) {
    const renewedExpiresAt = new Date(Date.now() + PERSISTENT_TOKEN_TTL_MS).toISOString();
    db.prepare('UPDATE remember_tokens SET expires_at = ? WHERE token_hash = ?').run(renewedExpiresAt, tokenHash);
    if (res) {
      setRememberCookie(req, res, rawToken);
    }
  }

  if (row.user_id === 0 && row.username === 'admin' && process.env.HUB_ADMIN_PASSCODE?.trim()) {
    return {
      tokenHash,
      user: { id: 0, username: 'admin', displayName: 'Administrateur Local', role: 'admin' },
    };
  }

  const userRow = db
    .prepare('SELECT id, username, display_name, role FROM users WHERE id = ?')
    .get(row.user_id) as { id: number; username: string; display_name: string; role: UserRole } | undefined;
  if (!userRow) return null;

  return {
    tokenHash,
    user: {
      id: userRow.id,
      username: userRow.username,
      displayName: userRow.display_name,
      role: userRow.role,
    },
  };
}

function hasValidCookieActionOrigin(req: express.Request): boolean {
  if (req.headers['x-requested-with'] === 'SysNest') {
    return true;
  }
  const origin = req.headers.origin;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (origin && expectedHost) {
    try {
      return new URL(origin).host === expectedHost;
    } catch {
      return false;
    }
  }
  return false;
}

// WebSocket Connection & Authentication
wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
  const token = reqUrl.searchParams.get('token') || undefined;
  const user = verifyAuthToken(token);
  if (!user) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  const phoneRelay = reqUrl.searchParams.get('phoneRelay') === '1';
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (phoneRelay && forwardedProto !== 'https') {
    ws.close(4003, 'Phone relay requires HTTPS');
    return;
  }
  if (phoneRelay && !/^[a-f0-9-]{36}$/i.test(reqUrl.searchParams.get('deviceId') || '')) {
    ws.close(4004, 'Invalid phone device id');
    return;
  }
  if (phoneRelay) {
    for (const [id, session] of activeSessions) {
      if (session.userId === user.id && session.phoneRelay) {
        session.ws.close(4002, 'Phone relay replaced by a newer connection');
        activeSessions.delete(id);
      }
    }
  }

  const declaredPlatform = reqUrl.searchParams.get('platform') || undefined;
  const platform = detectClientPlatform(req.headers['user-agent'], declaredPlatform || user.clientPlatform);
  const clientId = crypto.randomUUID();
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp = Array.isArray(forwarded) ? forwarded[0] : (forwarded?.split(',')[0] || req.socket.remoteAddress || '127.0.0.1');

  const clientInfo: ConnectedClient = {
    clientId,
    username: user.username,
    displayName: user.displayName,
    platform,
    ip: rawIp.replace('::ffff:', ''),
    viaTailscale: isRequestViaTailscale(req),
    connectedAt: new Date().toISOString(),
  };

  activeSessions.set(clientId, { ws, client: clientInfo, userId: user.id, phoneRelay });
  broadcastEvent('clients:update', getConnectedClients());
  if (phoneRelay) broadcastUserEvent(user.id, 'phone:relay-status', { connected: true });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as {
        type?: string;
        platform?: ClientPlatform;
        payload?: unknown;
      };
      if (msg.type === 'client:platform' && msg.platform) {
        const session = activeSessions.get(clientId);
        if (session) {
          session.client.platform = detectClientPlatform(undefined, msg.platform);
          broadcastEvent('clients:update', getConnectedClients());
        }
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
      } else if (phoneRelay && msg.type === 'phone:sms' && isRecord(msg.payload)) {
        const { sourceId, address, body, date, direction } = msg.payload;
        if (
          typeof sourceId === 'string' && sourceId.length <= 80 &&
          typeof address === 'string' && address.length <= 120 &&
          typeof body === 'string' && body.length <= 10_000 &&
          Number.isSafeInteger(date) && Number(date) > 0 &&
          (direction === 'incoming' || direction === 'outgoing')
        ) {
          broadcastUserEvent(user.id, 'phone:sms', { sourceId, address, body, date, direction });
        }
      } else if (phoneRelay && msg.type === 'phone:notification' && isRecord(msg.payload)) {
        const { sourceId, packageName, appName, title, body, date } = msg.payload;
        if (
          typeof sourceId === 'string' && sourceId.length <= 400 &&
          typeof packageName === 'string' && packageName.length <= 200 &&
          typeof appName === 'string' && appName.length <= 200 &&
          typeof title === 'string' && title.length <= 500 &&
          typeof body === 'string' && body.length <= 4000 &&
          Number.isSafeInteger(date) && Number(date) > 0
        ) {
          broadcastUserEvent(user.id, 'phone:notification', { sourceId, packageName, appName, title, body, date });
        }
      } else if (phoneRelay && msg.type === 'phone:notification-removed' && isRecord(msg.payload)) {
        const { sourceId } = msg.payload;
        if (typeof sourceId === 'string' && sourceId.length <= 400) {
          broadcastUserEvent(user.id, 'phone:notification-removed', { sourceId });
        }
      } else if (phoneRelay && msg.type === 'phone:send-result' && isRecord(msg.payload)) {
        const { id, ok, error } = msg.payload;
        if (
          typeof id === 'string' && id.length <= 80 &&
          typeof ok === 'boolean' &&
          (error === undefined || (typeof error === 'string' && error.length <= 300))
        ) {
          broadcastUserEvent(user.id, 'phone:send-result', { id, ok, error: error || '' });
        }
      } else if (phoneRelay && msg.type === 'phone:apps' && isRecord(msg.payload) && Array.isArray(msg.payload.apps)) {
        const apps: Array<{ packageName: string; label: string }> = [];
        const seen = new Set<string>();
        for (const item of msg.payload.apps.slice(0, 150)) {
          if (!isRecord(item)) continue;
          const packageName = typeof item.packageName === 'string' ? item.packageName : '';
          const label = typeof item.label === 'string' ? item.label.trim().slice(0, 100) : '';
          if (!/^[a-zA-Z0-9._]{1,200}$/.test(packageName) || !label || seen.has(packageName)) continue;
          seen.add(packageName);
          apps.push({ packageName, label });
        }
        phoneAppsByUser.set(user.id, apps);
        broadcastUserEvent(user.id, 'phone:apps', apps);
      } else if (phoneRelay && msg.type === 'phone:app-launch-result' && isRecord(msg.payload)) {
        const { id, packageName, ok, error } = msg.payload;
        if (
          typeof id === 'string' && id.length <= 80 &&
          typeof packageName === 'string' && /^[a-zA-Z0-9._]{1,200}$/.test(packageName) &&
          typeof ok === 'boolean' &&
          (error === undefined || (typeof error === 'string' && error.length <= 300))
        ) {
          broadcastUserEvent(user.id, 'phone:app-launch-result', {
            id,
            packageName,
            ok,
            error: error || '',
          });
        }
      } else if (phoneRelay && msg.type === 'phone:screen-stopped') {
        phoneDisplaysByUser.delete(user.id);
      } else if (!phoneRelay && msg.type === 'phone:request-snapshot') {
        const phoneSession = Array.from(activeSessions.values()).find(
          (session) => session.userId === user.id && session.phoneRelay &&
            session.ws.readyState === WebSocket.OPEN
        );
        phoneSession?.ws.send(JSON.stringify({
          type: 'phone:request-snapshot',
          payload: {},
          timestamp: new Date().toISOString(),
        }));
        const apps = phoneAppsByUser.get(user.id);
        if (apps) broadcastUserEvent(user.id, 'phone:apps', apps);
      }
    } catch {
      // Ignore malformed WS packets
    }
  });

  ws.on('close', () => {
    activeSessions.delete(clientId);
    broadcastEvent('clients:update', getConnectedClients());
    if (phoneRelay) {
      const stillConnected = Array.from(activeSessions.values()).some(
        (session) => session.userId === user.id && session.phoneRelay
      );
      if (!stillConnected) broadcastUserEvent(user.id, 'phone:relay-status', { connected: false });
      if (!stillConnected) {
        phoneAppsByUser.delete(user.id);
        phoneDisplaysByUser.delete(user.id);
      }
    }
  });
});

// ==================== AUTH ROUTES ====================
app.get('/api/auth/status', (req, res) => {
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const envPasscodeActive = Boolean(process.env.HUB_ADMIN_PASSCODE?.trim());
  const remembered = findRememberedUserFromCookie(req);
  res.json({
    needsSetup: userCount === 0 && !envPasscodeActive,
    envPasscodeActive,
    hasUsers: userCount > 0,
    rememberedAccount: remembered
      ? {
          username: remembered.user.username,
          displayName: remembered.user.displayName,
          role: remembered.user.role,
        }
      : null,
  });
});

app.post('/api/auth/setup', async (req, res) => {
  const envPasscodeActive = Boolean(process.env.HUB_ADMIN_PASSCODE?.trim());
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  if (userCount > 0 || envPasscodeActive) {
    res.status(409).json({ error: 'La configuration initiale est déjà verrouillée.' });
    return;
  }

  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const displayName = typeof req.body?.displayName === 'string' && req.body.displayName.trim() ? req.body.displayName.trim() : username;
  const rememberMe = req.body?.rememberMe !== false;

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    res.status(400).json({ error: 'Le nom d’utilisateur doit contenir 3 à 32 caractères alphanumériques.' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Le mot de passe doit contenir au moins 6 caractères.' });
    return;
  }

  const passwordHash = await hashPassword(password);
  try {
    const result = db
      .prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)')
      .run(username, passwordHash, 'admin', displayName.slice(0, 60));

    const user = { id: Number(result.lastInsertRowid), username, displayName: displayName.slice(0, 60), role: 'admin' as const };
    const platform = detectClientPlatform(req.headers['user-agent'], req.body?.platform);
    const token = signAuthToken(user, platform);
    if (rememberMe) {
      createRememberSession(req, res, user.id, user.username, platform);
    }
    logActivity(username, platform, 'Sécurité', `Compte administrateur local « ${username} » initialisé.`);
    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({ error: 'Ce nom d’utilisateur existe déjà.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const rememberMe = req.body?.rememberMe !== false;
  const platform = detectClientPlatform(req.headers['user-agent'], req.body?.platform);

  if (!username || !password) {
    res.status(400).json({ error: 'Nom d’utilisateur et mot de passe requis.' });
    return;
  }

  // Env passcode override for 'admin'
  if (username === 'admin' && verifyEnvPasscode(password)) {
    const existingAdmin = db.prepare("SELECT id, username, display_name, role FROM users WHERE username = 'admin'").get() as
      | { id: number; username: string; display_name: string; role: 'admin' | 'member' }
      | undefined;
    const user = existingAdmin
      ? { id: existingAdmin.id, username: existingAdmin.username, displayName: existingAdmin.display_name, role: 'admin' as const }
      : { id: 0, username: 'admin', displayName: 'Administrateur Local', role: 'admin' as const };
    const token = signAuthToken(user, platform);
    if (rememberMe) {
      createRememberSession(req, res, user.id, user.username, platform);
    }
    logActivity(user.username, platform, 'Sécurité', `Connexion ${platform} réussie.`);
    res.json({ token, user });
    return;
  }

  const row = db
    .prepare('SELECT id, username, password_hash, role, display_name FROM users WHERE username = ?')
    .get(username) as
    | { id: number; username: string; password_hash: string; role: 'admin' | 'member'; display_name: string }
    | undefined;

  if (!row || !(await verifyPassword(password, row.password_hash))) {
    res.status(401).json({ error: 'Identifiants invalides.' });
    return;
  }

  const user = { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
  const token = signAuthToken(user, platform);
  if (rememberMe) {
    createRememberSession(req, res, user.id, user.username, platform);
  }
  logActivity(user.username, platform, 'Sécurité', `Session ouverte depuis ${platform}.`);
  res.json({ token, user });
});

app.post('/api/auth/resume', (req, res) => {
  if (!hasValidCookieActionOrigin(req)) {
    res.status(403).json({ error: 'Requête non autorisée.' });
    return;
  }
  const remembered = findRememberedUserFromCookie(req, true, res);
  if (!remembered) {
    res.status(401).json({ error: 'Aucune session mémorisée active.' });
    return;
  }
  const platform = detectClientPlatform(req.headers['user-agent'], req.body?.platform);
  const token = signAuthToken(remembered.user, platform);
  res.json({ token, user: remembered.user });
});

app.post('/api/auth/logout', (req, res) => {
  if (!hasValidCookieActionOrigin(req)) {
    res.status(403).json({ error: 'Requête non autorisée.' });
    return;
  }
  if (req.body?.forgetCredentials) {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[REMEMBER_COOKIE_NAME];
    if (rawToken) {
      db.prepare('DELETE FROM remember_tokens WHERE token_hash = ?').run(hashRememberSecret(rawToken));
    }
    clearRememberCookie(req, res);
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user, connectedClients: getConnectedClients() });
});

app.get('/api/tvs', requireAuth, (_req, res) => {
  const rows = db.prepare(`
    SELECT id, name, brand, ip_address AS ipAddress, mac_address AS macAddress,
      samsung_token_encrypted AS samsungTokenEncrypted
    FROM tv_devices ORDER BY name COLLATE NOCASE
  `).all() as Array<{
    id: number;
    name: string;
    brand: 'fire_tv' | 'samsung';
    ipAddress: string;
    macAddress: string;
    samsungTokenEncrypted: string;
  }>;
  res.json(rows.map(({ samsungTokenEncrypted, ...tv }) => ({
    ...tv,
    paired: Boolean(samsungTokenEncrypted),
  })));
});

app.post('/api/tvs', requireAuth, requireAdmin, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const brand = req.body?.brand;
  const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
  const macAddress = typeof req.body?.macAddress === 'string' ? normalizeMac(req.body.macAddress) : '';
  if (!name || name.length > 80 || !['fire_tv', 'samsung'].includes(brand) ||
      !isPrivateIpv4Address(ipAddress) || !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(macAddress)) {
    res.status(400).json({ error: 'Nom, marque, adresse IP locale et adresse MAC valides requis.' });
    return;
  }
  const typedBrand = brand as 'fire_tv' | 'samsung';
  const controlPort = typedBrand === 'samsung' ? 8002 : 5555;
  try {
    db.prepare(`
      INSERT INTO tv_devices (name, brand, ip_address, mac_address, control_port)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(brand, ip_address) DO UPDATE SET
        name = excluded.name, mac_address = excluded.mac_address,
        control_port = excluded.control_port, updated_at = datetime('now')
    `).run(name, typedBrand, ipAddress, macAddress, controlPort);
    const row = db.prepare(`
      SELECT id, name, brand, ip_address AS ipAddress, mac_address AS macAddress,
        samsung_token_encrypted AS samsungTokenEncrypted
      FROM tv_devices WHERE brand = ? AND ip_address = ?
    `).get(typedBrand, ipAddress) as {
      id: number; name: string; brand: 'fire_tv' | 'samsung'; ipAddress: string;
      macAddress: string; samsungTokenEncrypted: string;
    };
    const { samsungTokenEncrypted, ...tv } = row;
    res.json({ ...tv, paired: Boolean(samsungTokenEncrypted) });
  } catch {
    res.status(409).json({ error: 'Ce téléviseur ne peut pas être enregistré.' });
  }
});

app.put('/api/tvs/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim() : '';
  const macAddress = typeof req.body?.macAddress === 'string' ? normalizeMac(req.body.macAddress) : '';
  if (!Number.isSafeInteger(id) || id < 1 || !name || name.length > 80 ||
      !isPrivateIpv4Address(ipAddress) || !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(macAddress)) {
    res.status(400).json({ error: 'Nom, adresse IP locale et adresse MAC valides requis.' });
    return;
  }
  const current = db.prepare('SELECT ip_address FROM tv_devices WHERE id = ?').get(id) as
    { ip_address: string } | undefined;
  if (!current) {
    res.status(404).json({ error: 'Téléviseur introuvable.' });
    return;
  }
  try {
    db.prepare(`
      UPDATE tv_devices SET name = ?, ip_address = ?, mac_address = ?,
        samsung_token_encrypted = CASE WHEN ip_address = ? THEN samsung_token_encrypted ELSE '' END,
        samsung_certificate_encrypted = CASE WHEN ip_address = ? THEN samsung_certificate_encrypted ELSE '' END,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(name, ipAddress, macAddress, ipAddress, ipAddress, id);
    const row = db.prepare(`
      SELECT id, name, brand, ip_address AS ipAddress, mac_address AS macAddress,
        samsung_token_encrypted AS samsungTokenEncrypted
      FROM tv_devices WHERE id = ?
    `).get(id) as {
      id: number; name: string; brand: 'fire_tv' | 'samsung'; ipAddress: string;
      macAddress: string; samsungTokenEncrypted: string;
    };
    const { samsungTokenEncrypted, ...tv } = row;
    res.json({ ...tv, paired: Boolean(samsungTokenEncrypted) });
  } catch {
    res.status(409).json({ error: 'Cette adresse IP est déjà utilisée par un téléviseur de la même marque.' });
  }
});

app.delete('/api/tvs/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: 'Identifiant de téléviseur invalide.' });
    return;
  }
  const result = db.prepare('DELETE FROM tv_devices WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Téléviseur introuvable.' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/tvs/:id/pair', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: 'Identifiant de téléviseur invalide.' });
    return;
  }
  const tv = db.prepare('SELECT brand, ip_address FROM tv_devices WHERE id = ?').get(id) as
    { brand: 'fire_tv' | 'samsung'; ip_address: string } | undefined;
  if (!tv) {
    res.status(404).json({ error: 'Téléviseur introuvable.' });
    return;
  }
  if (tv.brand !== 'samsung') {
    res.status(400).json({ error: 'L’association de jeton est réservée aux téléviseurs Samsung.' });
    return;
  }
  try {
    const credentials = await pairSamsungTv(tv.ip_address);
    db.prepare(`
      UPDATE tv_devices SET samsung_token_encrypted = ?, samsung_certificate_encrypted = ?,
        updated_at = datetime('now') WHERE id = ?
    `).run(encryptTvSecret(credentials.token), encryptTvSecret(credentials.certificate), id);
    res.json({ paired: true });
  } catch (cause) {
    res.status(502).json({ error: cause instanceof Error ? cause.message : 'Association Samsung impossible.' });
  }
});

app.post('/api/tvs/:id/control', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const action = req.body?.action as TvAction;
  const allowedActions: TvAction[] = ['power_on', 'power_off', 'volume_up', 'volume_down', 'mute'];
  if (!Number.isSafeInteger(id) || id < 1 || !allowedActions.includes(action)) {
    res.status(400).json({ error: 'Commande ou identifiant de téléviseur invalide.' });
    return;
  }
  const tv = db.prepare(`
    SELECT brand, ip_address, mac_address, samsung_token_encrypted, samsung_certificate_encrypted
    FROM tv_devices WHERE id = ?
  `).get(id) as {
    brand: 'fire_tv' | 'samsung';
    ip_address: string;
    mac_address: string;
    samsung_token_encrypted: string;
    samsung_certificate_encrypted: string;
  } | undefined;
  if (!tv) {
    res.status(404).json({ error: 'Téléviseur introuvable.' });
    return;
  }
  try {
    if (tv.brand === 'fire_tv') {
      const state = await controlFireTv(tv.ip_address, tv.mac_address, action);
      res.json({ ok: true, state });
      return;
    }
    if (action === 'power_on') {
      await wakeTvByMac(tv.mac_address);
      res.json({ ok: true, state: 'on' });
      return;
    }
    if (!tv.samsung_token_encrypted || !tv.samsung_certificate_encrypted) {
      res.status(409).json({ error: 'Associez d’abord le téléviseur Samsung depuis son widget.' });
      return;
    }
    await sendSamsungTvCommand(tv.ip_address, {
      token: decryptTvSecret(tv.samsung_token_encrypted),
      certificate: decryptTvSecret(tv.samsung_certificate_encrypted),
    }, action);
    res.json({ ok: true, state: action === 'power_off' ? 'off' : null });
  } catch (cause) {
    res.status(502).json({ error: cause instanceof Error ? cause.message : 'Commande TV impossible.' });
  }
});

app.get('/api/mobile/phone/status', requireAuth, (req: AuthenticatedRequest, res) => {
  const connected = Array.from(activeSessions.values()).some(
    (session) => session.userId === req.user!.id && session.phoneRelay
  );
  res.json({ connected });
});

app.post(
  '/api/mobile/phone/display',
  requireAuth,
  express.raw({ type: 'image/jpeg', limit: '1mb' }),
  (req: AuthenticatedRequest, res) => {
    const relayConnected = Array.from(activeSessions.values()).some(
      (session) => session.userId === req.user!.id && session.phoneRelay
    );
    if (!relayConnected) {
      res.status(409).json({ error: 'Le relais Android est hors ligne.' });
      return;
    }
    const jpeg = req.body;
    if (
      !Buffer.isBuffer(jpeg) ||
      jpeg.length < 4 ||
      jpeg[0] !== 0xff || jpeg[1] !== 0xd8 ||
      jpeg[jpeg.length - 2] !== 0xff || jpeg[jpeg.length - 1] !== 0xd9
    ) {
      res.status(400).json({ error: 'Image d’écran JPEG invalide.' });
      return;
    }
    phoneDisplaysByUser.set(req.user!.id, { jpeg, capturedAt: Date.now() });
    res.status(204).end();
  }
);

app.get('/api/mobile/phone/display', requireAuth, (req: AuthenticatedRequest, res) => {
  const display = phoneDisplaysByUser.get(req.user!.id);
  if (!display || Date.now() - display.capturedAt > 10_000) {
    phoneDisplaysByUser.delete(req.user!.id);
    res.status(404).json({ error: 'Aucun écran partagé. Activez le partage d’écran dans l’application SysNest Android.' });
    return;
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Captured-At', new Date(display.capturedAt).toISOString());
  res.send(display.jpeg);
});

app.post('/api/mobile/phone/apps/launch', requireAuth, (req: AuthenticatedRequest, res) => {
  const packageName = typeof req.body?.packageName === 'string' ? req.body.packageName : '';
  if (!/^[a-zA-Z0-9._]{1,200}$/.test(packageName)) {
    res.status(400).json({ error: 'Application Android invalide.' });
    return;
  }
  if (!phoneAppsByUser.get(req.user!.id)?.some((app) => app.packageName === packageName)) {
    res.status(404).json({ error: 'Cette application n’est pas disponible sur le téléphone connecté.' });
    return;
  }
  const phoneSession = Array.from(activeSessions.values()).find(
    (session) => session.userId === req.user!.id && session.phoneRelay &&
      session.ws.readyState === WebSocket.OPEN
  );
  if (!phoneSession) {
    res.status(409).json({ error: 'Le téléphone Android est hors ligne.' });
    return;
  }

  const id = crypto.randomUUID();
  phoneSession.ws.send(JSON.stringify({
    type: 'phone:launch-app',
    payload: { id, packageName },
    timestamp: new Date().toISOString(),
  }));
  res.status(202).json({ id, packageName });
});

app.post('/api/mobile/phone/reply', requireAuth, (req: AuthenticatedRequest, res) => {
  if (!isHttpsRequest(req)) {
    res.status(426).json({ error: 'Le relais SMS exige une connexion HTTPS sécurisée.' });
    return;
  }
  const recipient = typeof req.body?.recipient === 'string' ? req.body.recipient.trim() : '';
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!/^[+0-9().\-\s]{3,30}$/.test(recipient) || !text || text.length > 5000) {
    res.status(400).json({ error: 'Numéro ou texte SMS invalide.' });
    return;
  }

  const phoneSession = Array.from(activeSessions.values()).find(
    (session) => session.userId === req.user!.id && session.phoneRelay &&
      session.ws.readyState === WebSocket.OPEN
  );
  if (!phoneSession) {
    res.status(409).json({
      error: 'Le téléphone Android est hors ligne. Le SMS n’a pas été conservé ni mis en file.',
    });
    return;
  }

  const id = crypto.randomUUID();
  phoneSession.ws.send(JSON.stringify({
    type: 'phone:send',
    payload: { id, recipient, text },
    timestamp: new Date().toISOString(),
  }));
  res.status(202).json({ id, status: 'sending' });
});

app.patch('/api/auth/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
  if (req.user!.id <= 0) {
    res.status(400).json({ error: 'Le compte virtuel de variable d’environnement ne peut pas être modifié ici.' });
    return;
  }
  const existing = db
    .prepare('SELECT id, username, display_name, role FROM users WHERE id = ?')
    .get(req.user!.id) as { id: number; username: string; display_name: string; role: UserRole } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Compte introuvable.' });
    return;
  }

  const displayName =
    typeof req.body?.displayName === 'string' && req.body.displayName.trim()
      ? req.body.displayName.trim().slice(0, 60)
      : existing.display_name;
  const newPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  if (newPassword && (newPassword.length < 6 || newPassword.length > 128)) {
    res.status(400).json({ error: 'Le nouveau mot de passe doit contenir entre 6 et 128 caractères.' });
    return;
  }

  if (newPassword) {
    const passwordHash = await hashPassword(newPassword);
    db.prepare('UPDATE users SET display_name = ?, password_hash = ? WHERE id = ?').run(displayName, passwordHash, existing.id);
    db.prepare('DELETE FROM remember_tokens WHERE user_id = ?').run(existing.id);
  } else {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, existing.id);
  }

  const updatedUser = {
    id: existing.id,
    username: existing.username,
    displayName,
    role: existing.role,
  };
  logActivity(req.user!.username, req.user!.clientPlatform, 'Sécurité', 'Profil personnel mis à jour.');
  broadcastEvent('users:updated', {});
  res.json({ user: updatedUser });
});

// ==================== USER MANAGEMENT (ADMIN) ====================
app.get('/api/users', requireAuth, requireAdmin, (_req, res) => {
  const rows = db.prepare('SELECT id, username, display_name, role, created_at FROM users ORDER BY id').all() as Array<{
    id: number;
    username: string;
    display_name: string;
    role: string;
    created_at: string;
  }>;
  res.json(
    rows.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      role: u.role,
      createdAt: u.created_at,
    }))
  );
});

app.get('/api/users/:id/media-history', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId < 0) {
    res.status(400).json({ error: 'Identifiant utilisateur invalide.' });
    return;
  }
  if (req.user!.id !== userId && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Accès interdit à cet historique.' });
    return;
  }
  const type = req.query.type;
  if (type !== undefined && type !== 'music' && type !== 'video') {
    res.status(400).json({ error: 'Type de média invalide.' });
    return;
  }
  const requestedLimit = req.query.limit === undefined ? 10 : Number(req.query.limit);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
    res.status(400).json({ error: 'Limite d’historique invalide.' });
    return;
  }
  const limit = Math.min(requestedLimit, 15);
  const rows = db.prepare(`
    SELECT m.id, m.title, m.type, h.played_at
    FROM media_play_history h
    JOIN media_items m ON m.id = h.media_id
    WHERE h.user_id = ? AND (? IS NULL OR m.type = ?)
    ORDER BY h.played_at DESC, h.id DESC
    LIMIT ?
  `).all(userId, type ?? null, type ?? null, limit) as Array<{ id: number; title: string; type: 'video' | 'music'; played_at: string }>;
  res.json(rows.map((row) => ({
    id: row.id,
    title: row.title,
    type: row.type,
    playedAt: row.played_at,
  })));
});

app.post('/api/users', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const displayName = typeof req.body?.displayName === 'string' && req.body.displayName.trim() ? req.body.displayName.trim() : username;
  const role = req.body?.role === 'admin' ? 'admin' : 'member';

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    res.status(400).json({ error: 'Nom d’utilisateur invalide (3–32 caractères).' });
    return;
  }
  if (password.length < 6 || password.length > 128) {
    res.status(400).json({ error: 'Mot de passe de 6 caractères minimum requis.' });
    return;
  }

  const passwordHash = await hashPassword(password);
  try {
    const info = db
      .prepare('INSERT INTO users (username, password_hash, role, display_name) VALUES (?, ?, ?, ?)')
      .run(username, passwordHash, role, displayName.slice(0, 60));
    const created = {
      id: Number(info.lastInsertRowid),
      username,
      displayName: displayName.slice(0, 60),
      role,
      createdAt: new Date().toISOString(),
    };
    logActivity(req.user!.username, req.user!.clientPlatform, 'Sécurité', `Nouvel accès créé pour « ${username} ».`);
    broadcastEvent('users:updated', {});
    res.status(201).json(created);
  } catch {
    res.status(409).json({ error: 'Ce nom d’utilisateur existe déjà.' });
  }
});

app.patch('/api/users/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Identifiant utilisateur invalide.' });
    return;
  }

  const existing = db
    .prepare('SELECT id, username, display_name, role, created_at FROM users WHERE id = ?')
    .get(targetId) as
    | { id: number; username: string; display_name: string; role: UserRole; created_at: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Utilisateur introuvable.' });
    return;
  }

  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : existing.username;
  const displayName =
    typeof req.body?.displayName === 'string' && req.body.displayName.trim()
      ? req.body.displayName.trim().slice(0, 60)
      : existing.display_name;
  const role: UserRole =
    req.body?.role === 'admin' || req.body?.role === 'member' ? req.body.role : existing.role;
  const newPassword = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    res.status(400).json({ error: 'Nom d’utilisateur invalide (3–32 caractères).' });
    return;
  }
  if (newPassword && (newPassword.length < 6 || newPassword.length > 128)) {
    res.status(400).json({ error: 'Le nouveau mot de passe doit contenir au moins 6 caractères.' });
    return;
  }
  if (existing.role === 'admin' && role !== 'admin') {
    if (targetId === req.user!.id) {
      res.status(400).json({ error: 'Vous ne pouvez pas retirer votre propre rôle administrateur.' });
      return;
    }
    const adminCount = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number }).c;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Au moins un administrateur doit rester actif.' });
      return;
    }
  }

  try {
    if (newPassword) {
      const passwordHash = await hashPassword(newPassword);
      db.prepare('UPDATE users SET username = ?, display_name = ?, role = ?, password_hash = ? WHERE id = ?').run(
        username,
        displayName,
        role,
        passwordHash,
        targetId
      );
      db.prepare('DELETE FROM remember_tokens WHERE user_id = ?').run(targetId);
    } else {
      db.prepare('UPDATE users SET username = ?, display_name = ?, role = ? WHERE id = ?').run(
        username,
        displayName,
        role,
        targetId
      );
    }

    const updated = {
      id: targetId,
      username,
      displayName,
      role,
      createdAt: existing.created_at,
    };
    logActivity(req.user!.username, req.user!.clientPlatform, 'Sécurité', `Compte « ${username} » modifié.`);
    broadcastEvent('users:updated', {});
    res.json(updated);
  } catch {
    res.status(409).json({ error: 'Ce nom d’utilisateur est déjà utilisé.' });
  }
});

app.delete('/api/users/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  if (targetId === req.user!.id) {
    res.status(400).json({ error: 'Impossible de supprimer votre propre session active.' });
    return;
  }
  const target = db.prepare('SELECT username, role FROM users WHERE id = ?').get(targetId) as
    | { username: string; role: UserRole }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'Utilisateur introuvable.' });
    return;
  }
  if (target.role === 'admin') {
    const adminCount = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number }).c;
    if (adminCount <= 1) {
      res.status(400).json({ error: 'Impossible de supprimer le dernier administrateur.' });
      return;
    }
  }
  const deleteTxn = db.transaction(() => {
    db.prepare('DELETE FROM remember_tokens WHERE user_id = ?').run(targetId);
    db.prepare('DELETE FROM media_play_history WHERE user_id = ?').run(targetId);
    db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  });
  deleteTxn();
  logActivity(req.user!.username, req.user!.clientPlatform, 'Sécurité', `Compte « ${target.username} » supprimé.`);
  broadcastEvent('users:updated', {});
  res.json({ ok: true });
});

app.post('/api/users/bulk-delete', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids).filter((id) => id !== req.user!.id);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucun utilisateur valide sélectionné (votre session active ne peut pas être supprimée).' });
    return;
  }

  const placeholders = ids.map(() => '?').join(', ');
  const targets = db
    .prepare(`SELECT id, username, role FROM users WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: number; username: string; role: UserRole }>;

  if (targets.length === 0) {
    res.status(404).json({ error: 'Aucun utilisateur correspondant trouvé.' });
    return;
  }

  const totalAdmins = (db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin'").get() as { c: number }).c;
  const adminsToRemove = targets.filter((t) => t.role === 'admin').length;
  if (totalAdmins - adminsToRemove < 1) {
    res.status(400).json({ error: 'Au moins un administrateur doit rester actif.' });
    return;
  }

  const targetIds = targets.map((t) => t.id);
  const delPlaceholders = targetIds.map(() => '?').join(', ');
  const deleteTxn = db.transaction(() => {
    db.prepare(`DELETE FROM remember_tokens WHERE user_id IN (${delPlaceholders})`).run(...targetIds);
    db.prepare(`DELETE FROM media_play_history WHERE user_id IN (${delPlaceholders})`).run(...targetIds);
    db.prepare(`DELETE FROM users WHERE id IN (${delPlaceholders})`).run(...targetIds);
  });
  deleteTxn();

  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Sécurité',
    `${targetIds.length} compte(s) utilisateur supprimé(s).`
  );
  broadcastEvent('users:updated', {});
  res.json({ ok: true, deleted: targetIds.length, deletedIds: targetIds });
});

// ==================== ANALYTICS & TELEMETRY ====================
app.get('/api/dashboard/overview', requireAuth, async (_req, res) => {
  const networkCounters = await readNetworkCounters();
  const networkSampleAt = Date.now();
  let downloadMbps: number | null = null;
  let uploadMbps: number | null = null;
  if (networkCounters && previousNetworkCounters && previousNetworkSampleAt > 0) {
    const elapsedSeconds = (networkSampleAt - previousNetworkSampleAt) / 1000;
    if (elapsedSeconds > 0) {
      downloadMbps = Number(Math.max(0, (networkCounters.receivedBytes - previousNetworkCounters.receivedBytes) * 8 / elapsedSeconds / 1_000_000).toFixed(2));
      uploadMbps = Number(Math.max(0, (networkCounters.sentBytes - previousNetworkCounters.sentBytes) * 8 / elapsedSeconds / 1_000_000).toFixed(2));
    }
  }
  previousNetworkCounters = networkCounters;
  previousNetworkSampleAt = networkCounters ? networkSampleAt : 0;

  const cpus = os.cpus();
  const loadAvg = os.loadavg()[0] || 0;
  const cpuLoadPercent = Math.min(99, Math.max(0, Math.round((loadAvg / Math.max(1, cpus.length)) * 100)));
  const ramTotalGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
  const ramFreeGb = Number((os.freemem() / 1024 ** 3).toFixed(1));
  const ramUsedGb = Number(Math.max(0.4, ramTotalGb - ramFreeGb).toFixed(1));
  const ramPercent = Math.round((ramUsedGb / Math.max(0.1, ramTotalGb)) * 100);

  const ifaces = os.networkInterfaces();
  const localInterfaces: Array<{ name: string; address: string; family: string }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const item of list || []) {
      if (!item.internal && item.family === 'IPv4') {
        localInterfaces.push({ name, address: item.address, family: item.family });
      }
    }
  }

  const devices = getAllDevices();
  const devicesOnline = devices.filter((d) => d.status === 'online').length;
  const camerasOnline = devices.filter((d) => d.brand === 'camera' && d.status === 'online').length;
  const tapoActive = devices.filter((d) => d.brand === 'tapo' && d.isOn).length;
  const wifiClients = devices.filter((d) => d.brand === 'wifi_client' || d.brand === 'tapo' || d.brand === 'alexa' || d.brand === 'camera').length;
  const totalPowerWatts = Number(devices.reduce((acc, d) => acc + (d.isOn ? d.powerWatts : 0), 0).toFixed(1));
  const totalBandwidthMbps = Number(((downloadMbps ?? 0) + (uploadMbps ?? 0)).toFixed(2));

  const cloudAgg = db.prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as total_bytes FROM cloud_files WHERE is_folder = 0').get() as {
    cnt: number;
    total_bytes: number;
  };
  const videoCount = (db.prepare("SELECT COUNT(*) as cnt FROM media_items WHERE type = 'video'").get() as { cnt: number }).cnt;
  const musicCount = (db.prepare("SELECT COUNT(*) as cnt FROM media_items WHERE type = 'music'").get() as { cnt: number }).cnt;

  const logs = db
    .prepare('SELECT id, actor, client_type, category, message, created_at FROM activity_logs ORDER BY id DESC LIMIT 18')
    .all() as Array<{ id: number; actor: string; client_type: string; category: string; message: string; created_at: string }>;

  const mediaRows = db.prepare("SELECT type, file_path FROM media_items WHERE file_path != ''").all() as Array<{
    type: string;
    file_path: string;
  }>;
  let videoBytes = 0;
  let musicBytes = 0;
  for (const row of mediaRows) {
    const resolved = path.resolve(MEDIA_DIR, path.basename(row.file_path));
    try {
      const size = fs.statSync(resolved).size;
      if (row.type === 'video') videoBytes += size;
      else if (row.type === 'music') musicBytes += size;
    } catch {
      // Ignore missing disk files
    }
  }

  const trafficSeries = [
    { hour: 'Maint.', downloadMbps: downloadMbps ?? 0, uploadMbps: uploadMbps ?? 0 },
  ];

  const cloudGb = Number((cloudAgg.total_bytes / 1024 ** 3).toFixed(2));
  const videoGb = Number((videoBytes / 1024 ** 3).toFixed(2));
  const musicGb = Number((musicBytes / 1024 ** 3).toFixed(2));
  const totalStorageGb = cloudGb + videoGb + musicGb;
  const pct = (gb: number) => (totalStorageGb > 0 ? Math.round((gb / totalStorageGb) * 100) : 0);

  res.json({
    analytics: {
      telemetry: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        appVersion: getBackupSummary().appVersion,
        appStartedAt: APP_STARTED_AT,
        hostRestartedAt: new Date(Date.now() - os.uptime() * 1000).toISOString(),
        cpuModel: cpus[0]?.model || 'Processeur Hôte',
        cpuCores: cpus.length,
        cpuLoadPercent,
        ramTotalGb,
        ramUsedGb,
        ramPercent,
        uptimeSeconds: Math.floor(os.uptime()),
        downloadMbps,
        uploadMbps,
        disks: readDiskUsage(),
        localInterfaces,
      },
      counts: {
        devicesTotal: devices.length,
        devicesOnline,
        camerasOnline,
        tapoActive,
        wifiClients,
        totalPowerWatts,
        totalBandwidthMbps,
        cloudFilesCount: cloudAgg.cnt,
        cloudBytesUsed: cloudAgg.total_bytes,
        mediaVideoCount: videoCount,
        mediaMusicCount: musicCount,
      },
      trafficSeries,
      storageBreakdown: [
        { label: 'Serveur Streaming Vidéo', gb: videoGb, percent: pct(videoGb) },
        { label: 'Cloud Personnel Local', gb: cloudGb, percent: pct(cloudGb) },
        { label: 'Bibliothèque Musique', gb: musicGb, percent: pct(musicGb) },
      ],
    },
    logs: logs.map((l) => ({
      id: l.id,
      actor: l.actor,
      clientType: l.client_type,
      category: l.category,
      message: l.message,
      createdAt: l.created_at,
    })),
    connectedClients: getConnectedClients(),
  });
});

app.post('/api/activity-logs/bulk-delete', requireAuth, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucune entrée de journal sélectionnée.' });
    return;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const info = db.prepare(`DELETE FROM activity_logs WHERE id IN (${placeholders})`).run(...ids);
  broadcastEvent('activity:deleted', { ids });
  res.json({ ok: true, deleted: info.changes, deletedIds: ids });
});

// ==================== DEVICES & DOMOTICS (TAPO, TP-LINK, ALEXA, CAMERAS, WIFI) ====================
app.get('/api/devices/firmware', requireAuth, (_req, res) => {
  res.json(getCachedFirmwareScan());
});

app.post('/api/devices/firmware/check', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rawDeviceId = req.body?.deviceId;
    const deviceId = rawDeviceId !== undefined && rawDeviceId !== null ? Number(rawDeviceId) : null;
    if (deviceId !== null && (!Number.isInteger(deviceId) || deviceId <= 0)) {
      res.status(400).json({ error: 'Identifiant d’appareil invalide.' });
      return;
    }
    const result = deviceId
      ? await checkSingleDeviceFirmware(deviceId)
      : await checkAllDevicesFirmware();
    broadcastEvent('devices:firmware', result);
    logActivity(
      req.user!.username,
      req.user!.clientPlatform,
      'Firmware',
      deviceId
        ? `Vérification firmware lancée sur l’appareil #${deviceId}.`
        : `Vérification firmware terminée (${result.updatesAvailable} mise(s) à jour disponible(s) sur ${result.totalDevices} appareil(s)).`
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Impossible de vérifier les mises à jour firmware.',
    });
  }
});

app.post('/api/devices/:id/firmware/install', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant d’appareil invalide.' });
    return;
  }
  try {
    const outcome = await installDeviceFirmware(id);
    const scan = getCachedFirmwareScan();
    broadcastEvent('devices:firmware', scan);
    logActivity(
      req.user!.username,
      req.user!.clientPlatform,
      'Firmware',
      `Installation firmware lancée sur l’appareil #${id} : ${outcome.detail}`
    );
    res.json(outcome);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Impossible de lancer l’installation du firmware.',
    });
  }
});

app.get('/api/devices/:id/firmware/progress', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant d’appareil invalide.' });
    return;
  }
  try {
    const outcome = await getDeviceFirmwareProgress(id);
    broadcastEvent('devices:firmware', getCachedFirmwareScan());
    res.json(outcome);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Suivi de la mise à jour indisponible.',
    });
  }
});

app.get('/api/devices', requireAuth, (_req, res) => {
  res.json(getAllDevices());
});

app.post('/api/devices', requireAuth, async (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
  const brand = req.body?.brand as DeviceBrand;
  const category = req.body?.category as DeviceCategory;
  const room = typeof req.body?.room === 'string' && req.body.room.trim() ? req.body.room.trim().slice(0, 50) : 'Salon';
  const ipAddress = typeof req.body?.ipAddress === 'string' && req.body.ipAddress.trim() ? req.body.ipAddress.trim().slice(0, 45) : '';
  const macAddress = typeof req.body?.macAddress === 'string' && req.body.macAddress.trim() ? req.body.macAddress.trim().slice(0, 24) : '00:11:22:33:44:55';
  const wifiBand = typeof req.body?.wifiBand === 'string' && req.body.wifiBand.trim() ? req.body.wifiBand.trim().slice(0, 16) : '2.4 GHz';
  const streamUrl = typeof req.body?.streamUrl === 'string' ? req.body.streamUrl.trim().slice(0, 250) : '';
  const customSnapshotUrl = typeof req.body?.snapshotUrl === 'string' ? req.body.snapshotUrl.trim().slice(0, 250) : '';
  const model = typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 60) : '';
  const authUser = typeof req.body?.authUser === 'string' ? req.body.authUser.trim().slice(0, 80) : '';
  const authPass = typeof req.body?.authPass === 'string' ? req.body.authPass.slice(0, 128) : '';
  const suppliedExternalId = typeof req.body?.externalId === 'string' ? req.body.externalId.trim().slice(0, 180) : '';
  const suppliedSource = (['lan_scan', 'tapo_cloud', 'kasa_lan', 'onvif', 'manual'].includes(req.body?.source)
    ? req.body.source
    : 'manual') as DeviceSource;
  const groups = sanitizeGroupNames(req.body?.groups);

  if (!name || !['tapo', 'tplink', 'alexa', 'camera', 'wifi_client'].includes(brand) || !['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client'].includes(category)) {
    res.status(400).json({ error: 'Paramètres d’appareil invalides.' });
    return;
  }
  if (!isSafeHttpOrRtspUrl(streamUrl) || !isSafeHttpOrRtspUrl(customSnapshotUrl)) {
    res.status(400).json({ error: 'URL de flux invalide (http, https ou rtsp uniquement).' });
    return;
  }

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  let synced = {
    name,
    macAddress: normalizeMac(macAddress),
    ipAddress: ipAddress || (brand === 'alexa' ? 'Alexa Cloud' : '192.168.1.99'),
    model,
    isOn: true,
    brightness: 100,
    signalDbm: -48,
    powerWatts: category === 'plug' ? 18.0 : 4.5,
    streamUrl,
    source: suppliedSource,
    externalId: suppliedExternalId,
    syncedWith: suppliedExternalId ? (brand === 'alexa' ? 'Amazon Alexa Smart Home' : 'Synchronisé') : 'Local SysNest',
  };

  if (!suppliedExternalId) {
    try {
      synced = await probeAndSyncAddedDevice({
        name,
        brand,
        category,
        ipAddress,
        macAddress,
        model,
        streamUrl,
        tapoEmail: cfg?.tapo_email || '',
        tapoPassword: cfg?.tapo_password || '',
      });
    } catch {
      // Keep manual fallback if live probe fails
    }
  }

  const existingDup = synced.externalId
    ? (db.prepare('SELECT id FROM devices WHERE external_id = ?').get(synced.externalId) as { id: number } | undefined)
    : undefined;
  const groupsJson = JSON.stringify(groups);

  let createdId: number;
  if (existingDup) {
    db.prepare(`
      UPDATE devices
      SET name = ?, brand = ?, category = ?, room = ?, ip_address = ?, mac_address = ?,
          status = 'online', is_on = ?, power_watts = ?, brightness = ?, signal_dbm = ?,
          wifi_band = ?, stream_url = CASE WHEN ? != '' THEN ? ELSE stream_url END,
          snapshot_url = CASE WHEN ? != '' THEN ? ELSE snapshot_url END,
          source = ?, model = CASE WHEN ? != '' THEN ? ELSE model END,
          auth_user = CASE WHEN ? != '' THEN ? ELSE auth_user END,
          auth_pass = CASE WHEN ? != '' THEN ? ELSE auth_pass END,
          groups_json = CASE WHEN ? != '[]' THEN ? ELSE groups_json END,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      synced.name || name,
      brand,
      category,
      room,
      synced.ipAddress,
      synced.macAddress,
      synced.isOn ? 1 : 0,
      synced.powerWatts,
      synced.brightness,
      synced.signalDbm,
      wifiBand,
      synced.streamUrl,
      synced.streamUrl,
      customSnapshotUrl,
      customSnapshotUrl,
      synced.source,
      synced.model,
      synced.model,
      authUser,
      authUser,
      authPass,
      authPass,
      groupsJson,
      groupsJson,
      existingDup.id
    );
    createdId = existingDup.id;
  } else {
    const info = db
      .prepare(
        `INSERT INTO devices (name, brand, category, room, ip_address, mac_address, status, is_on, power_watts, brightness, signal_dbm, wifi_band, stream_url, snapshot_url, source, external_id, model, auth_user, auth_pass, groups_json)
         VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        synced.name || name,
        brand,
        category,
        room,
        synced.ipAddress,
        synced.macAddress,
        synced.isOn ? 1 : 0,
        synced.powerWatts,
        synced.brightness,
        synced.signalDbm,
        wifiBand,
        synced.streamUrl,
        customSnapshotUrl,
        synced.source,
        synced.externalId,
        synced.model,
        authUser,
        authPass,
        groupsJson
      );
    createdId = Number(info.lastInsertRowid);
  }

  if (groups.length > 0) {
    syncDeviceMembershipAcrossGroups(createdId, groups);
  }

  if ((brand === 'alexa' || brand === 'tapo' || brand === 'tplink') && isAlexaConfigured()) {
    void triggerAlexaDiscoveryQuiet();
  }

  const created = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(createdId) as Record<string, unknown>);
  broadcastEvent(existingDup ? 'device:updated' : 'device:created', created);
  if (groups.length > 0) {
    broadcastEvent('groups:updated', buildDeviceGroupsSummary());
  }
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Appareil ${existingDup ? 'synchronisé' : 'ajouté'} : ${created.name} (${synced.syncedWith}).`
  );
  res.status(existingDup ? 200 : 201).json({ ...created, syncDetail: synced.syncedWith });
});

app.patch('/api/devices/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const existing = db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Appareil introuvable.' });
    return;
  }

  const previousName = String(existing.name_override || existing.name || '');
  const nameWasProvided = typeof req.body?.name === 'string' && req.body.name.trim().length > 0;
  const name = nameWasProvided
    ? req.body.name.trim().slice(0, 80)
    : previousName;
  const isRenamed = nameWasProvided && name !== previousName;
  const brand = (['tapo', 'tplink', 'alexa', 'camera', 'wifi_client'].includes(req.body?.brand)
    ? req.body.brand
    : existing.brand) as DeviceBrand;
  const category = (['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client'].includes(req.body?.category)
    ? req.body.category
    : existing.category) as DeviceCategory;
  const room = typeof req.body?.room === 'string' && req.body.room.trim() ? req.body.room.trim().slice(0, 50) : String(existing.room);
  let ipAddress = typeof req.body?.ipAddress === 'string' && req.body.ipAddress.trim() ? req.body.ipAddress.trim().slice(0, 45) : String(existing.ip_address);
  const macAddress = typeof req.body?.macAddress === 'string' && req.body.macAddress.trim()
    ? normalizeMac(req.body.macAddress.trim().slice(0, 24))
    : String(existing.mac_address || '');
  const wifiBand = typeof req.body?.wifiBand === 'string' && req.body.wifiBand.trim()
    ? req.body.wifiBand.trim().slice(0, 16)
    : String(existing.wifi_band || '2.4 GHz');
  let externalId = String(existing.external_id || '');
  let model = typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 60) : String(existing.model || '');
  const streamUrl = typeof req.body?.streamUrl === 'string' ? req.body.streamUrl.trim().slice(0, 250) : String(existing.stream_url || '');
  const snapshotUrl = typeof req.body?.snapshotUrl === 'string' ? req.body.snapshotUrl.trim().slice(0, 250) : String(existing.snapshot_url || '');
  const authUser = typeof req.body?.authUser === 'string' ? req.body.authUser.trim().slice(0, 80) : String(existing.auth_user || '');
  const authPass = typeof req.body?.authPass === 'string' && req.body.authPass !== '' ? req.body.authPass.slice(0, 128) : String(existing.auth_pass || '');
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : String(existing.description || '');

  if (!isSafeHttpOrRtspUrl(streamUrl) || (snapshotUrl && !snapshotUrl.startsWith('/src/') && !isSafeHttpOrRtspUrl(snapshotUrl))) {
    res.status(400).json({ error: 'URL de flux invalide.' });
    return;
  }

  const hasBrightness = typeof req.body?.brightness === 'number' && Number.isFinite(req.body.brightness);
  const hasColorTemp = typeof req.body?.colorTemp === 'number' && Number.isFinite(req.body.colorTemp);
  const colorPatch = resolveColorHsv({
    colorHex: typeof req.body?.colorHex === 'string' ? req.body.colorHex : undefined,
    hue: typeof req.body?.hue === 'number' ? req.body.hue : undefined,
    saturation: typeof req.body?.saturation === 'number' ? req.body.saturation : undefined,
  });
  const hasColor = Boolean(colorPatch);
  const hasPrivacyChange = typeof req.body?.privacyMode === 'boolean';

  const isCameraDevice = brand === 'camera';
  const cameraPowerToggle = isCameraDevice && !hasPrivacyChange && typeof req.body?.isOn === 'boolean';
  const effectiveHasPrivacyChange = hasPrivacyChange || cameraPowerToggle;
  const effectivePrivacyValue = hasPrivacyChange
    ? Boolean(req.body.privacyMode)
    : cameraPowerToggle
      ? !req.body.isOn
      : Boolean(existing.privacy_mode);

  const isOn = isCameraDevice && effectiveHasPrivacyChange
    ? (effectivePrivacyValue ? 0 : 1)
    : typeof req.body?.isOn === 'boolean'
      ? (req.body.isOn ? 1 : 0)
      : (hasBrightness || hasColorTemp || hasColor)
        ? 1
        : Number(existing.is_on);
  const brightness = hasBrightness ? Math.max(1, Math.min(100, Math.round(req.body.brightness))) : Number(existing.brightness);
  const colorTemp = hasColorTemp ? Math.max(2200, Math.min(6500, Math.round(req.body.colorTemp))) : Number(existing.color_temp);
  const colorHex = colorPatch ? colorPatch.hex : hasColorTemp ? '' : String(existing.color_hex || '');
  const hue = colorPatch ? colorPatch.hue : hasColorTemp ? null : (existing.hue === null || existing.hue === undefined ? null : Number(existing.hue));
  const saturation = colorPatch ? colorPatch.saturation : hasColorTemp ? null : (existing.saturation === null || existing.saturation === undefined ? null : Number(existing.saturation));
  const motionEnabled = typeof req.body?.motionEnabled === 'boolean' ? (req.body.motionEnabled ? 1 : 0) : Number(existing.motion_enabled);
  const privacyMode = effectiveHasPrivacyChange ? (effectivePrivacyValue ? 1 : 0) : Number(existing.privacy_mode || 0);
  const nightMode = typeof req.body?.nightMode === 'boolean' ? (req.body.nightMode ? 1 : 0) : Number(existing.night_mode);
  const ptzPan = typeof req.body?.ptzPan === 'number' ? Math.max(-180, Math.min(180, Math.round(req.body.ptzPan))) : Number(existing.ptz_pan);
  const ptzTilt = typeof req.body?.ptzTilt === 'number' ? Math.max(-45, Math.min(45, Math.round(req.body.ptzTilt))) : Number(existing.ptz_tilt);
  const qosPriority = ['normal', 'high', 'blocked'].includes(req.body?.qosPriority) ? req.body.qosPriority : String(existing.qos_priority);
  const status = qosPriority === 'blocked' ? 'standby' : (['online', 'offline', 'standby'].includes(req.body?.status) ? req.body.status : String(existing.status));
  const groupsWereProvided = Array.isArray(req.body?.groups);
  const nextGroups = groupsWereProvided ? sanitizeGroupNames(req.body.groups) : parseJsonStringArray(existing.groups_json);
  const groupsJson = JSON.stringify(nextGroups);

  let powerWatts = Number(existing.power_watts);
  if ((typeof req.body?.isOn === 'boolean' || hasBrightness || hasColor || hasColorTemp) && category === 'bulb') {
    powerWatts = isOn ? Number(((brightness / 100) * 9.5).toFixed(1)) : 0.3;
  } else if (typeof req.body?.isOn === 'boolean' && category === 'plug') {
    powerWatts = isOn ? (powerWatts > 1 ? powerWatts : 45.0) : 0.4;
  }

  if (effectiveHasPrivacyChange && isCameraDevice) {
    const cfg = db.prepare('SELECT tapo_email, tapo_password, camera_default_user, camera_default_pass FROM integrations_config WHERE id = 1').get() as {
      tapo_email: string;
      tapo_password: string;
      camera_default_user: string;
      camera_default_pass: string;
    } | undefined;
    try {
      const privRes = await controlCameraPrivacyMode({
        ipAddress,
        macAddress,
        externalId,
        deviceName: String(existing.name || ''),
        model,
        authUser: authUser || cfg?.camera_default_user || '',
        authPass: authPass || cfg?.camera_default_pass || '',
        tapoEmail: cfg?.tapo_email || '',
        tapoPassword: cfg?.tapo_password || '',
        privacyMode: effectivePrivacyValue,
      });
      if (!privRes.applied) {
        res.status(502).json({ error: privRes.detail || 'Impossible de modifier le mode privé de la caméra.' });
        return;
      }
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Erreur lors de la modification du mode privé de la caméra.',
      });
      return;
    }
  }

  if (
    (typeof req.body?.isOn === 'boolean' || hasBrightness || hasColorTemp || hasColor) &&
    (brand === 'tapo' || brand === 'tplink' || brand === 'alexa')
  ) {
    const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
      tapo_email: string;
      tapo_password: string;
    };
    try {
      const result = await controlPhysicalDevice({
        source: (existing.source as DeviceSource) || 'manual',
        brand,
        category,
        ipAddress,
        macAddress,
        externalId,
        deviceName: String(existing.name || ''),
        model,
        tapoEmail: cfg?.tapo_email || '',
        tapoPassword: cfg?.tapo_password || '',
        patch: {
          isOn: typeof req.body?.isOn === 'boolean' ? req.body.isOn : undefined,
          brightness: hasBrightness ? brightness : undefined,
          colorTemp: hasColorTemp ? colorTemp : undefined,
          colorHex: colorPatch ? colorPatch.hex : undefined,
          hue: colorPatch ? colorPatch.hue : undefined,
          saturation: colorPatch ? colorPatch.saturation : undefined,
        },
      });
      if (!result.applied) {
        res.status(502).json({ error: result.detail || 'Commande physique non prise en charge ou appareil injoignable.' });
        return;
      }
      if (result.resolvedIp) ipAddress = result.resolvedIp;
      if (result.resolvedExternalId) externalId = result.resolvedExternalId;
      if (result.resolvedModel) model = result.resolvedModel;
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Erreur lors de l’envoi de la commande à l’appareil.',
      });
      return;
    }
  }

  // Best-effort cloud rename sync with Tapo Cloud and Amazon Alexa
  const syncNotes: string[] = [];
  if (isRenamed) {
    const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
      tapo_email: string;
      tapo_password: string;
    } | undefined;

    if ((brand === 'tapo' || brand === 'tplink' || brand === 'camera') && cfg?.tapo_email && cfg?.tapo_password) {
      try {
        const tapoRename = await renameTapoCloudDevice({
          email: cfg.tapo_email,
          password: cfg.tapo_password,
          category,
          externalId,
          macAddress,
          ipAddress,
          deviceName: previousName,
          model,
          newName: name,
        });
        syncNotes.push(tapoRename.detail);
      } catch (err) {
        syncNotes.push(`Tapo Cloud : ${err instanceof Error ? err.message : 'renommage non synchronisé'}`);
      }
    }

    if ((brand === 'alexa' || brand === 'tapo' || brand === 'tplink') && isAlexaConfigured()) {
      try {
        const alexaRename = await renameAlexaDevice(externalId, previousName, name);
        if (alexaRename.synced || brand === 'alexa') {
          syncNotes.push(alexaRename.detail);
        }
      } catch (err) {
        if (brand === 'alexa') {
          syncNotes.push(`Alexa : ${err instanceof Error ? err.message : 'renommage non synchronisé'}`);
        }
      }
    }
  }

  db.prepare(`
    UPDATE devices
    SET name = ?, name_override = CASE WHEN ? THEN ? ELSE name_override END,
        brand = ?, category = ?, room = ?, ip_address = ?, mac_address = ?, wifi_band = ?,
        external_id = ?, model = ?, stream_url = ?, snapshot_url = ?, auth_user = ?, auth_pass = ?,
        description = ?,
        is_on = ?, brightness = ?, color_temp = ?, color_hex = ?, hue = ?, saturation = ?,
        motion_enabled = ?, privacy_mode = ?, night_mode = ?,
        ptz_pan = ?, ptz_tilt = ?, qos_priority = ?, status = ?, power_watts = ?, groups_json = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    name,
    nameWasProvided ? 1 : 0,
    name,
    brand,
    category,
    room,
    ipAddress,
    macAddress,
    wifiBand,
    externalId,
    model,
    streamUrl,
    snapshotUrl,
    authUser,
    authPass,
    description,
    isOn,
    brightness,
    colorTemp,
    colorHex,
    hue,
    saturation,
    motionEnabled,
    privacyMode,
    nightMode,
    ptzPan,
    ptzTilt,
    qosPriority,
    status,
    powerWatts,
    groupsJson,
    id
  );

  if (groupsWereProvided) {
    syncDeviceMembershipAcrossGroups(id, nextGroups);
    broadcastEvent('groups:updated', buildDeviceGroupsSummary());
  }

  const updated = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown>);
  if (effectiveHasPrivacyChange && updated.privacyMode) {
    abortCameraStreams(id);
    forceStopCameraRecording(id);
  }
  broadcastEvent('device:updated', updated);
  const wasOn = Boolean(existing.is_on);
  if (wasOn !== updated.isOn) {
    void triggerSmartActionsForDeviceEvent(updated.id, updated.isOn ? 'turned_on' : 'turned_off', req.user!.username);
  }
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    updated.brand === 'camera' ? 'Caméras' : 'Domotique',
    effectiveHasPrivacyChange && isCameraDevice
      ? `Caméra ${updated.name} : mode privé ${updated.privacyMode ? 'activé (OFF)' : 'désactivé (ON)'}.`
      : `Mise à jour de ${updated.name} (${updated.isOn ? 'Actif' : 'Arrêt'}${updated.colorHex ? ` · ${updated.colorHex}` : ''}).`
  );
  res.json(syncNotes.length > 0 ? { ...updated, syncDetail: syncNotes.join(' · '), syncNotes } : updated);
});

interface ActiveMjpegEntry {
  viewerKey: string;
  viewerSid: string;
  cleanup: (destroySocket?: boolean) => void;
}

const activeMjpegStreams = new Map<number, Set<ActiveMjpegEntry>>();
const lastCameraPrivacyProbeAt = new Map<number, number>();
const CAMERA_PRIVACY_PROBE_COOLDOWN_MS = 5 * 60_000;

function registerMjpegStream(
  cameraId: number,
  viewerKey: string,
  viewerSid: string,
  cleanup: (destroySocket?: boolean) => void
): () => void {
  let set = activeMjpegStreams.get(cameraId);
  if (!set) {
    set = new Set();
    activeMjpegStreams.set(cameraId, set);
  }
  const entry: ActiveMjpegEntry = { viewerKey, viewerSid, cleanup };
  set.add(entry);
  return () => {
    const current = activeMjpegStreams.get(cameraId);
    if (!current) return;
    current.delete(entry);
    if (current.size === 0) activeMjpegStreams.delete(cameraId);
  };
}

function abortCameraStreams(cameraId: number, viewerKey?: string, viewerSid?: string): void {
  const set = activeMjpegStreams.get(cameraId);
  if (!set) return;
  for (const entry of Array.from(set)) {
    if (viewerKey !== undefined && entry.viewerKey !== viewerKey) continue;
    if (viewerSid && entry.viewerSid !== viewerSid) continue;
    try {
      entry.cleanup(true);
    } catch {
      // Best-effort stream teardown
    }
    set.delete(entry);
  }
  if (set.size === 0) activeMjpegStreams.delete(cameraId);
}

function abortAllViewerStreams(viewerKey: string, viewerSid?: string): void {
  for (const cameraId of Array.from(activeMjpegStreams.keys())) {
    abortCameraStreams(cameraId, viewerKey, viewerSid);
  }
}

app.post('/api/cameras/streams/release', requireMediaQueryOrBearerAuth, (req: AuthenticatedRequest, res) => {
  const viewerKey = String(req.user?.id ?? 'anon');
  const rawSid = typeof req.query.sid === 'string'
    ? req.query.sid
    : typeof req.body?.sid === 'string'
      ? req.body.sid
      : '';
  const viewerSid = rawSid.trim();
  abortAllViewerStreams(viewerKey, viewerSid || undefined);
  res.json({ ok: true });
});

app.delete('/api/devices/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant d’appareil invalide.' });
    return;
  }
  const existing = db.prepare('SELECT name, external_id FROM devices WHERE id = ?').get(id) as { name: string; external_id: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Appareil introuvable.' });
    return;
  }
  abortCameraStreams(id);
  forceStopCameraRecording(id);
  db.prepare('DELETE FROM devices WHERE id = ?').run(id);
  removeDevicesFromStoredGroups([id], existing.external_id ? [existing.external_id] : []);
  const groups = buildDeviceGroupsSummary();
  broadcastEvent('device:deleted', { id });
  broadcastEvent('groups:updated', groups);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', `Appareil retiré : ${existing.name}.`);
  res.json({ ok: true, groups });
});

app.post('/api/devices/bulk-delete', requireAuth, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucun appareil sélectionné.' });
    return;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const targets = db.prepare(`SELECT id, external_id FROM devices WHERE id IN (${placeholders})`).all(...ids) as Array<{ id: number; external_id: string }>;
  const targetIds = targets.map((t) => t.id);
  const targetExternalIds = targets.map((t) => String(t.external_id || '')).filter(Boolean);
  if (targetIds.length === 0) {
    res.status(404).json({ error: 'Aucun appareil correspondant trouvé.' });
    return;
  }
  for (const targetId of targetIds) {
    abortCameraStreams(targetId);
    forceStopCameraRecording(targetId);
  }
  const delPlaceholders = targetIds.map(() => '?').join(', ');
  db.prepare(`DELETE FROM devices WHERE id IN (${delPlaceholders})`).run(...targetIds);
  removeDevicesFromStoredGroups(targetIds, targetExternalIds);
  const groups = buildDeviceGroupsSummary();
  broadcastEvent('devices:reload', { deletedIds: targetIds });
  broadcastEvent('groups:updated', groups);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', `${targetIds.length} appareil(s) retiré(s).`);
  res.json({ ok: true, deleted: targetIds.length, deletedIds: targetIds, groups });
});

app.post('/api/cameras/:id/snapshot', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const cam = db.prepare("SELECT * FROM devices WHERE id = ? AND brand = 'camera'").get(id) as Record<string, unknown> | undefined;
  if (!cam) {
    res.status(404).json({ error: 'Caméra introuvable.' });
    return;
  }
  if (Number(cam.privacy_mode || 0) === 1) {
    res.status(423).json({ error: 'Caméra en mode privé (OFF) — capture désactivée.' });
    return;
  }
  const mapped = mapDeviceRow(cam);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Caméras', `Capture instantanée enregistrée pour ${mapped.name}.`);
  res.json({ ok: true, capturedAt: new Date().toISOString(), camera: mapped });
});

app.post('/api/cameras/probe-privacy', requireAuth, async (req, res) => {
  const { isCloudSandbox } = getLocalNetworkInfo();
  if (isCloudSandbox) {
    res.json({ updatedIds: [] });
    return;
  }
  const forceProbe = req.query.force === '1';
  const cfg = db.prepare('SELECT tapo_password, camera_default_user, camera_default_pass FROM integrations_config WHERE id = 1').get() as {
    tapo_password: string;
    camera_default_user: string;
    camera_default_pass: string;
  } | undefined;
  const password = cfg?.tapo_password || '';
  const cams = db.prepare("SELECT * FROM devices WHERE brand = 'camera'").all() as Array<Record<string, unknown>>;
  if (!password || cams.length === 0) {
    res.json({ updatedIds: [] });
    return;
  }

  const now = Date.now();
  const updatedIds: number[] = [];
  await Promise.all(
    cams.map(async (cam) => {
      const id = Number(cam.id);
      const ip = String(cam.ip_address || '');
      if (!isUsableLanIpv4(ip)) return;
      const lastProbe = lastCameraPrivacyProbeAt.get(id) ?? 0;
      if (!forceProbe && now - lastProbe < CAMERA_PRIVACY_PROBE_COOLDOWN_MS) return;
      lastCameraPrivacyProbeAt.set(id, now);
      const realPrivacy = await readTapoLocalCameraPrivacy(ip, password).catch(() => null);
      if (realPrivacy === null) return;
      const nextVal = realPrivacy ? 1 : 0;
      const nextIsOn = realPrivacy ? 0 : 1;
      if (Number(cam.privacy_mode || 0) !== nextVal || Number(cam.is_on ?? 1) !== nextIsOn) {
        db.prepare("UPDATE devices SET privacy_mode = ?, is_on = ?, updated_at = datetime('now') WHERE id = ?").run(nextVal, nextIsOn, id);
        if (realPrivacy) {
          abortCameraStreams(id);
          forceStopCameraRecording(id);
        }
        const updated = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown>);
        broadcastEvent('device:updated', updated);
        updatedIds.push(id);
      }
    })
  );

  res.json({ updatedIds });
});

app.get('/api/cameras/:id/live.jpg', requireMediaQueryOrBearerAuth, async (req, res) => {
  const id = Number(req.params.id);
  const cam = db.prepare("SELECT * FROM devices WHERE id = ? AND brand = 'camera'").get(id) as Record<string, unknown> | undefined;
  if (!cam) {
    res.status(404).json({ error: 'Caméra introuvable.' });
    return;
  }
  if (Number(cam.privacy_mode || 0) === 1) {
    res.status(423).json({ error: 'Caméra en mode privé (OFF) — flux vidéo coupé.' });
    return;
  }
  const cfg = db.prepare('SELECT camera_default_user, camera_default_pass FROM integrations_config WHERE id = 1').get() as {
    camera_default_user: string;
    camera_default_pass: string;
  };
  const authUser = String(cam.auth_user || cfg?.camera_default_user || '');
  const authPass = String(cam.auth_pass || cfg?.camera_default_pass || '');

  const result = await grabCameraLiveJpeg({
    ipAddress: String(cam.ip_address || ''),
    streamUrl: String(cam.stream_url || ''),
    snapshotUrl: String(cam.snapshot_url || ''),
    authUser,
    authPass,
  });

  if (!result.buffer) {
    res.status(424).json({ error: result.reason || 'Flux vidéo local indisponible.' });
    return;
  }

  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(result.buffer);
});

app.get('/api/cameras/:id/live.mjpg', requireMediaQueryOrBearerAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const viewerKey = String(req.user?.id ?? 'anon');
  const cam = db.prepare("SELECT * FROM devices WHERE id = ? AND brand = 'camera'").get(id) as Record<string, unknown> | undefined;
  if (!cam) {
    res.status(404).json({ error: 'Caméra introuvable.' });
    return;
  }
  if (Number(cam.privacy_mode || 0) === 1) {
    res.status(423).json({ error: 'Caméra en mode privé (OFF) — flux vidéo coupé.' });
    return;
  }

  // Replace any orphaned stream from the same user/camera (e.g. after switching tabs)
  // so Tapo C200 RTSP slots and browser HTTP/1.1 connections never pile up.
  abortCameraStreams(id, viewerKey);

  const ipAddress = String(cam.ip_address || '');
  const configuredStreamUrl = String(cam.stream_url || '');
  const snapshotUrl = String(cam.snapshot_url || '');
  const cfg = db.prepare('SELECT camera_default_user, camera_default_pass FROM integrations_config WHERE id = 1').get() as {
    camera_default_user: string;
    camera_default_pass: string;
  };
  const authUser = String(cam.auth_user || cfg?.camera_default_user || '');
  const authPass = String(cam.auth_pass || cfg?.camera_default_pass || '');

  let clientClosed = false;
  let activeChild: ReturnType<typeof startCameraMjpegStream> | null = null;
  let pollingTimer: ReturnType<typeof setTimeout> | null = null;

  let unregisterStream: (() => void) | null = null;
  const cleanupAll = (destroySocket = false) => {
    if (clientClosed) return;
    clientClosed = true;
    if (unregisterStream) {
      unregisterStream();
      unregisterStream = null;
    }
    if (pollingTimer) {
      clearTimeout(pollingTimer);
      pollingTimer = null;
    }
    if (activeChild && !activeChild.killed) {
      const childToKill = activeChild;
      activeChild = null;
      try {
        childToKill.kill('SIGTERM');
      } catch {
        // Best-effort termination
      }
      setTimeout(() => {
        if (childToKill.exitCode === null && childToKill.signalCode === null) {
          try {
            childToKill.kill('SIGKILL');
          } catch {
            // Best-effort hard kill
          }
        }
      }, 1_500).unref();
    }
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {
        // Ignore write-after-close errors
      }
    }
    if (destroySocket && !res.destroyed) {
      try {
        res.destroy();
      } catch {
        // Ignore destroy errors
      }
    }
  };
  const viewerSid = typeof req.query.sid === 'string' ? req.query.sid.trim() : '';
  unregisterStream = registerMjpegStream(id, viewerKey, viewerSid, cleanupAll);

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Accel-Buffering', 'no');
  res.on('close', () => cleanupAll(false));
  res.on('error', () => cleanupAll(true));
  res.socket?.once('close', () => cleanupAll(false));
  req.on('close', () => cleanupAll(false));

  const tryStreamCandidate = (streamUrl: string, transport: 'tcp' | 'udp'): Promise<{ streamed: boolean; stderr: string }> =>
    new Promise((resolve) => {
      if (clientClosed) {
        resolve({ streamed: false, stderr: '' });
        return;
      }
      let child: ReturnType<typeof startCameraMjpegStream>;
      try {
        child = startCameraMjpegStream({ streamUrl, authUser, authPass, transport });
      } catch (err) {
        resolve({ streamed: false, stderr: err instanceof Error ? err.message : '' });
        return;
      }

      activeChild = child;
      let frameBuffer: Buffer = Buffer.alloc(0);
      let sentFirstFrame = false;
      let settled = false;
      let stderrText = '';
      let responseBlocked = false;

      const finishAttempt = (streamed: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(firstFrameTimeout);
        if (activeChild === child) activeChild = null;
        if (!streamed && !child.killed) {
          child.kill('SIGTERM');
        }
        resolve({ streamed, stderr: stderrText });
      };

      const firstFrameTimeout = setTimeout(() => {
        if (!sentFirstFrame) {
          finishAttempt(false);
        }
      }, 7_500);

      const onDrain = () => {
        responseBlocked = false;
      };
      res.on('drain', onDrain);

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrText.length < 4096) {
          stderrText += chunk.toString('utf8');
        }
      });

      child.stdout.on('data', (chunk: Buffer) => {
        if (clientClosed) return;
        frameBuffer = frameBuffer.length === 0 ? chunk : Buffer.concat([frameBuffer, chunk]);

        while (!clientClosed) {
          const start = frameBuffer.indexOf(Buffer.from([0xff, 0xd8]));
          if (start < 0) {
            frameBuffer = frameBuffer.subarray(Math.max(0, frameBuffer.length - 1));
            return;
          }
          if (start > 0) frameBuffer = frameBuffer.subarray(start);
          const end = frameBuffer.indexOf(Buffer.from([0xff, 0xd9]), 2);
          if (end < 0) {
            if (frameBuffer.length > 8 * 1024 * 1024) frameBuffer = frameBuffer.subarray(-1);
            return;
          }

          const jpeg = frameBuffer.subarray(0, end + 2);
          frameBuffer = frameBuffer.subarray(end + 2);
          if (responseBlocked) continue;

          if (!sentFirstFrame) {
            sentFirstFrame = true;
            clearTimeout(firstFrameTimeout);
            if (!res.headersSent) {
              res.writeHead(200, {
                'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
                Connection: 'keep-alive',
              });
            }
          }
          if (clientClosed || res.destroyed || res.writableEnded) {
            cleanupAll(false);
            return;
          }
          try {
            const wroteHeader = res.write(
              `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`
            );
            const wroteFrame = res.write(jpeg);
            const wroteSeparator = res.write('\r\n');
            responseBlocked = !wroteHeader || !wroteFrame || !wroteSeparator;
          } catch {
            cleanupAll(true);
            return;
          }
        }
      });

      child.once('error', () => {
        res.off('drain', onDrain);
        if (sentFirstFrame && !res.writableEnded) {
          res.end();
        }
        finishAttempt(sentFirstFrame);
      });

      child.once('close', () => {
        res.off('drain', onDrain);
        if (sentFirstFrame && !res.writableEnded) {
          res.end();
        }
        finishAttempt(sentFirstFrame);
      });
    });

  const candidates = buildCameraRtspCandidates(configuredStreamUrl, ipAddress);
  const preferSub = req.query.quality === 'sub';
  if (preferSub && candidates.length > 2) {
    // Move substream candidates to the front when ?quality=sub is requested
    const primaryUrl = candidates[0].streamUrl;
    candidates.sort((a, b) => {
      const aSub = a.streamUrl !== primaryUrl ? 0 : 1;
      const bSub = b.streamUrl !== primaryUrl ? 0 : 1;
      return aSub - bSub;
    });
  }

  let lastStderr = '';
  let stopProbingRtsp = false;
  const triedUrls = new Set<string>();

  for (const candidate of candidates) {
    if (clientClosed || stopProbingRtsp) break;
    triedUrls.add(candidate.streamUrl);
    const attempt = await tryStreamCandidate(candidate.streamUrl, candidate.transport);
    if (attempt.streamed || clientClosed) {
      return;
    }
    if (attempt.stderr) {
      lastStderr = attempt.stderr;
      const classified = classifyCameraFfmpegError(attempt.stderr, Boolean(authUser));
      if (classified.isAuthError || classified.isNetworkUnreachable) {
        stopProbingRtsp = true;
      }
    }
  }

  // If primary RTSP paths failed (and it's not 401/unreachable), try ONVIF discovery for real RTSP/snapshot URIs
  let discoveredSnapshotUrl = snapshotUrl;
  if (!clientClosed && !stopProbingRtsp && net.isIPv4(ipAddress)) {
    const onvif = await discoverOnvifStreamUri(ipAddress, authUser, authPass).catch(() => ({
      streamUrl: '',
      snapshotUrl: '',
    }));
    if (onvif.snapshotUrl && !discoveredSnapshotUrl) {
      discoveredSnapshotUrl = onvif.snapshotUrl;
    }
    if (onvif.streamUrl && !triedUrls.has(onvif.streamUrl) && !clientClosed) {
      for (const transport of ['tcp', 'udp'] as const) {
        if (clientClosed) break;
        const attempt = await tryStreamCandidate(onvif.streamUrl, transport);
        if (attempt.streamed || clientClosed) {
          return;
        }
        if (attempt.stderr) {
          lastStderr = attempt.stderr;
          const classified = classifyCameraFfmpegError(attempt.stderr, Boolean(authUser));
          if (classified.isAuthError || classified.isNetworkUnreachable) {
            stopProbingRtsp = true;
            break;
          }
        }
      }
    }
  }

  if (clientClosed) return;

  // Fallback to live HTTP JPEG snapshot MJPEG loop if available
  const firstSnap = await grabCameraLiveJpeg({
    ipAddress,
    streamUrl: candidates.length === 0 ? configuredStreamUrl : '',
    snapshotUrl: discoveredSnapshotUrl,
    authUser,
    authPass,
  });

  if (firstSnap.buffer && !clientClosed) {
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      Connection: 'keep-alive',
    });
    const sendFrame = (buf: Buffer) => {
      if (clientClosed || res.destroyed || res.writableEnded) return;
      try {
        res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${buf.length}\r\n\r\n`);
        res.write(buf);
        res.write('\r\n');
      } catch {
        cleanupAll(true);
      }
    };
    sendFrame(firstSnap.buffer);

    const loopSnap = async () => {
      if (clientClosed || res.writableEnded) return;
      const next = await grabCameraLiveJpeg({
        ipAddress,
        streamUrl: '',
        snapshotUrl: discoveredSnapshotUrl,
        authUser,
        authPass,
      }).catch(() => ({ buffer: null }));
      if (next.buffer && !clientClosed) {
        sendFrame(next.buffer);
      }
      if (!clientClosed && !res.writableEnded) {
        pollingTimer = setTimeout(() => void loopSnap(), 850);
      }
    };
    pollingTimer = setTimeout(() => void loopSnap(), 850);
    return;
  }

  if (!res.headersSent && !clientClosed) {
    const classified = classifyCameraFfmpegError(lastStderr, Boolean(authUser));
    const reason =
      candidates.length === 0 && !discoveredSnapshotUrl
        ? 'Aucun flux RTSP configuré. Ajoutez l’adresse RTSP et le compte caméra dans les paramètres.'
        : lastStderr
        ? classified.message
        : firstSnap.reason || classified.message;
    res.status(424).json({ error: reason });
  }
});

app.get('/api/cameras/recordings', requireAuth, requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getCameraRecordingState());
});

app.put('/api/cameras/recordings/storage', requireAuth, requireAdmin, (req, res) => {
  const mount = req.body?.mount;
  if (typeof mount !== 'string') {
    res.status(400).json({ error: 'Choisissez un disque de destination.' });
    return;
  }
  try {
    setCameraRecordingStorage(mount);
    res.json(getCameraRecordingState());
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : 'Impossible d’utiliser ce disque.',
    });
  }
});

app.post('/api/cameras/:id/recording', requireAuth, requireAdmin, async (req, res) => {
  const cameraId = Number(req.params.id);
  if (!Number.isSafeInteger(cameraId) || cameraId < 1) {
    res.status(400).json({ error: 'Identifiant de caméra invalide.' });
    return;
  }
  try {
    res.status(201).json(await startCameraRecording(cameraId));
  } catch (error) {
    const status = error instanceof CameraPrivacyModeError ? 423 : 409;
    res.status(status).json({
      error: error instanceof Error ? error.message : 'Impossible de démarrer cet enregistrement.',
    });
  }
});

app.delete('/api/cameras/:id/recording', requireAuth, requireAdmin, async (req, res) => {
  const cameraId = Number(req.params.id);
  if (!Number.isSafeInteger(cameraId) || cameraId < 1) {
    res.status(400).json({ error: 'Identifiant de caméra invalide.' });
    return;
  }
  try {
    res.json(await stopCameraRecording(cameraId));
  } catch (error) {
    res.status(409).json({
      error: error instanceof Error ? error.message : 'Impossible d’arrêter cet enregistrement.',
    });
  }
});

app.get('/api/camera-recordings/:id/file', requireMediaQueryOrBearerAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: 'Identifiant d’enregistrement invalide.' });
    return;
  }
  try {
    const filePath = getCameraRecordingFilePath(id);
    res.download(filePath, path.basename(filePath), (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: error.message });
    });
  } catch (error) {
    res.status(404).json({
      error: error instanceof Error ? error.message : 'Vidéo introuvable.',
    });
  }
});

app.get('/api/camera-recordings/:id/stream', requireMediaQueryOrBearerAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: 'Identifiant d’enregistrement invalide.' });
    return;
  }
  try {
    const filePath = getCameraRecordingFilePath(id);
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath, {
      headers: { 'Content-Disposition': 'inline' },
    }, (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: error.message });
    });
  } catch (error) {
    res.status(404).json({
      error: error instanceof Error ? error.message : 'Vidéo introuvable.',
    });
  }
});

app.delete('/api/camera-recordings/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    res.status(400).json({ error: 'Identifiant d’enregistrement invalide.' });
    return;
  }
  try {
    deleteCameraRecording(id);
    res.json({ ok: true });
  } catch (error) {
    res.status(409).json({
      error: error instanceof Error ? error.message : 'Impossible de supprimer cette vidéo.',
    });
  }
});

// ==================== REAL LAN WIFI SCAN & TP-LINK TAPO SYNC ====================
app.get('/api/integrations', requireAuth, (_req, res) => {
  const cfg = db.prepare('SELECT * FROM integrations_config WHERE id = 1').get() as Record<string, unknown>;
  const homeAssistant = db.prepare('SELECT * FROM home_assistant_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  const alexaRemote = db.prepare(
    'SELECT registration_data_encrypted FROM alexa_remote_config WHERE id = 1'
  ).get() as { registration_data_encrypted: string } | undefined;
  const gigaHub = db.prepare('SELECT host, username, password_encrypted FROM gigahub_config WHERE id = 1').get() as
    | { host: string; username: string; password_encrypted: string }
    | undefined;
  const netInfo = getLocalNetworkInfo();
  res.json({
    tapoEmail: String(cfg?.tapo_email || ''),
    hasTapoPassword: Boolean(cfg?.tapo_password),
    cameraDefaultUser: String(cfg?.camera_default_user || ''),
    hasCameraDefaultPass: Boolean(cfg?.camera_default_pass),
    homeAssistantUrl: String(homeAssistant?.base_url || ''),
    hasHomeAssistantToken: Boolean(homeAssistant?.access_token),
    hasAlexaAccount: Boolean(alexaRemote?.registration_data_encrypted),
    gigaHubHost: String(gigaHub?.host || '192.168.2.1'),
    gigaHubUsername: String(gigaHub?.username || 'admin'),
    hasGigaHubPassword: Boolean(gigaHub?.password_encrypted),
    lastLanScanAt: cfg?.last_lan_scan_at ? String(cfg.last_lan_scan_at) : null,
    lastTapoSyncAt: cfg?.last_tapo_sync_at ? String(cfg.last_tapo_sync_at) : null,
    isCloudSandbox: netInfo.isCloudSandbox,
    localSubnets: netInfo.subnets.map((s) => ({ name: s.name, address: s.address, cidr: s.cidr })),
  });
});

app.put('/api/integrations', requireAuth, (req: AuthenticatedRequest, res) => {
  const current = db.prepare('SELECT * FROM integrations_config WHERE id = 1').get() as Record<string, unknown>;
  const clearTapo = Boolean(req.body?.clearTapo);
  const tapoEmail = clearTapo
    ? ''
    : typeof req.body?.tapoEmail === 'string'
      ? req.body.tapoEmail.trim().slice(0, 120)
      : String(current.tapo_email || '');
  const tapoPassword = clearTapo
    ? ''
    : typeof req.body?.tapoPassword === 'string' && req.body.tapoPassword.length > 0
      ? req.body.tapoPassword.slice(0, 128)
      : String(current.tapo_password || '');
  const cameraDefaultUser = typeof req.body?.cameraDefaultUser === 'string' ? req.body.cameraDefaultUser.trim().slice(0, 80) : String(current.camera_default_user || '');
  const cameraDefaultPass = typeof req.body?.cameraDefaultPass === 'string' && req.body.cameraDefaultPass.length > 0
    ? req.body.cameraDefaultPass.slice(0, 128)
    : String(current.camera_default_pass || '');
  const homeAssistantCurrent = db.prepare('SELECT * FROM home_assistant_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  let homeAssistantUrl = typeof req.body?.homeAssistantUrl === 'string'
    ? req.body.homeAssistantUrl.trim().slice(0, 255)
    : String(homeAssistantCurrent?.base_url || '');
  const homeAssistantToken = req.body?.clearHomeAssistant
    ? ''
    : typeof req.body?.homeAssistantToken === 'string' && req.body.homeAssistantToken.length > 0
      ? req.body.homeAssistantToken.trim().slice(0, 2048)
      : String(homeAssistantCurrent?.access_token || '');
  const gigaHubCurrent = db.prepare('SELECT host, username, password_encrypted FROM gigahub_config WHERE id = 1').get() as
    | { host: string; username: string; password_encrypted: string }
    | undefined;
  const gigaHubHost = req.body?.clearGigaHub
    ? '192.168.2.1'
    : typeof req.body?.gigaHubHost === 'string'
      ? req.body.gigaHubHost.trim()
      : String(gigaHubCurrent?.host || '192.168.2.1');
  const gigaHubUsername = req.body?.clearGigaHub
    ? 'admin'
    : typeof req.body?.gigaHubUsername === 'string'
      ? req.body.gigaHubUsername.trim().slice(0, 128)
      : String(gigaHubCurrent?.username || 'admin');
  const suppliedGigaHubPassword = typeof req.body?.gigaHubPassword === 'string' ? req.body.gigaHubPassword : '';
  if (!isPrivateIpv4Address(gigaHubHost)) {
    res.status(400).json({ error: 'Entrez l’adresse IPv4 privée du routeur, par exemple 192.168.2.1.' });
    return;
  }
  if (!gigaHubUsername || suppliedGigaHubPassword.length > 256) {
    res.status(400).json({ error: 'Nom d’utilisateur ou mot de passe Giga Hub invalide.' });
    return;
  }
  const gigaHubPasswordEncrypted = req.body?.clearGigaHub
    ? ''
    : suppliedGigaHubPassword
      ? encryptGigaHubPassword(suppliedGigaHubPassword)
      : String(gigaHubCurrent?.password_encrypted || '');

  if (homeAssistantUrl) {
    try {
      const parsed = new URL(homeAssistantUrl);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error('URL must be HTTP(S), without credentials, query, or fragment.');
      }
      homeAssistantUrl = parsed.toString().replace(/\/+$/, '');
    } catch {
      res.status(400).json({ error: 'Adresse Home Assistant invalide.' });
      return;
    }
    if (!homeAssistantToken) {
      res.status(400).json({ error: 'Saisissez un jeton d’accès longue durée Home Assistant.' });
      return;
    }
  } else if (homeAssistantToken) {
    res.status(400).json({ error: 'Saisissez l’adresse de Home Assistant avec le jeton.' });
    return;
  }

  db.prepare(`
    UPDATE integrations_config
    SET tapo_email = ?, tapo_password = ?, camera_default_user = ?, camera_default_pass = ?,
        last_tapo_sync_at = CASE WHEN ? = 1 THEN NULL ELSE last_tapo_sync_at END,
        updated_at = datetime('now')
    WHERE id = 1
  `).run(tapoEmail, tapoPassword, cameraDefaultUser, cameraDefaultPass, clearTapo ? 1 : 0);
  db.prepare(`
    INSERT INTO home_assistant_config (id, base_url, access_token, updated_at)
    VALUES (1, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      base_url = excluded.base_url,
      access_token = excluded.access_token,
      updated_at = datetime('now')
  `).run(homeAssistantUrl, homeAssistantToken);
  db.prepare(`
    INSERT INTO gigahub_config (id, host, username, password_encrypted, updated_at)
    VALUES (1, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      host = excluded.host,
      username = excluded.username,
      password_encrypted = excluded.password_encrypted,
      updated_at = datetime('now')
  `).run(gigaHubHost, gigaHubUsername, gigaHubPasswordEncrypted);

  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', 'Paramètres domotiques mis à jour.');
  res.json({
    ok: true,
    tapoEmail,
    hasTapoPassword: Boolean(tapoPassword),
    cameraDefaultUser,
    hasCameraDefaultPass: Boolean(cameraDefaultPass),
    homeAssistantUrl,
    hasHomeAssistantToken: Boolean(homeAssistantToken),
    gigaHubHost,
    gigaHubUsername,
    hasGigaHubPassword: Boolean(gigaHubPasswordEncrypted),
  });
});

app.get('/api/integrations/alexa/status', requireAuth, requireAdmin, (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getAlexaRemoteStatus());
});

app.post('/api/integrations/alexa/login', requireAuth, requireAdmin, async (req, res) => {
  const amazonPage = typeof req.body?.amazonPage === 'string' ? req.body.amazonPage : '';
  try {
    const result = await startAlexaLogin(amazonPage);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...result, loginState: 'waiting' });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Impossible de démarrer la connexion Amazon Alexa.',
    });
  }
});

app.get('/api/integrations/alexa/devices', requireAuth, async (_req, res) => {
  try {
    const devices = await getAlexaDevices();
    res.setHeader('Cache-Control', 'no-store');
    res.json(devices);
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Impossible de lire les appareils Amazon Alexa.',
    });
  }
});

app.post('/api/integrations/alexa/devices/:serialNumber/command', requireAuth, async (req, res) => {
  const serialNumber = String(req.params.serialNumber || '');
  const command = req.body?.command;
  const value = req.body?.value;
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(serialNumber)) {
    res.status(400).json({ error: 'Identifiant d’appareil Alexa invalide.' });
    return;
  }
  const allowedCommands: AlexaRemoteCommand[] = ['volume', 'play', 'pause', 'next', 'previous'];
  if (typeof command !== 'string' || !allowedCommands.includes(command as AlexaRemoteCommand)) {
    res.status(400).json({ error: 'Commande Alexa non autorisée.' });
    return;
  }
  if (command === 'volume' && (!Number.isInteger(value) || value < 0 || value > 100)) {
    res.status(400).json({ error: 'Le volume doit être compris entre 0 et 100.' });
    return;
  }
  try {
    await sendAlexaCommand(
      serialNumber,
      command as AlexaRemoteCommand,
      command === 'volume' ? value as number : undefined
    );
    res.json({ ok: true });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'La commande Alexa a échoué.',
    });
  }
});

app.get('/api/integrations/alexa/smarthome', requireAuth, async (_req, res) => {
  try {
    const devices = await getAlexaSmarthomeDevices();
    res.setHeader('Cache-Control', 'no-store');
    res.json(devices);
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Impossible de lire les appareils Smart Home Amazon Alexa.',
    });
  }
});

app.post('/api/integrations/alexa/smarthome/discover', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const [smartDevices, alexaGroups] = await Promise.all([
      discoverAlexaSmarthomeDevices(),
      getAlexaSmarthomeGroups().catch(() => []),
    ]);
    let addedCount = 0;
    let updatedCount = 0;

    if (req.body?.importToDevices !== false) {
      const existingRows = db.prepare('SELECT id, name, room, external_id, groups_json FROM devices').all() as Array<{
        id: number;
        name: string;
        room: string;
        external_id: string;
        groups_json: string;
      }>;
      for (const sd of smartDevices) {
        if (!sd.enabled) continue;
        const mappedCat: DeviceCategory = sd.category === 'bulb' ? 'bulb' : 'plug';
        const normSd = normalizeSmarthomeName(sd.name);
        const match = existingRows.find(
          (r) =>
            (r.external_id && (r.external_id === sd.entityId || r.external_id === sd.applianceId)) ||
            normalizeSmarthomeName(r.name) === normSd ||
            (normSd && normalizeSmarthomeName(stripDeviceModelSuffix(r.name)) === normSd)
        );
        const syncedRoom = sd.groups[0] || 'Alexa Smart Home';
        const groupsJson = JSON.stringify(sd.groups);

        if (match) {
          const nextRoom = GENERIC_ROOMS.has(match.room) && sd.groups[0] ? sd.groups[0] : match.room;
          db.prepare(`
            UPDATE devices
            SET is_on = COALESCE(?, is_on),
                brightness = COALESCE(?, brightness),
                color_temp = COALESCE(?, color_temp),
                color_hex = COALESCE(?, color_hex),
                hue = COALESCE(?, hue),
                saturation = COALESCE(?, saturation),
                room = ?,
                groups_json = CASE WHEN ? != '[]' THEN ? ELSE groups_json END,
                status = ?,
                external_id = CASE WHEN external_id = '' THEN ? ELSE external_id END,
                updated_at = datetime('now')
            WHERE id = ?
          `).run(
            typeof sd.isOn === 'boolean' ? (sd.isOn ? 1 : 0) : null,
            typeof sd.brightness === 'number' ? sd.brightness : null,
            typeof sd.colorTemp === 'number' ? sd.colorTemp : null,
            sd.colorHex || null,
            typeof sd.hue === 'number' ? sd.hue : null,
            typeof sd.saturation === 'number' ? sd.saturation : null,
            nextRoom,
            groupsJson,
            groupsJson,
            sd.online ? 'online' : 'offline',
            sd.entityId,
            match.id
          );
          updatedCount++;
        } else {
          db.prepare(`
            INSERT INTO devices (
              name, brand, category, room, ip_address, mac_address, status, is_on, power_watts,
              brightness, color_temp, color_hex, hue, saturation, groups_json, signal_dbm, wifi_band, source, external_id, model
            ) VALUES (?, 'alexa', ?, ?, 'Alexa Cloud', 'ALEXA-CLOUD', ?, ?, ?, ?, ?, ?, ?, ?, ?, -42, 'Cloud Alexa', 'manual', ?, ?)
          `).run(
            sd.name.slice(0, 80),
            mappedCat,
            syncedRoom.slice(0, 50),
            sd.online ? 'online' : 'offline',
            sd.isOn ? 1 : 0,
            sd.isOn ? (mappedCat === 'bulb' ? 7.5 : 18.0) : 0.3,
            sd.brightness ?? 100,
            sd.colorTemp ?? 4000,
            sd.colorHex || '',
            sd.hue,
            sd.saturation,
            groupsJson,
            sd.entityId,
            (sd.model || sd.manufacturer || 'Alexa Smart Home').slice(0, 60)
          );
          addedCount++;
        }
      }

      const refreshedRows = db.prepare('SELECT id, name, external_id FROM devices').all() as Array<{
        id: number;
        name: string;
        external_id: string;
      }>;
      const smartByAnyId = new Map<string, AlexaSmarthomeDevice>();
      for (const sd of smartDevices) {
        smartByAnyId.set(sd.entityId, sd);
        smartByAnyId.set(sd.applianceId, sd);
        smartByAnyId.set(sd.endpointId, sd);
      }
      upsertSyncedDeviceGroups(
        'alexa',
        alexaGroups.map((g) => {
          const memberIds: number[] = [];
          const entityIds: string[] = [];
          for (const mId of g.memberIds) {
            const sd = smartByAnyId.get(mId);
            if (sd?.entityId && !entityIds.includes(sd.entityId)) entityIds.push(sd.entityId);
            const normSd = sd ? normalizeSmarthomeName(sd.name) : '';
            const row = refreshedRows.find(
              (r) =>
                r.external_id === mId ||
                (sd && (
                  r.external_id === sd.entityId ||
                  normalizeSmarthomeName(r.name) === normSd ||
                  (normSd && normalizeSmarthomeName(stripDeviceModelSuffix(r.name)) === normSd)
                ))
            );
            if (row && !memberIds.includes(row.id)) memberIds.push(row.id);
          }
          return { externalId: g.groupId, name: g.name, memberIds, alexaEntityIds: entityIds };
        })
      );

      broadcastEvent('devices:reload', { alexaSynced: smartDevices.length, groupsCount: alexaGroups.length });
    }

    logActivity(
      req.user!.username,
      req.user!.clientPlatform,
      'Alexa',
      `Découverte Alexa Smart Home : ${smartDevices.length} appareil(s), ${alexaGroups.length} groupe(s) (${addedCount} ajouté(s), ${updatedCount} mis à jour).`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.json({ devices: smartDevices, groups: alexaGroups, addedCount, updatedCount });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'Impossible de découvrir les appareils Alexa Smart Home.',
    });
  }
});

app.post('/api/integrations/alexa/smarthome/:entityId/control', requireAuth, async (req: AuthenticatedRequest, res) => {
  const entityId = decodeURIComponent(String(req.params.entityId || '')).trim();
  if (!entityId || entityId.length > 220) {
    res.status(400).json({ error: 'Identifiant d’appareil Alexa Smart Home invalide.' });
    return;
  }
  const patch: AlexaCommandPatch = {};
  if (typeof req.body?.isOn === 'boolean') patch.isOn = req.body.isOn;
  else if (typeof req.body?.power === 'boolean') patch.isOn = req.body.power;

  if (typeof req.body?.brightness === 'number' && Number.isFinite(req.body.brightness)) {
    patch.brightness = Math.max(1, Math.min(100, Math.round(req.body.brightness)));
  }
  if (typeof req.body?.colorTemp === 'number' && Number.isFinite(req.body.colorTemp)) {
    patch.colorTemp = Math.max(2200, Math.min(6500, Math.round(req.body.colorTemp)));
  }
  const colorPatch = resolveColorHsv({
    colorHex: typeof req.body?.colorHex === 'string' ? req.body.colorHex : undefined,
    hue: typeof req.body?.hue === 'number' ? req.body.hue : undefined,
    saturation: typeof req.body?.saturation === 'number' ? req.body.saturation : undefined,
  });
  if (colorPatch) {
    patch.colorHex = colorPatch.hex;
    patch.hue = colorPatch.hue;
    patch.saturation = colorPatch.saturation;
  }

  if (
    typeof patch.isOn !== 'boolean' &&
    typeof patch.brightness !== 'number' &&
    typeof patch.colorTemp !== 'number' &&
    !colorPatch
  ) {
    res.status(400).json({ error: 'Aucune commande fournie.' });
    return;
  }

  try {
    await controlAlexaSmarthomeDevice(entityId, patch);
    const nextIsOn = typeof patch.isOn === 'boolean'
      ? patch.isOn
      : (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || Boolean(colorPatch))
        ? true
        : undefined;
    const syncedRow = db.prepare('SELECT id FROM devices WHERE external_id = ?').get(entityId) as { id: number } | undefined;
    if (syncedRow) {
      db.prepare(`
        UPDATE devices
        SET is_on = COALESCE(?, is_on),
            brightness = COALESCE(?, brightness),
            color_temp = COALESCE(?, color_temp),
            color_hex = CASE WHEN ? THEN ? WHEN ? THEN '' ELSE color_hex END,
            hue = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE hue END,
            saturation = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE saturation END,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        typeof nextIsOn === 'boolean' ? (nextIsOn ? 1 : 0) : null,
        patch.brightness ?? null,
        patch.colorTemp ?? null,
        colorPatch ? 1 : 0,
        colorPatch?.hex ?? '',
        typeof patch.colorTemp === 'number' ? 1 : 0,
        colorPatch ? 1 : 0,
        colorPatch?.hue ?? null,
        typeof patch.colorTemp === 'number' ? 1 : 0,
        colorPatch ? 1 : 0,
        colorPatch?.saturation ?? null,
        typeof patch.colorTemp === 'number' ? 1 : 0,
        syncedRow.id
      );
      const updated = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(syncedRow.id) as Record<string, unknown>);
      broadcastEvent('device:updated', updated);
    }
    logActivity(req.user!.username, req.user!.clientPlatform, 'Alexa', `Commande Alexa Smart Home appliquée (${entityId.slice(0, 24)}).`);
    res.json({
      ok: true,
      isOn: nextIsOn,
      power: nextIsOn,
      brightness: patch.brightness ?? null,
      colorTemp: patch.colorTemp ?? null,
      colorHex: colorPatch?.hex ?? null,
      hue: colorPatch?.hue ?? null,
      saturation: colorPatch?.saturation ?? null,
    });
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error ? error.message : 'La commande Alexa Smart Home a échoué.',
    });
  }
});

app.delete('/api/integrations/alexa/config', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  disconnectAlexa();
  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', 'Compte Amazon Alexa déconnecté.');
  res.json({ disconnected: true });
});

app.get('/api/integrations/home-assistant/players', requireAuth, async (_req, res) => {
  const config = db.prepare('SELECT base_url, access_token FROM home_assistant_config WHERE id = 1').get() as
    | { base_url: string; access_token: string }
    | undefined;
  if (!config?.base_url || !config.access_token) {
    res.status(400).json({ error: 'Configurez l’adresse et le jeton Home Assistant.' });
    return;
  }

  try {
    const response = await fetch(`${config.base_url}/api/states`, {
      headers: { Authorization: `Bearer ${config.access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      res.status(502).json({ error: `Home Assistant a répondu avec le statut ${response.status}.` });
      return;
    }

    const states = await response.json() as Array<{
      entity_id?: unknown;
      state?: unknown;
      attributes?: {
        friendly_name?: unknown;
        volume_level?: unknown;
        supported_features?: unknown;
      };
    }>;
    const players = states
      .filter((entity) => typeof entity.entity_id === 'string' && entity.entity_id.startsWith('media_player.'))
      .map((entity) => {
        const attributes = entity.attributes || {};
        const volume = typeof attributes.volume_level === 'number' ? attributes.volume_level : null;
        return {
          entityId: entity.entity_id as string,
          name: typeof attributes.friendly_name === 'string' ? attributes.friendly_name : String(entity.entity_id),
          state: typeof entity.state === 'string' ? entity.state : 'unknown',
          volumeLevel: volume,
          canSetVolume: (Number(attributes.supported_features) & 4) !== 0,
        };
      });
    res.json(players);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur de connexion Home Assistant.';
    res.status(502).json({ error: `Connexion Home Assistant impossible : ${message}` });
  }
});

app.get('/api/integrations/gigahub/wifi-traffic', requireAuth, async (_req, res) => {
  const config = db.prepare('SELECT host, username, password_encrypted FROM gigahub_config WHERE id = 1').get() as
    | { host: string; username: string; password_encrypted: string }
    | undefined;
  if (!config?.password_encrypted) {
    res.status(400).json({ error: 'Saisissez les identifiants administrateur du Bell Giga Hub.' });
    return;
  }
  if (!isPrivateIpv4Address(config.host)) {
    res.status(400).json({ error: 'L’adresse du Giga Hub doit être une IPv4 privée du réseau local.' });
    return;
  }

  try {
    const password = decryptGigaHubPassword(config.password_encrypted);
    const result = await getGigaHubWifiTraffic(config.host, config.username, password);
    const overrides = db.prepare(
      "SELECT name_override, ip_address, mac_address FROM devices WHERE name_override <> ''"
    ).all() as Array<{ name_override: string; ip_address: string; mac_address: string }>;
    const namesByMac = new Map(overrides.map((device) => [
      device.mac_address.replace(/[^a-fA-F0-9]/g, '').toUpperCase(),
      device.name_override,
    ]));
    const namesByIp = new Map(overrides.map((device) => [device.ip_address, device.name_override]));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...result,
      devices: result.devices.map((device) => ({
        ...device,
        name: namesByMac.get(device.mac.replace(/[^a-fA-F0-9]/g, '').toUpperCase()) ||
          namesByIp.get(device.ip) ||
          device.name,
      })),
    });
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : 'Erreur de connexion au Bell Giga Hub.';
    const message = rawMessage.toLowerCase().includes('fetch failed')
      ? 'SysNest ne joint pas le routeur. Vérifiez son IP et lancez SysNest sur le même réseau local.'
      : rawMessage;
    res.status(502).json({ error: `Lecture du trafic Wi-Fi impossible : ${message}` });
  }
});

app.post('/api/integrations/home-assistant/players/:entityId/volume', requireAuth, async (req, res) => {
  const entityId = String(req.params.entityId || '');
  const volumeLevel = req.body?.volumeLevel;
  if (!/^media_player\.[a-z0-9_]+$/.test(entityId) || typeof volumeLevel !== 'number' || !Number.isFinite(volumeLevel) || volumeLevel < 0 || volumeLevel > 1) {
    res.status(400).json({ error: 'Lecteur ou niveau de volume invalide.' });
    return;
  }

  const config = db.prepare('SELECT base_url, access_token FROM home_assistant_config WHERE id = 1').get() as
    | { base_url: string; access_token: string }
    | undefined;
  if (!config?.base_url || !config.access_token) {
    res.status(400).json({ error: 'Configurez l’adresse et le jeton Home Assistant.' });
    return;
  }

  try {
    const response = await fetch(`${config.base_url}/api/services/media_player/volume_set`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entity_id: entityId, volume_level: volumeLevel }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      res.status(502).json({ error: `Home Assistant a refusé la commande (statut ${response.status}).` });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur de connexion Home Assistant.';
    res.status(502).json({ error: `Commande Home Assistant impossible : ${message}` });
  }
});

const VALID_DEVICE_BRANDS: DeviceBrand[] = ['tapo', 'tplink', 'alexa', 'camera', 'wifi_client'];
const VALID_DEVICE_CATEGORIES: DeviceCategory[] = ['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client'];
const AUTO_WIFI_SCAN_INTERVAL_MS = 5 * 60 * 1000;
let wifiDiscoveryInFlight = false;
let wifiAutoScanTimer: ReturnType<typeof setInterval> | null = null;

function isAutoWifiScanEnabled(): boolean {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'auto_wifi_scan'").get() as { value: string } | undefined;
  return row ? row.value === '1' : true;
}

function mapDiscoveredRow(r: Record<string, unknown>): DiscoveredDeviceCandidate {
  let ports: number[] = [];
  try {
    const parsed = JSON.parse(String(r.ports_json || '[]'));
    if (Array.isArray(parsed)) {
      ports = parsed.filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
    }
  } catch {
    ports = [];
  }
  const brand = VALID_DEVICE_BRANDS.includes(r.suggested_brand as DeviceBrand)
    ? (r.suggested_brand as DeviceBrand)
    : 'wifi_client';
  const category = VALID_DEVICE_CATEGORIES.includes(r.suggested_category as DeviceCategory)
    ? (r.suggested_category as DeviceCategory)
    : 'client';
  const confidence = r.confidence === 'high' || r.confidence === 'medium' ? r.confidence : 'low';
  const status = r.status === 'added' || r.status === 'ignored' ? r.status : 'pending';
  return {
    id: Number(r.id),
    macAddress: String(r.mac_address || ''),
    ipAddress: String(r.ip_address || ''),
    name: String(r.name || ''),
    suggestedBrand: brand,
    suggestedCategory: category,
    model: String(r.model || ''),
    vendor: String(r.vendor || ''),
    protocol: String(r.protocol || ''),
    confidence,
    ports,
    externalId: String(r.external_id || ''),
    streamUrl: String(r.stream_url || ''),
    status,
    firstSeenAt: String(r.first_seen_at || ''),
    lastSeenAt: String(r.last_seen_at || ''),
  };
}

function getDiscoveryState(includeIgnored = false): DiscoveryState {
  const rows = includeIgnored
    ? (db.prepare("SELECT * FROM discovered_devices WHERE status IN ('pending', 'ignored') ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, last_seen_at DESC").all() as Array<Record<string, unknown>>)
    : (db.prepare("SELECT * FROM discovered_devices WHERE status = 'pending' ORDER BY CASE confidence WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, last_seen_at DESC").all() as Array<Record<string, unknown>>);
  const cfg = db.prepare('SELECT last_lan_scan_at FROM integrations_config WHERE id = 1').get() as { last_lan_scan_at: string | null } | undefined;
  const netInfo = getLocalNetworkInfo();
  return {
    candidates: rows.map(mapDiscoveredRow),
    autoScanEnabled: isAutoWifiScanEnabled(),
    lastScanAt: cfg?.last_lan_scan_at || null,
    isCloudSandbox: netInfo.isCloudSandbox,
    localSubnets: netInfo.subnets.map((s) => ({ name: s.name, address: s.address, cidr: s.cidr })),
  };
}

function isDeviceAlreadyRegistered(item: { macAddress: string; ipAddress: string; externalId: string }): boolean {
  if (item.externalId) {
    const byExt = db.prepare('SELECT id FROM devices WHERE external_id = ?').get(item.externalId);
    if (byExt) return true;
  }
  const normMac = normalizeMac(item.macAddress || '');
  if (normMac && normMac.includes(':')) {
    const byMac = db.prepare('SELECT id FROM devices WHERE UPPER(mac_address) = ?').get(normMac);
    if (byMac) return true;
  }
  if (item.ipAddress && item.ipAddress !== 'Tapo Cloud' && item.ipAddress !== 'Alexa Cloud') {
    const byIp = db.prepare('SELECT id FROM devices WHERE ip_address = ?').get(item.ipAddress);
    if (byIp) return true;
  }
  return false;
}

function upsertDiscoveredCandidates(items: DiscoveredHardware[]): number {
  let newPendingCount = 0;
  const txn = db.transaction((list: DiscoveredHardware[]) => {
    for (const dev of list) {
      const mac = normalizeMac(dev.macAddress || dev.ipAddress || dev.externalId || 'UNKNOWN');
      const ip = String(dev.ipAddress || '').trim().slice(0, 64) || 'Wi-Fi';
      const externalId = String(dev.externalId || '').trim().slice(0, 180);

      if (isDeviceAlreadyRegistered({ macAddress: mac, ipAddress: ip, externalId })) {
        // Keep queue tidy if the device is already registered
        db.prepare("UPDATE discovered_devices SET status = 'added', last_seen_at = datetime('now') WHERE (mac_address = ? AND ip_address = ?) OR (? != '' AND external_id = ?)").run(
          mac,
          ip,
          externalId,
          externalId
        );
        continue;
      }

      const existing = (db
        .prepare('SELECT id, status FROM discovered_devices WHERE mac_address = ? AND ip_address = ?')
        .get(mac, ip) ||
        (externalId
          ? db.prepare('SELECT id, status FROM discovered_devices WHERE external_id = ? AND external_id != \'\'').get(externalId)
          : undefined)) as { id: number; status: string } | undefined;

      const portsJson = JSON.stringify(Array.isArray(dev.ports) ? dev.ports.filter((p) => Number.isFinite(p)).slice(0, 20) : []);
      const confidence = dev.confidence === 'high' || dev.confidence === 'medium' ? dev.confidence : 'low';
      const vendor = String(dev.vendor || '').slice(0, 80);
      const protocol = String(dev.protocol || '').slice(0, 80);
      const model = String(dev.model || '').slice(0, 120);
      const name = String(dev.name || `${model || 'Appareil Wi-Fi'} (${ip})`).slice(0, 100);
      const streamUrl = isSafeHttpOrRtspUrl(dev.streamUrl || '') ? String(dev.streamUrl || '').slice(0, 300) : '';

      if (existing) {
        // Never resurrect ignored or added items automatically; just refresh last_seen_at
        if (existing.status === 'pending') {
          db.prepare(`
            UPDATE discovered_devices
            SET name = ?, suggested_brand = ?, suggested_category = ?, model = ?, vendor = ?,
                protocol = ?, confidence = ?, ports_json = ?,
                external_id = CASE WHEN ? != '' THEN ? ELSE external_id END,
                stream_url = CASE WHEN ? != '' THEN ? ELSE stream_url END,
                last_seen_at = datetime('now')
            WHERE id = ?
          `).run(
            name,
            dev.brand,
            dev.category,
            model,
            vendor,
            protocol,
            confidence,
            portsJson,
            externalId,
            externalId,
            streamUrl,
            streamUrl,
            existing.id
          );
        } else {
          db.prepare("UPDATE discovered_devices SET last_seen_at = datetime('now') WHERE id = ?").run(existing.id);
        }
      } else {
        db.prepare(`
          INSERT OR IGNORE INTO discovered_devices (
            mac_address, ip_address, name, suggested_brand, suggested_category,
            model, vendor, protocol, confidence, ports_json, external_id, stream_url, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        `).run(
          mac,
          ip,
          name,
          dev.brand,
          dev.category,
          model,
          vendor,
          protocol,
          confidence,
          portsJson,
          externalId,
          streamUrl
        );
        newPendingCount += 1;
      }
    }
  });
  txn(items);
  return newPendingCount;
}

async function runFullWifiDiscovery(actor: string, platform: string, options?: { skipLanInSandbox?: boolean }): Promise<{
  state: DiscoveryState;
  scannedCount: number;
  newPendingCount: number;
  notes: string[];
  isCloudSandbox: boolean;
}> {
  if (wifiDiscoveryInFlight) {
    return {
      state: getDiscoveryState(false),
      scannedCount: 0,
      newPendingCount: 0,
      notes: ['Une détection Wi-Fi est déjà en cours.'],
      isCloudSandbox: getLocalNetworkInfo().isCloudSandbox,
    };
  }
  wifiDiscoveryInFlight = true;
  try {
    const netInfo = getLocalNetworkInfo();
    const notes: string[] = [];
    const collected: DiscoveredHardware[] = [];

    if (!options?.skipLanInSandbox || !netInfo.isCloudSandbox) {
      const lanResult = await scanLocalNetwork();
      collected.push(...lanResult.devices);
      notes.push(...lanResult.notes);
    }

    // Check Tapo Cloud for newly paired bulbs/plugs/cameras not yet added locally
    const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
      tapo_email: string;
      tapo_password: string;
    } | undefined;
    if (cfg?.tapo_email && cfg?.tapo_password) {
      try {
        const tapoRes = await syncTapoCloudDevices(cfg.tapo_email, cfg.tapo_password);
        for (const d of tapoRes.devices) {
          const cls = classifySmartWifiDevice({
            ip: d.ipAddress,
            mac: d.macAddress,
            model: d.model,
            ssdp: { friendlyName: d.name, modelName: d.model },
          });
          collected.push({
            ...d,
            vendor: d.vendor || 'TP-Link Tapo',
            protocol: d.protocol || 'Tapo Cloud',
            confidence: 'high',
            category: d.category || cls.category,
          });
        }
        if (tapoRes.devices.length > 0) {
          notes.push(`Tapo Cloud vérifié (${tapoRes.devices.length} appareil(s) trouvés sur le compte).`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erreur Tapo Cloud';
        notes.push(`Tapo Cloud ignoré : ${msg}`);
      }
    }

    // Check Alexa Smart Home for newly paired lights/plugs not yet added locally
    if (isAlexaConfigured()) {
      try {
        const alexaDevices = await getAlexaSmarthomeDevices({ includeLiveState: false });
        for (const a of alexaDevices) {
          const cat: DeviceCategory =
            a.category === 'bulb' ? 'bulb' : a.category === 'plug' || a.category === 'switch' ? 'plug' : 'client';
          collected.push({
            key: a.entityId || a.applianceId,
            name: a.name,
            brand: 'alexa',
            category: cat,
            room: a.groups?.[0] || 'Alexa',
            ipAddress: 'Alexa Cloud',
            macAddress: a.entityId || a.applianceId,
            wifiBand: 'Cloud',
            isOn: Boolean(a.isOn),
            powerWatts: cat === 'bulb' ? 8.5 : cat === 'plug' ? 10 : 0,
            brightness: typeof a.brightness === 'number' ? a.brightness : 100,
            signalDbm: -45,
            streamUrl: '',
            snapshotUrl: '',
            source: 'manual',
            externalId: a.entityId || a.applianceId,
            model: a.model || a.manufacturer || 'Alexa Smart Home',
            vendor: a.manufacturer || 'Amazon Alexa',
            protocol: 'Alexa Smart Home',
            confidence: 'high',
            ports: [],
          });
        }
        if (alexaDevices.length > 0) {
          notes.push(`Alexa vérifié (${alexaDevices.length} appareil(s) Smart Home).`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erreur Alexa';
        notes.push(`Alexa ignoré : ${msg}`);
      }
    }

    const newPendingCount = upsertDiscoveredCandidates(collected);
    db.prepare("UPDATE integrations_config SET last_lan_scan_at = datetime('now'), updated_at = datetime('now') WHERE id = 1").run();

    const state = getDiscoveryState(false);
    broadcastEvent('discovery:updated', state);

    if (newPendingCount > 0) {
      logActivity(
        actor,
        platform,
        'Réseau',
        `Détection Wi-Fi : ${newPendingCount} nouvel(aux) appareil(s) prêt(s) à ajouter.`
      );
    }

    return {
      state,
      scannedCount: collected.length,
      newPendingCount,
      notes,
      isCloudSandbox: netInfo.isCloudSandbox,
    };
  } finally {
    wifiDiscoveryInFlight = false;
  }
}

function startWifiAutoScanScheduler(): void {
  if (wifiAutoScanTimer) return;
  wifiAutoScanTimer = setInterval(() => {
    if (!isAutoWifiScanEnabled()) return;
    if (getLocalNetworkInfo().isCloudSandbox) return;
    void runFullWifiDiscovery('système', 'Système', { skipLanInSandbox: true }).catch(() => {
      // keep background loop silent on transient LAN errors
    });
  }, AUTO_WIFI_SCAN_INTERVAL_MS);
  if (typeof wifiAutoScanTimer.unref === 'function') {
    wifiAutoScanTimer.unref();
  }
}

app.get('/api/discovery/pending', requireAuth, (req: AuthenticatedRequest, res) => {
  const includeIgnored = req.query.includeIgnored === '1' || req.query.includeIgnored === 'true';
  res.json(getDiscoveryState(includeIgnored));
});

app.post('/api/discovery/scan', requireAuth, async (req: AuthenticatedRequest, res) => {
  const result = await runFullWifiDiscovery(req.user!.username, req.user!.clientPlatform);
  res.json({
    ...result.state,
    scannedCount: result.scannedCount,
    newPendingCount: result.newPendingCount,
    notes: result.notes,
    isCloudSandbox: result.isCloudSandbox,
  });
});

app.post('/api/discovery/:id/add', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const row = db.prepare('SELECT * FROM discovered_devices WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Appareil détecté introuvable.' });
    return;
  }

  const candidate = mapDiscoveredRow(row);
  const name = (typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : candidate.name).slice(0, 80);
  const brand = VALID_DEVICE_BRANDS.includes(req.body?.brand as DeviceBrand)
    ? (req.body.brand as DeviceBrand)
    : candidate.suggestedBrand;
  const category = VALID_DEVICE_CATEGORIES.includes(req.body?.category as DeviceCategory)
    ? (req.body.category as DeviceCategory)
    : candidate.suggestedCategory;
  const room = (typeof req.body?.room === 'string' && req.body.room.trim() ? req.body.room.trim() : 'Wi-Fi Local').slice(0, 60);
  const model = (typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : candidate.model).slice(0, 80);
  const streamUrl = isSafeHttpOrRtspUrl(candidate.streamUrl) ? candidate.streamUrl : '';
  const source: DeviceSource =
    candidate.protocol.includes('Tapo Cloud') ? 'tapo_cloud' : candidate.protocol.includes('Kasa') ? 'kasa_lan' : candidate.protocol.includes('ONVIF') ? 'onvif' : 'lan_scan';

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  let synced: {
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
  } = {
    name,
    macAddress: normalizeMac(candidate.macAddress),
    ipAddress: candidate.ipAddress || 'Wi-Fi Local',
    model,
    isOn: true,
    brightness: category === 'echo' ? 70 : 100,
    signalDbm: -48,
    powerWatts: category === 'bulb' ? 8.5 : category === 'plug' ? 10.0 : category === 'camera' || category === 'echo' ? 4.5 : category === 'router' ? 14.0 : 0,
    streamUrl,
    source,
    externalId: candidate.externalId,
    syncedWith: candidate.protocol || 'Scan Wi-Fi Local',
  };

  if (brand !== 'alexa' && isUsableLanIpv4(candidate.ipAddress)) {
    try {
      synced = await probeAndSyncAddedDevice({
        name,
        brand,
        category,
        ipAddress: candidate.ipAddress,
        macAddress: candidate.macAddress,
        model,
        streamUrl,
        tapoEmail: cfg?.tapo_email || '',
        tapoPassword: cfg?.tapo_password || '',
      });
    } catch {
      // keep discovered defaults if live probe fails
    }
  }

  const info = db
    .prepare(`
      INSERT INTO devices (
        name, brand, category, room, ip_address, mac_address, status, is_on,
        power_watts, brightness, signal_dbm, wifi_band, bandwidth_mbps, stream_url,
        source, external_id, model, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, datetime('now'))
    `)
    .run(
      synced.name || name,
      brand,
      category,
      room,
      synced.ipAddress,
      synced.macAddress,
      synced.isOn ? 1 : 0,
      synced.powerWatts,
      synced.brightness,
      synced.signalDbm,
      candidate.ipAddress === 'Alexa Cloud' || candidate.ipAddress === 'Tapo Cloud' ? 'Cloud' : category === 'router' ? 'Ethernet' : '2.4 GHz',
      synced.streamUrl,
      synced.source,
      synced.externalId,
      synced.model
    );

  db.prepare("UPDATE discovered_devices SET status = 'added', last_seen_at = datetime('now') WHERE id = ?").run(id);
  const createdRow = db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(info.lastInsertRowid)) as Record<string, unknown>;
  const created = mapDeviceRow(createdRow);

  broadcastEvent('device:created', created);
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Appareil Wi-Fi détecté ajouté : ${created.name} (${category})`
  );
  res.status(201).json(created);
});

app.post('/api/discovery/:id/dismiss', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const result = db.prepare("UPDATE discovered_devices SET status = 'ignored' WHERE id = ?").run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Appareil détecté introuvable.' });
    return;
  }
  const state = getDiscoveryState(req.query.includeIgnored === '1');
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  res.json(state);
});

app.post('/api/discovery/:id/restore', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const result = db.prepare("UPDATE discovered_devices SET status = 'pending' WHERE id = ?").run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Appareil détecté introuvable.' });
    return;
  }
  const state = getDiscoveryState(true);
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  res.json(state);
});

app.delete('/api/discovery/clear', requireAuth, (req: AuthenticatedRequest, res) => {
  const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'ignored';
  const scope: 'ignored' | 'pending' | 'all' =
    scopeParam === 'pending' || scopeParam === 'all' ? scopeParam : 'ignored';
  const categoryParam = typeof req.query.category === 'string' ? req.query.category : 'all';
  const includeIgnored = req.query.includeIgnored === '1';

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (scope === 'all') {
    conditions.push("status IN ('pending', 'ignored')");
  } else {
    conditions.push('status = ?');
    params.push(scope);
  }

  if (categoryParam === 'other') {
    conditions.push("suggested_category IN ('client', 'router', 'echo')");
  } else if (
    categoryParam === 'bulb' ||
    categoryParam === 'plug' ||
    categoryParam === 'sensor' ||
    categoryParam === 'camera'
  ) {
    conditions.push('suggested_category = ?');
    params.push(categoryParam);
  }

  db.prepare(`DELETE FROM discovered_devices WHERE ${conditions.join(' AND ')}`).run(...params);
  const state = getDiscoveryState(includeIgnored);
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  res.json(state);
});

app.delete('/api/discovery/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const result = db.prepare('DELETE FROM discovered_devices WHERE id = ?').run(id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Appareil détecté introuvable.' });
    return;
  }
  const state = getDiscoveryState(req.query.includeIgnored === '1');
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  res.json(state);
});

app.patch('/api/discovery/settings', requireAuth, (req: AuthenticatedRequest, res) => {
  if (typeof req.body?.autoScanEnabled !== 'boolean') {
    res.status(400).json({ error: 'Paramètre autoScanEnabled invalide.' });
    return;
  }
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('auto_wifi_scan', ?)").run(
    req.body.autoScanEnabled ? '1' : '0'
  );
  const state = getDiscoveryState(false);
  broadcastEvent('discovery:updated', state);
  res.json(state);
});

app.post('/api/network/scan', requireAuth, async (req: AuthenticatedRequest, res) => {
  const result = await scanLocalNetwork();
  const { addedCount, updatedCount } = upsertDiscoveredHardware(result.devices);
  const pendingNewCount = upsertDiscoveredCandidates(result.devices);

  db.prepare("UPDATE integrations_config SET last_lan_scan_at = datetime('now'), updated_at = datetime('now') WHERE id = 1").run();

  const summary = {
    discoveredCount: result.devices.length,
    addedCount,
    updatedCount,
    pendingNewCount,
    tapoCount: result.devices.filter((d) => d.brand === 'tapo').length,
    tplinkCount: result.devices.filter((d) => d.brand === 'tplink').length,
    cameraCount: result.devices.filter((d) => d.brand === 'camera').length,
    alexaCount: result.devices.filter((d) => d.brand === 'alexa').length,
    scannedSubnets: result.scannedSubnets,
    isCloudSandbox: result.isCloudSandbox,
    notes: result.notes,
  };

  broadcastEvent('devices:reload', { summary });
  broadcastEvent('discovery:updated', getDiscoveryState(false));
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Réseau',
    `Scan Wi-Fi terminé : ${summary.discoveredCount} appareil(s) détecté(s) (${summary.tapoCount} Tapo, ${summary.cameraCount} caméras, ${summary.tplinkCount} TP-Link).`
  );
  res.json(summary);
});

app.post('/api/integrations/tapo/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
  const current = db.prepare('SELECT * FROM integrations_config WHERE id = 1').get() as Record<string, unknown>;
  const email = typeof req.body?.email === 'string' && req.body.email.trim() ? req.body.email.trim().slice(0, 120) : String(current.tapo_email || '');
  const password = typeof req.body?.password === 'string' && req.body.password.length > 0 ? req.body.password.slice(0, 128) : String(current.tapo_password || '');

  if (!email || !password) {
    res.status(400).json({ error: 'Saisissez votre adresse e-mail et mot de passe TP-Link Tapo.' });
    return;
  }

  try {
    const syncRes = await syncTapoCloudDevices(email, password);

    // Persist valid Tapo credentials locally for automatic control & future syncs
    db.prepare(`
      UPDATE integrations_config
      SET tapo_email = ?, tapo_password = ?, last_tapo_sync_at = datetime('now'), updated_at = datetime('now')
      WHERE id = 1
    `).run(email, password);

    const { addedCount, updatedCount } = upsertDiscoveredHardware(syncRes.devices);
    if (syncRes.groups.length > 0) {
      const dbDevs = db.prepare('SELECT id, external_id FROM devices').all() as Array<{ id: number; external_id: string }>;
      upsertSyncedDeviceGroups(
        'tapo',
        syncRes.groups.map((g) => ({
          externalId: g.groupId,
          name: g.name,
          memberIds: g.deviceIds
            .map((extId) => dbDevs.find((d) => d.external_id === extId)?.id)
            .filter((id): id is number => typeof id === 'number'),
        }))
      );
    }

    const camerasFound = syncRes.devices.filter((d) => d.brand === 'camera').length;
    const tapoFound = syncRes.devices.filter((d) => d.brand === 'tapo').length;
    const liveStatesSynced = syncRes.devices.filter((d) => d.hasLiveState).length;
    const routinesCheck = await listTapoCloudSmartActions(email, password).catch(() => ({
      supported: false,
      items: [],
      detail: 'TP-Link Cloud n’expose pas les routines/raccourcis privés de l’application Tapo.',
    }));

    broadcastEvent('devices:reload', { tapoSynced: syncRes.devices.length, groupsSynced: syncRes.groups.length });
    logActivity(
      req.user!.username,
      req.user!.clientPlatform,
      'Domotique',
      `Synchronisation TP-Link Tapo réussie : ${syncRes.devices.length} appareil(s) (${liveStatesSynced} état(s) en direct), ${syncRes.groups.length} groupe(s)/pièce(s) (${tapoFound} prises/ampoules/capteurs, ${camerasFound} caméras).`
    );

    res.json({
      ok: true,
      syncedCount: syncRes.devices.length,
      addedCount,
      updatedCount,
      liveStatesSynced,
      tapoFound,
      camerasFound,
      groupsCount: syncRes.groups.length,
      smartActionsSupported: routinesCheck.supported,
      smartActionsCount: routinesCheck.items.length,
      smartActionsDetail: routinesCheck.detail,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Échec de connexion au compte TP-Link Tapo.';
    res.status(401).json({ error: `Connexion TP-Link Tapo refusée : ${msg}` });
  }
});

// ==================== SYNCHRONIZED DEVICE GROUPS & ROOMS ====================
app.get('/api/device-groups', requireAuth, (_req, res) => {
  res.json(buildDeviceGroupsSummary());
});

app.post('/api/device-groups', requireAuth, async (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
  if (!name) {
    res.status(400).json({ error: 'Le nom du groupe est requis.' });
    return;
  }

  const allDevs = getAllDevices();
  const validDeviceIds = new Set(allDevs.map((d) => d.id));
  const rawMemberIds = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  const memberIds = Array.from(
    new Set(
      rawMemberIds
        .map((n: unknown) => Number(n))
        .filter((n: number) => Number.isInteger(n) && validDeviceIds.has(n))
    )
  ) as number[];

  const memberDevices = allDevs.filter((d) => memberIds.includes(d.id));
  const alexaEntityIds = memberDevices
    .filter((d) => d.brand === 'alexa' && d.externalId)
    .map((d) => d.externalId);
  const tapoDeviceIds = memberDevices
    .filter((d) => (d.brand === 'tapo' || d.brand === 'tplink') && d.externalId)
    .map((d) => d.externalId);

  const syncWithCloud = req.body?.syncEcosystems !== false;
  const syncResults: Array<{ ecosystem: 'alexa' | 'tapo'; synced: boolean; detail: string }> = [];
  let ecosystem: DeviceGroupSummary['ecosystem'] = 'local';
  let externalId = '';

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  if (syncWithCloud && isAlexaConfigured()) {
    const alexaRes = await createAlexaSmarthomeGroup(name, alexaEntityIds);
    syncResults.push({ ecosystem: 'alexa', synced: alexaRes.synced, detail: alexaRes.detail });
    if (alexaRes.synced && alexaRes.groupId) {
      ecosystem = 'alexa';
      externalId = alexaRes.groupId;
    }
  }

  if (syncWithCloud && cfg?.tapo_email && cfg?.tapo_password && (tapoDeviceIds.length > 0 || ecosystem === 'local')) {
    const tapoRes = await trySyncTapoCloudGroup({
      email: cfg.tapo_email,
      password: cfg.tapo_password,
      action: 'create',
      name,
      deviceIds: tapoDeviceIds,
    });
    syncResults.push({ ecosystem: 'tapo', synced: tapoRes.synced, detail: tapoRes.detail });
    if (tapoRes.synced && tapoRes.externalId && ecosystem === 'local') {
      ecosystem = 'tapo';
      externalId = tapoRes.externalId;
    }
  }

  const groupId =
    ecosystem !== 'local' && externalId
      ? `${ecosystem}:${externalId}`
      : `local:${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  const syncConfig = sanitizeGroupSyncConfig(req.body?.syncConfig);
  const applyNow = Boolean(req.body?.applyNow);

  db.prepare(`
    INSERT INTO device_groups (id, external_id, name, ecosystem, member_ids_json, alexa_entity_ids_json, sync_config_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      member_ids_json = excluded.member_ids_json,
      alexa_entity_ids_json = excluded.alexa_entity_ids_json,
      sync_config_json = excluded.sync_config_json,
      updated_at = datetime('now')
  `).run(
    groupId,
    externalId,
    name,
    ecosystem,
    JSON.stringify(memberIds),
    JSON.stringify(alexaEntityIds),
    JSON.stringify(syncConfig || {})
  );

  // Reflect new group label on member devices
  for (const dev of memberDevices) {
    if (!dev.groups.some((g) => g.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      const nextGroups = Array.from(new Set([...dev.groups, name]));
      db.prepare("UPDATE devices SET groups_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        JSON.stringify(nextGroups),
        dev.id
      );
      const updatedDev = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(dev.id) as Record<string, unknown>);
      broadcastEvent('device:updated', updatedDev);
    }
  }

  let groups = buildDeviceGroupsSummary();
  let createdGroup = groups.find((g) => g.id === groupId) || null;
  if (applyNow && createdGroup && syncConfig) {
    const patchBody: { isOn?: boolean; brightness?: number; colorTemp?: number; colorHex?: string } = {};
    if (typeof syncConfig.brightness === 'number') patchBody.brightness = syncConfig.brightness;
    if (syncConfig.colorMode === 'temp' && typeof syncConfig.colorTemp === 'number') patchBody.colorTemp = syncConfig.colorTemp;
    if (syncConfig.colorMode === 'color' && syncConfig.colorHex) patchBody.colorHex = syncConfig.colorHex;
    if (Object.keys(patchBody).length > 0) {
      await executeDeviceGroupControl(createdGroup, { isOn: true, ...patchBody }).catch(() => {});
      groups = buildDeviceGroupsSummary();
      createdGroup = groups.find((g) => g.id === groupId) || null;
    }
  }

  broadcastEvent('groups:updated', groups);
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Groupe « ${name} » créé (${memberIds.length} appareil(s), ${ecosystem}).`
  );
  res.status(201).json({ group: createdGroup, groups, syncResults });
});

app.patch('/api/device-groups/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const rawId = decodeURIComponent(String(req.params.id || '')).trim();
  if (!rawId) {
    res.status(400).json({ error: 'Identifiant de groupe invalide.' });
    return;
  }

  const allDevs = getAllDevices();
  const validDeviceIds = new Set(allDevs.map((d) => d.id));
  const storedRow = db.prepare('SELECT * FROM device_groups WHERE id = ?').get(rawId) as Record<string, unknown> | undefined;

  let groupId = rawId;
  let currentName = '';
  let ecosystem: DeviceGroupSummary['ecosystem'] = 'local';
  let externalId = '';
  let currentMemberIds: number[] = [];
  let currentAlexaEntityIds: string[] = [];

  if (storedRow) {
    currentName = String(storedRow.name || '').trim();
    ecosystem = (storedRow.ecosystem as DeviceGroupSummary['ecosystem']) || 'local';
    externalId = String(storedRow.external_id || '');
    currentMemberIds = parseJsonNumberArray(storedRow.member_ids_json);
    currentAlexaEntityIds = parseJsonStringArray(storedRow.alexa_entity_ids_json);
  } else if (rawId.startsWith('room:')) {
    const key = rawId.slice(5).toLocaleLowerCase();
    const members = allDevs.filter(
      (d) => d.room.toLocaleLowerCase() === key || d.groups.some((g) => g.toLocaleLowerCase() === key)
    );
    if (members.length === 0) {
      res.status(404).json({ error: 'Groupe introuvable.' });
      return;
    }
    currentName =
      members.find((m) => m.room.toLocaleLowerCase() === key)?.room ||
      members.flatMap((m) => m.groups).find((g) => g.toLocaleLowerCase() === key) ||
      key;
    currentMemberIds = members.map((m) => m.id);
    currentAlexaEntityIds = members.filter((m) => m.brand === 'alexa' && m.externalId).map((m) => m.externalId);
    groupId = `local:${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  } else {
    res.status(404).json({ error: 'Groupe introuvable.' });
    return;
  }

  const nextName =
    typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim().slice(0, 60)
      : currentName;

  let nextMemberIds = [...currentMemberIds];
  if (Array.isArray(req.body?.memberIds)) {
    nextMemberIds = Array.from(
      new Set(
        req.body.memberIds
          .map((n: unknown) => Number(n))
          .filter((n: number) => Number.isInteger(n) && validDeviceIds.has(n))
      )
    ) as number[];
  } else {
    if (Array.isArray(req.body?.addMemberIds)) {
      for (const raw of req.body.addMemberIds) {
        const idNum = Number(raw);
        if (Number.isInteger(idNum) && validDeviceIds.has(idNum) && !nextMemberIds.includes(idNum)) {
          nextMemberIds.push(idNum);
        }
      }
    }
    if (Array.isArray(req.body?.removeMemberIds)) {
      const toRemove = new Set(
        req.body.removeMemberIds.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n))
      );
      nextMemberIds = nextMemberIds.filter((idNum) => !toRemove.has(idNum));
    }
  }

  const nextMemberDevices = allDevs.filter((d) => nextMemberIds.includes(d.id));
  const nextAlexaEntityIds = Array.from(
    new Set([
      ...currentAlexaEntityIds.filter((eid) =>
        nextMemberDevices.some((d) => d.externalId === eid)
      ),
      ...nextMemberDevices.filter((d) => d.brand === 'alexa' && d.externalId).map((d) => d.externalId),
    ])
  );
  const nextTapoDeviceIds = nextMemberDevices
    .filter((d) => (d.brand === 'tapo' || d.brand === 'tplink') && d.externalId)
    .map((d) => d.externalId);

  const syncResults: Array<{ ecosystem: 'alexa' | 'tapo'; synced: boolean; detail: string }> = [];
  if (ecosystem === 'alexa' && externalId && isAlexaConfigured()) {
    const alexaRes = await updateAlexaSmarthomeGroup(externalId, nextName, nextAlexaEntityIds);
    syncResults.push({ ecosystem: 'alexa', synced: alexaRes.synced, detail: alexaRes.detail });
  }
  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;
  if (ecosystem === 'tapo' && externalId && cfg?.tapo_email && cfg?.tapo_password) {
    const tapoRes = await trySyncTapoCloudGroup({
      email: cfg.tapo_email,
      password: cfg.tapo_password,
      action: 'update',
      groupId: externalId,
      name: nextName,
      deviceIds: nextTapoDeviceIds,
    });
    syncResults.push({ ecosystem: 'tapo', synced: tapoRes.synced, detail: tapoRes.detail });
  }

  const hasSyncConfigPatch = Object.prototype.hasOwnProperty.call(req.body || {}, 'syncConfig');
  const existingSyncConfig = storedRow ? parseGroupSyncConfig(storedRow.sync_config_json) : null;
  const nextSyncConfig = hasSyncConfigPatch ? sanitizeGroupSyncConfig(req.body?.syncConfig) : existingSyncConfig;
  const applyNow = Boolean(req.body?.applyNow);

  if (storedRow) {
    db.prepare(`
      UPDATE device_groups
      SET name = ?, member_ids_json = ?, alexa_entity_ids_json = ?, sync_config_json = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      nextName,
      JSON.stringify(nextMemberIds),
      JSON.stringify(nextAlexaEntityIds),
      JSON.stringify(nextSyncConfig || {}),
      groupId
    );
  } else {
    db.prepare(`
      INSERT INTO device_groups (id, external_id, name, ecosystem, member_ids_json, alexa_entity_ids_json, sync_config_json, updated_at)
      VALUES (?, ?, ?, 'local', ?, ?, ?, datetime('now'))
    `).run(
      groupId,
      '',
      nextName,
      JSON.stringify(nextMemberIds),
      JSON.stringify(nextAlexaEntityIds),
      JSON.stringify(nextSyncConfig || {})
    );
  }

  // Update member devices' groups_json & room (if renamed from a virtual room group)
  const oldLower = currentName.toLocaleLowerCase();
  const newLower = nextName.toLocaleLowerCase();
  const touchedIds = new Set([...currentMemberIds, ...nextMemberIds]);
  for (const devId of touchedIds) {
    const dev = allDevs.find((d) => d.id === devId);
    if (!dev) continue;
    const isNowMember = nextMemberIds.includes(devId);
    let nextGroups = dev.groups.filter((g) => g.toLocaleLowerCase() !== oldLower);
    if (isNowMember && !nextGroups.some((g) => g.toLocaleLowerCase() === newLower)) {
      nextGroups = [...nextGroups, nextName];
    }
    const nextRoom =
      !isNowMember && dev.room.trim().toLocaleLowerCase() === oldLower
        ? ''
        : !storedRow && isNowMember && dev.room.trim().toLocaleLowerCase() === oldLower && oldLower !== newLower
          ? nextName
          : dev.room;

    if (
      nextRoom !== dev.room ||
      JSON.stringify(nextGroups) !== JSON.stringify(dev.groups)
    ) {
      db.prepare("UPDATE devices SET room = ?, groups_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        nextRoom,
        JSON.stringify(nextGroups),
        devId
      );
      const updatedDev = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(devId) as Record<string, unknown>);
      broadcastEvent('device:updated', updatedDev);
    }
  }

  let groups = buildDeviceGroupsSummary();
  let updatedGroup = groups.find((g) => g.id === groupId) || null;
  if (applyNow && updatedGroup && nextSyncConfig) {
    const patchBody: { isOn?: boolean; brightness?: number; colorTemp?: number; colorHex?: string } = {};
    if (typeof nextSyncConfig.brightness === 'number') patchBody.brightness = nextSyncConfig.brightness;
    if (nextSyncConfig.colorMode === 'temp' && typeof nextSyncConfig.colorTemp === 'number') patchBody.colorTemp = nextSyncConfig.colorTemp;
    if (nextSyncConfig.colorMode === 'color' && nextSyncConfig.colorHex) patchBody.colorHex = nextSyncConfig.colorHex;
    if (Object.keys(patchBody).length > 0) {
      await executeDeviceGroupControl(updatedGroup, { isOn: true, ...patchBody }).catch(() => {});
      groups = buildDeviceGroupsSummary();
      updatedGroup = groups.find((g) => g.id === groupId) || null;
    }
  }

  broadcastEvent('groups:updated', groups);
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Groupe « ${nextName} » mis à jour (${nextMemberIds.length} appareil(s)).`
  );
  res.json({ group: updatedGroup, groups, syncResults });
});

app.delete('/api/device-groups/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const rawId = decodeURIComponent(String(req.params.id || '')).trim();
  if (!rawId) {
    res.status(400).json({ error: 'Identifiant de groupe invalide.' });
    return;
  }

  const storedRow = db.prepare('SELECT * FROM device_groups WHERE id = ?').get(rawId) as Record<string, unknown> | undefined;
  const syncResults: Array<{ ecosystem: 'alexa' | 'tapo'; synced: boolean; detail: string }> = [];
  let deletedName = '';

  if (storedRow) {
    deletedName = String(storedRow.name || '').trim();
    const ecosystem = String(storedRow.ecosystem || 'local');
    const externalId = String(storedRow.external_id || '');
    if (ecosystem === 'alexa' && externalId && isAlexaConfigured()) {
      const alexaRes = await deleteAlexaSmarthomeGroup(externalId);
      syncResults.push({ ecosystem: 'alexa', synced: alexaRes.synced, detail: alexaRes.detail });
    }
    const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
      tapo_email: string;
      tapo_password: string;
    } | undefined;
    if (ecosystem === 'tapo' && externalId && cfg?.tapo_email && cfg?.tapo_password) {
      const tapoRes = await trySyncTapoCloudGroup({
        email: cfg.tapo_email,
        password: cfg.tapo_password,
        action: 'delete',
        groupId: externalId,
        name: deletedName,
        deviceIds: [],
      });
      syncResults.push({ ecosystem: 'tapo', synced: tapoRes.synced, detail: tapoRes.detail });
    }
    db.prepare('DELETE FROM device_groups WHERE id = ?').run(rawId);
  } else if (rawId.startsWith('room:')) {
    deletedName = rawId.slice(5).trim();
  } else {
    res.status(404).json({ error: 'Groupe introuvable.' });
    return;
  }

  if (deletedName) {
    const targetLower = deletedName.toLocaleLowerCase();
    for (const dev of getAllDevices()) {
      const hasGroup = dev.groups.some((g) => g.trim().toLocaleLowerCase() === targetLower);
      const matchesRoom = dev.room.trim().toLocaleLowerCase() === targetLower;
      if (hasGroup || matchesRoom) {
        const nextGroups = dev.groups.filter((g) => g.trim().toLocaleLowerCase() !== targetLower);
        const nextRoom = matchesRoom ? '' : dev.room;
        db.prepare("UPDATE devices SET room = ?, groups_json = ?, updated_at = datetime('now') WHERE id = ?").run(
          nextRoom,
          JSON.stringify(nextGroups),
          dev.id
        );
        const updatedDev = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(dev.id) as Record<string, unknown>);
        broadcastEvent('device:updated', updatedDev);
      }
    }
  }

  const groups = buildDeviceGroupsSummary();
  broadcastEvent('groups:updated', groups);
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Groupe « ${deletedName || rawId} » supprimé.`
  );
  res.json({ ok: true, groups, syncResults });
});

app.post('/api/device-groups/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;
  const haCfg = db.prepare('SELECT base_url, access_token FROM home_assistant_config WHERE id = 1').get() as {
    base_url: string;
    access_token: string;
  } | undefined;

  const syncedEcosystems: string[] = [];
  const notes: string[] = [];
  let tapoCount = 0;
  let alexaCount = 0;
  let alexaGroupsCount = 0;
  let haGroupsCount = 0;

  // 1. Sync TP-Link Tapo Cloud devices, rooms, and groups
  if (cfg?.tapo_email && cfg?.tapo_password) {
    try {
      const tapoRes = await syncTapoCloudDevices(cfg.tapo_email, cfg.tapo_password);
      upsertDiscoveredHardware(tapoRes.devices);
      tapoCount = tapoRes.devices.length;
      if (tapoRes.groups.length > 0) {
        const dbDevs = db.prepare('SELECT id, external_id FROM devices').all() as Array<{ id: number; external_id: string }>;
        upsertSyncedDeviceGroups(
          'tapo',
          tapoRes.groups.map((g) => ({
            externalId: g.groupId,
            name: g.name,
            memberIds: g.deviceIds
              .map((extId) => dbDevs.find((d) => d.external_id === extId)?.id)
              .filter((id): id is number => typeof id === 'number'),
          }))
        );
      }
      db.prepare("UPDATE integrations_config SET last_tapo_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = 1").run();
      syncedEcosystems.push('Tapo');
    } catch (err) {
      notes.push(`Tapo : ${err instanceof Error ? err.message : 'erreur de synchronisation'}`);
    }
  }

  // 2. Sync Amazon Alexa Smart Home devices, groups, and routines
  if (isAlexaConfigured()) {
    try {
      const [smartDevices, alexaGroups] = await Promise.all([
        getAlexaSmarthomeDevices(),
        getAlexaSmarthomeGroups().catch(() => []),
      ]);
      alexaCount = smartDevices.length;
      alexaGroupsCount = alexaGroups.length;
      const existingRows = db.prepare('SELECT id, name, room, external_id FROM devices').all() as Array<{
        id: number;
        name: string;
        room: string;
        external_id: string;
      }>;
      for (const sd of smartDevices) {
        if (!sd.enabled) continue;
        const mappedCat: DeviceCategory = sd.category === 'bulb' ? 'bulb' : 'plug';
        const normSd = normalizeSmarthomeName(sd.name);
        const match = existingRows.find(
          (r) =>
            (r.external_id && (r.external_id === sd.entityId || r.external_id === sd.applianceId)) ||
            normalizeSmarthomeName(r.name) === normSd ||
            (normSd && normalizeSmarthomeName(stripDeviceModelSuffix(r.name)) === normSd)
        );
        const syncedRoom = sd.groups[0] || 'Alexa Smart Home';
        const groupsJson = JSON.stringify(sd.groups);
        if (match) {
          const nextRoom = GENERIC_ROOMS.has(match.room) && sd.groups[0] ? sd.groups[0] : match.room;
          db.prepare(`
            UPDATE devices
            SET is_on = COALESCE(?, is_on),
                brightness = COALESCE(?, brightness),
                color_temp = COALESCE(?, color_temp),
                color_hex = COALESCE(?, color_hex),
                hue = COALESCE(?, hue),
                saturation = COALESCE(?, saturation),
                room = ?,
                groups_json = CASE WHEN ? != '[]' THEN ? ELSE groups_json END,
                status = ?,
                external_id = CASE WHEN external_id = '' THEN ? ELSE external_id END,
                updated_at = datetime('now')
            WHERE id = ?
          `).run(
            typeof sd.isOn === 'boolean' ? (sd.isOn ? 1 : 0) : null,
            typeof sd.brightness === 'number' ? sd.brightness : null,
            typeof sd.colorTemp === 'number' ? sd.colorTemp : null,
            sd.colorHex || null,
            typeof sd.hue === 'number' ? sd.hue : null,
            typeof sd.saturation === 'number' ? sd.saturation : null,
            nextRoom,
            groupsJson,
            groupsJson,
            sd.online ? 'online' : 'offline',
            sd.entityId,
            match.id
          );
        } else {
          db.prepare(`
            INSERT INTO devices (
              name, brand, category, room, ip_address, mac_address, status, is_on, power_watts,
              brightness, color_temp, color_hex, hue, saturation, groups_json, signal_dbm, wifi_band, source, external_id, model
            ) VALUES (?, 'alexa', ?, ?, 'Alexa Cloud', 'ALEXA-CLOUD', ?, ?, ?, ?, ?, ?, ?, ?, ?, -42, 'Cloud Alexa', 'manual', ?, ?)
          `).run(
            sd.name.slice(0, 80),
            mappedCat,
            syncedRoom.slice(0, 50),
            sd.online ? 'online' : 'offline',
            sd.isOn ? 1 : 0,
            sd.isOn ? (mappedCat === 'bulb' ? 7.5 : 18.0) : 0.3,
            sd.brightness ?? 100,
            sd.colorTemp ?? 4000,
            sd.colorHex || '',
            sd.hue,
            sd.saturation,
            groupsJson,
            sd.entityId,
            (sd.model || sd.manufacturer || 'Alexa Smart Home').slice(0, 60)
          );
        }
      }

      const refreshedRows = db.prepare('SELECT id, name, external_id FROM devices').all() as Array<{
        id: number;
        name: string;
        external_id: string;
      }>;
      const smartByAnyId = new Map<string, typeof smartDevices[number]>();
      for (const sd of smartDevices) {
        smartByAnyId.set(sd.entityId, sd);
        smartByAnyId.set(sd.applianceId, sd);
        smartByAnyId.set(sd.endpointId, sd);
      }
      upsertSyncedDeviceGroups(
        'alexa',
        alexaGroups.map((g) => {
          const memberIds: number[] = [];
          const entityIds: string[] = [];
          for (const mId of g.memberIds) {
            const sd = smartByAnyId.get(mId);
            if (sd?.entityId && !entityIds.includes(sd.entityId)) entityIds.push(sd.entityId);
            const normSd = sd ? normalizeSmarthomeName(sd.name) : '';
            const row = refreshedRows.find(
              (r) =>
                r.external_id === mId ||
                (sd && (
                  r.external_id === sd.entityId ||
                  normalizeSmarthomeName(r.name) === normSd ||
                  (normSd && normalizeSmarthomeName(stripDeviceModelSuffix(r.name)) === normSd)
                ))
            );
            if (row && !memberIds.includes(row.id)) memberIds.push(row.id);
          }
          return { externalId: g.groupId, name: g.name, memberIds, alexaEntityIds: entityIds };
        })
      );

      // Sync real Alexa account routines
      try {
        const accountRoutines = await getAlexaAccountRoutines();
        for (const ar of accountRoutines) {
          const existingRoutine = db
            .prepare("SELECT id FROM alexa_routines WHERE source = 'alexa' AND external_id = ?")
            .get(ar.automationId) as { id: number } | undefined;
          if (existingRoutine) {
            db.prepare('UPDATE alexa_routines SET name = ?, trigger_phrase = ?, enabled = ? WHERE id = ?')
              .run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, existingRoutine.id);
          } else {
            db.prepare(`
              INSERT INTO alexa_routines (name, trigger_phrase, echo_device, actions_summary, enabled, source, external_id)
              VALUES (?, ?, 'Compte Amazon Alexa', 'Routine synchronisée depuis votre compte Alexa', ?, 'alexa', ?)
            `).run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, ar.automationId);
          }
        }
      } catch {
        // Optional routine sync
      }

      syncedEcosystems.push('Alexa');
    } catch (err) {
      notes.push(`Alexa : ${err instanceof Error ? err.message : 'erreur de synchronisation'}`);
    }
  }

  // 3. Optional Home Assistant group.* entities
  if (haCfg?.base_url && haCfg?.access_token) {
    try {
      const haRes = await fetch(`${haCfg.base_url}/api/states`, {
        headers: { Authorization: `Bearer ${haCfg.access_token}` },
        signal: AbortSignal.timeout(7000),
      });
      if (haRes.ok) {
        const states = await haRes.json() as Array<{ entity_id?: string; attributes?: { friendly_name?: string; entity_id?: unknown } }>;
        const haGroups = states.filter((s) => typeof s.entity_id === 'string' && s.entity_id.startsWith('group.'));
        haGroupsCount = haGroups.length;
        if (haGroups.length > 0) {
          const allDevs = getAllDevices();
          upsertSyncedDeviceGroups(
            'home_assistant',
            haGroups.map((hg) => {
              const friendly = hg.attributes?.friendly_name || String(hg.entity_id).replace(/^group\./, '');
              const memberNames = Array.isArray(hg.attributes?.entity_id)
                ? (hg.attributes.entity_id as string[]).map((e) => e.replace(/^[^.]+\./, '').replace(/_/g, ' ').toLowerCase())
                : [];
              const memberIds = allDevs
                .filter((d) => memberNames.some((mn) => d.name.toLowerCase().includes(mn)))
                .map((d) => d.id);
              return { externalId: String(hg.entity_id), name: friendly, memberIds };
            })
          );
          syncedEcosystems.push('Home Assistant');
        }
      }
    } catch (err) {
      notes.push(`Home Assistant : ${err instanceof Error ? err.message : 'erreur'}`);
    }
  }

  const groups = buildDeviceGroupsSummary();
  broadcastEvent('devices:reload', { groupsSynced: groups.length });
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Synchronisation des groupes & comptes (${syncedEcosystems.join(', ') || 'Local'}) : ${groups.length} groupe(s) disponible(s).`
  );
  res.json({
    ok: true,
    groups,
    syncedEcosystems,
    tapoCount,
    alexaCount,
    alexaGroupsCount,
    haGroupsCount,
    notes,
  });
});

async function executeDeviceGroupControl(
  targetGroup: DeviceGroupSummary,
  body: {
    isOn?: boolean;
    brightness?: number;
    colorTemp?: number;
    colorHex?: string;
    hue?: number;
    saturation?: number;
  }
): Promise<{ controlledCount: number; failedCount: number; errors: string[] }> {
  const hasBrightness = typeof body.brightness === 'number' && Number.isFinite(body.brightness);
  const hasColorTemp = typeof body.colorTemp === 'number' && Number.isFinite(body.colorTemp);
  const colorPatch = resolveColorHsv({
    colorHex: typeof body.colorHex === 'string' ? body.colorHex : undefined,
    hue: typeof body.hue === 'number' ? body.hue : undefined,
    saturation: typeof body.saturation === 'number' ? body.saturation : undefined,
  });

  const patch: AlexaCommandPatch = {
    isOn: typeof body.isOn === 'boolean' ? body.isOn : undefined,
    brightness: hasBrightness ? Math.max(1, Math.min(100, Math.round(body.brightness!))) : undefined,
    colorTemp: hasColorTemp ? Math.max(2200, Math.min(6500, Math.round(body.colorTemp!))) : undefined,
    colorHex: colorPatch?.hex,
    hue: colorPatch?.hue,
    saturation: colorPatch?.saturation,
  };

  if (
    typeof patch.isOn !== 'boolean' &&
    typeof patch.brightness !== 'number' &&
    typeof patch.colorTemp !== 'number' &&
    !colorPatch
  ) {
    throw new Error('Aucune commande de groupe fournie.');
  }

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  const memberDevices = targetGroup.deviceIds
    .map((id) => db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown> | undefined)
    .filter((r): r is Record<string, unknown> => Boolean(r))
    .filter((r) => ['bulb', 'plug'].includes(String(r.category)) || r.brand === 'alexa');

  const fallbackAlexaEntityIds = Array.from(
    new Set([
      ...targetGroup.alexaEntityIds,
      ...memberDevices
        .filter((r) => r.brand === 'alexa' && typeof r.external_id === 'string' && r.external_id.trim())
        .map((r) => String(r.external_id).trim()),
    ])
  );

  let controlledCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  // Native Alexa Group control if this group came from Alexa (with member APPLIANCE fallback)
  let alexaGroupHandled = false;
  let alexaGroupError = '';
  if (targetGroup.ecosystem === 'alexa' && targetGroup.externalId && isAlexaConfigured()) {
    try {
      const groupRes = await controlAlexaSmarthomeGroup(targetGroup.externalId, patch, fallbackAlexaEntityIds, targetGroup.name);
      alexaGroupHandled = true;
      controlledCount += Math.max(1, groupRes.controlledCount || targetGroup.alexaEntityIds.length);
    } catch (err) {
      alexaGroupError = `Alexa groupe : ${err instanceof Error ? err.message : 'échec'}`;
    }
  }

  await Promise.all(
    memberDevices.map(async (row) => {
      const devBrand = row.brand as DeviceBrand;
      const devCategory = row.category as DeviceCategory;
      const skipPhysical = alexaGroupHandled && devBrand === 'alexa';

      let ok = skipPhysical;
      if (!skipPhysical) {
        const devPatch: typeof patch = {
          isOn: patch.isOn,
          brightness: devCategory === 'bulb' ? patch.brightness : undefined,
          colorTemp: devCategory === 'bulb' ? patch.colorTemp : undefined,
          colorHex: devCategory === 'bulb' ? patch.colorHex : undefined,
          hue: devCategory === 'bulb' ? patch.hue : undefined,
          saturation: devCategory === 'bulb' ? patch.saturation : undefined,
        };
        if (typeof devPatch.isOn === 'boolean' || devCategory === 'bulb') {
          const ctrl = await controlPhysicalDevice({
            source: (row.source as DeviceSource) || 'manual',
            brand: devBrand,
            category: devCategory,
            ipAddress: String(row.ip_address || ''),
            macAddress: String(row.mac_address || ''),
            externalId: String(row.external_id || ''),
            deviceName: String(row.name || ''),
            model: String(row.model || ''),
            tapoEmail: cfg?.tapo_email || '',
            tapoPassword: cfg?.tapo_password || '',
            skipAlexaFallback: alexaGroupHandled || targetGroup.ecosystem === 'alexa',
            patch: devPatch,
          });
          ok = ctrl.applied;
          if (!ok && alexaGroupHandled && (devCategory === 'bulb' || devCategory === 'plug')) {
            // The parent Alexa group command already succeeded; reflect the group state in DB
            // without surfacing a redundant Tapo Cloud/LAN failure banner.
            ok = true;
          } else if (!ctrl.applied && ctrl.detail) {
            errors.push(`${String(row.name)} : ${ctrl.detail}`);
          }
        }
      }

      if (ok) {
        if (!skipPhysical) controlledCount++;
        const nextIsOn = typeof patch.isOn === 'boolean'
          ? (patch.isOn ? 1 : 0)
          : (hasBrightness || hasColorTemp || Boolean(colorPatch))
            ? 1
            : Number(row.is_on);
        const nextBrightness = devCategory === 'bulb' && typeof patch.brightness === 'number' ? patch.brightness : Number(row.brightness);
        const nextColorTemp = devCategory === 'bulb' && typeof patch.colorTemp === 'number' ? patch.colorTemp : Number(row.color_temp);
        const nextColorHex = devCategory === 'bulb' ? (colorPatch ? colorPatch.hex : hasColorTemp ? '' : String(row.color_hex || '')) : '';
        const nextHue = devCategory === 'bulb' ? (colorPatch ? colorPatch.hue : hasColorTemp ? null : (row.hue === null ? null : Number(row.hue))) : null;
        const nextSat = devCategory === 'bulb' ? (colorPatch ? colorPatch.saturation : hasColorTemp ? null : (row.saturation === null ? null : Number(row.saturation))) : null;

        db.prepare(`
          UPDATE devices
          SET is_on = ?, brightness = ?, color_temp = ?, color_hex = ?, hue = ?, saturation = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(nextIsOn, nextBrightness, nextColorTemp, nextColorHex, nextHue, nextSat, Number(row.id));
        const updated = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(row.id)) as Record<string, unknown>);
        broadcastEvent('device:updated', updated);
      } else if (!skipPhysical) {
        failedCount++;
      }
    })
  );

  if (alexaGroupError && controlledCount === 0) {
    errors.unshift(alexaGroupError);
  }

  return { controlledCount, failedCount, errors };
}

app.post('/api/device-groups/control', requireAuth, async (req: AuthenticatedRequest, res) => {
  const groupId = typeof req.body?.groupId === 'string' ? req.body.groupId.trim() : '';
  const groupName = typeof req.body?.groupName === 'string' ? req.body.groupName.trim() : '';
  const allGroups = buildDeviceGroupsSummary();
  const targetGroup = allGroups.find((g) => (groupId && g.id === groupId) || (groupName && g.name.toLocaleLowerCase() === groupName.toLocaleLowerCase()));

  if (!targetGroup) {
    res.status(404).json({ error: 'Groupe ou pièce introuvable.' });
    return;
  }

  let result: { controlledCount: number; failedCount: number; errors: string[] };
  try {
    result = await executeDeviceGroupControl(targetGroup, {
      isOn: typeof req.body?.isOn === 'boolean' ? req.body.isOn : undefined,
      brightness: typeof req.body?.brightness === 'number' ? req.body.brightness : undefined,
      colorTemp: typeof req.body?.colorTemp === 'number' ? req.body.colorTemp : undefined,
      colorHex: typeof req.body?.colorHex === 'string' ? req.body.colorHex : undefined,
      hue: typeof req.body?.hue === 'number' ? req.body.hue : undefined,
      saturation: typeof req.body?.saturation === 'number' ? req.body.saturation : undefined,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Aucune commande de groupe fournie.' });
    return;
  }

  if (result.controlledCount === 0 && (result.failedCount > 0 || result.errors.length > 0)) {
    res.status(502).json({ error: result.errors[0] || 'Aucun appareil du groupe n’a répondu.' });
    return;
  }

  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Domotique',
    `Commande de groupe « ${targetGroup.name} » appliquée (${result.controlledCount} appareil(s)).`
  );
  res.json({ ok: true, ...result, groups: buildDeviceGroupsSummary() });
});

// ==================== ALEXA ROUTINES ====================
app.get('/api/routines', requireAuth, (_req, res) => {
  const rows = db.prepare('SELECT * FROM alexa_routines ORDER BY id').all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      triggerPhrase: String(r.trigger_phrase),
      echoDevice: String(r.echo_device),
      actionsSummary: String(r.actions_summary),
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      enabled: Boolean(r.enabled),
      source: (String(r.source || 'local') === 'alexa' ? 'alexa' : 'local') as 'local' | 'alexa',
      externalId: String(r.external_id || ''),
    }))
  );
});

app.post('/api/routines/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
  if (!isAlexaConfigured()) {
    res.status(400).json({ error: 'Connectez votre compte Amazon Alexa pour synchroniser ses routines.' });
    return;
  }
  try {
    const accountRoutines = await getAlexaAccountRoutines();
    for (const ar of accountRoutines) {
      const existing = db
        .prepare("SELECT id FROM alexa_routines WHERE source = 'alexa' AND external_id = ?")
        .get(ar.automationId) as { id: number } | undefined;
      if (existing) {
        db.prepare('UPDATE alexa_routines SET name = ?, trigger_phrase = ?, enabled = ? WHERE id = ?')
          .run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, existing.id);
      } else {
        db.prepare(`
          INSERT INTO alexa_routines (name, trigger_phrase, echo_device, actions_summary, enabled, source, external_id)
          VALUES (?, ?, 'Compte Amazon Alexa', 'Routine synchronisée depuis votre compte Alexa', ?, 'alexa', ?)
        `).run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, ar.automationId);
      }
    }
    const rows = db.prepare('SELECT * FROM alexa_routines ORDER BY id').all() as Array<Record<string, unknown>>;
    logActivity(req.user!.username, req.user!.clientPlatform, 'Alexa', `${accountRoutines.length} routine(s) Alexa synchronisée(s).`);
    res.json({
      syncedCount: accountRoutines.length,
      routines: rows.map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        triggerPhrase: String(r.trigger_phrase),
        echoDevice: String(r.echo_device),
        actionsSummary: String(r.actions_summary),
        lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
        enabled: Boolean(r.enabled),
        source: (String(r.source || 'local') === 'alexa' ? 'alexa' : 'local') as 'local' | 'alexa',
        externalId: String(r.external_id || ''),
      })),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Impossible de lire les routines Alexa.' });
  }
});

app.post('/api/routines/:id/run', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const routine = db.prepare('SELECT * FROM alexa_routines WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!routine) {
    res.status(404).json({ error: 'Routine introuvable.' });
    return;
  }

  const routineName = String(routine.name);
  const routineSource = String(routine.source || 'local');
  const routineExtId = String(routine.external_id || '');

  if (routineSource === 'alexa' && routineExtId) {
    try {
      await executeAlexaAccountRoutine(routineExtId);
      db.prepare("UPDATE alexa_routines SET last_run_at = datetime('now') WHERE id = ?").run(id);
      const updatedRoutine = db.prepare('SELECT * FROM alexa_routines WHERE id = ?').get(id) as Record<string, unknown>;
      const routinePayload = {
        id: Number(updatedRoutine.id),
        name: String(updatedRoutine.name),
        triggerPhrase: String(updatedRoutine.trigger_phrase),
        echoDevice: String(updatedRoutine.echo_device),
        actionsSummary: String(updatedRoutine.actions_summary),
        lastRunAt: updatedRoutine.last_run_at ? String(updatedRoutine.last_run_at) : null,
        enabled: Boolean(updatedRoutine.enabled),
        source: 'alexa' as const,
        externalId: routineExtId,
      };
      broadcastEvent('routine:executed', routinePayload);
      logActivity(req.user!.username, req.user!.clientPlatform, 'Alexa', `Routine Alexa « ${routinePayload.name} » déclenchée.`);
      res.json(routinePayload);
      return;
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Impossible d’exécuter la routine Alexa.' });
      return;
    }
  }

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  const targetPatches: Array<{ row: Record<string, unknown>; patch: { isOn?: boolean; brightness?: number } }> = [];
  if (routineName.includes('Cinéma')) {
    const salonBulbs = db.prepare("SELECT * FROM devices WHERE name LIKE '%Salon%' AND category = 'bulb'").all() as Record<string, unknown>[];
    for (const row of salonBulbs) targetPatches.push({ row, patch: { isOn: true, brightness: 20 } });
    const homeCinema = db.prepare("SELECT * FROM devices WHERE name LIKE '%Home Cinéma%'").all() as Record<string, unknown>[];
    for (const row of homeCinema) targetPatches.push({ row, patch: { isOn: true } });
  } else if (routineName.includes('Départ')) {
    const allBulbs = db.prepare("SELECT * FROM devices WHERE category = 'bulb'").all() as Record<string, unknown>[];
    for (const row of allBulbs) targetPatches.push({ row, patch: { isOn: false } });
  } else if (routineName.includes('Nuit')) {
    const salonBulbs = db.prepare("SELECT * FROM devices WHERE room = 'Salon' AND category = 'bulb'").all() as Record<string, unknown>[];
    for (const row of salonBulbs) targetPatches.push({ row, patch: { isOn: false } });
  }

  // Trigger real physical devices where applicable
  await Promise.allSettled(
    targetPatches.map(({ row, patch }) =>
      controlPhysicalDevice({
        source: (row.source as DeviceSource) || 'manual',
        brand: row.brand as DeviceBrand,
        category: row.category as DeviceCategory,
        ipAddress: String(row.ip_address || ''),
        macAddress: String(row.mac_address || ''),
        externalId: String(row.external_id || ''),
        deviceName: String(row.name || ''),
        model: String(row.model || ''),
        tapoEmail: cfg?.tapo_email || '',
        tapoPassword: cfg?.tapo_password || '',
        patch,
      })
    )
  );

  if (isAlexaConfigured() && routine.echo_device) {
    void speakOnAlexaDevice(String(routine.echo_device), `Routine ${routineName} activée`).catch(() => {});
  }

  const runTxn = db.transaction(() => {
    db.prepare("UPDATE alexa_routines SET last_run_at = datetime('now') WHERE id = ?").run(id);
    if (routineName.includes('Cinéma')) {
      db.prepare("UPDATE devices SET is_on = 1, brightness = 20, power_watts = 2.1, updated_at = datetime('now') WHERE name LIKE '%Salon%' AND category = 'bulb'").run();
      db.prepare("UPDATE devices SET is_on = 1, power_watts = 64.2, updated_at = datetime('now') WHERE name LIKE '%Home Cinéma%'").run();
    } else if (routineName.includes('Départ')) {
      db.prepare("UPDATE devices SET is_on = 0, power_watts = 0.3, updated_at = datetime('now') WHERE category = 'bulb'").run();
      db.prepare("UPDATE devices SET motion_enabled = 1, updated_at = datetime('now') WHERE brand = 'camera'").run();
    } else if (routineName.includes('Nuit')) {
      db.prepare("UPDATE devices SET is_on = 0, power_watts = 0.3, updated_at = datetime('now') WHERE room = 'Salon' AND category = 'bulb'").run();
      db.prepare("UPDATE devices SET night_mode = 1, updated_at = datetime('now') WHERE brand = 'camera'").run();
    }
  });
  runTxn();

  const updatedDevices = getAllDevices();
  for (const d of updatedDevices) {
    broadcastEvent('device:updated', d);
  }
  const updatedRoutine = db.prepare('SELECT * FROM alexa_routines WHERE id = ?').get(id) as Record<string, unknown>;
  const routinePayload = {
    id: Number(updatedRoutine.id),
    name: String(updatedRoutine.name),
    triggerPhrase: String(updatedRoutine.trigger_phrase),
    echoDevice: String(updatedRoutine.echo_device),
    actionsSummary: String(updatedRoutine.actions_summary),
    lastRunAt: updatedRoutine.last_run_at ? String(updatedRoutine.last_run_at) : null,
    enabled: Boolean(updatedRoutine.enabled),
    source: 'local' as const,
    externalId: '',
  };
  broadcastEvent('routine:executed', routinePayload);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Alexa', `Routine Alexa « ${routinePayload.name} » déclenchée.`);
  res.json(routinePayload);
});

// ==================== SMART ACTIONS (SHORTCUTS & AUTOMATIONS) ====================
function getAllSmartActions(): SmartAction[] {
  const devices = getAllDevices();
  const groups = buildDeviceGroupsSummary();
  const rows = db
    .prepare('SELECT * FROM smart_actions ORDER BY kind DESC, updated_at DESC, id DESC')
    .all() as Array<Record<string, unknown>>;
  const shortcutIds = new Set(rows.filter((r) => String(r.kind) === 'shortcut').map((r) => Number(r.id)));
  return rows.map((row) => mapSmartActionRow(row, devices, groups, shortcutIds));
}

function getSmartActionById(id: number): SmartAction | null {
  const row = db.prepare('SELECT * FROM smart_actions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const devices = getAllDevices();
  const groups = buildDeviceGroupsSummary();
  const shortcutRows = db.prepare("SELECT id FROM smart_actions WHERE kind = 'shortcut'").all() as Array<{ id: number }>;
  return mapSmartActionRow(row, devices, groups, new Set(shortcutRows.map((r) => Number(r.id))));
}

function recordSmartActionLog(
  smartActionId: number | null,
  actionName: string,
  actionKind: 'shortcut' | 'automation',
  triggerSource: 'manual' | 'schedule' | 'voice' | 'device' | 'api',
  actor: string,
  status: 'ok' | 'partial' | 'error',
  summary: string
): void {
  db.prepare(`
    INSERT INTO smart_action_logs (smart_action_id, action_name, action_kind, trigger_source, actor, status, summary)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(smartActionId, actionName.slice(0, 80), actionKind, triggerSource, actor.slice(0, 60), status, summary.slice(0, 400));
  db.prepare(`
    DELETE FROM smart_action_logs
    WHERE id NOT IN (SELECT id FROM smart_action_logs ORDER BY id DESC LIMIT 200)
  `).run();
}

async function syncSmartActionToEcosystems(
  action: SmartAction,
  op: 'create' | 'update' | 'delete' | 'toggle'
): Promise<{
  syncStatus: SmartActionSyncStatusMap;
  externalAlexaId: string;
  externalTapoId: string;
}> {
  const nowIso = new Date().toISOString();
  const devices = getAllDevices();
  const groups = buildDeviceGroupsSummary();
  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  let externalAlexaId = action.externalAlexaId;
  let externalTapoId = action.externalTapoId;
  const syncStatus: SmartActionSyncStatusMap = { ...action.syncStatus };

  // 1. Amazon Alexa routine sync
  if (action.syncTargets.alexa) {
    if (op === 'delete') {
      if (externalAlexaId) {
        const res = await deleteAlexaRoutine(externalAlexaId);
        syncStatus.alexa = { status: res.status, detail: res.detail, syncedAt: nowIso };
      }
    } else {
      const voiceTrigger = action.triggers.find((t) => t.type === 'voice');
      const timeTrigger = action.triggers.find((t) => t.type === 'time');
      const translated = buildAlexaTextCommandsForAction(action.actions, devices, groups);
      const res = await createOrUpdateAlexaRoutine({
        automationId: externalAlexaId || undefined,
        name: action.name,
        enabled: action.enabled,
        triggerPhrase: voiceTrigger?.type === 'voice' ? voiceTrigger.phrase : action.name,
        timeTrigger: timeTrigger?.type === 'time' ? { time: timeTrigger.time, days: timeTrigger.days } : undefined,
        speakMessage: translated.speakMessage,
        textCommands: translated.commands,
        echoName: translated.echoDevice,
      });
      if (res.automationId) externalAlexaId = res.automationId;
      syncStatus.alexa = {
        status: res.status,
        detail: res.detail,
        externalId: res.automationId || externalAlexaId || undefined,
        syncedAt: nowIso,
      };
    }
  } else {
    delete syncStatus.alexa;
  }

  // 2. TP-Link Tapo & Kasa cloud sync (best-effort)
  const wantsTapoOrTpLink = action.syncTargets.tapo || action.syncTargets.tplink;
  if (wantsTapoOrTpLink) {
    if (op === 'delete') {
      if (externalTapoId) {
        await trySyncTapoCloudSmartAction({
          email: cfg?.tapo_email || '',
          password: cfg?.tapo_password || '',
          action: 'delete',
          externalId: externalTapoId,
          name: action.name,
          kind: action.kind,
          enabled: action.enabled,
        });
      }
    } else {
      const tapoRes = await trySyncTapoCloudSmartAction({
        email: cfg?.tapo_email || '',
        password: cfg?.tapo_password || '',
        action: externalTapoId ? (op === 'toggle' ? 'toggle' : 'update') : 'create',
        externalId: externalTapoId || undefined,
        name: action.name,
        kind: action.kind,
        enabled: action.enabled,
        triggers: action.triggers,
        actions: action.actions,
      });
      if (tapoRes.externalId) externalTapoId = tapoRes.externalId;
      const entry = {
        status: tapoRes.status,
        detail: tapoRes.detail,
        externalId: tapoRes.externalId || externalTapoId || undefined,
        syncedAt: nowIso,
      };
      if (action.syncTargets.tapo) syncStatus.tapo = entry;
      else delete syncStatus.tapo;
      if (action.syncTargets.tplink) {
        syncStatus.tplink = {
          ...entry,
          detail:
            tapoRes.status === 'synced'
              ? 'Synchronisé avec votre compte TP-Link.'
              : tapoRes.status === 'not_connected'
                ? 'Compte TP-Link non connecté.'
                : 'Exécuté en direct sur vos appareils TP-Link / Kasa via SysNest (création distante non exposée par TP-Link Cloud).',
        };
      } else {
        delete syncStatus.tplink;
      }
    }
  } else {
    delete syncStatus.tapo;
    delete syncStatus.tplink;
  }

  return { syncStatus, externalAlexaId, externalTapoId };
}

async function executeSmartActionSteps(
  steps: SmartActionStep[],
  visitedShortcuts: Set<number>,
  actor: string
): Promise<{ succeeded: number; failed: number; notes: string[] }> {
  let succeeded = 0;
  let failed = 0;
  const notes: string[] = [];
  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;

  for (const step of steps) {
    try {
      if (step.type === 'delay') {
        const waitMs = Math.min(30_000, Math.max(100, step.seconds * 1000));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        notes.push(`Pause ${Math.round(waitMs / 1000)} s`);
        succeeded++;
      } else if (step.type === 'device') {
        const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(step.deviceId) as Record<string, unknown> | undefined;
        if (!row) {
          failed++;
          notes.push(`Appareil introuvable (${step.deviceName || `#${step.deviceId}`})`);
          continue;
        }
        const dev = mapDeviceRow(row);
        const nextIsOn =
          step.power === 'toggle'
            ? !dev.isOn
            : step.power === 'on'
              ? true
              : step.power === 'off'
                ? false
                : undefined;
        const patch: {
          isOn?: boolean;
          brightness?: number;
          colorTemp?: number;
          colorHex?: string;
        } = {};
        if (nextIsOn !== undefined) patch.isOn = nextIsOn;
        if (typeof step.brightness === 'number') patch.brightness = step.brightness;
        if (typeof step.colorTemp === 'number') patch.colorTemp = step.colorTemp;
        if (typeof step.colorHex === 'string' && step.colorHex) patch.colorHex = step.colorHex;

        const isCamera = dev.brand === 'camera' || dev.category === 'camera';
        if (isCamera && typeof step.privacyMode === 'boolean') {
          await controlCameraPrivacyMode({
            ipAddress: dev.ipAddress,
            macAddress: dev.macAddress,
            externalId: dev.externalId,
            deviceName: dev.name,
            model: dev.model,
            authUser: String(row.auth_user || ''),
            authPass: String(row.auth_pass || ''),
            tapoEmail: cfg?.tapo_email || '',
            tapoPassword: cfg?.tapo_password || '',
            privacyMode: step.privacyMode,
          });
          db.prepare("UPDATE devices SET privacy_mode = ?, updated_at = datetime('now') WHERE id = ?")
            .run(step.privacyMode ? 1 : 0, dev.id);
        } else if (isCamera && (typeof step.motionEnabled === 'boolean' || typeof step.nightMode === 'boolean')) {
          db.prepare(`
            UPDATE devices
            SET motion_enabled = COALESCE(?, motion_enabled),
                night_mode = COALESCE(?, night_mode),
                updated_at = datetime('now')
            WHERE id = ?
          `).run(
            typeof step.motionEnabled === 'boolean' ? (step.motionEnabled ? 1 : 0) : null,
            typeof step.nightMode === 'boolean' ? (step.nightMode ? 1 : 0) : null,
            dev.id
          );
        } else if (Object.keys(patch).length > 0) {
          const resolvedColor = resolveColorHsv({ colorHex: patch.colorHex });
          if (dev.brand === 'alexa' && dev.externalId && isAlexaConfigured()) {
            await controlAlexaSmarthomeDevice(dev.externalId, patch, dev.name);
          } else {
            await controlPhysicalDevice({
              source: dev.source,
              brand: dev.brand,
              category: dev.category,
              ipAddress: dev.ipAddress,
              macAddress: dev.macAddress,
              externalId: dev.externalId,
              deviceName: dev.name,
              model: dev.model,
              tapoEmail: cfg?.tapo_email || '',
              tapoPassword: cfg?.tapo_password || '',
              patch,
            });
          }
          const finalIsOn = patch.isOn ?? (patch.brightness !== undefined || patch.colorTemp !== undefined || patch.colorHex ? true : dev.isOn);
          db.prepare(`
            UPDATE devices
            SET is_on = ?,
                brightness = COALESCE(?, brightness),
                color_temp = COALESCE(?, color_temp),
                color_hex = CASE WHEN ? != '' THEN ? ELSE color_hex END,
                hue = COALESCE(?, hue),
                saturation = COALESCE(?, saturation),
                updated_at = datetime('now')
            WHERE id = ?
          `).run(
            finalIsOn ? 1 : 0,
            typeof patch.brightness === 'number' ? patch.brightness : null,
            typeof patch.colorTemp === 'number' ? patch.colorTemp : null,
            resolvedColor?.hex || '',
            resolvedColor?.hex || '',
            resolvedColor ? resolvedColor.hue : null,
            resolvedColor ? resolvedColor.saturation : null,
            dev.id
          );
        }
        const updatedDev = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(dev.id) as Record<string, unknown>);
        broadcastEvent('device:updated', updatedDev);
        notes.push(`${dev.name} : ${step.privacyMode !== undefined ? (step.privacyMode ? 'privé ON' : 'privé OFF') : (nextIsOn !== undefined ? (nextIsOn ? 'allumé' : 'éteint') : 'réglé')}`);
        succeeded++;
      } else if (step.type === 'group') {
        const groups = buildDeviceGroupsSummary();
        const grp = groups.find((g) => g.id === step.groupId);
        if (!grp) {
          failed++;
          notes.push(`Groupe introuvable (${step.groupName || step.groupId})`);
          continue;
        }
        const patch: { isOn?: boolean; brightness?: number; colorHex?: string } = {};
        if (step.power === 'on') patch.isOn = true;
        else if (step.power === 'off') patch.isOn = false;
        if (typeof step.brightness === 'number') patch.brightness = step.brightness;
        if (step.colorHex) patch.colorHex = step.colorHex;

        if (grp.ecosystem === 'alexa' && grp.externalId && isAlexaConfigured()) {
          await controlAlexaSmarthomeGroup(grp.externalId, patch, grp.alexaEntityIds, grp.name);
        }
        for (const memberId of grp.deviceIds) {
          const row = db.prepare('SELECT * FROM devices WHERE id = ?').get(memberId) as Record<string, unknown> | undefined;
          if (!row) continue;
          const m = mapDeviceRow(row);
          if (m.brand === 'camera') continue;
          if (grp.ecosystem !== 'alexa' || !grp.externalId) {
            await controlPhysicalDevice({
              source: m.source,
              brand: m.brand,
              category: m.category,
              ipAddress: m.ipAddress,
              macAddress: m.macAddress,
              externalId: m.externalId,
              deviceName: m.name,
              model: m.model,
              tapoEmail: cfg?.tapo_email || '',
              tapoPassword: cfg?.tapo_password || '',
              patch,
            }).catch(() => {});
          }
          if (typeof patch.isOn === 'boolean' || typeof patch.brightness === 'number') {
            db.prepare(`
              UPDATE devices
              SET is_on = COALESCE(?, is_on),
                  brightness = COALESCE(?, brightness),
                  updated_at = datetime('now')
              WHERE id = ?
            `).run(
              typeof patch.isOn === 'boolean' ? (patch.isOn ? 1 : 0) : null,
              typeof patch.brightness === 'number' ? patch.brightness : null,
              memberId
            );
            const updatedMember = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(memberId) as Record<string, unknown>);
            broadcastEvent('device:updated', updatedMember);
          }
        }
        notes.push(`Groupe ${grp.name} : ${step.power === 'off' ? 'éteint' : 'allumé'}`);
        succeeded++;
      } else if (step.type === 'alexa_speak') {
        if (!isAlexaConfigured()) {
          failed++;
          notes.push('Alexa non connecté pour l’annonce vocale');
          continue;
        }
        await speakOnAlexaDevice(step.echoDevice, step.message);
        notes.push(`Annonce Alexa envoyée`);
        succeeded++;
      } else if (step.type === 'alexa_routine') {
        let extId = step.externalId || '';
        if (!extId && step.routineId) {
          const r = db.prepare('SELECT external_id FROM alexa_routines WHERE id = ?').get(step.routineId) as { external_id?: string } | undefined;
          extId = String(r?.external_id || '');
        }
        if (!extId) {
          failed++;
          notes.push(`Routine Alexa introuvable (${step.routineName || 'sans ID'})`);
          continue;
        }
        await executeAlexaAccountRoutine(extId);
        notes.push(`Routine Alexa « ${step.routineName || extId} » lancée`);
        succeeded++;
      } else if (step.type === 'shortcut') {
        if (visitedShortcuts.has(step.shortcutId)) {
          notes.push(`Raccourci ignoré (boucle évitée)`);
          continue;
        }
        const nested = getSmartActionById(step.shortcutId);
        if (!nested || nested.kind !== 'shortcut') {
          failed++;
          notes.push(`Raccourci introuvable (#${step.shortcutId})`);
          continue;
        }
        visitedShortcuts.add(nested.id);
        const sub = await executeSmartActionSteps(nested.actions, visitedShortcuts, actor);
        succeeded += sub.succeeded;
        failed += sub.failed;
        notes.push(`Raccourci « ${nested.name} » (${sub.succeeded} ok)`);
      }
    } catch (err) {
      failed++;
      notes.push(err instanceof Error ? err.message : 'Erreur d’action');
    }
  }

  return { succeeded, failed, notes };
}

async function runSmartActionById(
  id: number,
  triggerSource: 'manual' | 'schedule' | 'voice' | 'device' | 'api',
  actor: string
): Promise<SmartAction> {
  const action = getSmartActionById(id);
  if (!action) throw new Error('Action intelligente introuvable.');

  const result = await executeSmartActionSteps(action.actions, new Set([id]), actor);
  const status: 'ok' | 'partial' | 'error' =
    result.failed === 0 ? 'ok' : result.succeeded > 0 ? 'partial' : 'error';
  const summary = result.notes.join(' · ') || (status === 'ok' ? 'Exécuté' : 'Aucune action exécutée');
  const lastError = status === 'error' ? summary : '';

  db.prepare(`
    UPDATE smart_actions
    SET last_run_at = datetime('now'),
        last_error = ?,
        run_count = run_count + 1,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(lastError.slice(0, 300), id);

  recordSmartActionLog(id, action.name, action.kind, triggerSource, actor, status, summary);
  const updated = getSmartActionById(id)!;
  broadcastEvent('smart-actions:updated', getAllSmartActions());
  logActivity(
    actor,
    triggerSource === 'schedule' ? 'Système' : 'Domotique',
    action.kind === 'shortcut' ? 'Raccourcis' : 'Automatisation',
    `${action.kind === 'shortcut' ? 'Raccourci' : 'Automatisation'} « ${action.name} » exécuté (${summary.slice(0, 140)}).`
  );
  return updated;
}

const deviceTriggerCooldowns = new Map<string, number>();

async function triggerSmartActionsForDeviceEvent(
  deviceId: number,
  event: 'turned_on' | 'turned_off' | 'motion_detected',
  actor: string
): Promise<void> {
  try {
    const now = new Date();
    const all = getAllSmartActions();
    const devicesById = new Map(getAllDevices().map((d) => [d.id, d]));
    for (const action of all) {
      if (action.kind !== 'automation' || !action.enabled) continue;
      const matching = action.triggers.some(
        (t) => t.type === 'device_state' && t.deviceId === deviceId && t.event === event
      );
      if (!matching) continue;
      if (!isEffectiveTimeActive(action.effectiveTime, now)) continue;
      if (!evaluateSmartActionConditions(action.conditions, devicesById, now)) continue;

      const key = `${action.id}:${deviceId}:${event}`;
      const last = deviceTriggerCooldowns.get(key) || 0;
      if (Date.now() - last < 15_000) continue;
      deviceTriggerCooldowns.set(key, Date.now());
      void runSmartActionById(action.id, 'device', actor).catch(() => {});
    }
  } catch {
    // Non-blocking trigger evaluation
  }
}

let lastSchedulerMinute = '';
function startSmartActionsScheduler(): void {
  setInterval(() => {
    const now = new Date();
    const bucket = getMinuteBucketKey(now);
    if (bucket === lastSchedulerMinute) return;
    lastSchedulerMinute = bucket;

    try {
      const all = getAllSmartActions();
      const devicesById = new Map(getAllDevices().map((d) => [d.id, d]));
      for (const action of all) {
        if (!isSmartActionScheduledNow(action, now)) continue;
        if (!evaluateSmartActionConditions(action.conditions, devicesById, now)) continue;
        void runSmartActionById(action.id, 'schedule', 'Planificateur').catch(() => {});
      }

      const currentHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const currentDay = now.getDay();
      for (const grp of buildDeviceGroupsSummary()) {
        const sc = grp.syncConfig;
        if (!sc?.scheduleEnabled) continue;
        if (sc.days.length > 0 && !sc.days.includes(currentDay)) continue;
        if (sc.onTime && sc.onTime === currentHHMM) {
          const patch: { isOn: boolean; brightness?: number; colorTemp?: number; colorHex?: string } = { isOn: true };
          if (typeof sc.brightness === 'number') patch.brightness = sc.brightness;
          if (sc.colorMode === 'temp' && typeof sc.colorTemp === 'number') patch.colorTemp = sc.colorTemp;
          if (sc.colorMode === 'color' && sc.colorHex) patch.colorHex = sc.colorHex;
          void executeDeviceGroupControl(grp, patch)
            .then((r) => {
              broadcastEvent('groups:updated', buildDeviceGroupsSummary());
              logActivity('Planificateur', 'Serveur', 'Domotique', `Horaire groupe « ${grp.name} » (allumage ${sc.onTime}) — ${r.controlledCount} appareil(s).`);
            })
            .catch(() => {});
        } else if (sc.offTime && sc.offTime === currentHHMM) {
          void executeDeviceGroupControl(grp, { isOn: false })
            .then((r) => {
              broadcastEvent('groups:updated', buildDeviceGroupsSummary());
              logActivity('Planificateur', 'Serveur', 'Domotique', `Horaire groupe « ${grp.name} » (extinction ${sc.offTime}) — ${r.controlledCount} appareil(s).`);
            })
            .catch(() => {});
        }
      }
    } catch {
      // Keep scheduler resilient
    }
  }, 20_000);
}

app.get('/api/smart-actions', requireAuth, (_req, res) => {
  res.json(getAllSmartActions());
});

app.get('/api/smart-actions/logs', requireAuth, (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM smart_action_logs ORDER BY id DESC LIMIT 100')
    .all() as Array<Record<string, unknown>>;
  res.json(
    rows.map((r) => ({
      id: Number(r.id),
      smartActionId: r.smart_action_id === null ? null : Number(r.smart_action_id),
      actionName: String(r.action_name || ''),
      actionKind: String(r.action_kind) === 'automation' ? 'automation' : 'shortcut',
      triggerSource: String(r.trigger_source || 'manual'),
      actor: String(r.actor || 'système'),
      status: (String(r.status) === 'error' ? 'error' : String(r.status) === 'partial' ? 'partial' : 'ok') as 'ok' | 'partial' | 'error',
      summary: String(r.summary || ''),
      createdAt: String(r.created_at || ''),
    }))
  );
});

app.post('/api/smart-actions', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = sanitizeSmartActionInput(req.body);
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  const info = db.prepare(`
    INSERT INTO smart_actions (
      name, kind, icon, enabled, effective_time_json, triggers_json, conditions_json,
      actions_json, sync_targets_json, sync_status_json, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'local')
  `).run(
    v.name,
    v.kind,
    v.icon,
    v.enabled ? 1 : 0,
    JSON.stringify(v.effectiveTime),
    JSON.stringify(v.triggers),
    JSON.stringify(v.conditions),
    JSON.stringify(v.actions),
    JSON.stringify(v.syncTargets)
  );
  const id = Number(info.lastInsertRowid);
  const created = getSmartActionById(id)!;
  const syncResult = await syncSmartActionToEcosystems(created, 'create');
  db.prepare(`
    UPDATE smart_actions
    SET sync_status_json = ?, external_alexa_id = ?, external_tapo_id = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    JSON.stringify(syncResult.syncStatus),
    syncResult.externalAlexaId,
    syncResult.externalTapoId,
    id
  );
  const finalAction = getSmartActionById(id)!;
  broadcastEvent('smart-actions:updated', getAllSmartActions());
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    v.kind === 'shortcut' ? 'Raccourcis' : 'Automatisation',
    `${v.kind === 'shortcut' ? 'Raccourci' : 'Automatisation'} « ${v.name} » créé.`
  );
  res.status(201).json(finalAction);
});

app.patch('/api/smart-actions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const existing = getSmartActionById(id);
  if (!existing) {
    res.status(404).json({ error: 'Action intelligente introuvable.' });
    return;
  }

  const isToggleOnly =
    typeof req.body?.enabled === 'boolean' &&
    Object.keys(req.body).every((k) => k === 'enabled');

  if (isToggleOnly) {
    const nextEnabled = Boolean(req.body.enabled);
    db.prepare("UPDATE smart_actions SET enabled = ?, updated_at = datetime('now') WHERE id = ?")
      .run(nextEnabled ? 1 : 0, id);
    const updatedBase = getSmartActionById(id)!;
    const syncResult = await syncSmartActionToEcosystems(updatedBase, 'toggle');
    db.prepare(`
      UPDATE smart_actions
      SET sync_status_json = ?, external_alexa_id = ?, external_tapo_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      JSON.stringify(syncResult.syncStatus),
      syncResult.externalAlexaId,
      syncResult.externalTapoId,
      id
    );
    const finalAction = getSmartActionById(id)!;
    broadcastEvent('smart-actions:updated', getAllSmartActions());
    res.json(finalAction);
    return;
  }

  const parsed = sanitizeSmartActionInput({
    name: req.body?.name ?? existing.name,
    kind: req.body?.kind ?? existing.kind,
    icon: req.body?.icon ?? existing.icon,
    enabled: req.body?.enabled ?? existing.enabled,
    effectiveTime: req.body?.effectiveTime ?? existing.effectiveTime,
    triggers: req.body?.triggers ?? existing.triggers,
    conditions: req.body?.conditions ?? existing.conditions,
    actions: req.body?.actions ?? existing.actions,
    syncTargets: req.body?.syncTargets ?? existing.syncTargets,
  });
  if (!parsed.ok) {
    res.status(400).json({ error: parsed.error });
    return;
  }
  const v = parsed.value;
  db.prepare(`
    UPDATE smart_actions
    SET name = ?, kind = ?, icon = ?, enabled = ?,
        effective_time_json = ?, triggers_json = ?, conditions_json = ?,
        actions_json = ?, sync_targets_json = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    v.name,
    v.kind,
    v.icon,
    v.enabled ? 1 : 0,
    JSON.stringify(v.effectiveTime),
    JSON.stringify(v.triggers),
    JSON.stringify(v.conditions),
    JSON.stringify(v.actions),
    JSON.stringify(v.syncTargets),
    id
  );
  const updatedBase = getSmartActionById(id)!;
  const syncResult = await syncSmartActionToEcosystems(updatedBase, 'update');
  db.prepare(`
    UPDATE smart_actions
    SET sync_status_json = ?, external_alexa_id = ?, external_tapo_id = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    JSON.stringify(syncResult.syncStatus),
    syncResult.externalAlexaId,
    syncResult.externalTapoId,
    id
  );
  const finalAction = getSmartActionById(id)!;
  broadcastEvent('smart-actions:updated', getAllSmartActions());
  res.json(finalAction);
});

app.delete('/api/smart-actions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  const existing = getSmartActionById(id);
  if (!existing) {
    res.status(404).json({ error: 'Action intelligente introuvable.' });
    return;
  }
  await syncSmartActionToEcosystems(existing, 'delete').catch(() => {});
  db.prepare('DELETE FROM smart_actions WHERE id = ?').run(id);
  broadcastEvent('smart-actions:updated', getAllSmartActions());
  logActivity(req.user!.username, req.user!.clientPlatform, 'Raccourcis', `« ${existing.name} » supprimé.`);
  res.json({ ok: true });
});

app.post('/api/smart-actions/:id/run', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Identifiant invalide.' });
    return;
  }
  try {
    const updated = await runSmartActionById(id, 'manual', req.user!.username);
    res.json(updated);
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Erreur d’exécution.' });
  }
});

app.post('/api/smart-actions/:id/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = getSmartActionById(id);
  if (!existing) {
    res.status(404).json({ error: 'Action intelligente introuvable.' });
    return;
  }
  const syncResult = await syncSmartActionToEcosystems(existing, 'update');
  db.prepare(`
    UPDATE smart_actions
    SET sync_status_json = ?, external_alexa_id = ?, external_tapo_id = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(
    JSON.stringify(syncResult.syncStatus),
    syncResult.externalAlexaId,
    syncResult.externalTapoId,
    id
  );
  const finalAction = getSmartActionById(id)!;
  broadcastEvent('smart-actions:updated', getAllSmartActions());
  res.json(finalAction);
});

app.post('/api/smart-actions/sync-all', requireAuth, async (req: AuthenticatedRequest, res) => {
  const notes: string[] = [];
  let alexaImported = 0;
  let tapoImported = 0;
  let pushedCount = 0;

  if (isAlexaConfigured()) {
    try {
      const accountRoutines = await getAlexaAccountRoutines();
      for (const ar of accountRoutines) {
        const existing = db
          .prepare("SELECT id FROM alexa_routines WHERE source = 'alexa' AND external_id = ?")
          .get(ar.automationId) as { id: number } | undefined;
        if (existing) {
          db.prepare('UPDATE alexa_routines SET name = ?, trigger_phrase = ?, enabled = ? WHERE id = ?')
            .run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, existing.id);
        } else {
          db.prepare(`
            INSERT INTO alexa_routines (name, trigger_phrase, echo_device, actions_summary, enabled, source, external_id)
            VALUES (?, ?, 'Compte Amazon Alexa', 'Routine synchronisée depuis votre compte Alexa', ?, 'alexa', ?)
          `).run(ar.name.slice(0, 80), ar.utterance.slice(0, 120), ar.enabled ? 1 : 0, ar.automationId);
        }
        alexaImported++;
      }
      notes.push(`${alexaImported} routine(s) Alexa lue(s)`);
    } catch (err) {
      notes.push(`Alexa : ${err instanceof Error ? err.message : 'synchronisation impossible'}`);
    }
  } else {
    notes.push('Alexa non connecté');
  }

  const cfg = db.prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1').get() as {
    tapo_email: string;
    tapo_password: string;
  } | undefined;
  if (cfg?.tapo_email && cfg?.tapo_password) {
    const tapoList = await listTapoCloudSmartActions(cfg.tapo_email, cfg.tapo_password);
    if (tapoList.supported) {
      for (const item of tapoList.items) {
        const exists = db
          .prepare("SELECT id FROM smart_actions WHERE external_tapo_id = ?")
          .get(item.externalId) as { id: number } | undefined;
        if (!exists) {
          db.prepare(`
            INSERT INTO smart_actions (
              name, kind, icon, enabled, triggers_json, actions_json,
              sync_targets_json, sync_status_json, external_tapo_id, source
            ) VALUES (?, ?, ?, ?, ?, '[]', '{"alexa":false,"tapo":true,"tplink":true}', ?, ?, 'tapo')
          `).run(
            item.name.slice(0, 80),
            item.kind,
            item.kind === 'shortcut' ? 'zap' : 'clock',
            item.enabled ? 1 : 0,
            JSON.stringify(item.kind === 'shortcut' ? [{ type: 'manual' }] : []),
            JSON.stringify({
              tapo: { status: 'synced', detail: 'Importé depuis Tapo Cloud.', externalId: item.externalId, syncedAt: new Date().toISOString() },
            }),
            item.externalId
          );
          tapoImported++;
        }
      }
      notes.push(`${tapoImported} action(s) Tapo importée(s)`);
    } else {
      notes.push(tapoList.detail);
    }
  } else {
    notes.push('Tapo / TP-Link non connecté');
  }

  // Push local smart actions to selected ecosystems
  const all = getAllSmartActions();
  for (const action of all) {
    if (action.source !== 'local') continue;
    const syncResult = await syncSmartActionToEcosystems(action, 'update');
    db.prepare(`
      UPDATE smart_actions
      SET sync_status_json = ?, external_alexa_id = ?, external_tapo_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      JSON.stringify(syncResult.syncStatus),
      syncResult.externalAlexaId,
      syncResult.externalTapoId,
      action.id
    );
    pushedCount++;
  }

  const refreshed = getAllSmartActions();
  broadcastEvent('smart-actions:updated', refreshed);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Raccourcis', `Synchronisation globale (${pushedCount} locales traitées).`);
  res.json({ smartActions: refreshed, alexaImported, tapoImported, pushedCount, notes });
});

// ==================== MEDIA STREAMING & MUSIC + SYNC ====================
const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => cb(null, `${Date.now()}_${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: 500 * 1024 * 1024 },
});

function mapMediaRow(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    title: String(r.title),
    type: r.type as 'video' | 'music',
    artistOrDirector: String(r.artist_or_director),
    albumOrSeries: String(r.album_or_series),
    genre: String(r.genre),
    durationSec: Number(r.duration_sec),
    filePath: String(r.file_path || ''),
    coverUrl: String(r.cover_url || ''),
    resolutionOrBitrate: String(r.resolution_or_bitrate),
    progressSec: Number(r.progress_sec),
    isFavorite: Boolean(r.is_favorite),
    playCount: Number(r.play_count),
    createdAt: String(r.created_at),
  };
}

app.get('/api/media', requireAuth, (_req, res) => {
  const rows = db.prepare('SELECT * FROM media_items ORDER BY id DESC').all() as Record<string, unknown>[];
  res.json(rows.map(mapMediaRow));
});

app.post('/api/media/upload', requireAuth, mediaUpload.single('file'), (req: AuthenticatedRequest, res) => {
  const file = req.file;
  const mediaType = req.body?.type === 'music' ? 'music' : 'video';
  const title = typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : (file?.originalname || 'Média local');
  const artist = typeof req.body?.artistOrDirector === 'string' && req.body.artistOrDirector.trim() ? req.body.artistOrDirector.trim().slice(0, 80) : req.user!.displayName;
  const album = typeof req.body?.albumOrSeries === 'string' && req.body.albumOrSeries.trim() ? req.body.albumOrSeries.trim().slice(0, 80) : 'Serveur Local';
  const genre = typeof req.body?.genre === 'string' && req.body.genre.trim() ? req.body.genre.trim().slice(0, 40) : (mediaType === 'music' ? 'Audio Local' : 'Vidéo Locale');
  const durationSec = Math.max(10, Math.min(36000, Number(req.body?.durationSec) || 240));

  if (!file) {
    res.status(400).json({ error: 'Aucun fichier média reçu.' });
    return;
  }

  const coverUrl = '';

  const info = db
    .prepare(
      `INSERT INTO media_items (title, type, artist_or_director, album_or_series, genre, duration_sec, file_path, cover_url, resolution_or_bitrate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(title, mediaType, artist, album, genre, durationSec, file.filename, coverUrl, mediaType === 'music' ? 'Audio Local' : 'Flux HD Local');

  const created = mapMediaRow(db.prepare('SELECT * FROM media_items WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>);
  broadcastEvent('media:updated', created);
  logActivity(req.user!.username, req.user!.clientPlatform, mediaType === 'music' ? 'Musique' : 'Streaming', `Média importé sur le serveur local : ${created.title}.`);
  res.status(201).json(created);
});

app.patch('/api/media/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM media_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Média introuvable.' });
    return;
  }
  const progressSec = typeof req.body?.progressSec === 'number' ? Math.max(0, Math.round(req.body.progressSec)) : Number(existing.progress_sec);
  const isFavorite = typeof req.body?.isFavorite === 'boolean' ? (req.body.isFavorite ? 1 : 0) : Number(existing.is_favorite);
  const incrementPlay = req.body?.incrementPlay ? 1 : 0;

  db.prepare('UPDATE media_items SET progress_sec = ?, is_favorite = ?, play_count = play_count + ? WHERE id = ?').run(progressSec, isFavorite, incrementPlay, id);
  const updated = mapMediaRow(db.prepare('SELECT * FROM media_items WHERE id = ?').get(id) as Record<string, unknown>);
  broadcastEvent('media:updated', updated);
  res.json(updated);
});

app.delete('/api/media/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT file_path, title FROM media_items WHERE id = ?').get(id) as { file_path: string; title: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Média introuvable.' });
    return;
  }
  if (existing.file_path) {
    const resolved = safeResolveInside(MEDIA_DIR, existing.file_path);
    if (resolved && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  }
  db.prepare('DELETE FROM media_items WHERE id = ?').run(id);
  broadcastEvent('media:deleted', { id });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Média', `Média supprimé : ${existing.title}.`);
  res.json({ ok: true });
});

app.post('/api/media/bulk-delete', requireAuth, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucun média sélectionné.' });
    return;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id, file_path FROM media_items WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: number; file_path: string }>;

  if (rows.length === 0) {
    res.status(404).json({ error: 'Aucun média correspondant trouvé.' });
    return;
  }

  for (const row of rows) {
    if (row.file_path) {
      const resolved = safeResolveInside(MEDIA_DIR, row.file_path);
      if (resolved && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
    }
  }

  const targetIds = rows.map((r) => r.id);
  const delPlaceholders = targetIds.map(() => '?').join(', ');
  const deleteTxn = db.transaction(() => {
    db.prepare(
      `UPDATE playback_sync SET active_media_id = NULL, is_playing = 0 WHERE active_media_id IN (${delPlaceholders})`
    ).run(...targetIds);
    db.prepare(`DELETE FROM media_items WHERE id IN (${delPlaceholders})`).run(...targetIds);
  });
  deleteTxn();

  broadcastEvent('media:deleted', { ids: targetIds });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Média', `${targetIds.length} média(s) supprimé(s).`);
  res.json({ ok: true, deleted: targetIds.length, deletedIds: targetIds });
});

app.get('/api/media/stream/:id', requireMediaQueryOrBearerAuth, (req, res) => {
  const id = Number(req.params.id);
  const item = db.prepare('SELECT file_path, type FROM media_items WHERE id = ?').get(id) as { file_path: string; type: string } | undefined;
  if (!item || !item.file_path) {
    res.status(404).json({ error: 'Aucun fichier physique associé.' });
    return;
  }
  const resolved = safeResolveInside(MEDIA_DIR, item.file_path);
  if (!resolved || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Fichier introuvable sur le disque.' });
    return;
  }

  const stat = fs.statSync(resolved);
  const fileSize = stat.size;
  const range = req.headers.range;
  const ext = path.extname(resolved).toLowerCase();
  const contentType =
    ext === '.mp4' ? 'video/mp4' :
    ext === '.webm' ? 'video/webm' :
    ext === '.mp3' ? 'audio/mpeg' :
    ext === '.wav' ? 'audio/wav' :
    ext === '.ogg' ? 'audio/ogg' :
    ext === '.flac' ? 'audio/flac' : 'application/octet-stream';

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    if (isNaN(start) || isNaN(end) || start > end || end >= fileSize) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': contentType,
    });
    fs.createReadStream(resolved, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
    });
    fs.createReadStream(resolved).pipe(res);
  }
});

app.get('/api/playback', requireAuth, (_req, res) => {
  const r = db.prepare('SELECT * FROM playback_sync WHERE id = 1').get() as Record<string, unknown>;
  res.json({
    activeMediaId: r.active_media_id ? Number(r.active_media_id) : null,
    isPlaying: Boolean(r.is_playing),
    positionSec: Number(r.position_sec),
    volume: Number(r.volume),
    targetDevice: String(r.target_device),
    updatedBy: String(r.updated_by),
    updatedAt: String(r.updated_at),
  });
});

app.put('/api/playback', requireAuth, (req: AuthenticatedRequest, res) => {
  const current = db.prepare('SELECT * FROM playback_sync WHERE id = 1').get() as Record<string, unknown>;
  const activeMediaId = req.body?.activeMediaId === null ? null : (typeof req.body?.activeMediaId === 'number' ? req.body.activeMediaId : (current.active_media_id ? Number(current.active_media_id) : null));
  const isPlaying = typeof req.body?.isPlaying === 'boolean' ? (req.body.isPlaying ? 1 : 0) : Number(current.is_playing);
  const positionSec = typeof req.body?.positionSec === 'number' ? Math.max(0, Math.round(req.body.positionSec)) : Number(current.position_sec);
  const volume = typeof req.body?.volume === 'number' ? Math.max(0, Math.min(100, Math.round(req.body.volume))) : Number(current.volume);
  const targetDevice = typeof req.body?.targetDevice === 'string' && req.body.targetDevice.trim() ? req.body.targetDevice.trim().slice(0, 60) : String(current.target_device);

  if (activeMediaId !== null && (!Number.isInteger(activeMediaId) || activeMediaId <= 0)) {
    res.status(400).json({ error: 'Identifiant média invalide.' });
    return;
  }
  const hasHistory = activeMediaId !== null && Boolean(
    db.prepare('SELECT 1 FROM media_play_history WHERE user_id = ? AND media_id = ?').get(req.user!.id, activeMediaId)
  );
  const shouldRecordPlay = activeMediaId !== null && isPlaying === 1 && (
    activeMediaId !== Number(current.active_media_id) ||
    (Number(current.is_playing) === 0) ||
    (!hasHistory && req.body?.activeMediaId === activeMediaId)
  );
  if (shouldRecordPlay && !db.prepare('SELECT 1 FROM media_items WHERE id = ?').get(activeMediaId)) {
    res.status(404).json({ error: 'Média introuvable.' });
    return;
  }

  const updatePlayback = db.transaction(() => {
    db.prepare(`
      UPDATE playback_sync
      SET active_media_id = ?, is_playing = ?, position_sec = ?, volume = ?, target_device = ?, updated_by = ?, updated_at = datetime('now')
      WHERE id = 1
    `).run(activeMediaId, isPlaying, positionSec, volume, targetDevice, `${req.user!.username} (${req.user!.clientPlatform})`);
    if (shouldRecordPlay && activeMediaId !== null) {
      db.prepare(`
        INSERT INTO media_play_history (user_id, media_id, played_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id, media_id) DO UPDATE SET played_at = excluded.played_at
      `).run(req.user!.id, activeMediaId, new Date().toISOString());
      db.prepare(`
        DELETE FROM media_play_history
        WHERE user_id = ?
          AND media_id IN (SELECT id FROM media_items WHERE type = (SELECT type FROM media_items WHERE id = ?))
          AND id NOT IN (
            SELECT h.id
            FROM media_play_history h
            JOIN media_items m ON m.id = h.media_id
            WHERE h.user_id = ? AND m.type = (SELECT type FROM media_items WHERE id = ?)
            ORDER BY h.played_at DESC, h.id DESC
            LIMIT 15
          )
      `).run(req.user!.id, activeMediaId, req.user!.id, activeMediaId);
    }
  });
  updatePlayback();

  const updated = db.prepare('SELECT * FROM playback_sync WHERE id = 1').get() as Record<string, unknown>;
  const payload = {
    activeMediaId: updated.active_media_id ? Number(updated.active_media_id) : null,
    isPlaying: Boolean(updated.is_playing),
    positionSec: Number(updated.position_sec),
    volume: Number(updated.volume),
    targetDevice: String(updated.target_device),
    updatedBy: String(updated.updated_by),
    updatedAt: String(updated.updated_at),
  };
  broadcastEvent('playback:sync', payload);
  res.json(payload);
});

// ==================== PERSONAL LOCAL CLOUD ====================
const cloudUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, CLOUD_DIR),
    filename: (_req, file, cb) => cb(null, `${Date.now()}_${sanitizeFilename(file.originalname)}`),
  }),
  limits: { fileSize: 250 * 1024 * 1024 },
});

function mapCloudRow(r: Record<string, unknown>) {
  return {
    id: Number(r.id),
    name: String(r.name),
    relativePath: String(r.relative_path || ''),
    folder: String(r.folder),
    isFolder: Boolean(r.is_folder),
    mimeType: String(r.mime_type),
    sizeBytes: Number(r.size_bytes),
    ownerUsername: String(r.owner_username),
    sharedTailscale: Boolean(r.shared_tailscale),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

app.get('/api/cloud', requireAuth, (req, res) => {
  const folder = typeof req.query.folder === 'string' && req.query.folder.startsWith('/') ? req.query.folder : '/';
  const rows = db.prepare('SELECT * FROM cloud_files WHERE folder = ? ORDER BY is_folder DESC, id DESC').all(folder) as Record<string, unknown>[];
  res.json(rows.map(mapCloudRow));
});

app.post('/api/cloud/folder', requireAuth, (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? sanitizeFilename(req.body.name).slice(0, 80) : '';
  const folder = typeof req.body?.folder === 'string' && req.body.folder.startsWith('/') ? req.body.folder : '/';
  if (!name) {
    res.status(400).json({ error: 'Nom de dossier requis.' });
    return;
  }
  const info = db
    .prepare(
      `INSERT INTO cloud_files (name, relative_path, folder, is_folder, mime_type, size_bytes, owner_username, shared_tailscale)
       VALUES (?, '', ?, 1, 'inode/directory', 0, ?, 1)`
    )
    .run(name, folder, req.user!.username);
  const created = mapCloudRow(db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>);
  broadcastEvent('cloud:updated', { folder });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Cloud', `Dossier créé : ${name}.`);
  res.status(201).json(created);
});

app.post('/api/cloud/upload', requireAuth, cloudUpload.single('file'), (req: AuthenticatedRequest, res) => {
  const file = req.file;
  const folder = typeof req.body?.folder === 'string' && req.body.folder.startsWith('/') ? req.body.folder : '/';
  if (!file) {
    res.status(400).json({ error: 'Aucun fichier envoyé.' });
    return;
  }
  const displayName = sanitizeFilename(file.originalname).slice(0, 120);
  const info = db
    .prepare(
      `INSERT INTO cloud_files (name, relative_path, folder, is_folder, mime_type, size_bytes, owner_username, shared_tailscale)
       VALUES (?, ?, ?, 0, ?, ?, ?, 1)`
    )
    .run(displayName, file.filename, folder, file.mimetype || 'application/octet-stream', file.size, req.user!.username);

  const created = mapCloudRow(db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>);
  broadcastEvent('cloud:updated', { folder });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Cloud', `Fichier synchronisé : ${displayName} (${Math.max(1, Math.round(file.size / 1024))} Ko).`);
  res.status(201).json(created);
});

app.get('/api/cloud/download/:id', requireMediaQueryOrBearerAuth, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT name, relative_path, is_folder, mime_type FROM cloud_files WHERE id = ?').get(id) as
    | { name: string; relative_path: string; is_folder: number; mime_type: string }
    | undefined;
  if (!row || row.is_folder || !row.relative_path) {
    res.status(404).json({ error: 'Fichier introuvable.' });
    return;
  }
  const resolved = safeResolveInside(CLOUD_DIR, row.relative_path);
  if (!resolved || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Fichier absent du stockage local.' });
    return;
  }
  res.download(resolved, row.name);
});

app.patch('/api/cloud/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Élément introuvable.' });
    return;
  }
  const sharedTailscale = typeof req.body?.sharedTailscale === 'boolean' ? (req.body.sharedTailscale ? 1 : 0) : Number(existing.shared_tailscale);
  const name = typeof req.body?.name === 'string' && req.body.name.trim() ? sanitizeFilename(req.body.name).slice(0, 120) : String(existing.name);

  db.prepare("UPDATE cloud_files SET name = ?, shared_tailscale = ?, updated_at = datetime('now') WHERE id = ?").run(name, sharedTailscale, id);
  const updated = mapCloudRow(db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id) as Record<string, unknown>);
  broadcastEvent('cloud:updated', { folder: updated.folder });
  res.json(updated);
});

app.delete('/api/cloud/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT name, relative_path, folder, is_folder FROM cloud_files WHERE id = ?').get(id) as
    | { name: string; relative_path: string; folder: string; is_folder: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Élément introuvable.' });
    return;
  }
  if (!existing.is_folder && existing.relative_path) {
    const resolved = safeResolveInside(CLOUD_DIR, existing.relative_path);
    if (resolved && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  }
  if (existing.is_folder) {
    const childFolderPath = existing.folder === '/' ? `/${existing.name}` : `${existing.folder}/${existing.name}`;
    db.prepare('DELETE FROM cloud_files WHERE folder = ?').run(childFolderPath);
  }
  db.prepare('DELETE FROM cloud_files WHERE id = ?').run(id);
  broadcastEvent('cloud:updated', { folder: existing.folder });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Cloud', `Supprimé du cloud local : ${existing.name}.`);
  res.json({ ok: true });
});

app.post('/api/cloud/bulk-delete', requireAuth, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucun fichier ou dossier sélectionné.' });
    return;
  }

  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT id, name, relative_path, folder, is_folder FROM cloud_files WHERE id IN (${placeholders})`)
    .all(...ids) as Array<{ id: number; name: string; relative_path: string; folder: string; is_folder: number }>;

  if (rows.length === 0) {
    res.status(404).json({ error: 'Aucun élément correspondant trouvé.' });
    return;
  }

  const affectedFolders = new Set<string>();
  const unlinkCloudPath = (relativePath: string) => {
    if (!relativePath) return;
    const resolved = safeResolveInside(CLOUD_DIR, relativePath);
    if (resolved && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  };

  const childFolderPaths: string[] = [];
  for (const row of rows) {
    affectedFolders.add(row.folder);
    if (!row.is_folder) {
      unlinkCloudPath(row.relative_path);
    } else {
      const childPath = row.folder === '/' ? `/${row.name}` : `${row.folder}/${row.name}`;
      childFolderPaths.push(childPath);
    }
  }

  for (const childPath of childFolderPaths) {
    const descendants = db
      .prepare('SELECT relative_path, is_folder FROM cloud_files WHERE folder = ? OR folder LIKE ?')
      .all(childPath, `${childPath}/%`) as Array<{ relative_path: string; is_folder: number }>;
    for (const desc of descendants) {
      if (!desc.is_folder) {
        unlinkCloudPath(desc.relative_path);
      }
    }
  }

  const targetIds = rows.map((r) => r.id);
  const delPlaceholders = targetIds.map(() => '?').join(', ');
  const deleteTxn = db.transaction(() => {
    for (const childPath of childFolderPaths) {
      db.prepare('DELETE FROM cloud_files WHERE folder = ? OR folder LIKE ?').run(childPath, `${childPath}/%`);
    }
    db.prepare(`DELETE FROM cloud_files WHERE id IN (${delPlaceholders})`).run(...targetIds);
  });
  deleteTxn();

  for (const folder of affectedFolders) {
    broadcastEvent('cloud:updated', { folder });
  }
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Cloud',
    `${targetIds.length} élément(s) supprimé(s) du cloud local.`
  );
  res.json({ ok: true, deleted: targetIds.length, deletedIds: targetIds });
});

// ==================== CONTAINER HTTPS MONITOR & DOCKER ====================
const VALID_CONTAINER_CATEGORIES = new Set<ContainerCategory>(['web', 'media', 'cloud', 'domotics', 'infra', 'other']);

function mapContainerRow(r: Record<string, unknown>): ContainerMonitor {
  return {
    id: Number(r.id),
    name: String(r.name),
    containerName: String(r.container_name || ''),
    category: (VALID_CONTAINER_CATEGORIES.has(r.category as ContainerCategory) ? r.category : 'web') as ContainerCategory,
    httpsUrl: String(r.https_url),
    localPort: Number(r.local_port || 443),
    status: (['online', 'degraded', 'offline', 'unknown'].includes(String(r.status)) ? String(r.status) : 'unknown') as ContainerStatus,
    httpStatus: Number(r.http_status || 0),
    latencyMs: Number(r.latency_ms || 0),
    tlsValid: Boolean(r.tls_valid),
    tlsIssuer: String(r.tls_issuer || ''),
    tlsExpiresAt: String(r.tls_expires_at || ''),
    pageTitle: String(r.page_title || ''),
    serverHeader: String(r.server_header || ''),
    uptimeChecks: Number(r.uptime_checks || 0),
    uptimeOk: Number(r.uptime_ok || 0),
    lastError: String(r.last_error || ''),
    notes: String(r.notes || ''),
    lastCheckedAt: r.last_checked_at ? String(r.last_checked_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

async function checkAndPersistContainer(id: number): Promise<ContainerMonitor | null> {
  const row = db.prepare('SELECT * FROM containers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  const probe = await probeContainerEndpoint(String(row.https_url));
  const okIncrement = probe.status === 'online' ? 1 : 0;

  db.prepare(`
    UPDATE containers
    SET status = ?, http_status = ?, latency_ms = ?, tls_valid = ?, tls_issuer = ?, tls_expires_at = ?,
        page_title = ?, server_header = ?, uptime_checks = uptime_checks + 1, uptime_ok = uptime_ok + ?,
        last_error = ?, last_checked_at = datetime('now'), updated_at = datetime('now')
    WHERE id = ?
  `).run(
    probe.status,
    probe.httpStatus,
    probe.latencyMs,
    probe.tlsValid ? 1 : 0,
    probe.tlsIssuer,
    probe.tlsExpiresAt,
    probe.pageTitle,
    probe.serverHeader,
    okIncrement,
    probe.lastError,
    id
  );

  const updated = mapContainerRow(db.prepare('SELECT * FROM containers WHERE id = ?').get(id) as Record<string, unknown>);
  broadcastEvent('container:updated', updated);
  return updated;
}

app.get('/api/containers', requireAuth, (_req, res) => {
  const rows = db.prepare('SELECT * FROM containers ORDER BY id DESC').all() as Record<string, unknown>[];
  res.json(rows.map(mapContainerRow));
});

app.get('/api/containers/docker', requireAuth, async (_req, res) => {
  const info = await listLocalDockerContainers();
  res.json(info);
});

app.post('/api/containers/docker/:containerId/:action', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const containerId = String(req.params.containerId || '');
  const action = String(req.params.action || '');
  if (!['start', 'stop', 'restart'].includes(action)) {
    res.status(400).json({ error: 'Action Docker invalide.' });
    return;
  }
  const ok = await runDockerContainerAction(containerId, action as 'start' | 'stop' | 'restart');
  if (!ok) {
    res.status(400).json({ error: 'Impossible d’exécuter l’action sur ce conteneur Docker.' });
    return;
  }
  logActivity(req.user!.username, req.user!.clientPlatform, 'Container', `Conteneur Docker « ${containerId} » : ${action}.`);
  const info = await listLocalDockerContainers();
  res.json(info);
});

app.post('/api/containers', requireAuth, async (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
  const containerName = typeof req.body?.containerName === 'string' ? req.body.containerName.trim().slice(0, 80) : '';
  const category: ContainerCategory = VALID_CONTAINER_CATEGORIES.has(req.body?.category) ? req.body.category : 'web';
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';
  const urlCheck = validateContainerHttpsUrl(typeof req.body?.httpsUrl === 'string' ? req.body.httpsUrl : '');

  if (!name) {
    res.status(400).json({ error: 'Le nom de l’application ou du container est requis.' });
    return;
  }
  if (!urlCheck.ok) {
    res.status(400).json({ error: urlCheck.error });
    return;
  }

  const localPort =
    typeof req.body?.localPort === 'number' && req.body.localPort > 0 && req.body.localPort <= 65535
      ? Math.round(req.body.localPort)
      : urlCheck.port;

  const info = db
    .prepare(
      `INSERT INTO containers (name, container_name, category, https_url, local_port, notes)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(name, containerName, category, urlCheck.url, localPort, notes);

  const id = Number(info.lastInsertRowid);
  const checked = await checkAndPersistContainer(id);
  broadcastEvent('container:created', checked);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Container', `Application HTTPS ajoutée au moniteur : ${name} (${urlCheck.url}).`);
  res.status(201).json(checked);
});

app.patch('/api/containers/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM containers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Container introuvable.' });
    return;
  }

  const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim().slice(0, 80) : String(existing.name);
  const containerName = typeof req.body?.containerName === 'string' ? req.body.containerName.trim().slice(0, 80) : String(existing.container_name || '');
  const category: ContainerCategory = VALID_CONTAINER_CATEGORIES.has(req.body?.category)
    ? req.body.category
    : (existing.category as ContainerCategory);
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : String(existing.notes || '');

  let httpsUrl = String(existing.https_url);
  let localPort = typeof req.body?.localPort === 'number' && req.body.localPort > 0 && req.body.localPort <= 65535
    ? Math.round(req.body.localPort)
    : Number(existing.local_port || 443);

  if (typeof req.body?.httpsUrl === 'string' && req.body.httpsUrl.trim()) {
    const urlCheck = validateContainerHttpsUrl(req.body.httpsUrl);
    if (!urlCheck.ok) {
      res.status(400).json({ error: urlCheck.error });
      return;
    }
    httpsUrl = urlCheck.url;
    if (typeof req.body?.localPort !== 'number') {
      localPort = urlCheck.port;
    }
  }

  db.prepare(`
    UPDATE containers
    SET name = ?, container_name = ?, category = ?, https_url = ?, local_port = ?, notes = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(name, containerName, category, httpsUrl, localPort, notes, id);

  const updated = await checkAndPersistContainer(id);
  res.json(updated);
});

app.post('/api/containers/:id/check', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const updated = await checkAndPersistContainer(id);
  if (!updated) {
    res.status(404).json({ error: 'Container introuvable.' });
    return;
  }
  res.json(updated);
});

app.post('/api/containers/check-all', requireAuth, async (_req, res) => {
  const rows = db.prepare('SELECT id FROM containers ORDER BY id DESC').all() as Array<{ id: number }>;
  const results = await Promise.all(rows.map((r) => checkAndPersistContainer(r.id)));
  res.json(results.filter(Boolean));
});

app.delete('/api/containers/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT name FROM containers WHERE id = ?').get(id) as { name: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Container introuvable.' });
    return;
  }
  db.prepare('DELETE FROM containers WHERE id = ?').run(id);
  broadcastEvent('container:deleted', { id });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Container', `Site HTTPS retiré du moniteur : ${existing.name}.`);
  res.json({ ok: true });
});

app.post('/api/containers/bulk-delete', requireAuth, (req: AuthenticatedRequest, res) => {
  const ids = parsePositiveIdList(req.body?.ids);
  if (ids.length === 0) {
    res.status(400).json({ error: 'Aucun container sélectionné.' });
    return;
  }
  const placeholders = ids.map(() => '?').join(', ');
  const targets = db.prepare(`SELECT id FROM containers WHERE id IN (${placeholders})`).all(...ids) as Array<{ id: number }>;
  const targetIds = targets.map((t) => t.id);
  if (targetIds.length === 0) {
    res.status(404).json({ error: 'Aucun container correspondant trouvé.' });
    return;
  }
  const delPlaceholders = targetIds.map(() => '?').join(', ');
  db.prepare(`DELETE FROM containers WHERE id IN (${delPlaceholders})`).run(...targetIds);
  broadcastEvent('container:deleted', { ids: targetIds });
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Container',
    `${targetIds.length} site(s) HTTPS retiré(s) du moniteur.`
  );
  res.json({ ok: true, deleted: targetIds.length, deletedIds: targetIds });
});

// ==================== APP INTEGRATIONS ====================
app.get('/api/integrations/playon/config', requireAuth, requireAdmin, (_req, res) => {
  const config = readPlayOnIntegrationConfig();
  res.setHeader('Cache-Control', 'no-store');
  res.json({ configured: Boolean(config), baseUrl: config?.baseUrl || '' });
});

app.put('/api/integrations/playon/config', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  const rawUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : '';
  const suppliedToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  let baseUrl: string;
  try {
    baseUrl = await validatePlayOnBaseUrl(rawUrl);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'URL PlayOn invalide.' });
    return;
  }
  const existing = readPlayOnIntegrationConfig();
  const token = suppliedToken || existing?.token || '';
  if (token.length < 32 || token.length > 256) {
    res.status(400).json({ error: 'La clé de service PlayOn est requise et doit être valide.' });
    return;
  }
  writePlayOnIntegrationConfig({ baseUrl, token });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Intégrations', 'Connexion PlayOn configurée.');
  res.json({ configured: true, baseUrl });
});

app.delete('/api/integrations/playon/config', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  if (fs.existsSync(PLAYON_INTEGRATION_PATH)) fs.unlinkSync(PLAYON_INTEGRATION_PATH);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Intégrations', 'Connexion PlayOn supprimée.');
  res.json({ configured: false });
});

app.get('/api/integrations/playon/status', requireAuth, requireAdmin, async (_req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  try {
    const [healthResponse, rootsResponse] = await Promise.all([
      fetchPlayOn(config, '/api/health'),
      fetchPlayOn(config, '/api/admin/file-directories'),
    ]);
    if (!healthResponse.ok || !rootsResponse.ok) {
      res.status(502).json({ error: `PlayOn répond avec HTTP ${!healthResponse.ok ? healthResponse.status : rootsResponse.status}.` });
      return;
    }
    const health = await healthResponse.json() as { ok?: boolean; serverName?: string };
    const roots = await rootsResponse.json() as { directories?: Array<{ path: string; label: string; kind: string }> };
    res.json({
      online: health.ok === true,
      serverName: health.serverName || 'PlayOn',
      roots: roots.directories || [],
    });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? `Connexion PlayOn impossible : ${error.message}` : 'Connexion PlayOn impossible.' });
  }
});

app.get('/api/integrations/playon/monitoring', requireAuth, requireAdmin, async (_req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  try {
    const response = await fetchPlayOn(config, '/api/integrations/sysnest/monitoring');
    if (!response.ok) {
      res.status(502).json({ error: `PlayOn répond avec HTTP ${response.status} pour la surveillance.` });
      return;
    }
    const payload: unknown = await response.json();
    if (!isPlayOnMonitoringPayload(payload)) {
      res.status(502).json({ error: 'PlayOn a retourné des données de surveillance invalides.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  } catch (error) {
    res.status(502).json({
      error: error instanceof Error
        ? `Surveillance PlayOn impossible : ${error.message}`
        : 'Surveillance PlayOn impossible.',
    });
  }
});

app.get('/api/integrations/playon/library', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  const directory = typeof req.query.dir === 'string' ? req.query.dir : '';
  const suffix = directory ? `?dir=${encodeURIComponent(directory)}` : '';
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, `/api/admin/directories/list${suffix}`), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Lecture de la bibliothèque PlayOn impossible.' });
  }
});

app.post('/api/integrations/playon/library/directories', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, '/api/admin/directories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    }), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Création du dossier PlayOn impossible.' });
  }
});

app.patch('/api/integrations/playon/library/directories', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, '/api/admin/directories', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    }), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Modification du dossier PlayOn impossible.' });
  }
});

app.delete('/api/integrations/playon/library/directories', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, '/api/admin/directories', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    }), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Suppression du dossier PlayOn impossible.' });
  }
});

app.post(
  '/api/integrations/playon/library/upload',
  requireAuth,
  requireAdmin,
  express.raw({ type: ['video/*', 'audio/*', 'application/octet-stream'], limit: '250mb' }),
  async (req, res) => {
    const config = readPlayOnIntegrationConfig();
    if (!config) {
      res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Fichier vide ou manquant.' });
      return;
    }
    const headers: Record<string, string> = {};
    for (const header of ['content-type', 'x-media-title', 'x-media-filename', 'x-media-category', 'x-media-visibility', 'x-media-description', 'x-media-series', 'x-media-year', 'x-media-auto-enrich', 'x-media-target-directory']) {
      const value = req.headers[header];
      if (typeof value === 'string') headers[header] = value;
    }
    try {
      await forwardPlayOnResponse(await fetchPlayOn(config, '/api/media/upload', {
        method: 'POST',
        headers,
        body: new Blob([new Uint8Array(req.body)]),
      }), res);
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : 'Import PlayOn impossible.' });
    }
  }
);

app.patch('/api/integrations/playon/library/media/:id', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  const id = String(req.params.id);
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    res.status(400).json({ error: 'Identifiant média PlayOn invalide.' });
    return;
  }
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, `/api/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
    }), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Modification du média PlayOn impossible.' });
  }
});

app.delete('/api/integrations/playon/library/media/:id', requireAuth, requireAdmin, async (req, res) => {
  const config = readPlayOnIntegrationConfig();
  const id = String(req.params.id);
  if (!config) {
    res.status(409).json({ error: 'Configurez d’abord la connexion PlayOn.' });
    return;
  }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    res.status(400).json({ error: 'Identifiant média PlayOn invalide.' });
    return;
  }
  try {
    await forwardPlayOnResponse(await fetchPlayOn(config, `/api/media/${encodeURIComponent(id)}?deleteFile=1`, {
      method: 'DELETE',
    }), res);
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'Suppression du média PlayOn impossible.' });
  }
});

function setStreamBridgeUsageCors(res: import('express').Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

app.options('/api/integrations/streambridge/usage', (req, res) => {
  setStreamBridgeUsageCors(res);
  res.status(204).end();
});

app.post('/api/integrations/streambridge/usage', (req, res) => {
  setStreamBridgeUsageCors(res);
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'streambridge_usage_token_hash'").get() as { value: string } | undefined;
  if (!token || !row) {
    res.status(401).json({ error: 'Clé StreamBridge invalide ou révoquée.' });
    return;
  }
  const supplied = crypto.createHash('sha256').update(token).digest();
  const expected = Buffer.from(row.value, 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    res.status(401).json({ error: 'Clé StreamBridge invalide ou révoquée.' });
    return;
  }
  const metrics = req.body;
  const integerMetrics = ['trackCount', 'playlistCount', 'providerCount', 'uptimeSec'] as const;
  if (
    !metrics ||
    typeof metrics.isPlaying !== 'boolean' ||
    integerMetrics.some((key) => !Number.isInteger(metrics[key]) || metrics[key] < 0 || metrics[key] > 1_000_000_000)
  ) {
    res.status(400).json({ error: 'Métriques StreamBridge invalides.' });
    return;
  }
  const report = {
    trackCount: metrics.trackCount,
    playlistCount: metrics.playlistCount,
    providerCount: metrics.providerCount,
    isPlaying: metrics.isPlaying,
    uptimeSec: metrics.uptimeSec,
    reportedAt: new Date().toISOString(),
  };
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('streambridge_usage', ?)").run(JSON.stringify(report));
  res.status(202).json({ accepted: true });
});

app.get('/api/integrations/streambridge/usage/config', requireAuth, requireAdmin, (_req, res) => {
  const tokenRow = db.prepare("SELECT value FROM app_meta WHERE key = 'streambridge_usage_token_hash'").get() as { value: string } | undefined;
  const usageRow = db.prepare("SELECT value FROM app_meta WHERE key = 'streambridge_usage'").get() as { value: string } | undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ configured: Boolean(tokenRow), hasReport: Boolean(usageRow) });
});

app.get('/api/integrations/streambridge/usage', requireAuth, requireAdmin, (_req, res) => {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'streambridge_usage'").get() as { value: string } | undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.json(row ? JSON.parse(row.value) : null);
});

app.post('/api/integrations/streambridge/usage/key', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('streambridge_usage_token_hash', ?)").run(tokenHash);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Intégrations', 'Clé de télémétrie StreamBridge renouvelée.');
  res.status(201).json({ token });
});

app.delete('/api/integrations/streambridge/usage/key', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  db.prepare("DELETE FROM app_meta WHERE key = 'streambridge_usage_token_hash'").run();
  logActivity(req.user!.username, req.user!.clientPlatform, 'Intégrations', 'Clé de télémétrie StreamBridge révoquée.');
  res.json({ revoked: true });
});

// ==================== TAILSCALE & FUNNEL CONFIG ====================
app.get('/api/tailscale', requireAuth, async (req, res) => {
  let row = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  const forwarded = req.headers['x-forwarded-for'];
  const clientIp = (Array.isArray(forwarded) ? forwarded[0] : (forwarded?.split(',')[0] || req.socket.remoteAddress || '')).replace('::ffff:', '');
  const detectedTailscale = isRequestViaTailscale(req);
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();

  const headerTs = extractTailscaleHostFromRequest(req);
  const forceCli = req.query.refresh === '1';
  const cliTs = await probeLocalTailscaleCli(forceCli);

  const detectedHostname = headerTs.hostname || cliTs.dnsName || null;
  const detectedFunnelPort = headerTs.port || cliTs.funnelPort || null;
  const serverFunnelUrl = cliTs.funnelActive && cliTs.dnsName
    ? `https://${cliTs.dnsName}${cliTs.funnelPort && cliTs.funnelPort !== 443 ? `:${cliTs.funnelPort}` : ''}`
    : null;

  // Auto-replace default placeholder hostname when a real Tailscale MagicDNS host is detected
  const currentConfiguredHost = String(row.tailnet_hostname || '');
  if (detectedHostname && isPlaceholderTailscaleHost(currentConfiguredHost)) {
    const portToApply = detectedFunnelPort || Number(row.funnel_port) || 443;
    db.prepare(`
      UPDATE tailscale_config
      SET tailnet_hostname = ?, funnel_port = ?, updated_at = datetime('now')
      WHERE id = 1
    `).run(detectedHostname, portToApply);
    row = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  }

  const finalConfiguredHost = String(row.tailnet_hostname);
  const finalPort = Number(row.funnel_port) || 443;
  const detectedPortForUrl = detectedFunnelPort || finalPort;
  const detectedUrl = detectedHostname
    ? `https://${detectedHostname}${detectedPortForUrl === 443 ? '' : `:${detectedPortForUrl}`}`
    : null;

  const hostnameMismatch = Boolean(
    detectedHostname &&
      finalConfiguredHost.toLowerCase() !== detectedHostname.toLowerCase()
  );

  res.json({
    config: {
      tailnetHostname: finalConfiguredHost,
      funnelEnabled: Boolean(row.funnel_enabled),
      funnelPort: finalPort,
      exposeCloud: Boolean(row.expose_cloud),
      exposeStreaming: Boolean(row.expose_streaming),
      exposeMusic: Boolean(row.expose_music),
      exposeCameras: Boolean(row.expose_cameras),
      exposeDomotics: Boolean(row.expose_domotics),
      windowsDataDir: String(row.windows_data_dir),
      githubRepo: String(row.github_repo || 'mon-compte/sysnest'),
      releaseTag: String(row.release_tag || 'v1.0.0'),
      updatedAt: String(row.updated_at),
    },
    connection: {
      detectedTailscale,
      detectedHostname,
      detectedUrl,
      serverFunnelUrl,
      tailscaleCliFound: cliTs.cliFound,
      funnelActive: cliTs.funnelActive || detectedTailscale,
      detectedFunnelPort,
      currentHost: host,
      clientIp,
      protocol: req.protocol,
      hostnameMismatch,
    },
  });
});

app.put('/api/tailscale', requireAuth, (req: AuthenticatedRequest, res) => {
  const current = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  const rawHostInput = typeof req.body?.tailnetHostname === 'string' ? req.body.tailnetHostname : String(current.tailnet_hostname);
  const normalized = normalizeTailscaleHostInput(rawHostInput);
  const tailnetHostname = normalized.hostname || String(current.tailnet_hostname) || 'mon-pc.tailnet.ts.net';
  const requestedPort = Number(req.body?.funnelPort);
  const funnelPort = [443, 8443, 10000].includes(requestedPort)
    ? requestedPort
    : normalized.port || Number(current.funnel_port) || 443;

  const funnelEnabled = typeof req.body?.funnelEnabled === 'boolean' ? (req.body.funnelEnabled ? 1 : 0) : Number(current.funnel_enabled);
  const exposeCloud = typeof req.body?.exposeCloud === 'boolean' ? (req.body.exposeCloud ? 1 : 0) : Number(current.expose_cloud);
  const exposeStreaming = typeof req.body?.exposeStreaming === 'boolean' ? (req.body.exposeStreaming ? 1 : 0) : Number(current.expose_streaming);
  const exposeMusic = typeof req.body?.exposeMusic === 'boolean' ? (req.body.exposeMusic ? 1 : 0) : Number(current.expose_music);
  const exposeCameras = typeof req.body?.exposeCameras === 'boolean' ? (req.body.exposeCameras ? 1 : 0) : Number(current.expose_cameras);
  const exposeDomotics = typeof req.body?.exposeDomotics === 'boolean' ? (req.body.exposeDomotics ? 1 : 0) : Number(current.expose_domotics);
  const windowsDataDir = typeof req.body?.windowsDataDir === 'string' && req.body.windowsDataDir.trim()
    ? req.body.windowsDataDir.trim().slice(0, 180)
    : String(current.windows_data_dir);
  const rawRepo = typeof req.body?.githubRepo === 'string' ? req.body.githubRepo.trim() : String(current.github_repo || 'mon-compte/sysnest');
  const githubRepo = rawRepo.replace(/[^a-zA-Z0-9._/-]/g, '').slice(0, 120) || 'mon-compte/sysnest';
  const rawTag = typeof req.body?.releaseTag === 'string' ? req.body.releaseTag.trim() : String(current.release_tag || 'v1.0.0');
  const releaseTag = rawTag.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 32) || 'v1.0.0';

  db.prepare(`
    UPDATE tailscale_config
    SET tailnet_hostname = ?, funnel_enabled = ?, funnel_port = ?, expose_cloud = ?, expose_streaming = ?,
        expose_music = ?, expose_cameras = ?, expose_domotics = ?, windows_data_dir = ?, github_repo = ?, release_tag = ?, updated_at = datetime('now')
    WHERE id = 1
  `).run(tailnetHostname, funnelEnabled, funnelPort, exposeCloud, exposeStreaming, exposeMusic, exposeCameras, exposeDomotics, windowsDataDir, githubRepo, releaseTag);

  const updated = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  const configPayload = {
    tailnetHostname: String(updated.tailnet_hostname),
    funnelEnabled: Boolean(updated.funnel_enabled),
    funnelPort: Number(updated.funnel_port),
    exposeCloud: Boolean(updated.expose_cloud),
    exposeStreaming: Boolean(updated.expose_streaming),
    exposeMusic: Boolean(updated.expose_music),
    exposeCameras: Boolean(updated.expose_cameras),
    exposeDomotics: Boolean(updated.expose_domotics),
    windowsDataDir: String(updated.windows_data_dir),
    githubRepo: String(updated.github_repo || 'mon-compte/sysnest'),
    releaseTag: String(updated.release_tag || 'v1.0.0'),
    updatedAt: String(updated.updated_at),
  };
  broadcastEvent('tailscale:updated', configPayload);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Tailscale', `Configuration Funnel mise à jour (${configPayload.tailnetHostname}:${configPayload.funnelPort}).`);
  res.json(configPayload);
});

app.get('/api/releases/notes', requireMediaQueryOrBearerAuth, (_req, res) => {
  const notesPath = path.resolve(process.cwd(), 'RELEASE_NOTES.md');
  if (!fs.existsSync(notesPath)) {
    res.status(404).json({ error: 'Notes de version introuvables.' });
    return;
  }
  res.download(notesPath, 'RELEASE_NOTES.md');
});

// ==================== USER PREFERENCES & SYSTEM BACKUP ====================
app.get('/api/preferences', requireAuth, (req: AuthenticatedRequest, res) => {
  const row = db
    .prepare('SELECT prefs_json FROM user_preferences WHERE user_id = ?')
    .get(req.user!.id) as { prefs_json: string } | undefined;
  try {
    const parsed = row ? JSON.parse(row.prefs_json) : {};
    res.json(typeof parsed === 'object' && parsed !== null ? parsed : {});
  } catch {
    res.json({});
  }
});

app.put('/api/preferences', requireAuth, (req: AuthenticatedRequest, res) => {
  const incoming = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const row = db
    .prepare('SELECT prefs_json FROM user_preferences WHERE user_id = ?')
    .get(req.user!.id) as { prefs_json: string } | undefined;

  let current: Record<string, unknown> = {};
  try {
    if (row) current = JSON.parse(row.prefs_json) || {};
  } catch {
    current = {};
  }

  const sanitized: Record<string, unknown> = { ...current };
  if (typeof incoming.darkMode === 'boolean') sanitized.darkMode = incoming.darkMode;
  if (typeof incoming.minimalTaskbar === 'boolean') sanitized.minimalTaskbar = incoming.minimalTaskbar;
  if (typeof incoming.activeTab === 'string') sanitized.activeTab = incoming.activeTab.slice(0, 32);
  if (typeof incoming.cloudFolder === 'string') sanitized.cloudFolder = incoming.cloudFolder.slice(0, 200);
  if (typeof incoming.domoticsFilter === 'string') sanitized.domoticsFilter = incoming.domoticsFilter.slice(0, 24);
  if (typeof incoming.streamingFilterFav === 'boolean') sanitized.streamingFilterFav = incoming.streamingFilterFav;

  db.prepare(
    `INSERT INTO user_preferences (user_id, prefs_json, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = datetime('now')`
  ).run(req.user!.id, JSON.stringify(sanitized));

  res.json(sanitized);
});

app.get('/api/system/backup/status', requireAuth, (_req, res) => {
  res.json(getBackupSummary());
});

app.post('/api/system/backup/snapshot', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const file = createSqliteSnapshotBackup('manuel');
  if (!file) {
    res.status(500).json({ error: 'Impossible de créer la sauvegarde SQLite locale.' });
    return;
  }
  logActivity(req.user!.username, req.user!.clientPlatform, 'Système', `Sauvegarde locale créée (${file}).`);
  res.json({ ok: true, file, summary: getBackupSummary() });
});

app.get('/api/system/backup', requireAuth, requireAdmin, (_req, res) => {
  const tailscale = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown> | undefined;
  const integrations = db
    .prepare('SELECT tapo_email, camera_default_user FROM integrations_config WHERE id = 1')
    .get() as Record<string, unknown> | undefined;
  const devices = db
    .prepare(
      `SELECT COALESCE(NULLIF(name_override, ''), name) AS name,
              brand, category, room, ip_address, mac_address, status, is_on, power_watts, brightness,
              color_temp, signal_dbm, wifi_band, bandwidth_mbps, stream_url, snapshot_url, motion_enabled,
              ptz_pan, ptz_tilt, night_mode, qos_priority, source, external_id, model, auth_user
       FROM devices`
    )
    .all();
  const routines = db
    .prepare('SELECT name, trigger_phrase, echo_device, actions_summary, enabled FROM alexa_routines')
    .all();
  const containers = db
    .prepare('SELECT name, container_name, category, https_url, local_port, notes FROM containers')
    .all();
  const preferences = db.prepare('SELECT user_id, prefs_json FROM user_preferences').all();

  const payload = {
    format: 'sysnest-backup-v1',
    exportedAt: new Date().toISOString(),
    summary: getBackupSummary(),
    tailscaleConfig: tailscale || null,
    integrations: integrations || null,
    devices,
    routines,
    containers,
    preferences,
  };

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="sysnest-config-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

app.post('/api/system/restore', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || body.format !== 'sysnest-backup-v1') {
    res.status(400).json({ error: 'Format de sauvegarde SysNest invalide.' });
    return;
  }

  createSqliteSnapshotBackup('pre-restore');

  let restoredDevices = 0;
  let restoredContainers = 0;
  let restoredRoutines = 0;

  const restoreTxn = db.transaction(() => {
    const ts = body.tailscaleConfig as Record<string, unknown> | undefined;
    if (ts && typeof ts === 'object') {
      const host = normalizeTailscaleHostInput(String(ts.tailnet_hostname || '')).hostname;
      if (host) {
        db.prepare(
          `UPDATE tailscale_config
           SET tailnet_hostname = ?, funnel_enabled = ?, funnel_port = ?, expose_cloud = ?,
               expose_streaming = ?, expose_music = ?, expose_cameras = ?, expose_domotics = ?,
               windows_data_dir = ?, github_repo = ?, release_tag = ?, updated_at = datetime('now')
           WHERE id = 1`
        ).run(
          host,
          Number(ts.funnel_enabled ?? 1),
          Number(ts.funnel_port ?? 443),
          Number(ts.expose_cloud ?? 1),
          Number(ts.expose_streaming ?? 1),
          Number(ts.expose_music ?? 1),
          Number(ts.expose_cameras ?? 1),
          Number(ts.expose_domotics ?? 1),
          String(ts.windows_data_dir || 'C:\\SysNest\\data').slice(0, 180),
          String(ts.github_repo || 'mon-compte/sysnest').slice(0, 120),
          String(ts.release_tag || 'v1.0.0').slice(0, 32)
        );
      }
    }

    const integ = body.integrations as Record<string, unknown> | undefined;
    if (integ && typeof integ === 'object') {
      const tapoEmail = typeof integ.tapo_email === 'string' ? integ.tapo_email.trim().slice(0, 120) : '';
      const camUser = typeof integ.camera_default_user === 'string' ? integ.camera_default_user.trim().slice(0, 80) : '';
      db.prepare(
        `UPDATE integrations_config
         SET tapo_email = CASE WHEN ? != '' THEN ? ELSE tapo_email END,
             camera_default_user = CASE WHEN ? != '' THEN ? ELSE camera_default_user END,
             updated_at = datetime('now')
         WHERE id = 1`
      ).run(tapoEmail, tapoEmail, camUser, camUser);
    }

    const devs = Array.isArray(body.devices) ? (body.devices as Array<Record<string, unknown>>) : [];
    for (const d of devs) {
      const name = typeof d.name === 'string' ? d.name.trim().slice(0, 80) : '';
      const brand = String(d.brand || '');
      const category = String(d.category || '');
      if (!name || !['tapo', 'tplink', 'alexa', 'camera', 'wifi_client'].includes(brand)) continue;
      if (!['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client'].includes(category)) continue;

      const ip = String(d.ip_address || '').trim().slice(0, 45);
      const mac = String(d.mac_address || '').trim().slice(0, 24);
      const extId = String(d.external_id || '').trim().slice(0, 80);
      const existing = db
        .prepare('SELECT id FROM devices WHERE (external_id != \'\' AND external_id = ?) OR (ip_address = ? AND name = ?)')
        .get(extId, ip, name) as { id: number } | undefined;
      if (!existing) {
        db.prepare(
          `INSERT INTO devices (
            name, brand, category, room, ip_address, mac_address, status, is_on, power_watts, brightness,
            color_temp, signal_dbm, wifi_band, bandwidth_mbps, stream_url, snapshot_url, motion_enabled,
            ptz_pan, ptz_tilt, night_mode, qos_priority, source, external_id, model, auth_user
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          name,
          brand,
          category,
          String(d.room || 'Salon').slice(0, 50),
          ip || '192.168.1.99',
          mac || '00:11:22:33:44:55',
          ['online', 'offline', 'standby'].includes(String(d.status)) ? String(d.status) : 'online',
          Number(d.is_on ?? 1),
          Number(d.power_watts ?? 0),
          Number(d.brightness ?? 100),
          Number(d.color_temp ?? 4000),
          Number(d.signal_dbm ?? -52),
          String(d.wifi_band || '2.4 GHz').slice(0, 16),
          Number(d.bandwidth_mbps ?? 0),
          isSafeHttpOrRtspUrl(String(d.stream_url || '')) ? String(d.stream_url || '').slice(0, 250) : '',
          isSafeHttpOrRtspUrl(String(d.snapshot_url || '')) ? String(d.snapshot_url || '').slice(0, 250) : '',
          Number(d.motion_enabled ?? 1),
          Number(d.ptz_pan ?? 0),
          Number(d.ptz_tilt ?? 0),
          Number(d.night_mode ?? 0),
          ['normal', 'high', 'blocked'].includes(String(d.qos_priority)) ? String(d.qos_priority) : 'normal',
          String(d.source || 'manual').slice(0, 24),
          extId,
          String(d.model || '').slice(0, 60),
          String(d.auth_user || '').slice(0, 80)
        );
        restoredDevices += 1;
      }
    }

    const conts = Array.isArray(body.containers) ? (body.containers as Array<Record<string, unknown>>) : [];
    for (const c of conts) {
      const name = typeof c.name === 'string' ? c.name.trim().slice(0, 80) : '';
      const urlCheck = validateContainerHttpsUrl(String(c.https_url || ''));
      if (!name || !urlCheck.ok) continue;
      const existing = db.prepare('SELECT id FROM containers WHERE https_url = ?').get(urlCheck.url);
      if (!existing) {
        const cat = ['web', 'media', 'cloud', 'domotics', 'infra', 'other'].includes(String(c.category))
          ? String(c.category)
          : 'web';
        db.prepare(
          `INSERT INTO containers (name, container_name, category, https_url, local_port, notes)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(
          name,
          String(c.container_name || '').slice(0, 80),
          cat,
          urlCheck.url,
          Math.max(1, Math.min(65535, Number(c.local_port) || 443)),
          String(c.notes || '').slice(0, 300)
        );
        restoredContainers += 1;
      }
    }

    const rts = Array.isArray(body.routines) ? (body.routines as Array<Record<string, unknown>>) : [];
    for (const r of rts) {
      const name = typeof r.name === 'string' ? r.name.trim().slice(0, 80) : '';
      if (!name) continue;
      const existing = db.prepare('SELECT id FROM alexa_routines WHERE name = ?').get(name);
      if (!existing) {
        db.prepare(
          `INSERT INTO alexa_routines (name, trigger_phrase, echo_device, actions_summary, enabled)
           VALUES (?, ?, ?, ?, ?)`
        ).run(
          name,
          String(r.trigger_phrase || '').slice(0, 120),
          String(r.echo_device || '').slice(0, 80),
          String(r.actions_summary || '').slice(0, 240),
          Number(r.enabled ?? 1)
        );
        restoredRoutines += 1;
      }
    }

    const prefs = Array.isArray(body.preferences) ? (body.preferences as Array<Record<string, unknown>>) : [];
    for (const p of prefs) {
      const uid = Number(p.user_id);
      const jsonStr = typeof p.prefs_json === 'string' ? p.prefs_json : '';
      if (!Number.isInteger(uid) || uid < 0 || !jsonStr) continue;
      db.prepare(
        `INSERT INTO user_preferences (user_id, prefs_json, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = datetime('now')`
      ).run(uid, jsonStr);
    }
  });

  restoreTxn();
  broadcastEvent('devices:reload', {});
  broadcastEvent('tailscale:updated', {});
  logActivity(
    req.user!.username,
    req.user!.clientPlatform,
    'Système',
    `Configuration restaurée (${restoredDevices} appareils, ${restoredContainers} containers, ${restoredRoutines} routines).`
  );
  res.json({ ok: true, restoredDevices, restoredContainers, restoredRoutines });
});

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    const localDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
    const bundledDist = path.resolve(localDir, 'dist');
    const cwdDist = path.resolve(process.cwd(), 'dist');
    const distDir = fs.existsSync(path.join(bundledDist, 'index.html')) ? bundledDist : cwdDist;
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
        ws: {
          server,
          path: '/__vite_hmr',
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SysNest local server listening on http://0.0.0.0:${PORT}`);
    initAlexaAutoReconnect();
    startSmartActionsScheduler();
    startWifiAutoScanScheduler();
  });
}

startServer().catch((err) => {
  console.error('Failed to start SysNest server:', err);
  process.exit(1);
});

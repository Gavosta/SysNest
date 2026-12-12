import 'dotenv/config';
import express from 'express';
import http from 'http';
import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';
import { db, CLOUD_DIR, MEDIA_DIR } from './server/db.ts';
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
import type {
  ClientPlatform,
  ConnectedClient,
  DeviceBrand,
  DeviceCategory,
  DeviceStatus,
  HomeDevice,
  QosPriority,
} from './src/types.ts';

const PORT = Number(process.env.HUB_PORT || process.env.PORT || 3000);
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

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
}
const activeSessions = new Map<string, WsSession>();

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

function mapDeviceRow(r: Record<string, unknown>): HomeDevice {
  return {
    id: Number(r.id),
    name: String(r.name),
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
    signalDbm: Number(r.signal_dbm),
    wifiBand: String(r.wifi_band),
    bandwidthMbps: Number(r.bandwidth_mbps),
    streamUrl: String(r.stream_url || ''),
    snapshotUrl: String(r.snapshot_url || ''),
    motionEnabled: Boolean(r.motion_enabled),
    ptzPan: Number(r.ptz_pan),
    ptzTilt: Number(r.ptz_tilt),
    nightMode: Boolean(r.night_mode),
    qosPriority: (r.qos_priority as QosPriority) || 'normal',
    updatedAt: String(r.updated_at),
  };
}

function getAllDevices(): HomeDevice[] {
  const rows = db.prepare('SELECT * FROM devices ORDER BY brand, id').all() as Record<string, unknown>[];
  return rows.map(mapDeviceRow);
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
  const host = String(req.headers.host || '').toLowerCase();
  const hasTsHeader = Boolean(req.headers['tailscale-user-login']);
  return hasTsHeader || host.includes('.ts.net');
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

  activeSessions.set(clientId, { ws, client: clientInfo });
  broadcastEvent('clients:update', getConnectedClients());

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; platform?: ClientPlatform };
      if (msg.type === 'client:platform' && msg.platform) {
        const session = activeSessions.get(clientId);
        if (session) {
          session.client.platform = detectClientPlatform(undefined, msg.platform);
          broadcastEvent('clients:update', getConnectedClients());
        }
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
      }
    } catch {
      // Ignore malformed WS packets
    }
  });

  ws.on('close', () => {
    activeSessions.delete(clientId);
    broadcastEvent('clients:update', getConnectedClients());
  });
});

// ==================== AUTH ROUTES ====================
app.get('/api/auth/status', (_req, res) => {
  const userCount = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const envPasscodeActive = Boolean(process.env.HUB_ADMIN_PASSCODE?.trim());
  res.json({
    needsSetup: userCount === 0 && !envPasscodeActive,
    envPasscodeActive,
    hasUsers: userCount > 0,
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
    logActivity(username, platform, 'Sécurité', `Compte administrateur local « ${username} » initialisé.`);
    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({ error: 'Ce nom d’utilisateur existe déjà.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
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
  logActivity(user.username, platform, 'Sécurité', `Session ouverte depuis ${platform}.`);
  res.json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user, connectedClients: getConnectedClients() });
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
    logActivity(req.user!.username, req.user!.clientPlatform, 'Sécurité', `Nouvel accès créé pour « ${username} ».`);
    res.status(201).json({ id: Number(info.lastInsertRowid), username, displayName, role });
  } catch {
    res.status(409).json({ error: 'Ce nom d’utilisateur existe déjà.' });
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
  db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  res.json({ ok: true });
});

// ==================== ANALYTICS & TELEMETRY ====================
app.get('/api/dashboard/overview', requireAuth, (_req, res) => {
  const cpus = os.cpus();
  const loadAvg = os.loadavg()[0] || 0;
  const cpuLoadPercent = Math.min(99, Math.max(4, Math.round((loadAvg / Math.max(1, cpus.length)) * 100) || 18));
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
  const totalBandwidthMbps = Number(devices.filter((d) => d.brand !== 'tplink').reduce((acc, d) => acc + d.bandwidthMbps, 0).toFixed(1));

  const cloudAgg = db.prepare('SELECT COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as total_bytes FROM cloud_files WHERE is_folder = 0').get() as {
    cnt: number;
    total_bytes: number;
  };
  const videoCount = (db.prepare("SELECT COUNT(*) as cnt FROM media_items WHERE type = 'video'").get() as { cnt: number }).cnt;
  const musicCount = (db.prepare("SELECT COUNT(*) as cnt FROM media_items WHERE type = 'music'").get() as { cnt: number }).cnt;

  const logs = db
    .prepare('SELECT id, actor, client_type, category, message, created_at FROM activity_logs ORDER BY id DESC LIMIT 18')
    .all() as Array<{ id: number; actor: string; client_type: string; category: string; message: string; created_at: string }>;

  const trafficSeries = [
    { hour: '02h', streamingMbps: 8, cloudMbps: 24, iotMbps: 3 },
    { hour: '06h', streamingMbps: 4, cloudMbps: 12, iotMbps: 3 },
    { hour: '10h', streamingMbps: 16, cloudMbps: 42, iotMbps: 5 },
    { hour: '14h', streamingMbps: 28, cloudMbps: 36, iotMbps: 7 },
    { hour: '18h', streamingMbps: 64, cloudMbps: 31, iotMbps: 11 },
    { hour: '21h', streamingMbps: 92, cloudMbps: 19, iotMbps: 12 },
    { hour: 'Maint.', streamingMbps: Math.max(12, Math.round(totalBandwidthMbps * 0.52)), cloudMbps: 22, iotMbps: 10 },
  ];

  const cloudGb = Number(Math.max(1.4, cloudAgg.total_bytes / 1024 ** 3 + 18.4).toFixed(1));
  const videoGb = Number((videoCount * 14.2 + 42).toFixed(1));
  const musicGb = Number((musicCount * 0.45 + 12.6).toFixed(1));
  const camGb = Number((camerasOnline * 24.5 + 16).toFixed(1));
  const totalStorageGb = cloudGb + videoGb + musicGb + camGb;

  res.json({
    analytics: {
      telemetry: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        cpuModel: cpus[0]?.model || 'Processeur Hôte',
        cpuCores: cpus.length,
        cpuLoadPercent,
        ramTotalGb,
        ramUsedGb,
        ramPercent,
        uptimeSeconds: Math.floor(os.uptime()),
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
        { label: 'Serveur Streaming Vidéo', gb: videoGb, percent: Math.round((videoGb / totalStorageGb) * 100) },
        { label: 'Captures Caméras IP', gb: camGb, percent: Math.round((camGb / totalStorageGb) * 100) },
        { label: 'Cloud Personnel Local', gb: cloudGb, percent: Math.round((cloudGb / totalStorageGb) * 100) },
        { label: 'Bibliothèque Musique', gb: musicGb, percent: Math.round((musicGb / totalStorageGb) * 100) },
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

// ==================== DEVICES & DOMOTICS (TAPO, TP-LINK, ALEXA, CAMERAS, WIFI) ====================
app.get('/api/devices', requireAuth, (_req, res) => {
  res.json(getAllDevices());
});

app.post('/api/devices', requireAuth, (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
  const brand = req.body?.brand as DeviceBrand;
  const category = req.body?.category as DeviceCategory;
  const room = typeof req.body?.room === 'string' ? req.body.room.trim().slice(0, 50) : 'Salon';
  const ipAddress = typeof req.body?.ipAddress === 'string' ? req.body.ipAddress.trim().slice(0, 45) : '192.168.1.99';
  const macAddress = typeof req.body?.macAddress === 'string' ? req.body.macAddress.trim().slice(0, 24) : '00:11:22:33:44:55';
  const wifiBand = typeof req.body?.wifiBand === 'string' ? req.body.wifiBand.trim().slice(0, 16) : '2.4 GHz';
  const streamUrl = typeof req.body?.streamUrl === 'string' ? req.body.streamUrl.trim().slice(0, 250) : '';

  if (!name || !['tapo', 'tplink', 'alexa', 'camera', 'wifi_client'].includes(brand) || !['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client'].includes(category)) {
    res.status(400).json({ error: 'Paramètres d’appareil invalides.' });
    return;
  }
  if (!isSafeHttpOrRtspUrl(streamUrl)) {
    res.status(400).json({ error: 'URL de flux invalide (http, https ou rtsp uniquement).' });
    return;
  }

  const snapshotUrl = brand === 'camera' ? '/src/assets/images/cam_living_room_1797114697387.jpg' : '';
  const info = db
    .prepare(
      `INSERT INTO devices (name, brand, category, room, ip_address, mac_address, status, is_on, power_watts, wifi_band, stream_url, snapshot_url)
       VALUES (?, ?, ?, ?, ?, ?, 'online', 1, ?, ?, ?, ?)`
    )
    .run(name, brand, category, room, ipAddress, macAddress, category === 'plug' ? 18.0 : 4.5, wifiBand, streamUrl, snapshotUrl);

  const created = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(info.lastInsertRowid) as Record<string, unknown>);
  broadcastEvent('device:created', created);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', `Appareil ajouté : ${created.name} (${created.ipAddress}).`);
  res.status(201).json(created);
});

app.patch('/api/devices/:id', requireAuth, (req: AuthenticatedRequest, res) => {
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

  const isOn = typeof req.body?.isOn === 'boolean' ? (req.body.isOn ? 1 : 0) : Number(existing.is_on);
  const brightness = typeof req.body?.brightness === 'number' ? Math.max(1, Math.min(100, Math.round(req.body.brightness))) : Number(existing.brightness);
  const colorTemp = typeof req.body?.colorTemp === 'number' ? Math.max(2200, Math.min(6500, Math.round(req.body.colorTemp))) : Number(existing.color_temp);
  const motionEnabled = typeof req.body?.motionEnabled === 'boolean' ? (req.body.motionEnabled ? 1 : 0) : Number(existing.motion_enabled);
  const nightMode = typeof req.body?.nightMode === 'boolean' ? (req.body.nightMode ? 1 : 0) : Number(existing.night_mode);
  const ptzPan = typeof req.body?.ptzPan === 'number' ? Math.max(-180, Math.min(180, Math.round(req.body.ptzPan))) : Number(existing.ptz_pan);
  const ptzTilt = typeof req.body?.ptzTilt === 'number' ? Math.max(-45, Math.min(45, Math.round(req.body.ptzTilt))) : Number(existing.ptz_tilt);
  const qosPriority = ['normal', 'high', 'blocked'].includes(req.body?.qosPriority) ? req.body.qosPriority : String(existing.qos_priority);
  const status = qosPriority === 'blocked' ? 'standby' : (['online', 'offline', 'standby'].includes(req.body?.status) ? req.body.status : String(existing.status));

  let powerWatts = Number(existing.power_watts);
  if (typeof req.body?.isOn === 'boolean' && existing.category === 'bulb') {
    powerWatts = isOn ? Number(((brightness / 100) * 9.5).toFixed(1)) : 0.3;
  } else if (typeof req.body?.isOn === 'boolean' && existing.category === 'plug') {
    powerWatts = isOn ? (powerWatts > 1 ? powerWatts : 45.0) : 0.4;
  }

  db.prepare(`
    UPDATE devices
    SET is_on = ?, brightness = ?, color_temp = ?, motion_enabled = ?, night_mode = ?,
        ptz_pan = ?, ptz_tilt = ?, qos_priority = ?, status = ?, power_watts = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(isOn, brightness, colorTemp, motionEnabled, nightMode, ptzPan, ptzTilt, qosPriority, status, powerWatts, id);

  const updated = mapDeviceRow(db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown>);
  broadcastEvent('device:updated', updated);
  logActivity(req.user!.username, req.user!.clientPlatform, updated.brand === 'camera' ? 'Caméras' : 'Domotique', `Mise à jour de ${updated.name} (${updated.isOn ? 'Actif' : 'Arrêt'}).`);
  res.json(updated);
});

app.delete('/api/devices/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT name FROM devices WHERE id = ?').get(id) as { name: string } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Appareil introuvable.' });
    return;
  }
  db.prepare('DELETE FROM devices WHERE id = ?').run(id);
  broadcastEvent('device:deleted', { id });
  logActivity(req.user!.username, req.user!.clientPlatform, 'Domotique', `Appareil retiré : ${existing.name}.`);
  res.json({ ok: true });
});

app.post('/api/cameras/:id/snapshot', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const cam = db.prepare("SELECT * FROM devices WHERE id = ? AND brand = 'camera'").get(id) as Record<string, unknown> | undefined;
  if (!cam) {
    res.status(404).json({ error: 'Caméra introuvable.' });
    return;
  }
  const mapped = mapDeviceRow(cam);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Caméras', `Capture instantanée enregistrée pour ${mapped.name}.`);
  res.json({ ok: true, capturedAt: new Date().toISOString(), camera: mapped });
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
    }))
  );
});

app.post('/api/routines/:id/run', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const routine = db.prepare('SELECT * FROM alexa_routines WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!routine) {
    res.status(404).json({ error: 'Routine introuvable.' });
    return;
  }

  const runTxn = db.transaction(() => {
    db.prepare("UPDATE alexa_routines SET last_run_at = datetime('now') WHERE id = ?").run(id);
    if (String(routine.name).includes('Cinéma')) {
      db.prepare("UPDATE devices SET is_on = 1, brightness = 20, power_watts = 2.1, updated_at = datetime('now') WHERE name LIKE '%Salon%' AND category = 'bulb'").run();
      db.prepare("UPDATE devices SET is_on = 1, power_watts = 64.2, updated_at = datetime('now') WHERE name LIKE '%Home Cinéma%'").run();
    } else if (String(routine.name).includes('Départ')) {
      db.prepare("UPDATE devices SET is_on = 0, power_watts = 0.3, updated_at = datetime('now') WHERE category = 'bulb'").run();
      db.prepare("UPDATE devices SET motion_enabled = 1, updated_at = datetime('now') WHERE brand = 'camera'").run();
    } else if (String(routine.name).includes('Nuit')) {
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
  };
  broadcastEvent('routine:executed', routinePayload);
  logActivity(req.user!.username, req.user!.clientPlatform, 'Alexa', `Routine Alexa « ${routinePayload.name} » déclenchée.`);
  res.json(routinePayload);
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

  const coverUrl = mediaType === 'music'
    ? '/src/assets/images/album_cover_ambient_1797114692784.jpg'
    : '/src/assets/images/media_poster_horizon_1797114692442.jpg';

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

  db.prepare(`
    UPDATE playback_sync
    SET active_media_id = ?, is_playing = ?, position_sec = ?, volume = ?, target_device = ?, updated_by = ?, updated_at = datetime('now')
    WHERE id = 1
  `).run(activeMediaId, isPlaying, positionSec, volume, targetDevice, `${req.user!.username} (${req.user!.clientPlatform})`);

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

// ==================== TAILSCALE & FUNNEL CONFIG ====================
app.get('/api/tailscale', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  const forwarded = req.headers['x-forwarded-for'];
  const clientIp = (Array.isArray(forwarded) ? forwarded[0] : (forwarded?.split(',')[0] || req.socket.remoteAddress || '')).replace('::ffff:', '');
  const detectedTailscale = isRequestViaTailscale(req);
  const host = String(req.headers.host || 'localhost:3000');

  res.json({
    config: {
      tailnetHostname: String(row.tailnet_hostname),
      funnelEnabled: Boolean(row.funnel_enabled),
      funnelPort: Number(row.funnel_port),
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
      currentHost: host,
      clientIp,
      protocol: req.protocol,
    },
  });
});

app.put('/api/tailscale', requireAuth, (req: AuthenticatedRequest, res) => {
  const current = db.prepare('SELECT * FROM tailscale_config WHERE id = 1').get() as Record<string, unknown>;
  const rawHost = typeof req.body?.tailnetHostname === 'string' ? req.body.tailnetHostname.trim().toLowerCase() : String(current.tailnet_hostname);
  const tailnetHostname = rawHost.replace(/[^a-z0-9.-]/g, '').slice(0, 120) || 'sysnest-windows.tailnet.ts.net';
  const funnelEnabled = typeof req.body?.funnelEnabled === 'boolean' ? (req.body.funnelEnabled ? 1 : 0) : Number(current.funnel_enabled);
  const funnelPort = [443, 8443, 10000].includes(Number(req.body?.funnelPort)) ? Number(req.body.funnelPort) : Number(current.funnel_port);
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

async function startServer(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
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
  });
}

startServer().catch((err) => {
  console.error('Failed to start SysNest server:', err);
  process.exit(1);
});

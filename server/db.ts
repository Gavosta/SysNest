import { createRequire } from 'node:module';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteAdapter {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const localRequire: NodeRequire =
  typeof require === 'function'
    ? require
    : createRequire(path.join(process.cwd(), 'package.json'));

function openSqliteDatabase(dbPath: string): SqliteAdapter {
  let nodeSqliteError: unknown;
  try {
    const sqliteModule = localRequire('node:sqlite') as {
      DatabaseSync?: new (filePath: string) => SqliteAdapter;
    };
    if (sqliteModule?.DatabaseSync) {
      return new sqliteModule.DatabaseSync(dbPath);
    }
  } catch (err) {
    nodeSqliteError = err;
  }

  try {
    const BetterSqlite3 = localRequire('better-sqlite3') as new (filePath: string) => SqliteAdapter;
    return new BetterSqlite3(dbPath);
  } catch (betterSqliteError) {
    const nodeMsg = nodeSqliteError instanceof Error ? nodeSqliteError.message : String(nodeSqliteError || 'indisponible');
    const betterMsg = betterSqliteError instanceof Error ? betterSqliteError.message : String(betterSqliteError);
    throw new Error(`Impossible d'ouvrir la base SQLite (node:sqlite: ${nodeMsg}; better-sqlite3: ${betterMsg})`);
  }
}

export const DATA_DIR = path.resolve(process.env.SYSNEST_DATA_DIR || path.join(process.cwd(), 'data'));
export const CLOUD_DIR = path.resolve(DATA_DIR, 'cloud');
export const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
export const BACKUPS_DIR = path.resolve(DATA_DIR, 'backups');
const DB_PATH = path.resolve(DATA_DIR, 'sysnest.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CLOUD_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });

const rawDb = openSqliteDatabase(DB_PATH);

export const db = {
  exec(sql: string) {
    return rawDb.exec(sql);
  },
  pragma(statement: string) {
    try {
      rawDb.exec(`PRAGMA ${statement}`);
    } catch {
      // Ignore unsupported pragma in container runtime
    }
  },
  prepare(sql: string) {
    const stmt = rawDb.prepare(sql);
    const normalize = (params: unknown[]) => params.map((p) => (p === undefined ? null : p));
    return {
      get(...params: unknown[]) {
        return stmt.get(...normalize(params));
      },
      all(...params: unknown[]) {
        return stmt.all(...normalize(params));
      },
      run(...params: unknown[]) {
        return stmt.run(...normalize(params));
      },
    };
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  transaction<T extends (...args: any[]) => any>(fn: T): T {
    return ((...args: Parameters<T>) => {
      rawDb.exec('BEGIN');
      try {
        const result = fn(...args);
        rawDb.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    }) as T;
  },
};

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_override TEXT NOT NULL DEFAULT '',
    brand TEXT NOT NULL CHECK(brand IN ('tapo', 'tplink', 'alexa', 'camera', 'wifi_client')),
    category TEXT NOT NULL CHECK(category IN ('plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client')),
    room TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    mac_address TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('online', 'offline', 'standby')) DEFAULT 'online',
    is_on INTEGER NOT NULL DEFAULT 1,
    power_watts REAL NOT NULL DEFAULT 0,
    brightness INTEGER NOT NULL DEFAULT 100,
    color_temp INTEGER NOT NULL DEFAULT 4000,
    color_hex TEXT NOT NULL DEFAULT '',
    hue INTEGER,
    saturation INTEGER,
    signal_dbm INTEGER NOT NULL DEFAULT -52,
    wifi_band TEXT NOT NULL DEFAULT '5 GHz',
    bandwidth_mbps REAL NOT NULL DEFAULT 0,
    stream_url TEXT NOT NULL DEFAULT '',
    snapshot_url TEXT NOT NULL DEFAULT '',
    motion_enabled INTEGER NOT NULL DEFAULT 1,
    privacy_mode INTEGER NOT NULL DEFAULT 0,
    ptz_pan INTEGER NOT NULL DEFAULT 0,
    ptz_tilt INTEGER NOT NULL DEFAULT 0,
    night_mode INTEGER NOT NULL DEFAULT 0,
    qos_priority TEXT NOT NULL CHECK(qos_priority IN ('normal', 'high', 'blocked')) DEFAULT 'normal',
    source TEXT NOT NULL DEFAULT 'manual',
    external_id TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    groups_json TEXT NOT NULL DEFAULT '[]',
    auth_user TEXT NOT NULL DEFAULT '',
    auth_pass TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tv_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    brand TEXT NOT NULL CHECK(brand IN ('fire_tv', 'samsung')),
    ip_address TEXT NOT NULL,
    mac_address TEXT NOT NULL,
    control_port INTEGER NOT NULL DEFAULT 8002,
    samsung_token_encrypted TEXT NOT NULL DEFAULT '',
    samsung_certificate_encrypted TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (brand, ip_address)
  );

  CREATE TABLE IF NOT EXISTS camera_recording_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    storage_mount TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS camera_recordings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id INTEGER NOT NULL,
    camera_name TEXT NOT NULL,
    storage_mount TEXT NOT NULL,
    file_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('recording', 'complete', 'error', 'interrupted')),
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS integrations_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    tapo_email TEXT NOT NULL DEFAULT '',
    tapo_password TEXT NOT NULL DEFAULT '',
    camera_default_user TEXT NOT NULL DEFAULT '',
    camera_default_pass TEXT NOT NULL DEFAULT '',
    last_lan_scan_at TEXT,
    last_tapo_sync_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS home_assistant_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    base_url TEXT NOT NULL DEFAULT '',
    access_token TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alexa_remote_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    amazon_page TEXT NOT NULL DEFAULT 'amazon.ca',
    registration_data_encrypted TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS gigahub_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    host TEXT NOT NULL DEFAULT '192.168.2.1',
    username TEXT NOT NULL DEFAULT 'admin',
    password_encrypted TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alexa_routines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    trigger_phrase TEXT NOT NULL,
    echo_device TEXT NOT NULL,
    actions_summary TEXT NOT NULL,
    last_run_at TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'local',
    external_id TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS device_groups (
    id TEXT PRIMARY KEY,
    external_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    ecosystem TEXT NOT NULL CHECK(ecosystem IN ('tapo', 'alexa', 'home_assistant', 'local')),
    member_ids_json TEXT NOT NULL DEFAULT '[]',
    alexa_entity_ids_json TEXT NOT NULL DEFAULT '[]',
    sync_config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS media_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('video', 'music')),
    artist_or_director TEXT NOT NULL,
    album_or_series TEXT NOT NULL,
    genre TEXT NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 180,
    file_path TEXT NOT NULL DEFAULT '',
    cover_url TEXT NOT NULL DEFAULT '',
    resolution_or_bitrate TEXT NOT NULL DEFAULT '1080p',
    progress_sec INTEGER NOT NULL DEFAULT 0,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    play_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS playback_sync (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    active_media_id INTEGER,
    is_playing INTEGER NOT NULL DEFAULT 0,
    position_sec INTEGER NOT NULL DEFAULT 0,
    volume INTEGER NOT NULL DEFAULT 75,
    target_device TEXT NOT NULL DEFAULT 'PC Windows Principal',
    updated_by TEXT NOT NULL DEFAULT 'système',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS media_play_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
    played_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, media_id)
  );

  CREATE TABLE IF NOT EXISTS cloud_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    relative_path TEXT NOT NULL DEFAULT '',
    folder TEXT NOT NULL DEFAULT '/',
    is_folder INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    owner_username TEXT NOT NULL DEFAULT 'admin',
    shared_tailscale INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tailscale_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    tailnet_hostname TEXT NOT NULL DEFAULT 'sysnest-windows.tailnet.ts.net',
    funnel_enabled INTEGER NOT NULL DEFAULT 1,
    funnel_port INTEGER NOT NULL DEFAULT 443,
    expose_cloud INTEGER NOT NULL DEFAULT 1,
    expose_streaming INTEGER NOT NULL DEFAULT 1,
    expose_music INTEGER NOT NULL DEFAULT 1,
    expose_cameras INTEGER NOT NULL DEFAULT 1,
    expose_domotics INTEGER NOT NULL DEFAULT 1,
    windows_data_dir TEXT NOT NULL DEFAULT 'C:\\SysNest\\data',
    github_repo TEXT NOT NULL DEFAULT 'mon-compte/sysnest',
    release_tag TEXT NOT NULL DEFAULT 'v1.0.0',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    client_type TEXT NOT NULL,
    category TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS remember_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL DEFAULT 'Navigateur',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS containers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    container_name TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'web' CHECK(category IN ('web', 'media', 'cloud', 'domotics', 'infra', 'other')),
    https_url TEXT NOT NULL,
    local_port INTEGER NOT NULL DEFAULT 443,
    status TEXT NOT NULL DEFAULT 'unknown' CHECK(status IN ('online', 'degraded', 'offline', 'unknown')),
    http_status INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    tls_valid INTEGER NOT NULL DEFAULT 0,
    tls_issuer TEXT NOT NULL DEFAULT '',
    tls_expires_at TEXT NOT NULL DEFAULT '',
    page_title TEXT NOT NULL DEFAULT '',
    server_header TEXT NOT NULL DEFAULT '',
    uptime_checks INTEGER NOT NULL DEFAULT 0,
    uptime_ok INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    last_checked_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_preferences (
    user_id INTEGER PRIMARY KEY,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS smart_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('shortcut', 'automation')),
    icon TEXT NOT NULL DEFAULT 'zap',
    enabled INTEGER NOT NULL DEFAULT 1,
    effective_time_json TEXT NOT NULL DEFAULT '{"mode":"always"}',
    triggers_json TEXT NOT NULL DEFAULT '[]',
    conditions_json TEXT NOT NULL DEFAULT '[]',
    actions_json TEXT NOT NULL DEFAULT '[]',
    sync_targets_json TEXT NOT NULL DEFAULT '{"alexa":true,"tapo":true,"tplink":true}',
    sync_status_json TEXT NOT NULL DEFAULT '{}',
    external_alexa_id TEXT NOT NULL DEFAULT '',
    external_tapo_id TEXT NOT NULL DEFAULT '',
    last_run_at TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    run_count INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'local' CHECK(source IN ('local', 'alexa', 'tapo')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS smart_action_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    smart_action_id INTEGER,
    action_name TEXT NOT NULL,
    action_kind TEXT NOT NULL CHECK(action_kind IN ('shortcut', 'automation')),
    trigger_source TEXT NOT NULL DEFAULT 'manual',
    actor TEXT NOT NULL DEFAULT 'système',
    status TEXT NOT NULL CHECK(status IN ('ok', 'partial', 'error')),
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS discovered_devices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mac_address TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    name TEXT NOT NULL,
    suggested_brand TEXT NOT NULL DEFAULT 'wifi_client',
    suggested_category TEXT NOT NULL DEFAULT 'client',
    model TEXT NOT NULL DEFAULT '',
    vendor TEXT NOT NULL DEFAULT '',
    protocol TEXT NOT NULL DEFAULT '',
    confidence TEXT NOT NULL DEFAULT 'low' CHECK(confidence IN ('high', 'medium', 'low')),
    ports_json TEXT NOT NULL DEFAULT '[]',
    external_id TEXT NOT NULL DEFAULT '',
    stream_url TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'added', 'ignored')),
    first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(mac_address, ip_address)
  );

`);

// Safe schema migration for existing sysnest.db files
try {
  const tsCols = db.prepare('PRAGMA table_info(tailscale_config)').all() as Array<{ name: string }>;
  if (!tsCols.some((c) => c.name === 'github_repo')) {
    db.exec("ALTER TABLE tailscale_config ADD COLUMN github_repo TEXT NOT NULL DEFAULT 'mon-compte/sysnest'");
  }
  if (!tsCols.some((c) => c.name === 'release_tag')) {
    db.exec("ALTER TABLE tailscale_config ADD COLUMN release_tag TEXT NOT NULL DEFAULT 'v1.0.0'");
  }

  const devCols = db.prepare('PRAGMA table_info(devices)').all() as Array<{ name: string }>;
  const existingNames = new Set(devCols.map((c) => c.name));
  if (!existingNames.has('source')) {
    db.exec("ALTER TABLE devices ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
  }
  if (!existingNames.has('name_override')) {
    db.exec("ALTER TABLE devices ADD COLUMN name_override TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('external_id')) {
    db.exec("ALTER TABLE devices ADD COLUMN external_id TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('model')) {
    db.exec("ALTER TABLE devices ADD COLUMN model TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('auth_user')) {
    db.exec("ALTER TABLE devices ADD COLUMN auth_user TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('auth_pass')) {
    db.exec("ALTER TABLE devices ADD COLUMN auth_pass TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('color_hex')) {
    db.exec("ALTER TABLE devices ADD COLUMN color_hex TEXT NOT NULL DEFAULT ''");
  }
  if (!existingNames.has('hue')) {
    db.exec('ALTER TABLE devices ADD COLUMN hue INTEGER');
  }
  if (!existingNames.has('saturation')) {
    db.exec('ALTER TABLE devices ADD COLUMN saturation INTEGER');
  }
  if (!existingNames.has('privacy_mode')) {
    db.exec('ALTER TABLE devices ADD COLUMN privacy_mode INTEGER NOT NULL DEFAULT 0');
  }
  if (!existingNames.has('groups_json')) {
    db.exec("ALTER TABLE devices ADD COLUMN groups_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!existingNames.has('description')) {
    db.exec("ALTER TABLE devices ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  }

  const routineCols = db.prepare('PRAGMA table_info(alexa_routines)').all() as Array<{ name: string }>;
  const routineNames = new Set(routineCols.map((c) => c.name));
  if (!routineNames.has('source')) {
    db.exec("ALTER TABLE alexa_routines ADD COLUMN source TEXT NOT NULL DEFAULT 'local'");
  }
  if (!routineNames.has('external_id')) {
    db.exec("ALTER TABLE alexa_routines ADD COLUMN external_id TEXT NOT NULL DEFAULT ''");
  }

  const groupCols = db.prepare('PRAGMA table_info(device_groups)').all() as Array<{ name: string }>;
  if (!groupCols.some((c) => c.name === 'sync_config_json')) {
    db.exec("ALTER TABLE device_groups ADD COLUMN sync_config_json TEXT NOT NULL DEFAULT '{}'");
  }
} catch {
  // Ignore migration errors
}

db.prepare(`
  INSERT OR IGNORE INTO integrations_config (id, tapo_email, tapo_password, camera_default_user, camera_default_pass)
  VALUES (1, '', '', '', '')
`).run();
db.prepare("INSERT OR IGNORE INTO camera_recording_config (id, storage_mount) VALUES (1, '')").run();
db.prepare(`
  INSERT OR IGNORE INTO gigahub_config (id, host, username, password_encrypted)
  VALUES (1, '192.168.2.1', 'admin', '')
`).run();

function ensureCoreDefaults(): void {
  db.prepare(`
    INSERT OR IGNORE INTO playback_sync (id, active_media_id, is_playing, position_sec, volume, target_device, updated_by)
    VALUES (1, NULL, 0, 0, 75, 'PC Windows Principal', 'système')
  `).run();

  db.prepare(`
    INSERT OR IGNORE INTO tailscale_config (id, tailnet_hostname, funnel_enabled, funnel_port, expose_cloud, expose_streaming, expose_music, expose_cameras, expose_domotics, windows_data_dir, github_repo, release_tag)
    VALUES (1, 'sysnest-windows.tailnet-home.ts.net', 1, 443, 1, 1, 1, 1, 1, 'C:\\SysNest\\data', 'mon-compte/sysnest', 'v1.0.0')
  `).run();
}

function purgeSeededDemoDataOnce(): void {
  const alreadyPurged = db
    .prepare("SELECT value FROM app_meta WHERE key = 'demo_purged_v1'")
    .get() as { value: string } | undefined;
  if (alreadyPurged?.value === '1') return;

  const purgeTxn = db.transaction(() => {
    db.prepare("DELETE FROM devices WHERE source = 'demo'").run();

    db.prepare(
      "DELETE FROM alexa_routines WHERE name IN ('Mode Cinéma Salon', 'Départ Maison Sécurisé', 'Mode Nuit & Veille')"
    ).run();

    db.prepare(
      `DELETE FROM media_items
       WHERE file_path = ''
         AND title IN (
           'Horizons Nordiques',
           'L’Atelier de Béton et de Lumière',
           'Session Nocturne — Fréquences Cuivrées',
           'Ondes d’Hiver sur le Réseau',
           'Dérive Thermique (Master Local)'
         )`
    ).run();

    db.prepare(
      `UPDATE playback_sync
       SET active_media_id = NULL, is_playing = 0, position_sec = 0
       WHERE id = 1
         AND active_media_id IS NOT NULL
         AND active_media_id NOT IN (SELECT id FROM media_items)`
    ).run();

    db.prepare(
      "DELETE FROM cloud_files WHERE is_folder = 0 AND name = 'Guide_Demarrage_Local.txt' AND relative_path = 'Guide_Demarrage_Local.txt'"
    ).run();

    db.prepare(
      `DELETE FROM cloud_files
       WHERE is_folder = 1
         AND folder = '/'
         AND name IN ('Sauvegardes Windows', 'Photos Mobile', 'Documents Maison')
         AND NOT EXISTS (
           SELECT 1 FROM cloud_files c
           WHERE c.folder = '/' || cloud_files.name
              OR c.folder LIKE '/' || cloud_files.name || '/%'
         )`
    ).run();

    db.prepare(
      `DELETE FROM activity_logs
       WHERE message IN (
         'Serveur local SysNest démarré et base SQLite initialisée.',
         'Configuration Tailscale Funnel prête sur le port 443.',
         'Routine « Mode Cinéma Salon » exécutée sur le réseau Wi-Fi local.'
       )`
    ).run();

    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('demo_purged_v1', '1')").run();
  });

  purgeTxn();

  const sampleNotePath = path.resolve(CLOUD_DIR, 'Guide_Demarrage_Local.txt');
  try {
    if (fs.existsSync(sampleNotePath)) {
      fs.unlinkSync(sampleNotePath);
    }
  } catch {
    // Ignore file cleanup errors
  }
}

function purgeKnownDemoDevicesOnce(): void {
  const alreadyPurged = db
    .prepare("SELECT value FROM app_meta WHERE key = 'demo_devices_purged_v1'")
    .get() as { value: string } | undefined;
  if (alreadyPurged?.value === '1') return;

  const purgeTxn = db.transaction(() => {
    db.prepare(
      `DELETE FROM devices
       WHERE source = 'demo'
          OR (name = 'Station Windows Server' AND ip_address = '192.168.1.10')
          OR (name = 'Smartphone Pixel / Mobile' AND ip_address = '192.168.1.24')
          OR (name = 'TV Salon 4K OLED' AND ip_address = '192.168.1.31')`
    ).run();
    db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('demo_devices_purged_v1', '1')").run();
  });
  purgeTxn();
}

export function getOrCreateSessionSecret(): string {
  const existing = db
    .prepare("SELECT value FROM app_meta WHERE key = 'session_secret'")
    .get() as { value: string } | undefined;
  if (existing?.value && existing.value.length >= 32) {
    return existing.value;
  }
  const secret = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('session_secret', ?)").run(secret);
  return secret;
}

export function createSqliteSnapshotBackup(tag = 'auto'): string | null {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
    const safeTag = tag.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 24) || 'auto';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `sysnest-${safeTag}-${stamp}.db`;
    const dest = path.resolve(BACKUPS_DIR, filename);
    fs.copyFileSync(DB_PATH, dest);

    const files = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('sysnest-') && f.endsWith('.db'))
      .map((f) => ({
        name: f,
        fullPath: path.resolve(BACKUPS_DIR, f),
        mtimeMs: fs.statSync(path.resolve(BACKUPS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of files.slice(5)) {
      try {
        fs.unlinkSync(stale.fullPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    return filename;
  } catch {
    return null;
  }
}

export function getBackupSummary(): {
  dataDir: string;
  backupsDir: string;
  backupsCount: number;
  lastBackupAt: string | null;
  appVersion: string;
} {
  const appVersion =
    (db.prepare("SELECT value FROM app_meta WHERE key = 'app_version'").get() as { value: string } | undefined)
      ?.value || '1.0.0';
  try {
    const files = fs
      .readdirSync(BACKUPS_DIR)
      .filter((f) => f.startsWith('sysnest-') && f.endsWith('.db'))
      .map((f) => fs.statSync(path.resolve(BACKUPS_DIR, f)).mtimeMs)
      .sort((a, b) => b - a);
    return {
      dataDir: DATA_DIR,
      backupsDir: BACKUPS_DIR,
      backupsCount: files.length,
      lastBackupAt: files.length > 0 ? new Date(files[0]).toISOString() : null,
      appVersion,
    };
  } catch {
    return {
      dataDir: DATA_DIR,
      backupsDir: BACKUPS_DIR,
      backupsCount: 0,
      lastBackupAt: null,
      appVersion,
    };
  }
}

function backupOnUpdateOrInterval(): void {
  const currentVersion = process.env.SYSNEST_APP_VERSION?.trim() || '1.0.1';
  const prevVersionRow = db
    .prepare("SELECT value FROM app_meta WHERE key = 'app_version'")
    .get() as { value: string } | undefined;
  const versionChanged = prevVersionRow?.value !== currentVersion;

  let shouldBackup = versionChanged;
  if (!shouldBackup) {
    try {
      const files = fs
        .readdirSync(BACKUPS_DIR)
        .filter((f) => f.startsWith('sysnest-') && f.endsWith('.db'))
        .map((f) => fs.statSync(path.resolve(BACKUPS_DIR, f)).mtimeMs)
        .sort((a, b) => b - a);
      const twelveHoursMs = 12 * 3600 * 1000;
      if (files.length === 0 || Date.now() - files[0] > twelveHoursMs) {
        shouldBackup = true;
      }
    } catch {
      shouldBackup = true;
    }
  }

  if (shouldBackup) {
    createSqliteSnapshotBackup(versionChanged ? `v${currentVersion}` : 'auto');
  }
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('app_version', ?)").run(currentVersion);
}

ensureCoreDefaults();
purgeSeededDemoDataOnce();
purgeKnownDemoDevicesOnce();
getOrCreateSessionSecret();
backupOnUpdateOrInterval();

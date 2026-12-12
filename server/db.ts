import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

export const DATA_DIR = path.resolve(process.env.SYSNEST_DATA_DIR || path.join(process.cwd(), 'data'));
export const CLOUD_DIR = path.resolve(DATA_DIR, 'cloud');
export const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const DB_PATH = path.resolve(DATA_DIR, 'sysnest.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CLOUD_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const db = new Database(DB_PATH);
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
    signal_dbm INTEGER NOT NULL DEFAULT -52,
    wifi_band TEXT NOT NULL DEFAULT '5 GHz',
    bandwidth_mbps REAL NOT NULL DEFAULT 0,
    stream_url TEXT NOT NULL DEFAULT '',
    snapshot_url TEXT NOT NULL DEFAULT '',
    motion_enabled INTEGER NOT NULL DEFAULT 1,
    ptz_pan INTEGER NOT NULL DEFAULT 0,
    ptz_tilt INTEGER NOT NULL DEFAULT 0,
    night_mode INTEGER NOT NULL DEFAULT 0,
    qos_priority TEXT NOT NULL CHECK(qos_priority IN ('normal', 'high', 'blocked')) DEFAULT 'normal',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alexa_routines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    trigger_phrase TEXT NOT NULL,
    echo_device TEXT NOT NULL,
    actions_summary TEXT NOT NULL,
    last_run_at TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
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
`);

// Safe schema migration for existing sysnest.db files
try {
  const cols = db.prepare('PRAGMA table_info(tailscale_config)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'github_repo')) {
    db.exec("ALTER TABLE tailscale_config ADD COLUMN github_repo TEXT NOT NULL DEFAULT 'mon-compte/sysnest'");
  }
  if (!cols.some((c) => c.name === 'release_tag')) {
    db.exec("ALTER TABLE tailscale_config ADD COLUMN release_tag TEXT NOT NULL DEFAULT 'v1.0.0'");
  }
} catch {
  // Ignore migration errors
}

function seedInitialData(): void {
  const deviceCount = (db.prepare('SELECT COUNT(*) as c FROM devices').get() as { c: number }).c;
  if (deviceCount > 0) return;

  const insertDevice = db.prepare(`
    INSERT INTO devices (
      name, brand, category, room, ip_address, mac_address, status, is_on,
      power_watts, brightness, color_temp, signal_dbm, wifi_band, bandwidth_mbps,
      stream_url, snapshot_url, motion_enabled, ptz_pan, ptz_tilt, night_mode, qos_priority
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const seedDevices = db.transaction(() => {
    // TP-Link Router & Wi-Fi Clients
    insertDevice.run('TP-Link Archer AX73', 'tplink', 'router', 'Bureau Windows', '192.168.1.1', 'B0:A7:B9:41:20:01', 'online', 1, 14.5, 100, 4000, -30, 'Ethernet', 142.8, '', '', 0, 0, 0, 0, 'high');
    insertDevice.run('Station Windows Serveur', 'wifi_client', 'client', 'Bureau Windows', '192.168.1.10', 'D4:5D:64:8A:11:02', 'online', 1, 165.0, 100, 4000, -34, 'Ethernet', 86.4, '', '', 0, 0, 0, 0, 'high');
    insertDevice.run('Smartphone Pixel / Mobile', 'wifi_client', 'client', 'Salon', '192.168.1.24', '8C:85:90:22:F4:19', 'online', 1, 0, 100, 4000, -48, '5 GHz', 24.2, '', '', 0, 0, 0, 0, 'high');
    insertDevice.run('TV Salon 4K OLED', 'wifi_client', 'client', 'Salon', '192.168.1.31', 'A4:3B:FA:09:44:81', 'online', 1, 98.0, 100, 4000, -51, '5 GHz', 32.6, '', '', 0, 0, 0, 0, 'normal');

    // Tapo Smart Plugs, Bulbs, Sensors
    insertDevice.run('Tapo P110 — Rack Serveur', 'tapo', 'plug', 'Bureau Windows', '192.168.1.40', '50:91:E3:12:4A:01', 'online', 1, 179.5, 100, 4000, -44, '2.4 GHz', 0.4, '', '', 0, 0, 0, 0, 'normal');
    insertDevice.run('Tapo P110 — Home Cinéma', 'tapo', 'plug', 'Salon', '192.168.1.41', '50:91:E3:12:4A:02', 'online', 1, 64.2, 100, 4000, -52, '2.4 GHz', 0.3, '', '', 0, 0, 0, 0, 'normal');
    insertDevice.run('Tapo L530 — Plafonnier Salon', 'tapo', 'bulb', 'Salon', '192.168.1.45', '50:91:E3:33:8B:10', 'online', 1, 7.8, 78, 3200, -49, '2.4 GHz', 0.2, '', '', 0, 0, 0, 0, 'normal');
    insertDevice.run('Tapo L530 — Lampe Bureau', 'tapo', 'bulb', 'Bureau Windows', '192.168.1.46', '50:91:E3:33:8B:11', 'online', 1, 5.4, 55, 4500, -42, '2.4 GHz', 0.2, '', '', 0, 0, 0, 0, 'normal');
    insertDevice.run('Tapo T100 — Détecteur Entrée', 'tapo', 'sensor', 'Entrée', '192.168.1.49', '50:91:E3:91:10:04', 'online', 1, 0.2, 100, 4000, -58, '2.4 GHz', 0.1, '', '', 1, 0, 0, 0, 'normal');

    // Alexa Echo Devices
    insertDevice.run('Alexa Echo Show 8 — Salon', 'alexa', 'echo', 'Salon', '192.168.1.60', '74:C2:46:AA:19:01', 'online', 1, 6.5, 80, 4000, -46, '5 GHz', 1.8, '', '', 0, 0, 0, 0, 'normal');
    insertDevice.run('Alexa Echo Dot — Chambre', 'alexa', 'echo', 'Chambre', '192.168.1.61', '74:C2:46:AA:19:02', 'online', 1, 3.1, 60, 4000, -59, '5 GHz', 0.5, '', '', 0, 0, 0, 0, 'normal');

    // Connected Tapo Cameras
    insertDevice.run('Caméra Tapo C210 — Salon', 'camera', 'camera', 'Salon', '192.168.1.70', '98:DA:C4:77:01:A1', 'online', 1, 4.2, 100, 4000, -47, '2.4 GHz', 4.6, 'rtsp://192.168.1.70:554/stream1', '/src/assets/images/cam_living_room_1797114697387.jpg', 1, 12, -4, 0, 'high');
    insertDevice.run('Caméra Tapo C320WS — Entrée', 'camera', 'camera', 'Entrée', '192.168.1.71', '98:DA:C4:77:01:A2', 'online', 1, 5.8, 100, 4000, -61, '2.4 GHz', 5.4, 'rtsp://192.168.1.71:554/stream1', '/src/assets/images/cam_front_entrance_1797114692684.jpg', 1, 0, -8, 1, 'high');

    // Alexa Routines
    const insertRoutine = db.prepare(`
      INSERT INTO alexa_routines (name, trigger_phrase, echo_device, actions_summary, last_run_at, enabled)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const nowMs = Date.now();
    insertRoutine.run('Mode Cinéma Salon', 'Alexa, active le mode cinéma', 'Alexa Echo Show 8 — Salon', 'Tamise Tapo L530 Salon à 20% · Active prise Home Cinéma', new Date(nowMs - 2 * 3600 * 1000).toISOString(), 1);
    insertRoutine.run('Départ Maison Sécurisé', 'Alexa, je pars de la maison', 'Alexa Echo Show 8 — Salon', 'Éteint éclairages Tapo · Active détection caméras C210 & C320WS', new Date(nowMs - 24 * 3600 * 1000).toISOString(), 1);
    insertRoutine.run('Mode Nuit & Veille', 'Alexa, bonne nuit', 'Alexa Echo Dot — Chambre', 'Éteint salon · Active vision nocturne caméra Entrée', new Date(nowMs - 8 * 3600 * 1000).toISOString(), 1);

    // Media Library (Video Streaming + Local Music)
    const insertMedia = db.prepare(`
      INSERT INTO media_items (title, type, artist_or_director, album_or_series, genre, duration_sec, file_path, cover_url, resolution_or_bitrate, progress_sec, is_favorite, play_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertMedia.run('Horizons Nordiques', 'video', 'C. Moreau', 'Collection Documentaires 4K', 'Documentaire', 3120, '', '/src/assets/images/media_poster_horizon_1797114692442.jpg', '4K HDR · 24 Mbps', 840, 1, 4);
    insertMedia.run('L’Atelier de Béton et de Lumière', 'video', 'H. Delacroix', 'Architecture Contemporaine', 'Architecture', 2460, '', '/src/assets/images/media_poster_atelier_1797114692512.jpg', '1080p · 12 Mbps', 180, 0, 2);
    insertMedia.run('Session Nocturne — Fréquences Cuivrées', 'music', 'Nils Valen', 'Résonances Locales', 'Ambient / Électro', 248, '', '/src/assets/images/album_cover_ambient_1797114692784.jpg', 'FLAC · 980 kbps', 64, 1, 14);
    insertMedia.run('Ondes d’Hiver sur le Réseau', 'music', 'Atelier Sonore', 'Archives Studio', 'Instrumental', 214, '', '/src/assets/images/album_cover_ambient_1797114692784.jpg', 'MP3 · 320 kbps', 0, 0, 9);
    insertMedia.run('Dérive Thermique (Master Local)', 'music', 'Nils Valen', 'Résonances Locales', 'Lo-Fi / Synth', 196, '', '/src/assets/images/album_cover_ambient_1797114692784.jpg', 'FLAC · 1020 kbps', 0, 1, 7);

    // Initial playback sync row
    db.prepare(`
      INSERT INTO playback_sync (id, active_media_id, is_playing, position_sec, volume, target_device, updated_by)
      VALUES (1, 3, 0, 64, 72, 'PC Windows Principal', 'système')
    `).run();

    // Initial Tailscale config row
    db.prepare(`
      INSERT INTO tailscale_config (id, tailnet_hostname, funnel_enabled, funnel_port, expose_cloud, expose_streaming, expose_music, expose_cameras, expose_domotics, windows_data_dir, github_repo, release_tag)
      VALUES (1, 'sysnest-windows.tailnet-home.ts.net', 1, 443, 1, 1, 1, 1, 1, 'C:\\SysNest\\data', 'mon-compte/sysnest', 'v1.0.0')
    `).run();

    // Initial Cloud folders and sample readme note
    const sampleNoteName = 'Guide_Demarrage_Local.txt';
    const sampleNoteContent = [
      'SysNest — Stockage Cloud Local Windows',
      '========================================',
      'Ce dossier est hébergé localement sur votre serveur Windows.',
      'Tous les fichiers déposés depuis votre mobile via Tailscale Funnel',
      'sont enregistrés directement sur votre disque local.',
    ].join('\n');
    const noteDiskPath = path.resolve(CLOUD_DIR, sampleNoteName);
    fs.writeFileSync(noteDiskPath, sampleNoteContent, 'utf8');

    const insertCloud = db.prepare(`
      INSERT INTO cloud_files (name, relative_path, folder, is_folder, mime_type, size_bytes, owner_username, shared_tailscale)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertCloud.run('Sauvegardes Windows', '', '/', 1, 'inode/directory', 0, 'admin', 1);
    insertCloud.run('Photos Mobile', '', '/', 1, 'inode/directory', 0, 'admin', 1);
    insertCloud.run('Documents Maison', '', '/', 1, 'inode/directory', 0, 'admin', 1);
    insertCloud.run(sampleNoteName, sampleNoteName, '/', 0, 'text/plain', Buffer.byteLength(sampleNoteContent, 'utf8'), 'admin', 1);

    // Initial activity logs
    const insertLog = db.prepare(`
      INSERT INTO activity_logs (actor, client_type, category, message)
      VALUES (?, ?, ?, ?)
    `);
    insertLog.run('Système', 'Windows', 'Réseau', 'Serveur local SysNest démarré et base SQLite initialisée.');
    insertLog.run('Système', 'Windows', 'Tailscale', 'Configuration Tailscale Funnel prête sur le port 443.');
    insertLog.run('Echo Show 8', 'Alexa', 'Domotique', 'Routine « Mode Cinéma Salon » exécutée sur le réseau Wi-Fi local.');
  });

  seedDevices();
}

seedInitialData();

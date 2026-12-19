import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { db } from './db.ts';
import { readDiskUsage, type DiskUsage } from './systemTelemetry.ts';
import { injectRtspCredentials } from './networkDiscovery.ts';

const RECORDINGS_DIRECTORY = path.join('SysNest', 'Camera recordings');
const MAX_RECORDING_MS = 10 * 60 * 1000;
const STARTUP_TIMEOUT_MS = 15 * 1000;
const STOP_TIMEOUT_MS = 5 * 1000;
const KILL_TIMEOUT_MS = 3 * 1000;
const DISK_CACHE_TTL_MS = 10 * 1000;
const MIN_FREE_BYTES = 100 * 1024 * 1024;

export class CameraPrivacyModeError extends Error {
  constructor(message = 'Cette caméra est en mode privé (OFF). Désactivez le mode privé avant d’enregistrer.') {
    super(message);
    this.name = 'CameraPrivacyModeError';
  }
}

interface RecordingRow {
  id: number;
  camera_id: number;
  camera_name: string;
  storage_mount: string;
  file_path: string;
  status: 'recording' | 'complete' | 'error' | 'interrupted';
  started_at: string;
  ended_at: string | null;
  size_bytes: number;
  error: string;
}

interface ActiveRecording {
  recordingId: number;
  cameraId: number;
  child: ChildProcessWithoutNullStreams;
  filePath: string;
  stopRequested: boolean;
  finalized: boolean;
  autoStopTimer: NodeJS.Timeout | null;
  forceStopTimer: NodeJS.Timeout | null;
  killTimer: NodeJS.Timeout | null;
  done: Promise<void>;
  resolveDone: () => void;
}

const activeRecordings = new Map<number, ActiveRecording>();
let recordingNotifier: ((recording: ReturnType<typeof toRecordingPayload>) => void) | null = null;
let cachedDisks: Array<DiskUsage & { writable: boolean }> | null = null;
let cachedDisksAt = 0;

process.once('exit', () => {
  for (const session of activeRecordings.values()) {
    session.child.kill('SIGTERM');
  }
});

function sameMount(left: string, right: string): boolean {
  const resolvedLeft = path.resolve(left);
  const resolvedRight = path.resolve(right);
  return os.platform() === 'win32'
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

function findStorageDisk(mount: string): DiskUsage {
  const disk = readDiskUsage().find((candidate) => sameMount(candidate.mount, mount));
  if (!disk) throw new Error('Le disque choisi n’est plus disponible.');
  if (disk.freeBytes < MIN_FREE_BYTES) {
    throw new Error('Il reste moins de 100 Mo sur ce disque; choisissez un autre emplacement.');
  }
  try {
    fs.accessSync(disk.mount, fs.constants.W_OK);
  } catch {
    throw new Error('SysNest n’a pas la permission d’écrire sur ce disque.');
  }
  return disk;
}

function getRecordingDirectory(mount: string): string {
  const disk = findStorageDisk(mount);
  const directory = path.resolve(disk.mount, RECORDINGS_DIRECTORY);
  fs.mkdirSync(directory, { recursive: true });
  const realMount = fs.realpathSync(disk.mount);
  const realDirectory = fs.realpathSync(directory);
  const relative = path.relative(realMount, realDirectory);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('Le dossier d’enregistrement doit rester sur le disque sélectionné.');
  }
  return realDirectory;
}

function getRecordingRow(id: number): RecordingRow | undefined {
  return db.prepare('SELECT * FROM camera_recordings WHERE id = ?').get(id) as RecordingRow | undefined;
}

function toIsoTimestamp(value: string | null): string | null {
  if (!value) return null;
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

function toRecordingPayload(row: RecordingRow) {
  return {
    id: row.id,
    cameraId: row.camera_id,
    cameraName: row.camera_name,
    fileName: path.basename(row.file_path),
    storageMount: row.storage_mount,
    status: row.status,
    startedAt: toIsoTimestamp(row.started_at) || row.started_at,
    endedAt: toIsoTimestamp(row.ended_at),
    sizeBytes: Number(row.size_bytes),
    error: row.error,
    fileAvailable: fs.existsSync(row.file_path),
  };
}

function finalizeRecording(id: number, session: ActiveRecording, exitCode: number | null): void {
  if (session.finalized) return;
  session.finalized = true;
  if (session.autoStopTimer) clearTimeout(session.autoStopTimer);
  if (session.forceStopTimer) clearTimeout(session.forceStopTimer);
  if (session.killTimer) clearTimeout(session.killTimer);
  activeRecordings.delete(session.cameraId);

  const sizeBytes = fs.existsSync(session.filePath) ? fs.statSync(session.filePath).size : 0;
  const complete = exitCode === 0 && sizeBytes > 0;
  db.prepare(`
    UPDATE camera_recordings
    SET status = ?, ended_at = datetime('now'), size_bytes = ?, error = ?
    WHERE id = ?
  `).run(
    complete ? 'complete' : 'error',
    sizeBytes,
    complete ? '' : 'Le flux RTSP s’est interrompu avant la fin de l’enregistrement.',
    id
  );
  const row = getRecordingRow(id);
  if (row && recordingNotifier) recordingNotifier(toRecordingPayload(row));
  session.resolveDone();
}

function requestStop(session: ActiveRecording): void {
  if (session.stopRequested || session.finalized) return;
  session.stopRequested = true;
  try {
    session.child.stdin.write('q\n');
  } catch {
    session.child.kill('SIGTERM');
  }
  session.forceStopTimer = setTimeout(() => {
    if (!session.finalized) {
      try {
        session.child.kill('SIGTERM');
      } catch {
        // Best-effort termination
      }
      session.killTimer = setTimeout(() => {
        if (!session.finalized) {
          try {
            session.child.kill('SIGKILL');
          } catch {
            // Best-effort hard kill
          }
        }
      }, KILL_TIMEOUT_MS);
    }
  }, STOP_TIMEOUT_MS);
}

export function forceStopCameraRecording(cameraId: number): void {
  const session = activeRecordings.get(cameraId);
  if (!session || session.finalized) return;
  requestStop(session);
}

export function initializeCameraRecordingService(): void {
  db.prepare(`
    UPDATE camera_recordings
    SET status = 'interrupted', ended_at = datetime('now'),
        error = 'SysNest a redémarré pendant cet enregistrement.'
    WHERE status = 'recording'
  `).run();
}

export function setCameraRecordingNotifier(
  notifier: (recording: ReturnType<typeof toRecordingPayload>) => void
): void {
  recordingNotifier = notifier;
}

function getCachedDisks(forceRefresh = false): Array<DiskUsage & { writable: boolean }> {
  const now = Date.now();
  if (!forceRefresh && cachedDisks && now - cachedDisksAt < DISK_CACHE_TTL_MS) {
    return cachedDisks;
  }
  const next = readDiskUsage().map((disk) => {
    let writable = false;
    try {
      fs.accessSync(disk.mount, fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }
    return { ...disk, writable };
  });
  cachedDisks = next;
  cachedDisksAt = now;
  return next;
}

export function getCameraRecordingState(forceDiskRefresh = false) {
  const config = db.prepare('SELECT storage_mount FROM camera_recording_config WHERE id = 1').get() as
    | { storage_mount: string }
    | undefined;
  const recordings = db.prepare(`
    SELECT * FROM camera_recordings
    ORDER BY id DESC
    LIMIT 100
  `).all() as RecordingRow[];
  return {
    disks: getCachedDisks(forceDiskRefresh),
    storageMount: config?.storage_mount || '',
    recordings: recordings.map(toRecordingPayload),
  };
}

export function setCameraRecordingStorage(mount: string): void {
  if (typeof mount !== 'string' || !mount.trim()) {
    throw new Error('Choisissez un disque de destination.');
  }
  cachedDisks = null;
  findStorageDisk(mount);
  db.prepare(`
    INSERT INTO camera_recording_config (id, storage_mount, updated_at)
    VALUES (1, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      storage_mount = excluded.storage_mount,
      updated_at = datetime('now')
  `).run(mount);
}

export async function startCameraRecording(cameraId: number) {
  if (activeRecordings.has(cameraId)) {
    throw new Error('Cette caméra enregistre déjà.');
  }
  const config = db.prepare('SELECT storage_mount FROM camera_recording_config WHERE id = 1').get() as
    | { storage_mount: string }
    | undefined;
  if (!config?.storage_mount) throw new Error('Choisissez d’abord un disque d’enregistrement.');
  const directory = getRecordingDirectory(config.storage_mount);
  const disk = findStorageDisk(config.storage_mount);
  if (disk.freeBytes < MIN_FREE_BYTES) {
    throw new Error('L’espace libre est insuffisant pour commencer.');
  }

  const camera = db.prepare(`
    SELECT d.id, d.name, d.ip_address, d.stream_url, d.auth_user, d.auth_pass, d.privacy_mode,
           i.camera_default_user, i.camera_default_pass
    FROM devices d
    LEFT JOIN integrations_config i ON i.id = 1
    WHERE d.id = ? AND d.brand = 'camera'
  `).get(cameraId) as {
    id: number;
    name: string;
    ip_address: string;
    stream_url: string;
    auth_user: string;
    auth_pass: string;
    privacy_mode: number;
    camera_default_user: string | null;
    camera_default_pass: string | null;
  } | undefined;
  if (!camera) throw new Error('Caméra introuvable.');
  if (Number(camera.privacy_mode || 0) === 1) {
    throw new CameraPrivacyModeError();
  }
  if (!camera.stream_url.startsWith('rtsp://')) {
    throw new Error('Cette caméra n’a pas de flux vidéo RTSP configuré.');
  }
  let streamUrl: URL;
  try {
    streamUrl = new URL(camera.stream_url);
  } catch {
    throw new Error('L’URL RTSP de cette caméra est invalide.');
  }
  if (streamUrl.protocol !== 'rtsp:' || !streamUrl.hostname) {
    throw new Error('Seuls les flux RTSP locaux peuvent être enregistrés.');
  }

  const user = camera.auth_user || camera.camera_default_user || '';
  const password = camera.auth_pass || camera.camera_default_pass || '';
  const authenticatedUrl = injectRtspCredentials(camera.stream_url, user, password);
  const safeName = camera.name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || `camera-${camera.id}`;
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(directory, `${timestamp}-${safeName}.mp4`);
  const inserted = db.prepare(`
    INSERT INTO camera_recordings (camera_id, camera_name, storage_mount, file_path, status)
    VALUES (?, ?, ?, ?, 'recording')
  `).run(camera.id, camera.name, config.storage_mount, filePath);
  const recordingId = Number(inserted.lastInsertRowid);
  const child = spawn(ffmpegPath || 'ffmpeg', [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-allowed_media_types', 'video',
    '-timeout', '6000000',
    '-analyzeduration', '4000000',
    '-probesize', '2000000',
    '-rtsp_transport', 'tcp',
    '-i', authenticatedUrl,
    '-map', '0:v:0',
    '-an',
    '-c:v', 'copy',
    '-t', String(MAX_RECORDING_MS / 1000),
    '-movflags', '+frag_keyframe+empty_moov+default_base_moof',
    '-stats_period', '1',
    '-progress', 'pipe:1',
    '-nostats',
    '-f', 'mp4',
    filePath,
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const session: ActiveRecording = {
    recordingId,
    cameraId,
    child,
    filePath,
    stopRequested: false,
    finalized: false,
    autoStopTimer: null,
    forceStopTimer: null,
    killTimer: null,
    done,
    resolveDone,
  };
  activeRecordings.set(cameraId, session);

  return new Promise((resolve, reject) => {
    let settled = false;
    let startupTimer: NodeJS.Timeout | null = setTimeout(() => {
      rejectStartup('Aucune image vidéo reçue. Vérifiez le Compte caméra/RTSP et la connexion locale.');
      requestStop(session);
    }, STARTUP_TIMEOUT_MS);
    let progressBuffer = '';
    const rejectStartup = (message: string) => {
      if (settled) return;
      settled = true;
      if (startupTimer) clearTimeout(startupTimer);
      startupTimer = null;
      reject(new Error(message));
    };

    child.once('spawn', () => {
      session.autoStopTimer = setTimeout(() => requestStop(session), MAX_RECORDING_MS);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      progressBuffer = `${progressBuffer}${chunk.toString('utf8')}`.slice(-512);
      if (/(?:^|\n)frame=\s*[1-9]\d*/m.test(progressBuffer) && !settled) {
        settled = true;
        if (startupTimer) clearTimeout(startupTimer);
        const row = getRecordingRow(recordingId);
        if (row) resolve(toRecordingPayload(row));
      }
    });
    child.stderr.on('data', () => {
      // FFmpeg diagnostics are intentionally not retained because they can include RTSP credentials.
    });
    child.once('error', () => {
      finalizeRecording(recordingId, session, -1);
      rejectStartup('Impossible de démarrer FFmpeg sur ce serveur.');
    });
    child.once('exit', (code) => {
      finalizeRecording(recordingId, session, code);
      rejectStartup('Le flux vidéo s’est arrêté avant de démarrer. Vérifiez les identifiants RTSP.');
    });
  });
}

export async function stopCameraRecording(cameraId: number) {
  const session = activeRecordings.get(cameraId);
  if (!session) throw new Error('Aucun enregistrement actif pour cette caméra.');
  requestStop(session);
  await session.done;
  const row = getRecordingRow(session.recordingId);
  if (!row) throw new Error('Aucun enregistrement trouvé pour cette caméra.');
  if (row.status === 'recording') throw new Error('L’arrêt de l’enregistrement est toujours en cours.');
  return toRecordingPayload(row);
}

export function getCameraRecordingFilePath(id: number): string {
  const row = getRecordingRow(id);
  if (!row) throw new Error('Enregistrement introuvable.');
  if (row.status !== 'complete') throw new Error('Cet enregistrement n’est pas terminé.');
  const filePath = path.resolve(row.file_path);
  const directory = fs.realpathSync(path.resolve(row.storage_mount, RECORDINGS_DIRECTORY));
  if (path.dirname(filePath) !== directory) throw new Error('Chemin d’enregistrement invalide.');
  if (!fs.existsSync(filePath)) throw new Error('Le fichier vidéo est absent du disque sélectionné.');
  return filePath;
}

export function deleteCameraRecording(id: number): void {
  const row = getRecordingRow(id);
  if (!row) throw new Error('Enregistrement introuvable.');
  if (row.status === 'recording') {
    throw new Error('Arrêtez l’enregistrement avant de supprimer la vidéo.');
  }
  const filePath = path.resolve(row.file_path);
  if (fs.existsSync(filePath)) {
    const directory = fs.realpathSync(path.resolve(row.storage_mount, RECORDINGS_DIRECTORY));
    if (path.dirname(filePath) !== directory) throw new Error('Chemin d’enregistrement invalide.');
    fs.unlinkSync(filePath);
  }
  db.prepare('DELETE FROM camera_recordings WHERE id = ?').run(id);
}

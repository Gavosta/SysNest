import { db } from './db.ts';
import {
  checkTapoLocalFirmware,
  getTapoLocalFirmwareProgress,
  installTapoLocalFirmware,
  isUsableLanIpv4,
} from './networkDiscovery.ts';
import {
  checkTapoCloudFirmware,
  getTapoCloudFirmwareProgress,
  installTapoCloudFirmware,
} from './tapoCloud.ts';
import type {
  DeviceBrand,
  DeviceCategory,
  DeviceFirmwareInfo,
  DeviceStatus,
  FirmwareInstallResult,
  FirmwareScanResult,
} from '../src/types.ts';

const CACHE_META_KEY = 'device_firmware_cache_v1';

interface RawDeviceRow {
  id: number;
  name: string;
  name_override: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  ip_address: string;
  mac_address: string;
  status: DeviceStatus;
  external_id: string;
  model: string;
  source: string;
}

interface HaUpdateEntity {
  entityId: string;
  friendlyName: string;
  installedVersion: string;
  latestVersion: string;
  state: string;
  releaseSummary: string;
  inProgress: boolean;
}

function getTapoCredentials(): { email: string; password: string } {
  const row = db
    .prepare('SELECT tapo_email, tapo_password FROM integrations_config WHERE id = 1')
    .get() as { tapo_email?: string; tapo_password?: string } | undefined;
  return {
    email: String(row?.tapo_email || '').trim(),
    password: String(row?.tapo_password || ''),
  };
}

function getHomeAssistantConfig(): { baseUrl: string; accessToken: string } {
  const row = db
    .prepare('SELECT base_url, access_token FROM home_assistant_config WHERE id = 1')
    .get() as { base_url?: string; access_token?: string } | undefined;
  return {
    baseUrl: String(row?.base_url || '').trim().replace(/\/+$/, ''),
    accessToken: String(row?.access_token || '').trim(),
  };
}

function displayNameOf(row: RawDeviceRow): string {
  const custom = String(row.name_override || '').trim();
  return custom || String(row.name || 'Appareil');
}

function normalizeMatchToken(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

async function fetchHomeAssistantUpdateEntities(): Promise<HaUpdateEntity[]> {
  const { baseUrl, accessToken } = getHomeAssistantConfig();
  if (!baseUrl || !accessToken) return [];
  try {
    const resp = await fetch(`${baseUrl}/api/states`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) return [];
    const data = await resp.json() as unknown;
    if (!Array.isArray(data)) return [];
    const entities: HaUpdateEntity[] = [];
    for (const entry of data) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const entityId = String(rec.entity_id || '');
      if (!entityId.startsWith('update.')) continue;
      const attrs = rec.attributes && typeof rec.attributes === 'object'
        ? (rec.attributes as Record<string, unknown>)
        : {};
      entities.push({
        entityId,
        friendlyName: String(attrs.friendly_name || entityId),
        installedVersion: String(attrs.installed_version || ''),
        latestVersion: String(attrs.latest_version || ''),
        state: String(rec.state || ''),
        releaseSummary: String(attrs.release_summary || attrs.release_notes || '').slice(0, 600),
        inProgress: Boolean(attrs.in_progress),
      });
    }
    return entities;
  } catch {
    return [];
  }
}

function matchHaUpdateEntity(row: RawDeviceRow, haUpdates: HaUpdateEntity[]): HaUpdateEntity | undefined {
  if (haUpdates.length === 0) return undefined;
  const targetName = normalizeMatchToken(displayNameOf(row));
  const targetRaw = normalizeMatchToken(row.name || '');
  return haUpdates.find((entity) => {
    const entityName = normalizeMatchToken(entity.friendlyName.replace(/firmware|update|mise\s*[àa]\s*jour/gi, ''));
    const entitySlug = normalizeMatchToken(entity.entityId.replace(/^update\./, '').replace(/firmware|update/gi, ''));
    return Boolean(
      (targetName && (entityName === targetName || entitySlug.includes(targetName) || entityName.includes(targetName))) ||
      (targetRaw && (entityName === targetRaw || entitySlug.includes(targetRaw)))
    );
  });
}

function summarizeScan(items: DeviceFirmwareInfo[], checkedAt: string | null): FirmwareScanResult {
  const sorted = [...items].sort((a, b) => {
    const rank = (s: DeviceFirmwareInfo['status']) => {
      switch (s) {
        case 'update_available': return 0;
        case 'updating': return 1;
        case 'error': return 2;
        case 'unreachable': return 3;
        case 'up_to_date': return 4;
        case 'updated': return 5;
        case 'unsupported': return 6;
      }
    };
    return rank(a.status) - rank(b.status) || a.deviceName.localeCompare(b.deviceName, 'fr');
  });

  return {
    checkedAt,
    totalDevices: sorted.length,
    updatesAvailable: sorted.filter((i) => i.status === 'update_available').length,
    upToDate: sorted.filter((i) => i.status === 'up_to_date' || i.status === 'updated').length,
    updating: sorted.filter((i) => i.status === 'updating').length,
    unsupported: sorted.filter((i) => i.status === 'unsupported').length,
    errors: sorted.filter((i) => i.status === 'error' || i.status === 'unreachable').length,
    items: sorted,
  };
}

let cachedResult: FirmwareScanResult | null = null;

function loadCacheFromDb(): FirmwareScanResult {
  if (cachedResult) return cachedResult;
  try {
    const row = db
      .prepare('SELECT value FROM app_meta WHERE key = ?')
      .get(CACHE_META_KEY) as { value?: string } | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as FirmwareScanResult;
      if (parsed && Array.isArray(parsed.items)) {
        cachedResult = summarizeScan(parsed.items, parsed.checkedAt || null);
        return cachedResult;
      }
    }
  } catch {
    // Ignore malformed cache
  }
  cachedResult = summarizeScan([], null);
  return cachedResult;
}

function saveCache(result: FirmwareScanResult): void {
  cachedResult = result;
  try {
    db.prepare('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)').run(
      CACHE_META_KEY,
      JSON.stringify(result)
    );
  } catch {
    // Ignore DB cache write error
  }
}

export function getCachedFirmwareScan(): FirmwareScanResult {
  return loadCacheFromDb();
}

function getAllDeviceRows(): RawDeviceRow[] {
  return db
    .prepare(
      `SELECT id, name, name_override, brand, category, room, ip_address, mac_address, status, external_id, model, source
       FROM devices
       ORDER BY brand, id`
    )
    .all() as RawDeviceRow[];
}

function getDeviceRowById(id: number): RawDeviceRow | undefined {
  return db
    .prepare(
      `SELECT id, name, name_override, brand, category, room, ip_address, mac_address, status, external_id, model, source
       FROM devices
       WHERE id = ?`
    )
    .get(id) as RawDeviceRow | undefined;
}

function baseInfoFromRow(row: RawDeviceRow, checkedAt: string): DeviceFirmwareInfo {
  return {
    deviceId: Number(row.id),
    deviceName: displayNameOf(row),
    brand: row.brand,
    category: row.category,
    room: String(row.room || ''),
    model: String(row.model || ''),
    ipAddress: String(row.ip_address || ''),
    macAddress: String(row.mac_address || ''),
    deviceStatus: row.status,
    status: 'unsupported',
    currentVersion: '',
    latestVersion: '',
    releaseDate: '',
    releaseNote: '',
    canInstall: false,
    progressPercent: null,
    source: 'none',
    detail: '',
    checkedAt,
  };
}

async function probeSingleDeviceFirmware(
  row: RawDeviceRow,
  tapoCreds: { email: string; password: string },
  haUpdates: HaUpdateEntity[]
): Promise<DeviceFirmwareInfo> {
  const checkedAt = new Date().toISOString();
  const base = baseInfoFromRow(row, checkedAt);

  // 1. Check matching Home Assistant update.* entity first if configured
  const haMatch = matchHaUpdateEntity(row, haUpdates);
  if (haMatch) {
    const isAvailable = haMatch.state === 'on';
    const status = haMatch.inProgress
      ? 'updating'
      : isAvailable
        ? 'update_available'
        : 'up_to_date';
    return {
      ...base,
      status,
      currentVersion: haMatch.installedVersion,
      latestVersion: haMatch.latestVersion || haMatch.installedVersion,
      releaseNote: haMatch.releaseSummary,
      canInstall: isAvailable && !haMatch.inProgress,
      progressPercent: haMatch.inProgress ? 50 : null,
      source: 'home_assistant',
      haEntityId: haMatch.entityId,
      detail: haMatch.inProgress
        ? 'Mise à jour en cours via Home Assistant.'
        : isAvailable
          ? `Mise à jour disponible via Home Assistant (${haMatch.installedVersion || '?'} → ${haMatch.latestVersion || '?'}).`
          : 'Firmware à jour (vérifié via Home Assistant).',
    };
  }

  // 2. Alexa / Echo devices (updates managed automatically by Amazon)
  if (row.brand === 'alexa') {
    return {
      ...base,
      status: 'unsupported',
      source: 'alexa',
      detail: 'Les mises à jour des appareils Alexa / Echo sont gérées automatiquement par Amazon.',
    };
  }

  // 2b. Routers / ISP gateways (managed via router web interface, not Tapo Cloud)
  if (row.category === 'router') {
    const gatewayHint = isUsableLanIpv4(row.ip_address)
      ? `http://${row.ip_address}`
      : 'l’interface web du routeur';
    return {
      ...base,
      status: 'unsupported',
      source: 'none',
      detail: `Passerelle / routeur réseau : vérifiez les mises à jour directement depuis ${gatewayHint}.`,
    };
  }

  // 3. Tapo / TP-Link smart home devices & Tapo cameras
  const isTapoLike =
    row.brand === 'tapo' ||
    row.brand === 'tplink' ||
    (row.brand === 'camera' && (row.source === 'tapo_cloud' || /tapo/i.test(`${row.name} ${row.model}`)));

  if (isTapoLike) {
    if (!tapoCreds.email || !tapoCreds.password) {
      return {
        ...base,
        status: 'unsupported',
        source: 'none',
        detail: 'Connectez votre compte TP-Link Tapo dans Maison & Wi-Fi pour vérifier et installer les firmwares.',
      };
    }

    let localError = '';
    if (isUsableLanIpv4(row.ip_address)) {
      try {
        const local = await checkTapoLocalFirmware({
          ipAddress: row.ip_address,
          category: row.category,
          tapoEmail: tapoCreds.email,
          tapoPassword: tapoCreds.password,
        });
        return {
          ...base,
          model: base.model || local.model || '',
          status: !local.supported
            ? 'unsupported'
            : local.updateAvailable
              ? 'update_available'
              : 'up_to_date',
          currentVersion: local.currentVersion,
          latestVersion: local.latestVersion,
          releaseDate: local.releaseDate,
          releaseNote: local.releaseNote,
          canInstall: local.canInstall,
          source: local.source,
          detail: local.detail,
        };
      } catch (err) {
        localError = err instanceof Error ? err.message : String(err);
      }
    }

    try {
      const cloud = await checkTapoCloudFirmware({
        email: tapoCreds.email,
        password: tapoCreds.password,
        category: row.category,
        externalId: String(row.external_id || ''),
        macAddress: String(row.mac_address || ''),
        ipAddress: String(row.ip_address || ''),
        deviceName: String(row.name || ''),
        model: String(row.model || ''),
      });
      return {
        ...base,
        model: base.model || cloud.model || '',
        status: !cloud.supported
          ? 'unsupported'
          : cloud.updateAvailable
            ? 'update_available'
            : 'up_to_date',
        currentVersion: cloud.currentVersion,
        latestVersion: cloud.latestVersion,
        releaseDate: cloud.releaseDate,
        releaseNote: cloud.releaseNote,
        canInstall: cloud.canInstall,
        source: 'tapo_cloud',
        detail: cloud.detail,
      };
    } catch (cloudErr) {
      const cloudMsg = (cloudErr instanceof Error ? cloudErr.message : String(cloudErr)).trim();
      const cleanedMsg = (cloudMsg || localError || 'erreur inconnue').replace(/\.+$/, '');
      const isAbsentFromCloud = /absent du compte/i.test(cloudMsg);
      if (isAbsentFromCloud && row.source !== 'tapo_cloud') {
        return {
          ...base,
          status: 'unsupported',
          source: 'none',
          detail: 'Appareil détecté sur le réseau local mais non associé à votre compte TP-Link Tapo (mise à jour via le fabricant).',
        };
      }
      const isOffline = /(-20571|offline|timeout|délai|econnrefused|ehostunreach)/i.test(`${localError} ${cloudMsg}`);
      return {
        ...base,
        status: isOffline ? 'unreachable' : 'error',
        source: 'tapo_cloud',
        detail: isOffline
          ? 'Appareil injoignable pour le moment (vérifiez qu’il est sous tension et connecté au Wi-Fi).'
          : `Impossible de vérifier le firmware : ${cleanedMsg}.`,
      };
    }
  }

  // 4. Generic Wi-Fi clients / non-Tapo cameras
  if (row.brand === 'camera') {
    return {
      ...base,
      status: 'unsupported',
      source: 'none',
      detail: 'Caméra générique RTSP/ONVIF : effectuez la mise à jour depuis l’interface web du fabricant.',
    };
  }

  return {
    ...base,
    status: 'unsupported',
    source: 'none',
    detail: 'Mise à jour firmware non exposée sur ce type d’appareil réseau.',
  };
}

export async function checkAllDevicesFirmware(): Promise<FirmwareScanResult> {
  const rows = getAllDeviceRows();
  const tapoCreds = getTapoCredentials();
  const haUpdates = await fetchHomeAssistantUpdateEntities();

  const items: DeviceFirmwareInfo[] = [];
  const concurrency = 4;
  for (let i = 0; i < rows.length; i += concurrency) {
    const batch = rows.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((row) => probeSingleDeviceFirmware(row, tapoCreds, haUpdates)));
    items.push(...results);
  }

  const result = summarizeScan(items, new Date().toISOString());
  saveCache(result);
  return result;
}

export async function checkSingleDeviceFirmware(deviceId: number): Promise<FirmwareScanResult> {
  const row = getDeviceRowById(deviceId);
  if (!row) {
    throw new Error('Appareil introuvable.');
  }
  const tapoCreds = getTapoCredentials();
  const haUpdates = await fetchHomeAssistantUpdateEntities();
  const checkedItem = await probeSingleDeviceFirmware(row, tapoCreds, haUpdates);
  const current = loadCacheFromDb();
  const remaining = current.items.filter((item) => item.deviceId !== deviceId);
  const updated = summarizeScan([...remaining, checkedItem], new Date().toISOString());
  saveCache(updated);
  return updated;
}

function updateCachedItem(deviceId: number, patch: Partial<DeviceFirmwareInfo>): DeviceFirmwareInfo | undefined {
  const current = loadCacheFromDb();
  let updatedItem: DeviceFirmwareInfo | undefined;
  const nextItems = current.items.map((item) => {
    if (item.deviceId !== deviceId) return item;
    updatedItem = { ...item, ...patch, checkedAt: new Date().toISOString() };
    return updatedItem;
  });
  if (updatedItem) {
    saveCache(summarizeScan(nextItems, current.checkedAt || new Date().toISOString()));
  }
  return updatedItem;
}

export async function installDeviceFirmware(deviceId: number): Promise<FirmwareInstallResult> {
  const row = getDeviceRowById(deviceId);
  if (!row) {
    throw new Error('Appareil introuvable.');
  }

  const currentCache = loadCacheFromDb();
  const existingItem = currentCache.items.find((item) => item.deviceId === deviceId);

  // Home Assistant update.* entity install
  if (existingItem?.source === 'home_assistant' && existingItem.haEntityId) {
    const { baseUrl, accessToken } = getHomeAssistantConfig();
    if (!baseUrl || !accessToken) {
      throw new Error('Home Assistant n’est plus configuré.');
    }
    const resp = await fetch(`${baseUrl}/api/services/update/install`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ entity_id: existingItem.haEntityId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!resp.ok) {
      throw new Error(`Home Assistant a refusé l’installation (HTTP ${resp.status}).`);
    }
    const detail = 'Installation lancée via Home Assistant.';
    const item = updateCachedItem(deviceId, {
      status: 'updating',
      canInstall: false,
      progressPercent: 10,
      detail,
    });
    return {
      ok: true,
      deviceId,
      status: 'updating',
      progressPercent: 10,
      detail,
      item,
      updatedAt: new Date().toISOString(),
    };
  }

  if (row.category === 'router') {
    throw new Error('La mise à jour du routeur doit être effectuée depuis son interface web.');
  }

  const tapoCreds = getTapoCredentials();
  if (!tapoCreds.email || !tapoCreds.password) {
    throw new Error('Identifiants TP-Link Tapo requis pour installer ce firmware.');
  }

  if (isUsableLanIpv4(row.ip_address)) {
    try {
      const localRes = await installTapoLocalFirmware({
        ipAddress: row.ip_address,
        category: row.category,
        tapoEmail: tapoCreds.email,
        tapoPassword: tapoCreds.password,
      });
      const item = updateCachedItem(deviceId, {
        status: 'updating',
        canInstall: false,
        progressPercent: 5,
        source: row.category === 'camera' ? 'tapo_camera' : 'tapo_local',
        detail: localRes.detail,
      });
      return {
        ok: true,
        deviceId,
        status: 'updating',
        progressPercent: 5,
        detail: localRes.detail,
        item,
        updatedAt: new Date().toISOString(),
      };
    } catch {
      // Fallback to cloud RPC below
    }
  }

  const cloudRes = await installTapoCloudFirmware({
    email: tapoCreds.email,
    password: tapoCreds.password,
    category: row.category,
    externalId: String(row.external_id || ''),
    macAddress: String(row.mac_address || ''),
    ipAddress: String(row.ip_address || ''),
    deviceName: String(row.name || ''),
    model: String(row.model || ''),
  });
  const item = updateCachedItem(deviceId, {
    status: 'updating',
    canInstall: false,
    progressPercent: 5,
    source: 'tapo_cloud',
    detail: cloudRes.detail,
  });
  return {
    ok: true,
    deviceId,
    status: 'updating',
    progressPercent: 5,
    detail: cloudRes.detail,
    item,
    updatedAt: new Date().toISOString(),
  };
}

export async function getDeviceFirmwareProgress(deviceId: number): Promise<FirmwareInstallResult> {
  const row = getDeviceRowById(deviceId);
  if (!row) {
    throw new Error('Appareil introuvable.');
  }

  const currentCache = loadCacheFromDb();
  const existingItem = currentCache.items.find((item) => item.deviceId === deviceId);

  if (existingItem?.source === 'home_assistant' && existingItem.haEntityId) {
    const haUpdates = await fetchHomeAssistantUpdateEntities();
    const haMatch = haUpdates.find((e) => e.entityId === existingItem.haEntityId);
    if (!haMatch) {
      return {
        ok: true,
        deviceId,
        status: existingItem.status,
        progressPercent: existingItem.progressPercent,
        detail: 'En attente de réponse de Home Assistant…',
        item: existingItem,
        updatedAt: new Date().toISOString(),
      };
    }
    const nextStatus = haMatch.inProgress
      ? 'updating'
      : haMatch.state === 'off'
        ? 'updated'
        : 'update_available';
    const nextProgress = haMatch.inProgress ? 50 : nextStatus === 'updated' ? 100 : null;
    const detail = haMatch.inProgress
      ? 'Installation en cours via Home Assistant…'
      : nextStatus === 'updated'
        ? 'Firmware installé avec succès.'
        : 'Mise à jour toujours disponible.';
    const item = updateCachedItem(deviceId, {
      status: nextStatus,
      currentVersion: haMatch.installedVersion || existingItem.currentVersion,
      latestVersion: haMatch.latestVersion || existingItem.latestVersion,
      canInstall: nextStatus === 'update_available',
      progressPercent: nextProgress,
      detail,
    });
    return {
      ok: true,
      deviceId,
      status: nextStatus,
      progressPercent: nextProgress,
      detail,
      item,
      updatedAt: new Date().toISOString(),
    };
  }

  if (row.category === 'router') {
    throw new Error('Progression non disponible pour un routeur réseau.');
  }

  const tapoCreds = getTapoCredentials();
  if (!tapoCreds.email || !tapoCreds.password) {
    throw new Error('Identifiants TP-Link Tapo requis.');
  }

  let progress = null as Awaited<ReturnType<typeof getTapoCloudFirmwareProgress>> | null;
  if (isUsableLanIpv4(row.ip_address)) {
    try {
      progress = await getTapoLocalFirmwareProgress({
        ipAddress: row.ip_address,
        category: row.category,
        tapoEmail: tapoCreds.email,
        tapoPassword: tapoCreds.password,
      });
    } catch {
      // Fallback to cloud progress
    }
  }
  if (!progress) {
    progress = await getTapoCloudFirmwareProgress({
      email: tapoCreds.email,
      password: tapoCreds.password,
      category: row.category,
      externalId: String(row.external_id || ''),
      macAddress: String(row.mac_address || ''),
      ipAddress: String(row.ip_address || ''),
      deviceName: String(row.name || ''),
      model: String(row.model || ''),
    });
  }

  const nextStatus =
    progress.status === 'complete'
      ? 'updated'
      : progress.status === 'error'
        ? 'error'
        : progress.status === 'idle'
          ? (existingItem?.status === 'updating' ? 'updated' : existingItem?.status || 'up_to_date')
          : 'updating';

  const item = updateCachedItem(deviceId, {
    status: nextStatus,
    progressPercent: progress.status === 'complete' ? 100 : progress.progressPercent,
    canInstall: nextStatus === 'update_available',
    ...(nextStatus === 'updated' && existingItem?.latestVersion
      ? { currentVersion: existingItem.latestVersion }
      : {}),
    detail: nextStatus === 'updated' && progress.status === 'idle'
      ? 'Mise à jour terminée (l’appareil a probablement redémarré).'
      : progress.detail,
  });

  return {
    ok: nextStatus !== 'error',
    deviceId,
    status: nextStatus,
    progressPercent: item?.progressPercent ?? progress.progressPercent,
    detail: item?.detail || progress.detail,
    item,
    updatedAt: new Date().toISOString(),
  };
}

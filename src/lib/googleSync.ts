import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  where,
  type FieldValue,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  DeviceBrand,
  DeviceCategory,
  DeviceGroupSummary,
  DeviceSource,
  GroupSyncConfig,
  HomeDevice,
  QosPriority,
  TailscaleConfig,
} from '../types';

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const VALID_BRANDS = new Set<DeviceBrand>(['tapo', 'tplink', 'alexa', 'camera', 'wifi_client']);
const VALID_CATEGORIES = new Set<DeviceCategory>(['plug', 'bulb', 'sensor', 'router', 'echo', 'camera', 'client']);
const VALID_SOURCES = new Set<DeviceSource>(['lan_scan', 'tapo_cloud', 'kasa_lan', 'onvif', 'manual']);
const VALID_QOS = new Set<QosPriority>(['normal', 'high', 'blocked']);
const VALID_ECOSYSTEMS = new Set<DeviceGroupSummary['ecosystem']>(['tapo', 'alexa', 'home_assistant', 'local']);

export interface SyncedDeviceDoc {
  ownerId: string;
  deviceKey: string;
  name: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  ipAddress: string;
  macAddress: string;
  wifiBand: string;
  model: string;
  source: DeviceSource;
  externalId: string;
  groups: string[];
  qosPriority: QosPriority;
  streamUrl?: string;
  snapshotUrl?: string;
  description?: string;
  motionEnabled?: boolean;
  privacyMode?: boolean;
  nightMode?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SyncedGroupDoc {
  ownerId: string;
  groupKey: string;
  externalId: string;
  name: string;
  ecosystem: DeviceGroupSummary['ecosystem'];
  memberKeys: string[];
  hasSyncConfig: boolean;
  syncBrightness?: number;
  syncColorMode?: 'none' | 'temp' | 'color';
  syncColorTemp?: number;
  syncColorHex?: string;
  syncScheduleEnabled?: boolean;
  syncOnTime?: string;
  syncOffTime?: string;
  syncDays?: number[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SyncedPreferencesDoc {
  ownerId: string;
  darkMode: boolean;
  minimalTaskbar: boolean;
  autoSync: boolean;
  tailscaleHostname?: string;
  funnelPort?: number;
  exposeCloud?: boolean;
  exposeStreaming?: boolean;
  exposeMusic?: boolean;
  exposeCameras?: boolean;
  exposeDomotics?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function clampStr(value: unknown, maxLen: number): string {
  return String(value ?? '').trim().slice(0, maxLen);
}

function toSafeId(raw: string, fallbackPrefix: string): string {
  const normalized = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '');
  const candidate = (normalized || fallbackPrefix).slice(0, 120);
  if (VALID_ID_RE.test(candidate)) return candidate;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
  }
  return `${fallbackPrefix}_${Math.abs(hash).toString(36)}`.slice(0, 120);
}

export function buildDeviceKey(device: Pick<HomeDevice, 'id' | 'externalId' | 'macAddress' | 'ipAddress' | 'brand' | 'name'>): string {
  const ext = (device.externalId || '').trim();
  if (ext) return toSafeId(`ext_${ext}`, 'dev');
  const mac = (device.macAddress || '').trim().toUpperCase().replace(/[^0-9A-F]/g, '');
  if (mac.length === 12 && mac !== '000000000000' && mac !== 'FFFFFFFFFFFF') {
    return toSafeId(`mac_${mac.toLowerCase()}`, 'dev');
  }
  const ip = (device.ipAddress || '').trim();
  if (ip && ip !== 'Tapo Cloud' && ip !== '0.0.0.0') {
    return toSafeId(`ip_${device.brand}_${ip}`, 'dev');
  }
  return toSafeId(`name_${device.brand}_${device.name}_${device.id}`, 'dev');
}

export function buildGroupKey(group: Pick<DeviceGroupSummary, 'id' | 'externalId' | 'name' | 'ecosystem'>): string {
  const ext = (group.externalId || '').trim();
  if (ext) return toSafeId(`gext_${group.ecosystem}_${ext}`, 'grp');
  return toSafeId(`grp_${group.ecosystem}_${group.name}`, 'grp');
}

function sanitizeDevicePayload(
  uid: string,
  device: HomeDevice
): Omit<SyncedDeviceDoc, 'createdAt' | 'updatedAt'> {
  const deviceKey = buildDeviceKey(device);
  const brand: DeviceBrand = VALID_BRANDS.has(device.brand) ? device.brand : 'wifi_client';
  const category: DeviceCategory = VALID_CATEGORIES.has(device.category) ? device.category : 'client';
  const source: DeviceSource = VALID_SOURCES.has(device.source) ? device.source : 'manual';
  const qosPriority: QosPriority = VALID_QOS.has(device.qosPriority) ? device.qosPriority : 'normal';
  const groups = Array.from(
    new Set(
      (Array.isArray(device.groups) ? device.groups : [])
        .map((g) => clampStr(g, 60))
        .filter(Boolean)
    )
  ).slice(0, 20);

  return {
    ownerId: uid,
    deviceKey,
    name: clampStr(device.name, 100) || 'Appareil',
    brand,
    category,
    room: clampStr(device.room, 80),
    ipAddress: clampStr(device.ipAddress, 64),
    macAddress: clampStr(device.macAddress, 32),
    wifiBand: clampStr(device.wifiBand, 32),
    model: clampStr(device.model, 80),
    source,
    externalId: clampStr(device.externalId, 180),
    groups,
    qosPriority,
    streamUrl: clampStr(device.streamUrl, 500),
    snapshotUrl: clampStr(device.snapshotUrl, 500),
    description: clampStr(device.description, 300),
    motionEnabled: Boolean(device.motionEnabled),
    privacyMode: Boolean(device.privacyMode),
    nightMode: Boolean(device.nightMode),
  };
}

function sanitizeGroupPayload(
  uid: string,
  group: DeviceGroupSummary,
  deviceKeyById: Map<number, string>
): Omit<SyncedGroupDoc, 'createdAt' | 'updatedAt'> {
  const groupKey = buildGroupKey(group);
  const ecosystem = VALID_ECOSYSTEMS.has(group.ecosystem) ? group.ecosystem : 'local';
  const memberKeys = Array.from(
    new Set(
      (Array.isArray(group.deviceIds) ? group.deviceIds : [])
        .map((id) => deviceKeyById.get(id))
        .filter((k): k is string => Boolean(k && VALID_ID_RE.test(k)))
    )
  ).slice(0, 50);

  const cfg: GroupSyncConfig | null = group.syncConfig ?? null;
  const payload: Omit<SyncedGroupDoc, 'createdAt' | 'updatedAt'> = {
    ownerId: uid,
    groupKey,
    externalId: clampStr(group.externalId, 180),
    name: clampStr(group.name, 80) || 'Groupe',
    ecosystem,
    memberKeys,
    hasSyncConfig: Boolean(cfg),
  };

  if (cfg) {
    if (typeof cfg.brightness === 'number' && Number.isFinite(cfg.brightness)) {
      payload.syncBrightness = Math.max(1, Math.min(100, Math.round(cfg.brightness)));
    }
    payload.syncColorMode = cfg.colorMode === 'temp' || cfg.colorMode === 'color' ? cfg.colorMode : 'none';
    if (typeof cfg.colorTemp === 'number' && Number.isFinite(cfg.colorTemp)) {
      payload.syncColorTemp = Math.max(2200, Math.min(6500, Math.round(cfg.colorTemp)));
    }
    payload.syncColorHex = clampStr(cfg.colorHex, 16);
    payload.syncScheduleEnabled = Boolean(cfg.scheduleEnabled);
    payload.syncOnTime = clampStr(cfg.onTime, 8);
    payload.syncOffTime = clampStr(cfg.offTime, 8);
    payload.syncDays = Array.from(
      new Set((Array.isArray(cfg.days) ? cfg.days : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
    )
      .sort((a, b) => a - b)
      .slice(0, 7);
  }

  return payload;
}

export function extractGroupSyncConfig(docData: SyncedGroupDoc): GroupSyncConfig | undefined {
  if (!docData.hasSyncConfig) return undefined;
  return {
    brightness: typeof docData.syncBrightness === 'number' ? docData.syncBrightness : null,
    colorMode: docData.syncColorMode === 'temp' || docData.syncColorMode === 'color' ? docData.syncColorMode : 'none',
    colorTemp: typeof docData.syncColorTemp === 'number' ? docData.syncColorTemp : null,
    colorHex: docData.syncColorHex || null,
    scheduleEnabled: Boolean(docData.syncScheduleEnabled),
    onTime: docData.syncOnTime || '',
    offTime: docData.syncOffTime || '',
    days: Array.isArray(docData.syncDays) && docData.syncDays.length > 0 ? docData.syncDays : [0, 1, 2, 3, 4, 5, 6],
  };
}

const inFlightProfileUpserts = new Map<string, Promise<void>>();

export async function upsertUserProfile(user: User): Promise<void> {
  const existingPromise = inFlightProfileUpserts.get(user.uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const path = `users/${user.uid}/profile/info`;
    const ref = doc(db, 'users', user.uid, 'profile', 'info');
    const resolvedEmail = clampStr(
      user.email || user.providerData?.find((p) => Boolean(p?.email))?.email || '',
      254
    );
    if (resolvedEmail.length < 3) {
      throw new Error('Adresse e-mail Google introuvable sur ce compte.');
    }
    const fields: Record<string, string | FieldValue> = {
      email: resolvedEmail,
      displayName: clampStr(user.displayName || resolvedEmail.split('@')[0] || 'Utilisateur', 120),
      photoURL: clampStr(user.photoURL, 500),
      updatedAt: serverTimestamp(),
    };
    try {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists()) {
          tx.update(ref, fields);
        } else {
          tx.set(ref, {
            ownerId: user.uid,
            ...fields,
            createdAt: serverTimestamp(),
          });
        }
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  })();

  inFlightProfileUpserts.set(user.uid, task);
  try {
    await task;
  } finally {
    if (inFlightProfileUpserts.get(user.uid) === task) {
      inFlightProfileUpserts.delete(user.uid);
    }
  }
}

export async function upsertSyncedDevice(uid: string, device: HomeDevice): Promise<string> {
  const payload = sanitizeDevicePayload(uid, device);
  const path = `users/${uid}/devices/${payload.deviceKey}`;
  const ref = doc(db, 'users', uid, 'devices', payload.deviceKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        const { ownerId: _ownerId, deviceKey: _deviceKey, ...mutable } = payload;
        tx.update(ref, { ...mutable, updatedAt: serverTimestamp() });
      } else {
        tx.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
    return payload.deviceKey;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteSyncedDevice(uid: string, deviceKey: string): Promise<void> {
  if (!VALID_ID_RE.test(deviceKey)) return;
  const path = `users/${uid}/devices/${deviceKey}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'devices', deviceKey));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertSyncedGroup(
  uid: string,
  group: DeviceGroupSummary,
  deviceKeyById: Map<number, string>
): Promise<string> {
  const payload = sanitizeGroupPayload(uid, group, deviceKeyById);
  const path = `users/${uid}/deviceGroups/${payload.groupKey}`;
  const ref = doc(db, 'users', uid, 'deviceGroups', payload.groupKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        const { ownerId: _ownerId, groupKey: _groupKey, ...mutable } = payload;
        tx.update(ref, { ...mutable, updatedAt: serverTimestamp() });
      } else {
        tx.set(ref, {
          ...payload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });
    return payload.groupKey;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteSyncedGroup(uid: string, groupKey: string): Promise<void> {
  if (!VALID_ID_RE.test(groupKey)) return;
  const path = `users/${uid}/deviceGroups/${groupKey}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'deviceGroups', groupKey));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertSyncedPreferences(
  uid: string,
  prefs: {
    darkMode: boolean;
    minimalTaskbar: boolean;
    autoSync: boolean;
    tailscale?: Partial<TailscaleConfig> | null;
  }
): Promise<void> {
  const path = `users/${uid}/settings/preferences`;
  const ref = doc(db, 'users', uid, 'settings', 'preferences');
  const mutable: Record<string, boolean | number | string | FieldValue> = {
    darkMode: Boolean(prefs.darkMode),
    minimalTaskbar: Boolean(prefs.minimalTaskbar),
    autoSync: Boolean(prefs.autoSync),
    updatedAt: serverTimestamp(),
  };
  if (prefs.tailscale) {
    if (typeof prefs.tailscale.tailnetHostname === 'string') {
      mutable.tailscaleHostname = clampStr(prefs.tailscale.tailnetHostname, 180);
    }
    if (
      typeof prefs.tailscale.funnelPort === 'number' &&
      Number.isFinite(prefs.tailscale.funnelPort) &&
      prefs.tailscale.funnelPort >= 1 &&
      prefs.tailscale.funnelPort <= 65535
    ) {
      mutable.funnelPort = Math.round(prefs.tailscale.funnelPort);
    }
    if (typeof prefs.tailscale.exposeStreaming === 'boolean') mutable.exposeStreaming = prefs.tailscale.exposeStreaming;
    if (typeof prefs.tailscale.exposeMusic === 'boolean') mutable.exposeMusic = prefs.tailscale.exposeMusic;
    if (typeof prefs.tailscale.exposeCameras === 'boolean') mutable.exposeCameras = prefs.tailscale.exposeCameras;
    if (typeof prefs.tailscale.exposeDomotics === 'boolean') mutable.exposeDomotics = prefs.tailscale.exposeDomotics;
  }
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists()) {
        tx.update(ref, mutable);
      } else {
        tx.set(ref, {
          ownerId: uid,
          ...mutable,
          createdAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchAllSyncedDevices(uid: string): Promise<SyncedDeviceDoc[]> {
  const path = `users/${uid}/devices`;
  try {
    const q = query(collection(db, 'users', uid, 'devices'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as SyncedDeviceDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchAllSyncedGroups(uid: string): Promise<SyncedGroupDoc[]> {
  const path = `users/${uid}/deviceGroups`;
  try {
    const q = query(collection(db, 'users', uid, 'deviceGroups'), where('ownerId', '==', uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as SyncedGroupDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchSyncedPreferences(uid: string): Promise<SyncedPreferencesDoc | null> {
  const path = `users/${uid}/settings/preferences`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'settings', 'preferences'));
    return snap.exists() ? (snap.data() as SyncedPreferencesDoc) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export function deviceDocSignature(d: SyncedDeviceDoc): string {
  return JSON.stringify([
    d.name,
    d.brand,
    d.category,
    d.room,
    d.ipAddress,
    d.macAddress,
    d.wifiBand,
    d.model,
    d.qosPriority,
    d.streamUrl || '',
    d.snapshotUrl || '',
    d.description || '',
    Boolean(d.motionEnabled),
    Boolean(d.privacyMode),
    Boolean(d.nightMode),
    [...(d.groups || [])].sort(),
  ]);
}

export function groupDocSignature(g: SyncedGroupDoc): string {
  return JSON.stringify([
    g.name,
    g.ecosystem,
    [...(g.memberKeys || [])].sort(),
    Boolean(g.hasSyncConfig),
    g.syncBrightness ?? null,
    g.syncColorMode ?? 'none',
    g.syncColorTemp ?? null,
    g.syncColorHex ?? '',
    Boolean(g.syncScheduleEnabled),
    g.syncOnTime ?? '',
    g.syncOffTime ?? '',
    [...(g.syncDays || [])].sort(),
  ]);
}

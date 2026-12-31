import { useCallback, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import {
  buildDeviceKey,
  buildGroupKey,
  deleteSyncedDevice,
  deleteSyncedGroup,
  deviceDocSignature,
  extractGroupSyncConfig,
  fetchAllSyncedDevices,
  fetchAllSyncedGroups,
  fetchSyncedPreferences,
  groupDocSignature,
  upsertSyncedDevice,
  upsertSyncedGroup,
  upsertSyncedPreferences,
  upsertUserProfile,
  type SyncedDeviceDoc,
  type SyncedGroupDoc,
  type SyncedPreferencesDoc,
} from './googleSync';
import type {
  DeviceBrand,
  DeviceCategory,
  DeviceGroupSummary,
  GroupSyncConfig,
  HomeDevice,
  TailscaleConfig,
} from '../types';

export type GoogleSyncStatus = 'disconnected' | 'connecting' | 'syncing' | 'synced' | 'error';

export interface GoogleSyncCounts {
  devices: number;
  groups: number;
  hasPreferences: boolean;
}

export interface RemoteDeviceCreatePayload {
  name: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  ipAddress: string;
  macAddress: string;
  wifiBand: string;
  streamUrl?: string;
  snapshotUrl?: string;
  model?: string;
  externalId?: string;
  source?: HomeDevice['source'];
  groups?: string[];
}

export interface GoogleCloudSyncCallbacks {
  devices: HomeDevice[];
  deviceGroups: DeviceGroupSummary[];
  darkMode: boolean;
  minimalTaskbar: boolean;
  tailscaleConfig: TailscaleConfig | null;
  localReady: boolean;
  onApplyDeviceCreate: (payload: RemoteDeviceCreatePayload) => Promise<HomeDevice | undefined>;
  onApplyDeviceUpdate: (id: number, patch: Partial<HomeDevice>) => Promise<HomeDevice | undefined>;
  onApplyDeviceDelete: (id: number) => Promise<void>;
  onApplyGroupCreate: (payload: {
    name: string;
    memberIds: number[];
    syncEcosystems?: boolean;
    syncConfig?: GroupSyncConfig;
  }) => Promise<unknown>;
  onApplyGroupUpdate: (
    groupId: string,
    payload: { name?: string; memberIds?: number[]; syncConfig?: GroupSyncConfig }
  ) => Promise<unknown>;
  onApplyGroupDelete: (groupId: string) => Promise<unknown>;
  onApplyPreferences: (prefs: { darkMode: boolean; minimalTaskbar: boolean }) => void;
  onApplyTailscaleConfig?: (patch: Partial<TailscaleConfig>) => Promise<void>;
}

const AUTO_SYNC_STORAGE_KEY = 'sysnest.google.autoSync';

function readStoredAutoSync(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_SYNC_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function saveStoredAutoSync(val: boolean): void {
  try {
    localStorage.setItem(AUTO_SYNC_STORAGE_KEY, val ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

function parseFriendlySyncError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('popup-closed-by-user')) return 'Connexion Google annulée.';
  if (msg.includes('popup-blocked')) return 'La fenêtre de connexion Google a été bloquée par le navigateur.';
  if (msg.includes('auth/unauthorized-domain')) {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `Domaine non autorisé par Firebase Auth${host ? ` (${host})` : ''}. Ajoutez ce domaine dans Firebase Console → Authentication → Settings → Authorized domains, ou reconfigurez Firebase dans AI Studio.`;
  }
  if (msg.includes('network-request-failed')) return 'Erreur réseau lors de la connexion à Google.';
  if (msg.includes('Quota exceeded')) return 'Quota quotidien Firestore dépassé (réinitialisé à minuit Pacifique).';
  if (msg.includes('Missing or insufficient permissions') || msg.includes('PERMISSION_DENIED')) {
    try {
      const info = JSON.parse(msg) as {
        operationType?: string;
        path?: string | null;
        authInfo?: { emailVerified?: boolean | null; userId?: string | null };
      };
      if (info.authInfo?.emailVerified === false) {
        return 'Accès cloud refusé : votre adresse Google n’est pas vérifiée.';
      }
      if (!info.authInfo?.userId) {
        return 'Accès cloud refusé : session Google expirée ou absente. Reconnectez-vous.';
      }
      const target = [info.operationType, info.path].filter(Boolean).join(' ');
      return `Accès cloud refusé par les règles Firestore${target ? ` (${target})` : ''}. Vérifiez que firestore.rules est déployé sur votre projet Firebase.`;
    } catch {
      return 'Accès cloud refusé par les règles Firestore. Vérifiez votre compte Google et le déploiement de firestore.rules.';
    }
  }
  return msg.length > 180 ? `${msg.slice(0, 180)}…` : msg;
}

export function useGoogleCloudSync(callbacks: GoogleCloudSyncCallbacks) {
  const [authReady, setAuthReady] = useState(false);
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [status, setStatus] = useState<GoogleSyncStatus>('disconnected');
  const [autoSync, setAutoSync] = useState<boolean>(() => readStoredAutoSync());
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastActionSummary, setLastActionSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<GoogleSyncCounts>({
    devices: 0,
    groups: 0,
    hasPreferences: false,
  });

  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const isApplyingRemoteRef = useRef(false);
  const seenDeviceSigsRef = useRef<Map<string, string>>(new Map());
  const seenGroupSigsRef = useRef<Map<string, string>>(new Map());
  const initialHydratedUidRef = useRef<string | null>(null);
  const syncedProfileUidRef = useRef<string | null>(null);
  const prefsDebounceRef = useRef<number | null>(null);
  const lastPushedPrefsSigRef = useRef<string>('');
  const syncInFlightRef = useRef(false);

  const ensureProfileSynced = useCallback(async (user: User) => {
    if (syncedProfileUidRef.current === user.uid) return;
    await upsertUserProfile(user);
    syncedProfileUidRef.current = user.uid;
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setGoogleUser(user);
      setAuthReady(true);
      if (!user) {
        setStatus('disconnected');
        setCounts({ devices: 0, groups: 0, hasPreferences: false });
        seenDeviceSigsRef.current.clear();
        seenGroupSigsRef.current.clear();
        initialHydratedUidRef.current = null;
        syncedProfileUidRef.current = null;
        lastPushedPrefsSigRef.current = '';
      } else {
        setStatus('synced');
      }
    });
    return unsubscribe;
  }, []);

  const buildLocalDeviceMap = useCallback((devices: HomeDevice[]) => {
    const byKey = new Map<string, HomeDevice>();
    const keyById = new Map<number, string>();
    for (const d of devices) {
      const key = buildDeviceKey(d);
      byKey.set(key, d);
      keyById.set(d.id, key);
    }
    return { byKey, keyById };
  }, []);

  const applyRemoteDeviceToLocal = useCallback(
    async (remote: SyncedDeviceDoc, localByKey: Map<string, HomeDevice>): Promise<'created' | 'updated' | 'skipped'> => {
      const existing = localByKey.get(remote.deviceKey);
      if (existing) {
        const patch: Partial<HomeDevice> = {};
        if (remote.name && remote.name !== existing.name) patch.name = remote.name;
        if (remote.room !== existing.room) patch.room = remote.room;
        if (remote.qosPriority && remote.qosPriority !== existing.qosPriority) patch.qosPriority = remote.qosPriority;
        if ((remote.description || '') !== (existing.description || '')) patch.description = remote.description || '';
        if (remote.streamUrl !== undefined && remote.streamUrl !== existing.streamUrl) patch.streamUrl = remote.streamUrl;
        if (remote.snapshotUrl !== undefined && remote.snapshotUrl !== existing.snapshotUrl) patch.snapshotUrl = remote.snapshotUrl;
        if (remote.motionEnabled !== undefined && remote.motionEnabled !== existing.motionEnabled) patch.motionEnabled = remote.motionEnabled;
        if (remote.privacyMode !== undefined && remote.privacyMode !== existing.privacyMode) patch.privacyMode = remote.privacyMode;
        if (remote.nightMode !== undefined && remote.nightMode !== existing.nightMode) patch.nightMode = remote.nightMode;
        const remoteGroups = [...(remote.groups || [])].sort();
        const localGroups = [...(existing.groups || [])].sort();
        if (JSON.stringify(remoteGroups) !== JSON.stringify(localGroups)) {
          patch.groups = remote.groups || [];
        }
        if (Object.keys(patch).length === 0) return 'skipped';
        await callbacksRef.current.onApplyDeviceUpdate(existing.id, patch);
        return 'updated';
      }
      const created = await callbacksRef.current.onApplyDeviceCreate({
        name: remote.name,
        brand: remote.brand,
        category: remote.category,
        room: remote.room,
        ipAddress: remote.ipAddress,
        macAddress: remote.macAddress,
        wifiBand: remote.wifiBand || '5 GHz',
        streamUrl: remote.streamUrl,
        snapshotUrl: remote.snapshotUrl,
        model: remote.model,
        externalId: remote.externalId,
        source: remote.source || 'manual',
        groups: remote.groups || [],
      });
      if (created) {
        localByKey.set(remote.deviceKey, created);
      }
      return 'created';
    },
    []
  );

  const applyRemoteGroupToLocal = useCallback(
    async (
      remote: SyncedGroupDoc,
      localGroups: DeviceGroupSummary[],
      localByKey: Map<string, HomeDevice>
    ): Promise<'created' | 'updated' | 'skipped'> => {
      const existing =
        localGroups.find((g) => buildGroupKey(g) === remote.groupKey) ||
        localGroups.find(
          (g) =>
            !g.id.startsWith('room:') &&
            g.name.trim().toLocaleLowerCase() === remote.name.trim().toLocaleLowerCase()
        );
      const memberIds = Array.from(
        new Set(
          (remote.memberKeys || [])
            .map((key) => localByKey.get(key)?.id)
            .filter((id): id is number => typeof id === 'number')
        )
      );
      const syncConfig = extractGroupSyncConfig(remote);

      if (existing) {
        if (existing.id.startsWith('room:')) return 'skipped';
        const nameChanged = existing.name !== remote.name;
        const membersChanged =
          JSON.stringify([...existing.deviceIds].sort((a, b) => a - b)) !==
          JSON.stringify([...memberIds].sort((a, b) => a - b));
        const cfgChanged = JSON.stringify(existing.syncConfig ?? null) !== JSON.stringify(syncConfig ?? null);
        if (!nameChanged && !membersChanged && !cfgChanged) return 'skipped';
        await callbacksRef.current.onApplyGroupUpdate(existing.id, {
          name: remote.name,
          memberIds,
          syncConfig,
        });
        return 'updated';
      }

      await callbacksRef.current.onApplyGroupCreate({
        name: remote.name,
        memberIds,
        syncEcosystems: false,
        syncConfig,
      });
      return 'created';
    },
    []
  );

  const applyRemotePrefsToLocal = useCallback(async (remote: SyncedPreferencesDoc) => {
    callbacksRef.current.onApplyPreferences({
      darkMode: Boolean(remote.darkMode),
      minimalTaskbar: Boolean(remote.minimalTaskbar),
    });
    if (typeof remote.autoSync === 'boolean') {
      setAutoSync(remote.autoSync);
      saveStoredAutoSync(remote.autoSync);
    }
    const localTs = callbacksRef.current.tailscaleConfig;
    if (remote.tailscaleHostname && callbacksRef.current.onApplyTailscaleConfig) {
      const patch: Partial<TailscaleConfig> = {};
      if (!localTs || localTs.tailnetHostname !== remote.tailscaleHostname) {
        patch.tailnetHostname = remote.tailscaleHostname;
      }
      if (typeof remote.funnelPort === 'number' && (!localTs || localTs.funnelPort !== remote.funnelPort)) {
        patch.funnelPort = remote.funnelPort;
      }
      if (typeof remote.exposeStreaming === 'boolean' && localTs?.exposeStreaming !== remote.exposeStreaming) {
        patch.exposeStreaming = remote.exposeStreaming;
      }
      if (typeof remote.exposeMusic === 'boolean' && localTs?.exposeMusic !== remote.exposeMusic) {
        patch.exposeMusic = remote.exposeMusic;
      }
      if (typeof remote.exposeCameras === 'boolean' && localTs?.exposeCameras !== remote.exposeCameras) {
        patch.exposeCameras = remote.exposeCameras;
      }
      if (typeof remote.exposeDomotics === 'boolean' && localTs?.exposeDomotics !== remote.exposeDomotics) {
        patch.exposeDomotics = remote.exposeDomotics;
      }
      if (Object.keys(patch).length > 0) {
        await callbacksRef.current.onApplyTailscaleConfig(patch);
      }
    }
  }, []);

  const pushAllLocal = useCallback(
    async (pruneRemoved = false) => {
      const user = auth.currentUser;
      if (!user || syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      setStatus('syncing');
      setError(null);
      try {
        await ensureProfileSynced(user);
        const { devices, deviceGroups, darkMode, minimalTaskbar, tailscaleConfig } = callbacksRef.current;
        const { keyById } = buildLocalDeviceMap(devices);
        const localDeviceKeys = new Set<string>();
        for (const d of devices) {
          const key = await upsertSyncedDevice(user.uid, d);
          localDeviceKeys.add(key);
        }

        const persistentGroups = deviceGroups.filter((g) => !g.id.startsWith('room:'));
        const localGroupKeys = new Set<string>();
        for (const g of persistentGroups) {
          const key = await upsertSyncedGroup(user.uid, g, keyById);
          localGroupKeys.add(key);
        }

        let prunedCount = 0;
        if (pruneRemoved) {
          const [remoteDevices, remoteGroups] = await Promise.all([
            fetchAllSyncedDevices(user.uid),
            fetchAllSyncedGroups(user.uid),
          ]);
          for (const rd of remoteDevices) {
            if (!localDeviceKeys.has(rd.deviceKey)) {
              await deleteSyncedDevice(user.uid, rd.deviceKey);
              seenDeviceSigsRef.current.delete(rd.deviceKey);
              prunedCount++;
            }
          }
          for (const rg of remoteGroups) {
            if (!localGroupKeys.has(rg.groupKey)) {
              await deleteSyncedGroup(user.uid, rg.groupKey);
              seenGroupSigsRef.current.delete(rg.groupKey);
              prunedCount++;
            }
          }
        }

        await upsertSyncedPreferences(user.uid, {
          darkMode,
          minimalTaskbar,
          autoSync,
          tailscale: tailscaleConfig,
        });

        setCounts({
          devices: localDeviceKeys.size,
          groups: localGroupKeys.size,
          hasPreferences: true,
        });
        setLastSyncedAt(new Date().toISOString());
        setLastActionSummary(
          `Envoyé : ${localDeviceKeys.size} appareil(s), ${localGroupKeys.size} groupe(s)` +
            (prunedCount > 0 ? `, ${prunedCount} supprimé(s) du cloud` : '') +
            '.'
        );
        setStatus('synced');
      } catch (err) {
        setError(parseFriendlySyncError(err));
        setStatus('error');
      } finally {
        syncInFlightRef.current = false;
      }
    },
    [autoSync, buildLocalDeviceMap, ensureProfileSynced]
  );

  const pullAllRemote = useCallback(
    async (pruneLocal = false) => {
      const user = auth.currentUser;
      if (!user || syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      isApplyingRemoteRef.current = true;
      setStatus('syncing');
      setError(null);
      try {
        const [remoteDevices, remoteGroups, remotePrefs] = await Promise.all([
          fetchAllSyncedDevices(user.uid),
          fetchAllSyncedGroups(user.uid),
          fetchSyncedPreferences(user.uid),
        ]);

        const { byKey } = buildLocalDeviceMap(callbacksRef.current.devices);
        const remoteDeviceKeys = new Set<string>();
        let createdDevs = 0;
        let updatedDevs = 0;
        for (const rd of remoteDevices) {
          remoteDeviceKeys.add(rd.deviceKey);
          seenDeviceSigsRef.current.set(rd.deviceKey, deviceDocSignature(rd));
          const result = await applyRemoteDeviceToLocal(rd, byKey);
          if (result === 'created') createdDevs++;
          else if (result === 'updated') updatedDevs++;
        }

        let deletedDevs = 0;
        if (pruneLocal) {
          for (const localDev of callbacksRef.current.devices) {
            const key = buildDeviceKey(localDev);
            if (!remoteDeviceKeys.has(key)) {
              await callbacksRef.current.onApplyDeviceDelete(localDev.id);
              deletedDevs++;
            }
          }
        }

        const remoteGroupKeys = new Set<string>();
        let createdGroups = 0;
        let updatedGroups = 0;
        for (const rg of remoteGroups) {
          remoteGroupKeys.add(rg.groupKey);
          seenGroupSigsRef.current.set(rg.groupKey, groupDocSignature(rg));
          const result = await applyRemoteGroupToLocal(rg, callbacksRef.current.deviceGroups, byKey);
          if (result === 'created') createdGroups++;
          else if (result === 'updated') updatedGroups++;
        }

        let deletedGroups = 0;
        if (pruneLocal) {
          for (const localGrp of callbacksRef.current.deviceGroups) {
            if (localGrp.id.startsWith('room:')) continue;
            if (!remoteGroupKeys.has(buildGroupKey(localGrp))) {
              await callbacksRef.current.onApplyGroupDelete(localGrp.id);
              deletedGroups++;
            }
          }
        }

        if (remotePrefs) {
          await applyRemotePrefsToLocal(remotePrefs);
        }

        setCounts({
          devices: remoteDevices.length,
          groups: remoteGroups.length,
          hasPreferences: Boolean(remotePrefs),
        });
        setLastSyncedAt(new Date().toISOString());
        setLastActionSummary(
          `Importé : ${createdDevs + updatedDevs} appareil(s), ${createdGroups + updatedGroups} groupe(s)` +
            (deletedDevs + deletedGroups > 0 ? `, ${deletedDevs + deletedGroups} supprimé(s)` : '') +
            '.'
        );
        setStatus('synced');
      } catch (err) {
        setError(parseFriendlySyncError(err));
        setStatus('error');
      } finally {
        window.setTimeout(() => {
          isApplyingRemoteRef.current = false;
        }, 400);
        syncInFlightRef.current = false;
      }
    },
    [applyRemoteDeviceToLocal, applyRemoteGroupToLocal, applyRemotePrefsToLocal, buildLocalDeviceMap]
  );

  const mergeSync = useCallback(async () => {
    const user = auth.currentUser;
    if (!user || syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    isApplyingRemoteRef.current = true;
    setStatus('syncing');
    setError(null);
    try {
      await ensureProfileSynced(user);
      const [remoteDevices, remoteGroups, remotePrefs] = await Promise.all([
        fetchAllSyncedDevices(user.uid),
        fetchAllSyncedGroups(user.uid),
        fetchSyncedPreferences(user.uid),
      ]);

      const { byKey, keyById } = buildLocalDeviceMap(callbacksRef.current.devices);
      const remoteDeviceKeys = new Set(remoteDevices.map((d) => d.deviceKey));
      let pushedDevs = 0;
      let pulledDevs = 0;

      // Apply remote devices that are missing locally or have updates
      for (const rd of remoteDevices) {
        seenDeviceSigsRef.current.set(rd.deviceKey, deviceDocSignature(rd));
        const res = await applyRemoteDeviceToLocal(rd, byKey);
        if (res === 'created' || res === 'updated') pulledDevs++;
      }

      // Push local devices that are missing remotely
      for (const localDev of callbacksRef.current.devices) {
        const key = buildDeviceKey(localDev);
        if (!remoteDeviceKeys.has(key)) {
          await upsertSyncedDevice(user.uid, localDev);
          remoteDeviceKeys.add(key);
          pushedDevs++;
        }
      }

      const persistentGroups = callbacksRef.current.deviceGroups.filter((g) => !g.id.startsWith('room:'));
      const remoteGroupKeys = new Set(remoteGroups.map((g) => g.groupKey));
      let pushedGroups = 0;
      let pulledGroups = 0;

      for (const rg of remoteGroups) {
        seenGroupSigsRef.current.set(rg.groupKey, groupDocSignature(rg));
        const res = await applyRemoteGroupToLocal(rg, persistentGroups, byKey);
        if (res === 'created' || res === 'updated') pulledGroups++;
      }

      for (const localGrp of persistentGroups) {
        const key = buildGroupKey(localGrp);
        if (!remoteGroupKeys.has(key)) {
          await upsertSyncedGroup(user.uid, localGrp, keyById);
          remoteGroupKeys.add(key);
          pushedGroups++;
        }
      }

      if (remotePrefs) {
        await applyRemotePrefsToLocal(remotePrefs);
      } else {
        await upsertSyncedPreferences(user.uid, {
          darkMode: callbacksRef.current.darkMode,
          minimalTaskbar: callbacksRef.current.minimalTaskbar,
          autoSync,
          tailscale: callbacksRef.current.tailscaleConfig,
        });
      }

      setCounts({
        devices: remoteDeviceKeys.size,
        groups: remoteGroupKeys.size,
        hasPreferences: true,
      });
      setLastSyncedAt(new Date().toISOString());
      setLastActionSummary(
        `Fusion terminée : ${pulledDevs + pulledGroups} importé(s), ${pushedDevs + pushedGroups} envoyé(s).`
      );
      setStatus('synced');
    } catch (err) {
      setError(parseFriendlySyncError(err));
      setStatus('error');
    } finally {
      window.setTimeout(() => {
        isApplyingRemoteRef.current = false;
      }, 400);
      syncInFlightRef.current = false;
    }
  }, [applyRemoteDeviceToLocal, applyRemoteGroupToLocal, applyRemotePrefsToLocal, autoSync, buildLocalDeviceMap, ensureProfileSynced]);

  // Initial automatic hydration when Google user connects and local SQLite data is ready
  useEffect(() => {
    const uid = googleUser?.uid;
    if (!authReady || !uid || !callbacks.localReady || initialHydratedUidRef.current === uid) return;
    initialHydratedUidRef.current = uid;

    void (async () => {
      try {
        await ensureProfileSynced(googleUser);
        const [remoteDevices, remoteGroups, remotePrefs] = await Promise.all([
          fetchAllSyncedDevices(uid),
          fetchAllSyncedGroups(uid),
          fetchSyncedPreferences(uid),
        ]);
        setCounts({
          devices: remoteDevices.length,
          groups: remoteGroups.length,
          hasPreferences: Boolean(remotePrefs),
        });
        if (autoSync) {
          const cloudEmpty = remoteDevices.length === 0 && remoteGroups.length === 0 && !remotePrefs;
          if (cloudEmpty && (callbacksRef.current.devices.length > 0 || callbacksRef.current.deviceGroups.some((g) => !g.id.startsWith('room:')))) {
            await pushAllLocal(false);
          } else if (!cloudEmpty) {
            await mergeSync();
          }
        }
      } catch (err) {
        setError(parseFriendlySyncError(err));
        setStatus('error');
      }
    })();
  }, [authReady, googleUser, callbacks.localReady, autoSync, ensureProfileSynced, pushAllLocal, mergeSync]);

  // Real-time Firestore listeners (bounded queries, owner-scoped, live sync when autoSync is ON)
  useEffect(() => {
    const uid = googleUser?.uid;
    if (!authReady || !uid || !autoSync || !callbacks.localReady) return;

    let devicesInitialized = false;
    const devicesPath = `users/${uid}/devices`;
    const devicesQuery = query(
      collection(db, 'users', uid, 'devices'),
      where('ownerId', '==', uid),
      limit(100)
    );
    const unsubDevices = onSnapshot(
      devicesQuery,
      (snapshot) => {
        setCounts((prev) => ({ ...prev, devices: snapshot.size }));
        if (!devicesInitialized) {
          devicesInitialized = true;
          for (const d of snapshot.docs) {
            const data = d.data() as SyncedDeviceDoc;
            seenDeviceSigsRef.current.set(data.deviceKey, deviceDocSignature(data));
          }
          return;
        }
        const changes = snapshot.docChanges().filter((c) => !c.doc.metadata.hasPendingWrites);
        if (changes.length === 0) return;

        void (async () => {
          isApplyingRemoteRef.current = true;
          try {
            const { byKey } = buildLocalDeviceMap(callbacksRef.current.devices);
            for (const change of changes) {
              const data = change.doc.data() as SyncedDeviceDoc;
              if (change.type === 'removed') {
                seenDeviceSigsRef.current.delete(data.deviceKey);
                const localDev = byKey.get(data.deviceKey);
                if (localDev) {
                  await callbacksRef.current.onApplyDeviceDelete(localDev.id);
                }
              } else {
                const sig = deviceDocSignature(data);
                if (seenDeviceSigsRef.current.get(data.deviceKey) === sig) continue;
                seenDeviceSigsRef.current.set(data.deviceKey, sig);
                await applyRemoteDeviceToLocal(data, byKey);
              }
            }
            setLastSyncedAt(new Date().toISOString());
          } catch (err) {
            setError(parseFriendlySyncError(err));
          } finally {
            window.setTimeout(() => {
              isApplyingRemoteRef.current = false;
            }, 350);
          }
        })();
      },
      (err) => {
        setError(parseFriendlySyncError(err));
        setStatus('error');
        handleFirestoreError(err, OperationType.LIST, devicesPath);
      }
    );

    let groupsInitialized = false;
    const groupsPath = `users/${uid}/deviceGroups`;
    const groupsQuery = query(
      collection(db, 'users', uid, 'deviceGroups'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const unsubGroups = onSnapshot(
      groupsQuery,
      (snapshot) => {
        setCounts((prev) => ({ ...prev, groups: snapshot.size }));
        if (!groupsInitialized) {
          groupsInitialized = true;
          for (const g of snapshot.docs) {
            const data = g.data() as SyncedGroupDoc;
            seenGroupSigsRef.current.set(data.groupKey, groupDocSignature(data));
          }
          return;
        }
        const changes = snapshot.docChanges().filter((c) => !c.doc.metadata.hasPendingWrites);
        if (changes.length === 0) return;

        void (async () => {
          isApplyingRemoteRef.current = true;
          try {
            const { byKey } = buildLocalDeviceMap(callbacksRef.current.devices);
            for (const change of changes) {
              const data = change.doc.data() as SyncedGroupDoc;
              if (change.type === 'removed') {
                seenGroupSigsRef.current.delete(data.groupKey);
                const localGrp = callbacksRef.current.deviceGroups.find(
                  (g) => !g.id.startsWith('room:') && buildGroupKey(g) === data.groupKey
                );
                if (localGrp) {
                  await callbacksRef.current.onApplyGroupDelete(localGrp.id);
                }
              } else {
                const sig = groupDocSignature(data);
                if (seenGroupSigsRef.current.get(data.groupKey) === sig) continue;
                seenGroupSigsRef.current.set(data.groupKey, sig);
                await applyRemoteGroupToLocal(data, callbacksRef.current.deviceGroups, byKey);
              }
            }
            setLastSyncedAt(new Date().toISOString());
          } catch (err) {
            setError(parseFriendlySyncError(err));
          } finally {
            window.setTimeout(() => {
              isApplyingRemoteRef.current = false;
            }, 350);
          }
        })();
      },
      (err) => {
        setError(parseFriendlySyncError(err));
        setStatus('error');
        handleFirestoreError(err, OperationType.LIST, groupsPath);
      }
    );

    let prefsInitialized = false;
    const prefsPath = `users/${uid}/settings/preferences`;
    const unsubPrefs = onSnapshot(
      doc(db, 'users', uid, 'settings', 'preferences'),
      (snap) => {
        setCounts((prev) => ({ ...prev, hasPreferences: snap.exists() }));
        if (!prefsInitialized) {
          prefsInitialized = true;
          return;
        }
        if (!snap.exists() || snap.metadata.hasPendingWrites) return;
        const data = snap.data() as SyncedPreferencesDoc;
        isApplyingRemoteRef.current = true;
        void applyRemotePrefsToLocal(data)
          .then(() => setLastSyncedAt(new Date().toISOString()))
          .finally(() => {
            window.setTimeout(() => {
              isApplyingRemoteRef.current = false;
            }, 350);
          });
      },
      (err) => {
        setError(parseFriendlySyncError(err));
        setStatus('error');
        handleFirestoreError(err, OperationType.GET, prefsPath);
      }
    );

    return () => {
      unsubDevices();
      unsubGroups();
      unsubPrefs();
    };
  }, [
    authReady,
    googleUser,
    autoSync,
    callbacks.localReady,
    buildLocalDeviceMap,
    applyRemoteDeviceToLocal,
    applyRemoteGroupToLocal,
    applyRemotePrefsToLocal,
  ]);

  // Debounced preference sync whenever darkMode / minimalTaskbar / tailscaleConfig changes
  useEffect(() => {
    const uid = googleUser?.uid;
    if (!authReady || !uid || !autoSync || !callbacks.localReady || isApplyingRemoteRef.current) return;
    const sig = JSON.stringify({
      darkMode: callbacks.darkMode,
      minimalTaskbar: callbacks.minimalTaskbar,
      autoSync,
      tailscaleHostname: callbacks.tailscaleConfig?.tailnetHostname || '',
      funnelPort: callbacks.tailscaleConfig?.funnelPort || 443,
      exposeStreaming: callbacks.tailscaleConfig?.exposeStreaming,
      exposeMusic: callbacks.tailscaleConfig?.exposeMusic,
      exposeCameras: callbacks.tailscaleConfig?.exposeCameras,
      exposeDomotics: callbacks.tailscaleConfig?.exposeDomotics,
    });
    if (!lastPushedPrefsSigRef.current) {
      lastPushedPrefsSigRef.current = sig;
      return;
    }
    if (lastPushedPrefsSigRef.current === sig) return;
    if (prefsDebounceRef.current) window.clearTimeout(prefsDebounceRef.current);
    prefsDebounceRef.current = window.setTimeout(() => {
      lastPushedPrefsSigRef.current = sig;
      void upsertSyncedPreferences(uid, {
        darkMode: callbacksRef.current.darkMode,
        minimalTaskbar: callbacksRef.current.minimalTaskbar,
        autoSync,
        tailscale: callbacksRef.current.tailscaleConfig,
      })
        .then(() => setLastSyncedAt(new Date().toISOString()))
        .catch((err) => setError(parseFriendlySyncError(err)));
    }, 1200);
    return () => {
      if (prefsDebounceRef.current) window.clearTimeout(prefsDebounceRef.current);
    };
  }, [
    authReady,
    googleUser,
    autoSync,
    callbacks.localReady,
    callbacks.darkMode,
    callbacks.minimalTaskbar,
    callbacks.tailscaleConfig,
  ]);

  const signIn = useCallback(async () => {
    setError(null);
    setStatus('connecting');
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      await cred.user.getIdToken(true);
      await ensureProfileSynced(cred.user);
      setStatus('synced');
    } catch (err) {
      setError(parseFriendlySyncError(err));
      setStatus(auth.currentUser ? 'error' : 'disconnected');
    }
  }, [ensureProfileSynced]);

  const signOut = useCallback(async () => {
    setError(null);
    setLastActionSummary(null);
    await firebaseSignOut(auth);
  }, []);

  const toggleAutoSync = useCallback((next: boolean) => {
    setAutoSync(next);
    saveStoredAutoSync(next);
  }, []);

  const notifyDeviceSaved = useCallback((device: HomeDevice) => {
    const uid = auth.currentUser?.uid;
    if (!uid || !autoSync || isApplyingRemoteRef.current) return;
    void upsertSyncedDevice(uid, device)
      .then((key) => {
        seenDeviceSigsRef.current.set(
          key,
          deviceDocSignature({
            ownerId: uid,
            deviceKey: key,
            name: device.name,
            brand: device.brand,
            category: device.category,
            room: device.room,
            ipAddress: device.ipAddress,
            macAddress: device.macAddress,
            wifiBand: device.wifiBand,
            model: device.model,
            source: device.source,
            externalId: device.externalId,
            groups: device.groups,
            qosPriority: device.qosPriority,
            streamUrl: device.streamUrl,
            snapshotUrl: device.snapshotUrl,
            description: device.description,
            motionEnabled: device.motionEnabled,
            privacyMode: device.privacyMode,
            nightMode: device.nightMode,
          })
        );
        setLastSyncedAt(new Date().toISOString());
      })
      .catch((err) => setError(parseFriendlySyncError(err)));
  }, [autoSync]);

  const notifyDeviceDeleted = useCallback((device: HomeDevice) => {
    const uid = auth.currentUser?.uid;
    if (!uid || !autoSync || isApplyingRemoteRef.current) return;
    const key = buildDeviceKey(device);
    seenDeviceSigsRef.current.delete(key);
    void deleteSyncedDevice(uid, key)
      .then(() => setLastSyncedAt(new Date().toISOString()))
      .catch((err) => setError(parseFriendlySyncError(err)));
  }, [autoSync]);

  const notifyGroupSaved = useCallback(
    (group: DeviceGroupSummary, allDevices: HomeDevice[]) => {
      const uid = auth.currentUser?.uid;
      if (!uid || !autoSync || isApplyingRemoteRef.current || group.id.startsWith('room:')) return;
      const { keyById } = buildLocalDeviceMap(allDevices);
      void upsertSyncedGroup(uid, group, keyById)
        .then(() => setLastSyncedAt(new Date().toISOString()))
        .catch((err) => setError(parseFriendlySyncError(err)));
    },
    [autoSync, buildLocalDeviceMap]
  );

  const notifyGroupDeleted = useCallback(
    (group: DeviceGroupSummary) => {
      const uid = auth.currentUser?.uid;
      if (!uid || !autoSync || isApplyingRemoteRef.current || group.id.startsWith('room:')) return;
      const key = buildGroupKey(group);
      seenGroupSigsRef.current.delete(key);
      void deleteSyncedGroup(uid, key)
        .then(() => setLastSyncedAt(new Date().toISOString()))
        .catch((err) => setError(parseFriendlySyncError(err)));
    },
    [autoSync]
  );

  return {
    authReady,
    googleUser,
    status,
    autoSync,
    lastSyncedAt,
    lastActionSummary,
    error,
    counts,
    signIn,
    signOut,
    toggleAutoSync,
    pushAllLocal,
    pullAllRemote,
    mergeSync,
    notifyDeviceSaved,
    notifyDeviceDeleted,
    notifyGroupSaved,
    notifyGroupDeleted,
  };
}

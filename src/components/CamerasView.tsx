import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Moon,
  Shield,
  Plus,
  X,
  RotateCcw,
  Radar,
  KeyRound,
  Video,
  Trash2,
  Settings,
  AlertCircle,
  CheckCircle2,
  Download,
  HardDrive,
  Play,
  Square,
  Eye,
  EyeOff,
} from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import { PasswordInput } from './PasswordInput';
import type {
  DeviceBrand,
  DeviceCategory,
  CameraRecording,
  CameraRecordingState,
  HomeDevice,
  IntegrationsStatus,
  NetworkScanSummary,
} from '../types';

interface CamerasViewProps {
  token: string;
  isAdmin: boolean;
  devices: HomeDevice[];
  integrations: IntegrationsStatus | null;
  onUpdateDevice: (id: number, patch: Partial<HomeDevice & { authPass?: string }>) => Promise<void>;
  onCreateDevice: (payload: {
    name: string;
    brand: DeviceBrand;
    category: DeviceCategory;
    room: string;
    ipAddress: string;
    macAddress: string;
    wifiBand: string;
    streamUrl: string;
    snapshotUrl?: string;
    authUser?: string;
    authPass?: string;
  }) => Promise<void>;
  onDeleteDevice: (id: number) => Promise<void>;
  onBulkDeleteDevices: (ids: number[]) => Promise<void>;
  onScanNetwork: () => Promise<NetworkScanSummary>;
  onSyncTapo: (email: string, password: string) => Promise<{
    ok: boolean;
    syncedCount: number;
    addedCount: number;
    updatedCount: number;
    tapoFound: number;
    camerasFound: number;
  }>;
  onSaveIntegrations: (payload: {
    clearTapo?: boolean;
    cameraDefaultUser?: string;
    cameraDefaultPass?: string;
  }) => Promise<void>;
}

let lastAutoPrivacyProbeAt = 0;
const AUTO_PRIVACY_PROBE_COOLDOWN_MS = 5 * 60_000;

export const CamerasView: React.FC<CamerasViewProps> = ({
  token,
  isAdmin,
  devices,
  integrations,
  onUpdateDevice,
  onCreateDevice,
  onDeleteDevice,
  onBulkDeleteDevices,
  onScanNetwork,
  onSyncTapo,
  onSaveIntegrations,
}) => {
  const cameras = useMemo(() => devices.filter((d) => d.brand === 'camera'), [devices]);
  const [selectedCamIds, setSelectedCamIds] = useState<number[]>([]);
  const [notice, setNotice] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    const valid = new Set(cameras.map((c) => c.id));
    setSelectedCamIds((prev) => prev.filter((id) => valid.has(id)));
  }, [devices]);

  // Live stream state per camera
  const [livePausedIds, setLivePausedIds] = useState<Record<number, boolean>>({});
  const [liveFallbackIds, setLiveFallbackIds] = useState<Record<number, boolean>>({});
  const [liveNonceIds, setLiveNonceIds] = useState<Record<number, number>>({});
  const [liveSnapTick, setLiveSnapTick] = useState<number>(() => Date.now());
  const [visibleCameraIds, setVisibleCameraIds] = useState<Set<number>>(() => new Set());
  const [liveErrorIds, setLiveErrorIds] = useState<Record<number, string>>({});
  const [liveLoadingIds, setLiveLoadingIds] = useState<Record<number, boolean>>({});
  const [liveReadyIds, setLiveReadyIds] = useState<Record<number, boolean>>({});
  const [privacyBusyIds, setPrivacyBusyIds] = useState<Record<number, boolean>>({});
  const [privacyErrors, setPrivacyErrors] = useState<Record<number, string>>({});
  const [deletingCamIds, setDeletingCamIds] = useState<Record<number, boolean>>({});
  const [confirmingDeleteRecordingId, setConfirmingDeleteRecordingId] = useState<number | null>(null);
  const [confirmingDisconnectTapo, setConfirmingDisconnectTapo] = useState(false);
  const cameraViewportRefs = useRef(new Map<number, HTMLDivElement>());
  const cameraImgRefs = useRef(new Map<number, HTMLImageElement>());
  const initializedLiveIdsRef = useRef(new Set<number>());
  const streamTabIdRef = useRef(`${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const cameraIdsKey = useMemo(() => cameras.map((c) => c.id).join(','), [cameras]);
  const [recordingState, setRecordingState] = useState<CameraRecordingState>({
    disks: [],
    storageMount: '',
    recordings: [],
  });
  const [storageMount, setStorageMount] = useState('');
  const [recordingError, setRecordingError] = useState('');
  const [recordingMessage, setRecordingMessage] = useState('');
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [playingRecordingId, setPlayingRecordingId] = useState<number | null>(null);
  const previousRecordingStatuses = useRef(new Map<number, CameraRecording['status']>());
  const recordingPollInFlightRef = useRef(false);

  // Add camera modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [camName, setCamName] = useState('');
  const [camRoom, setCamRoom] = useState('Jardin');
  const [camIp, setCamIp] = useState('192.168.1.72');
  const [camRtsp, setCamRtsp] = useState('rtsp://192.168.1.72:554/stream1');
  const [camSnap, setCamSnap] = useState('');
  const [camUser, setCamUser] = useState('');
  const [camPass, setCamPass] = useState('');

  // Edit camera RTSP / Credentials modal
  const [editingCam, setEditingCam] = useState<HomeDevice | null>(null);
  const [editIp, setEditIp] = useState('');
  const [editRtsp, setEditRtsp] = useState('');
  const [editSnap, setEditSnap] = useState('');
  const [editUser, setEditUser] = useState('');
  const [editPass, setEditPass] = useState('');

  // Tapo / Default RTSP sync modal
  const [showTapoModal, setShowTapoModal] = useState(false);
  const [tapoEmail, setTapoEmail] = useState(integrations?.tapoEmail || '');
  const [tapoPassword, setTapoPassword] = useState('');
  const [defUser, setDefUser] = useState(integrations?.cameraDefaultUser || '');
  const [defPass, setDefPass] = useState('');
  const [syncing, setSyncing] = useState(false);

  const loadRecordingState = useCallback(async (force = false) => {
    if (recordingPollInFlightRef.current && !force) return;
    recordingPollInFlightRef.current = true;
    try {
      const updated = await apiFetch<CameraRecordingState>('/api/cameras/recordings', token, {
        timeoutMs: 15_000,
      });
      const previous = previousRecordingStatuses.current;
      const finished = updated.recordings.filter(
        (recording) =>
          recording.status === 'complete' &&
          previous.get(recording.id) === 'recording'
      );
      const failed = updated.recordings.filter(
        (recording) =>
          (recording.status === 'error' || recording.status === 'interrupted') &&
          previous.get(recording.id) === 'recording'
      );
      if (finished.length > 0) {
        setRecordingMessage(
          `Enregistrement terminé : ${finished.map((recording) => recording.cameraName).join(', ')}.`
        );
      }
      previousRecordingStatuses.current = new Map(
        updated.recordings.map((recording) => [recording.id, recording.status])
      );
      setRecordingState(updated);
      setStorageMount(updated.storageMount);
      if (failed.length > 0) {
        setRecordingError(
          failed.map((recording) => `${recording.cameraName} : ${recording.error || 'enregistrement interrompu'}`).join(' · ')
        );
      }
    } finally {
      recordingPollInFlightRef.current = false;
    }
  }, [token]);

  const hasActiveRecordings = recordingState.recordings.some((recording) => recording.status === 'recording');
  useEffect(() => {
    if (!isAdmin) return;
    void loadRecordingState().catch((error: unknown) => {
      setRecordingError(error instanceof Error ? error.message : 'Impossible de charger les enregistrements.');
    });
    const timer = window.setInterval(() => {
      void loadRecordingState().catch((error: unknown) => {
        setRecordingError(error instanceof Error ? error.message : 'Impossible d’actualiser les enregistrements.');
      });
    }, hasActiveRecordings ? 3000 : 30_000);
    return () => window.clearInterval(timer);
  }, [isAdmin, loadRecordingState, hasActiveRecordings]);

  useEffect(() => {
    if (!token || cameras.length === 0) return;
    const now = Date.now();
    if (now - lastAutoPrivacyProbeAt < AUTO_PRIVACY_PROBE_COOLDOWN_MS) return;
    lastAutoPrivacyProbeAt = now;
    void apiFetch<{ updatedIds: number[] }>('/api/cameras/probe-privacy', token, {
      method: 'POST',
      timeoutMs: 8_000,
    }).catch(() => {});
  }, [token, cameraIdsKey]);

  // Explicitly abort active MJPEG <img> connections and tell the server to release
  // FFmpeg/RTSP slots immediately whenever leaving the Cameras tab or closing the page.
  useEffect(() => {
    const tabSid = streamTabIdRef.current;
    const releaseStreams = () => {
      cameraImgRefs.current.forEach((img) => {
        try {
          img.removeAttribute('src');
          img.src = '';
        } catch {
          // Best-effort abort
        }
      });
      if (token) {
        void fetch(`/api/cameras/streams/release?sid=${encodeURIComponent(tabSid)}`, {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
          headers: {
            'X-Requested-With': 'SysNest',
            Authorization: `Bearer ${token}`,
          },
        }).catch(() => {});
      }
    };
    window.addEventListener('pagehide', releaseStreams);
    return () => {
      window.removeEventListener('pagehide', releaseStreams);
      releaseStreams();
    };
  }, [token]);

  useEffect(() => {
    if (!('IntersectionObserver' in window)) {
      setVisibleCameraIds(new Set(cameras.slice(0, 4).map((camera) => camera.id)));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      const newlyVisibleIds: number[] = [];
      entries.forEach((entry) => {
        const id = Number((entry.target as HTMLElement).dataset.cameraId);
        if (entry.isIntersecting && Number.isSafeInteger(id)) {
          if (!initializedLiveIdsRef.current.has(id) && !livePausedIds[id]) {
            initializedLiveIdsRef.current.add(id);
            newlyVisibleIds.push(id);
          }
        }
      });

      if (newlyVisibleIds.length > 0) {
        setLiveLoadingIds((current) => {
          const next = { ...current };
          newlyVisibleIds.forEach((id) => {
            const img = cameraImgRefs.current.get(id);
            if (!(img && img.naturalWidth > 0 && img.naturalHeight > 0)) {
              next[id] = true;
            }
          });
          return next;
        });
        setLiveErrorIds((current) => {
          const next = { ...current };
          newlyVisibleIds.forEach((id) => delete next[id]);
          return next;
        });
      }

      setVisibleCameraIds((current) => {
        const next = new Set(current);
        entries.forEach((entry) => {
          const id = Number((entry.target as HTMLElement).dataset.cameraId);
          if (!Number.isSafeInteger(id)) return;
          if (entry.isIntersecting) next.add(id);
          else next.delete(id);
        });
        return next.size === current.size && [...next].every((id) => current.has(id)) ? current : next;
      });
    }, { rootMargin: '180px 0px', threshold: 0.01 });

    cameraViewportRefs.current.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [cameraIdsKey, livePausedIds]);

  const loadingCameraIds = useMemo(
    () => Object.keys(liveLoadingIds).map(Number).filter((id) => Boolean(liveLoadingIds[id])),
    [liveLoadingIds]
  );

  // Detect decoded MJPEG frames (browsers often paint multipart/x-mixed-replace without firing React onLoad)
  useEffect(() => {
    if (loadingCameraIds.length === 0) return;

    const clearDecoded = () => {
      const readyIds = loadingCameraIds.filter((id) => {
        const img = cameraImgRefs.current.get(id);
        return Boolean(img && img.naturalWidth > 0 && img.naturalHeight > 0);
      });
      if (readyIds.length === 0) return;
      setLiveReadyIds((current) => {
        const next = { ...current };
        readyIds.forEach((id) => {
          next[id] = true;
        });
        return next;
      });
      setLiveLoadingIds((current) => {
        const next = { ...current };
        readyIds.forEach((id) => {
          next[id] = false;
        });
        return next;
      });
      setLiveErrorIds((current) => {
        const next = { ...current };
        let changed = false;
        readyIds.forEach((id) => {
          if (next[id]) {
            delete next[id];
            changed = true;
          }
        });
        return changed ? next : current;
      });
    };

    clearDecoded();
    const poll = window.setInterval(clearDecoded, 150);
    const safetyClear = window.setTimeout(() => {
      setLiveLoadingIds((current) => {
        const next = { ...current };
        loadingCameraIds.forEach((id) => {
          next[id] = false;
        });
        return next;
      });
    }, 8_000);

    return () => {
      window.clearInterval(poll);
      window.clearTimeout(safetyClear);
    };
  }, [loadingCameraIds]);

  const mjpegLiveCameraIds = useMemo(() => {
    const ids = new Set<number>();
    for (const cam of cameras) {
      if (ids.size >= 2) break;
      if (
        visibleCameraIds.has(cam.id) &&
        !cam.privacyMode &&
        !livePausedIds[cam.id] &&
        !liveFallbackIds[cam.id]
      ) {
        ids.add(cam.id);
      }
    }
    return ids;
  }, [cameras, visibleCameraIds, livePausedIds, liveFallbackIds]);

  const hasLiveSnapshotPolling = cameras.some(
    (cam) =>
      visibleCameraIds.has(cam.id) &&
      !cam.privacyMode &&
      !livePausedIds[cam.id] &&
      !mjpegLiveCameraIds.has(cam.id) &&
      !liveErrorIds[cam.id]
  );

  useEffect(() => {
    if (!hasLiveSnapshotPolling) return;
    const timer = window.setInterval(() => {
      setLiveSnapTick(Date.now());
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasLiveSnapshotPolling]);

  const fetchCameraDiagnosticError = useCallback(
    async (cameraId: number) => {
      try {
        const res = await fetch(
          `/api/cameras/${cameraId}/live.jpg?token=${encodeURIComponent(token)}&t=${Date.now()}`,
          { credentials: 'include' }
        );
        if (res.ok) {
          setLiveErrorIds((current) => {
            if (!current[cameraId]) return current;
            const next = { ...current };
            delete next[cameraId];
            return next;
          });
          setLiveLoadingIds((current) => ({ ...current, [cameraId]: false }));
          return;
        }
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setLiveErrorIds((current) => ({
          ...current,
          [cameraId]:
            body?.error ||
            'Flux RTSP indisponible. Vérifiez l’adresse, le réseau local et le compte caméra.',
        }));
      } catch {
        setLiveErrorIds((current) => ({
          ...current,
          [cameraId]:
            'Flux RTSP indisponible. Vérifiez l’adresse, le réseau local et le compte caméra.',
        }));
      } finally {
        setLiveLoadingIds((current) => ({ ...current, [cameraId]: false }));
      }
    },
    [token]
  );

  async function handleScanCameras() {
    setScanning(true);
    setNotice(null);
    try {
      const summary = await onScanNetwork();
      if (summary.cameraCount > 0) {
        setNotice({
          type: 'ok',
          text: `${summary.cameraCount} caméra(s) Wi-Fi détectée(s) sur votre réseau (${summary.scannedSubnets.join(', ')}).`,
        });
      } else if (summary.isCloudSandbox) {
        setNotice({
          type: 'error',
          text: 'Hôte Cloud distant : lancez SysNest sur votre PC Windows pour détecter vos caméras ONVIF/RTSP locales, ou synchronisez votre compte TP-Link Tapo.',
        });
      } else {
        setNotice({
          type: 'error',
          text: 'Aucune caméra ONVIF (3702) / RTSP (554) détectée. Vérifiez que « Compte caméra » et ONVIF sont activés dans l’app de votre caméra (Tapo / Reolink / Imou), ou ajoutez son IP manuellement.',
        });
      }
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Échec du scan caméras.',
      });
    } finally {
      setScanning(false);
    }
  }

  async function handleSyncTapoAndRtsp(e: React.FormEvent) {
    e.preventDefault();
    setSyncing(true);
    setNotice(null);
    try {
      await onSaveIntegrations({
        cameraDefaultUser: defUser.trim(),
        cameraDefaultPass: defPass,
      });
      if (tapoEmail.trim() && (tapoPassword || integrations?.hasTapoPassword)) {
        const res = await onSyncTapo(tapoEmail.trim(), tapoPassword);
        setNotice({
          type: 'ok',
          text: `Synchronisation Tapo terminée : ${res.camerasFound} caméra(s) trouvée(s).`,
        });
      } else {
        setNotice({
          type: 'ok',
          text: 'Identifiants RTSP/ONVIF par défaut enregistrés.',
        });
      }
      setShowTapoModal(false);
      setTapoPassword('');
      setDefPass('');
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur de synchronisation.',
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnectTapo() {
    setSyncing(true);
    setNotice(null);
    try {
      await onSaveIntegrations({ clearTapo: true });
      setTapoEmail('');
      setTapoPassword('');
      setConfirmingDisconnectTapo(false);
      setShowTapoModal(false);
      setNotice({ type: 'ok', text: 'Compte TP-Link Tapo déconnecté.' });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible de déconnecter Tapo.',
      });
    } finally {
      setSyncing(false);
    }
  }

  async function handleDeleteCamera(cam: HomeDevice) {
    setDeletingCamIds((prev) => ({ ...prev, [cam.id]: true }));
    setLivePausedIds((prev) => ({ ...prev, [cam.id]: true }));
    setNotice(null);
    try {
      await onDeleteDevice(cam.id);
      setSelectedCamIds((prev) => prev.filter((id) => id !== cam.id));
      setNotice({ type: 'ok', text: `Caméra « ${cam.name} » supprimée.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Impossible de supprimer « ${cam.name} ».`;
      setPrivacyErrors((prev) => ({ ...prev, [cam.id]: msg }));
      setNotice({ type: 'error', text: msg });
    } finally {
      setDeletingCamIds((prev) => {
        const next = { ...prev };
        delete next[cam.id];
        return next;
      });
    }
  }

  async function takeSnapshot(cam: HomeDevice) {
    try {
      await apiFetch(`/api/cameras/${cam.id}/snapshot`, token, { method: 'POST' });
      setNotice({ type: 'ok', text: `Capture instantanée enregistrée pour ${cam.name}.` });
    } catch {
      setNotice({ type: 'error', text: 'Erreur lors de la capture.' });
    }
  }

  async function movePtz(cam: HomeDevice, dPan: number, dTilt: number) {
    const nextPan = Math.max(-180, Math.min(180, cam.ptzPan + dPan));
    const nextTilt = Math.max(-45, Math.min(45, cam.ptzTilt + dTilt));
    await onUpdateDevice(cam.id, { ptzPan: nextPan, ptzTilt: nextTilt });
  }

  async function handleTogglePrivacyMode(cam: HomeDevice, nextPrivacy: boolean) {
    setPrivacyBusyIds((prev) => ({ ...prev, [cam.id]: true }));
    setPrivacyErrors((prev) => {
      const next = { ...prev };
      delete next[cam.id];
      return next;
    });
    setNotice(null);
    try {
      await onUpdateDevice(cam.id, { privacyMode: nextPrivacy });
      setNotice({
        type: 'ok',
        text: nextPrivacy
          ? `Mode privé activé sur « ${cam.name} » (objectif masqué).`
          : `Mode privé désactivé sur « ${cam.name} » — flux vidéo réactivé.`,
      });
      if (!nextPrivacy) {
        setLiveErrorIds((prev) => {
          const next = { ...prev };
          delete next[cam.id];
          return next;
        });
        setLiveFallbackIds((prev) => {
          const next = { ...prev };
          delete next[cam.id];
          return next;
        });
        setLiveNonceIds((prev) => ({ ...prev, [cam.id]: (prev[cam.id] || 0) + 1 }));
        setLiveSnapTick(Date.now());
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Impossible de modifier le mode privé de la caméra.';
      setPrivacyErrors((prev) => ({ ...prev, [cam.id]: msg }));
      setNotice({ type: 'error', text: msg });
    } finally {
      setPrivacyBusyIds((prev) => {
        const next = { ...prev };
        delete next[cam.id];
        return next;
      });
    }
  }

  async function handleAddCamera(e: React.FormEvent) {
    e.preventDefault();
    if (!camName.trim()) return;
    await onCreateDevice({
      name: camName.trim(),
      brand: 'camera',
      category: 'camera',
      room: camRoom.trim() || 'Extérieur',
      ipAddress: camIp.trim() || '192.168.1.75',
      macAddress: '98:DA:C4:77:01:B4',
      wifiBand: '2.4 GHz',
      streamUrl: camRtsp.trim(),
      snapshotUrl: camSnap.trim(),
      authUser: camUser.trim(),
      authPass: camPass,
    });
    setCamName('');
    setCamPass('');
    setShowAddModal(false);
  }

  async function handleSaveCamEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCam) return;
    await onUpdateDevice(editingCam.id, {
      ipAddress: editIp.trim() || editingCam.ipAddress,
      streamUrl: editRtsp.trim(),
      snapshotUrl: editSnap.trim(),
      authUser: editUser.trim(),
      authPass: editPass,
    });
    setLiveErrorIds((prev) => {
      const next = { ...prev };
      delete next[editingCam.id];
      return next;
    });
    setLiveFallbackIds((prev) => {
      const next = { ...prev };
      delete next[editingCam.id];
      return next;
    });
    setLiveNonceIds((prev) => ({
      ...prev,
      [editingCam.id]: (prev[editingCam.id] || 0) + 1,
    }));
    setLivePausedIds((current) => {
      const next = { ...current };
      delete next[editingCam.id];
      return next;
    });
    setLiveLoadingIds((current) => ({ ...current, [editingCam.id]: true }));
    setEditingCam(null);
  }

  async function saveRecordingStorage() {
    setRecordingBusy(true);
    setRecordingError('');
    setRecordingMessage('');
    try {
      const updated = await apiFetch<CameraRecordingState>('/api/cameras/recordings/storage', token, {
        method: 'PUT',
        body: JSON.stringify({ mount: storageMount }),
        timeoutMs: 15_000,
      });
      setRecordingState(updated);
      setStorageMount(updated.storageMount);
      setRecordingMessage(`Les vidéos seront enregistrées sur ${updated.storageMount}.`);
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : 'Impossible d’utiliser ce disque.');
    } finally {
      setRecordingBusy(false);
    }
  }

  async function startSelectedRecordings() {
    if (selectedCamIds.length === 0) {
      setRecordingError('Sélectionnez au moins une caméra.');
      return;
    }
    setRecordingBusy(true);
    setRecordingError('');
    setRecordingMessage('');
    try {
      const results = await Promise.all(selectedCamIds.map(async (cameraId) => {
        const cam = cameras.find((camera) => camera.id === cameraId);
        const cameraName = cam?.name || `Caméra ${cameraId}`;
        if (cam?.privacyMode) {
          return `${cameraName} : caméra en mode privé (OFF). Désactivez le mode privé avant d’enregistrer.`;
        }
        try {
          await apiFetch<CameraRecording>(`/api/cameras/${cameraId}/recording`, token, {
            method: 'POST',
            timeoutMs: 25_000,
          });
          return null;
        } catch (error) {
          return `${cameraName} : ${error instanceof Error ? error.message : 'démarrage impossible'}`;
        }
      }));
      await loadRecordingState(true).catch(() => {});
      const failures = results.filter((result): result is string => result !== null);
      if (failures.length > 0) {
        setRecordingError(failures.join(' · '));
      } else {
        setRecordingMessage(`Enregistrement démarré pour ${selectedCamIds.length} caméra(s). Arrêt automatique après 10 minutes.`);
      }
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : 'Impossible de démarrer les enregistrements.');
    } finally {
      setRecordingBusy(false);
    }
  }

  async function stopRecording(cameraId: number) {
    setRecordingBusy(true);
    setRecordingError('');
    try {
      const stopped = await apiFetch<CameraRecording>(`/api/cameras/${cameraId}/recording`, token, {
        method: 'DELETE',
        timeoutMs: 15_000,
      });
      await loadRecordingState(true).catch(() => {});
      setRecordingMessage(
        stopped.status === 'complete'
          ? `Vidéo enregistrée : ${stopped.fileName} (${formatBytes(stopped.sizeBytes)}).`
          : stopped.error || 'L’enregistrement s’est terminé sans fichier vidéo.'
      );
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : 'Impossible d’arrêter cet enregistrement.');
    } finally {
      setRecordingBusy(false);
    }
  }

  async function deleteRecording(recording: CameraRecording) {
    setRecordingBusy(true);
    setRecordingError('');
    try {
      await apiFetch(`/api/camera-recordings/${recording.id}`, token, {
        method: 'DELETE',
        timeoutMs: 15_000,
      });
      if (playingRecordingId === recording.id) setPlayingRecordingId(null);
      setConfirmingDeleteRecordingId(null);
      await loadRecordingState(true).catch(() => {});
      setRecordingMessage(`${recording.fileName} supprimé.`);
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : 'Impossible de supprimer cette vidéo.');
    } finally {
      setRecordingBusy(false);
    }
  }

  const activeRecordings = recordingState.recordings.filter((recording) => recording.status === 'recording');
  const savedRecordings = recordingState.recordings.filter((recording) => recording.status !== 'recording');
  const selectedDisk = recordingState.disks.find((disk) => disk.mount === storageMount);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Caméras IP &amp; Surveillance Wi-Fi Locale
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Détection automatique ONVIF / RTSP / Tapo, flux direct, contrôle PTZ et vision nocturne
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={scanning}
            onClick={handleScanCameras}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Recherche Wi-Fi...' : 'Scanner caméras Wi-Fi'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTapoEmail(integrations?.tapoEmail || '');
              setDefUser(integrations?.cameraDefaultUser || '');
              setShowTapoModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Compte Tapo / RTSP</span>
          </button>

          {cameras.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const allSelected = cameras.every((c) => selectedCamIds.includes(c.id));
                setSelectedCamIds(allSelected ? [] : cameras.map((c) => c.id));
              }}
              className="px-3.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              {cameras.every((c) => selectedCamIds.includes(c.id))
                ? 'Tout désélectionner'
                : 'Tout sélectionner'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Ajouter manuellement
          </button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2.5 px-4 py-2.5 rounded-lg border text-xs ${
            notice.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
              : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
          }`}
        >
          {notice.type === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {isAdmin && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900 sm:p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <Video className="h-4 w-4 text-sky-600" />
                Enregistrement manuel
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Aucune caméra n’enregistre automatiquement. Seules les caméras sélectionnées enregistrent, avec arrêt automatique après 10 minutes.
              </p>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Vidéos enregistrées dans <span className="font-mono">SysNest/Camera recordings</span>
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              <span className="mb-1 flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" /> Disque du serveur
              </span>
              <select
                value={storageMount}
                disabled={recordingBusy || hasActiveRecordings}
                onChange={(event) => setStorageMount(event.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="">Choisir un disque…</option>
                {storageMount && !recordingState.disks.some((disk) => disk.mount === storageMount) && (
                  <option value={storageMount} disabled>{storageMount} (non disponible)</option>
                )}
                {recordingState.disks.map((disk) => (
                  <option
                    key={disk.mount}
                    value={disk.mount}
                    disabled={!disk.writable || disk.freeBytes < 100 * 1024 * 1024}
                  >
                    {disk.mount} · {formatBytes(disk.freeBytes)} libres
                    {!disk.writable ? ' · lecture seule' : disk.freeBytes < 100 * 1024 * 1024 ? ' · espace insuffisant' : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {selectedDisk ? `${formatBytes(selectedDisk.freeBytes)} libres` : 'Disque non sélectionné'}
            </div>
            <button
              type="button"
              disabled={
                recordingBusy ||
                hasActiveRecordings ||
                !storageMount ||
                !selectedDisk?.writable ||
                (selectedDisk?.freeBytes ?? 0) < 100 * 1024 * 1024 ||
                storageMount === recordingState.storageMount
              }
              onClick={() => void saveRecordingStorage()}
              className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200"
            >
              Utiliser ce disque
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sélectionnez une ou plusieurs caméras avec leurs cases, puis démarrez l’enregistrement.
              {storageMount !== recordingState.storageMount && ' Enregistrez d’abord le disque choisi.'}
            </p>
            <button
              type="button"
              disabled={
                recordingBusy ||
                selectedCamIds.length === 0 ||
                !recordingState.storageMount ||
                storageMount !== recordingState.storageMount
              }
              onClick={() => void startSelectedRecordings()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              <span className="h-2 w-2 rounded-full bg-white" />
              Enregistrer {selectedCamIds.length > 0 ? `(${selectedCamIds.length})` : ''}
            </button>
          </div>

          {recordingMessage && (
            <p role="status" aria-live="polite" className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
              {recordingMessage}
            </p>
          )}
          {recordingError && (
            <div role="alert" className="flex items-start justify-between gap-3 rounded-lg bg-red-50 p-3 text-xs text-red-800 dark:bg-red-950/30 dark:text-red-200">
              <span>{recordingError}</span>
              <button type="button" onClick={() => setRecordingError('')} aria-label="Fermer le message" className="shrink-0">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {activeRecordings.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">En cours</h4>
              {activeRecordings.map((recording) => {
                const elapsedSeconds = Math.max(
                  0,
                  Math.floor((Date.now() - Date.parse(recording.startedAt)) / 1000)
                );
                const remainingSeconds = Math.max(0, 600 - elapsedSeconds);
                return (
                  <div key={recording.id} className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-950 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 text-xs">
                      <p className="truncate font-medium text-slate-900 dark:text-slate-100">{recording.cameraName}</p>
                      <p className="text-slate-500 dark:text-slate-400">
                        Arrêt auto dans {Math.floor(remainingSeconds / 60)}:{String(remainingSeconds % 60).padStart(2, '0')} · {recording.storageMount}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={recordingBusy}
                      onClick={() => void stopRecording(recording.cameraId)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-red-200 px-3 py-2 text-xs font-medium text-red-700 disabled:opacity-50 dark:border-red-900 dark:text-red-300"
                    >
                      <Square className="h-3 w-3 fill-current" /> Arrêter
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {playingRecordingId && (
            <div className="rounded-lg bg-black p-2">
              <video
                key={playingRecordingId}
                controls
                playsInline
                className="max-h-[55vh] w-full"
                src={`/api/camera-recordings/${playingRecordingId}/stream?token=${encodeURIComponent(token)}`}
              />
            </div>
          )}

          {savedRecordings.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">Vidéos enregistrées</h4>
              {savedRecordings.map((recording) => (
                <div key={recording.id} className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 text-xs">
                    <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                      {recording.cameraName} · {new Date(recording.startedAt).toLocaleString('fr-CA')}
                    </p>
                    <p className="truncate text-slate-500 dark:text-slate-400">
                      {recording.status === 'complete'
                        ? `${recording.fileName} · ${formatBytes(recording.sizeBytes)} · ${recording.storageMount}`
                        : recording.error || 'Enregistrement interrompu'}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {recording.status === 'complete' && recording.fileAvailable && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPlayingRecordingId(
                            playingRecordingId === recording.id ? null : recording.id
                          )}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-2 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-200"
                        >
                          <Play className="h-3.5 w-3.5" />
                          {playingRecordingId === recording.id ? 'Fermer' : 'Lire'}
                        </button>
                        <a
                          href={`/api/camera-recordings/${recording.id}/file?token=${encodeURIComponent(token)}`}
                          download={recording.fileName}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-2 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-200"
                        >
                          <Download className="h-3.5 w-3.5" /> Télécharger
                        </a>
                      </>
                    )}
                    {confirmingDeleteRecordingId === recording.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={recordingBusy}
                          onClick={() => void deleteRecording(recording)}
                          className="rounded-md bg-red-700 hover:bg-red-800 px-2.5 py-2 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
                        >
                          Confirmer
                        </button>
                        <button
                          type="button"
                          disabled={recordingBusy}
                          onClick={() => setConfirmingDeleteRecordingId(null)}
                          className="rounded-md border border-slate-300 dark:border-slate-700 px-2 py-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          Annuler
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={recordingBusy}
                        onClick={() => setConfirmingDeleteRecordingId(recording.id)}
                        aria-label={`Supprimer ${recording.fileName}`}
                        className="inline-flex items-center justify-center rounded-md border border-red-200 p-2 text-red-700 disabled:opacity-50 dark:border-red-900 dark:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <SelectionBar
        selectedCount={selectedCamIds.length}
        totalVisibleCount={cameras.length}
        allVisibleSelected={
          cameras.length > 0 && cameras.every((c) => selectedCamIds.includes(c.id))
        }
        onToggleSelectAll={() => {
          const allSelected = cameras.every((c) => selectedCamIds.includes(c.id));
          setSelectedCamIds(allSelected ? [] : cameras.map((c) => c.id));
        }}
        onClearSelection={() => setSelectedCamIds([])}
        onDeleteSelected={async () => {
          const idsToDelete = [...selectedCamIds];
          if (idsToDelete.length === 0) return;
          setLivePausedIds((prev) => {
            const next = { ...prev };
            idsToDelete.forEach((id) => {
              next[id] = true;
            });
            return next;
          });
          setNotice(null);
          try {
            await onBulkDeleteDevices(idsToDelete);
            setSelectedCamIds([]);
            setNotice({
              type: 'ok',
              text: `${idsToDelete.length} caméra(s) supprimée(s).`,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Échec de la suppression des caméras sélectionnées.';
            setNotice({ type: 'error', text: msg });
            throw err;
          }
        }}
      />

      {cameras.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
          <Camera className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Aucune caméra Wi-Fi enregistrée
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Cliquez sur « Scanner caméras Wi-Fi » depuis votre PC Windows, ou liez votre compte TP-Link Tapo pour importer vos caméras (C200, C210, C320WS, C500, Reolink, ONVIF).
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {cameras.map((cam) => {
            const isLive = visibleCameraIds.has(cam.id) && !livePausedIds[cam.id] && !cam.privacyMode;
            const usingSnapshotFallback = Boolean(liveFallbackIds[cam.id]) || !mjpegLiveCameraIds.has(cam.id);
            const streamNonce = liveNonceIds[cam.id] || 0;
            const tabSid = streamTabIdRef.current;
            const imgSrc = cam.privacyMode
              ? ''
              : isLive
                ? usingSnapshotFallback
                  ? `/api/cameras/${cam.id}/live.jpg?token=${encodeURIComponent(token)}&sid=${tabSid}&v=${streamNonce}&t=${liveSnapTick}`
                  : `/api/cameras/${cam.id}/live.mjpg?token=${encodeURIComponent(token)}&sid=${tabSid}&v=${streamNonce}`
                : cam.snapshotUrl;
            const isChecked = selectedCamIds.includes(cam.id);
            const hasRtspCredentials =
              Boolean(cam.authUser || integrations?.cameraDefaultUser) &&
              (cam.hasAuthPass || Boolean(integrations?.hasCameraDefaultPass));
            const needsCameraAccount = cam.streamUrl.startsWith('rtsp://') && !hasRtspCredentials;

            return (
              <article
                key={cam.id}
                className={`bg-white dark:bg-slate-900 border rounded-xl overflow-hidden flex flex-col transition-colors ${
                  isChecked
                    ? 'border-sky-600 dark:border-sky-500 ring-1 ring-sky-600/25'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                {/* Camera Video / Snapshot Viewport */}
                <div
                  ref={(element) => {
                    if (element) cameraViewportRefs.current.set(cam.id, element);
                    else cameraViewportRefs.current.delete(cam.id);
                  }}
                  data-camera-id={cam.id}
                  className="relative aspect-video bg-slate-950 overflow-hidden"
                >
                  <label className="absolute top-3 left-3 z-10 inline-flex items-center gap-1.5 px-2 py-1 bg-slate-950/75 border border-white/20 rounded-md text-[11px] font-medium text-white cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label={`Sélectionner ${cam.name}`}
                      checked={isChecked}
                      onChange={() =>
                        setSelectedCamIds((prev) =>
                          prev.includes(cam.id)
                            ? prev.filter((id) => id !== cam.id)
                            : [...prev, cam.id]
                        )
                      }
                      className="rounded border-white/40 accent-sky-500 cursor-pointer"
                    />
                    <span>Sélectionner</span>
                  </label>
                  {imgSrc ? (
                    <img
                      ref={(el) => {
                        if (el) cameraImgRefs.current.set(cam.id, el);
                        else cameraImgRefs.current.delete(cam.id);
                      }}
                      src={imgSrc}
                      alt={cam.name}
                      referrerPolicy="no-referrer"
                      onLoad={() => {
                        setLiveReadyIds((current) => (
                          current[cam.id] ? current : { ...current, [cam.id]: true }
                        ));
                        setLiveLoadingIds((current) => (
                          current[cam.id] ? { ...current, [cam.id]: false } : current
                        ));
                        setLiveErrorIds((current) => {
                          if (!current[cam.id]) return current;
                          const next = { ...current };
                          delete next[cam.id];
                          return next;
                        });
                      }}
                      onError={() => {
                        if (!isLive) return;
                        if (!usingSnapshotFallback) {
                          setLiveFallbackIds((current) => ({ ...current, [cam.id]: true }));
                          setLiveSnapTick(Date.now());
                          return;
                        }
                        void fetchCameraDiagnosticError(cam.id);
                      }}
                      className={`w-full h-full object-cover transition-transform duration-200 ${
                        cam.nightMode ? 'grayscale contrast-125 brightness-90' : ''
                      }`}
                      style={{
                        transform: `translate(${-cam.ptzPan * 0.2}px, ${cam.ptzTilt * 0.4}px) scale(1.06)`,
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-slate-300 px-6 text-center gap-2">
                      <Camera className="w-8 h-8 text-slate-500" />
                      <span className="text-xs font-mono text-slate-300">
                        {cam.ipAddress} · {cam.model || 'Caméra Wi-Fi'}
                      </span>
                      <span className="text-[11px] text-slate-400 max-w-xs">
                        {liveErrorIds[cam.id] ||
                          (needsCameraAccount
                            ? 'Le compte TP-Link importe la caméra, mais ne donne pas accès à la vidéo. Activez le Compte caméra/RTSP dans l’application Tapo.'
                            : liveLoadingIds[cam.id]
                              ? 'Chargement de l’image caméra…'
                              : 'Activez l’aperçu RTSP ci-dessous ou configurez une URL snapshot HTTP.')}
                      </span>
                    </div>
                  )}
                  {cam.privacyMode ? (
                    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/90 px-6 text-center text-white">
                      <EyeOff className="w-8 h-8 text-amber-400" />
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-amber-200">
                          Mode privé actif · OFF
                        </p>
                        <p className="text-[11px] text-slate-300 max-w-xs">
                          Caméra éteinte : l’objectif, le flux vidéo et les captures sont coupés.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(privacyBusyIds[cam.id])}
                        onClick={() => void handleTogglePrivacyMode(cam, false)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 px-3.5 py-2 text-xs font-semibold text-white shadow-lg transition-colors cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        {privacyBusyIds[cam.id] ? 'Désactivation…' : 'Enlever le mode privé'}
                      </button>
                      {privacyErrors[cam.id] && (
                        <p role="alert" className="max-w-sm rounded-md bg-amber-950/90 border border-amber-500/40 px-3 py-2 text-[11px] text-amber-200">
                          {privacyErrors[cam.id]}
                        </p>
                      )}
                    </div>
                  ) : (
                    <>
                      {isLive && liveLoadingIds[cam.id] && (
                        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-xs text-white">
                          Connexion au flux vidéo…
                        </div>
                      )}
                      {isLive && liveErrorIds[cam.id] && (
                        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/85 px-5 text-center text-xs text-red-200">
                          {liveErrorIds[cam.id]}
                        </div>
                      )}
                    </>
                  )}

                  {/* Measured scrim overlay for readability */}
                  <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/80 via-black/40 to-transparent pointer-events-none" />
                  <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between text-white">
                    <div>
                      <h3 className="text-sm font-semibold">{cam.name}</h3>
                      <div className="text-[11px] font-mono text-slate-200">
                        {cam.ipAddress} · {cam.model || 'Wi-Fi Local'} · Pan {cam.ptzPan}° / Tilt {cam.ptzTilt}°
                      </div>
                    </div>
                    <span className={`text-[11px] font-mono ${cam.privacyMode ? 'text-amber-300' : liveReadyIds[cam.id] && isLive && !liveErrorIds[cam.id] ? 'text-emerald-300' : 'text-slate-300'}`}>
                      {cam.privacyMode
                        ? 'Mode privé · OFF'
                        : isLive && !liveErrorIds[cam.id]
                          ? liveReadyIds[cam.id]
                            ? 'Vidéo en direct'
                            : 'Connexion…'
                          : cam.nightMode
                            ? 'IR Nocturne'
                            : 'Veille'}
                    </span>
                  </div>
                </div>

                {/* Camera Interactive Controls */}
                <div className="p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setLiveErrorIds((prev) => {
                            const next = { ...prev };
                            delete next[cam.id];
                            return next;
                          });
                          setLiveFallbackIds((prev) => {
                            const next = { ...prev };
                            delete next[cam.id];
                            return next;
                          });
                          setLiveNonceIds((prev) => ({
                            ...prev,
                            [cam.id]: (prev[cam.id] || 0) + 1,
                          }));
                          setLiveReadyIds((current) => ({ ...current, [cam.id]: false }));
                          setLiveLoadingIds((current) => ({ ...current, [cam.id]: !isLive }));
                          setLivePausedIds((prev) => ({ ...prev, [cam.id]: isLive }));
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          isLive
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" />
                        {isLive ? 'Aperçu actif' : 'Aperçu RTSP'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onUpdateDevice(cam.id, { nightMode: !cam.nightMode })}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          cam.nightMode
                            ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                            : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Moon className="w-3.5 h-3.5" />
                        Nocturne
                      </button>

                      <button
                        type="button"
                        onClick={() => onUpdateDevice(cam.id, { motionEnabled: !cam.motionEnabled })}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          cam.motionEnabled
                            ? 'bg-sky-700 text-white border-sky-700'
                            : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        <Shield className="w-3.5 h-3.5" />
                        Mouvement
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(privacyBusyIds[cam.id])}
                        onClick={() => void handleTogglePrivacyMode(cam, !cam.privacyMode)}
                        aria-pressed={cam.privacyMode}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-60 ${
                          cam.privacyMode
                            ? 'bg-amber-600 hover:bg-amber-500 text-white border-amber-600'
                            : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {cam.privacyMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        {privacyBusyIds[cam.id]
                          ? 'Envoi…'
                          : cam.privacyMode
                            ? 'Enlever mode privé'
                            : 'Mode privé'}
                      </button>

                      {!cam.privacyMode && (
                        <button
                          type="button"
                          disabled={Boolean(privacyBusyIds[cam.id])}
                          onClick={() => void handleTogglePrivacyMode(cam, false)}
                          title="Forcer la désactivation du mode privé sur la caméra"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-emerald-200 dark:border-emerald-800 bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition-colors cursor-pointer disabled:opacity-60"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Démasquer</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={cam.privacyMode}
                        onClick={() => takeSnapshot(cam)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-900 dark:text-slate-100 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        Capture
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCam(cam);
                          setEditIp(cam.ipAddress);
                          setEditRtsp(cam.streamUrl || `rtsp://${cam.ipAddress}:554/stream1`);
                          setEditSnap(cam.snapshotUrl.startsWith('/src/') ? '' : cam.snapshotUrl);
                          setEditUser(cam.authUser || integrations?.cameraDefaultUser || '');
                          setEditPass('');
                        }}
                        className="p-1.5 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                        aria-label={`Paramètres RTSP pour ${cam.name}`}
                      >
                        <Settings className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(deletingCamIds[cam.id])}
                        onClick={() => void handleDeleteCamera(cam)}
                        className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 cursor-pointer"
                        aria-label={`Supprimer ${cam.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {privacyErrors[cam.id] && (
                    <p role="alert" className="rounded-lg bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
                      {privacyErrors[cam.id]}
                    </p>
                  )}

                  {isLive && !cam.privacyMode && liveErrorIds[cam.id] && (
                    <p role="alert" className="rounded-lg bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-800 dark:text-red-200">
                      {liveErrorIds[cam.id]}
                    </p>
                  )}
                  {isLive && !cam.privacyMode && needsCameraAccount && (
                    <p className="rounded-lg bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200">
                      Le mot de passe du compte Tapo n’est pas celui du flux vidéo. Créez un « Compte caméra » dans Tapo (Paramètres de la caméra → Paramètres avancés → Compte caméra), puis entrez ces identifiants avec le bouton ⚙.
                    </p>
                  )}

                  {/* PTZ Directional Pad */}
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate max-w-[280px]">
                      {cam.streamUrl || `rtsp://${cam.ipAddress}:554/stream1`}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => movePtz(cam, -15, 0)}
                        className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                        aria-label="Pivoter à gauche"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePtz(cam, 0, 10)}
                        className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                        aria-label="Incliner vers le haut"
                      >
                        <ChevronUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateDevice(cam.id, { ptzPan: 0, ptzTilt: 0 })}
                        className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                        aria-label="Recentrer PTZ"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePtz(cam, 0, -10)}
                        className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                        aria-label="Incliner vers le bas"
                      >
                        <ChevronDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePtz(cam, 15, 0)}
                        className="p-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md text-slate-700 dark:text-slate-200 cursor-pointer"
                        aria-label="Pivoter à droite"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Modal: Tapo / Default RTSP Credentials */}
      {showTapoModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Compte Tapo &amp; Identifiants RTSP Caméras
              </h3>
              <button type="button" onClick={() => setShowTapoModal(false)} className="text-slate-400 p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              1) Entrez votre compte TP-Link Tapo pour importer vos caméras Tapo. 2) Pour le flux vidéo RTSP direct, renseignez le « Compte de la caméra » créé dans l’app Tapo (Paramètres → Avancés → Compte de la caméra).
            </p>
            <form onSubmit={handleSyncTapoAndRtsp} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  E-mail compte TP-Link Tapo (optionnel si RTSP uniquement)
                </label>
                <input
                  type="email"
                  value={tapoEmail}
                  onChange={(e) => setTapoEmail(e.target.value)}
                  placeholder="vous@exemple.com"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Mot de passe compte TP-Link Tapo
                </label>
                <PasswordInput
                  value={tapoPassword}
                  onChange={(e) => setTapoPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Utilisateur RTSP</label>
                  <input
                    value={defUser}
                    onChange={(e) => setDefUser(e.target.value)}
                    placeholder="camuser"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Mot de passe RTSP</label>
                  <PasswordInput
                    value={defPass}
                    onChange={(e) => setDefPass(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {integrations?.hasTapoPassword ? (
                  confirmingDisconnectTapo ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => void handleDisconnectTapo()}
                        className="px-3 py-2 text-xs font-medium bg-red-700 hover:bg-red-800 text-white rounded-lg disabled:opacity-50 cursor-pointer"
                      >
                        Confirmer déconnexion
                      </button>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirmingDisconnectTapo(false)}
                        className="px-2.5 py-2 text-xs text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => setConfirmingDisconnectTapo(true)}
                      className="px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      Déconnecter Tapo
                    </button>
                  )
                ) : (
                  <span />
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowTapoModal(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={syncing}
                    className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                  >
                    {syncing ? 'Enregistrement...' : 'Enregistrer & Synchroniser'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Edit Camera RTSP / Auth */}
      {editingCam && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Flux &amp; Accès RTSP — {editingCam.name}
              </h3>
              <button type="button" onClick={() => setEditingCam(null)} className="text-slate-400 p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCamEdit} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">IP Locale de la caméra</label>
                <input
                  value={editIp}
                  onChange={(e) => {
                    const nextIp = e.target.value;
                    setEditIp(nextIp);
                    if (!editRtsp || editRtsp.includes(editingCam.ipAddress)) {
                      setEditRtsp(`rtsp://${nextIp}:554/stream1`);
                    }
                  }}
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL RTSP (ex. rtsp://IP:554/stream1)</label>
                <input
                  value={editRtsp}
                  onChange={(e) => setEditRtsp(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Snapshot HTTP (optionnel)</label>
                <input
                  value={editSnap}
                  onChange={(e) => setEditSnap(e.target.value)}
                  placeholder="http://192.168.1.70/snapshot.jpg"
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Identifiant caméra</label>
                  <input
                    value={editUser}
                    onChange={(e) => setEditUser(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Mot de passe caméra</label>
                  <PasswordInput
                    value={editPass}
                    onChange={(e) => setEditPass(e.target.value)}
                    placeholder={editingCam.hasAuthPass ? '(conservé)' : '••••••••'}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingCam(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white rounded-lg cursor-pointer"
                >
                  Enregistrer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add Camera */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Connecter une caméra Wi-Fi / RTSP
              </h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="text-slate-400 p-1 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddCamera} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom de la caméra</label>
                <input
                  required
                  value={camName}
                  onChange={(e) => setCamName(e.target.value)}
                  placeholder="ex. Caméra Tapo C210 — Salon"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Emplacement</label>
                  <input
                    value={camRoom}
                    onChange={(e) => setCamRoom(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Adresse IP</label>
                  <input
                    value={camIp}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCamIp(next);
                      setCamRtsp(`rtsp://${next}:554/stream1`);
                    }}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Flux RTSP local</label>
                <input
                  value={camRtsp}
                  onChange={(e) => setCamRtsp(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Snapshot HTTP (optionnel)</label>
                <input
                  value={camSnap}
                  onChange={(e) => setCamSnap(e.target.value)}
                  placeholder="http://192.168.1.72/snapshot.jpg"
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Identifiant caméra</label>
                  <input
                    value={camUser}
                    onChange={(e) => setCamUser(e.target.value)}
                    placeholder="camuser"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Mot de passe caméra</label>
                  <PasswordInput
                    value={camPass}
                    onChange={(e) => setCamPass(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white rounded-lg cursor-pointer"
                >
                  Ajouter
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

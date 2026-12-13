import React, { useEffect, useMemo, useRef, useState } from 'react';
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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type {
  DeviceBrand,
  DeviceCategory,
  HomeDevice,
  IntegrationsStatus,
  NetworkScanSummary,
} from '../types';

interface CamerasViewProps {
  token: string;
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
    cameraDefaultUser?: string;
    cameraDefaultPass?: string;
  }) => Promise<void>;
}

export const CamerasView: React.FC<CamerasViewProps> = ({
  token,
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

  // Live snapshot refresh state per camera
  const [liveEnabledIds, setLiveEnabledIds] = useState<Record<number, boolean>>({});
  const [liveFrames, setLiveFrames] = useState<Record<number, string>>({});
  const [liveErrorIds, setLiveErrorIds] = useState<Record<number, string>>({});
  const [liveLoadingIds, setLiveLoadingIds] = useState<Record<number, boolean>>({});
  const liveFrameUrls = useRef(new Map<number, string>());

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

  useEffect(() => {
    let active = true;
    const timers = new Map<number, number>();
    const controllers = new Map<number, AbortController>();

    async function refreshLiveFrame(camera: HomeDevice) {
      if (!active || !liveEnabledIds[camera.id]) return;
      const controller = new AbortController();
      controllers.set(camera.id, controller);
      setLiveLoadingIds((current) => ({ ...current, [camera.id]: true }));
      try {
        const response = await fetch(`/api/cameras/${camera.id}/live.jpg`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok) {
          let message = `Flux caméra indisponible (HTTP ${response.status}).`;
          try {
            const body: unknown = await response.json();
            if (
              typeof body === 'object' &&
              body !== null &&
              'error' in body &&
              typeof body.error === 'string'
            ) {
              message = body.error;
            }
          } catch {
            // Keep the HTTP status when the server does not return JSON.
          }
          throw new Error(message);
        }
        const blob = await response.blob();
        if (!blob.type.startsWith('image/') || blob.size < 100) {
          throw new Error('La caméra a retourné une image invalide.');
        }
        if (!active) return;
        const frameUrl = URL.createObjectURL(blob);
        const oldUrl = liveFrameUrls.current.get(camera.id);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        liveFrameUrls.current.set(camera.id, frameUrl);
        setLiveFrames((current) => ({ ...current, [camera.id]: frameUrl }));
        setLiveErrorIds((current) => {
          const next = { ...current };
          delete next[camera.id];
          return next;
        });
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setLiveErrorIds((current) => ({
            ...current,
            [camera.id]: error instanceof Error ? error.message : 'Impossible de lire le flux caméra.',
          }));
        }
      } finally {
        controllers.delete(camera.id);
        if (active) {
          setLiveLoadingIds((current) => ({ ...current, [camera.id]: false }));
          timers.set(camera.id, window.setTimeout(() => void refreshLiveFrame(camera), 6000));
        }
      }
    }

    cameras.filter((camera) => liveEnabledIds[camera.id]).forEach((camera) => {
      void refreshLiveFrame(camera);
    });

    return () => {
      active = false;
      timers.forEach((timer) => window.clearTimeout(timer));
      controllers.forEach((controller) => controller.abort());
      liveFrameUrls.current.forEach((url) => URL.revokeObjectURL(url));
      liveFrameUrls.current.clear();
    };
  }, [cameras, liveEnabledIds, token]);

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
    setLiveEnabledIds((prev) => ({ ...prev, [editingCam.id]: true }));
    setLiveFrames((prev) => {
      const next = { ...prev };
      delete next[editingCam.id];
      return next;
    });
    setEditingCam(null);
  }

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
          await onBulkDeleteDevices(selectedCamIds);
          setSelectedCamIds([]);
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
            const isLive = Boolean(liveEnabledIds[cam.id]);
            const imgSrc = isLive ? liveFrames[cam.id] || cam.snapshotUrl : cam.snapshotUrl;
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
                <div className="relative aspect-video bg-slate-950 overflow-hidden">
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
                      src={imgSrc}
                      alt={cam.name}
                      referrerPolicy="no-referrer"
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

                  {/* Measured scrim overlay for readability */}
                  <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/80 via-black/40 to-transparent pointer-events-none" />
                  <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between text-white">
                    <div>
                      <h3 className="text-sm font-semibold">{cam.name}</h3>
                      <div className="text-[11px] font-mono text-slate-200">
                        {cam.ipAddress} · {cam.model || 'Wi-Fi Local'} · Pan {cam.ptzPan}° / Tilt {cam.ptzTilt}°
                      </div>
                    </div>
                    <span className="text-[11px] font-mono text-emerald-300">
                      {isLive && liveFrames[cam.id] ? 'Aperçu RTSP' : cam.nightMode ? 'IR Nocturne' : 'Veille'}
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
                          setLiveFrames((prev) => {
                            const next = { ...prev };
                            delete next[cam.id];
                            return next;
                          });
                          setLiveEnabledIds((prev) => ({ ...prev, [cam.id]: !prev[cam.id] }));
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
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => takeSnapshot(cam)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-medium rounded-lg transition-colors cursor-pointer"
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
                        onClick={() => onDeleteDevice(cam.id)}
                        className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                        aria-label={`Supprimer ${cam.name}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {isLive && liveErrorIds[cam.id] && (
                    <p role="alert" className="rounded-lg bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-800 dark:text-red-200">
                      {liveErrorIds[cam.id]}
                    </p>
                  )}
                  {isLive && needsCameraAccount && (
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
                <input
                  type="password"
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
                  <input
                    type="password"
                    value={defPass}
                    onChange={(e) => setDefPass(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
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
                  <input
                    type="password"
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
                  <input
                    type="password"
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

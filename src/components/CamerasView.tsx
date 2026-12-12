import React, { useState } from 'react';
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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { DeviceBrand, DeviceCategory, HomeDevice } from '../types';

interface CamerasViewProps {
  token: string;
  devices: HomeDevice[];
  onUpdateDevice: (id: number, patch: Partial<HomeDevice>) => Promise<void>;
  onCreateDevice: (payload: {
    name: string;
    brand: DeviceBrand;
    category: DeviceCategory;
    room: string;
    ipAddress: string;
    macAddress: string;
    wifiBand: string;
    streamUrl: string;
  }) => Promise<void>;
}

export const CamerasView: React.FC<CamerasViewProps> = ({
  token,
  devices,
  onUpdateDevice,
  onCreateDevice,
}) => {
  const cameras = devices.filter((d) => d.brand === 'camera');
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [camName, setCamName] = useState('');
  const [camRoom, setCamRoom] = useState('Jardin');
  const [camIp, setCamIp] = useState('192.168.1.72');
  const [camRtsp, setCamRtsp] = useState('rtsp://192.168.1.72:554/stream1');

  async function takeSnapshot(cam: HomeDevice) {
    try {
      await apiFetch(`/api/cameras/${cam.id}/snapshot`, token, { method: 'POST' });
      setSnapshotNotice(`Capture instantanée enregistrée pour ${cam.name}.`);
      setTimeout(() => setSnapshotNotice(null), 3500);
    } catch {
      setSnapshotNotice('Erreur lors de la capture.');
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
    });
    setCamName('');
    setShowAddModal(false);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Caméras IP &amp; Surveillance Wi-Fi Locale
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Contrôle PTZ, vision nocturne et détection de mouvement synchronisés entre Windows et Mobile
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Ajouter caméra IP
        </button>
      </div>

      {snapshotNotice && (
        <div role="status" className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 rounded-lg text-xs font-medium text-emerald-800 dark:text-emerald-300">
          {snapshotNotice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {cameras.map((cam) => (
          <article
            key={cam.id}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col"
          >
            {/* Camera Video / Snapshot Viewport */}
            <div className="relative aspect-video bg-slate-950 overflow-hidden">
              {cam.snapshotUrl ? (
                <img
                  src={cam.snapshotUrl}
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
                <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Camera className="w-8 h-8" />
                  <span className="text-xs font-mono">{cam.ipAddress}</span>
                </div>
              )}

              {/* Measured scrim overlay for readability */}
              <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/80 via-black/40 to-transparent pointer-events-none" />
              <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between text-white">
                <div>
                  <h3 className="text-sm font-semibold">{cam.name}</h3>
                  <div className="text-[11px] font-mono text-slate-200">
                    {cam.ipAddress} · {cam.bandwidthMbps} Mbps · Pan {cam.ptzPan}° / Tilt {cam.ptzTilt}°
                  </div>
                </div>
                <span className="text-[11px] font-mono text-emerald-300">
                  {cam.nightMode ? 'IR Nocturne' : 'Couleur HD'}
                </span>
              </div>
            </div>

            {/* Camera Interactive Controls */}
            <div className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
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
                    Vision nocturne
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
                    Détection {cam.motionEnabled ? 'active' : 'off'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => takeSnapshot(cam)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  Capture
                </button>
              </div>

              {/* PTZ Directional Pad */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate max-w-[260px]">
                  Flux : {cam.streamUrl || `rtsp://${cam.ipAddress}:554/stream1`}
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
        ))}
      </div>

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
                  placeholder="ex. Caméra Tapo C500 — Garage"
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
                    onChange={(e) => setCamIp(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Flux RTSP / HTTP local</label>
                <input
                  value={camRtsp}
                  onChange={(e) => setCamRtsp(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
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

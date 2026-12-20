import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Camera,
  CheckCircle2,
  Cpu,
  Lightbulb,
  Loader2,
  Plug,
  RefreshCw,
  Router,
  Search,
  ShieldAlert,
  ShieldCheck,
  Speaker,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  DeviceCategory,
  DeviceFirmwareInfo,
  FirmwareInstallResult,
  FirmwareScanResult,
  FirmwareStatus,
} from '../types';

interface FirmwareUpdatesViewProps {
  token: string;
  isAdmin: boolean;
  devicesCount: number;
  liveScan?: FirmwareScanResult | null;
  onScanUpdated?: (scan: FirmwareScanResult) => void;
  onOpenDomotics?: () => void;
}

type StatusFilter = 'all' | 'update_available' | 'up_to_date' | 'unsupported' | 'errors';

function categoryIcon(category: DeviceCategory) {
  switch (category) {
    case 'bulb': return Lightbulb;
    case 'plug': return Plug;
    case 'camera': return Camera;
    case 'echo': return Speaker;
    case 'router': return Router;
    default: return Cpu;
  }
}

function sourceLabel(source: DeviceFirmwareInfo['source']): string {
  switch (source) {
    case 'tapo_local': return 'Tapo local (KLAP)';
    case 'tapo_camera': return 'Caméra Tapo (LAN)';
    case 'tapo_cloud': return 'TP-Link Tapo Cloud';
    case 'home_assistant': return 'Home Assistant';
    case 'alexa': return 'Amazon Alexa';
    default: return 'Non pris en charge';
  }
}

function statusMeta(status: FirmwareStatus): {
  label: string;
  tone: string;
  dot: string;
} {
  switch (status) {
    case 'update_available':
      return {
        label: 'Mise à jour disponible',
        tone: 'text-amber-700 dark:text-amber-300',
        dot: 'bg-amber-500',
      };
    case 'updating':
      return {
        label: 'Installation en cours',
        tone: 'text-sky-700 dark:text-sky-300',
        dot: 'bg-sky-500 animate-pulse',
      };
    case 'updated':
      return {
        label: 'Mis à jour',
        tone: 'text-emerald-700 dark:text-emerald-300',
        dot: 'bg-emerald-500',
      };
    case 'up_to_date':
      return {
        label: 'À jour',
        tone: 'text-emerald-700 dark:text-emerald-300',
        dot: 'bg-emerald-500',
      };
    case 'unreachable':
      return {
        label: 'Injoignable',
        tone: 'text-slate-600 dark:text-slate-300',
        dot: 'bg-slate-400',
      };
    case 'error':
      return {
        label: 'Erreur',
        tone: 'text-rose-700 dark:text-rose-300',
        dot: 'bg-rose-500',
      };
    default:
      return {
        label: 'Non pris en charge',
        tone: 'text-slate-500 dark:text-slate-400',
        dot: 'bg-slate-400/70',
      };
  }
}

function formatCheckedAt(iso: string | null): string {
  if (!iso) return 'Aucune vérification effectuée';
  try {
    return new Date(iso).toLocaleString('fr-CA', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const FirmwareUpdatesView: React.FC<FirmwareUpdatesViewProps> = ({
  token,
  isAdmin,
  devicesCount,
  liveScan = null,
  onScanUpdated,
  onOpenDomotics,
}) => {
  const [scan, setScan] = useState<FirmwareScanResult | null>(liveScan);
  const [loading, setLoading] = useState(!liveScan);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingDeviceId, setCheckingDeviceId] = useState<number | null>(null);
  const [installingDeviceId, setInstallingDeviceId] = useState<number | null>(null);
  const [installingAll, setInstallingAll] = useState(false);
  const [confirmInstallId, setConfirmInstallId] = useState<number | null>(null);
  const [confirmInstallAll, setConfirmInstallAll] = useState(false);
  const [expandedNoteId, setExpandedNoteId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const pollingRef = useRef<number | null>(null);

  const applyScan = useCallback(
    (next: FirmwareScanResult) => {
      setScan(next);
      onScanUpdated?.(next);
    },
    [onScanUpdated]
  );

  useEffect(() => {
    if (liveScan) {
      setScan(liveScan);
    }
  }, [liveScan]);

  useEffect(() => {
    let active = true;
    apiFetch<FirmwareScanResult>('/api/devices/firmware', token)
      .then((res) => {
        if (active) applyScan(res);
      })
      .catch((err) => {
        if (active) {
          setFeedback({
            type: 'error',
            text: err instanceof Error ? err.message : 'Impossible de charger les mises à jour firmware.',
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, applyScan]);

  // Poll progress automatically for devices currently updating
  const updatingIds = useMemo(
    () => (scan?.items || []).filter((item) => item.status === 'updating').map((item) => item.deviceId),
    [scan]
  );

  useEffect(() => {
    if (updatingIds.length === 0) {
      if (pollingRef.current !== null) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const poll = async () => {
      for (const deviceId of updatingIds) {
        if (cancelled) return;
        try {
          await apiFetch<FirmwareInstallResult>(`/api/devices/${deviceId}/firmware/progress`, token);
        } catch {
          // Device may be rebooting during upgrade; retry on next interval
        }
      }
      if (!cancelled) {
        try {
          const fresh = await apiFetch<FirmwareScanResult>('/api/devices/firmware', token);
          if (!cancelled) applyScan(fresh);
        } catch {
          // Ignore transient refresh error
        }
      }
    };

    pollingRef.current = window.setInterval(() => void poll(), 4000);
    return () => {
      cancelled = true;
      if (pollingRef.current !== null) {
        window.clearInterval(pollingRef.current);
        pollingRef.current = null;
      }
    };
  }, [updatingIds, token, applyScan]);

  async function handleCheckAll() {
    setCheckingAll(true);
    setFeedback(null);
    setConfirmInstallAll(false);
    try {
      const result = await apiFetch<FirmwareScanResult>('/api/devices/firmware/check', token, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      applyScan(result);
      setFeedback({
        type: 'ok',
        text:
          result.updatesAvailable > 0
            ? `${result.updatesAvailable} mise(s) à jour firmware détectée(s) sur ${result.totalDevices} appareil(s).`
            : `Vérification terminée : aucune mise à jour disponible sur ${result.totalDevices} appareil(s).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la recherche de mises à jour.',
      });
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleCheckOne(deviceId: number) {
    setCheckingDeviceId(deviceId);
    setFeedback(null);
    try {
      const result = await apiFetch<FirmwareScanResult>('/api/devices/firmware/check', token, {
        method: 'POST',
        body: JSON.stringify({ deviceId }),
      });
      applyScan(result);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible de vérifier cet appareil.',
      });
    } finally {
      setCheckingDeviceId(null);
    }
  }

  async function handleInstallOne(device: DeviceFirmwareInfo) {
    setConfirmInstallId(null);
    setInstallingDeviceId(device.deviceId);
    setFeedback(null);
    try {
      const outcome = await apiFetch<FirmwareInstallResult>(`/api/devices/${device.deviceId}/firmware/install`, token, {
        method: 'POST',
      });
      const fresh = await apiFetch<FirmwareScanResult>('/api/devices/firmware', token);
      applyScan(fresh);
      setFeedback({
        type: 'ok',
        text: `${device.deviceName} : ${outcome.detail}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `Échec du lancement sur ${device.deviceName}.`,
      });
    } finally {
      setInstallingDeviceId(null);
    }
  }

  const installableItems = useMemo(
    () => (scan?.items || []).filter((item) => item.status === 'update_available' && item.canInstall),
    [scan]
  );

  async function handleInstallAll() {
    setConfirmInstallAll(false);
    setInstallingAll(true);
    setFeedback(null);
    let launched = 0;
    const errors: string[] = [];
    for (const item of installableItems) {
      try {
        await apiFetch<FirmwareInstallResult>(`/api/devices/${item.deviceId}/firmware/install`, token, {
          method: 'POST',
        });
        launched += 1;
      } catch (err) {
        errors.push(`${item.deviceName} (${err instanceof Error ? err.message : 'erreur'})`);
      }
    }
    try {
      const fresh = await apiFetch<FirmwareScanResult>('/api/devices/firmware', token);
      applyScan(fresh);
    } catch {
      // Ignore refresh failure
    }
    setInstallingAll(false);
    if (errors.length === 0) {
      setFeedback({
        type: 'ok',
        text: `Installation lancée sur ${launched} appareil(s). Le suivi progresse automatiquement.`,
      });
    } else {
      setFeedback({
        type: 'error',
        text: `${launched} lancée(s), échec sur : ${errors.join(', ')}.`,
      });
    }
  }

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (scan?.items || []).filter((item) => {
      if (statusFilter === 'update_available' && item.status !== 'update_available' && item.status !== 'updating') {
        return false;
      }
      if (statusFilter === 'up_to_date' && item.status !== 'up_to_date' && item.status !== 'updated') {
        return false;
      }
      if (statusFilter === 'unsupported' && item.status !== 'unsupported') {
        return false;
      }
      if (statusFilter === 'errors' && item.status !== 'error' && item.status !== 'unreachable') {
        return false;
      }
      if (!query) return true;
      return `${item.deviceName} ${item.model} ${item.room} ${item.ipAddress} ${item.brand} ${item.currentVersion} ${item.latestVersion}`
        .toLowerCase()
        .includes(query);
    });
  }, [scan, statusFilter, search]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
            Mises à jour firmware des appareils
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Détectez les nouvelles versions logicielles de vos appareils Tapo, TP-Link, caméras et entités Home Assistant, puis installez-les en direct.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && installableItems.length > 0 && !confirmInstallAll && (
            <button
              type="button"
              disabled={installingAll || checkingAll}
              onClick={() => setConfirmInstallAll(true)}
              className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70"
            >
              {installingAll ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine className="h-3.5 w-3.5" />}
              Tout installer ({installableItems.length})
            </button>
          )}
          <button
            type="button"
            disabled={checkingAll || installingAll}
            onClick={() => void handleCheckAll()}
            className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-sky-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingAll ? 'animate-spin' : ''}`} />
            {checkingAll ? 'Recherche en cours…' : 'Rechercher les mises à jour'}
          </button>
        </div>
      </div>

      {/* Inline confirm install all */}
      {confirmInstallAll && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <p>
              Lancer la mise à jour de <strong>{installableItems.length} appareil(s)</strong> ? Ils pourront redémarrer automatiquement et être momentanément indisponibles. Ne coupez pas leur alimentation.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmInstallAll(false)}
              className="cursor-pointer rounded-lg border border-amber-300 px-3 py-1.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/50"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={() => void handleInstallAll()}
              className="cursor-pointer rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
            >
              Confirmer l’installation
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200'
          }`}
        >
          {feedback.type === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <ShieldAlert className="h-4 w-4 shrink-0" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Summary metrics */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Appareils analysés</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {scan?.totalDevices || 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            {formatCheckedAt(scan?.checkedAt ?? null)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Mises à jour disponibles</div>
          <div className={`mt-1 text-2xl font-semibold tabular-nums ${(scan?.updatesAvailable || 0) > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {scan?.updatesAvailable || 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            {(scan?.updating || 0) > 0 ? `${scan?.updating} installation(s) en cours` : 'Prêtes à installer'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Appareils à jour</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {scan?.upToDate || 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">Dernière version active</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Non pris en charge / Erreurs</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {(scan?.unsupported || 0) + (scan?.errors || 0)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 dark:text-slate-500">
            {scan?.errors || 0} injoignable(s) ou en erreur
          </div>
        </div>
      </div>

      {/* Filters & search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'Tous' },
              { id: 'update_available', label: 'Mises à jour' },
              { id: 'up_to_date', label: 'À jour' },
              { id: 'unsupported', label: 'Non pris en charge' },
              { id: 'errors', label: 'Erreurs' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                statusFilter === tab.id
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <label className="relative block sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer un appareil…"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </label>
      </div>

      {/* Results list */}
      {loading ? (
        <div className="h-48 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (scan?.items.length || 0) === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <ShieldCheck className="mx-auto h-8 w-8 text-sky-600 dark:text-sky-400" />
          <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
            {devicesCount === 0
              ? 'Aucun appareil enregistré pour le moment'
              : 'Lancez votre première analyse firmware'}
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
            {devicesCount === 0
              ? 'Ajoutez ou synchronisez vos appareils Tapo, TP-Link, Alexa ou caméras depuis Maison & Wi-Fi.'
              : `SysNest va interroger vos ${devicesCount} appareil(s) enregistré(s) pour vérifier leur version actuelle et les mises à jour disponibles.`}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {devicesCount > 0 ? (
              <button
                type="button"
                disabled={checkingAll}
                onClick={() => void handleCheckAll()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checkingAll ? 'animate-spin' : ''}`} />
                Rechercher les mises à jour
              </button>
            ) : (
              onOpenDomotics && (
                <button
                  type="button"
                  onClick={onOpenDomotics}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  Ouvrir Maison &amp; Wi-Fi
                </button>
              )
            )}
          </div>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Aucun appareil ne correspond à ce filtre.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredItems.map((item) => {
            const Icon = categoryIcon(item.category);
            const meta = statusMeta(item.status);
            const isChecking = checkingDeviceId === item.deviceId;
            const isInstalling = installingDeviceId === item.deviceId;
            const showConfirm = confirmInstallId === item.deviceId;
            const hasNote = Boolean(item.releaseNote);
            const noteOpen = expandedNoteId === item.deviceId;

            return (
              <article
                key={item.deviceId}
                className="rounded-xl border border-slate-200 bg-white p-4 transition dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {item.deviceName}
                        </h3>
                        <span className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${meta.tone}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                          {meta.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {item.model && <span>{item.model}</span>}
                        {item.room && <span>{item.room}</span>}
                        {item.ipAddress && <span className="font-mono">{item.ipAddress}</span>}
                        <span>{sourceLabel(item.source)}</span>
                      </div>

                      {(item.currentVersion || item.latestVersion) && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 font-mono text-xs text-slate-700 dark:text-slate-200">
                          <span>{item.currentVersion || 'Version inconnue'}</span>
                          {item.latestVersion && item.latestVersion !== item.currentVersion && (
                            <>
                              <ArrowRight className="h-3 w-3 text-slate-400" />
                              <span className="font-semibold text-amber-700 dark:text-amber-300">
                                {item.latestVersion}
                              </span>
                            </>
                          )}
                          {item.releaseDate && (
                            <span className="font-sans text-[11px] text-slate-400 dark:text-slate-500">
                              ({item.releaseDate})
                            </span>
                          )}
                        </div>
                      )}

                      {item.detail && (
                        <p className="text-xs text-slate-600 dark:text-slate-400">{item.detail}</p>
                      )}

                      {item.status === 'updating' && (
                        <div className="pt-1 max-w-sm">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                            <div
                              className="h-full rounded-full bg-sky-500 transition-all duration-500"
                              style={{ width: `${Math.max(8, item.progressPercent ?? 25)}%` }}
                            />
                          </div>
                          <div className="mt-1 text-[11px] tabular-nums text-sky-700 dark:text-sky-300">
                            {item.progressPercent !== null ? `${item.progressPercent} %` : 'Mise à jour en cours…'}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {hasNote && (
                      <button
                        type="button"
                        onClick={() => setExpandedNoteId(noteOpen ? null : item.deviceId)}
                        className="cursor-pointer rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {noteOpen ? 'Masquer notes' : 'Notes de version'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isChecking || isInstalling || item.status === 'updating' || checkingAll}
                      onClick={() => void handleCheckOne(item.deviceId)}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <RefreshCw className={`h-3 w-3 ${isChecking ? 'animate-spin' : ''}`} />
                      Vérifier
                    </button>

                    {isAdmin && item.canInstall && item.status === 'update_available' && !showConfirm && (
                      <button
                        type="button"
                        disabled={isInstalling || installingAll}
                        onClick={() => setConfirmInstallId(item.deviceId)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        {isInstalling ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArrowDownToLine className="h-3 w-3" />}
                        Installer
                      </button>
                    )}
                  </div>
                </div>

                {showConfirm && (
                  <div className="mt-3 flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
                    <span>
                      Installer le firmware <strong>{item.latestVersion || 'disponible'}</strong> sur{' '}
                      <strong>{item.deviceName}</strong> ? L’appareil redémarrera automatiquement.
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmInstallId(null)}
                        className="cursor-pointer rounded-md border border-amber-300 px-2.5 py-1 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/50"
                      >
                        Annuler
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleInstallOne(item)}
                        className="cursor-pointer rounded-md bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-700"
                      >
                        Confirmer
                      </button>
                    </div>
                  </div>
                )}

                {hasNote && noteOpen && (
                  <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700 whitespace-pre-wrap dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                    {item.releaseNote}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {!isAdmin && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Vous pouvez rechercher les mises à jour librement. Seul un compte administrateur peut lancer l’installation sur les appareils.
        </p>
      )}
    </div>
  );
};

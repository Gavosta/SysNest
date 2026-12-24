import React, { useMemo, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  Lightbulb,
  Plug,
  Radar,
  RefreshCw,
  RotateCcw,
  Router,
  ShieldAlert,
  Speaker,
  Thermometer,
  Trash2,
  Wifi,
  Plus,
} from 'lucide-react';
import type {
  DeviceBrand,
  DeviceCategory,
  DiscoveredDeviceCandidate,
  DiscoveryState,
} from '../types';

export interface DiscoveryScanResult extends DiscoveryState {
  scannedCount?: number;
  newPendingCount?: number;
  notes?: string[];
}

interface WifiDiscoveryPanelProps {
  discovery: DiscoveryState | null;
  onScan: (includeIgnored?: boolean) => Promise<DiscoveryScanResult>;
  onRefresh: (includeIgnored: boolean) => Promise<DiscoveryState>;
  onAdd: (
    id: number,
    payload: {
      name?: string;
      brand?: DeviceBrand;
      category?: DeviceCategory;
      room?: string;
      model?: string;
    }
  ) => Promise<unknown>;
  onDismiss: (id: number, includeIgnored: boolean) => Promise<DiscoveryState>;
  onRestore: (id: number) => Promise<DiscoveryState>;
  onDelete?: (id: number, includeIgnored: boolean) => Promise<DiscoveryState>;
  onClear: (
    scope: 'ignored' | 'pending' | 'all',
    options?: { category?: CategoryFilter; includeIgnored?: boolean }
  ) => Promise<DiscoveryState>;
  onToggleAutoScan: (enabled: boolean) => Promise<DiscoveryState>;
  categoryFilter?: CategoryFilter;
  onCategoryFilterChange?: (filter: CategoryFilter) => void;
  searchQuery?: string;
}

export type CategoryFilter = 'all' | 'bulb' | 'plug' | 'sensor' | 'camera' | 'other';

export function matchesCategoryFilter(category: DeviceCategory, filter: CategoryFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'other') {
    return category === 'client' || category === 'router' || category === 'echo';
  }
  return category === filter;
}

const CATEGORY_LABELS: Record<DeviceCategory, string> = {
  bulb: 'Lumière',
  plug: 'Prise',
  sensor: 'Capteur',
  camera: 'Caméra',
  echo: 'Echo',
  router: 'Routeur',
  client: 'Client Wi-Fi',
};

const BRAND_LABELS: Record<DeviceBrand, string> = {
  tapo: 'Tapo',
  tplink: 'TP-Link / Kasa',
  alexa: 'Alexa',
  camera: 'Caméra IP',
  wifi_client: 'Wi-Fi générique',
};

function getCategoryIcon(category: DeviceCategory) {
  switch (category) {
    case 'bulb':
      return Lightbulb;
    case 'plug':
      return Plug;
    case 'sensor':
      return Thermometer;
    case 'camera':
      return Camera;
    case 'echo':
      return Speaker;
    case 'router':
      return Router;
    default:
      return Wifi;
  }
}

function getConfidenceBadge(confidence: 'high' | 'medium' | 'low'): { label: string; cls: string } {
  if (confidence === 'high') {
    return {
      label: 'Identifié',
      cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
    };
  }
  if (confidence === 'medium') {
    return {
      label: 'Probable',
      cls: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
    };
  }
  return {
    label: 'À vérifier',
    cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  };
}

export const WifiDiscoveryPanel: React.FC<WifiDiscoveryPanelProps> = ({
  discovery,
  onScan,
  onRefresh,
  onAdd,
  onDismiss,
  onRestore,
  onDelete,
  onClear,
  onToggleAutoScan,
  categoryFilter: controlledCategoryFilter,
  onCategoryFilterChange,
  searchQuery = '',
}) => {
  const [scanning, setScanning] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [internalCategoryFilter, setInternalCategoryFilter] = useState<CategoryFilter>('all');
  const categoryFilter = controlledCategoryFilter ?? internalCategoryFilter;
  const setCategoryFilter = (next: CategoryFilter) => {
    setInternalCategoryFilter(next);
    setConfirmClearTab(false);
    onCategoryFilterChange?.(next);
  };
  const [clearingTab, setClearingTab] = useState(false);
  const [confirmClearTab, setConfirmClearTab] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<number, { name: string; brand: DeviceBrand; category: DeviceCategory; room: string }>>({});

  const candidates = discovery?.candidates ?? [];
  const pendingCount = useMemo(
    () => candidates.filter((c) => c.status === 'pending').length,
    [candidates]
  );
  const ignoredCount = useMemo(
    () => candidates.filter((c) => c.status === 'ignored').length,
    [candidates]
  );

  const normalizedSearchTokens = useMemo(
    () =>
      searchQuery
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [searchQuery]
  );

  const filteredCandidates = useMemo(() => {
    return candidates.filter((c) => {
      if (!showIgnored && c.status !== 'pending') return false;
      if (!matchesCategoryFilter(c.suggestedCategory, categoryFilter)) return false;
      if (normalizedSearchTokens.length === 0) return true;
      const haystack = [
        c.name,
        c.vendor,
        c.suggestedBrand,
        BRAND_LABELS[c.suggestedBrand] || '',
        c.suggestedCategory,
        CATEGORY_LABELS[c.suggestedCategory] || '',
        c.ipAddress,
        c.macAddress,
        c.model,
        c.protocol,
        c.externalId,
        c.ports.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return normalizedSearchTokens.every((token) => haystack.includes(token));
    });
  }, [candidates, categoryFilter, normalizedSearchTokens, showIgnored]);

  const getDraft = (c: DiscoveredDeviceCandidate) => {
    return (
      drafts[c.id] || {
        name: c.name,
        brand: c.suggestedBrand,
        category: c.suggestedCategory,
        room: 'Wi-Fi Local',
      }
    );
  };

  const updateDraft = (c: DiscoveredDeviceCandidate, patch: Partial<{ name: string; brand: DeviceBrand; category: DeviceCategory; room: string }>) => {
    setDrafts((prev) => ({
      ...prev,
      [c.id]: {
        ...getDraft(c),
        ...patch,
      },
    }));
  };

  const handleScan = async () => {
    setScanning(true);
    setFeedback(null);
    try {
      const res = await onScan(showIgnored);
      setNotes(res.notes || []);
      const addedText =
        typeof res.newPendingCount === 'number' && res.newPendingCount > 0
          ? `${res.newPendingCount} nouvel(aux) appareil(s) détecté(s) et prêt(s) à ajouter.`
          : 'Aucun nouvel appareil non enregistré trouvé pour le moment.';
      setFeedback(addedText);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erreur lors de la détection Wi-Fi.');
    } finally {
      setScanning(false);
    }
  };

  const handleToggleShowIgnored = async () => {
    const next = !showIgnored;
    setShowIgnored(next);
    setConfirmClearTab(false);
    try {
      await onRefresh(next);
    } catch {
      // keep current list
    }
  };

  const handleToggleAuto = async () => {
    if (!discovery) return;
    setTogglingAuto(true);
    try {
      await onToggleAutoScan(!discovery.autoScanEnabled);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible de modifier la détection automatique.');
    } finally {
      setTogglingAuto(false);
    }
  };

  const handleAdd = async (c: DiscoveredDeviceCandidate) => {
    const draft = getDraft(c);
    setBusyId(c.id);
    setFeedback(null);
    try {
      await onAdd(c.id, {
        name: draft.name.trim() || c.name,
        brand: draft.brand,
        category: draft.category,
        room: draft.room.trim() || 'Wi-Fi Local',
        model: c.model,
      });
      setFeedback(`« ${draft.name.trim() || c.name} » ajouté à la domotique.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible d’ajouter cet appareil.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (c: DiscoveredDeviceCandidate) => {
    setBusyId(c.id);
    try {
      await onDismiss(c.id, showIgnored);
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (c: DiscoveredDeviceCandidate) => {
    setBusyId(c.id);
    try {
      await onRestore(c.id);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (c: DiscoveredDeviceCandidate) => {
    if (!onDelete) return;
    setBusyId(c.id);
    setFeedback(null);
    try {
      await onDelete(c.id, showIgnored);
      setFeedback(`« ${c.name} » effacé.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible d’effacer cet appareil.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearCurrentTab = async () => {
    setClearingTab(true);
    setFeedback(null);
    try {
      const scope = showIgnored ? 'all' : 'pending';
      await onClear(scope, {
        category: categoryFilter,
        includeIgnored: showIgnored,
      });
      setConfirmClearTab(false);
      setFeedback(
        categoryFilter === 'all'
          ? 'Tous les appareils détectés ont été effacés.'
          : `Les appareils de l’onglet « ${activeTabLabel} » ont été effacés.`
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Impossible d’effacer les appareils.');
    } finally {
      setClearingTab(false);
    }
  };

  const filterOptions: Array<{ key: CategoryFilter; label: string }> = [
    { key: 'all', label: 'Tous' },
    { key: 'bulb', label: 'Lumières' },
    { key: 'plug', label: 'Prises' },
    { key: 'sensor', label: 'Capteurs' },
    { key: 'camera', label: 'Caméras' },
    { key: 'other', label: 'Autres Wi-Fi' },
  ];
  const activeTabLabel = filterOptions.find((o) => o.key === categoryFilter)?.label ?? 'Tous';

  const isCloudSandbox = discovery?.isCloudSandbox ?? false;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300">
            <Radar className={`h-5 w-5 ${scanning ? 'animate-spin' : ''}`} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Détection automatique Wi-Fi
              </h3>
              {pendingCount > 0 && (
                <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                  {pendingCount} nouveau{pendingCount > 1 ? 'x' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Détecte les nouvelles lumières, prises, capteurs et caméras Wi-Fi (Tapo, Kasa, WiZ, Tuya, Shelly, Hue, Sonoff, Yeelight, ONVIF).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={togglingAuto || !discovery}
            onClick={handleToggleAuto}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              discovery?.autoScanEnabled
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                discovery?.autoScanEnabled ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
            Détection auto (5 min)
          </button>

          <button
            type="button"
            onClick={handleToggleShowIgnored}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {showIgnored ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {showIgnored ? 'Masquer ignorés' : 'Voir ignorés'}
          </button>

          <button
            type="button"
            disabled={scanning}
            onClick={handleScan}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? 'Détection…' : 'Détecter maintenant'}
          </button>
        </div>
      </div>

      {isCloudSandbox && (
        <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Aperçu hébergé dans le cloud : le balayage Wi-Fi local (LAN/UDP) nécessite SysNest lancé sur votre PC domestique. La détection via vos comptes Tapo Cloud et Alexa fonctionne quand même dès que vous cliquez sur « Détecter maintenant ».
          </p>
        </div>
      )}

      {(feedback || notes.length > 0) && (
        <div className="mt-3 space-y-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
          {feedback && (
            <div className="flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="h-3.5 w-3.5 text-sky-500" />
              <span>{feedback}</span>
            </div>
          )}
          {notes.map((n, idx) => (
            <p key={idx} className="text-slate-500 dark:text-slate-400">
              {n}
            </p>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setCategoryFilter(opt.key)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                categoryFilter === opt.key
                  ? 'bg-slate-900 text-white dark:bg-sky-500 dark:text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          {discovery?.lastScanAt && (
            <span>
              Dernière vérif. : {new Date(discovery.lastScanAt.replace(' ', 'T') + (discovery.lastScanAt.includes('Z') ? '' : 'Z')).toLocaleString('fr-CA', { dateStyle: 'short', timeStyle: 'short' })}
            </span>
          )}
          {filteredCandidates.length > 0 && (
            confirmClearTab ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={clearingTab}
                  onClick={handleClearCurrentTab}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  {clearingTab ? 'Effacement…' : `Confirmer (${filteredCandidates.length})`}
                </button>
                <button
                  type="button"
                  disabled={clearingTab}
                  onClick={() => setConfirmClearTab(false)}
                  className="inline-flex items-center rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Annuler
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearTab(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 transition hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
              >
                <Trash2 className="h-3 w-3" />
                {categoryFilter === 'all'
                  ? `Tout effacer (${filteredCandidates.length})`
                  : `Effacer ${activeTabLabel} (${filteredCandidates.length})`}
              </button>
            )
          )}
          {showIgnored && ignoredCount > 0 && (
            <button
              type="button"
              onClick={() => onClear('ignored', { includeIgnored: showIgnored })}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
            >
              <Trash2 className="h-3 w-3" />
              Vider ignorés
            </button>
          )}
        </div>
      </div>

      {filteredCandidates.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 py-8 text-center dark:border-slate-800">
          <Wifi className="mx-auto mb-2 h-6 w-6 text-slate-300 dark:text-slate-600" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {showIgnored ? 'Aucun appareil détecté ou ignoré dans cette catégorie.' : 'Aucun nouvel appareil détecté à ajouter.'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Branchez votre future lumière ou prise Wi-Fi puis lancez une détection pour l’ajouter en 1 clic.
          </p>
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {filteredCandidates.map((c) => {
            const draft = getDraft(c);
            const Icon = getCategoryIcon(draft.category);
            const conf = getConfidenceBadge(c.confidence);
            const isIgnored = c.status === 'ignored';
            const isBusy = busyId === c.id;

            return (
              <div
                key={c.id}
                className={`rounded-xl border p-3 transition ${
                  isIgnored
                    ? 'border-slate-200/70 bg-slate-50/70 opacity-75 dark:border-slate-800 dark:bg-slate-900/50'
                    : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white text-sky-600 shadow-xs ring-1 ring-slate-200 dark:bg-slate-900 dark:text-sky-300 dark:ring-slate-700">
                      <Icon className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${conf.cls}`}>
                          {conf.label}
                        </span>
                        {c.vendor && (
                          <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                            {c.vendor}
                          </span>
                        )}
                        {c.protocol && (
                          <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                            {c.protocol}
                          </span>
                        )}
                        {isIgnored && (
                          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            Ignoré
                          </span>
                        )}
                      </div>
                      <p className="mt-1 truncate text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {c.ipAddress} · {c.macAddress}
                        {c.ports.length > 0 ? ` · ports ${c.ports.slice(0, 4).join(', ')}` : ''}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => updateDraft(c, { name: e.target.value })}
                    placeholder="Nom de l’appareil"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <input
                    type="text"
                    value={draft.room}
                    onChange={(e) => updateDraft(c, { room: e.target.value })}
                    placeholder="Pièce (ex. Salon, Chambre)"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <select
                    value={draft.category}
                    onChange={(e) => updateDraft(c, { category: e.target.value as DeviceCategory })}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {(Object.keys(CATEGORY_LABELS) as DeviceCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={draft.brand}
                    onChange={(e) => updateDraft(c, { brand: e.target.value as DeviceBrand })}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {(Object.keys(BRAND_LABELS) as DeviceBrand[]).map((br) => (
                      <option key={br} value={br}>
                        {BRAND_LABELS[br]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  {onDelete && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDelete(c)}
                      title="Effacer cet appareil détecté"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/30 dark:bg-slate-900 dark:text-rose-300 dark:hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Effacer
                    </button>
                  )}
                  {isIgnored ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRestore(c)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restaurer
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleDismiss(c)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    >
                      Ignorer
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleAdd(c)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Ajouter
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};

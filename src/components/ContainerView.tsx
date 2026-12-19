import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Plus,
  RefreshCw,
  ExternalLink,
  Eye,
  Pencil,
  Trash2,
  ShieldCheck,
  ShieldAlert,
  Search,
  X,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Play,
  Square,
  RotateCw,
  Server,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type {
  AuthUser,
  ContainerCategory,
  ContainerMonitor,
  ContainerStatus,
  DockerContainerInfo,
} from '../types';

interface ContainerViewProps {
  token: string;
  currentUser: AuthUser;
  containers: ContainerMonitor[];
  tailscaleBaseUrl?: string | null;
  onRefreshContainers: () => Promise<void>;
}

const CATEGORY_LABELS: Record<ContainerCategory, string> = {
  web: 'Web / Admin',
  media: 'Média',
  cloud: 'Cloud',
  domotics: 'Domotique',
  infra: 'Infrastructure',
  other: 'Autre',
};

const QUICK_PRESETS: Array<{
  name: string;
  containerName: string;
  category: ContainerCategory;
  localPort: number;
  notes: string;
}> = [
  { name: 'Portainer', containerName: 'portainer', category: 'infra', localPort: 9443, notes: 'Gestion Docker & stacks' },
  { name: 'Home Assistant', containerName: 'homeassistant', category: 'domotics', localPort: 8123, notes: 'Passerelle domotique' },
  { name: 'Jellyfin', containerName: 'jellyfin', category: 'media', localPort: 8096, notes: 'Serveur média vidéo' },
  { name: 'Nextcloud', containerName: 'nextcloud', category: 'cloud', localPort: 8443, notes: 'Cloud & synchronisation' },
  { name: 'Grafana', containerName: 'grafana', category: 'infra', localPort: 3001, notes: 'Graphiques & alertes' },
];

function statusLabel(status: ContainerStatus): {
  text: string;
  textClass: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (status) {
    case 'online':
      return {
        text: 'En ligne',
        textClass: 'text-emerald-700 dark:text-emerald-400',
        Icon: CheckCircle2,
      };
    case 'degraded':
      return {
        text: 'Dégradé',
        textClass: 'text-amber-700 dark:text-amber-400',
        Icon: AlertTriangle,
      };
    case 'offline':
      return {
        text: 'Hors ligne',
        textClass: 'text-red-700 dark:text-red-400',
        Icon: XCircle,
      };
    default:
      return {
        text: 'Non testé',
        textClass: 'text-slate-500 dark:text-slate-400',
        Icon: Server,
      };
  }
}

export const ContainerView: React.FC<ContainerViewProps> = ({
  token,
  currentUser,
  containers,
  tailscaleBaseUrl,
  onRefreshContainers,
}) => {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ContainerCategory>('all');
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingSelected, setCheckingSelected] = useState(false);
  const [checkingId, setCheckingId] = useState<number | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<number, boolean>>({});
  const [actionError, setActionError] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [previewTarget, setPreviewTarget] = useState<ContainerMonitor | null>(null);
  const [iframeKey, setIframeKey] = useState(0);

  useEffect(() => {
    const valid = new Set(containers.map((c) => c.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [containers]);

  // Docker Engine State
  const [dockerAvailable, setDockerAvailable] = useState(false);
  const [dockerContainers, setDockerContainers] = useState<DockerContainerInfo[]>([]);
  const [dockerBusyId, setDockerBusyId] = useState<string | null>(null);

  // Add / Edit Modal State
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ContainerMonitor | null>(null);
  const [formName, setFormName] = useState('');
  const [formContainerName, setFormContainerName] = useState('');
  const [formCategory, setFormCategory] = useState<ContainerCategory>('web');
  const [formUrl, setFormUrl] = useState('');
  const [formPort, setFormPort] = useState('443');
  const [formNotes, setFormNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDocker = useCallback(async () => {
    try {
      const res = await apiFetch<{ dockerAvailable: boolean; containers: DockerContainerInfo[] }>(
        '/api/containers/docker',
        token
      );
      setDockerAvailable(res.dockerAvailable);
      setDockerContainers(res.containers);
    } catch {
      setDockerAvailable(false);
    }
  }, [token]);

  useEffect(() => {
    loadDocker();
  }, [loadDocker]);

  // Keep previewTarget synced with latest check telemetry
  useEffect(() => {
    if (!previewTarget) return;
    const latest = containers.find((c) => c.id === previewTarget.id);
    if (latest) setPreviewTarget(latest);
  }, [containers, previewTarget]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return containers.filter((c) => {
      if (categoryFilter !== 'all' && c.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.containerName.toLowerCase().includes(q) ||
        c.httpsUrl.toLowerCase().includes(q) ||
        c.pageTitle.toLowerCase().includes(q)
      );
    });
  }, [containers, search, categoryFilter]);

  const metrics = useMemo(() => {
    const total = containers.length;
    const online = containers.filter((c) => c.status === 'online').length;
    const tlsOk = containers.filter((c) => c.tlsValid).length;
    const latencyList = containers.filter((c) => c.latencyMs > 0).map((c) => c.latencyMs);
    const avgLatency =
      latencyList.length > 0
        ? Math.round(latencyList.reduce((acc, v) => acc + v, 0) / latencyList.length)
        : 0;
    return { total, online, tlsOk, avgLatency };
  }, [containers]);

  function openAddModal(preset?: {
    name?: string;
    containerName?: string;
    category?: ContainerCategory;
    httpsUrl?: string;
    localPort?: number;
    notes?: string;
  }) {
    setEditing(null);
    setFormName(preset?.name || '');
    setFormContainerName(preset?.containerName || '');
    setFormCategory(preset?.category || 'web');
    const suggestedHost = tailscaleBaseUrl ? tailscaleBaseUrl.replace(/:\d+$/, '') : 'https://mon-pc.tailnet.ts.net';
    const defaultPort = preset?.localPort || 443;
    setFormUrl(
      preset?.httpsUrl ||
        (defaultPort === 443 ? suggestedHost : `${suggestedHost}:${defaultPort}`)
    );
    setFormPort(String(defaultPort));
    setFormNotes(preset?.notes || '');
    setErrorMsg(null);
    setModalOpen(true);
  }

  function openEditModal(item: ContainerMonitor) {
    setEditing(item);
    setFormName(item.name);
    setFormContainerName(item.containerName);
    setFormCategory(item.category);
    setFormUrl(item.httpsUrl);
    setFormPort(String(item.localPort));
    setFormNotes(item.notes);
    setErrorMsg(null);
    setModalOpen(true);
  }

  async function handleSaveModal(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSaving(true);
    try {
      const payload = {
        name: formName,
        containerName: formContainerName,
        category: formCategory,
        httpsUrl: formUrl,
        localPort: Number(formPort) || 443,
        notes: formNotes,
      };
      if (editing) {
        await apiFetch(`/api/containers/${editing.id}`, token, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/containers', token, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await onRefreshContainers();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de l’enregistrement.');
    } finally {
      setSaving(false);
    }
  }

  async function handleCheckOne(id: number) {
    setCheckingId(id);
    try {
      await apiFetch(`/api/containers/${id}/check`, token, { method: 'POST' });
      await onRefreshContainers();
    } finally {
      setCheckingId(null);
    }
  }

  async function handleCheckAll() {
    setCheckingAll(true);
    try {
      await apiFetch('/api/containers/check-all', token, { method: 'POST' });
      await onRefreshContainers();
      await loadDocker();
    } finally {
      setCheckingAll(false);
    }
  }

  async function handleDelete(item: ContainerMonitor) {
    setDeletingIds((prev) => ({ ...prev, [item.id]: true }));
    setActionError('');
    try {
      await apiFetch(`/api/containers/${item.id}`, token, { method: 'DELETE' });
      if (previewTarget?.id === item.id) {
        setPreviewTarget(null);
      }
      await onRefreshContainers();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Impossible de supprimer « ${item.name} ».`);
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
    }
  }

  async function handleBulkDelete() {
    if (selectedIds.length === 0) return;
    setActionError('');
    try {
      await apiFetch('/api/containers/bulk-delete', token, {
        method: 'POST',
        body: JSON.stringify({ ids: selectedIds }),
      });
      if (previewTarget && selectedIds.includes(previewTarget.id)) {
        setPreviewTarget(null);
      }
      setSelectedIds([]);
      await onRefreshContainers();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Impossible de supprimer la sélection.';
      setActionError(msg);
      throw err;
    }
  }

  async function handleCheckSelected() {
    if (selectedIds.length === 0) return;
    setCheckingSelected(true);
    try {
      await Promise.all(
        selectedIds.map((id) =>
          apiFetch(`/api/containers/${id}/check`, token, { method: 'POST' })
        )
      );
      await onRefreshContainers();
    } finally {
      setCheckingSelected(false);
    }
  }

  async function handleDockerAction(containerId: string, action: 'start' | 'stop' | 'restart') {
    setDockerBusyId(containerId);
    try {
      const res = await apiFetch<{ dockerAvailable: boolean; containers: DockerContainerInfo[] }>(
        `/api/containers/docker/${encodeURIComponent(containerId)}/${action}`,
        token,
        { method: 'POST' }
      );
      setDockerAvailable(res.dockerAvailable);
      setDockerContainers(res.containers);
    } finally {
      setDockerBusyId(null);
    }
  }

  return (
    <div className="space-y-8">
      {/* KPI Metrics Row */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Sites HTTPS surveillés</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {metrics.total}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Applications en ligne</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
            {metrics.online} / {metrics.total}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Latence moyenne</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {metrics.avgLatency > 0 ? `${metrics.avgLatency} ms` : '—'}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Certificats TLS valides</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-1">
            {metrics.tlsOk}
          </div>
        </div>
      </section>

      {/* Main Toolbar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Box className="w-4 h-4 text-sky-700 dark:text-sky-400" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Containers &amp; Applications HTTPS reliées
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Accédez à vos applications web auto-hébergées et surveillez leur état HTTP, latence et certificat TLS en temps réel.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={checkingAll}
              onClick={handleCheckAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-900 dark:text-slate-100 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`} />
              <span>Tout vérifier</span>
            </button>
            <button
              type="button"
              onClick={() => openAddModal()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Relier un site HTTPS</span>
            </button>
          </div>
        </div>

        {/* Search & Category Segmented Control */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filtrer par nom, container ou URL..."
                className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>

            {filtered.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const allSelected = filtered.every((c) => selectedIds.includes(c.id));
                  setSelectedIds(allSelected ? [] : filtered.map((c) => c.id));
                }}
                className="px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                {filtered.every((c) => selectedIds.includes(c.id))
                  ? 'Tout désélectionner'
                  : 'Tout sélectionner'}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                categoryFilter === 'all'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              Tous
            </button>
            {(Object.keys(CATEGORY_LABELS) as ContainerCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  categoryFilter === cat
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        {actionError && (
          <p role="alert" className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-4 py-2.5 text-xs text-red-700 dark:text-red-300">
            {actionError}
          </p>
        )}

        <SelectionBar
          selectedCount={selectedIds.length}
          totalVisibleCount={filtered.length}
          allVisibleSelected={
            filtered.length > 0 && filtered.every((c) => selectedIds.includes(c.id))
          }
          onToggleSelectAll={() => {
            const allSelected = filtered.every((c) => selectedIds.includes(c.id));
            setSelectedIds(allSelected ? [] : filtered.map((c) => c.id));
          }}
          onClearSelection={() => setSelectedIds([])}
          onDeleteSelected={handleBulkDelete}
          extraActions={
            <button
              type="button"
              disabled={checkingSelected}
              onClick={handleCheckSelected}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingSelected ? 'animate-spin' : ''}`} />
              <span>{checkingSelected ? 'Test...' : 'Tester la sélection'}</span>
            </button>
          }
        />

        {/* Containers Grid or Empty State */}
        {containers.length === 0 ? (
          <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center space-y-4">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Aucun site HTTPS ou container relié pour le moment
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
                Ajoutez vos URL HTTPS (Tailscale Funnel, Reverse Proxy Nginx/Traefik, Portainer, Home Assistant, Jellyfin…) pour y accéder rapidement et suivre leur état.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {tailscaleBaseUrl && (
                <button
                  type="button"
                  onClick={() =>
                    openAddModal({
                      name: 'SysNest Tunnel HTTPS',
                      containerName: 'sysnest-server',
                      category: 'infra',
                      httpsUrl: tailscaleBaseUrl,
                      localPort: 3000,
                      notes: 'Portail principal SysNest via Tailscale Funnel',
                    })
                  }
                  className="px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg cursor-pointer"
                >
                  + SysNest ({tailscaleBaseUrl})
                </button>
              )}
              {QUICK_PRESETS.map((p) => (
                <button
                  key={p.containerName}
                  type="button"
                  onClick={() => openAddModal(p)}
                  className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
                >
                  + {p.name}
                </button>
              ))}
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            Aucun container ne correspond à ce filtre.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
            {filtered.map((c) => {
              const st = statusLabel(c.status);
              const StatusIcon = st.Icon;
              const uptimePct =
                c.uptimeChecks > 0 ? Math.round((c.uptimeOk / c.uptimeChecks) * 100) : null;
              const isBusy = checkingId === c.id;
              const isChecked = selectedIds.includes(c.id);

              return (
                <article
                  key={c.id}
                  className={`border rounded-xl p-5 flex flex-col justify-between gap-4 bg-white dark:bg-slate-900 transition-colors ${
                    isChecked
                      ? 'border-sky-600 dark:border-sky-500 ring-1 ring-sky-600/20'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${c.name}`}
                          checked={isChecked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(c.id)
                                ? prev.filter((id) => id !== c.id)
                                : [...prev, c.id]
                            )
                          }
                          className="mt-0.5 rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer shrink-0"
                        />
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {c.name}
                          </h3>
                          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            <span>{CATEGORY_LABELS[c.category]}</span>
                            {c.containerName && (
                              <>
                                <span className="mx-1.5" aria-hidden="true">·</span>
                                <span className="font-mono">{c.containerName}</span>
                              </>
                            )}
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">:{c.localPort}</span>
                          </div>
                        </div>
                      </div>

                      <div className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 ${st.textClass}`}>
                        <StatusIcon className="w-3.5 h-3.5" />
                        <span>{st.text}</span>
                      </div>
                    </div>

                    <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono text-slate-700 dark:text-slate-300 truncate">
                      {c.httpsUrl}
                    </div>

                    {/* Telemetry Grid */}
                    <div className="grid grid-cols-3 gap-2 text-xs pt-1">
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">HTTP</div>
                        <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {c.httpStatus > 0 ? c.httpStatus : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">Latence</div>
                        <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {c.latencyMs > 0 ? `${c.latencyMs} ms` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">Dispo.</div>
                        <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {uptimePct !== null ? `${uptimePct}%` : '—'}
                        </div>
                      </div>
                    </div>

                    {/* TLS & Live Page Info */}
                    <div className="space-y-1 text-xs text-slate-600 dark:text-slate-400 pt-1 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex items-center gap-1.5">
                        {c.httpsUrl.startsWith('https://') ? (
                          c.tlsValid ? (
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          )
                        ) : (
                          <ShieldAlert className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                        <span className="truncate">
                          {c.httpsUrl.startsWith('https://')
                            ? c.tlsValid
                              ? `TLS valide${c.tlsIssuer ? ` · ${c.tlsIssuer}` : ''}`
                              : c.status === 'offline'
                                ? 'TLS non joignable'
                                : 'Certificat auto-signé ou non vérifié'
                            : 'Connexion HTTP non chiffrée'}
                        </span>
                      </div>
                      {c.pageTitle && (
                        <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          Page : {c.pageTitle}
                        </div>
                      )}
                      {c.lastError && (
                        <div className="truncate text-[11px] text-red-600 dark:text-red-400">
                          Erreur : {c.lastError}
                        </div>
                      )}
                      {c.notes && (
                        <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {c.notes}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-1.5">
                      <a
                        href={c.httpsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg whitespace-nowrap"
                      >
                        <span>Ouvrir</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewTarget(c);
                          setIframeKey((k) => k + 1);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Moniteur</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleCheckOne(c.id)}
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                        title="Vérifier maintenant"
                        aria-label={`Tester ${c.name}`}
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(c)}
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                        title="Modifier"
                        aria-label={`Modifier ${c.name}`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(deletingIds[c.id])}
                        onClick={() => void handleDelete(c)}
                        className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 cursor-pointer"
                        title="Supprimer"
                        aria-label={`Supprimer ${c.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Embedded Live HTTPS Site Monitor / Preview Panel */}
      {previewTarget && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Moniteur intégré — {previewTarget.name}
              </div>
              <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate mt-0.5">
                {previewTarget.httpsUrl} · HTTP {previewTarget.httpStatus || '—'} · {previewTarget.latencyMs} ms
                {previewTarget.tlsExpiresAt ? ` · Expire ${previewTarget.tlsExpiresAt}` : ''}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  handleCheckOne(previewTarget.id);
                  setIframeKey((k) => k + 1);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Recharger</span>
              </button>
              <a
                href={previewTarget.httpsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg"
              >
                <span>Nouvel onglet</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <button
                type="button"
                onClick={() => setPreviewTarget(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Fermer l'aperçu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="bg-slate-100 dark:bg-slate-950">
            <iframe
              key={`${previewTarget.id}-${iframeKey}`}
              src={previewTarget.httpsUrl}
              title={previewTarget.name}
              className="w-full h-[520px] border-0 bg-white"
              referrerPolicy="no-referrer"
            />
          </div>
          <div className="px-6 py-2.5 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between gap-4">
            <span>
              Si une application refuse l’affichage intégré (en-tête X-Frame-Options ou CSP du service), utilisez le bouton « Nouvel onglet » ci-dessus.
            </span>
            {previewTarget.serverHeader && (
              <span className="font-mono shrink-0">Serveur : {previewTarget.serverHeader}</span>
            )}
          </div>
        </section>
      )}

      {/* Local Docker Engine Inspection */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Conteneurs Docker locaux détectés sur le serveur Windows
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {dockerAvailable
                ? `${dockerContainers.length} conteneur(s) détecté(s) via Docker CLI local.`
                : 'Docker Engine non détecté sur cet hôte (les sites HTTPS externes et Tailscale restent pleinement surveillés ci-dessus).'}
            </p>
          </div>
          <button
            type="button"
            onClick={loadDocker}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Actualiser Docker</span>
          </button>
        </div>

        {dockerAvailable && dockerContainers.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-4">Conteneur</th>
                  <th className="py-2 pr-4">Image</th>
                  <th className="py-2 pr-4">État</th>
                  <th className="py-2 pr-4">Ports</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {dockerContainers.map((dc) => {
                  const running = dc.state.toLowerCase() === 'running';
                  const busy = dockerBusyId === dc.id;
                  return (
                    <tr key={dc.id}>
                      <td className="py-2.5 pr-4 font-mono font-medium text-slate-900 dark:text-slate-100">
                        {dc.name}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-600 dark:text-slate-400">{dc.image}</td>
                      <td className="py-2.5 pr-4">
                        <span className={running ? 'text-emerald-700 dark:text-emerald-400 font-medium' : 'text-slate-500'}>
                          {dc.status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-slate-500 dark:text-slate-400">{dc.ports || '—'}</td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              openAddModal({
                                name: dc.name,
                                containerName: dc.name,
                                category: 'infra',
                                notes: `Image ${dc.image}`,
                              })
                            }
                            className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-md cursor-pointer"
                          >
                            Relier HTTPS
                          </button>
                          {currentUser.role === 'admin' && (
                            <>
                              {running ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDockerAction(dc.id, 'stop')}
                                  className="p-1.5 text-slate-500 hover:text-red-600 cursor-pointer"
                                  title="Arrêter"
                                >
                                  <Square className="w-3.5 h-3.5" />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDockerAction(dc.id, 'start')}
                                  className="p-1.5 text-slate-500 hover:text-emerald-600 cursor-pointer"
                                  title="Démarrer"
                                >
                                  <Play className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDockerAction(dc.id, 'restart')}
                                className="p-1.5 text-slate-500 hover:text-sky-600 cursor-pointer"
                                title="Redémarrer"
                              >
                                <RotateCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Modal: Add / Edit HTTPS Container */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editing ? `Modifier « ${editing.name} »` : 'Relier une application / container HTTPS'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!editing && (
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PRESETS.map((p) => (
                  <button
                    key={p.containerName}
                    type="button"
                    onClick={() => {
                      setFormName(p.name);
                      setFormContainerName(p.containerName);
                      setFormCategory(p.category);
                      setFormPort(String(p.localPort));
                      setFormNotes(p.notes);
                    }}
                    className="px-2.5 py-1 text-[11px] bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-md cursor-pointer"
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}

            <form onSubmit={handleSaveModal} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nom affiché
                  </label>
                  <input
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="ex. Portainer"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nom du container (optionnel)
                  </label>
                  <input
                    value={formContainerName}
                    onChange={(e) => setFormContainerName(e.target.value)}
                    placeholder="ex. portainer"
                    className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  URL HTTPS du site / reverse proxy
                </label>
                <input
                  required
                  value={formUrl}
                  onChange={(e) => setFormUrl(e.target.value)}
                  placeholder="https://mon-pc.tailnet.ts.net:8443"
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Catégorie
                  </label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as ContainerCategory)}
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    {(Object.keys(CATEGORY_LABELS) as ContainerCategory[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Port local / cible
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={formPort}
                    onChange={(e) => setFormPort(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Notes (optionnel)
                </label>
                <input
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="ex. Interface admin Docker Windows"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              {errorMsg && (
                <div className="px-3 py-2 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded-lg">
                  {errorMsg}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                >
                  {saving ? 'Vérification...' : editing ? 'Enregistrer et tester' : 'Ajouter et tester'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

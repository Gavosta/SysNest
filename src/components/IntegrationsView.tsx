import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronUp,
  Copy,
  FileAudio,
  Film,
  Folder,
  FolderPlus,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import type { PlayOnMonitoring, StreamBridgeIntegrationStatus, StreamBridgeUsage } from '../types';
import { PasswordInput } from './PasswordInput';

interface IntegrationsViewProps {
  token: string;
}

interface PlayOnConfig {
  configured: boolean;
  baseUrl: string;
}

interface PlayOnRoot {
  path: string;
  label: string;
  kind: string;
}

interface PlayOnStatus {
  online: boolean;
  serverName: string;
  roots: PlayOnRoot[];
}

interface PlayOnDirectoryListing {
  currentDir: string;
  parentDir: string | null;
  isRoot: boolean;
  subdirectories: Array<{ name: string; path: string; mediaCount: number; childFolderCount: number }>;
  mediaItems: Array<{
    id: string;
    title: string;
    filename: string;
    mediaKind: 'audio' | 'video';
    sizeBytes: number;
  }>;
}

export const IntegrationsView: React.FC<IntegrationsViewProps> = ({ token }) => {
  const [config, setConfig] = useState<PlayOnConfig | null>(null);
  const [playOnUrl, setPlayOnUrl] = useState('');
  const [playOnKey, setPlayOnKey] = useState('');
  const [playOnStatus, setPlayOnStatus] = useState<PlayOnStatus | null>(null);
  const [playOnMonitoring, setPlayOnMonitoring] = useState<PlayOnMonitoring | null>(null);
  const [playOnMonitoringError, setPlayOnMonitoringError] = useState('');
  const [directory, setDirectory] = useState<PlayOnDirectoryListing | null>(null);
  const [selectedRoot, setSelectedRoot] = useState('');
  const [usage, setUsage] = useState<StreamBridgeUsage | null>(null);
  const [usageConfig, setUsageConfig] = useState<StreamBridgeIntegrationStatus | null>(null);
  const [newUsageKey, setNewUsageKey] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadPlayOnDirectory = useCallback(async (path: string) => {
    const listing = await apiFetch<PlayOnDirectoryListing>(
      `/api/integrations/playon/library?dir=${encodeURIComponent(path)}`,
      token
    );
    setDirectory(listing);
  }, [token]);

  const loadPlayOnMonitoring = useCallback(async () => {
    try {
      const monitoring = await apiFetch<PlayOnMonitoring>('/api/integrations/playon/monitoring', token);
      setPlayOnMonitoring(monitoring);
      setPlayOnMonitoringError('');
    } catch (cause) {
      setPlayOnMonitoring(null);
      setPlayOnMonitoringError(cause instanceof Error ? cause.message : 'Surveillance PlayOn impossible.');
    }
  }, [token]);

  const loadPlayOnConfig = useCallback(async () => {
    const saved = await apiFetch<PlayOnConfig>('/api/integrations/playon/config', token);
    setConfig(saved);
    setPlayOnUrl(saved.baseUrl);
    if (!saved.configured) {
      setPlayOnStatus(null);
      setPlayOnMonitoring(null);
      setPlayOnMonitoringError('');
      setDirectory(null);
      return;
    }
    const status = await apiFetch<PlayOnStatus>('/api/integrations/playon/status', token);
    setPlayOnStatus(status);
    await loadPlayOnMonitoring();
    if (status.roots.length > 0) {
      const currentRoot = status.roots[0].path;
      setSelectedRoot(currentRoot);
      await loadPlayOnDirectory(currentRoot);
    }
  }, [token, loadPlayOnDirectory, loadPlayOnMonitoring]);

  const loadStreamBridgeUsage = useCallback(async () => {
    const [integration, report] = await Promise.all([
      apiFetch<StreamBridgeIntegrationStatus>('/api/integrations/streambridge/usage/config', token),
      apiFetch<StreamBridgeUsage | null>('/api/integrations/streambridge/usage', token),
    ]);
    setUsageConfig(integration);
    setUsage(report);
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadPlayOnConfig(), loadStreamBridgeUsage()])
      .then(() => {
        if (!cancelled) setError('');
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Impossible de charger les intégrations.');
      });
    return () => {
      cancelled = true;
    };
  }, [loadPlayOnConfig, loadStreamBridgeUsage]);

  useEffect(() => {
    if (!config?.configured) return;
    const timer = window.setInterval(() => void loadPlayOnMonitoring(), 30_000);
    return () => window.clearInterval(timer);
  }, [config?.configured, loadPlayOnMonitoring]);

  async function savePlayOnConfig(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await apiFetch<PlayOnConfig>('/api/integrations/playon/config', token, {
        method: 'PUT',
        body: JSON.stringify({ baseUrl: playOnUrl, token: playOnKey }),
      });
      setConfig(saved);
      setPlayOnKey('');
      setMessage('Connexion PlayOn enregistrée.');
      await loadPlayOnConfig();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’enregistrer la connexion PlayOn.');
    } finally {
      setBusy(false);
    }
  }

  async function disconnectPlayOn() {
    if (!window.confirm('Supprimer la connexion SysNest à PlayOn?')) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/integrations/playon/config', token, { method: 'DELETE' });
      setConfig({ configured: false, baseUrl: '' });
      setPlayOnUrl('');
      setPlayOnKey('');
      setPlayOnStatus(null);
      setPlayOnMonitoring(null);
      setPlayOnMonitoringError('');
      setDirectory(null);
      setMessage('Connexion PlayOn supprimée.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de déconnecter PlayOn.');
    } finally {
      setBusy(false);
    }
  }

  async function createStreamBridgeKey() {
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<{ token: string }>('/api/integrations/streambridge/usage/key', token, {
        method: 'POST',
      });
      setNewUsageKey(result.token);
      setMessage('Clé créée. Copiez-la dans les paramètres SysNest de StreamBridge.');
      await loadStreamBridgeUsage();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de générer la clé StreamBridge.');
    } finally {
      setBusy(false);
    }
  }

  async function revokeStreamBridgeKey() {
    if (!window.confirm('Révoquer la clé arrêtera immédiatement les rapports d’utilisation StreamBridge.')) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/integrations/streambridge/usage/key', token, { method: 'DELETE' });
      setNewUsageKey('');
      setMessage('Clé StreamBridge révoquée.');
      await loadStreamBridgeUsage();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de révoquer la clé StreamBridge.');
    } finally {
      setBusy(false);
    }
  }

  async function createDirectory() {
    const name = window.prompt('Nom du nouveau dossier média');
    if (!name?.trim() || !directory) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/integrations/playon/library/directories', token, {
        method: 'POST',
        body: JSON.stringify({ parentDir: directory.currentDir, name: name.trim() }),
      });
      await loadPlayOnDirectory(directory.currentDir);
      setMessage('Dossier créé dans la bibliothèque PlayOn.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de créer le dossier.');
    } finally {
      setBusy(false);
    }
  }

  async function renameDirectory(sourceDir: string, currentName: string) {
    const newName = window.prompt('Nouveau nom du dossier', currentName);
    if (!newName?.trim() || !directory) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/integrations/playon/library/directories', token, {
        method: 'PATCH',
        body: JSON.stringify({ sourceDir, newName: newName.trim() }),
      });
      await loadPlayOnDirectory(directory.currentDir);
      setMessage('Dossier renommé.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de renommer le dossier.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteDirectory(path: string, name: string) {
    if (!window.confirm(`Supprimer le dossier vide « ${name} »?`)) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/integrations/playon/library/directories', token, {
        method: 'DELETE',
        body: JSON.stringify({ dir: path, deleteContents: false }),
      });
      if (directory) await loadPlayOnDirectory(directory.currentDir);
      setMessage('Dossier supprimé.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de supprimer le dossier.');
    } finally {
      setBusy(false);
    }
  }

  async function uploadMedia(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/integrations/playon/library/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': file.type || 'application/octet-stream',
          'X-Media-Filename': encodeURIComponent(file.name),
          'X-Media-Title': encodeURIComponent(file.name.replace(/\.[^.]+$/, '')),
          'X-Media-Auto-Enrich': '0',
          ...(directory ? { 'X-Media-Target-Directory': encodeURIComponent(directory.currentDir) } : {}),
        },
        body: await file.arrayBuffer(),
      });
      const text = await response.text();
      const result = text ? JSON.parse(text) as { error?: string } : null;
      if (!response.ok) throw new Error(result?.error || `Erreur HTTP ${response.status}`);
      if (directory) await loadPlayOnDirectory(directory.currentDir);
      setMessage(`Fichier importé dans PlayOn : ${file.name}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Import PlayOn impossible.');
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function editMedia(item: PlayOnDirectoryListing['mediaItems'][number]) {
    const title = window.prompt('Titre du média', item.title);
    if (!title?.trim()) return;
    const filename = window.prompt('Nom du fichier', item.filename);
    if (!filename?.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/integrations/playon/library/media/${encodeURIComponent(item.id)}`, token, {
        method: 'PATCH',
        body: JSON.stringify({ title: title.trim(), filename: filename.trim() }),
      });
      if (directory) await loadPlayOnDirectory(directory.currentDir);
      setMessage('Média modifié.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de modifier le média.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteMedia(item: PlayOnDirectoryListing['mediaItems'][number]) {
    if (!window.confirm(`Supprimer définitivement « ${item.title} » et son fichier?`)) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(`/api/integrations/playon/library/media/${encodeURIComponent(item.id)}`, token, {
        method: 'DELETE',
      });
      if (directory) await loadPlayOnDirectory(directory.currentDir);
      setMessage('Fichier et média supprimés de PlayOn.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de supprimer le média.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
      {message && <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">{message}</p>}

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <Film className="h-4 w-4 text-sky-600" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Bibliothèque PlayOn</h2>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          La clé donne accès à la bibliothèque autorisée et, en lecture seule, aux utilisateurs connectés, lectures en cours et métriques du serveur PlayOn. Les commandes Windows et les autres dossiers ne sont jamais accessibles par ce pont.
        </p>
        <form onSubmit={savePlayOnConfig} className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <label className="text-xs text-slate-600 dark:text-slate-300">
            URL PlayOn
            <input
              type="url"
              required
              value={playOnUrl}
              onChange={(event) => setPlayOnUrl(event.target.value)}
              placeholder="https://playon.example.ts.net"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            Clé de service générée dans PlayOn
            <PasswordInput
              value={playOnKey}
              onChange={(event) => setPlayOnKey(event.target.value)}
              autoComplete="new-password"
              placeholder={config?.configured ? 'Laisser vide pour conserver la clé' : ''}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </label>
          <div className="flex items-end gap-2">
            <button type="submit" disabled={busy} className="rounded-lg bg-sky-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
              Enregistrer
            </button>
            {config?.configured && (
              <button type="button" onClick={() => void disconnectPlayOn()} disabled={busy} className="rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-200">
                Déconnecter
              </button>
            )}
          </div>
        </form>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
          <div className="text-xs text-slate-600 dark:text-slate-300">
            {playOnStatus?.online
              ? `Connecté à ${playOnStatus.serverName} · ${playOnStatus.roots.length} dossier(s) autorisé(s)`
              : config?.configured ? 'PlayOn non vérifié ou inaccessible.' : 'Connexion PlayOn non configurée.'}
          </div>
          <button type="button" onClick={() => void loadPlayOnConfig().catch((cause) => setError(cause instanceof Error ? cause.message : 'Erreur PlayOn.'))} disabled={busy || !config?.configured} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200">
            <RefreshCw className="h-3.5 w-3.5" /> Actualiser
          </button>
        </div>

        {playOnStatus?.online && (
          <div className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">Surveillance PlayOn</h3>
              {playOnMonitoring && (
                <span className="text-[11px] text-slate-500">
                  Vérification des mises à jour : {new Date(playOnMonitoring.updateCheckedAt).toLocaleTimeString('fr-CA')}
                </span>
              )}
            </div>
            {playOnMonitoringError ? (
              <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                Surveillance indisponible : {playOnMonitoringError}. Vérifiez que PlayOn est à jour et que la clé SysNest est valide.
              </p>
            ) : playOnMonitoring ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                  {[
                    ['Dernier redémarrage', new Date(playOnMonitoring.startedAtIso).toLocaleString('fr-CA'), `En ligne depuis ${Math.floor(playOnMonitoring.uptimeSeconds / 3600)} h`],
                    ['Téléchargement', `${formatBytes(playOnMonitoring.downloadBytesPerSec)}/s`, `Total : ${formatBytes(playOnMonitoring.totalDownloadBytes)}`],
                    ['Téléversement', `${formatBytes(playOnMonitoring.uploadBytesPerSec)}/s`, `Total : ${formatBytes(playOnMonitoring.totalUploadBytes)}`],
                    ['Mises à jour', playOnMonitoring.updateSource === 'github'
                      ? playOnMonitoring.hasUpdate ? `Disponible · v${playOnMonitoring.latestVersion}` : `À jour · v${playOnMonitoring.currentVersion}`
                      : `v${playOnMonitoring.currentVersion} · vérification en ligne indisponible`,
                    playOnMonitoring.updateSource === 'github' && playOnMonitoring.hasUpdate ? 'Une nouvelle version est disponible.' : `PlayOn ${playOnMonitoring.serverName}`],
                    ['Flux actifs', String(playOnMonitoring.activeStreams), `${playOnMonitoring.connectedUsers.length} utilisateur(s) connecté(s)`],
                  ].map(([label, value, detail]) => (
                    <div key={label} className="min-w-0 rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
                      <p className="text-[11px] text-slate-500">{label}</p>
                      <p className="mt-1 break-words text-xs font-semibold text-slate-800 dark:text-slate-200">{value}</p>
                      <p className="mt-1 break-words text-[11px] text-slate-500">{detail}</p>
                    </div>
                  ))}
                </div>
                {playOnMonitoring.updateSource === 'github' && playOnMonitoring.hasUpdate && (
                  <a href={playOnMonitoring.releaseUrl} target="_blank" rel="noreferrer" className="inline-block text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
                    Voir la mise à jour PlayOn
                  </a>
                )}

                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                    <p className="mb-2 text-[11px] font-semibold text-slate-700 dark:text-slate-300">Utilisateurs connectés et lecture</p>
                    {playOnMonitoring.connectedUsers.length > 0 ? (
                      <div className="space-y-2">
                        {playOnMonitoring.connectedUsers.map((user, index) => (
                          <div key={`${user.displayName}-${user.deviceName}-${user.lastSeenAt}-${index}`} className="rounded-md bg-slate-50 px-3 py-2 dark:bg-slate-950">
                            <p className="text-xs font-medium text-slate-800 dark:text-slate-200">
                              {user.displayName} <span className="font-normal text-slate-500">· {user.deviceName} ({user.deviceType})</span>
                            </p>
                            <p className="mt-1 text-[11px] text-slate-500">
                              {user.isPlaying ? `En lecture : ${user.currentMediaTitle || 'média inconnu'}` : 'Connecté · aucune lecture en cours'}
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">Aucun utilisateur connecté.</p>
                    )}
                  </div>

                  <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                    <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Mémoire et disques</p>
                    {playOnMonitoring.ram ? (
                      <div>
                        <div className="flex justify-between gap-2 text-xs">
                          <span className="text-slate-700 dark:text-slate-300">RAM utilisée</span>
                          <span className="text-slate-500">{formatBytes(playOnMonitoring.ram.usedBytes)} / {formatBytes(playOnMonitoring.ram.totalBytes)} · {playOnMonitoring.ram.usedPercent.toFixed(1)} %</span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                          <div className="h-full rounded-full bg-sky-600" style={{ width: `${Math.min(100, Math.max(0, playOnMonitoring.ram.usedPercent))}%` }} />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500">Libre : {formatBytes(playOnMonitoring.ram.freeBytes)}</p>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">Données RAM indisponibles.</p>
                    )}
                    {playOnMonitoring.storageDisks?.length ? (
                      playOnMonitoring.storageDisks.map((disk) => (
                        <div key={disk.id}>
                          <div className="flex justify-between gap-2 text-xs">
                            <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{disk.mountLabel}</span>
                            <span className="shrink-0 text-slate-500">{formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)} · libre {formatBytes(disk.freeBytes)}</span>
                          </div>
                          <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                            <div className="h-full rounded-full bg-emerald-600" style={{ width: `${Math.min(100, Math.max(0, disk.usedPercent))}%` }} />
                          </div>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-slate-500">Aucun disque détecté.</p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500">Chargement des métriques PlayOn…</p>
            )}
          </div>
        )}

        {playOnStatus?.roots.length ? (
          <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <label className="min-w-0 flex-1 text-xs text-slate-600 dark:text-slate-300">
                Dossier de bibliothèque
                <select
                  value={selectedRoot}
                  onChange={(event) => {
                    setSelectedRoot(event.target.value);
                    void loadPlayOnDirectory(event.target.value).catch((cause) => setError(cause instanceof Error ? cause.message : 'Lecture du dossier impossible.'));
                  }}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {playOnStatus.roots.map((root) => <option key={root.path} value={root.path}>{root.label}</option>)}
                </select>
              </label>
              <button type="button" onClick={() => directory?.parentDir && void loadPlayOnDirectory(directory.parentDir).catch((cause) => setError(cause instanceof Error ? cause.message : 'Navigation impossible.'))} disabled={!directory?.parentDir || busy} className="mt-5 inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs disabled:opacity-40 dark:border-slate-700">
                <ChevronUp className="h-3.5 w-3.5" /> Parent
              </button>
              <button type="button" onClick={() => void createDirectory()} disabled={!directory || busy} className="mt-5 inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs disabled:opacity-40 dark:border-slate-700">
                <FolderPlus className="h-3.5 w-3.5" /> Nouveau dossier
              </button>
              <input ref={fileInputRef} type="file" accept="audio/*,video/*" onChange={(event) => void uploadMedia(event)} className="hidden" />
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={!directory || busy} className="mt-5 inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-2 text-xs text-white disabled:opacity-40">
                <Upload className="h-3.5 w-3.5" /> Importer
              </button>
            </div>
            {directory && (
              <>
                <div className="break-all font-mono text-[11px] text-slate-500">{directory.currentDir}</div>
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {directory.subdirectories.map((folder) => (
                    <div key={folder.path} className="flex items-center gap-2 px-3 py-2.5 text-xs">
                      <button type="button" onClick={() => void loadPlayOnDirectory(folder.path).catch((cause) => setError(cause instanceof Error ? cause.message : 'Navigation impossible.'))} className="flex min-w-0 flex-1 items-center gap-2 text-left text-slate-800 dark:text-slate-200">
                        <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                        <span className="truncate">{folder.name}</span>
                        <span className="shrink-0 text-slate-400">{folder.mediaCount} média(s)</span>
                      </button>
                      <button type="button" onClick={() => void renameDirectory(folder.path, folder.name)} disabled={busy} className="rounded p-1 text-slate-500 hover:text-sky-600" aria-label={`Renommer ${folder.name}`}>Renommer</button>
                      <button type="button" onClick={() => void deleteDirectory(folder.path, folder.name)} disabled={busy} className="rounded p-1 text-slate-500 hover:text-red-600" aria-label={`Supprimer ${folder.name}`}><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                  {directory.mediaItems.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-xs">
                      {item.mediaKind === 'audio' ? <FileAudio className="h-4 w-4 shrink-0 text-sky-600" /> : <Film className="h-4 w-4 shrink-0 text-violet-500" />}
                      <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-slate-200">{item.title}</span>
                      <span className="max-w-40 truncate text-slate-500">{item.filename}</span>
                      <span className="text-slate-400">{formatBytes(item.sizeBytes)}</span>
                      <button type="button" onClick={() => void editMedia(item)} disabled={busy} className="rounded px-2 py-1 text-slate-500 hover:text-sky-600">Modifier</button>
                      <button type="button" onClick={() => void deleteMedia(item)} disabled={busy} className="rounded p-1 text-slate-500 hover:text-red-600" aria-label={`Supprimer ${item.title}`}><Trash2 className="h-3.5 w-3.5" /></button>
                    </div>
                  ))}
                  {directory.subdirectories.length === 0 && directory.mediaItems.length === 0 && (
                    <p className="px-3 py-5 text-center text-xs text-slate-500">Ce dossier est vide.</p>
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Utilisation StreamBridge</h2>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          StreamBridge envoie uniquement des compteurs d’utilisation et l’état lecture/pause. Aucune commande ni opération de fichier ne lui est accordée par cette connexion.
        </p>
        {usage ? (
          <div className="grid gap-3 sm:grid-cols-5">
            {[
              ['Pistes', usage.trackCount],
              ['Playlists', usage.playlistCount],
              ['Fournisseurs', usage.providerCount],
              ['Lecture', usage.isPlaying ? 'Active' : 'En pause'],
              ['Rapport reçu', new Date(usage.reportedAt).toLocaleString()],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
                <p className="text-[11px] text-slate-500">{label}</p>
                <p className="mt-1 break-words text-xs font-semibold text-slate-800 dark:text-slate-200">{value}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500">{usageConfig?.configured ? 'Aucun rapport reçu pour le moment.' : 'Aucune clé active.'}</p>
        )}
        {newUsageKey && (
          <div className="flex gap-2">
            <input aria-label="Clé privée StreamBridge" type="password" readOnly value={newUsageKey} className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950" />
            <button type="button" onClick={() => void navigator.clipboard.writeText(newUsageKey).then(() => setCopied(true))} className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 text-xs text-white">
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? 'Copiée' : 'Copier'}
            </button>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void createStreamBridgeKey()} disabled={busy} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs text-white disabled:opacity-50">
            {usageConfig?.configured ? 'Renouveler la clé' : 'Générer une clé'}
          </button>
          {usageConfig?.configured && (
            <button type="button" onClick={() => void revokeStreamBridgeKey()} disabled={busy} className="rounded-lg border border-red-300 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:text-red-300">
              Révoquer la clé
            </button>
          )}
          <button type="button" onClick={() => void loadStreamBridgeUsage().catch((cause) => setError(cause instanceof Error ? cause.message : 'Actualisation impossible.'))} disabled={busy} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-700">
            <RefreshCw className="h-3.5 w-3.5" /> Actualiser
          </button>
        </div>
      </section>
    </div>
  );
};

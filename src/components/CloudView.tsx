import React, { useEffect, useRef, useState } from 'react';
import { Folder, FileText, Upload, FolderPlus, Download, Trash2, ChevronRight, Globe } from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type { CloudFile } from '../types';

interface CloudViewProps {
  token: string;
  files: CloudFile[];
  currentFolder: string;
  onChangeFolder: (folder: string) => void;
  onRefresh: (folder?: string) => Promise<void>;
}

export const CloudView: React.FC<CloudViewProps> = ({
  token,
  files,
  currentFolder,
  onChangeFolder,
  onRefresh,
}) => {
  const [newFolderName, setNewFolderName] = useState('');
  const [showFolderInput, setShowFolderInput] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const folderSegments = currentFolder.split('/').filter(Boolean);

  useEffect(() => {
    setSelectedIds([]);
  }, [currentFolder]);

  useEffect(() => {
    const valid = new Set(files.map((f) => f.id));
    setSelectedIds((prev) => prev.filter((id) => valid.has(id)));
  }, [files]);

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    await apiFetch('/api/cloud/folder', token, {
      method: 'POST',
      body: JSON.stringify({ name: newFolderName.trim(), folder: currentFolder }),
    });
    setNewFolderName('');
    setShowFolderInput(false);
    await onRefresh(currentFolder);
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('folder', currentFolder);
      await apiFetch('/api/cloud/upload', token, {
        method: 'POST',
        body: form,
      });
      await onRefresh(currentFolder);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function toggleTailscaleShare(item: CloudFile) {
    await apiFetch(`/api/cloud/${item.id}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ sharedTailscale: !item.sharedTailscale }),
    });
    await onRefresh(currentFolder);
  }

  async function handleDelete(item: CloudFile) {
    await apiFetch(`/api/cloud/${item.id}`, token, { method: 'DELETE' });
    await onRefresh(currentFolder);
  }

  const visible = files.filter(
    (f) => !search.trim() || f.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {/* Header & Breadcrumb */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <button
            type="button"
            onClick={() => onChangeFolder('/')}
            className="font-semibold text-slate-900 dark:text-slate-100 hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
          >
            Cloud Local Windows
          </button>
          {folderSegments.map((seg, idx) => {
            const targetPath = '/' + folderSegments.slice(0, idx + 1).join('/');
            return (
              <React.Fragment key={targetPath}>
                <ChevronRight className="w-4 h-4 text-slate-400" />
                <button
                  type="button"
                  onClick={() => onChangeFolder(targetPath)}
                  className="text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
                >
                  {seg}
                </button>
              </React.Fragment>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer ce dossier..."
            className="px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
          />
          {visible.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const allSelected = visible.every((f) => selectedIds.includes(f.id));
                setSelectedIds(allSelected ? [] : visible.map((f) => f.id));
              }}
              className="px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
            >
              {visible.every((f) => selectedIds.includes(f.id))
                ? 'Tout désélectionner'
                : 'Tout sélectionner'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowFolderInput((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Nouveau dossier
          </button>
          <input ref={fileInputRef} type="file" onChange={handleUpload} className="hidden" />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Envoi...' : 'Déposer un fichier'}
          </button>
        </div>
      </div>

      {showFolderInput && (
        <form
          onSubmit={handleCreateFolder}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
        >
          <input
            autoFocus
            required
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Nom du nouveau dossier (ex. Factures 2026)"
            className="flex-1 px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFolderInput(false)}
              className="px-3 py-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="submit"
              className="px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium rounded-lg cursor-pointer"
            >
              Créer
            </button>
          </div>
        </form>
      )}

      <SelectionBar
        selectedCount={selectedIds.length}
        totalVisibleCount={visible.length}
        allVisibleSelected={
          visible.length > 0 && visible.every((f) => selectedIds.includes(f.id))
        }
        onToggleSelectAll={() => {
          const allSelected = visible.every((f) => selectedIds.includes(f.id));
          setSelectedIds(allSelected ? [] : visible.map((f) => f.id));
        }}
        onClearSelection={() => setSelectedIds([])}
        onDeleteSelected={async () => {
          await apiFetch('/api/cloud/bulk-delete', token, {
            method: 'POST',
            body: JSON.stringify({ ids: selectedIds }),
          });
          setSelectedIds([]);
          await onRefresh(currentFolder);
        }}
      />

      {/* Files Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 pl-4 pr-2 w-8">
                  <input
                    type="checkbox"
                    aria-label="Sélectionner tous les fichiers"
                    checked={visible.length > 0 && visible.every((f) => selectedIds.includes(f.id))}
                    onChange={() => {
                      const allSelected =
                        visible.length > 0 && visible.every((f) => selectedIds.includes(f.id));
                      setSelectedIds(allSelected ? [] : visible.map((f) => f.id));
                    }}
                    className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-3">Nom</th>
                <th className="py-3 pr-4">Propriétaire</th>
                <th className="py-3 pr-4 text-right">Taille</th>
                <th className="py-3 pr-4">Accès Tailscale</th>
                <th className="py-3 pr-4">Modifié</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    Ce dossier est vide. Déposez un fichier depuis Windows ou votre mobile pour le synchroniser localement.
                  </td>
                </tr>
              ) : (
                visible.map((item) => {
                  const isChecked = selectedIds.includes(item.id);
                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors ${
                        isChecked
                          ? 'bg-sky-50/70 dark:bg-sky-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${item.name}`}
                          checked={isChecked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              prev.includes(item.id)
                                ? prev.filter((id) => id !== item.id)
                                : [...prev, item.id]
                            )
                          }
                          className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-3 font-medium text-slate-900 dark:text-slate-100">
                        {item.isFolder ? (
                          <button
                            type="button"
                            onClick={() =>
                              onChangeFolder(
                                currentFolder === '/' ? `/${item.name}` : `${currentFolder}/${item.name}`
                              )
                            }
                            className="inline-flex items-center gap-2.5 text-left hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
                          >
                            <Folder className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                            <span>{item.name}</span>
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-2.5">
                            <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                            <span>{item.name}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-slate-600 dark:text-slate-400">{item.ownerUsername}</td>
                      <td className="py-3 pr-4 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400">
                        {item.isFolder ? 'Dossier' : formatBytes(item.sizeBytes)}
                      </td>
                      <td className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => toggleTailscaleShare(item)}
                          className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                            item.sharedTailscale
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          <Globe className="w-3.5 h-3.5" />
                          {item.sharedTailscale ? 'Autorisé' : 'LAN seul'}
                        </button>
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {item.updatedAt.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {!item.isFolder && (
                            <a
                              href={`/api/cloud/download/${item.id}?token=${encodeURIComponent(token)}`}
                              download={item.name}
                              className="p-1.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200"
                              aria-label={`Télécharger ${item.name}`}
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDelete(item)}
                            className="p-1.5 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label={`Supprimer ${item.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

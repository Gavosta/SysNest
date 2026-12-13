import React, { useEffect, useRef, useState } from 'react';
import { Film, Play, Pause, Upload, Star, Trash2, MonitorSmartphone } from 'lucide-react';
import { apiFetch, formatDuration } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import { IntegrationsView } from './IntegrationsView';
import type { MediaItem, PlaybackSyncState } from '../types';

interface StreamingViewProps {
  token: string;
  isAdmin: boolean;
  mediaItems: MediaItem[];
  playback: PlaybackSyncState | null;
  onSyncPlayback: (patch: Partial<PlaybackSyncState>) => Promise<void>;
  onMediaRefresh: () => Promise<void>;
}

export const StreamingView: React.FC<StreamingViewProps> = ({
  token,
  isAdmin,
  mediaItems,
  playback,
  onSyncPlayback,
  onMediaRefresh,
}) => {
  const videos = mediaItems.filter((m) => m.type === 'video');
  const activeVideo =
    videos.find((v) => v.id === playback?.activeMediaId) || videos[0] || null;
  const [selectedId, setSelectedId] = useState<number | null>(activeVideo?.id ?? null);
  const [selectedVideoIds, setSelectedVideoIds] = useState<number[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [filterFav, setFilterFav] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const valid = new Set(videos.map((v) => v.id));
    setSelectedVideoIds((prev) => prev.filter((id) => valid.has(id)));
  }, [mediaItems]);

  const currentVideo = videos.find((v) => v.id === selectedId) || activeVideo;
  const isPlayingCurrent =
    Boolean(currentVideo && playback?.activeMediaId === currentVideo.id && playback.isPlaying);
  const currentPos =
    currentVideo && playback?.activeMediaId === currentVideo.id
      ? playback.positionSec
      : currentVideo?.progressSec || 0;

  // Keep local HTML5 <video> element synced with server playback state
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !currentVideo?.filePath) return;
    if (playback?.activeMediaId === currentVideo.id) {
      if (Math.abs(el.currentTime - playback.positionSec) > 3) {
        el.currentTime = playback.positionSec;
      }
      if (playback.isPlaying && el.paused) {
        el.play().catch(() => {});
      } else if (!playback.isPlaying && !el.paused) {
        el.pause();
      }
    }
  }, [playback, currentVideo]);

  // Advance local progress timer when playing a library item without physical MP4
  useEffect(() => {
    if (!currentVideo || currentVideo.filePath || !isPlayingCurrent) return;
    const timer = setInterval(() => {
      const next = Math.min(currentVideo.durationSec, currentPos + 1);
      onSyncPlayback({
        activeMediaId: currentVideo.id,
        positionSec: next,
        isPlaying: next < currentVideo.durationSec,
      }).catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [currentVideo, isPlayingCurrent, currentPos, onSyncPlayback]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('type', 'video');
      form.append('title', uploadTitle.trim() || file.name.replace(/\.[^.]+$/, ''));
      await apiFetch<MediaItem>('/api/media/upload', token, {
        method: 'POST',
        body: form,
      });
      setUploadTitle('');
      await onMediaRefresh();
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function toggleFavorite(item: MediaItem) {
    await apiFetch(`/api/media/${item.id}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ isFavorite: !item.isFavorite }),
    });
    await onMediaRefresh();
  }

  async function deleteItem(id: number) {
    await apiFetch(`/api/media/${id}`, token, { method: 'DELETE' });
    await onMediaRefresh();
  }

  const displayed = filterFav ? videos.filter((v) => v.isFavorite) : videos;

  return (
    <div className="space-y-8">
      {isAdmin && <IntegrationsView token={token} />}

      {/* Synchronized Cinema Player */}
      {currentVideo && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-8 bg-slate-950 relative min-h-[260px] flex items-center justify-center">
            {currentVideo.filePath ? (
              <video
                ref={videoRef}
                controls
                className="w-full h-full max-h-[420px] object-contain"
                src={`/api/media/stream/${currentVideo.id}?token=${encodeURIComponent(token)}`}
                onPlay={() =>
                  onSyncPlayback({
                    activeMediaId: currentVideo.id,
                    isPlaying: true,
                    positionSec: Math.round(videoRef.current?.currentTime || 0),
                  })
                }
                onPause={() =>
                  onSyncPlayback({
                    activeMediaId: currentVideo.id,
                    isPlaying: false,
                    positionSec: Math.round(videoRef.current?.currentTime || 0),
                  })
                }
              />
            ) : (
              <div className="relative w-full h-full min-h-[280px] flex flex-col justify-end">
                {currentVideo.coverUrl && (
                  <img
                    src={currentVideo.coverUrl}
                    alt={currentVideo.title}
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover opacity-65"
                  />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-black/20" />
                <div className="relative p-6 text-white space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs text-slate-300 font-mono">
                        {currentVideo.resolutionOrBitrate} · {currentVideo.genre}
                      </div>
                      <h2 className="text-xl font-semibold mt-0.5">{currentVideo.title}</h2>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onSyncPlayback({
                          activeMediaId: currentVideo.id,
                          isPlaying: !isPlayingCurrent,
                          positionSec: currentPos,
                        })
                      }
                      className="inline-flex items-center gap-2 px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {isPlayingCurrent ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      {isPlayingCurrent ? 'Mettre en pause' : 'Lire et synchroniser'}
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <input
                      type="range"
                      min={0}
                      max={currentVideo.durationSec}
                      value={currentPos}
                      onChange={(e) =>
                        onSyncPlayback({
                          activeMediaId: currentVideo.id,
                          positionSec: Number(e.target.value),
                        })
                      }
                      className="w-full accent-sky-500 cursor-pointer"
                      aria-label="Position de lecture vidéo"
                    />
                    <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-300">
                      <span>{formatDuration(currentPos)}</span>
                      <span>{formatDuration(currentVideo.durationSec)}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 p-6 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs text-sky-700 dark:text-sky-400 font-medium">
                <MonitorSmartphone className="w-4 h-4" />
                <span>Reprise synchronisée Windows ↔ Mobile</span>
              </div>
              <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {currentVideo.title}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {currentVideo.artistOrDirector} · {currentVideo.albumOrSeries}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentVideo.filePath
                  ? 'Fichier vidéo local diffusé directement par le serveur Express (HTTP Range 206).'
                  : 'Notice de bibliothèque locale. Importez un fichier MP4 ou WebM ci-dessous pour le diffuser depuis votre disque Windows vers votre mobile via Tailscale.'}
              </p>
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Cible active</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {playback?.targetDevice || 'PC Windows Principal'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Dernière synchro</span>
                <span className="font-mono text-slate-700 dark:text-slate-300">
                  {playback?.updatedBy || 'système'}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Upload & Filter Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
            <button
              type="button"
              onClick={() => setFilterFav(false)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                !filterFav ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Toute la vidéothèque ({videos.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterFav(true)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                filterFav ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Favoris
            </button>
          </div>

          {displayed.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const allSelected = displayed.every((v) => selectedVideoIds.includes(v.id));
                setSelectedVideoIds(allSelected ? [] : displayed.map((v) => v.id));
              }}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {displayed.every((v) => selectedVideoIds.includes(v.id))
                ? 'Tout désélectionner'
                : 'Tout sélectionner'}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={uploadTitle}
            onChange={(e) => setUploadTitle(e.target.value)}
            placeholder="Titre vidéo optionnel..."
            className="px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            onChange={handleFileSelect}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Import en cours...' : 'Importer vidéo (MP4/WebM)'}
          </button>
        </div>
      </div>

      <SelectionBar
        selectedCount={selectedVideoIds.length}
        totalVisibleCount={displayed.length}
        allVisibleSelected={
          displayed.length > 0 && displayed.every((v) => selectedVideoIds.includes(v.id))
        }
        onToggleSelectAll={() => {
          const allSelected = displayed.every((v) => selectedVideoIds.includes(v.id));
          setSelectedVideoIds(allSelected ? [] : displayed.map((v) => v.id));
        }}
        onClearSelection={() => setSelectedVideoIds([])}
        onDeleteSelected={async () => {
          await apiFetch('/api/media/bulk-delete', token, {
            method: 'POST',
            body: JSON.stringify({ ids: selectedVideoIds }),
          });
          setSelectedVideoIds([]);
          await onMediaRefresh();
        }}
      />

      {/* Video Library Grid */}
      {displayed.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
          <Film className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
            {videos.length === 0 ? 'Aucune vidéo sur le serveur' : 'Aucune vidéo favorite'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {videos.length === 0
              ? 'Importez un fichier MP4 ou WebM ci-dessus pour le lire et le synchroniser entre Windows et Mobile.'
              : 'Marquez une vidéo avec l’étoile pour la retrouver ici.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {displayed.map((v) => {
          const isSelected = currentVideo?.id === v.id;
          const isChecked = selectedVideoIds.includes(v.id);
          return (
            <div
              key={v.id}
              className={`bg-white dark:bg-slate-900 border rounded-xl overflow-hidden flex flex-col justify-between transition-colors ${
                isChecked
                  ? 'border-sky-600 dark:border-sky-500 ring-2 ring-sky-600/20'
                  : isSelected
                  ? 'border-sky-600 dark:border-sky-500'
                  : 'border-slate-200 dark:border-slate-800'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedId(v.id);
                  onSyncPlayback({ activeMediaId: v.id, positionSec: v.progressSec, isPlaying: true });
                }}
                className="text-left group cursor-pointer focus:outline-none"
              >
                <div className="aspect-[3/4] bg-slate-900 relative overflow-hidden">
                  {v.coverUrl ? (
                    <img
                      src={v.coverUrl}
                      alt={v.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-500">
                      <Film className="w-8 h-8" />
                    </div>
                  )}
                  <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
                  <div className="absolute bottom-3 left-3 right-3 text-white">
                    <div className="text-[11px] font-mono text-slate-200">
                      {v.resolutionOrBitrate} · {formatDuration(v.durationSec)}
                    </div>
                    <h4 className="text-sm font-semibold line-clamp-2 mt-0.5">{v.title}</h4>
                  </div>
                </div>
              </button>

              <div className="p-3.5 flex items-center justify-between gap-2 text-xs border-t border-slate-100 dark:border-slate-800">
                <label className="inline-flex items-center gap-2 min-w-0 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Sélectionner ${v.title}`}
                    checked={isChecked}
                    onChange={() =>
                      setSelectedVideoIds((prev) =>
                        prev.includes(v.id) ? prev.filter((id) => id !== v.id) : [...prev, v.id]
                      )
                    }
                    className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer shrink-0"
                  />
                  <span className="text-slate-500 dark:text-slate-400 truncate max-w-[125px]">
                    {v.artistOrDirector}
                  </span>
                </label>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleFavorite(v)}
                    aria-label="Basculer favori"
                    className={`p-1 rounded cursor-pointer ${v.isFavorite ? 'text-amber-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                  >
                    <Star className="w-3.5 h-3.5" fill={v.isFavorite ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteItem(v.id)}
                    aria-label="Supprimer vidéo"
                    className="p-1 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        </div>
      )}
    </div>
  );
};

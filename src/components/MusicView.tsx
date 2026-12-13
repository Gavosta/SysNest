import React, { useEffect, useRef, useState } from 'react';
import { Music, Play, Pause, Volume2, Upload, Star, Trash2, Speaker, Clock3 } from 'lucide-react';
import { apiFetch, formatDuration } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type { MediaItem, MediaPlayHistoryItem, PlaybackSyncState } from '../types';

interface MusicViewProps {
  token: string;
  currentUserId: number;
  mediaItems: MediaItem[];
  playback: PlaybackSyncState | null;
  onSyncPlayback: (patch: Partial<PlaybackSyncState>) => Promise<void>;
  onMediaRefresh: () => Promise<void>;
}

export const MusicView: React.FC<MusicViewProps> = ({
  token,
  currentUserId,
  mediaItems,
  playback,
  onSyncPlayback,
  onMediaRefresh,
}) => {
  const tracks = mediaItems.filter((m) => m.type === 'music');
  const activeTrack = tracks.find((t) => t.id === playback?.activeMediaId) || null;
  const isPlaying = Boolean(activeTrack && playback?.activeMediaId === activeTrack.id && playback.isPlaying);

  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>([]);
  const [history, setHistory] = useState<MediaPlayHistoryItem[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const valid = new Set(tracks.map((t) => t.id));
    setSelectedTrackIds((prev) => prev.filter((id) => valid.has(id)));
  }, [mediaItems]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<MediaPlayHistoryItem[]>(
      `/api/users/${currentUserId}/media-history?type=music&limit=15`,
      token
    )
      .then((items) => {
        if (!cancelled) {
          setHistory(items);
          setHistoryError(null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setHistoryError(error instanceof Error ? error.message : 'Impossible de charger l’historique.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, currentUserId, playback?.activeMediaId, playback?.isPlaying]);

  // Subtle Web Audio harmonic synthesizer when playing a seeded track without physical MP3
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const oscNodesRef = useRef<OscillatorNode[]>([]);

  useEffect(() => {
    const stopSynth = () => {
      oscNodesRef.current.forEach((osc) => {
        try {
          osc.stop();
          osc.disconnect();
        } catch {
          // ignore
        }
      });
      oscNodesRef.current = [];
    };

    if (!activeTrack || activeTrack.filePath || !isPlaying) {
      stopSynth();
      return;
    }

    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new Ctx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      stopSynth();
      const masterGain = ctx.createGain();
      const vol = ((playback?.volume ?? 70) / 100) * 0.06;
      masterGain.gain.setValueAtTime(vol, ctx.currentTime);
      masterGain.connect(ctx.destination);
      gainRef.current = masterGain;

      const baseFreq = activeTrack.id % 2 === 0 ? 196 : 220;
      const ratios = [1, 1.25, 1.5];
      ratios.forEach((r) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq * r, ctx.currentTime);
        osc.connect(masterGain);
        osc.start();
        oscNodesRef.current.push(osc);
      });
    } catch {
      // AudioContext blocked until user gesture
    }

    return () => {
      stopSynth();
    };
  }, [activeTrack, isPlaying, playback?.volume]);

  // Sync HTML5 <audio> element for uploaded MP3/WAV/FLAC files
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !activeTrack?.filePath) return;
    el.volume = (playback?.volume ?? 75) / 100;
    if (isPlaying && el.paused) {
      el.play().catch(() => {});
    } else if (!isPlaying && !el.paused) {
      el.pause();
    }
  }, [activeTrack, isPlaying, playback?.volume]);

  // Advance timeline every second when playing
  useEffect(() => {
    if (!activeTrack || !isPlaying) return;
    const timer = setInterval(() => {
      const cur = playback?.positionSec ?? 0;
      const next = cur + 1 >= activeTrack.durationSec ? 0 : cur + 1;
      onSyncPlayback({
        activeMediaId: activeTrack.id,
        positionSec: next,
        isPlaying: true,
      }).catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [activeTrack, isPlaying, playback?.positionSec, onSyncPlayback]);

  async function handleAudioUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('type', 'music');
      form.append('title', file.name.replace(/\.[^.]+$/, ''));
      await apiFetch<MediaItem>('/api/media/upload', token, {
        method: 'POST',
        body: form,
      });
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

  async function deleteTrack(id: number) {
    await apiFetch(`/api/media/${id}`, token, { method: 'DELETE' });
    await onMediaRefresh();
  }

  const filtered = tracks.filter(
    (t) =>
      !search.trim() ||
      t.title.toLowerCase().includes(search.toLowerCase()) ||
      t.artistOrDirector.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {/* Now Playing Synchronized Console */}
      {activeTrack && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-20 h-20 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0">
              {activeTrack.coverUrl ? (
                <img
                  src={activeTrack.coverUrl}
                  alt={activeTrack.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-slate-400">
                  <Music className="w-7 h-7" />
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="text-xs text-sky-700 dark:text-sky-400 font-medium">
                Lecture audio synchronisée · {playback?.targetDevice || 'PC Windows Principal'}
              </div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                {activeTrack.title}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {activeTrack.artistOrDirector} · {activeTrack.albumOrSeries} · {activeTrack.resolutionOrBitrate}
              </p>
            </div>
          </div>

          <div className="w-full lg:w-1/2 space-y-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  onSyncPlayback({
                    activeMediaId: activeTrack.id,
                    isPlaying: !isPlaying,
                  })
                }
                className="w-10 h-10 rounded-lg bg-sky-700 hover:bg-sky-800 text-white flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                aria-label={isPlaying ? 'Mettre en pause' : 'Lire'}
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>

              <div className="flex-1 space-y-1">
                <input
                  type="range"
                  min={0}
                  max={activeTrack.durationSec}
                  value={playback?.positionSec ?? 0}
                  onChange={(e) =>
                    onSyncPlayback({
                      activeMediaId: activeTrack.id,
                      positionSec: Number(e.target.value),
                    })
                  }
                  className="w-full accent-sky-700 cursor-pointer"
                  aria-label="Progression du morceau"
                />
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  <span>{formatDuration(playback?.positionSec ?? 0)}</span>
                  <span>{formatDuration(activeTrack.durationSec)}</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-slate-500" />
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={playback?.volume ?? 75}
                  onChange={(e) => onSyncPlayback({ volume: Number(e.target.value) })}
                  className="w-24 accent-slate-700 dark:accent-slate-300 cursor-pointer"
                  aria-label="Volume audio"
                />
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400 w-8">
                  {playback?.volume ?? 75}%
                </span>
              </div>

              <div className="flex items-center gap-2">
                <Speaker className="w-3.5 h-3.5 text-slate-500" />
                <select
                  aria-label="Sortie audio cible"
                  value={playback?.targetDevice || 'PC Windows Principal'}
                  onChange={(e) => onSyncPlayback({ targetDevice: e.target.value })}
                  className="px-2.5 py-1 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  <option value="PC Windows Principal">PC Windows Principal</option>
                  <option value="Application Mobile">Application Mobile</option>
                  <option value="Alexa Echo Show 8 — Salon">Alexa Echo Show 8 — Salon</option>
                  <option value="Alexa Echo Dot — Chambre">Alexa Echo Dot — Chambre</option>
                </select>
              </div>
            </div>
          </div>

          {activeTrack.filePath && (
            <audio
              ref={audioRef}
              src={`/api/media/stream/${activeTrack.id}?token=${encodeURIComponent(token)}`}
              className="hidden"
            />
          )}
        </section>
      )}
      {!activeTrack && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <div className="flex items-center gap-3 text-slate-500 dark:text-slate-400">
            <Music className="w-5 h-5" />
            <div>
              <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                Aucune piste en cours de lecture
              </h2>
              <p className="mt-1 text-xs">Lancez une piste de la bibliothèque pour afficher son titre ici.</p>
            </div>
          </div>
        </section>
      )}

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Clock3 className="w-4 h-4 text-sky-700 dark:text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Historique récent · 15 dernières pistes
          </h2>
        </div>
        {historyError ? (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">{historyError}</p>
        ) : history.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">Aucune piste jouée récemment.</p>
        ) : (
          <ol className="divide-y divide-slate-100 dark:divide-slate-800">
            {history.slice(0, 15).map((item, index) => (
              <li key={item.id} className="flex items-center justify-between gap-4 py-2 text-xs">
                <span className="min-w-0 truncate text-slate-800 dark:text-slate-200">
                  <span className="mr-2 font-mono text-slate-400">{index + 1}.</span>
                  {item.title}
                </span>
                <time className="shrink-0 text-slate-500 dark:text-slate-400">
                  {new Date(item.playedAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Upload & Search Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher un titre ou artiste..."
            className="w-full sm:w-64 px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
          />
          {filtered.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const allSelected = filtered.every((t) => selectedTrackIds.includes(t.id));
                setSelectedTrackIds(allSelected ? [] : filtered.map((t) => t.id));
              }}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              {filtered.every((t) => selectedTrackIds.includes(t.id))
                ? 'Tout désélectionner'
                : 'Tout sélectionner'}
            </button>
          )}
        </div>

        <div>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            onChange={handleAudioUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Import audio...' : 'Importer piste (MP3/WAV/FLAC)'}
          </button>
        </div>
      </div>

      <SelectionBar
        selectedCount={selectedTrackIds.length}
        totalVisibleCount={filtered.length}
        allVisibleSelected={
          filtered.length > 0 && filtered.every((t) => selectedTrackIds.includes(t.id))
        }
        onToggleSelectAll={() => {
          const allSelected = filtered.every((t) => selectedTrackIds.includes(t.id));
          setSelectedTrackIds(allSelected ? [] : filtered.map((t) => t.id));
        }}
        onClearSelection={() => setSelectedTrackIds([])}
        onDeleteSelected={async () => {
          await apiFetch('/api/media/bulk-delete', token, {
            method: 'POST',
            body: JSON.stringify({ ids: selectedTrackIds }),
          });
          setSelectedTrackIds([]);
          await onMediaRefresh();
        }}
      />

      {/* Tracklist Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 pl-4 pr-2 w-8">
                  <input
                    type="checkbox"
                    aria-label="Sélectionner toutes les pistes"
                    checked={filtered.length > 0 && filtered.every((t) => selectedTrackIds.includes(t.id))}
                    onChange={() => {
                      const allSelected =
                        filtered.length > 0 && filtered.every((t) => selectedTrackIds.includes(t.id));
                      setSelectedTrackIds(allSelected ? [] : filtered.map((t) => t.id));
                    }}
                    className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-3 w-12">#</th>
                <th className="py-3 pr-4">Titre</th>
                <th className="py-3 pr-4">Artiste · Album</th>
                <th className="py-3 pr-4">Format</th>
                <th className="py-3 pr-4 text-right">Durée</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    Aucune piste audio disponible.
                  </td>
                </tr>
              ) : (
                filtered.map((t, idx) => {
                  const selected = activeTrack?.id === t.id;
                  const isChecked = selectedTrackIds.includes(t.id);
                  return (
                    <tr
                      key={t.id}
                      className={`transition-colors ${
                        isChecked
                          ? 'bg-sky-50/70 dark:bg-sky-950/40'
                          : selected
                          ? 'bg-sky-50/40 dark:bg-sky-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-3 pl-4 pr-2">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${t.title}`}
                          checked={isChecked}
                          onChange={() =>
                            setSelectedTrackIds((prev) =>
                              prev.includes(t.id) ? prev.filter((id) => id !== t.id) : [...prev, t.id]
                            )
                          }
                          className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="py-3 pr-4 font-medium text-slate-900 dark:text-slate-100">
                        <button
                          type="button"
                          onClick={() =>
                            onSyncPlayback({
                              activeMediaId: t.id,
                              isPlaying: selected ? !isPlaying : true,
                              positionSec: selected ? (playback?.positionSec ?? 0) : 0,
                            })
                          }
                          className="text-left hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
                        >
                          {t.title}
                        </button>
                      </td>
                      <td className="py-3 pr-4 text-slate-600 dark:text-slate-400">
                        {t.artistOrDirector} · {t.albumOrSeries}
                      </td>
                      <td className="py-3 pr-4 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {t.resolutionOrBitrate}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400">
                        {formatDuration(t.durationSec)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              onSyncPlayback({
                                activeMediaId: t.id,
                                isPlaying: selected ? !isPlaying : true,
                                positionSec: selected ? (playback?.positionSec ?? 0) : 0,
                              })
                            }
                            className="p-1.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 cursor-pointer"
                            aria-label={`Lire ${t.title}`}
                          >
                            {selected && isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleFavorite(t)}
                            className={`p-1 cursor-pointer ${t.isFavorite ? 'text-amber-500' : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'}`}
                            aria-label="Favori"
                          >
                            <Star className="w-3.5 h-3.5" fill={t.isFavorite ? 'currentColor' : 'none'} />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteTrack(t.id)}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Supprimer piste"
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

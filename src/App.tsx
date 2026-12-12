import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Cpu,
  Camera,
  Film,
  Music,
  Cloud,
  Globe,
  Sun,
  Moon,
  LogOut,
  RefreshCw,
  Menu,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { AnalyticsView } from './components/AnalyticsView';
import { DomoticsView } from './components/DomoticsView';
import { CamerasView } from './components/CamerasView';
import { StreamingView } from './components/StreamingView';
import { MusicView } from './components/MusicView';
import { CloudView } from './components/CloudView';
import { TailscaleView } from './components/TailscaleView';
import { apiFetch, detectBrowserPlatform } from './lib/api';
import { useRealtimeHub, type RealtimeEvent } from './lib/useRealtimeHub';
import type {
  ActivityLog,
  AlexaRoutine,
  AuthUser,
  ClientPlatform,
  CloudFile,
  ConnectedClient,
  DashboardAnalytics,
  DeviceBrand,
  DeviceCategory,
  HomeDevice,
  MediaItem,
  PlaybackSyncState,
} from './types';

type TabId = 'analytics' | 'domotics' | 'cameras' | 'streaming' | 'music' | 'cloud' | 'tailscale';

const NAV_ITEMS: Array<{ id: TabId; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'analytics', label: 'Analytique', shortLabel: 'Analyse', icon: LayoutDashboard },
  { id: 'domotics', label: 'Domotique & Wi-Fi', shortLabel: 'Maison', icon: Cpu },
  { id: 'cameras', label: 'Caméras IP', shortLabel: 'Caméras', icon: Camera },
  { id: 'streaming', label: 'Serveur Streaming', shortLabel: 'Vidéo', icon: Film },
  { id: 'music', label: 'Musique Locale', shortLabel: 'Musique', icon: Music },
  { id: 'cloud', label: 'Cloud Personnel', shortLabel: 'Cloud', icon: Cloud },
  { id: 'tailscale', label: 'Tailscale & Releases', shortLabel: 'Tailscale', icon: Globe },
];

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [platform, setPlatform] = useState<ClientPlatform>(() => detectBrowserPlatform());
  const [activeTab, setActiveTab] = useState<TabId>('analytics');
  const [darkMode, setDarkMode] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Domain State synced with SQLite + WebSocket
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [connectedClients, setConnectedClients] = useState<ConnectedClient[]>([]);
  const [devices, setDevices] = useState<HomeDevice[]>([]);
  const [routines, setRoutines] = useState<AlexaRoutine[]>([]);
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [playback, setPlayback] = useState<PlaybackSyncState | null>(null);
  const [cloudFiles, setCloudFiles] = useState<CloudFile[]>([]);
  const [cloudFolder, setCloudFolder] = useState('/');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  const loadOverview = useCallback(async (authToken: string) => {
    const ov = await apiFetch<{
      analytics: DashboardAnalytics;
      logs: ActivityLog[];
      connectedClients: ConnectedClient[];
    }>('/api/dashboard/overview', authToken);
    setAnalytics(ov.analytics);
    setLogs(ov.logs);
    setConnectedClients(ov.connectedClients);
  }, []);

  const loadCloud = useCallback(async (authToken: string, folder: string) => {
    const list = await apiFetch<CloudFile[]>(
      `/api/cloud?folder=${encodeURIComponent(folder)}`,
      authToken
    );
    setCloudFiles(list);
  }, []);

  const loadMedia = useCallback(async (authToken: string) => {
    const list = await apiFetch<MediaItem[]>('/api/media', authToken);
    setMediaItems(list);
  }, []);

  const loadAll = useCallback(
    async (authToken: string, targetFolder = '/') => {
      setRefreshing(true);
      try {
        const [ov, devs, rts, meds, pb, files] = await Promise.all([
          apiFetch<{
            analytics: DashboardAnalytics;
            logs: ActivityLog[];
            connectedClients: ConnectedClient[];
          }>('/api/dashboard/overview', authToken),
          apiFetch<HomeDevice[]>('/api/devices', authToken),
          apiFetch<AlexaRoutine[]>('/api/routines', authToken),
          apiFetch<MediaItem[]>('/api/media', authToken),
          apiFetch<PlaybackSyncState>('/api/playback', authToken),
          apiFetch<CloudFile[]>(`/api/cloud?folder=${encodeURIComponent(targetFolder)}`, authToken),
        ]);
        setAnalytics(ov.analytics);
        setLogs(ov.logs);
        setConnectedClients(ov.connectedClients);
        setDevices(devs);
        setRoutines(rts);
        setMediaItems(meds);
        setPlayback(pb);
        setCloudFiles(files);
      } finally {
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    if (token) {
      loadAll(token, cloudFolder).catch(() => {});
    }
  }, [token, loadAll]);

  // Real-time WebSocket Event Handler (idempotent state updates)
  const handleRealtimeEvent = useCallback(
    (evt: RealtimeEvent) => {
      if (!token) return;
      switch (evt.type) {
        case 'clients:update':
          setConnectedClients(evt.payload as ConnectedClient[]);
          break;
        case 'device:created': {
          const created = evt.payload as HomeDevice;
          setDevices((prev) =>
            prev.some((d) => d.id === created.id) ? prev : [...prev, created]
          );
          loadOverview(token).catch(() => {});
          break;
        }
        case 'device:updated': {
          const updated = evt.payload as HomeDevice;
          setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
          loadOverview(token).catch(() => {});
          break;
        }
        case 'device:deleted': {
          const { id } = evt.payload as { id: number };
          setDevices((prev) => prev.filter((d) => d.id !== id));
          loadOverview(token).catch(() => {});
          break;
        }
        case 'routine:executed': {
          const rt = evt.payload as AlexaRoutine;
          setRoutines((prev) => prev.map((r) => (r.id === rt.id ? rt : r)));
          break;
        }
        case 'playback:sync':
          setPlayback(evt.payload as PlaybackSyncState);
          break;
        case 'media:updated': {
          const item = evt.payload as MediaItem;
          setMediaItems((prev) => {
            const exists = prev.some((m) => m.id === item.id);
            return exists ? prev.map((m) => (m.id === item.id ? item : m)) : [item, ...prev];
          });
          break;
        }
        case 'media:deleted': {
          const { id } = evt.payload as { id: number };
          setMediaItems((prev) => prev.filter((m) => m.id !== id));
          break;
        }
        case 'cloud:updated': {
          const { folder } = evt.payload as { folder: string };
          if (folder === cloudFolder) {
            loadCloud(token, cloudFolder).catch(() => {});
          }
          loadOverview(token).catch(() => {});
          break;
        }
        case 'activity:new': {
          const log = evt.payload as ActivityLog;
          setLogs((prev) =>
            prev.some((l) => l.id === log.id) ? prev : [log, ...prev].slice(0, 18)
          );
          break;
        }
        default:
          break;
      }
    },
    [token, cloudFolder, loadCloud, loadOverview]
  );

  const { wsStatus } = useRealtimeHub(token, platform, handleRealtimeEvent);

  const handleUpdateDevice = async (id: number, patch: Partial<HomeDevice>) => {
    if (!token) return;
    const updated = await apiFetch<HomeDevice>(`/api/devices/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
  };

  const handleCreateDevice = async (payload: {
    name: string;
    brand: DeviceBrand;
    category: DeviceCategory;
    room: string;
    ipAddress: string;
    macAddress: string;
    wifiBand: string;
    streamUrl?: string;
  }) => {
    if (!token) return;
    const created = await apiFetch<HomeDevice>('/api/devices', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setDevices((prev) => (prev.some((d) => d.id === created.id) ? prev : [...prev, created]));
  };

  const handleDeleteDevice = async (id: number) => {
    if (!token) return;
    await apiFetch(`/api/devices/${id}`, token, { method: 'DELETE' });
    setDevices((prev) => prev.filter((d) => d.id !== id));
  };

  const handleRunRoutine = async (id: number) => {
    if (!token) return;
    await apiFetch(`/api/routines/${id}/run`, token, { method: 'POST' });
    const devs = await apiFetch<HomeDevice[]>('/api/devices', token);
    setDevices(devs);
  };

  const handleSyncPlayback = useCallback(
    async (patch: Partial<PlaybackSyncState>) => {
      if (!token) return;
      const updated = await apiFetch<PlaybackSyncState>('/api/playback', token, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      setPlayback(updated);
    },
    [token]
  );

  const handleFolderChange = async (folder: string) => {
    setCloudFolder(folder);
    if (token) {
      await loadCloud(token, folder);
    }
  };

  if (!token || !user) {
    return (
      <AuthGate
        platform={platform}
        onPlatformChange={setPlatform}
        onAuthenticated={(newToken, authUser) => {
          setToken(newToken);
          setUser(authUser);
        }}
      />
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800">
        <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-bold tracking-tight font-display text-slate-900 dark:text-slate-100 whitespace-nowrap">
            SysNest
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Navigation principale">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 text-xs">
          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span>Synchro temps réel</span>
            <span
              className={
                wsStatus === 'connected'
                  ? 'font-medium text-emerald-700 dark:text-emerald-400'
                  : 'font-medium text-amber-700 dark:text-amber-400'
              }
            >
              {wsStatus === 'connected' ? 'Connecté' : 'Reconnexion'}
            </span>
          </div>

          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
            <span>Session : {user.username}</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">{platform}</span>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{darkMode ? 'Clair' : 'Sombre'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setToken(null);
                setUser(null);
              }}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-3 bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-300 rounded-lg text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
              aria-label="Se déconnecter"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0 pb-16 lg:pb-0">
        {/* Top Bar Contract (3 zones) */}
        <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-8 py-4 flex items-center justify-between gap-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
              aria-label="Ouvrir le menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-500 dark:text-slate-400 truncate">
              <span>SysNest</span>
              <span className="mx-2" aria-hidden="true">/</span>
              <span className="text-slate-900 dark:text-slate-100 font-semibold">
                {activeNav.label}
              </span>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-6 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap shrink-0">
            <span className="font-mono tabular-nums">
              {connectedClients.length} terminal(aux) synchronisé(s)
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => loadAll(token, cloudFolder)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Actualiser</span>
            </button>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 px-4 sm:px-8 py-6 sm:py-8 max-w-[1440px] w-full mx-auto">
          {activeTab === 'analytics' && (
            <AnalyticsView
              analytics={analytics}
              logs={logs}
              connectedClients={connectedClients}
              onNavigate={setActiveTab}
            />
          )}
          {activeTab === 'domotics' && (
            <DomoticsView
              devices={devices}
              routines={routines}
              onUpdateDevice={handleUpdateDevice}
              onCreateDevice={handleCreateDevice}
              onDeleteDevice={handleDeleteDevice}
              onRunRoutine={handleRunRoutine}
            />
          )}
          {activeTab === 'cameras' && (
            <CamerasView
              token={token}
              devices={devices}
              onUpdateDevice={handleUpdateDevice}
              onCreateDevice={handleCreateDevice}
            />
          )}
          {activeTab === 'streaming' && (
            <StreamingView
              token={token}
              mediaItems={mediaItems}
              playback={playback}
              onSyncPlayback={handleSyncPlayback}
              onMediaRefresh={() => loadMedia(token)}
            />
          )}
          {activeTab === 'music' && (
            <MusicView
              token={token}
              mediaItems={mediaItems}
              playback={playback}
              onSyncPlayback={handleSyncPlayback}
              onMediaRefresh={() => loadMedia(token)}
            />
          )}
          {activeTab === 'cloud' && (
            <CloudView
              token={token}
              files={cloudFiles}
              currentFolder={cloudFolder}
              onChangeFolder={handleFolderChange}
              onRefresh={(f) => loadCloud(token, f ?? cloudFolder)}
            />
          )}
          {activeTab === 'tailscale' && (
            <TailscaleView token={token} currentUser={user} />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (56px <= 15% mobile height) */}
      <nav
        aria-label="Navigation mobile"
        className="lg:hidden fixed bottom-0 inset-x-0 h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 z-40"
      >
        {(
          ['analytics', 'domotics', 'cameras', 'streaming', 'cloud'] as TabId[]
        ).map((tabId) => {
          const item = NAV_ITEMS.find((n) => n.id === tabId)!;
          const Icon = item.icon;
          const active = activeTab === tabId;
          return (
            <button
              key={tabId}
              type="button"
              onClick={() => setActiveTab(tabId)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active
                  ? 'text-sky-700 dark:text-sky-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate max-w-[64px]">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Full Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-slate-950/60 flex">
          <div className="w-72 max-w-[82vw] bg-white dark:bg-slate-900 h-full p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
                <span className="text-lg font-bold font-display">SysNest</span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-slate-500"
                  aria-label="Fermer le menu"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="py-4 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                        active
                          ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span>{user.username} ({platform})</span>
                <span>{wsStatus === 'connected' ? 'Connecté' : 'Hors ligne'}</span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDarkMode((d) => !d)}
                  className="flex-1 py-2 px-3 bg-slate-100 dark:bg-slate-800 rounded-lg font-medium"
                >
                  {darkMode ? 'Mode Clair' : 'Mode Sombre'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setToken(null);
                    setUser(null);
                    setMobileMenuOpen(false);
                  }}
                  className="py-2 px-3 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 rounded-lg font-medium"
                >
                  Quitter
                </button>
              </div>
            </div>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}
    </div>
  );
}

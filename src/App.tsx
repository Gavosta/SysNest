import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  House,
  Cpu,
  Camera,
  Film,
  Box,
  Globe,
  Users,
  Sun,
  Moon,
  LogOut,
  RefreshCw,
  Menu,
  Smartphone,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  ArrowDownToLine,
  Cloud,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate';
import { AnalyticsView } from './components/AnalyticsView';
import { HomeDashboardView } from './components/HomeDashboardView';
import { DomoticsView } from './components/DomoticsView';
import { SmartActionsView, type SmartActionDraftPayload } from './components/SmartActionsView';
import type { CategoryFilter, DiscoveryScanResult } from './components/WifiDiscoveryPanel';
import { CamerasView } from './components/CamerasView';
import { StreamingView } from './components/StreamingView';
import { ContainerView } from './components/ContainerView';
import { TailscaleView } from './components/TailscaleView';
import { UsersView } from './components/UsersView';
import { PhoneView } from './components/PhoneView';
import { FirmwareUpdatesView } from './components/FirmwareUpdatesView';
import { GoogleSyncView } from './components/GoogleSyncView';
import { ApiError, apiFetch, detectBrowserPlatform, formatBytes } from './lib/api';
import { useRealtimeHub, type RealtimeEvent } from './lib/useRealtimeHub';
import { useGoogleCloudSync } from './lib/useGoogleCloudSync';
import { buildGroupKey } from './lib/googleSync';
import type {
  ActivityLog,
  AlexaRemoteCommand,
  AlexaRemoteDevice,
  AlexaRemoteStatus,
  AlexaRoutine,
  AlexaSmarthomeDevice,
  AuthUser,
  CameraRecording,
  ClientPlatform,
  ConnectedClient,
  ContainerMonitor,
  DashboardAnalytics,
  DeviceBrand,
  DeviceCategory,
  DeviceGroupSummary,
  DiscoveryState,
  FirmwareScanResult,
  GroupSyncConfig,
  GroupSyncResult,
  HomeDevice,
  IntegrationsStatus,
  MediaItem,
  NetworkScanSummary,
  PlaybackSyncState,
  PhoneApp,
  PhoneAppLaunchResult,
  PhoneNotification,
  PhoneSmsMessage,
  SmartAction,
  SmartActionLog,
  TailscaleConfig,
  TailscaleConnectionInfo,
  WifiTrafficSummary,
} from './types';

const SESSION_STORAGE_KEY = 'sysnest_session_v1';

interface StoredSession {
  token: string;
  user: AuthUser;
  remembered?: boolean;
}

function readStoredSession(): StoredSession | null {
  try {
    const raw =
      localStorage.getItem(SESSION_STORAGE_KEY) ||
      sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession>;
    if (
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      parsed.user &&
      typeof parsed.user.id === 'number' &&
      typeof parsed.user.username === 'string'
    ) {
      return {
        token: parsed.token,
        user: parsed.user,
        remembered: parsed.remembered !== false,
      };
    }
  } catch {
    // Ignore malformed storage
  }
  return null;
}

function saveStoredSession(session: StoredSession): void {
  try {
    if (session.remembered !== false) {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore quota/storage errors
  }
}

function clearStoredSession(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

type TabId =
  | 'home'
  | 'analytics'
  | 'domotics'
  | 'smart'
  | 'cameras'
  | 'firmware'
  | 'streaming'
  | 'containers'
  | 'tailscale'
  | 'google'
  | 'users'
  | 'phone';

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  shortLabel: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Tableau de bord', shortLabel: 'Accueil', section: 'Espace maison', icon: House },
  { id: 'domotics', label: 'Maison & Wi-Fi', shortLabel: 'Maison', section: 'Espace maison', icon: Cpu },
  { id: 'smart', label: 'Intelligent', shortLabel: 'Intelligent', section: 'Espace maison', icon: Sparkles },
  { id: 'cameras', label: 'Caméras', shortLabel: 'Caméras', section: 'Espace maison', icon: Camera },
  { id: 'firmware', label: 'Mises à jour firmware', shortLabel: 'Firmware', section: 'Espace maison', icon: ArrowDownToLine },
  { id: 'phone', label: 'Téléphone', shortLabel: 'Téléphone', section: 'Espace maison', icon: Smartphone },
  { id: 'analytics', label: 'État du système', shortLabel: 'Système', section: 'Serveur', icon: LayoutDashboard },
  { id: 'containers', label: 'Services HTTPS', shortLabel: 'Services', section: 'Serveur', icon: Box },
  { id: 'tailscale', label: 'Tailscale & intégrations', shortLabel: 'Tailscale', section: 'Serveur', icon: Globe },
  { id: 'google', label: 'Synchro Google', shortLabel: 'Google', section: 'Serveur', icon: Cloud },
  { id: 'streaming', label: 'Serveur streaming', shortLabel: 'Streaming', section: 'Applications', icon: Film },
  { id: 'users', label: 'Comptes utilisateurs', shortLabel: 'Comptes', section: 'Applications', icon: Users },
];

export default function App() {
  const [initialSession] = useState<StoredSession | null>(() => readStoredSession());
  const [token, setToken] = useState<string | null>(() => initialSession?.token ?? null);
  const [user, setUser] = useState<AuthUser | null>(() => initialSession?.user ?? null);
  const [skipAutoResume, setSkipAutoResume] = useState(false);
  const [platform, setPlatform] = useState<ClientPlatform>(() => detectBrowserPlatform());
  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('sysnest.theme') !== 'light';
    } catch {
      return true;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [minimalTaskbar, setMinimalTaskbar] = useState(() => {
    try {
      return localStorage.getItem('sysnest.taskbar.minimal') === 'true';
    } catch {
      return false;
    }
  });

  // Domain State synced with SQLite + WebSocket
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [connectedClients, setConnectedClients] = useState<ConnectedClient[]>([]);
  const [devices, setDevices] = useState<HomeDevice[]>([]);
  const [deviceGroups, setDeviceGroups] = useState<DeviceGroupSummary[]>([]);
  const [routines, setRoutines] = useState<AlexaRoutine[]>([]);
  const [smartActions, setSmartActions] = useState<SmartAction[]>([]);
  const [smartActionLogs, setSmartActionLogs] = useState<SmartActionLog[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryState | null>(null);
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [playback, setPlayback] = useState<PlaybackSyncState | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationsStatus | null>(null);
  const [containers, setContainers] = useState<ContainerMonitor[]>([]);
  const [tailscaleUrl, setTailscaleUrl] = useState<string | null>(null);
  const [tailscaleConfig, setTailscaleConfig] = useState<TailscaleConfig | null>(null);
  const [localReady, setLocalReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [recordingToast, setRecordingToast] = useState('');
  const [phoneMessages, setPhoneMessages] = useState<PhoneSmsMessage[]>([]);
  const [phoneNotifications, setPhoneNotifications] = useState<PhoneNotification[]>([]);
  const [phoneApps, setPhoneApps] = useState<PhoneApp[]>([]);
  const [phoneRelayConnected, setPhoneRelayConnected] = useState(false);
  const [phoneSendResult, setPhoneSendResult] = useState<{ id: string; ok: boolean; error: string } | null>(null);
  const [phoneAppLaunchResult, setPhoneAppLaunchResult] = useState<PhoneAppLaunchResult | null>(null);
  const [firmwareScan, setFirmwareScan] = useState<FirmwareScanResult | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('sysnest.theme', darkMode ? 'dark' : 'light');
    } catch {
      // Theme selection remains usable when browser storage is disabled.
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      localStorage.setItem('sysnest.taskbar.minimal', minimalTaskbar ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
    if (token) {
      void apiFetch('/api/preferences', token, {
        method: 'PUT',
        body: JSON.stringify({ minimalTaskbar }),
      }).catch(() => {});
    }
  }, [minimalTaskbar, token]);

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

  const loadMedia = useCallback(async (authToken: string) => {
    const list = await apiFetch<MediaItem[]>('/api/media', authToken);
    setMediaItems(list);
  }, []);

  const loadContainers = useCallback(async (authToken: string) => {
    const list = await apiFetch<ContainerMonitor[]>('/api/containers', authToken);
    setContainers(list);
  }, []);

  const loadAll = useCallback(
    async (authToken: string) => {
      setRefreshing(true);
      try {
        const [ov, devs, groups, rts, sas, disc, meds, pb, integ, conts, ts] = await Promise.all([
          apiFetch<{
            analytics: DashboardAnalytics;
            logs: ActivityLog[];
            connectedClients: ConnectedClient[];
          }>('/api/dashboard/overview', authToken),
          apiFetch<HomeDevice[]>('/api/devices', authToken),
          apiFetch<DeviceGroupSummary[]>('/api/device-groups', authToken).catch(() => [] as DeviceGroupSummary[]),
          apiFetch<AlexaRoutine[]>('/api/routines', authToken),
          apiFetch<SmartAction[]>('/api/smart-actions', authToken).catch(() => [] as SmartAction[]),
          apiFetch<DiscoveryState>('/api/discovery/pending', authToken).catch(() => null),
          apiFetch<MediaItem[]>('/api/media', authToken),
          apiFetch<PlaybackSyncState>('/api/playback', authToken),
          apiFetch<IntegrationsStatus>('/api/integrations', authToken),
          apiFetch<ContainerMonitor[]>('/api/containers', authToken),
          apiFetch<{ config: TailscaleConfig; connection: TailscaleConnectionInfo }>('/api/tailscale', authToken),
        ]);
        setAnalytics(ov.analytics);
        setLogs(ov.logs);
        setConnectedClients(ov.connectedClients);
        setDevices(devs);
        setDeviceGroups(groups);
        setRoutines(rts);
        setSmartActions(sas);
        if (disc) setDiscovery(disc);
        setMediaItems(meds);
        setPlayback(pb);
        setIntegrations(integ);
        setContainers(conts);
        setTailscaleConfig(ts.config);
        const cfgUrl = `https://${ts.config.tailnetHostname}${ts.config.funnelPort === 443 ? '' : `:${ts.config.funnelPort}`}`;
        setTailscaleUrl(ts.connection.detectedUrl || cfgUrl);
        setLocalReady(true);
      } finally {
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!token) return;
    let active = true;
    apiFetch<FirmwareScanResult>('/api/devices/firmware', token)
      .then((res) => {
        if (active) setFirmwareScan(res);
      })
      .catch(() => {});
    apiFetch<{ user: AuthUser }>('/api/auth/me', token)
      .then((res) => {
        if (!active) return;
        setUser(res.user);
        const stored = readStoredSession();
        saveStoredSession({
          token,
          user: res.user,
          remembered: stored ? stored.remembered !== false : true,
        });
      })
      .catch(async (err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          try {
            const resumed = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/resume', null, {
              method: 'POST',
              body: JSON.stringify({ platform }),
            });
            if (!active) return;
            setToken(resumed.token);
            setUser(resumed.user);
            saveStoredSession({ token: resumed.token, user: resumed.user, remembered: true });
            return;
          } catch {
            // Session expired or revoked; fall back to AuthGate
          }
          clearStoredSession();
          setToken(null);
          setUser(null);
        }
      });
    return () => {
      active = false;
    };
  }, [token, platform]);

  useEffect(() => {
    if (token) {
      loadAll(token).catch(() => {});
    }
  }, [token, loadAll]);

  useEffect(() => {
    if (!token || (activeTab !== 'analytics' && activeTab !== 'home')) return;
    const timer = window.setInterval(() => {
      loadOverview(token).catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, [token, activeTab, loadOverview]);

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
          apiFetch<DeviceGroupSummary[]>('/api/device-groups', token).then(setDeviceGroups).catch(() => {});
          loadOverview(token).catch(() => {});
          break;
        }
        case 'device:deleted': {
          const { id } = evt.payload as { id: number };
          setDevices((prev) => prev.filter((d) => d.id !== id));
          apiFetch<DeviceGroupSummary[]>('/api/device-groups', token).then(setDeviceGroups).catch(() => {});
          loadOverview(token).catch(() => {});
          break;
        }
        case 'groups:updated': {
          setDeviceGroups(evt.payload as DeviceGroupSummary[]);
          break;
        }
        case 'devices:reload': {
          Promise.all([
            apiFetch<HomeDevice[]>('/api/devices', token),
            apiFetch<IntegrationsStatus>('/api/integrations', token),
            apiFetch<DeviceGroupSummary[]>('/api/device-groups', token).catch(() => [] as DeviceGroupSummary[]),
          ])
            .then(([devs, integ, groups]) => {
              setDevices(devs);
              setIntegrations(integ);
              setDeviceGroups(groups);
              return loadOverview(token);
            })
            .catch(() => {});
          break;
        }
        case 'devices:firmware': {
          setFirmwareScan(evt.payload as FirmwareScanResult);
          break;
        }
        case 'camera:recording': {
          const recording = evt.payload as CameraRecording;
          const message = recording.status === 'complete'
            ? `Vidéo terminée : ${recording.cameraName} (${formatBytes(recording.sizeBytes)}).`
            : `${recording.cameraName} : ${recording.error || 'enregistrement interrompu'}`;
          setRecordingToast(message);
          window.setTimeout(() => {
            setRecordingToast((current) => current === message ? '' : current);
          }, 12_000);
          break;
        }
        case 'phone:relay-status': {
          const connected = (evt.payload as { connected: boolean }).connected;
          setPhoneRelayConnected(connected);
          if (!connected) setPhoneApps([]);
          break;
        }
        case 'phone:apps':
          setPhoneApps(evt.payload as PhoneApp[]);
          break;
        case 'phone:app-launch-result':
          setPhoneAppLaunchResult(evt.payload as PhoneAppLaunchResult);
          break;
        case 'phone:sms': {
          const message = evt.payload as PhoneSmsMessage;
          setPhoneMessages((previous) => [
            message,
            ...previous.filter((item) => item.sourceId !== message.sourceId),
          ].sort((a, b) => b.date - a.date).slice(0, 500));
          break;
        }
        case 'phone:notification': {
          const notification = evt.payload as PhoneNotification;
          setPhoneNotifications((previous) => [
            notification,
            ...previous.filter((item) => item.sourceId !== notification.sourceId),
          ].sort((a, b) => b.date - a.date).slice(0, 200));
          break;
        }
        case 'phone:notification-removed': {
          const { sourceId } = evt.payload as { sourceId: string };
          setPhoneNotifications((previous) => previous.filter((item) => item.sourceId !== sourceId));
          break;
        }
        case 'phone:send-result':
          setPhoneSendResult(evt.payload as { id: string; ok: boolean; error: string });
          break;
        case 'routine:executed': {
          const rt = evt.payload as AlexaRoutine;
          setRoutines((prev) => prev.map((r) => (r.id === rt.id ? rt : r)));
          break;
        }
        case 'smart-actions:updated': {
          setSmartActions(evt.payload as SmartAction[]);
          break;
        }
        case 'discovery:updated': {
          setDiscovery(evt.payload as DiscoveryState);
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
          const payload = evt.payload as { id?: number; ids?: number[] };
          const removed = new Set(payload.ids ?? (payload.id ? [payload.id] : []));
          if (removed.size > 0) {
            setMediaItems((prev) => prev.filter((m) => !removed.has(m.id)));
          }
          break;
        }
        case 'cloud:updated': {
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
        case 'activity:deleted': {
          const payload = evt.payload as { ids?: number[] };
          const removed = new Set(payload.ids ?? []);
          if (removed.size > 0) {
            setLogs((prev) => prev.filter((l) => !removed.has(l.id)));
          }
          loadOverview(token).catch(() => {});
          break;
        }
        case 'container:created': {
          const created = evt.payload as ContainerMonitor;
          setContainers((prev) =>
            prev.some((c) => c.id === created.id) ? prev : [created, ...prev]
          );
          break;
        }
        case 'container:updated': {
          const updated = evt.payload as ContainerMonitor;
          setContainers((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
          break;
        }
        case 'container:deleted': {
          const payload = evt.payload as { id?: number; ids?: number[] };
          const removed = new Set(payload.ids ?? (payload.id ? [payload.id] : []));
          if (removed.size > 0) {
            setContainers((prev) => prev.filter((c) => !removed.has(c.id)));
          }
          break;
        }
        case 'tailscale:updated': {
          const cfg = evt.payload as TailscaleConfig;
          setTailscaleConfig(cfg);
          setTailscaleUrl(`https://${cfg.tailnetHostname}${cfg.funnelPort === 443 ? '' : `:${cfg.funnelPort}`}`);
          break;
        }
        default:
          break;
      }
    },
    [token, loadOverview]
  );

  const { wsStatus, sendRealtimeMessage } = useRealtimeHub(token, platform, handleRealtimeEvent);

  useEffect(() => {
    if (!token) {
      setPhoneMessages([]);
      setPhoneNotifications([]);
      setPhoneApps([]);
      setPhoneRelayConnected(false);
      setPhoneSendResult(null);
      setPhoneAppLaunchResult(null);
    }
  }, [token]);

  useEffect(() => {
    if (activeTab === 'phone' && wsStatus === 'connected') {
      sendRealtimeMessage({ type: 'phone:request-snapshot' });
    }
  }, [activeTab, sendRealtimeMessage, wsStatus]);

  const handleUpdateDevice = async (id: number, patch: Partial<HomeDevice & { authPass?: string }>): Promise<HomeDevice | undefined> => {
    if (!token) return undefined;
    const updated = await apiFetch<HomeDevice>(`/api/devices/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify(patch),
      timeoutMs: 35_000,
    });
    setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
    googleSync.notifyDeviceSaved(updated);
    return updated;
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
    snapshotUrl?: string;
    model?: string;
    authUser?: string;
    authPass?: string;
    externalId?: string;
    source?: HomeDevice['source'];
    groups?: string[];
  }): Promise<HomeDevice> => {
    if (!token) throw new Error('Non authentifié');
    const created = await apiFetch<HomeDevice>('/api/devices', token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setDevices((prev) =>
      prev.some((d) => d.id === created.id)
        ? prev.map((d) => (d.id === created.id ? created : d))
        : [...prev, created]
    );
    googleSync.notifyDeviceSaved(created);
    return created;
  };

  const handleDeleteDevice = async (id: number) => {
    if (!token) return;
    const target = devices.find((d) => d.id === id);
    const res = await apiFetch<{ ok: boolean; groups?: DeviceGroupSummary[] }>(`/api/devices/${id}`, token, {
      method: 'DELETE',
      timeoutMs: 20_000,
    });
    setDevices((prev) => prev.filter((d) => d.id !== id));
    if (Array.isArray(res.groups)) {
      setDeviceGroups(res.groups);
    }
    if (target) googleSync.notifyDeviceDeleted(target);
  };

  const handleBulkDeleteDevices = async (ids: number[]) => {
    if (!token || ids.length === 0) return;
    const targetIds = Array.from(new Set(ids));
    const removedSet = new Set(targetIds);
    const removedDevices = devices.filter((d) => removedSet.has(d.id));
    const res = await apiFetch<{ ok: boolean; groups?: DeviceGroupSummary[] }>('/api/devices/bulk-delete', token, {
      method: 'POST',
      body: JSON.stringify({ ids: targetIds }),
      timeoutMs: 20_000,
    });
    setDevices((prev) => prev.filter((d) => !removedSet.has(d.id)));
    if (Array.isArray(res.groups)) {
      setDeviceGroups(res.groups);
    }
    for (const dev of removedDevices) {
      googleSync.notifyDeviceDeleted(dev);
    }
    loadOverview(token).catch(() => {});
  };

  const handleScanNetwork = async (): Promise<NetworkScanSummary> => {
    if (!token) throw new Error('Non authentifié');
    const summary = await apiFetch<NetworkScanSummary>('/api/network/scan', token, {
      method: 'POST',
    });
    const [devs, integ] = await Promise.all([
      apiFetch<HomeDevice[]>('/api/devices', token),
      apiFetch<IntegrationsStatus>('/api/integrations', token),
    ]);
    setDevices(devs);
    setIntegrations(integ);
    loadOverview(token).catch(() => {});
    return summary;
  };

  const handleSyncTapo = async (email: string, password: string) => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{
      ok: boolean;
      syncedCount: number;
      addedCount: number;
      updatedCount: number;
      tapoFound: number;
      camerasFound: number;
    }>('/api/integrations/tapo/sync', token, {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    const [devs, integ] = await Promise.all([
      apiFetch<HomeDevice[]>('/api/devices', token),
      apiFetch<IntegrationsStatus>('/api/integrations', token),
    ]);
    setDevices(devs);
    setIntegrations(integ);
    loadOverview(token).catch(() => {});
    return res;
  };

  const handleSaveIntegrations = async (payload: {
    tapoEmail?: string;
    tapoPassword?: string;
    clearTapo?: boolean;
    cameraDefaultUser?: string;
    cameraDefaultPass?: string;
    homeAssistantUrl?: string;
    homeAssistantToken?: string;
    clearHomeAssistant?: boolean;
    gigaHubHost?: string;
    gigaHubUsername?: string;
    gigaHubPassword?: string;
    clearGigaHub?: boolean;
  }) => {
    if (!token) return;
    await apiFetch('/api/integrations', token, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    const integ = await apiFetch<IntegrationsStatus>('/api/integrations', token);
    setIntegrations(integ);
  };

  const handleLoadAlexaDevices = async (): Promise<AlexaRemoteDevice[]> => {
    if (!token) throw new Error('Non authentifié');
    return apiFetch<AlexaRemoteDevice[]>('/api/integrations/alexa/devices', token);
  };

  const handleLoadAlexaStatus = async (): Promise<AlexaRemoteStatus> => {
    if (!token) throw new Error('Non authentifié');
    const status = await apiFetch<AlexaRemoteStatus>('/api/integrations/alexa/status', token);
    if (status.configured !== integrations?.hasAlexaAccount) {
      setIntegrations(await apiFetch<IntegrationsStatus>('/api/integrations', token));
    }
    return status;
  };

  const handleStartAlexaLogin = async (amazonPage: string) => {
    if (!token) throw new Error('Non authentifié');
    return apiFetch<{ loginUrl: string }>('/api/integrations/alexa/login', token, {
      method: 'POST',
      body: JSON.stringify({ amazonPage }),
    });
  };

  const handleAlexaCommand = async (
    serialNumber: string,
    command: AlexaRemoteCommand,
    value?: number
  ) => {
    if (!token) throw new Error('Non authentifié');
    await apiFetch(`/api/integrations/alexa/devices/${encodeURIComponent(serialNumber)}/command`, token, {
      method: 'POST',
      body: JSON.stringify({ command, value }),
    });
  };

  const handleLoadAlexaSmarthome = useCallback(async (): Promise<AlexaSmarthomeDevice[]> => {
    if (!token) throw new Error('Non authentifié');
    return apiFetch<AlexaSmarthomeDevice[]>('/api/integrations/alexa/smarthome', token);
  }, [token]);

  const handleDiscoverAlexaSmarthome = useCallback(async (): Promise<{
    devices: AlexaSmarthomeDevice[];
    addedCount: number;
    updatedCount: number;
  }> => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{
      devices: AlexaSmarthomeDevice[];
      addedCount: number;
      updatedCount: number;
    }>('/api/integrations/alexa/smarthome/discover', token, {
      method: 'POST',
      body: JSON.stringify({ importToDevices: true }),
    });
    const [devs, groups] = await Promise.all([
      apiFetch<HomeDevice[]>('/api/devices', token),
      apiFetch<DeviceGroupSummary[]>('/api/device-groups', token).catch(() => [] as DeviceGroupSummary[]),
    ]);
    setDevices(devs);
    setDeviceGroups(groups);
    loadOverview(token).catch(() => {});
    return res;
  }, [token, loadOverview]);

  const handleControlAlexaSmarthome = useCallback(async (
    entityId: string,
    patch: {
      isOn?: boolean;
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      hue?: number;
      saturation?: number;
    }
  ): Promise<void> => {
    if (!token) throw new Error('Non authentifié');
    await apiFetch(`/api/integrations/alexa/smarthome/${encodeURIComponent(entityId)}/control`, token, {
      method: 'POST',
      body: JSON.stringify(patch),
      timeoutMs: 16_000,
    });
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
  }, [token]);

  const handleSyncDeviceGroups = useCallback(async () => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{
      ok: boolean;
      groups: DeviceGroupSummary[];
      syncedEcosystems: string[];
      tapoCount: number;
      alexaCount: number;
      alexaGroupsCount: number;
      haGroupsCount: number;
      notes: string[];
    }>('/api/device-groups/sync', token, { method: 'POST' });
    setDeviceGroups(res.groups);
    const [devs, rts, integ] = await Promise.all([
      apiFetch<HomeDevice[]>('/api/devices', token),
      apiFetch<AlexaRoutine[]>('/api/routines', token),
      apiFetch<IntegrationsStatus>('/api/integrations', token),
    ]);
    setDevices(devs);
    setRoutines(rts);
    setIntegrations(integ);
    loadOverview(token).catch(() => {});
    return res;
  }, [token, loadOverview]);

  const handleDiscoveryRefresh = useCallback(async (includeIgnored: boolean) => {
    if (!token) throw new Error('Non authentifié');
    const state = await apiFetch<DiscoveryState>(
      `/api/discovery/pending${includeIgnored ? '?includeIgnored=1' : ''}`,
      token
    );
    setDiscovery(state);
    return state;
  }, [token]);

  const handleDiscoveryScan = useCallback(async (includeIgnored?: boolean) => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<DiscoveryScanResult>('/api/discovery/scan', token, {
      method: 'POST',
    });
    if (includeIgnored) {
      const full = await apiFetch<DiscoveryState>('/api/discovery/pending?includeIgnored=1', token);
      setDiscovery(full);
      return { ...res, candidates: full.candidates };
    }
    setDiscovery(res);
    return res;
  }, [token]);

  const handleAddDiscovered = useCallback(async (
    id: number,
    payload: {
      name?: string;
      brand?: DeviceBrand;
      category?: DeviceCategory;
      room?: string;
      model?: string;
    }
  ) => {
    if (!token) throw new Error('Non authentifié');
    const created = await apiFetch<HomeDevice>(`/api/discovery/${id}/add`, token, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setDevices((prev) => (prev.some((d) => d.id === created.id) ? prev.map((d) => (d.id === created.id ? created : d)) : [created, ...prev]));
    googleSync.notifyDeviceSaved(created);
    loadOverview(token).catch(() => {});
    return created;
  }, [token, loadOverview]);

  const handleDismissDiscovered = useCallback(async (id: number, includeIgnored: boolean) => {
    if (!token) throw new Error('Non authentifié');
    const state = await apiFetch<DiscoveryState>(
      `/api/discovery/${id}/dismiss${includeIgnored ? '?includeIgnored=1' : ''}`,
      token,
      { method: 'POST' }
    );
    setDiscovery(state);
    return state;
  }, [token]);

  const handleRestoreDiscovered = useCallback(async (id: number) => {
    if (!token) throw new Error('Non authentifié');
    const state = await apiFetch<DiscoveryState>(`/api/discovery/${id}/restore`, token, {
      method: 'POST',
    });
    setDiscovery(state);
    return state;
  }, [token]);

  const handleDeleteDiscovered = useCallback(async (id: number, includeIgnored: boolean) => {
    if (!token) throw new Error('Non authentifié');
    const state = await apiFetch<DiscoveryState>(
      `/api/discovery/${id}${includeIgnored ? '?includeIgnored=1' : ''}`,
      token,
      { method: 'DELETE' }
    );
    setDiscovery(state);
    return state;
  }, [token]);

  const handleClearDiscovered = useCallback(async (
    scope: 'ignored' | 'pending' | 'all',
    options?: { category?: CategoryFilter; includeIgnored?: boolean }
  ) => {
    if (!token) throw new Error('Non authentifié');
    const params = new URLSearchParams({ scope });
    if (options?.category && options.category !== 'all') {
      params.set('category', options.category);
    }
    if (options?.includeIgnored) {
      params.set('includeIgnored', '1');
    }
    const state = await apiFetch<DiscoveryState>(`/api/discovery/clear?${params.toString()}`, token, {
      method: 'DELETE',
    });
    setDiscovery(state);
    return state;
  }, [token]);

  const handleToggleAutoScan = useCallback(async (enabled: boolean) => {
    if (!token) throw new Error('Non authentifié');
    const state = await apiFetch<DiscoveryState>('/api/discovery/settings', token, {
      method: 'PATCH',
      body: JSON.stringify({ autoScanEnabled: enabled }),
    });
    setDiscovery(state);
    return state;
  }, [token]);

  const handleControlDeviceGroup = useCallback(async (
    groupId: string,
    patch: {
      isOn?: boolean;
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      hue?: number;
      saturation?: number;
    }
  ) => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{
      ok: boolean;
      controlledCount: number;
      failedCount: number;
      errors: string[];
      groups: DeviceGroupSummary[];
    }>('/api/device-groups/control', token, {
      method: 'POST',
      body: JSON.stringify({ groupId, ...patch }),
    });
    setDeviceGroups(res.groups);
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
    loadOverview(token).catch(() => {});
    return res;
  }, [token, loadOverview]);

  const handleCreateDeviceGroup = useCallback(async (payload: {
    name: string;
    memberIds: number[];
    syncEcosystems?: boolean;
    syncConfig?: GroupSyncConfig;
    applyNow?: boolean;
  }) => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{
      group: DeviceGroupSummary | null;
      groups: DeviceGroupSummary[];
      syncResults: GroupSyncResult[];
    }>('/api/device-groups', token, {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 25_000,
    });
    setDeviceGroups(res.groups);
    if (res.group) {
      googleSync.notifyGroupSaved(res.group, devices);
    }
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
    return res;
  }, [token, devices]);

  const handleUpdateDeviceGroup = useCallback(async (
    groupId: string,
    payload: {
      name?: string;
      memberIds?: number[];
      addMemberIds?: number[];
      removeMemberIds?: number[];
      syncConfig?: GroupSyncConfig;
      applyNow?: boolean;
    }
  ) => {
    if (!token) throw new Error('Non authentifié');
    const previousGroup = deviceGroups.find((g) => g.id === groupId);
    const res = await apiFetch<{
      group: DeviceGroupSummary | null;
      groups: DeviceGroupSummary[];
      syncResults: GroupSyncResult[];
    }>(`/api/device-groups/${encodeURIComponent(groupId)}`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      timeoutMs: 25_000,
    });
    setDeviceGroups(res.groups);
    if (res.group) {
      if (previousGroup && buildGroupKey(previousGroup) !== buildGroupKey(res.group)) {
        googleSync.notifyGroupDeleted(previousGroup);
      }
      googleSync.notifyGroupSaved(res.group, devices);
    }
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
    return res;
  }, [token, deviceGroups, devices]);

  const handleDeleteDeviceGroup = useCallback(async (groupId: string) => {
    if (!token) throw new Error('Non authentifié');
    const previousGroup = deviceGroups.find((g) => g.id === groupId);
    const res = await apiFetch<{
      ok: boolean;
      groups: DeviceGroupSummary[];
      syncResults: GroupSyncResult[];
    }>(`/api/device-groups/${encodeURIComponent(groupId)}`, token, {
      method: 'DELETE',
      timeoutMs: 25_000,
    });
    setDeviceGroups(res.groups);
    if (previousGroup) {
      googleSync.notifyGroupDeleted(previousGroup);
    }
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
    return res;
  }, [token, deviceGroups]);

  const googleSync = useGoogleCloudSync({
    devices,
    deviceGroups,
    darkMode,
    minimalTaskbar,
    tailscaleConfig,
    localReady: Boolean(token && localReady),
    onApplyDeviceCreate: async (payload) => {
      if (!token) return undefined;
      const created = await apiFetch<HomeDevice>('/api/devices', token, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setDevices((prev) =>
        prev.some((d) => d.id === created.id)
          ? prev.map((d) => (d.id === created.id ? created : d))
          : [...prev, created]
      );
      return created;
    },
    onApplyDeviceUpdate: async (id, patch) => {
      if (!token) return undefined;
      const updated = await apiFetch<HomeDevice>(`/api/devices/${id}`, token, {
        method: 'PATCH',
        body: JSON.stringify(patch),
        timeoutMs: 35_000,
      });
      setDevices((prev) => prev.map((d) => (d.id === updated.id ? updated : d)));
      return updated;
    },
    onApplyDeviceDelete: async (id) => {
      if (!token) return;
      const res = await apiFetch<{ ok: boolean; groups?: DeviceGroupSummary[] }>(`/api/devices/${id}`, token, {
        method: 'DELETE',
        timeoutMs: 20_000,
      });
      setDevices((prev) => prev.filter((d) => d.id !== id));
      if (Array.isArray(res.groups)) setDeviceGroups(res.groups);
    },
    onApplyGroupCreate: async (payload) => {
      if (!token) return;
      const res = await apiFetch<{ group: DeviceGroupSummary | null; groups: DeviceGroupSummary[] }>('/api/device-groups', token, {
        method: 'POST',
        body: JSON.stringify(payload),
        timeoutMs: 25_000,
      });
      setDeviceGroups(res.groups);
    },
    onApplyGroupUpdate: async (groupId, payload) => {
      if (!token) return;
      const res = await apiFetch<{ group: DeviceGroupSummary | null; groups: DeviceGroupSummary[] }>(
        `/api/device-groups/${encodeURIComponent(groupId)}`,
        token,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
          timeoutMs: 25_000,
        }
      );
      setDeviceGroups(res.groups);
    },
    onApplyGroupDelete: async (groupId) => {
      if (!token) return;
      const res = await apiFetch<{ ok: boolean; groups: DeviceGroupSummary[] }>(
        `/api/device-groups/${encodeURIComponent(groupId)}`,
        token,
        {
          method: 'DELETE',
          timeoutMs: 25_000,
        }
      );
      setDeviceGroups(res.groups);
    },
    onApplyPreferences: (prefs) => {
      setDarkMode(prefs.darkMode);
      setMinimalTaskbar(prefs.minimalTaskbar);
    },
    onApplyTailscaleConfig: async (patch) => {
      if (!token || !tailscaleConfig) return;
      const merged = { ...tailscaleConfig, ...patch };
      const saved = await apiFetch<TailscaleConfig>('/api/tailscale', token, {
        method: 'PUT',
        body: JSON.stringify(merged),
      });
      setTailscaleConfig(saved);
      setTailscaleUrl(`https://${saved.tailnetHostname}${saved.funnelPort === 443 ? '' : `:${saved.funnelPort}`}`);
    },
  });

  const handleSyncRoutines = useCallback(async () => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{ syncedCount: number; routines: AlexaRoutine[] }>('/api/routines/sync', token, {
      method: 'POST',
    });
    setRoutines(res.routines);
    return res;
  }, [token]);

  const handleRunRoutine = useCallback(async (id: number): Promise<void> => {
    if (!token) throw new Error('Non authentifié');
    const updated = await apiFetch<AlexaRoutine>(`/api/routines/${id}/run`, token, {
      method: 'POST',
    });
    setRoutines((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    const devs = await apiFetch<HomeDevice[]>('/api/devices', token);
    setDevices(devs);
    loadOverview(token).catch(() => {});
  }, [token, loadOverview]);

  const handleLoadSmartActionLogs = useCallback(async () => {
    if (!token) return;
    const list = await apiFetch<SmartActionLog[]>('/api/smart-actions/logs', token);
    setSmartActionLogs(list);
  }, [token]);

  const handleCreateSmartAction = useCallback(async (payload: SmartActionDraftPayload) => {
    if (!token) throw new Error('Non authentifié');
    const created = await apiFetch<SmartAction>('/api/smart-actions', token, {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    });
    setSmartActions((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
    return created;
  }, [token]);

  const handleUpdateSmartAction = useCallback(async (id: number, payload: Partial<SmartActionDraftPayload> & { enabled?: boolean }) => {
    if (!token) throw new Error('Non authentifié');
    const updated = await apiFetch<SmartAction>(`/api/smart-actions/${id}`, token, {
      method: 'PATCH',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    });
    setSmartActions((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    return updated;
  }, [token]);

  const handleDeleteSmartAction = useCallback(async (id: number) => {
    if (!token) throw new Error('Non authentifié');
    await apiFetch(`/api/smart-actions/${id}`, token, { method: 'DELETE', timeoutMs: 25_000 });
    setSmartActions((prev) => prev.filter((a) => a.id !== id));
  }, [token]);

  const handleRunSmartAction = useCallback(async (id: number) => {
    if (!token) throw new Error('Non authentifié');
    const updated = await apiFetch<SmartAction>(`/api/smart-actions/${id}/run`, token, {
      method: 'POST',
      timeoutMs: 45_000,
    });
    setSmartActions((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    apiFetch<HomeDevice[]>('/api/devices', token).then(setDevices).catch(() => {});
    return updated;
  }, [token]);

  const handleSyncSmartAction = useCallback(async (id: number) => {
    if (!token) throw new Error('Non authentifié');
    const updated = await apiFetch<SmartAction>(`/api/smart-actions/${id}/sync`, token, {
      method: 'POST',
      timeoutMs: 30_000,
    });
    setSmartActions((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    return updated;
  }, [token]);

  const handleSyncAllSmartActions = useCallback(async () => {
    if (!token) throw new Error('Non authentifié');
    const res = await apiFetch<{ smartActions: SmartAction[]; notes: string[] }>('/api/smart-actions/sync-all', token, {
      method: 'POST',
      timeoutMs: 45_000,
    });
    setSmartActions(res.smartActions);
    apiFetch<AlexaRoutine[]>('/api/routines', token).then(setRoutines).catch(() => {});
    return res;
  }, [token]);

  const handleDisconnectAlexa = async () => {
    if (!token) throw new Error('Non authentifié');
    await apiFetch('/api/integrations/alexa/config', token, { method: 'DELETE' });
    const updated = await apiFetch<IntegrationsStatus>('/api/integrations', token);
    setIntegrations(updated);
  };

  const handleLoadGigaHubWifiTraffic = useCallback(async (): Promise<WifiTrafficSummary> => {
    if (!token) throw new Error('Non authentifié');
    return apiFetch<WifiTrafficSummary>('/api/integrations/gigahub/wifi-traffic', token);
  }, [token]);

  const handleSetHomeAssistantVolume = async (entityId: string, volumeLevel: number) => {
    if (!token) throw new Error('Non authentifié');
    await apiFetch(`/api/integrations/home-assistant/players/${encodeURIComponent(entityId)}/volume`, token, {
      method: 'POST',
      body: JSON.stringify({ volumeLevel }),
    });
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

  const handleLogout = useCallback(() => {
    clearStoredSession();
    setSkipAutoResume(true);
    setLocalReady(false);
    setToken(null);
    setUser(null);
    setMobileMenuOpen(false);
    void apiFetch('/api/auth/logout', null, {
      method: 'POST',
      body: JSON.stringify({ forgetCredentials: true }),
    }).catch(() => {});
  }, []);

  if (!token || !user) {
    return (
      <AuthGate
        platform={platform}
        skipAutoResume={skipAutoResume}
        onPlatformChange={setPlatform}
        onAuthenticated={(newToken, authUser, rememberSession = true) => {
          setSkipAutoResume(false);
          saveStoredSession({ token: newToken, user: authUser, remembered: rememberSession });
          setToken(newToken);
          setUser(authUser);
        }}
      />
    );
  }

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="relative flex min-h-screen overflow-x-hidden bg-slate-50 text-slate-900 dark:bg-[#080d18] dark:text-slate-100">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-0 hidden bg-[radial-gradient(ellipse_at_15%_0%,rgba(56,189,248,0.08),transparent_35%),radial-gradient(ellipse_at_85%_12%,rgba(139,92,246,0.10),transparent_32%)] dark:block" />
      {recordingToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 top-4 z-[100] max-w-sm rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 shadow-lg dark:border-sky-900 dark:bg-sky-950 dark:text-sky-100"
        >
          {recordingToast}
        </div>
      )}
      {/* Desktop Sidebar (256px / 64px in Minimalist Mode) */}
      <aside
        className={`hidden lg:fixed lg:inset-y-0 lg:z-30 lg:flex lg:flex-col border-r border-slate-200 bg-white/90 shadow-xl backdrop-blur-2xl transition-[width] duration-200 dark:border-white/[0.07] dark:bg-[#0b1220]/90 dark:shadow-[12px_0_40px_-32px_rgba(0,0,0,0.9)] ${
          minimalTaskbar ? 'lg:w-16' : 'lg:w-64'
        }`}
      >
        <div
          className={`flex items-center border-b border-slate-200 dark:border-white/[0.07] ${
            minimalTaskbar ? 'justify-center px-2 py-4' : 'gap-3 px-5 py-5'
          }`}
        >
          <img
            src="/assets/aistudio/image_21c3759d_b0f78f72.jpg"
            alt="SysNest"
            className="h-10 w-10 rounded-xl object-cover shadow-lg shadow-sky-900/30 shrink-0"
          />
          {!minimalTaskbar && (
            <div className="min-w-0">
              <span className="block text-lg font-bold tracking-tight font-display text-slate-900 dark:text-white">SysNest</span>
              <span className="text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-500">Maison connectée</span>
            </div>
          )}
        </div>

        <nav className={`flex-1 space-y-1 overflow-y-auto py-4 ${minimalTaskbar ? 'px-2' : 'px-3'}`} aria-label="Navigation principale">
          {NAV_ITEMS.map((item, index) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <React.Fragment key={item.id}>
                {!minimalTaskbar && (index === 0 || NAV_ITEMS[index - 1].section !== item.section) && (
                  <p className={`px-3 pb-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-slate-400 dark:text-slate-600 ${index === 0 ? '' : 'pt-4'}`}>
                    {item.section}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  className={`group relative flex w-full cursor-pointer items-center overflow-hidden rounded-xl py-2.5 text-xs font-medium transition ${
                    minimalTaskbar ? 'justify-center px-2' : 'gap-3 px-3 text-left'
                  } ${
                    active
                      ? 'bg-gradient-to-r from-sky-500/15 to-violet-500/10 text-sky-800 ring-1 ring-sky-400/15 dark:text-white dark:ring-white/5'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.04] dark:hover:text-slate-100'
                  }`}
                >
                  {active && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-gradient-to-b from-cyan-300 to-violet-400" />}
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-sky-500 dark:text-cyan-300' : 'text-slate-400 group-hover:text-sky-500 dark:text-slate-500'}`} />
                  {!minimalTaskbar && <span className="truncate">{item.label}</span>}
                  {!minimalTaskbar && item.id === 'firmware' && (firmwareScan?.updatesAvailable || 0) > 0 && (
                    <span className="ml-auto rounded-md bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                      {firmwareScan?.updatesAvailable}
                    </span>
                  )}
                </button>
              </React.Fragment>
            );
          })}
        </nav>

        <div className={`border-t border-slate-200 text-xs dark:border-white/[0.07] ${minimalTaskbar ? 'space-y-2 p-2' : 'space-y-3 p-4'}`}>
          {!minimalTaskbar && (
            <>
              <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                <span>Synchro temps réel</span>
                <span
                  className={
                    wsStatus === 'connected'
                      ? 'font-medium text-emerald-600 dark:text-emerald-300'
                      : 'font-medium text-amber-600 dark:text-amber-300'
                  }
                >
                  <span className={`mr-1.5 inline-block h-1.5 w-1.5 rounded-full ${wsStatus === 'connected' ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  {wsStatus === 'connected' ? 'En direct' : 'Reconnexion'}
                </span>
              </div>

              <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                <span>Session : {user.username}</span>
                <span className="font-mono text-slate-500 dark:text-slate-400">{platform}</span>
              </div>

              <button
                type="button"
                onClick={() => setActiveTab('google')}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:bg-white/[0.07]"
              >
                <span className="flex items-center gap-1.5 truncate">
                  <Cloud className={`h-3.5 w-3.5 shrink-0 ${googleSync.googleUser ? 'text-emerald-500' : 'text-slate-400'}`} />
                  <span className="truncate">
                    {googleSync.googleUser
                      ? googleSync.googleUser.email || 'Google connecté'
                      : 'Connecter Google'}
                  </span>
                </span>
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    googleSync.status === 'error'
                      ? 'bg-red-500'
                      : googleSync.googleUser
                        ? 'bg-emerald-400'
                        : 'bg-slate-400'
                  }`}
                />
              </button>
            </>
          )}

          <div className={`flex items-center gap-1.5 pt-1 ${minimalTaskbar ? 'flex-col' : ''}`}>
            <button
              type="button"
              onClick={() => setMinimalTaskbar((v) => !v)}
              title={minimalTaskbar ? 'Barre complète' : 'Barre minimaliste'}
              aria-label={minimalTaskbar ? 'Afficher la barre complète' : 'Passer en barre minimaliste'}
              aria-pressed={minimalTaskbar}
              className={`inline-flex cursor-pointer items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:bg-white/[0.07] ${
                minimalTaskbar ? 'w-full py-2' : 'px-2.5 py-2'
              }`}
            >
              {minimalTaskbar ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              title={darkMode ? 'Thème clair' : 'Thème sombre'}
              aria-label={darkMode ? 'Passer au thème clair' : 'Passer au thème sombre'}
              className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:bg-white/[0.07] ${
                minimalTaskbar ? 'w-full py-2' : 'flex-1 px-2.5 py-2'
              }`}
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {!minimalTaskbar && <span>{darkMode ? 'Clair' : 'Sombre'}</span>}
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title="Se déconnecter"
              className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-red-50 hover:text-red-700 dark:border-white/[0.07] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:bg-red-950/40 dark:hover:text-red-300 ${
                minimalTaskbar ? 'w-full py-2' : 'px-3 py-2'
              }`}
              aria-label="Se déconnecter"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div
        className={`relative z-10 flex min-h-screen min-w-0 flex-1 flex-col transition-[padding] duration-200 ${
          minimalTaskbar ? 'pb-12 lg:pl-16 lg:pb-0' : 'pb-16 lg:pl-64 lg:pb-0'
        }`}
      >
        {/* Top Bar Contract (3 zones) */}
        <header
          className={`sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-slate-200 bg-white/85 backdrop-blur-2xl dark:border-white/[0.07] dark:bg-[#0b1220]/75 sm:px-8 ${
            minimalTaskbar ? 'px-3 py-2' : 'px-4 py-3.5'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden -ml-1.5 cursor-pointer rounded-xl p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5"
              aria-label="Ouvrir le menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">
              {!minimalTaskbar && (
                <>
                  <span className="hidden sm:inline">SysNest</span>
                  <span className="mx-2 hidden sm:inline" aria-hidden="true">/</span>
                </>
              )}
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {activeNav.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => loadAll(token)}
              title="Actualiser"
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-violet-500 text-xs font-semibold text-white shadow-lg shadow-violet-900/20 transition hover:brightness-110 disabled:opacity-50 ${
                minimalTaskbar ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              {!minimalTaskbar && <span>Actualiser</span>}
            </button>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="mx-auto w-full max-w-[1800px] flex-1 px-3 py-4 sm:px-6 sm:py-6 xl:px-8">
          {activeTab === 'home' && (
            <HomeDashboardView
              key={user.id}
              token={token}
              userId={user.id}
              isAdmin={user.role === 'admin'}
              analytics={analytics}
              devices={devices}
              deviceGroups={deviceGroups}
              smartActions={smartActions}
              firmwareUpdatesCount={firmwareScan?.updatesAvailable || 0}
              integrations={integrations}
              logs={logs}
              containers={containers}
              connectedClientCount={connectedClients.length}
              phoneRelayConnected={phoneRelayConnected}
              onPhoneRelayStatus={setPhoneRelayConnected}
              onUpdateDevice={async (id, patch) => {
                await handleUpdateDevice(id, patch);
              }}
              onControlDeviceGroup={handleControlDeviceGroup}
              onNavigate={setActiveTab}
            />
          )}
          {activeTab === 'analytics' && (
            <AnalyticsView
              token={token}
              analytics={analytics}
              logs={logs}
              connectedClients={connectedClients}
              onNavigate={setActiveTab}
              onRefreshLogs={() => loadOverview(token)}
            />
          )}
          {activeTab === 'domotics' && (
            <DomoticsView
              devices={devices}
              deviceGroups={deviceGroups}
              routines={routines}
              integrations={integrations}
              onUpdateDevice={handleUpdateDevice}
              onCreateDevice={handleCreateDevice}
              onDeleteDevice={handleDeleteDevice}
              onBulkDeleteDevices={handleBulkDeleteDevices}
              onScanNetwork={handleScanNetwork}
              onSyncTapo={handleSyncTapo}
              onSaveIntegrations={handleSaveIntegrations}
              onLoadAlexaDevices={handleLoadAlexaDevices}
              onLoadAlexaStatus={handleLoadAlexaStatus}
              onStartAlexaLogin={handleStartAlexaLogin}
              onAlexaCommand={handleAlexaCommand}
              onLoadAlexaSmarthome={handleLoadAlexaSmarthome}
              onDiscoverAlexaSmarthome={handleDiscoverAlexaSmarthome}
              onControlAlexaSmarthome={handleControlAlexaSmarthome}
              onSyncDeviceGroups={handleSyncDeviceGroups}
              onControlDeviceGroup={handleControlDeviceGroup}
              onCreateDeviceGroup={handleCreateDeviceGroup}
              onUpdateDeviceGroup={handleUpdateDeviceGroup}
              onDeleteDeviceGroup={handleDeleteDeviceGroup}
              onSyncRoutines={handleSyncRoutines}
              onRunRoutine={handleRunRoutine}
              onDisconnectAlexa={handleDisconnectAlexa}
              onLoadGigaHubWifiTraffic={handleLoadGigaHubWifiTraffic}
              onOpenSmartActions={() => setActiveTab('smart')}
              discovery={discovery}
              onDiscoveryScan={handleDiscoveryScan}
              onDiscoveryRefresh={handleDiscoveryRefresh}
              onAddDiscovered={handleAddDiscovered}
              onDismissDiscovered={handleDismissDiscovered}
              onRestoreDiscovered={handleRestoreDiscovered}
              onDeleteDiscovered={handleDeleteDiscovered}
              onClearDiscovered={handleClearDiscovered}
              onToggleAutoScan={handleToggleAutoScan}
            />
          )}
          {activeTab === 'smart' && (
            <SmartActionsView
              smartActions={smartActions}
              logs={smartActionLogs}
              devices={devices}
              deviceGroups={deviceGroups}
              routines={routines}
              integrations={integrations}
              onCreate={handleCreateSmartAction}
              onUpdate={handleUpdateSmartAction}
              onDelete={handleDeleteSmartAction}
              onRun={handleRunSmartAction}
              onSyncOne={handleSyncSmartAction}
              onSyncAll={handleSyncAllSmartActions}
              onLoadLogs={handleLoadSmartActionLogs}
            />
          )}
          {activeTab === 'cameras' && (
            <CamerasView
              token={token}
              isAdmin={user.role === 'admin'}
              devices={devices}
              integrations={integrations}
              onUpdateDevice={async (id, patch) => {
                await handleUpdateDevice(id, patch);
              }}
              onCreateDevice={async (payload) => {
                await handleCreateDevice(payload);
              }}
              onDeleteDevice={handleDeleteDevice}
              onBulkDeleteDevices={handleBulkDeleteDevices}
              onScanNetwork={handleScanNetwork}
              onSyncTapo={handleSyncTapo}
              onSaveIntegrations={handleSaveIntegrations}
            />
          )}
          {activeTab === 'firmware' && (
            <FirmwareUpdatesView
              token={token}
              isAdmin={user.role === 'admin'}
              devicesCount={devices.length}
              liveScan={firmwareScan}
              onScanUpdated={setFirmwareScan}
              onOpenDomotics={() => setActiveTab('domotics')}
            />
          )}
          {activeTab === 'streaming' && (
            <StreamingView
              token={token}
              isAdmin={user.role === 'admin'}
              mediaItems={mediaItems}
              playback={playback}
              onSyncPlayback={handleSyncPlayback}
              onMediaRefresh={() => loadMedia(token)}
            />
          )}
          {activeTab === 'containers' && (
            <ContainerView
              token={token}
              currentUser={user}
              containers={containers}
              tailscaleBaseUrl={tailscaleUrl}
              onRefreshContainers={() => loadContainers(token)}
            />
          )}
          {activeTab === 'tailscale' && (
            <TailscaleView
              token={token}
              currentUser={user}
              onOpenUsers={() => setActiveTab('users')}
              onConfigUpdated={(cfg) => {
                setTailscaleConfig(cfg);
                setTailscaleUrl(`https://${cfg.tailnetHostname}${cfg.funnelPort === 443 ? '' : `:${cfg.funnelPort}`}`);
              }}
            />
          )}
          {activeTab === 'google' && (
            <GoogleSyncView
              authReady={googleSync.authReady}
              googleUser={googleSync.googleUser}
              status={googleSync.status}
              autoSync={googleSync.autoSync}
              lastSyncedAt={googleSync.lastSyncedAt}
              lastActionSummary={googleSync.lastActionSummary}
              error={googleSync.error}
              counts={googleSync.counts}
              localDeviceCount={devices.length}
              localGroupCount={deviceGroups.filter((g) => !g.id.startsWith('room:')).length}
              onSignIn={googleSync.signIn}
              onSignOut={googleSync.signOut}
              onToggleAutoSync={googleSync.toggleAutoSync}
              onPushAll={googleSync.pushAllLocal}
              onPullAll={googleSync.pullAllRemote}
              onMerge={googleSync.mergeSync}
            />
          )}
          {activeTab === 'users' && (
            <UsersView
              token={token}
              currentUser={user}
              connectedClients={connectedClients}
              onCurrentUserUpdated={(updatedUser) => {
                setUser(updatedUser);
                const stored = readStoredSession();
                if (token) {
                  saveStoredSession({
                    token,
                    user: updatedUser,
                    remembered: stored ? stored.remembered !== false : true,
                  });
                }
              }}
            />
          )}
          {activeTab === 'phone' && (
            <PhoneView
              token={token}
              messages={phoneMessages}
              notifications={phoneNotifications}
              apps={phoneApps}
              relayConnected={phoneRelayConnected}
              sendResult={phoneSendResult}
              appLaunchResult={phoneAppLaunchResult}
              onRelayStatus={setPhoneRelayConnected}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (56px / 48px in Minimalist Mode) */}
      <nav
        aria-label="Navigation mobile"
        className={`lg:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-5 border-t border-slate-200 bg-white/90 backdrop-blur-2xl dark:border-white/[0.07] dark:bg-[#0b1220]/90 ${
          minimalTaskbar ? 'h-12' : 'h-16'
        }`}
      >
        {(
          ['home', 'phone', 'domotics', 'cameras', 'containers'] as TabId[]
        ).map((tabId) => {
          const item = NAV_ITEMS.find((n) => n.id === tabId)!;
          const Icon = item.icon;
          const active = activeTab === tabId;
          return (
            <button
              key={tabId}
              type="button"
              title={item.label}
              aria-label={item.label}
              onClick={() => setActiveTab(tabId)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition ${
                active
                  ? 'text-sky-700 dark:text-cyan-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              {!minimalTaskbar && <span className="truncate max-w-[64px]">{item.shortLabel}</span>}
            </button>
          );
        })}
      </nav>

      {/* Mobile Full Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex bg-slate-950/70 backdrop-blur-sm">
          <div className="flex h-full w-72 max-w-[82vw] flex-col justify-between border-r border-white/10 bg-white p-5 shadow-2xl dark:bg-[#0b1220]">
            <div>
              <div className="flex items-center justify-between border-b border-slate-200 pb-4 dark:border-white/[0.07]">
                <span className="flex items-center gap-2.5 text-lg font-bold font-display">
                  <img
                    src="/assets/aistudio/image_21c3759d_b0f78f72.jpg"
                    alt="SysNest"
                    className="h-7 w-7 rounded-lg object-cover"
                  />
                  SysNest
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-slate-500"
                  aria-label="Fermer le menu"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="space-y-1 py-4">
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
                      className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-medium ${
                        active
                          ? 'bg-gradient-to-r from-sky-500/15 to-violet-500/10 text-sky-800 dark:text-white'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 border-t border-slate-200 pt-4 text-xs dark:border-white/[0.07]">
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span>{user.username} ({platform})</span>
                <span>{wsStatus === 'connected' ? 'Connecté' : 'Hors ligne'}</span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMinimalTaskbar((v) => !v)}
                  className="py-2 px-3 bg-slate-100 dark:bg-slate-800 rounded-lg font-medium"
                >
                  {minimalTaskbar ? 'Barre complète' : 'Minimaliste'}
                </button>
                <button
                  type="button"
                  onClick={() => setDarkMode((d) => !d)}
                  className="flex-1 py-2 px-3 bg-slate-100 dark:bg-slate-800 rounded-lg font-medium"
                >
                  {darkMode ? 'Mode Clair' : 'Mode Sombre'}
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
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

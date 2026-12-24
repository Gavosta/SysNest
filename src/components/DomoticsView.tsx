import React, { useEffect, useMemo, useState } from 'react';
import {
  Power,
  Lightbulb,
  Plug,
  Router,
  Speaker,
  Plus,
  Trash2,
  X,
  Radio,
  Radar,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Palette,
  Layers,
  Pencil,
  FolderPlus,
  Camera,
  Copy,
  Check,
  Wifi,
  Clock,
  Search,
} from 'lucide-react';
import { SelectionBar } from './SelectionBar';
import { PasswordInput } from './PasswordInput';
import {
  WifiDiscoveryPanel,
  matchesCategoryFilter,
  type CategoryFilter,
  type DiscoveryScanResult,
} from './WifiDiscoveryPanel';
import type {
  AlexaRemoteCommand,
  AlexaRemoteDevice,
  AlexaRemoteStatus,
  AlexaRoutine,
  AlexaSmarthomeDevice,
  DeviceBrand,
  DeviceCategory,
  DeviceGroupSummary,
  DeviceSource,
  DiscoveryState,
  GroupSyncConfig,
  GroupSyncResult,
  HomeDevice,
  IntegrationsStatus,
  NetworkScanSummary,
  WifiTrafficSummary,
} from '../types';

interface DomoticsViewProps {
  devices: HomeDevice[];
  deviceGroups: DeviceGroupSummary[];
  routines: AlexaRoutine[];
  integrations: IntegrationsStatus | null;
  onUpdateDevice: (id: number, patch: Partial<HomeDevice & { authPass?: string }>) => Promise<HomeDevice | undefined>;
  onCreateDevice: (payload: {
    name: string;
    brand: DeviceBrand;
    category: DeviceCategory;
    room: string;
    ipAddress: string;
    macAddress: string;
    wifiBand: string;
    model?: string;
    streamUrl?: string;
    snapshotUrl?: string;
    authUser?: string;
    authPass?: string;
    groups?: string[];
  }) => Promise<HomeDevice>;
  onDeleteDevice: (id: number) => Promise<void>;
  onBulkDeleteDevices: (ids: number[]) => Promise<void>;
  onScanNetwork: () => Promise<NetworkScanSummary>;
  onSyncTapo: (email: string, password: string) => Promise<{
    ok: boolean;
    syncedCount: number;
    addedCount: number;
    updatedCount: number;
    tapoFound: number;
    camerasFound: number;
  }>;
  onSaveIntegrations: (payload: {
    tapoEmail?: string;
    tapoPassword?: string;
    clearTapo?: boolean;
    cameraDefaultUser?: string;
    cameraDefaultPass?: string;
    gigaHubHost?: string;
    gigaHubUsername?: string;
    gigaHubPassword?: string;
    clearGigaHub?: boolean;
  }) => Promise<void>;
  onLoadAlexaDevices: () => Promise<AlexaRemoteDevice[]>;
  onLoadAlexaStatus: () => Promise<AlexaRemoteStatus>;
  onStartAlexaLogin: (amazonPage: string) => Promise<{ loginUrl: string }>;
  onAlexaCommand: (serialNumber: string, command: AlexaRemoteCommand, value?: number) => Promise<void>;
  onLoadAlexaSmarthome: () => Promise<AlexaSmarthomeDevice[]>;
  onDiscoverAlexaSmarthome: () => Promise<{
    devices: AlexaSmarthomeDevice[];
    addedCount: number;
    updatedCount: number;
  }>;
  onControlAlexaSmarthome: (
    entityId: string,
    patch: {
      isOn?: boolean;
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      hue?: number;
      saturation?: number;
    }
  ) => Promise<void>;
  onSyncDeviceGroups: () => Promise<{
    ok: boolean;
    groups: DeviceGroupSummary[];
    syncedEcosystems: string[];
    tapoCount: number;
    alexaCount: number;
    alexaGroupsCount: number;
    haGroupsCount: number;
    notes: string[];
  }>;
  onControlDeviceGroup: (
    groupId: string,
    patch: {
      isOn?: boolean;
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      hue?: number;
      saturation?: number;
    }
  ) => Promise<{
    ok: boolean;
    controlledCount: number;
    failedCount: number;
    errors: string[];
    groups: DeviceGroupSummary[];
  }>;
  onCreateDeviceGroup: (payload: {
    name: string;
    memberIds: number[];
    syncEcosystems?: boolean;
    syncConfig?: GroupSyncConfig;
    applyNow?: boolean;
  }) => Promise<{
    group: DeviceGroupSummary | null;
    groups: DeviceGroupSummary[];
    syncResults: GroupSyncResult[];
  }>;
  onUpdateDeviceGroup: (
    groupId: string,
    payload: {
      name?: string;
      memberIds?: number[];
      addMemberIds?: number[];
      removeMemberIds?: number[];
      syncConfig?: GroupSyncConfig;
      applyNow?: boolean;
    }
  ) => Promise<{
    group: DeviceGroupSummary | null;
    groups: DeviceGroupSummary[];
    syncResults: GroupSyncResult[];
  }>;
  onDeleteDeviceGroup: (groupId: string) => Promise<{
    ok: boolean;
    groups: DeviceGroupSummary[];
    syncResults: GroupSyncResult[];
  }>;
  onSyncRoutines: () => Promise<{ syncedCount: number; routines: AlexaRoutine[] }>;
  onRunRoutine: (id: number) => Promise<void>;
  onDisconnectAlexa: () => Promise<void>;
  onLoadGigaHubWifiTraffic: () => Promise<WifiTrafficSummary>;
  onOpenSmartActions?: () => void;
  discovery?: DiscoveryState | null;
  onDiscoveryScan?: (includeIgnored?: boolean) => Promise<DiscoveryScanResult>;
  onDiscoveryRefresh?: (includeIgnored: boolean) => Promise<DiscoveryState>;
  onAddDiscovered?: (
    id: number,
    payload: {
      name?: string;
      brand?: DeviceBrand;
      category?: DeviceCategory;
      room?: string;
      model?: string;
    }
  ) => Promise<HomeDevice>;
  onDismissDiscovered?: (id: number, includeIgnored: boolean) => Promise<DiscoveryState>;
  onRestoreDiscovered?: (id: number) => Promise<DiscoveryState>;
  onDeleteDiscovered?: (id: number, includeIgnored: boolean) => Promise<DiscoveryState>;
  onClearDiscovered?: (
    scope: 'ignored' | 'pending' | 'all',
    options?: { category?: CategoryFilter; includeIgnored?: boolean }
  ) => Promise<DiscoveryState>;
  onToggleAutoScan?: (enabled: boolean) => Promise<DiscoveryState>;
}

type FilterTab = 'all' | 'tapo' | 'network' | 'ips' | 'alexa';

function compareIpv4(a: string, b: string): number {
  const partsA = a.split('.').map((p) => Number.parseInt(p, 10));
  const partsB = b.split('.').map((p) => Number.parseInt(p, 10));
  const validA = partsA.length === 4 && partsA.every((n) => Number.isFinite(n));
  const validB = partsB.length === 4 && partsB.every((n) => Number.isFinite(n));
  if (validA && validB) {
    for (let i = 0; i < 4; i++) {
      if (partsA[i] !== partsB[i]) return partsA[i] - partsB[i];
    }
    return 0;
  }
  if (validA) return -1;
  if (validB) return 1;
  return a.localeCompare(b, 'fr');
}

const COLOR_SWATCHES: Array<{ hex: string; label: string }> = [
  { hex: '#ef4444', label: 'Rouge' },
  { hex: '#f97316', label: 'Orange' },
  { hex: '#eab308', label: 'Jaune' },
  { hex: '#22c55e', label: 'Vert' },
  { hex: '#06b6d4', label: 'Cyan' },
  { hex: '#3b82f6', label: 'Bleu' },
  { hex: '#a855f7', label: 'Violet' },
  { hex: '#ec4899', label: 'Rose' },
];

const WHITE_TEMP_PRESETS: Array<{ temp: number; label: string }> = [
  { temp: 2700, label: 'Chaud' },
  { temp: 4000, label: 'Neutre' },
  { temp: 6500, label: 'Froid' },
];

const CATEGORY_SECTION_META: Record<
  Exclude<CategoryFilter, 'all'>,
  { title: string; subtitle: string; empty: string }
> = {
  bulb: {
    title: 'Lumières',
    subtitle: 'Ampoules et éclairages connectés',
    empty: 'Aucune lumière trouvée.',
  },
  plug: {
    title: 'Prises',
    subtitle: 'Prises et interrupteurs connectés',
    empty: 'Aucune prise trouvée.',
  },
  sensor: {
    title: 'Capteurs',
    subtitle: 'Capteurs connectés',
    empty: 'Aucun capteur trouvé.',
  },
  camera: {
    title: 'Caméras',
    subtitle: 'Caméras connectées',
    empty: 'Aucune caméra trouvée.',
  },
  other: {
    title: 'Autres Wi-Fi',
    subtitle: 'Routeurs, enceintes Echo et clients Wi-Fi',
    empty: 'Aucun autre appareil Wi-Fi trouvé.',
  },
};

function formatSourceLabel(source: DeviceSource, model: string, brand?: DeviceBrand): string {
  const base =
    brand === 'alexa'
      ? 'Amazon Alexa Smart Home'
      : source === 'tapo_cloud'
      ? 'Tapo Cloud + LAN'
      : source === 'kasa_lan'
      ? 'TP-Link Kasa LAN'
      : source === 'onvif'
      ? 'ONVIF Wi-Fi'
      : source === 'lan_scan'
      ? 'Scan Wi-Fi Local'
      : 'Synchronisé / Manuel';
  return model ? `${base} · ${model}` : base;
}

function formatMbps(value: number | null): string {
  return value === null
    ? '—'
    : `${new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 2 }).format(value)} Mbps`;
}

export const DomoticsView: React.FC<DomoticsViewProps> = ({
  devices,
  deviceGroups,
  routines,
  integrations,
  onUpdateDevice,
  onCreateDevice,
  onDeleteDevice,
  onBulkDeleteDevices,
  onScanNetwork,
  onSyncTapo,
  onSaveIntegrations,
  onLoadAlexaDevices,
  onLoadAlexaStatus,
  onStartAlexaLogin,
  onAlexaCommand,
  onLoadAlexaSmarthome,
  onDiscoverAlexaSmarthome,
  onControlAlexaSmarthome,
  onSyncDeviceGroups,
  onControlDeviceGroup,
  onCreateDeviceGroup,
  onUpdateDeviceGroup,
  onDeleteDeviceGroup,
  onSyncRoutines,
  onRunRoutine,
  onDisconnectAlexa,
  onLoadGigaHubWifiTraffic,
  onOpenSmartActions,
  discovery = null,
  onDiscoveryScan,
  onDiscoveryRefresh,
  onAddDiscovered,
  onDismissDiscovered,
  onRestoreDiscovered,
  onDeleteDiscovered,
  onClearDiscovered,
  onToggleAutoScan,
}) => {
  const [filter, setFilter] = useState<FilterTab>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTapoModal, setShowTapoModal] = useState(false);
  const [editingDeviceId, setEditingDeviceId] = useState<number | null>(null);
  const [editingDeviceName, setEditingDeviceName] = useState('');
  const [renameError, setRenameError] = useState('');
  const [editingDescId, setEditingDescId] = useState<number | null>(null);
  const [editingDescValue, setEditingDescValue] = useState('');
  const [savingDescId, setSavingDescId] = useState<number | null>(null);
  const [copiedIpId, setCopiedIpId] = useState<number | null>(null);
  const [ipSortBy, setIpSortBy] = useState<'ip' | 'name' | 'description'>('ip');

  // Discovery & Tapo sync state
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<NetworkScanSummary | null>(null);
  const [syncMessage, setSyncMessage] = useState<{ type: 'ok' | 'warning' | 'error'; text: string } | null>(null);
  const [syncingGroups, setSyncingGroups] = useState(false);
  const [controllingGroupId, setControllingGroupId] = useState<string | null>(null);
  const [groupBrightnessDrafts, setGroupBrightnessDrafts] = useState<Record<string, number>>({});
  const [groupTempDrafts, setGroupTempDrafts] = useState<Record<string, number>>({});
  const [syncingRoutines, setSyncingRoutines] = useState(false);
  const [tapoEmail, setTapoEmail] = useState(integrations?.tapoEmail || '');
  const [tapoPassword, setTapoPassword] = useState('');
  const [camDefUser, setCamDefUser] = useState(integrations?.cameraDefaultUser || '');
  const [camDefPass, setCamDefPass] = useState('');
  const [syncingTapo, setSyncingTapo] = useState(false);
  const [controllingDeviceId, setControllingDeviceId] = useState<number | null>(null);
  const [deletingDeviceIds, setDeletingDeviceIds] = useState<Record<number, boolean>>({});
  const [confirmingDisconnectTapo, setConfirmingDisconnectTapo] = useState(false);
  const [confirmingDisconnectAlexa, setConfirmingDisconnectAlexa] = useState(false);
  const [deviceErrors, setDeviceErrors] = useState<Record<number, string>>({});
  const [sliderDrafts, setSliderDrafts] = useState<Record<number, { brightness?: number; colorTemp?: number; colorHex?: string }>>({});
  const [alexaAmazonPage, setAlexaAmazonPage] = useState('amazon.ca');
  const [alexaRemoteStatus, setAlexaRemoteStatus] = useState<AlexaRemoteStatus | null>(null);
  const [alexaRemoteDevices, setAlexaRemoteDevices] = useState<AlexaRemoteDevice[]>([]);
  const [alexaSmarthomeDevices, setAlexaSmarthomeDevices] = useState<AlexaSmarthomeDevice[]>([]);
  const [alexaCommandError, setAlexaCommandError] = useState('');
  const [alexaCommandMessage, setAlexaCommandMessage] = useState('');
  const [alexaCommandInFlight, setAlexaCommandInFlight] = useState('');
  const [alexaDiscovering, setAlexaDiscovering] = useState(false);
  const [alexaLoading, setAlexaLoading] = useState(false);
  const [alexaVolumeValues, setAlexaVolumeValues] = useState<Record<string, number>>({});
  const [alexaBrightnessDrafts, setAlexaBrightnessDrafts] = useState<Record<string, number>>({});
  const [alexaColorTempDrafts, setAlexaColorTempDrafts] = useState<Record<string, number>>({});
  const [alexaColorDrafts, setAlexaColorDrafts] = useState<Record<string, string>>({});
  const [alexaLoginUrl, setAlexaLoginUrl] = useState('');
  const [runningRoutineId, setRunningRoutineId] = useState<number | null>(null);
  const [gigaHubHost, setGigaHubHost] = useState(integrations?.gigaHubHost || '192.168.2.1');
  const [gigaHubUsername, setGigaHubUsername] = useState(integrations?.gigaHubUsername || 'admin');
  const [gigaHubPassword, setGigaHubPassword] = useState('');
  const [savingGigaHub, setSavingGigaHub] = useState(false);
  const [wifiTraffic, setWifiTraffic] = useState<WifiTrafficSummary | null>(null);
  const [loadingWifiTraffic, setLoadingWifiTraffic] = useState(false);
  const [wifiTrafficError, setWifiTrafficError] = useState('');

  // Add Device form state
  const [newName, setNewName] = useState('');
  const [newBrand, setNewBrand] = useState<DeviceBrand>('tapo');
  const [newCategory, setNewCategory] = useState<DeviceCategory>('bulb');
  const [newRoom, setNewRoom] = useState('Salon');
  const [newIp, setNewIp] = useState('');
  const [newMac, setNewMac] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newBand, setNewBand] = useState('2.4 GHz');
  const [newStreamUrl, setNewStreamUrl] = useState('');
  const [newSnapshotUrl, setNewSnapshotUrl] = useState('');
  const [newAuthUser, setNewAuthUser] = useState('');
  const [newAuthPass, setNewAuthPass] = useState('');
  const [newGroups, setNewGroups] = useState<string[]>([]);
  const [addingDevice, setAddingDevice] = useState(false);
  const [addDeviceError, setAddDeviceError] = useState('');

  // Edit Device Modal state
  const [editModalDevice, setEditModalDevice] = useState<HomeDevice | null>(null);
  const [editName, setEditName] = useState('');
  const [editBrand, setEditBrand] = useState<DeviceBrand>('tapo');
  const [editCategory, setEditCategory] = useState<DeviceCategory>('bulb');
  const [editRoom, setEditRoom] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editIp, setEditIp] = useState('');
  const [editMac, setEditMac] = useState('');
  const [editBand, setEditBand] = useState('2.4 GHz');
  const [editDescription, setEditDescription] = useState('');
  const [editStreamUrl, setEditStreamUrl] = useState('');
  const [editSnapshotUrl, setEditSnapshotUrl] = useState('');
  const [editAuthUser, setEditAuthUser] = useState('');
  const [editAuthPass, setEditAuthPass] = useState('');
  const [editGroups, setEditGroups] = useState<string[]>([]);
  const [savingEditDevice, setSavingEditDevice] = useState(false);
  const [editDeviceError, setEditDeviceError] = useState('');

  // Group CRUD Modal state
  const [groupModalMode, setGroupModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingGroup, setEditingGroup] = useState<DeviceGroupSummary | null>(null);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState<number[]>([]);
  const [groupDeviceSearch, setGroupDeviceSearch] = useState('');
  const [groupDeviceCatFilter, setGroupDeviceCatFilter] = useState<'all' | 'bulb' | 'plug' | 'sensor' | 'camera'>('all');
  const [groupSyncCloud, setGroupSyncCloud] = useState(true);
  const [groupSyncBrightnessEnabled, setGroupSyncBrightnessEnabled] = useState(false);
  const [groupSyncBrightness, setGroupSyncBrightness] = useState(80);
  const [groupSyncColorMode, setGroupSyncColorMode] = useState<'none' | 'temp' | 'color'>('none');
  const [groupSyncColorTemp, setGroupSyncColorTemp] = useState(4000);
  const [groupSyncColorHex, setGroupSyncColorHex] = useState('#3b82f6');
  const [groupScheduleEnabled, setGroupScheduleEnabled] = useState(false);
  const [groupOnTime, setGroupOnTime] = useState('18:00');
  const [groupOffTime, setGroupOffTime] = useState('23:00');
  const [groupScheduleDays, setGroupScheduleDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [groupApplyNow, setGroupApplyNow] = useState(true);
  const [savingGroup, setSavingGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [groupModalError, setGroupModalError] = useState('');
  const [assignGroupId, setAssignGroupId] = useState('');
  const [assigningSelection, setAssigningSelection] = useState(false);

  useEffect(() => {
    const valid = new Set(devices.map((d) => d.id));
    setSelectedDeviceIds((prev) => prev.filter((id) => valid.has(id)));
  }, [devices]);

  useEffect(() => {
    if (integrations?.gigaHubHost) setGigaHubHost(integrations.gigaHubHost);
    if (integrations?.gigaHubUsername) setGigaHubUsername(integrations.gigaHubUsername);
  }, [integrations?.gigaHubHost, integrations?.gigaHubUsername]);

  useEffect(() => {
    if (!integrations?.hasGigaHubPassword) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = async () => {
      setLoadingWifiTraffic(true);
      setWifiTrafficError('');
      try {
        const summary = await onLoadGigaHubWifiTraffic();
        if (active) setWifiTraffic(summary);
      } catch (err) {
        if (active) setWifiTrafficError(err instanceof Error ? err.message : 'Impossible de charger le trafic Wi-Fi.');
      } finally {
        if (active) {
          setLoadingWifiTraffic(false);
          timer = setTimeout(() => void refresh(), 300_000);
        }
      }
    };
    void refresh();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [integrations?.hasGigaHubPassword, onLoadGigaHubWifiTraffic]);

  const refreshAlexa = async () => {
    setAlexaLoading(true);
    setAlexaCommandError('');
    try {
      const status = await onLoadAlexaStatus();
      setAlexaRemoteStatus(status);
      setAlexaAmazonPage(status.amazonPage);
      setAlexaLoginUrl(status.loginUrl || '');
      if (status.configured) {
        const [echoDevices, smartDevices] = await Promise.all([
          onLoadAlexaDevices(),
          onLoadAlexaSmarthome().catch(() => [] as AlexaSmarthomeDevice[]),
        ]);
        setAlexaRemoteDevices(echoDevices);
        setAlexaSmarthomeDevices(smartDevices);
      } else {
        setAlexaRemoteDevices([]);
        setAlexaSmarthomeDevices([]);
      }
      if (status.error) setAlexaCommandError(status.error);
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible de charger les appareils Alexa.');
    } finally {
      setAlexaLoading(false);
    }
  };

  useEffect(() => {
    if (filter !== 'all' && filter !== 'alexa') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (!active) return;
      let delay = 30_000;
      try {
        const status = await onLoadAlexaStatus();
        if (!active) return;
        setAlexaRemoteStatus(status);
        setAlexaAmazonPage(status.amazonPage);
        setAlexaLoginUrl(status.loginUrl || '');
        if (status.loginState === 'waiting' || (status.configured && !status.connected)) delay = 2500;
        if (status.configured) {
          const [remoteDevices, smartDevices] = await Promise.all([
            onLoadAlexaDevices(),
            onLoadAlexaSmarthome().catch(() => [] as AlexaSmarthomeDevice[]),
          ]);
          if (!active) return;
          setAlexaRemoteDevices(remoteDevices);
          setAlexaSmarthomeDevices(smartDevices);
        } else {
          setAlexaRemoteDevices([]);
          setAlexaSmarthomeDevices([]);
        }
        if (status.error) setAlexaCommandError(status.error);
      } catch (error) {
        if (active) setAlexaCommandError(error instanceof Error ? error.message : 'État Alexa indisponible.');
      }
      if (active) {
        timer = setTimeout(() => void poll(), delay);
      }
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [filter, onLoadAlexaDevices, onLoadAlexaSmarthome, onLoadAlexaStatus, alexaRemoteStatus?.loginState]);

  const activeGroup = useMemo(
    () => deviceGroups.find((g) => g.id === selectedGroupId) ?? null,
    [deviceGroups, selectedGroupId]
  );

  const isCategoryFiltered = categoryFilter !== 'all';

  const query = search.trim().toLowerCase();
  const queryTokens = useMemo(() => query.split(/\s+/).filter(Boolean), [query]);
  const brandSearchLabel = (brand: DeviceBrand): string => {
    switch (brand) {
      case 'tapo':
        return 'tapo tp-link tplink';
      case 'tplink':
        return 'tp-link tplink kasa';
      case 'alexa':
        return 'alexa amazon echo';
      case 'camera':
        return 'caméra camera ip rtsp onvif';
      default:
        return 'wi-fi wifi client réseau reseau';
    }
  };
  const categorySearchLabel = (cat: DeviceCategory): string => {
    switch (cat) {
      case 'bulb':
        return 'lumière lumiere ampoule bulb';
      case 'plug':
        return 'prise plug';
      case 'sensor':
        return 'capteur sensor';
      case 'camera':
        return 'caméra camera';
      case 'echo':
        return 'echo enceinte speaker alexa';
      case 'router':
        return 'routeur router';
      default:
        return 'client wi-fi wifi';
    }
  };

  const matchesSearch = (d: HomeDevice) => {
    if (!isCategoryFiltered && activeGroup && !activeGroup.deviceIds.includes(d.id) && d.room !== activeGroup.name && !d.groups.includes(activeGroup.name)) {
      return false;
    }
    if (queryTokens.length === 0) return true;
    const haystack = [
      d.name,
      d.brand,
      brandSearchLabel(d.brand),
      d.category,
      categorySearchLabel(d.category),
      d.room,
      ...d.groups,
      d.ipAddress,
      d.macAddress,
      d.model,
      d.description || '',
      d.wifiBand || '',
      d.source || '',
      d.status === 'online' ? 'online en ligne actif' : d.status === 'offline' ? 'offline hors ligne' : 'standby veille',
      d.isOn ? 'allumé allume on' : 'éteint eteint off',
    ]
      .join(' ')
      .toLowerCase();
    return queryTokens.every((token) => haystack.includes(token));
  };

  const tapoDevices = devices.filter(
    (d) =>
      (d.brand === 'tapo' ||
        ((d.brand === 'tplink' || d.brand === 'alexa') &&
          (d.category === 'plug' || d.category === 'bulb' || d.category === 'sensor'))) &&
      matchesSearch(d)
  );
  const categoryDevices = devices.filter(
    (d) => matchesCategoryFilter(d.category, categoryFilter) && matchesSearch(d)
  );
  const displayedAccessories = isCategoryFiltered ? categoryDevices : tapoDevices;
  const networkDevices = devices.filter(
    (d) =>
      (d.brand === 'tplink' ||
        d.brand === 'wifi_client' ||
        d.brand === 'tapo' ||
        d.brand === 'alexa' ||
        d.brand === 'camera') &&
      matchesSearch(d)
  );
  const wifiIpDevices = useMemo(() => {
    const list = [...networkDevices];
    list.sort((a, b) => {
      if (ipSortBy === 'name') return a.name.localeCompare(b.name, 'fr');
      if (ipSortBy === 'description') {
        const descA = (a.description || '').trim();
        const descB = (b.description || '').trim();
        if (!descA && descB) return 1;
        if (descA && !descB) return -1;
        return descA.localeCompare(descB, 'fr') || compareIpv4(a.ipAddress, b.ipAddress);
      }
      return compareIpv4(a.ipAddress, b.ipAddress) || a.name.localeCompare(b.name, 'fr');
    });
    return list;
  }, [networkDevices, ipSortBy]);
  const alexaDevices = devices.filter((d) => d.brand === 'alexa' && matchesSearch(d));

  const visibleSelectableIds = useMemo(() => {
    if (isCategoryFiltered) {
      return categoryDevices.map((d) => d.id);
    }
    const ids = new Set<number>();
    if (filter === 'all' || filter === 'tapo') {
      tapoDevices.forEach((d) => ids.add(d.id));
    }
    if (filter === 'all' || filter === 'alexa') {
      alexaDevices.forEach((d) => ids.add(d.id));
    }
    if (filter === 'all' || filter === 'network' || filter === 'ips') {
      networkDevices.forEach((d) => ids.add(d.id));
    }
    return Array.from(ids);
  }, [isCategoryFiltered, categoryDevices, filter, tapoDevices, alexaDevices, networkDevices]);

  function toggleDeviceSelected(id: number) {
    setSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleRunScan() {
    setScanning(true);
    setSyncMessage(null);
    try {
      const summary = await onScanNetwork();
      setScanResult(summary);
      if (summary.discoveredCount > 0) {
        setSyncMessage({
          type: 'ok',
          text: `${summary.discoveredCount} appareil(s) détecté(s) sur le Wi-Fi local (${summary.tapoCount} Tapo, ${summary.cameraCount} caméras, ${summary.tplinkCount} TP-Link).`,
        });
      } else if (summary.isCloudSandbox) {
        setSyncMessage({
          type: 'error',
          text: 'Hôte Cloud distant détecté : ce serveur ne se trouve pas sur votre Wi-Fi local. Connectez votre compte TP-Link Tapo ou lancez SysNest sur votre PC Windows.',
        });
      } else {
        setSyncMessage({
          type: 'error',
          text: `Aucun appareil trouvé sur ${summary.scannedSubnets.join(', ') || 'le réseau'}. Utilisez la synchronisation Compte TP-Link Tapo ou vérifiez le pare-feu Windows.`,
        });
      }
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors du scan réseau.',
      });
    } finally {
      setScanning(false);
    }
  }

  async function handleTapoSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSyncingTapo(true);
    setSyncMessage(null);
    try {
      if (camDefUser.trim() || camDefPass) {
        await onSaveIntegrations({
          cameraDefaultUser: camDefUser.trim(),
          cameraDefaultPass: camDefPass,
        });
      }
      const res = await onSyncTapo(tapoEmail.trim(), tapoPassword);
      setSyncMessage({
        type: 'ok',
        text: `Compte TP-Link Tapo synchronisé : ${res.syncedCount} appareil(s) importé(s) (${res.tapoFound} prises/ampoules/capteurs, ${res.camerasFound} caméras).`,
      });
      setShowTapoModal(false);
      setTapoPassword('');
      setCamDefPass('');
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Échec de synchronisation Tapo.',
      });
    } finally {
      setSyncingTapo(false);
    }
  }

  async function handleDisconnectTapo() {
    setSyncingTapo(true);
    setSyncMessage(null);
    try {
      await onSaveIntegrations({ clearTapo: true });
      setTapoEmail('');
      setTapoPassword('');
      setConfirmingDisconnectTapo(false);
      setShowTapoModal(false);
      setSyncMessage({
        type: 'ok',
        text: 'Compte TP-Link Tapo déconnecté.',
      });
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible de déconnecter Tapo.',
      });
    } finally {
      setSyncingTapo(false);
    }
  }

  async function handleDeleteSingleDevice(dev: HomeDevice) {
    setDeletingDeviceIds((prev) => ({ ...prev, [dev.id]: true }));
    setDeviceErrors((prev) => {
      const next = { ...prev };
      delete next[dev.id];
      return next;
    });
    setSyncMessage(null);
    try {
      await onDeleteDevice(dev.id);
      setSelectedDeviceIds((prev) => prev.filter((id) => id !== dev.id));
      setSyncMessage({ type: 'ok', text: `Appareil « ${dev.name} » supprimé.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Impossible de supprimer « ${dev.name} ».`;
      setDeviceErrors((prev) => ({ ...prev, [dev.id]: msg }));
      setSyncMessage({ type: 'error', text: msg });
    } finally {
      setDeletingDeviceIds((prev) => {
        const next = { ...prev };
        delete next[dev.id];
        return next;
      });
    }
  }

  async function handleAlexaLogin() {
    setAlexaLoading(true);
    setAlexaCommandError('');
    try {
      const { loginUrl } = await onStartAlexaLogin(alexaAmazonPage);
      setAlexaLoginUrl(loginUrl);
      setAlexaRemoteStatus({
        configured: false,
        connected: false,
        loginState: 'waiting',
        loginUrl,
        error: '',
        amazonPage: alexaAmazonPage,
      });
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible de démarrer la connexion Amazon.');
    } finally {
      setAlexaLoading(false);
    }
  }

  async function handleAlexaRemoteCommand(
    serialNumber: string,
    command: AlexaRemoteCommand,
    value?: number
  ) {
    const commandKey = `${serialNumber}:${command}`;
    setAlexaCommandInFlight(commandKey);
    setAlexaCommandError('');
    setAlexaCommandMessage('');
    try {
      await onAlexaCommand(serialNumber, command, value);
      setAlexaCommandMessage(
        command === 'volume'
          ? `Volume réglé à ${value} %.`
          : `Commande « ${{ play: 'Lecture', pause: 'Pause', previous: 'Précédent', next: 'Suivant' }[command]} » envoyée à Alexa.`
      );
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'La commande Alexa a échoué.');
    } finally {
      setAlexaCommandInFlight('');
    }
  }

  async function handleDiscoverAlexaSmarthome() {
    setAlexaDiscovering(true);
    setAlexaCommandError('');
    setAlexaCommandMessage('');
    try {
      const res = await onDiscoverAlexaSmarthome();
      setAlexaSmarthomeDevices(res.devices);
      setAlexaCommandMessage(
        `Découverte Alexa terminée : ${res.devices.length} appareil(s) Smart Home détecté(s) (${res.addedCount} ajouté(s), ${res.updatedCount} mis à jour).`
      );
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible de découvrir les appareils Alexa.');
    } finally {
      setAlexaDiscovering(false);
    }
  }

  async function handleControlAlexaSmarthome(
    device: AlexaSmarthomeDevice,
    patch: {
      isOn?: boolean;
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      hue?: number;
      saturation?: number;
    }
  ) {
    setAlexaCommandInFlight(`smarthome:${device.entityId}`);
    setAlexaCommandError('');
    setAlexaCommandMessage('');
    try {
      await onControlAlexaSmarthome(device.entityId, patch);
      setAlexaSmarthomeDevices((prev) =>
        prev.map((item) =>
          item.entityId === device.entityId
            ? {
                ...item,
                isOn:
                  typeof patch.isOn === 'boolean'
                    ? patch.isOn
                    : typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || Boolean(patch.colorHex)
                      ? true
                      : item.isOn,
                brightness: typeof patch.brightness === 'number' ? patch.brightness : item.brightness,
                colorTemp: typeof patch.colorTemp === 'number' ? patch.colorTemp : item.colorTemp,
                colorHex: typeof patch.colorHex === 'string' ? patch.colorHex : typeof patch.colorTemp === 'number' ? null : item.colorHex,
              }
            : item
        )
      );
      setAlexaCommandMessage(`${device.name} mis à jour via Alexa.`);
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : `Impossible de commander ${device.name}.`);
    } finally {
      setAlexaCommandInFlight('');
    }
  }

  async function handleSyncGroupsClick() {
    setSyncingGroups(true);
    setSyncMessage(null);
    try {
      const res = await onSyncDeviceGroups();
      if (res.notes.length > 0 && res.syncedEcosystems.length === 0) {
        setSyncMessage({ type: 'error', text: res.notes.join(' · ') });
      } else {
        const extra = res.notes.length > 0 ? ` (${res.notes.join(' · ')})` : '';
        setSyncMessage({
          type: 'ok',
          text: `Comptes et groupes synchronisés (${res.syncedEcosystems.join(', ') || 'Local'}) : ${res.groups.length} groupe(s) disponible(s).${extra}`,
        });
      }
      if (alexaRemoteStatus?.configured) {
        onLoadAlexaSmarthome().then(setAlexaSmarthomeDevices).catch(() => {});
      }
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erreur lors de la synchronisation des groupes.',
      });
    } finally {
      setSyncingGroups(false);
    }
  }

  async function handleGroupControlClick(
    group: DeviceGroupSummary,
    patch: { isOn?: boolean; brightness?: number; colorTemp?: number; colorHex?: string }
  ) {
    setControllingGroupId(group.id);
    setSyncMessage(null);
    try {
      const res = await onControlDeviceGroup(group.id, patch);
      const errCount = res.failedCount || res.errors.length;
      if (res.errors.length === 0) {
        setSyncMessage({
          type: 'ok',
          text: `Groupe « ${group.name} » mis à jour (${res.controlledCount} appareil(s)).`,
        });
      } else if (res.controlledCount > 0) {
        setSyncMessage({
          type: 'warning',
          text: `Groupe « ${group.name} » : ${res.controlledCount} mis à jour, ${errCount} en échec — ${res.errors.join(' · ')}`,
        });
      } else {
        setSyncMessage({
          type: 'error',
          text: `Groupe « ${group.name} » : échec (${errCount}) — ${res.errors.join(' · ')}`,
        });
      }
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : `Impossible de commander le groupe « ${group.name} ».`,
      });
    } finally {
      setControllingGroupId(null);
    }
  }

  async function handleSyncRoutinesClick() {
    setSyncingRoutines(true);
    setAlexaCommandError('');
    setAlexaCommandMessage('');
    try {
      const res = await onSyncRoutines();
      setAlexaCommandMessage(`${res.syncedCount} routine(s) synchronisée(s) depuis votre compte Alexa.`);
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible de synchroniser les routines Alexa.');
    } finally {
      setSyncingRoutines(false);
    }
  }

  async function handleRunRoutineClick(id: number, name: string) {
    setRunningRoutineId(id);
    setAlexaCommandError('');
    setAlexaCommandMessage('');
    try {
      await onRunRoutine(id);
      setAlexaCommandMessage(`Routine « ${name} » exécutée.`);
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible d’exécuter cette routine.');
    } finally {
      setRunningRoutineId(null);
    }
  }

  async function handleAlexaDisconnect() {
    setAlexaLoading(true);
    setAlexaCommandError('');
    try {
      await onDisconnectAlexa();
      setConfirmingDisconnectAlexa(false);
      setAlexaRemoteStatus(null);
      setAlexaRemoteDevices([]);
      setAlexaSmarthomeDevices([]);
      setAlexaLoginUrl('');
    } catch (error) {
      setAlexaCommandError(error instanceof Error ? error.message : 'Impossible de déconnecter Alexa.');
    } finally {
      setAlexaLoading(false);
    }
  }

  async function handleRefreshWifiTraffic() {
    setLoadingWifiTraffic(true);
    setWifiTrafficError('');
    try {
      setWifiTraffic(await onLoadGigaHubWifiTraffic());
    } catch (err) {
      setWifiTrafficError(err instanceof Error ? err.message : 'Impossible de charger le trafic Wi-Fi.');
    } finally {
      setLoadingWifiTraffic(false);
    }
  }

  async function handleSaveGigaHub(e: React.FormEvent) {
    e.preventDefault();
    setSavingGigaHub(true);
    setWifiTrafficError('');
    const alreadyConfigured = Boolean(integrations?.hasGigaHubPassword);
    try {
      await onSaveIntegrations({
        gigaHubHost: gigaHubHost.trim(),
        gigaHubUsername: gigaHubUsername.trim(),
        gigaHubPassword,
      });
      setGigaHubPassword('');
      if (alreadyConfigured) await handleRefreshWifiTraffic();
    } catch (err) {
      setWifiTrafficError(err instanceof Error ? err.message : 'Impossible de configurer le Bell Giga Hub.');
    } finally {
      setSavingGigaHub(false);
    }
  }

  async function handleDisconnectGigaHub() {
    setSavingGigaHub(true);
    setWifiTrafficError('');
    try {
      await onSaveIntegrations({ clearGigaHub: true });
      setWifiTraffic(null);
      setGigaHubPassword('');
    } catch (err) {
      setWifiTrafficError(err instanceof Error ? err.message : 'Impossible de déconnecter le Bell Giga Hub.');
    } finally {
      setSavingGigaHub(false);
    }
  }

  function openCreateGroupModal(initialMemberIds: number[] = []) {
    setGroupModalMode('create');
    setEditingGroup(null);
    setGroupNameInput('');
    setGroupMemberIds(initialMemberIds);
    setGroupDeviceSearch('');
    setGroupDeviceCatFilter('all');
    setGroupSyncCloud(true);
    setGroupSyncBrightnessEnabled(false);
    setGroupSyncBrightness(80);
    setGroupSyncColorMode('none');
    setGroupSyncColorTemp(4000);
    setGroupSyncColorHex('#3b82f6');
    setGroupScheduleEnabled(false);
    setGroupOnTime('18:00');
    setGroupOffTime('23:00');
    setGroupScheduleDays([0, 1, 2, 3, 4, 5, 6]);
    setGroupApplyNow(true);
    setConfirmDeleteGroup(false);
    setGroupModalError('');
  }

  function openEditGroupModal(group: DeviceGroupSummary) {
    const sc = group.syncConfig;
    setGroupModalMode('edit');
    setEditingGroup(group);
    setGroupNameInput(group.name);
    setGroupMemberIds([...group.deviceIds]);
    setGroupDeviceSearch('');
    setGroupDeviceCatFilter('all');
    setGroupSyncCloud(true);
    setGroupSyncBrightnessEnabled(typeof sc?.brightness === 'number');
    setGroupSyncBrightness(typeof sc?.brightness === 'number' ? sc.brightness : 80);
    setGroupSyncColorMode(sc?.colorMode ?? 'none');
    setGroupSyncColorTemp(typeof sc?.colorTemp === 'number' ? sc.colorTemp : 4000);
    setGroupSyncColorHex(sc?.colorHex || '#3b82f6');
    setGroupScheduleEnabled(Boolean(sc?.scheduleEnabled));
    setGroupOnTime(sc?.onTime || '18:00');
    setGroupOffTime(sc?.offTime || '23:00');
    setGroupScheduleDays(sc?.days?.length ? [...sc.days] : [0, 1, 2, 3, 4, 5, 6]);
    setGroupApplyNow(false);
    setConfirmDeleteGroup(false);
    setGroupModalError('');
  }

  function closeGroupModal() {
    setGroupModalMode(null);
    setEditingGroup(null);
    setConfirmDeleteGroup(false);
    setGroupModalError('');
  }

  function buildModalSyncConfig(): GroupSyncConfig {
    return {
      brightness: groupSyncBrightnessEnabled ? groupSyncBrightness : null,
      colorMode: groupSyncColorMode,
      colorTemp: groupSyncColorMode === 'temp' ? groupSyncColorTemp : null,
      colorHex: groupSyncColorMode === 'color' ? groupSyncColorHex : null,
      scheduleEnabled: groupScheduleEnabled,
      onTime: groupScheduleEnabled ? groupOnTime : '',
      offTime: groupScheduleEnabled ? groupOffTime : '',
      days: groupScheduleDays.length > 0 ? [...groupScheduleDays].sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6],
    };
  }

  async function handleSaveGroupSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = groupNameInput.trim();
    if (!cleanName || savingGroup) {
      setGroupModalError('Veuillez saisir un nom de groupe.');
      return;
    }
    setSavingGroup(true);
    setGroupModalError('');
    setSyncMessage(null);
    const syncConfig = buildModalSyncConfig();
    const hasLightingSync =
      typeof syncConfig.brightness === 'number' ||
      (syncConfig.colorMode === 'temp' && typeof syncConfig.colorTemp === 'number') ||
      (syncConfig.colorMode === 'color' && Boolean(syncConfig.colorHex));
    const applyNow = groupApplyNow && hasLightingSync;
    try {
      if (groupModalMode === 'edit' && editingGroup) {
        const res = await onUpdateDeviceGroup(editingGroup.id, {
          name: cleanName,
          memberIds: groupMemberIds,
          syncConfig,
          applyNow,
        });
        const notes = res.syncResults.map((r) => r.detail).filter(Boolean);
        const hasUnsynced = res.syncResults.some((r) => !r.synced);
        setSyncMessage({
          type: hasUnsynced ? 'warning' : 'ok',
          text: `Groupe « ${cleanName} » mis à jour (${groupMemberIds.length} appareil(s))${applyNow ? ' et synchronisé' : ''}${notes.length > 0 ? ` — ${notes.join(' · ')}` : ''}`,
        });
      } else {
        const res = await onCreateDeviceGroup({
          name: cleanName,
          memberIds: groupMemberIds,
          syncEcosystems: groupSyncCloud,
          syncConfig,
          applyNow,
        });
        const notes = res.syncResults.map((r) => r.detail).filter(Boolean);
        const hasUnsynced = res.syncResults.some((r) => !r.synced);
        setSyncMessage({
          type: hasUnsynced ? 'warning' : 'ok',
          text: `Groupe « ${cleanName} » créé (${groupMemberIds.length} appareil(s))${applyNow ? ' et synchronisé' : ''}${notes.length > 0 ? ` — ${notes.join(' · ')}` : ''}`,
        });
      }
      closeGroupModal();
    } catch (err) {
      setGroupModalError(err instanceof Error ? err.message : 'Impossible d’enregistrer ce groupe.');
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleDeleteGroupConfirm() {
    if (!editingGroup || deletingGroup) return;
    setDeletingGroup(true);
    setGroupModalError('');
    setSyncMessage(null);
    try {
      const targetId = editingGroup.id;
      const targetName = editingGroup.name;
      const res = await onDeleteDeviceGroup(targetId);
      if (selectedGroupId === targetId) setSelectedGroupId(null);
      const notes = res.syncResults.map((r) => r.detail).filter(Boolean);
      const hasUnsynced = res.syncResults.some((r) => !r.synced);
      setSyncMessage({
        type: hasUnsynced ? 'warning' : 'ok',
        text: `Groupe « ${targetName} » supprimé${notes.length > 0 ? ` — ${notes.join(' · ')}` : '.'}`,
      });
      closeGroupModal();
    } catch (err) {
      setGroupModalError(err instanceof Error ? err.message : 'Impossible de supprimer ce groupe.');
    } finally {
      setDeletingGroup(false);
    }
  }

  async function handleAssignSelectionToGroup(targetGroupId: string) {
    if (!targetGroupId || selectedDeviceIds.length === 0 || assigningSelection) return;
    const grp = deviceGroups.find((g) => g.id === targetGroupId);
    if (!grp) return;
    setAssigningSelection(true);
    setSyncMessage(null);
    try {
      const res = await onUpdateDeviceGroup(grp.id, {
        addMemberIds: [...selectedDeviceIds],
      });
      const notes = res.syncResults.map((r) => r.detail).filter(Boolean);
      setSyncMessage({
        type: res.syncResults.some((r) => !r.synced) ? 'warning' : 'ok',
        text: `${selectedDeviceIds.length} appareil(s) ajouté(s) au groupe « ${grp.name} »${notes.length > 0 ? ` — ${notes.join(' · ')}` : '.'}`,
      });
      setAssignGroupId('');
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible d’ajouter la sélection au groupe.',
      });
    } finally {
      setAssigningSelection(false);
    }
  }

  function openEditDeviceModal(device: HomeDevice) {
    setEditModalDevice(device);
    setEditName(device.name);
    setEditBrand(device.brand);
    setEditCategory(device.category);
    setEditRoom(device.room);
    setEditModel(device.model);
    setEditIp(device.ipAddress);
    setEditMac(device.macAddress);
    setEditBand(device.wifiBand || '2.4 GHz');
    setEditDescription(device.description || '');
    setEditStreamUrl(device.streamUrl || '');
    setEditSnapshotUrl(device.snapshotUrl || '');
    setEditAuthUser(device.authUser || '');
    setEditAuthPass('');
    const memberGroupNames = deviceGroups
      .filter((g) => g.deviceIds.includes(device.id))
      .map((g) => g.name);
    setEditGroups(Array.from(new Set([...device.groups, ...memberGroupNames])));
    setEditDeviceError('');
  }

  async function handleEditDeviceSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!editModalDevice || savingEditDevice) return;
    const cleanName = editName.trim();
    if (!cleanName) {
      setEditDeviceError('Le nom de l’appareil ne peut pas être vide.');
      return;
    }
    setSavingEditDevice(true);
    setEditDeviceError('');
    setSyncMessage(null);
    try {
      const updated = await onUpdateDevice(editModalDevice.id, {
        name: cleanName,
        brand: editBrand,
        category: editCategory,
        room: editRoom.trim() || 'Salon',
        model: editModel.trim(),
        ipAddress: editIp.trim(),
        macAddress: editMac.trim(),
        wifiBand: editBand,
        description: editDescription.trim(),
        streamUrl: editStreamUrl.trim(),
        snapshotUrl: editSnapshotUrl.trim(),
        authUser: editAuthUser.trim(),
        ...(editAuthPass ? { authPass: editAuthPass } : {}),
        groups: editGroups,
      });
      const detail = updated?.syncDetail;
      setSyncMessage({
        type: 'ok',
        text: detail
          ? `Appareil « ${cleanName} » enregistré — ${detail}`
          : `Appareil « ${cleanName} » mis à jour.`,
      });
      setEditModalDevice(null);
    } catch (err) {
      setEditDeviceError(err instanceof Error ? err.message : 'Impossible de mettre à jour cet appareil.');
    } finally {
      setSavingEditDevice(false);
    }
  }

  async function handleAddSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || addingDevice) return;
    setAddingDevice(true);
    setAddDeviceError('');
    setSyncMessage(null);
    try {
      const created = await onCreateDevice({
        name: newName.trim(),
        brand: newBrand,
        category: newCategory,
        room: newRoom.trim() || 'Salon',
        ipAddress: newIp.trim(),
        macAddress: newMac.trim(),
        wifiBand: newBand,
        model: newModel.trim(),
        streamUrl: newStreamUrl.trim() || undefined,
        snapshotUrl: newSnapshotUrl.trim() || undefined,
        authUser: newAuthUser.trim() || undefined,
        authPass: newAuthPass || undefined,
        groups: newGroups.length > 0 ? newGroups : undefined,
      });
      setSyncMessage({
        type: 'ok',
        text: `Appareil « ${created.name} » ajouté (${created.syncDetail || formatSourceLabel(created.source, created.model, created.brand)}).`,
      });
      if (alexaRemoteStatus?.configured) {
        onLoadAlexaSmarthome().then(setAlexaSmarthomeDevices).catch(() => {});
      }
      setNewName('');
      setNewIp('');
      setNewMac('');
      setNewModel('');
      setNewStreamUrl('');
      setNewSnapshotUrl('');
      setNewAuthUser('');
      setNewAuthPass('');
      setNewGroups([]);
      setShowAddModal(false);
    } catch (err) {
      setAddDeviceError(err instanceof Error ? err.message : 'Impossible d’ajouter cet appareil.');
    } finally {
      setAddingDevice(false);
    }
  }

  async function handleSaveDeviceName(id: number) {
    const name = editingDeviceName.trim();
    if (!name) {
      setRenameError('Le nom ne peut pas être vide.');
      return;
    }
    try {
      const updated = await onUpdateDevice(id, { name });
      setEditingDeviceId(null);
      setEditingDeviceName('');
      setRenameError('');
      if (updated?.syncDetail) {
        setSyncMessage({ type: 'ok', text: `« ${name} » : ${updated.syncDetail}` });
      }
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Impossible de renommer cet appareil.');
    }
  }

  async function handleSaveDeviceDescription(id: number) {
    setSavingDescId(id);
    setSyncMessage(null);
    try {
      await onUpdateDevice(id, { description: editingDescValue.trim() });
      setEditingDescId(null);
      setEditingDescValue('');
    } catch (err) {
      setSyncMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Impossible d’enregistrer la description.',
      });
    } finally {
      setSavingDescId((curr) => (curr === id ? null : curr));
    }
  }

  async function handleCopyIp(id: number, ip: string) {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIpId(id);
      window.setTimeout(() => {
        setCopiedIpId((curr) => (curr === id ? null : curr));
      }, 1600);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleDeviceControl(id: number, patch: Partial<HomeDevice>) {
    setSyncMessage(null);
    setDeviceErrors((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setControllingDeviceId(id);
    try {
      await onUpdateDevice(id, patch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'La commande de l’appareil a échoué.';
      setDeviceErrors((prev) => ({ ...prev, [id]: msg }));
      setSyncMessage({ type: 'error', text: msg });
    } finally {
      setControllingDeviceId((current) => (current === id ? null : current));
    }
  }

  return (
    <div className="space-y-6">
      {/* Discovery & TP-Link Tapo Integration Panel */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Détection Wi-Fi Locale &amp; Compte TP-Link Tapo
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {integrations?.isCloudSandbox
                ? 'Hôte Cloud détecté : utilisez votre compte TP-Link Tapo pour lister vos appareils, ou exécutez SysNest sur votre PC Windows pour le scan Wi-Fi local (TDP 20002, Kasa 9999, ONVIF 3702).'
                : `Sous-réseau(x) Wi-Fi détecté(s) : ${integrations?.localSubnets.map((s) => s.cidr).join(', ') || 'Aucun'}. Scannez le réseau local ou liez votre compte TP-Link ID.`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={syncingGroups}
              onClick={() => void handleSyncGroupsClick()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingGroups ? 'animate-spin' : ''}`} />
              <span>{syncingGroups ? 'Synchro comptes…' : 'Synchroniser groupes & comptes'}</span>
            </button>

            <button
              type="button"
              disabled={scanning}
              onClick={handleRunScan}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
            >
              <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{scanning ? 'Scan Wi-Fi en cours...' : 'Scanner le Wi-Fi local'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTapoEmail(integrations?.tapoEmail || '');
                setCamDefUser(integrations?.cameraDefaultUser || '');
                setShowTapoModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-medium rounded-lg transition-colors cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{integrations?.hasTapoPassword ? 'Compte Tapo connecté' : 'Connecter compte TP-Link Tapo'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ajout manuel</span>
            </button>
          </div>
        </div>

        {/* Global Search Bar (brand, IP, MAC, name, room, model, category, status) */}
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher par marque (Tapo, Kasa, Alexa…), IP, MAC, nom, pièce, modèle ou catégorie…"
            aria-label="Rechercher des appareils par marque, IP, MAC, nom, pièce ou modèle"
            className="w-full pl-9 pr-24 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-600 focus:border-sky-600 transition-colors"
          />
          {query && (
            <div className="absolute right-2 flex items-center gap-1.5">
              <span className="rounded bg-slate-200/80 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {devices.filter(matchesSearch).length} résultat(s)
              </span>
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Effacer la recherche"
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {syncMessage && (
          <div
            role="status"
            className={`flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg border text-xs ${
              syncMessage.type === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300'
                : syncMessage.type === 'warning'
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300'
            }`}
          >
            {syncMessage.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{syncMessage.text}</span>
          </div>
        )}

        {scanResult && scanResult.notes.length > 0 && !syncMessage && (
          <div className="text-xs text-slate-600 dark:text-slate-400">
            {scanResult.notes.join(' ')}
          </div>
        )}
      </section>

      <SelectionBar
        selectedCount={selectedDeviceIds.length}
        totalVisibleCount={visibleSelectableIds.length}
        allVisibleSelected={
          visibleSelectableIds.length > 0 &&
          visibleSelectableIds.every((id) => selectedDeviceIds.includes(id))
        }
        onToggleSelectAll={() => {
          const allSelected = visibleSelectableIds.every((id) =>
            selectedDeviceIds.includes(id)
          );
          setSelectedDeviceIds(allSelected ? [] : visibleSelectableIds);
        }}
        onClearSelection={() => setSelectedDeviceIds([])}
        extraActions={
          <div className="flex flex-wrap items-center gap-2">
            {deviceGroups.length > 0 && (
              <div className="inline-flex items-center gap-1.5">
                <select
                  value={assignGroupId}
                  disabled={assigningSelection}
                  onChange={(e) => {
                    const val = e.target.value;
                    setAssignGroupId(val);
                    if (val) void handleAssignSelectionToGroup(val);
                  }}
                  aria-label="Ajouter la sélection à un groupe"
                  className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 rounded-md text-xs font-medium cursor-pointer"
                >
                  <option value="">Ajouter au groupe…</option>
                  {deviceGroups.map((grp) => (
                    <option key={grp.id} value={grp.id}>
                      {grp.name} ({grp.deviceCount})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={() => openCreateGroupModal([...selectedDeviceIds])}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-800 hover:bg-sky-50 dark:hover:bg-sky-950/50 text-sky-800 dark:text-sky-200 font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>Nouveau groupe</span>
            </button>
          </div>
        }
        onDeleteSelected={async () => {
          const idsToDelete = [...selectedDeviceIds];
          if (idsToDelete.length === 0) return;
          setSyncMessage(null);
          try {
            await onBulkDeleteDevices(idsToDelete);
            setSelectedDeviceIds([]);
            setSyncMessage({
              type: 'ok',
              text: `${idsToDelete.length} appareil(s) supprimé(s).`,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Échec de la suppression de la sélection.';
            setSyncMessage({ type: 'error', text: msg });
            throw err;
          }
        }}
      />

      {/* Automatic Wi-Fi Device Detection Queue */}
      {(isCategoryFiltered || filter === 'all' || filter === 'tapo' || filter === 'network') &&
        onDiscoveryScan &&
        onDiscoveryRefresh &&
        onAddDiscovered &&
        onDismissDiscovered &&
        onRestoreDiscovered &&
        onClearDiscovered &&
        onToggleAutoScan && (
          <WifiDiscoveryPanel
            discovery={discovery}
            onScan={onDiscoveryScan}
            onRefresh={onDiscoveryRefresh}
            onAdd={onAddDiscovered}
            onDismiss={onDismissDiscovered}
            onRestore={onRestoreDiscovered}
            onDelete={onDeleteDiscovered}
            onClear={onClearDiscovered}
            onToggleAutoScan={onToggleAutoScan}
            categoryFilter={categoryFilter}
            searchQuery={search}
            onCategoryFilterChange={(next) => {
              setCategoryFilter(next);
              if (next !== 'all') setSelectedGroupId(null);
            }}
          />
        )}

      {/* Synchronized Groups & Rooms Panel (Tapo · Alexa · Home Assistant · Local) */}
      {!isCategoryFiltered && (filter === 'all' || filter === 'tapo' || filter === 'alexa' || filter === 'network') && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Groupes &amp; Pièces synchronisés ({deviceGroups.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Créez, renommez, ajustez et synchronisez vos groupes avec Amazon Alexa et TP-Link Tapo. Cliquez un groupe pour filtrer ses appareils.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {selectedGroupId && (
                <button
                  type="button"
                  onClick={() => setSelectedGroupId(null)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Tout afficher
                </button>
              )}
              <button
                type="button"
                onClick={() => openCreateGroupModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>Nouveau groupe</span>
              </button>
            </div>
          </div>

          {deviceGroups.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-800 px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Aucun groupe configuré. Cliquez sur « Nouveau groupe » ou synchronisez vos comptes Tapo et Alexa pour regrouper vos appareils.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {deviceGroups
                .filter((group) => {
                  if (queryTokens.length === 0) return true;
                  const memberText = devices
                    .filter((dev) => group.deviceIds.includes(dev.id))
                    .map((dev) => `${dev.name} ${dev.brand} ${brandSearchLabel(dev.brand)} ${dev.ipAddress} ${dev.macAddress} ${dev.model}`)
                    .join(' ');
                  const haystack = `${group.name} ${group.ecosystem} ${memberText}`.toLowerCase();
                  return queryTokens.every((t) => haystack.includes(t));
                })
                .map((group) => {
                const isSelected = selectedGroupId === group.id;
                const isGroupBusy = controllingGroupId === group.id;
                const ecosystemLabel =
                  group.ecosystem === 'alexa'
                    ? 'Alexa'
                    : group.ecosystem === 'tapo'
                      ? 'Tapo'
                      : group.ecosystem === 'home_assistant'
                        ? 'Home Assistant'
                        : 'Local';
                const memberDevices = devices.filter((dev) =>
                  group.ecosystem === 'local' && !group.id.startsWith('room:')
                    ? group.deviceIds.includes(dev.id)
                    : group.deviceIds.includes(dev.id) ||
                      dev.room.toLocaleLowerCase() === group.name.toLocaleLowerCase() ||
                      dev.groups.some((g) => g.toLocaleLowerCase() === group.name.toLocaleLowerCase())
                );
                const lightMembers = memberDevices.filter((dev) => dev.category === 'bulb' || dev.category === 'plug');
                const displayMembers = lightMembers.length > 0 ? lightMembers : memberDevices;
                const bulbMembers = memberDevices.filter((dev) => dev.category === 'bulb');
                const hasBulbs = bulbMembers.length > 0;
                const avgBrightness = hasBulbs
                  ? Math.round(bulbMembers.reduce((sum, b) => sum + (b.brightness || 100), 0) / bulbMembers.length)
                  : 100;
                const displayGroupBrightness = groupBrightnessDrafts[group.id] ?? avgBrightness;
                return (
                  <div
                    key={group.id}
                    className={`rounded-xl border p-4 space-y-3 transition-colors ${
                      isSelected
                        ? 'border-sky-600 dark:border-cyan-400 bg-sky-50/40 dark:bg-sky-950/20'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedGroupId(isSelected ? null : group.id)}
                        className="text-left min-w-0 cursor-pointer group flex-1"
                      >
                        <div className="flex items-center gap-2">
                          {hasBulbs && (
                            <Lightbulb
                              className={`w-3.5 h-3.5 shrink-0 ${
                                group.activeCount > 0 ? 'text-amber-500' : 'text-slate-400'
                              }`}
                            />
                          )}
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-sky-700 dark:group-hover:text-cyan-300 truncate">
                            {group.name}
                          </span>
                          <span className="rounded bg-slate-200/80 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:text-slate-300 shrink-0">
                            {ecosystemLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {group.activeCount} / {group.deviceCount} actif(s) · {group.onlineCount} en ligne
                        </p>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditGroupModal(group)}
                          title={`Modifier ou renommer ${group.name}`}
                          aria-label={`Modifier le groupe ${group.name}`}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={isGroupBusy || group.controllableCount === 0}
                          onClick={() => void handleGroupControlClick(group, { isOn: true })}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 text-white text-[11px] font-medium cursor-pointer"
                        >
                          <Power className="w-3 h-3" />
                          <span>{isGroupBusy ? '…' : 'On'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isGroupBusy || group.controllableCount === 0}
                          onClick={() => void handleGroupControlClick(group, { isOn: false })}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 text-slate-700 dark:text-slate-200 text-[11px] font-medium cursor-pointer"
                        >
                          <Power className="w-3 h-3" />
                          <span>Off</span>
                        </button>
                      </div>
                    </div>

                    {displayMembers.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {displayMembers.slice(0, 6).map((member) => (
                          <span
                            key={member.id}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] ${
                              member.status === 'offline'
                                ? 'border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 text-slate-400'
                                : member.isOn
                                  ? 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                member.status === 'offline'
                                  ? 'bg-slate-400'
                                  : member.isOn
                                    ? 'bg-amber-500'
                                    : 'bg-slate-300 dark:bg-slate-600'
                              }`}
                            />
                            <span className="truncate max-w-[140px]">{member.name}</span>
                          </span>
                        ))}
                        {displayMembers.length > 6 && (
                          <span className="rounded-md bg-slate-200/70 dark:bg-slate-800 px-2 py-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                            +{displayMembers.length - 6}
                          </span>
                        )}
                      </div>
                    )}

                    {group.syncConfig?.scheduleEnabled && (group.syncConfig.onTime || group.syncConfig.offTime) && (
                      <button
                        type="button"
                        onClick={() => openEditGroupModal(group)}
                        className="w-full flex items-center gap-1.5 rounded-lg border border-sky-200/80 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30 px-2.5 py-1.5 text-[11px] text-sky-800 dark:text-sky-200 hover:bg-sky-100/70 dark:hover:bg-sky-950/50 transition-colors cursor-pointer"
                      >
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {group.syncConfig.onTime ? `Allumer ${group.syncConfig.onTime}` : ''}
                          {group.syncConfig.onTime && group.syncConfig.offTime ? ' · ' : ''}
                          {group.syncConfig.offTime ? `Éteindre ${group.syncConfig.offTime}` : ''}
                          {group.syncConfig.days.length < 7
                            ? ` · ${group.syncConfig.days.map((d) => ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'][d]).join(', ')}`
                            : ' · Tous les jours'}
                        </span>
                      </button>
                    )}

                    {group.controllableCount > 0 && (
                      <div className="space-y-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                        {hasBulbs && (
                          <>
                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-slate-500 dark:text-slate-400">Luminosité groupe</span>
                                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                  {displayGroupBrightness}%
                                </span>
                              </div>
                              <input
                                type="range"
                                min={5}
                                max={100}
                                value={displayGroupBrightness}
                                disabled={isGroupBusy}
                                aria-label={`Luminosité du groupe ${group.name}`}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setGroupBrightnessDrafts((prev) => ({ ...prev, [group.id]: val }));
                                }}
                                onPointerUp={(e) => {
                                  const val = Number(e.currentTarget.value);
                                  setGroupBrightnessDrafts((prev) => {
                                    const next = { ...prev };
                                    delete next[group.id];
                                    return next;
                                  });
                                  void handleGroupControlClick(group, { brightness: val, isOn: true });
                                }}
                                className="w-full accent-sky-700 cursor-pointer disabled:opacity-40"
                              />
                            </div>

                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="text-slate-500 dark:text-slate-400">Température blanc</span>
                                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                  {groupTempDrafts[group.id] ?? (bulbMembers[0]?.colorTemp || 4000)} K
                                </span>
                              </div>
                              <input
                                type="range"
                                min={2200}
                                max={6500}
                                step={100}
                                value={groupTempDrafts[group.id] ?? (bulbMembers[0]?.colorTemp || 4000)}
                                disabled={isGroupBusy}
                                aria-label={`Température de blanc du groupe ${group.name}`}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setGroupTempDrafts((prev) => ({ ...prev, [group.id]: val }));
                                }}
                                onPointerUp={(e) => {
                                  const val = Number(e.currentTarget.value);
                                  setGroupTempDrafts((prev) => {
                                    const next = { ...prev };
                                    delete next[group.id];
                                    return next;
                                  });
                                  void handleGroupControlClick(group, { colorTemp: val, isOn: true });
                                }}
                                className="w-full accent-amber-500 cursor-pointer disabled:opacity-40"
                              />
                            </div>
                          </>
                        )}

                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1">
                            {WHITE_TEMP_PRESETS.map((preset) => (
                              <button
                                key={preset.temp}
                                type="button"
                                disabled={isGroupBusy}
                                onClick={() => void handleGroupControlClick(group, { colorTemp: preset.temp, isOn: true })}
                                className="rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5">
                            {COLOR_SWATCHES.slice(0, 5).map((swatch) => (
                              <button
                                key={swatch.hex}
                                type="button"
                                disabled={isGroupBusy}
                                title={`Appliquer ${swatch.label} au groupe ${group.name}`}
                                aria-label={`Couleur ${swatch.label} pour ${group.name}`}
                                onClick={() => void handleGroupControlClick(group, { colorHex: swatch.hex, isOn: true })}
                                className="h-4 w-4 rounded-full border border-white/60 shadow-sm hover:scale-110 transition-transform disabled:opacity-40 cursor-pointer"
                                style={{ backgroundColor: swatch.hex }}
                              />
                            ))}
                            <label className="inline-flex items-center text-slate-500 dark:text-slate-400 cursor-pointer" title="Couleur personnalisée">
                              <Palette className="w-3.5 h-3.5" />
                              <input
                                type="color"
                                defaultValue="#3b82f6"
                                disabled={isGroupBusy}
                                aria-label={`Couleur personnalisée pour ${group.name}`}
                                onChange={(e) => void handleGroupControlClick(group, { colorHex: e.target.value, isOn: true })}
                                className="h-5 w-6 rounded border-0 bg-transparent p-0 cursor-pointer"
                              />
                            </label>
                          </div>
                        </div>

                        {group.syncConfig &&
                          (typeof group.syncConfig.brightness === 'number' ||
                            (group.syncConfig.colorMode === 'temp' && typeof group.syncConfig.colorTemp === 'number') ||
                            (group.syncConfig.colorMode === 'color' && group.syncConfig.colorHex)) && (
                            <button
                              type="button"
                              disabled={isGroupBusy}
                              onClick={() => {
                                const sc = group.syncConfig!;
                                void handleGroupControlClick(group, {
                                  isOn: true,
                                  brightness: typeof sc.brightness === 'number' ? sc.brightness : undefined,
                                  colorTemp: sc.colorMode === 'temp' && typeof sc.colorTemp === 'number' ? sc.colorTemp : undefined,
                                  colorHex: sc.colorMode === 'color' && sc.colorHex ? sc.colorHex : undefined,
                                });
                              }}
                              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                            >
                              <RefreshCw className={`w-3 h-3 ${isGroupBusy ? 'animate-spin' : ''}`} />
                              <span>Synchroniser le réglage enregistré</span>
                            </button>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Tapo / TP-Link / Alexa Smart Home Accessories Section */}
      {(isCategoryFiltered || filter === 'all' || filter === 'tapo') && (
        <section className="space-y-4">
          <div className="flex items-baseline justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {categoryFilter === 'all'
                  ? 'Lumières, Prises & Accessoires (Tapo · TP-Link · Alexa)'
                  : CATEGORY_SECTION_META[categoryFilter].title}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {categoryFilter === 'all'
                  ? 'Prises P100/P110/Kasa · Ampoules L530/KL130 · Appareils connectés via Tapo, TP-Link ou Alexa'
                  : CATEGORY_SECTION_META[categoryFilter].subtitle}
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {displayedAccessories.filter((d) => d.isOn).length} / {displayedAccessories.length} actifs
            </span>
          </div>

          {displayedAccessories.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              {categoryFilter === 'all'
                ? 'Aucun accessoire connecté. Lancez un scan Wi-Fi local, connectez votre compte TP-Link Tapo ou découvrez vos lumières Alexa ci-dessous.'
                : CATEGORY_SECTION_META[categoryFilter].empty}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {displayedAccessories.map((d) => {
                const isChecked = selectedDeviceIds.includes(d.id);
                const isControlling = controllingDeviceId === d.id;
                const displayBrightness = sliderDrafts[d.id]?.brightness ?? d.brightness;
                const displayColorTemp = sliderDrafts[d.id]?.colorTemp ?? d.colorTemp;
                const canTogglePower =
                  d.category === 'bulb' || d.category === 'plug' || d.category === 'sensor';
                return (
                  <div
                    key={d.id}
                    className={`bg-white dark:bg-slate-900 border rounded-xl p-5 flex flex-col justify-between space-y-4 transition-colors ${
                      isChecked
                        ? 'border-sky-600 dark:border-sky-500 ring-1 ring-sky-600/20'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${d.name}`}
                          checked={isChecked}
                          onChange={() => toggleDeviceSelected(d.id)}
                          className="mt-0.5 rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            {d.category === 'bulb' ? (
                              <Lightbulb className={`w-4 h-4 shrink-0 ${d.isOn ? 'text-amber-500' : 'text-slate-400'}`} />
                            ) : d.category === 'sensor' ? (
                              <Radio className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                            ) : d.category === 'camera' ? (
                              <Camera className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                            ) : d.category === 'router' ? (
                              <Router className="w-4 h-4 text-slate-600 dark:text-slate-300 shrink-0" />
                            ) : d.category === 'echo' ? (
                              <Speaker className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                            ) : (
                              <Plug className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />
                            )}
                            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {d.name}
                            </h3>
                          </div>
                          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                            <span>{d.room}</span>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span>{d.ipAddress}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500 truncate">
                            {formatSourceLabel(d.source, d.model, d.brand)}
                          </div>
                          {!isCategoryFiltered && d.groups.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {d.groups.slice(0, 3).map((grp) => (
                                <span
                                  key={grp}
                                  className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300"
                                >
                                  {grp}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {canTogglePower && (
                        <button
                          type="button"
                          disabled={isControlling}
                          onClick={() => void handleDeviceControl(d.id, { isOn: !d.isOn })}
                          aria-label={`Basculer ${d.name}`}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                            d.isOn
                              ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          {isControlling ? 'Envoi…' : d.isOn ? 'Allumé' : 'Éteint'}
                        </button>
                      )}
                    </div>

                  {d.category === 'bulb' && (
                    <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-slate-600 dark:text-slate-400">Luminosité</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{displayBrightness}%</span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={100}
                          value={displayBrightness}
                          disabled={isControlling}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setSliderDrafts((prev) => ({ ...prev, [d.id]: { ...prev[d.id], brightness: val } }));
                          }}
                          onPointerUp={(e) => {
                            const val = Number(e.currentTarget.value);
                            setSliderDrafts((prev) => {
                              const next = { ...prev };
                              delete next[d.id];
                              return next;
                            });
                            void handleDeviceControl(d.id, { brightness: val, isOn: true });
                          }}
                          onKeyUp={(e) => {
                            if (e.key.startsWith('Arrow')) {
                              const val = Number(e.currentTarget.value);
                              setSliderDrafts((prev) => {
                                const next = { ...prev };
                                delete next[d.id];
                                return next;
                              });
                              void handleDeviceControl(d.id, { brightness: val, isOn: true });
                            }
                          }}
                          className="w-full accent-sky-700 cursor-pointer disabled:opacity-60"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-slate-600 dark:text-slate-400">Température couleur</span>
                          <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{displayColorTemp} K</span>
                        </div>
                        <input
                          type="range"
                          min={2500}
                          max={6500}
                          step={100}
                          value={displayColorTemp}
                          disabled={isControlling}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setSliderDrafts((prev) => ({ ...prev, [d.id]: { ...prev[d.id], colorTemp: val } }));
                          }}
                          onPointerUp={(e) => {
                            const val = Number(e.currentTarget.value);
                            setSliderDrafts((prev) => {
                              const next = { ...prev };
                              delete next[d.id];
                              return next;
                            });
                            void handleDeviceControl(d.id, { colorTemp: val, isOn: true });
                          }}
                          onKeyUp={(e) => {
                            if (e.key.startsWith('Arrow')) {
                              const val = Number(e.currentTarget.value);
                              setSliderDrafts((prev) => {
                                const next = { ...prev };
                                delete next[d.id];
                                return next;
                              });
                              void handleDeviceControl(d.id, { colorTemp: val, isOn: true });
                            }
                          }}
                          className="w-full accent-amber-600 cursor-pointer disabled:opacity-60"
                        />
                      </div>

                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                            <Palette className="w-3.5 h-3.5" />
                            Couleur RGB
                            {(sliderDrafts[d.id]?.colorHex || d.colorHex) && (
                              <span
                                className="inline-block h-3 w-3 rounded-full border border-slate-300 dark:border-slate-600"
                                style={{ backgroundColor: sliderDrafts[d.id]?.colorHex || d.colorHex }}
                              />
                            )}
                          </span>
                          <div className="flex items-center gap-1">
                            {WHITE_TEMP_PRESETS.map((preset) => (
                              <button
                                key={preset.temp}
                                type="button"
                                disabled={isControlling}
                                onClick={() => void handleDeviceControl(d.id, { colorTemp: preset.temp, isOn: true })}
                                className="rounded border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {COLOR_SWATCHES.map((swatch) => {
                              const activeColor = (sliderDrafts[d.id]?.colorHex || d.colorHex || '').toLowerCase() === swatch.hex;
                              return (
                                <button
                                  key={swatch.hex}
                                  type="button"
                                  disabled={isControlling}
                                  title={swatch.label}
                                  aria-label={`Couleur ${swatch.label} pour ${d.name}`}
                                  onClick={() => void handleDeviceControl(d.id, { colorHex: swatch.hex, isOn: true })}
                                  className={`h-5 w-5 rounded-full border transition-transform hover:scale-110 cursor-pointer disabled:opacity-50 ${
                                    activeColor ? 'ring-2 ring-sky-500 ring-offset-1 dark:ring-offset-slate-900 border-white' : 'border-slate-300/60 dark:border-white/20'
                                  }`}
                                  style={{ backgroundColor: swatch.hex }}
                                />
                              );
                            })}
                          </div>
                          <input
                            type="color"
                            value={sliderDrafts[d.id]?.colorHex || d.colorHex || '#3b82f6'}
                            disabled={isControlling}
                            aria-label={`Sélecteur de couleur pour ${d.name}`}
                            onChange={(e) => {
                              const hex = e.target.value;
                              setSliderDrafts((prev) => ({ ...prev, [d.id]: { ...prev[d.id], colorHex: hex } }));
                              void handleDeviceControl(d.id, { colorHex: hex, isOn: true });
                            }}
                            className="h-6 w-8 shrink-0 rounded border border-slate-200 dark:border-slate-700 bg-transparent p-0 cursor-pointer disabled:opacity-50"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {deviceErrors[d.id] && (
                    <p role="alert" className="rounded-lg bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                      {deviceErrors[d.id]}
                    </p>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {d.isOn ? `${d.powerWatts} W` : '0.3 W veille'} · {d.signalDbm} dBm
                    </span>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditDeviceModal(d)}
                        className="text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 p-1 cursor-pointer"
                        title={`Modifier ${d.name}`}
                        aria-label={`Modifier ${d.name}`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(deletingDeviceIds[d.id])}
                        onClick={() => void handleDeleteSingleDevice(d)}
                        className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 p-1 cursor-pointer"
                        aria-label={`Supprimer ${d.name}`}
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
        </section>
      )}

      {/* Alexa Connected & Routines */}
      {!isCategoryFiltered && (filter === 'all' || filter === 'alexa') && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Connexion directe Amazon Alexa
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {alexaRemoteStatus?.connected
                    ? `${alexaRemoteDevices.length} Echo(s) connecté(s) · session persistante`
                    : alexaRemoteStatus?.loginState === 'waiting'
                      ? 'En attente de la connexion Amazon…'
                      : alexaRemoteStatus?.configured
                        ? 'Compte Amazon mémorisé · reconnexion automatique en cours…'
                        : 'Intégration communautaire non officielle'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refreshAlexa()}
                  disabled={alexaLoading}
                  className="px-2.5 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md cursor-pointer"
                >
                  Actualiser
                </button>
                <button
                  type="button"
                  disabled={alexaLoading}
                  onClick={() => void handleAlexaLogin()}
                  className="px-2.5 py-1.5 text-xs font-medium bg-sky-700 text-white rounded-md disabled:opacity-50 cursor-pointer"
                >
                  {alexaLoading ? 'Connexion…' : 'Connecter'}
                </button>
                {alexaRemoteStatus?.configured && (
                  confirmingDisconnectAlexa ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={alexaLoading}
                        onClick={() => void handleAlexaDisconnect()}
                        className="px-2 py-1.5 text-xs font-medium bg-red-700 text-white rounded-md disabled:opacity-50 cursor-pointer"
                      >
                        Confirmer
                      </button>
                      <button
                        type="button"
                        disabled={alexaLoading}
                        onClick={() => setConfirmingDisconnectAlexa(false)}
                        className="px-2 py-1.5 text-xs text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md cursor-pointer"
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={alexaLoading}
                      onClick={() => setConfirmingDisconnectAlexa(true)}
                      className="px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-md disabled:opacity-50 cursor-pointer"
                    >
                      Déconnecter
                    </button>
                  )
                )}
              </div>
            </div>

            <label className="block text-xs text-slate-600 dark:text-slate-300">
              Région Amazon
              <select
                value={alexaAmazonPage}
                onChange={(event) => setAlexaAmazonPage(event.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm"
              >
                <option value="amazon.ca">Canada</option>
                <option value="amazon.com">États-Unis</option>
                <option value="amazon.co.uk">Royaume-Uni</option>
                <option value="amazon.de">Allemagne</option>
                <option value="amazon.fr">France</option>
              </select>
            </label>

            <p className="rounded-lg bg-amber-50 dark:bg-amber-950/30 p-3 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
              Intégration communautaire non officielle : Amazon peut modifier son service et demander une vérification/MFA. Le mot de passe Amazon n’est pas enregistré dans SysNest. Le lien de connexion ouvre un proxy local et ne fonctionne que depuis le même ordinateur que le serveur.
            </p>

            {alexaLoginUrl && alexaRemoteStatus?.loginState === 'waiting' && (
              <a
                href={alexaLoginUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex rounded-md bg-sky-700 px-3 py-2 text-xs font-medium text-white hover:bg-sky-800"
              >
                Ouvrir la connexion Amazon
              </a>
            )}

            {alexaCommandError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-300">{alexaCommandError}</p>
            )}
            {alexaCommandMessage && (
              <p role="status" aria-live="polite" className="text-xs text-emerald-700 dark:text-emerald-300">{alexaCommandMessage}</p>
            )}
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {alexaRemoteDevices.length === 0 ? (
                <div className="py-5 text-xs text-slate-500 dark:text-slate-400">
                  {alexaLoading
                    ? 'Chargement des appareils…'
                    : alexaRemoteStatus?.configured
                      ? 'Aucun Echo trouvé dans ce compte Amazon.'
                      : 'Connectez-vous à Amazon pour découvrir et contrôler vos appareils Echo.'}
                </div>
              ) : (
                alexaRemoteDevices.map((device) => (
                  <div key={device.serialNumber} className="py-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{device.name}</div>
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                          {device.model} · {device.online ? 'En ligne' : 'Hors ligne'}
                        </div>
                      </div>
                      <Speaker className="w-4 h-4 text-slate-400 shrink-0" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {(['play', 'pause', 'previous', 'next'] as const).map((command) => (
                        <button
                          key={command}
                          type="button"
                          disabled={!device.controllable || !device.online || alexaCommandInFlight === `${device.serialNumber}:${command}`}
                          onClick={() => void handleAlexaRemoteCommand(device.serialNumber, command)}
                          className="rounded border border-slate-200 dark:border-slate-700 px-2 py-1 text-xs disabled:opacity-50 cursor-pointer"
                        >
                          {alexaCommandInFlight === `${device.serialNumber}:${command}` ? 'Envoi…' : { play: 'Lecture', pause: 'Pause', previous: 'Précédent', next: 'Suivant' }[command]}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-3 pl-1">
                      <span className="text-xs text-slate-500 dark:text-slate-400 w-14">Volume</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        disabled={!device.controllable || !device.online || alexaCommandInFlight === `${device.serialNumber}:volume`}
                        value={alexaVolumeValues[device.serialNumber] ?? 30}
                        aria-label={`Volume ${device.name}`}
                        onChange={(event) => setAlexaVolumeValues((current) => ({
                          ...current,
                          [device.serialNumber]: Number(event.target.value),
                        }))}
                        onPointerUp={(event) => void handleAlexaRemoteCommand(
                          device.serialNumber,
                          'volume',
                          Number(event.currentTarget.value)
                        )}
                        onKeyUp={(event) => {
                          if (event.key.startsWith('Arrow')) {
                            void handleAlexaRemoteCommand(device.serialNumber, 'volume', Number(event.currentTarget.value));
                          }
                        }}
                        className="flex-1 accent-sky-700 cursor-pointer disabled:opacity-50"
                      />
                      <span className="w-9 text-right text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {alexaVolumeValues[device.serialNumber] ?? 30}%
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Alexa Smart Home Lights, Plugs & Switches */}
            {alexaRemoteStatus?.configured && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                      Lumières &amp; prises Alexa Smart Home ({alexaSmarthomeDevices.length})
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Appareils synchronisés depuis l’application Alexa (Tapo, Kasa, Hue…)
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={alexaDiscovering}
                    onClick={() => void handleDiscoverAlexaSmarthome()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white rounded-md disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3 h-3 ${alexaDiscovering ? 'animate-spin' : ''}`} />
                    {alexaDiscovering ? 'Recherche…' : 'Découvrir & synchroniser'}
                  </button>
                </div>

                {alexaSmarthomeDevices.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Cliquez sur « Découvrir &amp; synchroniser » pour importer vos ampoules et prises Alexa dans SysNest.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto pr-1">
                    {alexaSmarthomeDevices.map((sd) => {
                      const inFlight = alexaCommandInFlight === `smarthome:${sd.entityId}`;
                      const draftBrightness = alexaBrightnessDrafts[sd.entityId] ?? sd.brightness ?? 100;
                      const draftColorTemp = alexaColorTempDrafts[sd.entityId] ?? sd.colorTemp ?? 4000;
                      const draftColor = alexaColorDrafts[sd.entityId] ?? sd.colorHex ?? '#3b82f6';
                      return (
                        <div key={sd.entityId} className="py-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                                {sd.category === 'bulb' ? (
                                  <Lightbulb className={`w-3.5 h-3.5 shrink-0 ${sd.isOn ? 'text-amber-500' : 'text-slate-400'}`} />
                                ) : (
                                  <Plug className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                                )}
                                <span className="truncate">{sd.name}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {sd.manufacturer || sd.model || 'Alexa Smart Home'}
                                {sd.groups.length > 0 ? ` · ${sd.groups.join(', ')}` : ''}
                                {` · ${sd.online ? 'En ligne' : 'Hors ligne'}`}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={inFlight}
                              onClick={() => void handleControlAlexaSmarthome(sd, { isOn: sd.isOn === true ? false : true })}
                              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50 ${
                                sd.isOn
                                  ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                                  : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              <Power className="w-3 h-3" />
                              {inFlight ? 'Envoi…' : sd.isOn ? 'Allumé' : 'Éteint'}
                            </button>
                          </div>
                          {sd.supportsBrightness && (
                            <div className="flex items-center gap-2 pl-5">
                              <span className="text-[11px] text-slate-500 w-16">Luminosité</span>
                              <input
                                type="range"
                                min={5}
                                max={100}
                                value={draftBrightness}
                                disabled={inFlight}
                                onChange={(e) =>
                                  setAlexaBrightnessDrafts((prev) => ({
                                    ...prev,
                                    [sd.entityId]: Number(e.target.value),
                                  }))
                                }
                                onPointerUp={(e) =>
                                  void handleControlAlexaSmarthome(sd, {
                                    brightness: Number(e.currentTarget.value),
                                    isOn: true,
                                  })
                                }
                                className="flex-1 accent-sky-700 cursor-pointer"
                              />
                              <span className="w-8 text-right text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {draftBrightness}%
                              </span>
                            </div>
                          )}
                          {sd.supportsColorTemp && (
                            <div className="flex items-center gap-2 pl-5">
                              <span className="text-[11px] text-slate-500 w-16">Temp.</span>
                              <input
                                type="range"
                                min={2500}
                                max={6500}
                                step={100}
                                value={draftColorTemp}
                                disabled={inFlight}
                                onChange={(e) =>
                                  setAlexaColorTempDrafts((prev) => ({
                                    ...prev,
                                    [sd.entityId]: Number(e.target.value),
                                  }))
                                }
                                onPointerUp={(e) =>
                                  void handleControlAlexaSmarthome(sd, {
                                    colorTemp: Number(e.currentTarget.value),
                                    isOn: true,
                                  })
                                }
                                className="flex-1 accent-amber-600 cursor-pointer"
                              />
                              <span className="w-11 text-right text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {draftColorTemp}K
                              </span>
                            </div>
                          )}
                          {(sd.supportsColor || sd.category === 'bulb') && (
                            <div className="flex items-center justify-between gap-2 pl-5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {COLOR_SWATCHES.slice(0, 6).map((swatch) => (
                                  <button
                                    key={swatch.hex}
                                    type="button"
                                    disabled={inFlight}
                                    title={swatch.label}
                                    aria-label={`Couleur ${swatch.label} pour ${sd.name}`}
                                    onClick={() => {
                                      setAlexaColorDrafts((prev) => ({ ...prev, [sd.entityId]: swatch.hex }));
                                      void handleControlAlexaSmarthome(sd, { colorHex: swatch.hex, isOn: true });
                                    }}
                                    className="h-4 w-4 rounded-full border border-slate-300/60 dark:border-white/20 hover:scale-110 transition-transform cursor-pointer disabled:opacity-40"
                                    style={{ backgroundColor: swatch.hex }}
                                  />
                                ))}
                              </div>
                              <input
                                type="color"
                                value={draftColor}
                                disabled={inFlight}
                                aria-label={`Couleur pour ${sd.name}`}
                                onChange={(e) => {
                                  const hex = e.target.value;
                                  setAlexaColorDrafts((prev) => ({ ...prev, [sd.entityId]: hex }));
                                  void handleControlAlexaSmarthome(sd, { colorHex: hex, isOn: true });
                                }}
                                className="h-5 w-7 rounded border-0 bg-transparent p-0 cursor-pointer"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Routines SysNest &amp; scènes domotiques
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Déclenche les lampes et prises synchronisées ainsi que les routines de votre compte Alexa.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenSmartActions && (
                  <button
                    type="button"
                    onClick={onOpenSmartActions}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Raccourcis &amp; Auto
                  </button>
                )}
                {(alexaRemoteStatus?.configured || integrations?.hasAlexaAccount) && (
                  <button
                    type="button"
                    disabled={syncingRoutines}
                    onClick={() => void handleSyncRoutinesClick()}
                    className="inline-flex items-center gap-1.5 self-start px-3 py-1.5 text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white rounded-lg disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingRoutines ? 'animate-spin' : ''}`} />
                    {syncingRoutines ? 'Synchronisation…' : 'Synchroniser routines Alexa'}
                  </button>
                )}
              </div>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {routines.length === 0 ? (
                <div className="py-6 text-xs text-slate-500 dark:text-slate-400 text-center">
                  Aucune routine enregistrée.
                </div>
              ) : (
                routines.map((rt) => (
                  <div key={rt.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                        <span>{rt.name}</span>
                        {rt.source === 'alexa' && (
                          <span className="rounded bg-sky-100 dark:bg-sky-950/60 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-cyan-300">
                            Alexa
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                        « {rt.triggerPhrase} » · {rt.echoDevice}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {rt.actionsSummary}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={runningRoutineId === rt.id}
                      onClick={() => void handleRunRoutineClick(rt.id, rt.name)}
                      className="px-3 py-1.5 text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 rounded-lg disabled:opacity-50 shrink-0 cursor-pointer"
                    >
                      {runningRoutineId === rt.id ? 'Exécution…' : 'Exécuter'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      )}

      {/* Dedicated Wi-Fi IP & Descriptions Space */}
      {!isCategoryFiltered && (filter === 'all' || filter === 'network' || filter === 'ips') && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Wifi className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  IP Wi-Fi &amp; Descriptions
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Répertoire dédié des adresses IP locales avec description personnalisée pour chaque appareil.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {wifiIpDevices.length} appareil(s)
              </span>
              <select
                value={ipSortBy}
                onChange={(e) => setIpSortBy(e.target.value as 'ip' | 'name' | 'description')}
                aria-label="Trier les adresses IP Wi-Fi"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <option value="ip">Trier par IP</option>
                <option value="name">Trier par nom</option>
                <option value="description">Trier par description</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4">Adresse IP</th>
                  <th className="py-2.5 pr-4">Appareil</th>
                  <th className="py-2.5 pr-4 min-w-[240px]">Description</th>
                  <th className="py-2.5 pr-4">Pièce</th>
                  <th className="py-2.5 text-right">État</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {wifiIpDevices.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      Aucun appareil Wi-Fi enregistré. Lancez une détection ou ajoutez un appareil manuellement.
                    </td>
                  </tr>
                ) : (
                  wifiIpDevices.map((dev) => {
                    const isEditingDesc = editingDescId === dev.id;
                    const isSavingDesc = savingDescId === dev.id;
                    const isCopied = copiedIpId === dev.id;
                    return (
                      <tr
                        key={`ip-${dev.id}`}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-3 pr-4 whitespace-nowrap align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                              {dev.ipAddress || '—'}
                            </span>
                            {dev.ipAddress && (
                              <button
                                type="button"
                                onClick={() => void handleCopyIp(dev.id, dev.ipAddress)}
                                aria-label={`Copier l'IP ${dev.ipAddress}`}
                                title="Copier l'adresse IP"
                                className="p-1 text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 cursor-pointer"
                              >
                                {isCopied ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                          <div className="mt-0.5 text-[11px] font-mono text-slate-400 dark:text-slate-500">
                            {dev.macAddress || 'MAC inconnue'} · {dev.wifiBand || 'Wi-Fi'}
                          </div>
                        </td>
                        <td className="py-3 pr-4 align-top whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {dev.category === 'bulb' ? (
                              <Lightbulb className={`w-3.5 h-3.5 shrink-0 ${dev.isOn ? 'text-amber-500' : 'text-slate-400'}`} />
                            ) : dev.category === 'sensor' ? (
                              <Radio className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                            ) : dev.category === 'camera' ? (
                              <Camera className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                            ) : dev.category === 'router' ? (
                              <Router className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            ) : dev.category === 'echo' ? (
                              <Speaker className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                            ) : (
                              <Plug className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            )}
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {dev.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                            {formatSourceLabel(dev.source, dev.model, dev.brand)}
                          </div>
                        </td>
                        <td className="py-3 pr-4 align-top">
                          {isEditingDesc ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                autoFocus
                                type="text"
                                maxLength={240}
                                value={editingDescValue}
                                aria-label={`Description pour ${dev.name}`}
                                placeholder="Ex: Prise congélateur sous-sol, IP fixe…"
                                onChange={(e) => setEditingDescValue(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleSaveDeviceDescription(dev.id);
                                  if (e.key === 'Escape') {
                                    setEditingDescId(null);
                                    setEditingDescValue('');
                                  }
                                }}
                                className="flex-1 min-w-[180px] rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                              />
                              <button
                                type="button"
                                disabled={isSavingDesc}
                                onClick={() => void handleSaveDeviceDescription(dev.id)}
                                className="rounded-md bg-sky-700 hover:bg-sky-800 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                              >
                                {isSavingDesc ? '…' : 'Enregistrer'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDescId(null);
                                  setEditingDescValue('');
                                }}
                                className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                              >
                                Annuler
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDescId(dev.id);
                                setEditingDescValue(dev.description || '');
                              }}
                              className="group inline-flex w-full items-start justify-between gap-2 text-left cursor-pointer"
                              title="Cliquez pour modifier la description"
                            >
                              <span
                                className={
                                  dev.description
                                    ? 'text-slate-700 dark:text-slate-300'
                                    : 'italic text-slate-400 dark:text-slate-500'
                                }
                              >
                                {dev.description || 'Ajouter une description…'}
                              </span>
                              <Pencil className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-300 group-hover:text-sky-600 dark:text-slate-600 dark:group-hover:text-cyan-400" />
                            </button>
                          )}
                        </td>
                        <td className="py-3 pr-4 align-top text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {dev.room || '—'}
                        </td>
                        <td className="py-3 align-top text-right whitespace-nowrap">
                          <span
                            className={
                              dev.status === 'online'
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : dev.status === 'standby'
                                  ? 'text-amber-700 dark:text-amber-400 font-medium'
                                  : 'text-red-700 dark:text-red-400 font-medium'
                            }
                          >
                            {dev.status === 'online' ? 'Connecté' : dev.status === 'standby' ? 'Restreint' : 'Hors ligne'}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Wi-Fi devices */}
      {!isCategoryFiltered && (filter === 'all' || filter === 'network') && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Router className="w-4 h-4 text-slate-500" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Appareils Wi-Fi locaux
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Adresses IP/MAC détectées; vous pouvez renommer les appareils.
                </p>
              </div>
            </div>
          </div>

          <div className="mb-5 rounded-lg border border-sky-200 bg-sky-50/70 p-4 dark:border-sky-900 dark:bg-sky-950/20">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Utilisation de la bande passante
                </h3>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Classe les appareils par débit Wi-Fi entrant et sortant.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRefreshWifiTraffic()}
                disabled={!integrations?.hasGigaHubPassword || loadingWifiTraffic}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-sky-700 px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingWifiTraffic ? 'animate-spin' : ''}`} />
                Actualiser
              </button>
            </div>
            <form onSubmit={handleSaveGigaHub} className="mb-4 grid gap-2 sm:grid-cols-[1fr_1fr_1.2fr_auto]">
              <label className="text-[11px] text-slate-600 dark:text-slate-400">
                IP du routeur
                <input
                  type="text"
                  required
                  value={gigaHubHost}
                  onChange={(event) => setGigaHubHost(event.target.value)}
                  placeholder="192.168.2.1"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="text-[11px] text-slate-600 dark:text-slate-400">
                Utilisateur
                <input
                  type="text"
                  required
                  value={gigaHubUsername}
                  onChange={(event) => setGigaHubUsername(event.target.value)}
                  autoComplete="username"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="text-[11px] text-slate-600 dark:text-slate-400">
                Mot de passe administrateur du routeur
                <PasswordInput
                  required={!integrations?.hasGigaHubPassword}
                  value={gigaHubPassword}
                  onChange={(event) => setGigaHubPassword(event.target.value)}
                  autoComplete="new-password"
                  placeholder={integrations?.hasGigaHubPassword ? 'Laisser vide pour conserver' : ''}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <div className="flex items-end gap-2">
                <button
                  type="submit"
                  disabled={savingGigaHub}
                  className="rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-slate-700"
                >
                  {savingGigaHub ? 'Connexion…' : integrations?.hasGigaHubPassword ? 'Enregistrer' : 'Connecter'}
                </button>
                {integrations?.hasGigaHubPassword && (
                  <button
                    type="button"
                    onClick={() => void handleDisconnectGigaHub()}
                    disabled={savingGigaHub}
                    className="rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-700 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    Déconnecter
                  </button>
                )}
              </div>
            </form>
            {!integrations?.hasGigaHubPassword ? (
              <p className="mb-3 text-xs text-slate-600 dark:text-slate-400">
                Connexion directe au routeur, sans Home Assistant ni intégration à installer. Le mot de passe n’est jamais renvoyé à l’interface.
              </p>
            ) : null}
            {wifiTrafficError ? (
              <p role="alert" className="text-xs text-amber-800 dark:text-amber-300">
                {wifiTrafficError}
              </p>
            ) : wifiTraffic?.devices.length ? (
              <>
                <div className="mb-3 rounded-md bg-white/80 px-3 py-2 dark:bg-slate-900/70">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Appareil le plus actif
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {wifiTraffic.devices[0].name}
                    </span>
                    <span className="font-mono text-xs text-slate-600 dark:text-slate-400">
                      {wifiTraffic.devices[0].ip}
                    </span>
                    <span className="text-xs text-slate-700 dark:text-slate-300">
                      ↓ {formatMbps(wifiTraffic.devices[0].downloadMbps)} · ↑ {formatMbps(wifiTraffic.devices[0].uploadMbps)}
                    </span>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-sky-200 text-slate-500 dark:border-sky-900 dark:text-slate-400">
                        <th className="py-2 pr-3">Appareil</th>
                        <th className="py-2 pr-3">Adresse IP</th>
                        <th className="py-2 pr-3 text-right">Téléchargement</th>
                        <th className="py-2 text-right">Envoi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-sky-100 dark:divide-sky-900/60">
                      {wifiTraffic.devices.map((device) => (
                        <tr key={device.mac || device.ip}>
                          <td className="py-2 pr-3 font-medium text-slate-800 dark:text-slate-200">{device.name}</td>
                          <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-400">{device.ip}</td>
                          <td className="py-2 pr-3 text-right tabular-nums text-slate-700 dark:text-slate-300">{formatMbps(device.downloadMbps)}</td>
                          <td className="py-2 text-right tabular-nums text-slate-700 dark:text-slate-300">{formatMbps(device.uploadMbps)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                  Débit moyen depuis la lecture précédente · actualisé à {new Date(wifiTraffic.updatedAt).toLocaleTimeString('fr-CA')}. Les appareils sur les pods Wi-Fi Bell ne transmettent pas leurs débits.
                </p>
              </>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {!integrations?.hasGigaHubPassword
                  ? 'Saisissez les identifiants administrateur du Giga Hub pour détecter les clients Wi-Fi.'
                  : loadingWifiTraffic
                    ? 'Chargement des appareils et de leur débit…'
                    : wifiTraffic
                      ? 'Aucun client Wi-Fi actif avec une adresse IP disponible.'
                      : 'Connectez-vous au routeur pour afficher ses clients Wi-Fi.'}
              </p>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-3 w-8">
                    <input
                      type="checkbox"
                      aria-label="Sélectionner tous les appareils réseau"
                      checked={
                        networkDevices.length > 0 &&
                        networkDevices.every((d) => selectedDeviceIds.includes(d.id))
                      }
                      onChange={() => {
                        const netIds = networkDevices.map((d) => d.id);
                        const allSelected =
                          netIds.length > 0 && netIds.every((id) => selectedDeviceIds.includes(id));
                        if (allSelected) {
                          const netSet = new Set(netIds);
                          setSelectedDeviceIds((prev) => prev.filter((id) => !netSet.has(id)));
                        } else {
                          setSelectedDeviceIds((prev) => Array.from(new Set([...prev, ...netIds])));
                        }
                      }}
                      className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 pr-4">Appareil</th>
                  <th className="py-2.5 pr-4">Adresse IP</th>
                  <th className="py-2.5 pr-4">MAC</th>
                  <th className="py-2.5 pr-4">Source</th>
                  <th className="py-2.5 pr-4 text-right">Signal</th>
                  <th className="py-2.5 pr-4">État</th>
                  <th className="py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {networkDevices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      Aucun équipement réseau détecté pour ce filtre.
                    </td>
                  </tr>
                ) : (
                  networkDevices.map((dev) => {
                    const isChecked = selectedDeviceIds.includes(dev.id);
                    return (
                      <tr
                        key={dev.id}
                        className={`transition-colors ${
                          isChecked
                            ? 'bg-sky-50/70 dark:bg-sky-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <td className="py-2.5 pr-3">
                          <input
                            type="checkbox"
                            aria-label={`Sélectionner ${dev.name}`}
                            checked={isChecked}
                            onChange={() => toggleDeviceSelected(dev.id)}
                            className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                          />
                        </td>
                        <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {editingDeviceId === dev.id ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                autoFocus
                                maxLength={80}
                                value={editingDeviceName}
                                aria-label={`Nouveau nom pour ${dev.name}`}
                                onChange={(e) => setEditingDeviceName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void handleSaveDeviceName(dev.id);
                                  if (e.key === 'Escape') setEditingDeviceId(null);
                                }}
                                className="w-40 px-2 py-1 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded"
                              />
                              <button type="button" onClick={() => void handleSaveDeviceName(dev.id)} className="text-sky-700 dark:text-sky-300 cursor-pointer">
                                Enregistrer
                              </button>
                              <button type="button" onClick={() => setEditingDeviceId(null)} className="text-slate-500 cursor-pointer">
                                Annuler
                              </button>
                              {renameError && <span role="alert" className="text-red-600">{renameError}</span>}
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span>{dev.name}</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDeviceId(dev.id);
                                  setEditingDeviceName(dev.name);
                                  setRenameError('');
                                }}
                                aria-label={`Renommer ${dev.name}`}
                                className="text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                              >
                                Renommer
                              </button>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {dev.ipAddress}
                        </td>
                        <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {dev.macAddress}
                        </td>
                        <td className="py-2.5 pr-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatSourceLabel(dev.source, '')}
                        </td>
                        <td className="py-2.5 pr-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {dev.signalDbm} dBm
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap">
                          <span
                            className={
                              dev.status === 'online'
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : dev.status === 'standby'
                                ? 'text-amber-700 dark:text-amber-400 font-medium'
                                : 'text-red-700 dark:text-red-400 font-medium'
                            }
                          >
                            {dev.status === 'online' ? 'Connecté' : dev.status === 'standby' ? 'Restreint' : 'Hors ligne'}
                          </span>
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {(dev.brand === 'tapo' || dev.brand === 'tplink' || dev.brand === 'alexa') &&
                              (dev.category === 'plug' || dev.category === 'bulb') && (
                                <button
                                  type="button"
                                  disabled={controllingDeviceId === dev.id}
                                  onClick={() => void handleDeviceControl(dev.id, { isOn: !dev.isOn })}
                                  className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
                                    dev.isOn
                                      ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                                  }`}
                                >
                                  {controllingDeviceId === dev.id ? '…' : dev.isOn ? 'Allumé' : 'Éteint'}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => openEditDeviceModal(dev)}
                              className="p-1 text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 cursor-pointer"
                              title={`Modifier ${dev.name}`}
                              aria-label={`Modifier ${dev.name}`}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(deletingDeviceIds[dev.id])}
                              onClick={() => void handleDeleteSingleDevice(dev)}
                              className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 cursor-pointer"
                              aria-label={`Supprimer ${dev.name}`}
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
      )}

      {/* Modal Tapo Cloud Credentials */}
      {showTapoModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Synchroniser Compte TP-Link Tapo
              </h3>
              <button
                type="button"
                onClick={() => setShowTapoModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Connectez votre identifiant TP-Link ID (le même que dans l’application Tapo) pour importer et contrôler automatiquement toutes vos prises, ampoules, capteurs et caméras Tapo.
            </p>
            <form onSubmit={handleTapoSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  E-mail du compte TP-Link / Tapo
                </label>
                <input
                  type="email"
                  required
                  value={tapoEmail}
                  onChange={(e) => setTapoEmail(e.target.value)}
                  placeholder="vous@exemple.com"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Mot de passe TP-Link / Tapo {integrations?.hasTapoPassword ? '(laisser vide pour conserver)' : ''}
                </label>
                <PasswordInput
                  required={!integrations?.hasTapoPassword}
                  value={tapoPassword}
                  onChange={(e) => setTapoPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Compte Caméra RTSP par défaut (optionnel)
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Dans l’app Tapo : Paramètres caméra → Avancés → Compte de la caméra.
                </p>
                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    value={camDefUser}
                    onChange={(e) => setCamDefUser(e.target.value)}
                    placeholder="Identifiant caméra"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                  <PasswordInput
                    value={camDefPass}
                    onChange={(e) => setCamDefPass(e.target.value)}
                    placeholder="Mot de passe caméra"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {integrations?.hasTapoPassword ? (
                  confirmingDisconnectTapo ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={syncingTapo}
                        onClick={() => void handleDisconnectTapo()}
                        className="px-3 py-2 text-xs font-medium bg-red-700 hover:bg-red-800 text-white rounded-lg disabled:opacity-50 cursor-pointer"
                      >
                        Confirmer
                      </button>
                      <button
                        type="button"
                        disabled={syncingTapo}
                        onClick={() => setConfirmingDisconnectTapo(false)}
                        className="px-2.5 py-2 text-xs text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-lg cursor-pointer"
                      >
                        Annuler
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={syncingTapo}
                      onClick={() => setConfirmingDisconnectTapo(true)}
                      className="px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      Déconnecter
                    </button>
                  )
                ) : (
                  <span />
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowTapoModal(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={syncingTapo}
                    className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                  >
                    {syncingTapo ? 'Synchronisation...' : 'Synchroniser mes appareils'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Add & Sync Device */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Ajouter &amp; synchroniser un appareil Wi-Fi
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              L’appareil sera sondé sur votre Wi-Fi local puis lié automatiquement à TP-Link Tapo, Kasa LAN ou Amazon Alexa Smart Home s’il est déjà associé à votre compte (l’appairage initial Bluetooth d’un appareil neuf se fait dans l’app Tapo/Alexa).
            </p>
            {addDeviceError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-300">{addDeviceError}</p>
            )}
            <form onSubmit={handleAddSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom exact dans l’application</label>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="ex. Lumière Salon, Tapo P110 ou Caméra Entrée"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Application / Écosystème</label>
                  <select
                    value={newBrand}
                    onChange={(e) => {
                      const next = e.target.value as DeviceBrand;
                      setNewBrand(next);
                      if (next === 'camera') setNewCategory('camera');
                      else if (newCategory === 'camera') setNewCategory('bulb');
                    }}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="tapo">TP-Link Tapo</option>
                    <option value="tplink">TP-Link Kasa / Réseau</option>
                    <option value="alexa">Amazon Alexa Smart Home</option>
                    <option value="camera">Caméra Wi-Fi (RTSP / ONVIF)</option>
                    <option value="wifi_client">Client Wi-Fi</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Catégorie</label>
                  <select
                    value={newCategory}
                    onChange={(e) => {
                      const next = e.target.value as DeviceCategory;
                      setNewCategory(next);
                      if (next === 'camera') setNewBrand('camera');
                    }}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="bulb">Ampoule / Lumière</option>
                    <option value="plug">Prise / Interrupteur</option>
                    <option value="camera">Caméra Wi-Fi</option>
                    <option value="sensor">Capteur T100</option>
                    <option value="echo">Enceinte Echo</option>
                    <option value="router">Routeur / Répéteur</option>
                    <option value="client">PC / Mobile / TV</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Pièce</label>
                  <input
                    value={newRoom}
                    onChange={(e) => setNewRoom(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Modèle (optionnel)</label>
                  <input
                    value={newModel}
                    onChange={(e) => setNewModel(e.target.value)}
                    placeholder="L530, P110, C200..."
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">IP Locale (optionnel)</label>
                  <input
                    value={newIp}
                    onChange={(e) => setNewIp(e.target.value)}
                    placeholder="Auto si vide"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Adresse MAC (optionnel)</label>
                  <input
                    value={newMac}
                    onChange={(e) => setNewMac(e.target.value)}
                    placeholder="Auto si vide"
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              {(newBrand === 'camera' || newCategory === 'camera') && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Camera className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                    <span>Paramètres flux caméra</span>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Flux RTSP</label>
                    <input
                      value={newStreamUrl}
                      onChange={(e) => setNewStreamUrl(e.target.value)}
                      placeholder="rtsp://192.168.2.x:554/stream1"
                      className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Snapshot (optionnel)</label>
                    <input
                      value={newSnapshotUrl}
                      onChange={(e) => setNewSnapshotUrl(e.target.value)}
                      placeholder="http://192.168.2.x/snapshot.jpg"
                      className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Utilisateur caméra</label>
                      <input
                        value={newAuthUser}
                        onChange={(e) => setNewAuthUser(e.target.value)}
                        placeholder="Compte caméra Tapo"
                        className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Mot de passe caméra</label>
                      <PasswordInput
                        value={newAuthPass}
                        onChange={(e) => setNewAuthPass(e.target.value)}
                        placeholder="••••••••"
                        className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Bande Wi-Fi</label>
                <select
                  value={newBand}
                  onChange={(e) => setNewBand(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="2.4 GHz">2.4 GHz</option>
                  <option value="5 GHz">5 GHz</option>
                  <option value="Ethernet">Ethernet</option>
                  <option value="Cloud Alexa">Cloud Alexa</option>
                </select>
              </div>

              {deviceGroups.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Assigner à des groupes (optionnel)</label>
                  <div className="flex flex-wrap gap-2">
                    {deviceGroups.map((grp) => {
                      const checked = newGroups.includes(grp.name);
                      return (
                        <label
                          key={grp.id}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs cursor-pointer ${
                            checked
                              ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setNewGroups((prev) =>
                                prev.includes(grp.name)
                                  ? prev.filter((g) => g !== grp.name)
                                  : [...prev, grp.name]
                              )
                            }
                            className="accent-sky-700"
                          />
                          <span>{grp.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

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
                  disabled={addingDevice}
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                >
                  {addingDevice ? 'Synchronisation…' : 'Ajouter et synchroniser'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Edit & Adjust Device */}
      {editModalDevice && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Modifier &amp; ajuster l’appareil
              </h3>
              <button
                type="button"
                onClick={() => setEditModalDevice(null)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Si vous renommez l’appareil, SysNest tente de synchroniser le nouveau nom avec votre compte TP-Link Tapo Cloud et Amazon Alexa lorsqu’ils sont liés.
            </p>
            {editDeviceError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-300">{editDeviceError}</p>
            )}
            <form onSubmit={handleEditDeviceSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom</label>
                <input
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Écosystème</label>
                  <select
                    value={editBrand}
                    onChange={(e) => setEditBrand(e.target.value as DeviceBrand)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="tapo">TP-Link Tapo</option>
                    <option value="tplink">TP-Link Kasa / Réseau</option>
                    <option value="alexa">Amazon Alexa Smart Home</option>
                    <option value="camera">Caméra Wi-Fi (RTSP / ONVIF)</option>
                    <option value="wifi_client">Client Wi-Fi</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Catégorie</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value as DeviceCategory)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="bulb">Ampoule / Lumière</option>
                    <option value="plug">Prise / Interrupteur</option>
                    <option value="camera">Caméra Wi-Fi</option>
                    <option value="sensor">Capteur T100</option>
                    <option value="echo">Enceinte Echo</option>
                    <option value="router">Routeur / Répéteur</option>
                    <option value="client">PC / Mobile / TV</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Pièce</label>
                  <input
                    value={editRoom}
                    onChange={(e) => setEditRoom(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Modèle</label>
                  <input
                    value={editModel}
                    onChange={(e) => setEditModel(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">IP Locale</label>
                  <input
                    value={editIp}
                    onChange={(e) => setEditIp(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Adresse MAC</label>
                  <input
                    value={editMac}
                    onChange={(e) => setEditMac(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Bande Wi-Fi</label>
                <select
                  value={editBand}
                  onChange={(e) => setEditBand(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="2.4 GHz">2.4 GHz</option>
                  <option value="5 GHz">5 GHz</option>
                  <option value="Ethernet">Ethernet</option>
                  <option value="Cloud Alexa">Cloud Alexa</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Description</label>
                <input
                  value={editDescription}
                  maxLength={240}
                  onChange={(e) => setEditDescription(e.target.value)}
                  placeholder="Ex: Emplacement exact, usage, IP fixe réservée…"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              {(editBrand === 'camera' || editCategory === 'camera') && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Flux RTSP</label>
                    <input
                      value={editStreamUrl}
                      onChange={(e) => setEditStreamUrl(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">URL Snapshot</label>
                    <input
                      value={editSnapshotUrl}
                      onChange={(e) => setEditSnapshotUrl(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Utilisateur caméra</label>
                      <input
                        value={editAuthUser}
                        onChange={(e) => setEditAuthUser(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nouveau mot de passe</label>
                      <PasswordInput
                        value={editAuthPass}
                        onChange={(e) => setEditAuthPass(e.target.value)}
                        placeholder={editModalDevice.hasAuthPass ? 'Laisser vide pour conserver' : '••••••••'}
                        className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                </div>
              )}

              {deviceGroups.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Groupes assignés</label>
                  <div className="flex flex-wrap gap-2">
                    {deviceGroups.map((grp) => {
                      const checked = editGroups.includes(grp.name);
                      return (
                        <label
                          key={grp.id}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs cursor-pointer ${
                            checked
                              ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setEditGroups((prev) =>
                                prev.includes(grp.name)
                                  ? prev.filter((g) => g !== grp.name)
                                  : [...prev, grp.name]
                              )
                            }
                            className="accent-sky-700"
                          />
                          <span>{grp.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditModalDevice(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEditDevice}
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                >
                  {savingEditDevice ? 'Enregistrement…' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Create / Edit Group */}
      {groupModalMode && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {groupModalMode === 'edit' ? 'Modifier le groupe' : 'Créer un groupe'}
              </h3>
              <button
                type="button"
                onClick={closeGroupModal}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Regroupez vos ampoules, prises, caméras et enceintes pour les piloter en un clic. Les changements sont aussi envoyés à Amazon Alexa et TP-Link Tapo lorsque leurs comptes sont connectés et le prennent en charge.
            </p>
            {groupModalError && (
              <p role="alert" className="text-xs text-red-700 dark:text-red-300">{groupModalError}</p>
            )}
            <form onSubmit={handleSaveGroupSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom du groupe</label>
                <input
                  required
                  maxLength={60}
                  value={groupNameInput}
                  onChange={(e) => setGroupNameInput(e.target.value)}
                  placeholder="ex. Salon, Chambre, Extérieur…"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              {groupModalMode === 'create' && (
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={groupSyncCloud}
                    onChange={(e) => setGroupSyncCloud(e.target.checked)}
                    className="accent-sky-700"
                  />
                  <span>Synchroniser automatiquement avec les comptes Alexa &amp; Tapo liés</span>
                </label>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Appareils du groupe ({groupMemberIds.length})
                  </label>
                  <div className="flex items-center gap-2">
                    {(() => {
                      const visibleModalDevices = devices.filter((d) => {
                        if (groupDeviceCatFilter !== 'all' && d.category !== groupDeviceCatFilter) return false;
                        const q = groupDeviceSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          d.name.toLowerCase().includes(q) ||
                          d.room.toLowerCase().includes(q) ||
                          d.brand.toLowerCase().includes(q) ||
                          d.category.toLowerCase().includes(q)
                        );
                      });
                      const allVisibleChecked =
                        visibleModalDevices.length > 0 &&
                        visibleModalDevices.every((d) => groupMemberIds.includes(d.id));
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            const ids = visibleModalDevices.map((d) => d.id);
                            if (allVisibleChecked) {
                              const removeSet = new Set(ids);
                              setGroupMemberIds((prev) => prev.filter((id) => !removeSet.has(id)));
                            } else {
                              setGroupMemberIds((prev) => Array.from(new Set([...prev, ...ids])));
                            }
                          }}
                          className="text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                        >
                          {allVisibleChecked ? 'Tout décocher' : 'Tout cocher'}
                        </button>
                      );
                    })()}
                    <input
                      type="search"
                      value={groupDeviceSearch}
                      onChange={(e) => setGroupDeviceSearch(e.target.value)}
                      placeholder="Filtrer les appareils…"
                      className="w-40 px-2.5 py-1 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: 'Tous' },
                      { id: 'bulb', label: 'Lumières' },
                      { id: 'plug', label: 'Prises' },
                      { id: 'sensor', label: 'Capteurs' },
                      { id: 'camera', label: 'Caméras' },
                    ] as const
                  ).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setGroupDeviceCatFilter(cat.id)}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                        groupDeviceCatFilter === cat.id
                          ? 'bg-sky-700 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
                <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                  {devices
                    .filter((d) => {
                      if (groupDeviceCatFilter !== 'all' && d.category !== groupDeviceCatFilter) return false;
                      const q = groupDeviceSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        d.name.toLowerCase().includes(q) ||
                        d.room.toLowerCase().includes(q) ||
                        d.brand.toLowerCase().includes(q) ||
                        d.category.toLowerCase().includes(q)
                      );
                    })
                    .map((dev) => {
                      const checked = groupMemberIds.includes(dev.id);
                      return (
                        <label
                          key={dev.id}
                          className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setGroupMemberIds((prev) =>
                                  prev.includes(dev.id)
                                    ? prev.filter((id) => id !== dev.id)
                                    : [...prev, dev.id]
                                )
                              }
                              className="accent-sky-700 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                                {dev.name}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                                {dev.brand.toUpperCase()} · {dev.category}{dev.room ? ` · ${dev.room}` : ''}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-medium shrink-0 ${
                              dev.status === 'online'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-slate-400'
                            }`}
                          >
                            {dev.status === 'online' ? 'En ligne' : 'Hors ligne'}
                          </span>
                        </label>
                      );
                    })}
                </div>
              </div>

              {/* Synchronization Settings (Brightness, Color Temperature, Color, Schedule Hours) */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Synchronisation (luminosité, température, couleur, heures)
                  </span>
                </div>

                {/* Brightness */}
                <div className="space-y-1.5">
                  <label className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <span className="inline-flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={groupSyncBrightnessEnabled}
                        onChange={(e) => setGroupSyncBrightnessEnabled(e.target.checked)}
                        className="accent-sky-700"
                      />
                      <span>Synchroniser la luminosité</span>
                    </span>
                    {groupSyncBrightnessEnabled && (
                      <span className="font-mono tabular-nums text-[11px]">{groupSyncBrightness}%</span>
                    )}
                  </label>
                  {groupSyncBrightnessEnabled && (
                    <input
                      type="range"
                      min={5}
                      max={100}
                      value={groupSyncBrightness}
                      onChange={(e) => setGroupSyncBrightness(Number(e.target.value))}
                      className="w-full accent-sky-700 cursor-pointer"
                    />
                  )}
                </div>

                {/* Temperature or Color */}
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    {(
                      [
                        { id: 'none', label: 'Aucun' },
                        { id: 'temp', label: 'Température (K)' },
                        { id: 'color', label: 'Couleur' },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => setGroupSyncColorMode(mode.id)}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-medium border transition-colors cursor-pointer ${
                          groupSyncColorMode === mode.id
                            ? 'border-sky-600 bg-sky-700 text-white'
                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>

                  {groupSyncColorMode === 'temp' && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-500 dark:text-slate-400">Chaud → Froid</span>
                        <span className="font-mono tabular-nums text-slate-700 dark:text-slate-200">
                          {groupSyncColorTemp} K
                        </span>
                      </div>
                      <input
                        type="range"
                        min={2200}
                        max={6500}
                        step={100}
                        value={groupSyncColorTemp}
                        onChange={(e) => setGroupSyncColorTemp(Number(e.target.value))}
                        className="w-full accent-amber-500 cursor-pointer"
                      />
                      <div className="flex items-center gap-1.5">
                        {WHITE_TEMP_PRESETS.map((preset) => (
                          <button
                            key={preset.temp}
                            type="button"
                            onClick={() => setGroupSyncColorTemp(preset.temp)}
                            className={`rounded border px-2 py-0.5 text-[10px] font-medium cursor-pointer ${
                              groupSyncColorTemp === preset.temp
                                ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {preset.label} ({preset.temp} K)
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {groupSyncColorMode === 'color' && (
                    <div className="flex flex-wrap items-center gap-2">
                      {COLOR_SWATCHES.map((swatch) => (
                        <button
                          key={swatch.hex}
                          type="button"
                          title={swatch.label}
                          onClick={() => setGroupSyncColorHex(swatch.hex)}
                          className={`h-5 w-5 rounded-full border-2 cursor-pointer transition-transform ${
                            groupSyncColorHex.toLowerCase() === swatch.hex.toLowerCase()
                              ? 'border-sky-600 scale-110'
                              : 'border-white/70'
                          }`}
                          style={{ backgroundColor: swatch.hex }}
                        />
                      ))}
                      <input
                        type="color"
                        value={groupSyncColorHex}
                        onChange={(e) => setGroupSyncColorHex(e.target.value)}
                        aria-label="Couleur personnalisée du groupe"
                        className="h-6 w-8 rounded border-0 bg-transparent p-0 cursor-pointer"
                      />
                      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {groupSyncColorHex.toUpperCase()}
                      </span>
                    </div>
                  )}
                </div>

                {/* Schedule / Hours */}
                <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={groupScheduleEnabled}
                      onChange={(e) => setGroupScheduleEnabled(e.target.checked)}
                      className="accent-sky-700"
                    />
                    <Clock className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Synchroniser les heures (allumage / extinction auto)</span>
                  </label>

                  {groupScheduleEnabled && (
                    <div className="space-y-2.5 pl-5">
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Allumer à
                          </label>
                          <input
                            type="time"
                            value={groupOnTime}
                            onChange={(e) => setGroupOnTime(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                            Éteindre à
                          </label>
                          <input
                            type="time"
                            value={groupOffTime}
                            onChange={(e) => setGroupOffTime(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'].map((dayLabel, dayIdx) => {
                          const active = groupScheduleDays.includes(dayIdx);
                          return (
                            <button
                              key={dayLabel}
                              type="button"
                              onClick={() =>
                                setGroupScheduleDays((prev) =>
                                  prev.includes(dayIdx)
                                    ? prev.filter((d) => d !== dayIdx)
                                    : [...prev, dayIdx]
                                )
                              }
                              className={`rounded-md px-2 py-1 text-[10px] font-medium border transition-colors cursor-pointer ${
                                active
                                  ? 'border-sky-600 bg-sky-700 text-white'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              {dayLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {(groupSyncBrightnessEnabled || groupSyncColorMode !== 'none') && (
                  <label className="flex items-center gap-2 pt-1 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={groupApplyNow}
                      onChange={(e) => setGroupApplyNow(e.target.checked)}
                      className="accent-sky-700"
                    />
                    <span>Appliquer immédiatement aux appareils sélectionnés</span>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div>
                  {groupModalMode === 'edit' && editingGroup && (
                    confirmDeleteGroup ? (
                      <div className="inline-flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-red-700 dark:text-red-300">
                          Supprimer ?
                        </span>
                        <button
                          type="button"
                          disabled={deletingGroup}
                          onClick={() => void handleDeleteGroupConfirm()}
                          className="px-2.5 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                        >
                          {deletingGroup ? 'Suppression…' : 'Confirmer'}
                        </button>
                        <button
                          type="button"
                          disabled={deletingGroup}
                          onClick={() => setConfirmDeleteGroup(false)}
                          className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          Non
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteGroup(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Supprimer le groupe</span>
                      </button>
                    )
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeGroupModal}
                    className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={savingGroup}
                    className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                  >
                    {savingGroup
                      ? 'Enregistrement…'
                      : groupModalMode === 'edit'
                        ? 'Enregistrer le groupe'
                        : 'Créer le groupe'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

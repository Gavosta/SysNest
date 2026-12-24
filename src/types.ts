export type UserRole = 'admin' | 'member';
export type ClientPlatform = 'Windows' | 'Mobile' | 'Tablette' | 'Navigateur';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
}

export interface ConnectedClient {
  clientId: string;
  username: string;
  displayName: string;
  platform: ClientPlatform;
  ip: string;
  viaTailscale: boolean;
  connectedAt: string;
}

export type DeviceBrand = 'tapo' | 'tplink' | 'alexa' | 'camera' | 'wifi_client';
export type DeviceCategory = 'plug' | 'bulb' | 'sensor' | 'router' | 'echo' | 'camera' | 'client';
export type DeviceStatus = 'online' | 'offline' | 'standby';
export type QosPriority = 'normal' | 'high' | 'blocked';

export type DeviceSource = 'lan_scan' | 'tapo_cloud' | 'kasa_lan' | 'onvif' | 'manual';

export interface HomeDevice {
  id: number;
  name: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  ipAddress: string;
  macAddress: string;
  status: DeviceStatus;
  isOn: boolean;
  powerWatts: number;
  brightness: number;
  colorTemp: number;
  colorHex: string;
  hue: number | null;
  saturation: number | null;
  signalDbm: number;
  wifiBand: string;
  bandwidthMbps: number;
  streamUrl: string;
  snapshotUrl: string;
  motionEnabled: boolean;
  privacyMode: boolean;
  ptzPan: number;
  ptzTilt: number;
  nightMode: boolean;
  qosPriority: QosPriority;
  source: DeviceSource;
  externalId: string;
  model: string;
  groups: string[];
  authUser: string;
  hasAuthPass: boolean;
  description?: string;
  updatedAt: string;
  syncDetail?: string;
  syncNotes?: string[];
}

export interface TelevisionDevice {
  id: number;
  name: string;
  brand: 'fire_tv' | 'samsung';
  ipAddress: string;
  macAddress: string;
  paired: boolean;
}

export interface CameraRecordingDisk {
  mount: string;
  totalBytes: number;
  freeBytes: number;
  writable: boolean;
}

export interface CameraRecording {
  id: number;
  cameraId: number;
  cameraName: string;
  fileName: string;
  storageMount: string;
  status: 'recording' | 'complete' | 'error' | 'interrupted';
  startedAt: string;
  endedAt: string | null;
  sizeBytes: number;
  error: string;
  fileAvailable: boolean;
}

export interface CameraRecordingState {
  disks: CameraRecordingDisk[];
  storageMount: string;
  recordings: CameraRecording[];
}

export interface PhoneSmsMessage {
  sourceId: string;
  address: string;
  body: string;
  date: number;
  direction: 'incoming' | 'outgoing';
}

export interface PhoneNotification {
  sourceId: string;
  packageName: string;
  appName: string;
  title: string;
  body: string;
  date: number;
}

export interface PhoneApp {
  packageName: string;
  label: string;
}

export interface PhoneAppLaunchResult {
  id: string;
  packageName: string;
  ok: boolean;
  error: string;
}

export interface IntegrationsStatus {
  tapoEmail: string;
  hasTapoPassword: boolean;
  cameraDefaultUser: string;
  hasCameraDefaultPass: boolean;
  homeAssistantUrl: string;
  hasHomeAssistantToken: boolean;
  hasAlexaAccount: boolean;
  gigaHubHost: string;
  gigaHubUsername: string;
  hasGigaHubPassword: boolean;
  lastLanScanAt: string | null;
  lastTapoSyncAt: string | null;
  isCloudSandbox: boolean;
  localSubnets: Array<{ name: string; address: string; cidr: string }>;
}

export interface PlayOnMonitoring {
  serverName: string;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  updateCheckedAt: string;
  updateSource: 'github' | 'local';
  releaseUrl: string;
  startedAt: number;
  startedAtIso: string;
  uptimeSeconds: number;
  downloadBytesPerSec: number;
  uploadBytesPerSec: number;
  totalDownloadBytes: number;
  totalUploadBytes: number;
  connectedUsers: Array<{
    displayName: string;
    deviceName: string;
    deviceType: string;
    lastSeenAt: number;
    isPlaying: boolean;
    currentMediaTitle?: string;
  }>;
  activeStreams: number;
  ram?: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
  };
  storageDisks?: Array<{
    id: string;
    mountLabel: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
  }>;
}

export interface StreamBridgeUsage {
  trackCount: number;
  playlistCount: number;
  providerCount: number;
  isPlaying: boolean;
  uptimeSec: number;
  reportedAt: string;
}

export interface StreamBridgeIntegrationStatus {
  configured: boolean;
  hasReport: boolean;
}

export interface HomeAssistantMediaPlayer {
  entityId: string;
  name: string;
  state: string;
  volumeLevel: number | null;
  canSetVolume: boolean;
}

export interface AlexaRemoteDevice {
  serialNumber: string;
  name: string;
  model: string;
  online: boolean;
  controllable: boolean;
}

export interface AlexaSmarthomeDevice {
  entityId: string;
  applianceId: string;
  endpointId: string;
  name: string;
  description: string;
  manufacturer: string;
  model: string;
  category: 'bulb' | 'plug' | 'switch' | 'other';
  online: boolean;
  enabled: boolean;
  isOn: boolean | null;
  brightness: number | null;
  colorTemp: number | null;
  colorHex: string | null;
  hue: number | null;
  saturation: number | null;
  supportsPower: boolean;
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
  supportsColor: boolean;
  groups: string[];
}

export interface GroupSyncConfig {
  brightness: number | null;
  colorMode: 'none' | 'temp' | 'color';
  colorTemp: number | null;
  colorHex: string | null;
  scheduleEnabled: boolean;
  onTime: string;
  offTime: string;
  days: number[];
}

export interface DeviceGroupSummary {
  id: string;
  externalId: string;
  name: string;
  ecosystem: 'tapo' | 'alexa' | 'home_assistant' | 'local';
  deviceCount: number;
  onlineCount: number;
  activeCount: number;
  controllableCount: number;
  deviceIds: number[];
  alexaEntityIds: string[];
  syncConfig?: GroupSyncConfig | null;
  updatedAt: string;
}

export interface GroupSyncResult {
  ecosystem: 'alexa' | 'tapo';
  synced: boolean;
  detail: string;
}

export interface AlexaRemoteStatus {
  configured: boolean;
  connected: boolean;
  loginState: 'idle' | 'waiting' | 'connected' | 'error';
  loginUrl: string | null;
  error: string;
  amazonPage: string;
}

export type AlexaRemoteCommand = 'volume' | 'play' | 'pause' | 'next' | 'previous';

export interface WifiTrafficDevice {
  name: string;
  ip: string;
  mac: string;
  band: string | null;
  downloadMbps: number | null;
  uploadMbps: number | null;
  downloadedGb: number | null;
  uploadedGb: number | null;
  signalDbm: number | null;
}

export interface WifiTrafficSummary {
  source: string;
  updatedAt: string;
  devices: WifiTrafficDevice[];
}

export interface NetworkScanSummary {
  discoveredCount: number;
  addedCount: number;
  updatedCount: number;
  pendingNewCount?: number;
  tapoCount: number;
  tplinkCount: number;
  cameraCount: number;
  alexaCount: number;
  scannedSubnets: string[];
  isCloudSandbox: boolean;
  notes: string[];
}

export interface DiscoveredDeviceCandidate {
  id: number;
  macAddress: string;
  ipAddress: string;
  name: string;
  suggestedBrand: DeviceBrand;
  suggestedCategory: DeviceCategory;
  model: string;
  vendor: string;
  protocol: string;
  confidence: 'high' | 'medium' | 'low';
  ports: number[];
  externalId: string;
  streamUrl: string;
  status: 'pending' | 'added' | 'ignored';
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface DiscoveryState {
  candidates: DiscoveredDeviceCandidate[];
  autoScanEnabled: boolean;
  lastScanAt: string | null;
  isCloudSandbox: boolean;
  localSubnets: Array<{ name: string; address: string; cidr: string }>;
}

export interface AlexaRoutine {
  id: number;
  name: string;
  triggerPhrase: string;
  echoDevice: string;
  actionsSummary: string;
  lastRunAt: string | null;
  enabled: boolean;
  source?: 'local' | 'alexa';
  externalId?: string;
}

export type SmartActionKind = 'shortcut' | 'automation';
export type SmartActionEcosystem = 'alexa' | 'tapo' | 'tplink';
export type SmartActionSyncState = 'synced' | 'unsupported' | 'error' | 'not_connected' | 'pending';

export type SmartActionEffectiveTime = {
  mode: 'always' | 'window';
  start?: string; // HH:MM
  end?: string;   // HH:MM
  days?: number[]; // 1 (Mon) .. 7 (Sun)
};

export type SmartActionTrigger =
  | {
      type: 'time';
      time: string; // HH:MM
      days: number[]; // 1..7
    }
  | {
      type: 'voice';
      phrase: string;
    }
  | {
      type: 'device_state';
      deviceId: number;
      deviceName?: string;
      event: 'turned_on' | 'turned_off' | 'motion_detected';
    }
  | {
      type: 'manual';
    };

export type SmartActionCondition =
  | {
      type: 'device_state';
      deviceId: number;
      deviceName?: string;
      expect: 'on' | 'off' | 'privacy_on' | 'privacy_off';
    }
  | {
      type: 'time_range';
      start: string;
      end: string;
      days: number[];
    };

export type SmartActionStep =
  | {
      type: 'device';
      deviceId: number;
      deviceName?: string;
      power?: 'on' | 'off' | 'toggle';
      brightness?: number;
      colorTemp?: number;
      colorHex?: string;
      privacyMode?: boolean;
      motionEnabled?: boolean;
      nightMode?: boolean;
    }
  | {
      type: 'group';
      groupId: string;
      groupName?: string;
      power?: 'on' | 'off';
      brightness?: number;
      colorHex?: string;
    }
  | {
      type: 'delay';
      seconds: number;
    }
  | {
      type: 'alexa_speak';
      echoDevice: string;
      message: string;
    }
  | {
      type: 'alexa_routine';
      routineId?: number;
      externalId?: string;
      routineName?: string;
    }
  | {
      type: 'shortcut';
      shortcutId: number;
      shortcutName?: string;
    };

export interface SmartActionSyncTargets {
  alexa: boolean;
  tapo: boolean;
  tplink: boolean;
}

export interface SmartActionEcosystemStatus {
  status: SmartActionSyncState;
  detail: string;
  externalId?: string;
  syncedAt?: string;
}

export interface SmartActionSyncStatusMap {
  alexa?: SmartActionEcosystemStatus;
  tapo?: SmartActionEcosystemStatus;
  tplink?: SmartActionEcosystemStatus;
}

export interface SmartAction {
  id: number;
  name: string;
  kind: SmartActionKind;
  icon: string;
  enabled: boolean;
  effectiveTime: SmartActionEffectiveTime;
  triggers: SmartActionTrigger[];
  conditions: SmartActionCondition[];
  actions: SmartActionStep[];
  syncTargets: SmartActionSyncTargets;
  syncStatus: SmartActionSyncStatusMap;
  externalAlexaId: string;
  externalTapoId: string;
  lastRunAt: string | null;
  lastError: string;
  runCount: number;
  source: 'local' | 'alexa' | 'tapo';
  invalidActions?: boolean;
  invalidReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SmartActionLog {
  id: number;
  smartActionId: number | null;
  actionName: string;
  actionKind: SmartActionKind;
  triggerSource: 'manual' | 'schedule' | 'voice' | 'device' | 'api';
  actor: string;
  status: 'ok' | 'partial' | 'error';
  summary: string;
  createdAt: string;
}


export interface MediaItem {
  id: number;
  title: string;
  type: 'video' | 'music';
  artistOrDirector: string;
  albumOrSeries: string;
  genre: string;
  durationSec: number;
  filePath: string;
  coverUrl: string;
  resolutionOrBitrate: string;
  progressSec: number;
  isFavorite: boolean;
  playCount: number;
  createdAt: string;
}

export interface PlaybackSyncState {
  activeMediaId: number | null;
  isPlaying: boolean;
  positionSec: number;
  volume: number;
  targetDevice: string;
  updatedBy: string;
  updatedAt: string;
}

export interface MediaPlayHistoryItem {
  id: number;
  title: string;
  type: 'video' | 'music';
  playedAt: string;
}

export interface TailscaleConfig {
  tailnetHostname: string;
  funnelEnabled: boolean;
  funnelPort: number;
  exposeStreaming: boolean;
  exposeMusic: boolean;
  exposeCameras: boolean;
  exposeDomotics: boolean;
  windowsDataDir: string;
  githubRepo: string;
  releaseTag: string;
  updatedAt: string;
}

export interface ActivityLog {
  id: number;
  actor: string;
  clientType: string;
  category: string;
  message: string;
  createdAt: string;
}

export interface HostTelemetry {
  hostname: string;
  platform: string;
  arch: string;
  appVersion: string;
  appStartedAt: string;
  hostRestartedAt: string;
  cpuModel: string;
  cpuCores: number;
  cpuLoadPercent: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramPercent: number;
  uptimeSeconds: number;
  downloadMbps: number | null;
  uploadMbps: number | null;
  disks: Array<{
    mount: string;
    totalBytes: number;
    freeBytes: number;
  }>;
  localInterfaces: Array<{
    name: string;
    address: string;
    family: string;
  }>;
}

export interface MediaPlayHistoryItem {
  id: number;
  title: string;
  type: 'video' | 'music';
  playedAt: string;
}

export interface DashboardAnalytics {
  telemetry: HostTelemetry;
  counts: {
    devicesTotal: number;
    devicesOnline: number;
    camerasOnline: number;
    tapoActive: number;
    wifiClients: number;
    totalPowerWatts: number;
    totalBandwidthMbps: number;
    cloudFilesCount: number;
    cloudBytesUsed: number;
    mediaVideoCount: number;
    mediaMusicCount: number;
  };
  trafficSeries: Array<{
    hour: string;
    downloadMbps: number;
    uploadMbps: number;
  }>;
  storageBreakdown: Array<{
    label: string;
    gb: number;
    percent: number;
  }>;
}

export interface UserAccount {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: string;
}

export type ContainerCategory = 'web' | 'media' | 'cloud' | 'domotics' | 'infra' | 'other';
export type ContainerStatus = 'online' | 'degraded' | 'offline' | 'unknown';

export interface ContainerMonitor {
  id: number;
  name: string;
  containerName: string;
  category: ContainerCategory;
  httpsUrl: string;
  localPort: number;
  status: ContainerStatus;
  httpStatus: number;
  latencyMs: number;
  tlsValid: boolean;
  tlsIssuer: string;
  tlsExpiresAt: string;
  pageTitle: string;
  serverHeader: string;
  uptimeChecks: number;
  uptimeOk: number;
  lastError: string;
  notes: string;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DockerContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
}

export interface TailscaleConnectionInfo {
  detectedTailscale: boolean;
  detectedHostname: string | null;
  detectedUrl: string | null;
  serverFunnelUrl: string | null;
  tailscaleCliFound: boolean;
  funnelActive: boolean;
  detectedFunnelPort: number | null;
  currentHost: string;
  clientIp: string;
  protocol: string;
  hostnameMismatch: boolean;
}

export interface DesktopSettings {
  openAtLogin: boolean;
  minimizeToTray: boolean;
  startMinimized: boolean;
}

export interface SysNestDesktopBridge {
  isDesktop: true;
  getSettings: () => Promise<DesktopSettings>;
  updateSettings: (patch: Partial<DesktopSettings>) => Promise<DesktopSettings>;
  hideToTray: () => Promise<void>;
  quitApp: () => Promise<void>;
  onSettingsChanged: (listener: (settings: DesktopSettings) => void) => () => void;
}

declare global {
  interface Window {
    sysnestDesktop?: SysNestDesktopBridge;
  }
}

export type FirmwareStatus =
  | 'up_to_date'
  | 'update_available'
  | 'updating'
  | 'updated'
  | 'unsupported'
  | 'unreachable'
  | 'error';

export type FirmwareSource =
  | 'tapo_cloud'
  | 'tapo_local'
  | 'tapo_camera'
  | 'home_assistant'
  | 'alexa'
  | 'none';

export interface DeviceFirmwareInfo {
  deviceId: number;
  deviceName: string;
  brand: DeviceBrand;
  category: DeviceCategory;
  room: string;
  model: string;
  ipAddress: string;
  macAddress: string;
  deviceStatus: DeviceStatus;
  status: FirmwareStatus;
  currentVersion: string;
  latestVersion: string;
  releaseDate: string;
  releaseNote: string;
  canInstall: boolean;
  progressPercent: number | null;
  source: FirmwareSource;
  detail: string;
  haEntityId?: string;
  checkedAt: string;
}

export interface FirmwareScanResult {
  checkedAt: string | null;
  totalDevices: number;
  updatesAvailable: number;
  upToDate: number;
  updating: number;
  unsupported: number;
  errors: number;
  items: DeviceFirmwareInfo[];
}

export interface FirmwareInstallResult {
  ok: boolean;
  deviceId: number;
  status: FirmwareStatus;
  progressPercent: number | null;
  detail: string;
  item?: DeviceFirmwareInfo;
  updatedAt: string;
}


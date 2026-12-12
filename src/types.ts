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
  signalDbm: number;
  wifiBand: string;
  bandwidthMbps: number;
  streamUrl: string;
  snapshotUrl: string;
  motionEnabled: boolean;
  ptzPan: number;
  ptzTilt: number;
  nightMode: boolean;
  qosPriority: QosPriority;
  updatedAt: string;
}

export interface AlexaRoutine {
  id: number;
  name: string;
  triggerPhrase: string;
  echoDevice: string;
  actionsSummary: string;
  lastRunAt: string | null;
  enabled: boolean;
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

export interface CloudFile {
  id: number;
  name: string;
  relativePath: string;
  folder: string;
  isFolder: boolean;
  mimeType: string;
  sizeBytes: number;
  ownerUsername: string;
  sharedTailscale: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TailscaleConfig {
  tailnetHostname: string;
  funnelEnabled: boolean;
  funnelPort: number;
  exposeCloud: boolean;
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
  cpuModel: string;
  cpuCores: number;
  cpuLoadPercent: number;
  ramTotalGb: number;
  ramUsedGb: number;
  ramPercent: number;
  uptimeSeconds: number;
  localInterfaces: Array<{
    name: string;
    address: string;
    family: string;
  }>;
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
    streamingMbps: number;
    cloudMbps: number;
    iotMbps: number;
  }>;
  storageBreakdown: Array<{
    label: string;
    gb: number;
    percent: number;
  }>;
}

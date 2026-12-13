import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  GripVertical,
  HardDrive,
  type LucideIcon,
  MapPin,
  Plus,
  RefreshCw,
  Server,
  Sun,
  Trash2,
  Wifi,
} from 'lucide-react';
import { apiFetch, formatBytes, formatUptime } from '../lib/api';
import {
  defaultHomeWidgets,
  HOME_WIDGETS,
  moveHomeWidget,
  normalizeHomeWidgetLayout,
  type HomeWidgetId,
} from '../lib/homeDashboardLayout';
import type {
  ActivityLog,
  ContainerMonitor,
  DashboardAnalytics,
  HomeAssistantMediaPlayer,
  HomeDevice,
  IntegrationsStatus,
  PlayOnMonitoring,
  StreamBridgeIntegrationStatus,
  StreamBridgeUsage,
  WifiTrafficSummary,
} from '../types';

type DestinationTab = 'analytics' | 'domotics' | 'cameras' | 'streaming' | 'cloud' | 'containers' | 'tailscale' | 'users';

interface HomeDashboardViewProps {
  token: string;
  userId: number;
  isAdmin: boolean;
  analytics: DashboardAnalytics | null;
  devices: HomeDevice[];
  integrations: IntegrationsStatus | null;
  logs: ActivityLog[];
  containers: ContainerMonitor[];
  connectedClientCount: number;
  onNavigate: (tab: DestinationTab) => void;
}

interface WeatherLocation {
  name: string;
  country: string;
  region: string;
  latitude: number;
  longitude: number;
}

interface ForecastDay {
  date: string;
  code: number;
  high: number;
  low: number;
  precipitation: number | null;
}

const WEATHER_LOCATION_KEY = 'sysnest.weather.location.v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function readWeatherLocation(): WeatherLocation | null {
  try {
    const raw = window.localStorage.getItem(WEATHER_LOCATION_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      typeof value.name !== 'string' ||
      typeof value.country !== 'string' ||
      typeof value.region !== 'string' ||
      !isFiniteNumber(value.latitude) ||
      !isFiniteNumber(value.longitude)
    ) return null;
    return {
      name: value.name,
      country: value.country,
      region: value.region,
      latitude: value.latitude,
      longitude: value.longitude,
    };
  } catch {
    return null;
  }
}

function getWeatherDescription(code: number): { label: string; Icon: LucideIcon } {
  if (code === 0) return { label: 'Ensoleillé', Icon: Sun };
  if (code <= 2) return { label: 'Partiellement nuageux', Icon: Cloud };
  if (code === 3 || code === 45 || code === 48) return { label: 'Nuageux', Icon: Cloud };
  if (code >= 51 && code <= 67) return { label: 'Pluie', Icon: CloudRain };
  if (code >= 71 && code <= 77) return { label: 'Neige', Icon: CloudSnow };
  if (code >= 80 && code <= 82) return { label: 'Averses', Icon: CloudRain };
  if (code >= 85 && code <= 86) return { label: 'Averses de neige', Icon: CloudSnow };
  if (code >= 95) return { label: 'Orage', Icon: CloudLightning };
  return { label: 'Conditions variables', Icon: Cloud };
}

function readHomeWidgetLayout(userId: number, isAdmin: boolean): HomeWidgetId[] {
  try {
    const saved = window.localStorage.getItem(`sysnest.home.widgets.v1.${userId}`);
    return saved === null
      ? defaultHomeWidgets(isAdmin)
      : normalizeHomeWidgetLayout(JSON.parse(saved) as unknown, isAdmin);
  } catch {
    return defaultHomeWidgets(isAdmin);
  }
}

function WidgetCard({
  id,
  title,
  index,
  count,
  onMove,
  onRemove,
  onDragStart,
  onDragEnd,
  onDrop,
  children,
}: {
  id: HomeWidgetId;
  title: string;
  index: number;
  count: number;
  onMove: (id: HomeWidgetId, offset: -1 | 1) => void;
  onRemove: (id: HomeWidgetId) => void;
  onDragStart: (id: HomeWidgetId) => void;
  onDragEnd: () => void;
  onDrop: (id: HomeWidgetId) => void;
  children: React.ReactNode;
}) {
  return (
    <article
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(id);
      }}
      className={`min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 ${
        id === 'weather' || id === 'cameras' ? 'md:col-span-2' : ''
      }`}
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('text/plain', id);
              onDragStart(id);
            }}
            onDragEnd={onDragEnd}
            aria-label={`Déplacer le widget ${title}`}
            title="Glissez pour déplacer"
            className="cursor-grab touch-none rounded p-1 text-slate-400 hover:bg-slate-100 active:cursor-grabbing dark:hover:bg-slate-800"
          >
            <GripVertical className="h-4 w-4" />
          </button>
          <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button type="button" onClick={() => onMove(id, -1)} disabled={index === 0} aria-label={`Déplacer ${title} vers le haut`} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800">
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => onMove(id, 1)} disabled={index === count - 1} aria-label={`Déplacer ${title} vers le bas`} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800">
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => onRemove(id)} aria-label={`Supprimer le widget ${title}`} className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/40 dark:hover:text-red-300">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>
      {children}
    </article>
  );
}

function WeatherWidget() {
  const [location, setLocation] = useState<WeatherLocation | null>(readWeatherLocation);
  const [cityQuery, setCityQuery] = useState('');
  const [forecast, setForecast] = useState<ForecastDay[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadForecast = useCallback(async () => {
    if (!location) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        latitude: String(location.latitude),
        longitude: String(location.longitude),
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        forecast_days: '7',
        timezone: 'auto',
      });
      const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`, {
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`Météo indisponible (HTTP ${response.status}).`);
      const data: unknown = await response.json();
      if (!isRecord(data) || !isRecord(data.daily)) throw new Error('Réponse météo invalide.');
      const daily = data.daily;
      const dates = daily.time;
      const codes = daily.weather_code;
      const highs = daily.temperature_2m_max;
      const lows = daily.temperature_2m_min;
      const precipitation = daily.precipitation_probability_max;
      if (
        !Array.isArray(dates) ||
        !Array.isArray(codes) ||
        !Array.isArray(highs) ||
        !Array.isArray(lows) ||
        dates.length < 7 ||
        codes.length < 7 ||
        highs.length < 7 ||
        lows.length < 7
      ) throw new Error('Prévisions sur sept jours non reçues.');
      const days: ForecastDay[] = [];
      for (let index = 0; index < 7; index += 1) {
        const date = dates[index];
        const code = codes[index];
        const high = highs[index];
        const low = lows[index];
        const chance = Array.isArray(precipitation) ? precipitation[index] : null;
        if (
          typeof date !== 'string' ||
          !isFiniteNumber(code) ||
          !isFiniteNumber(high) ||
          !isFiniteNumber(low)
        ) throw new Error('Prévisions météo incomplètes.');
        days.push({
          date,
          code,
          high,
          low,
          precipitation: isFiniteNumber(chance) ? chance : null,
        });
      }
      setForecast(days);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de charger la météo.');
    } finally {
      setLoading(false);
    }
  }, [location]);

  useEffect(() => {
    if (!location) return;
    void loadForecast();
    const timer = window.setInterval(() => void loadForecast(), 30 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [location, loadForecast]);

  async function searchCity(event: React.FormEvent) {
    event.preventDefault();
    const query = cityQuery.trim();
    if (!query) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ name: query, count: '1', language: 'fr', format: 'json' });
      const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, {
        signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok) throw new Error(`Recherche de ville impossible (HTTP ${response.status}).`);
      const data: unknown = await response.json();
      if (!isRecord(data) || !Array.isArray(data.results) || !isRecord(data.results[0])) {
        throw new Error('Ville introuvable. Essayez une autre recherche.');
      }
      const result = data.results[0];
      if (
        typeof result.name !== 'string' ||
        typeof result.country !== 'string' ||
        !isFiniteNumber(result.latitude) ||
        !isFiniteNumber(result.longitude)
      ) throw new Error('Le service météo a retourné un emplacement invalide.');
      const nextLocation = {
        name: result.name,
        country: result.country,
        region: typeof result.admin1 === 'string' ? result.admin1 : '',
        latitude: result.latitude,
        longitude: result.longitude,
      };
      window.localStorage.setItem(WEATHER_LOCATION_KEY, JSON.stringify(nextLocation));
      setLocation(nextLocation);
      setForecast([]);
      setCityQuery('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Recherche météo impossible.');
      setLoading(false);
    }
  }

  return (
    <div className="space-y-3">
      <form onSubmit={(event) => void searchCity(event)} className="flex gap-2">
        <label className="sr-only" htmlFor="weather-city">Ville pour la météo</label>
        <input
          id="weather-city"
          value={cityQuery}
          onChange={(event) => setCityQuery(event.target.value)}
          placeholder={location ? `${location.name}, ${location.country}` : 'Entrez une ville'}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
        />
        <button type="submit" disabled={!cityQuery.trim() || loading} className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
          <MapPin className="h-3.5 w-3.5" /> {location ? 'Changer' : 'Afficher'}
        </button>
        {location && (
          <button type="button" onClick={() => {
            window.localStorage.removeItem(WEATHER_LOCATION_KEY);
            setLocation(null);
            setForecast([]);
            setError('');
          }} aria-label="Effacer la ville météo" className="rounded-lg border border-slate-300 px-2 text-slate-500 dark:border-slate-700">
            ×
          </button>
        )}
      </form>
      {location && (
        <div className="flex items-center justify-between text-[11px] text-slate-500">
          <span>{location.name}{location.region ? `, ${location.region}` : ''} · {location.country}</span>
          <button type="button" onClick={() => void loadForecast()} disabled={loading} className="inline-flex items-center gap-1 hover:text-sky-700 disabled:opacity-50">
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> Actualiser
          </button>
        </div>
      )}
      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
      {!location ? (
        <p className="text-xs text-slate-500">Choisissez une ville pour voir les prévisions des sept prochains jours. Recherche fournie par Open-Meteo.</p>
      ) : loading && forecast.length === 0 ? (
        <p className="py-4 text-center text-xs text-slate-500">Chargement des prévisions…</p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
          {forecast.map((day) => {
            const weather = getWeatherDescription(day.code);
            const Icon = weather.Icon;
            return (
              <div key={day.date} className="rounded-lg bg-slate-50 p-2.5 text-center dark:bg-slate-950">
                <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  {new Date(`${day.date}T12:00:00`).toLocaleDateString('fr-CA', { weekday: 'short' })}
                </p>
                <Icon className="mx-auto my-2 h-5 w-5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">{Math.round(day.high)}°</p>
                <p className="text-[11px] text-slate-500">{Math.round(day.low)}° · {weather.label}</p>
                {day.precipitation !== null && (
                  <p className="mt-1 text-[10px] text-sky-700 dark:text-sky-400">{day.precipitation}% pluie</p>
                )}
              </div>
            );
          })}
          {forecast.length === 0 && <p className="col-span-full py-3 text-center text-xs text-slate-500">Aucune prévision disponible.</p>}
        </div>
      )}
    </div>
  );
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  token,
  userId,
  isAdmin,
  analytics,
  devices,
  integrations,
  logs,
  containers,
  connectedClientCount,
  onNavigate,
}) => {
  const storageKey = `sysnest.home.widgets.v1.${userId}`;
  const [widgets, setWidgets] = useState<HomeWidgetId[]>(() => readHomeWidgetLayout(userId, isAdmin));
  const [widgetToAdd, setWidgetToAdd] = useState('');
  const [draggingWidget, setDraggingWidget] = useState<HomeWidgetId | null>(null);
  const [storageError, setStorageError] = useState('');
  const [playOn, setPlayOn] = useState<PlayOnMonitoring | null>(null);
  const [playOnError, setPlayOnError] = useState('');
  const [streamBridge, setStreamBridge] = useState<{
    config: StreamBridgeIntegrationStatus;
    usage: StreamBridgeUsage | null;
  } | null>(null);
  const [streamBridgeError, setStreamBridgeError] = useState('');
  const [players, setPlayers] = useState<HomeAssistantMediaPlayer[]>([]);
  const [playersError, setPlayersError] = useState('');
  const [wifiTraffic, setWifiTraffic] = useState<WifiTrafficSummary | null>(null);
  const [wifiError, setWifiError] = useState('');
  const [cameraTick, setCameraTick] = useState(Date.now());

  useEffect(() => {
    setWidgets((current) => normalizeHomeWidgetLayout(current, isAdmin));
  }, [isAdmin]);

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(widgets));
      setStorageError('');
    } catch {
      setStorageError('Le navigateur ne permet pas d’enregistrer la disposition des widgets.');
    }
  }, [storageKey, widgets]);

  const loadPlayOn = useCallback(async () => {
    try {
      const status = await apiFetch<PlayOnMonitoring>('/api/integrations/playon/monitoring', token);
      setPlayOn(status);
      setPlayOnError('');
    } catch (cause) {
      setPlayOn(null);
      setPlayOnError(cause instanceof Error ? cause.message : 'Surveillance PlayOn indisponible.');
    }
  }, [token]);

  useEffect(() => {
    if (!isAdmin || !widgets.includes('playon')) return;
    void loadPlayOn();
    const timer = window.setInterval(() => void loadPlayOn(), 30_000);
    return () => window.clearInterval(timer);
  }, [isAdmin, widgets, loadPlayOn]);

  const loadStreamBridge = useCallback(async () => {
    try {
      const [config, usage] = await Promise.all([
        apiFetch<StreamBridgeIntegrationStatus>('/api/integrations/streambridge/usage/config', token),
        apiFetch<StreamBridgeUsage | null>('/api/integrations/streambridge/usage', token),
      ]);
      setStreamBridge({ config, usage });
      setStreamBridgeError('');
    } catch (cause) {
      setStreamBridge(null);
      setStreamBridgeError(cause instanceof Error ? cause.message : 'Rapport StreamBridge indisponible.');
    }
  }, [token]);

  useEffect(() => {
    if (!isAdmin || !widgets.includes('streambridge')) return;
    void loadStreamBridge();
    const timer = window.setInterval(() => void loadStreamBridge(), 30_000);
    return () => window.clearInterval(timer);
  }, [isAdmin, widgets, loadStreamBridge]);

  const loadPlayers = useCallback(async () => {
    if (!integrations?.hasHomeAssistantToken) {
      setPlayers([]);
      setPlayersError('');
      return;
    }
    try {
      setPlayers(await apiFetch<HomeAssistantMediaPlayer[]>('/api/integrations/home-assistant/players', token));
      setPlayersError('');
    } catch (cause) {
      setPlayersError(cause instanceof Error ? cause.message : 'Appareils Alexa indisponibles.');
    }
  }, [integrations?.hasHomeAssistantToken, token]);

  useEffect(() => {
    if (!widgets.includes('alexa')) return;
    void loadPlayers();
    const timer = window.setInterval(() => void loadPlayers(), 30_000);
    return () => window.clearInterval(timer);
  }, [widgets, loadPlayers]);

  const loadWifiTraffic = useCallback(async () => {
    if (!integrations?.hasGigaHubPassword) {
      setWifiTraffic(null);
      setWifiError('');
      return;
    }
    try {
      setWifiTraffic(await apiFetch<WifiTrafficSummary>('/api/integrations/gigahub/wifi-traffic', token));
      setWifiError('');
    } catch (cause) {
      setWifiError(cause instanceof Error ? cause.message : 'Trafic Wi-Fi indisponible.');
    }
  }, [integrations?.hasGigaHubPassword, token]);

  useEffect(() => {
    if (!widgets.includes('network')) return;
    void loadWifiTraffic();
    const timer = window.setInterval(() => void loadWifiTraffic(), 30_000);
    return () => window.clearInterval(timer);
  }, [widgets, loadWifiTraffic]);

  useEffect(() => {
    if (!widgets.includes('cameras')) return;
    const timer = window.setInterval(() => setCameraTick(Date.now()), 20_000);
    return () => window.clearInterval(timer);
  }, [widgets]);

  function removeWidget(id: HomeWidgetId) {
    setWidgets((current) => current.filter((widget) => widget !== id));
  }

  function moveWidget(id: HomeWidgetId, offset: -1 | 1) {
    setWidgets((current) => {
      const index = current.indexOf(id);
      const target = current[index + offset];
      return target ? moveHomeWidget(current, id, target) : current;
    });
  }

  function addWidget() {
    const selected = HOME_WIDGETS.find((widget) => widget.id === widgetToAdd);
    if (!selected || (selected.adminOnly && !isAdmin) || widgets.includes(selected.id)) return;
    setWidgets((current) => [...current, selected.id]);
    setWidgetToAdd('');
  }

  const availableWidgets = HOME_WIDGETS.filter(
    (widget) => (isAdmin || !widget.adminOnly) && !widgets.includes(widget.id)
  );
  const cameras = devices.filter((device) => device.brand === 'camera');
  const smartDevices = devices.filter((device) => device.brand === 'tapo' || device.brand === 'tplink');
  const sortedWifiClients = [...(wifiTraffic?.devices ?? [])].sort((a, b) =>
    ((b.downloadMbps ?? 0) + (b.uploadMbps ?? 0)) - ((a.downloadMbps ?? 0) + (a.uploadMbps ?? 0))
  );
  const onlineContainers = containers.filter((container) => container.status === 'online').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">Accueil personnalisé</h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Déplacez les widgets, retirez ceux qui ne servent pas et ajoutez vos raccourcis utiles.</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="add-home-widget">Ajouter un widget</label>
          <select
            id="add-home-widget"
            value={widgetToAdd}
            onChange={(event) => setWidgetToAdd(event.target.value)}
            disabled={availableWidgets.length === 0}
            className="max-w-56 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">Choisir un widget…</option>
            {availableWidgets.map((widget) => <option key={widget.id} value={widget.id}>{widget.label}</option>)}
          </select>
          <button type="button" onClick={addWidget} disabled={!widgetToAdd} className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
            <Plus className="h-3.5 w-3.5" /> Ajouter
          </button>
        </div>
      </div>
      {storageError && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{storageError}</p>}
      {widgets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700">
          Aucun widget sur l’accueil. Choisissez-en un dans la liste ci-dessus.
        </div>
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
          {widgets.map((id, index) => {
            const definition = HOME_WIDGETS.find((widget) => widget.id === id);
            if (!definition) return null;
            let content: React.ReactNode = null;
            switch (id) {
              case 'weather':
                content = <WeatherWidget />;
                break;
              case 'server':
                content = analytics ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs text-slate-500"><Server className="h-4 w-4" /> {analytics.telemetry.hostname} · {analytics.telemetry.platform}</div>
                    <div className="grid grid-cols-2 gap-2">
                      <Metric label="CPU" value={`${analytics.telemetry.cpuLoadPercent}%`} detail={`${analytics.telemetry.cpuCores} cœurs`} />
                      <Metric label="RAM" value={`${analytics.telemetry.ramPercent}%`} detail={`${analytics.telemetry.ramUsedGb} / ${analytics.telemetry.ramTotalGb} Go`} />
                      <Metric label="Uptime" value={formatUptime(analytics.telemetry.uptimeSeconds)} detail={`${connectedClientCount} session(s) SysNest`} />
                      <Metric label="Disques" value={`${analytics.telemetry.disks.length}`} detail={`${analytics.telemetry.disks.reduce((total, disk) => total + disk.freeBytes, 0) > 0 ? formatBytes(analytics.telemetry.disks.reduce((total, disk) => total + disk.freeBytes, 0)) : 'Libre indisponible'}`} />
                    </div>
                    <button type="button" onClick={() => onNavigate('analytics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Détails du serveur →</button>
                  </div>
                ) : <p className="text-xs text-slate-500">Chargement des données du serveur…</p>;
                break;
              case 'network':
                content = (
                  <div className="space-y-3">
                    {wifiError ? <WidgetError message={wifiError} /> : !integrations?.hasGigaHubPassword ? (
                      <p className="text-xs text-slate-500">Configurez le Bell Giga Hub dans Domotique &amp; Wi-Fi pour afficher les clients.</p>
                    ) : sortedWifiClients.length ? (
                      <>
                        <div className="flex items-center gap-2 text-xs text-slate-500"><Wifi className="h-4 w-4" /> {wifiTraffic?.devices.length} clients Wi-Fi · {wifiTraffic?.source}</div>
                        {sortedWifiClients.slice(0, 4).map((client) => (
                          <div key={`${client.mac}-${client.ip}`} className="flex items-center justify-between gap-3 text-xs">
                            <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{client.name}<span className="ml-1 text-slate-400">{client.ip}</span></span>
                            <span className="shrink-0 font-mono text-slate-500">↓ {client.downloadMbps ?? 0} · ↑ {client.uploadMbps ?? 0} Mbps</span>
                          </div>
                        ))}
                      </>
                    ) : <p className="text-xs text-slate-500">Aucun client Wi-Fi actif détecté.</p>}
                    <button type="button" onClick={() => onNavigate('domotics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Ouvrir le réseau →</button>
                  </div>
                );
                break;
              case 'tapo':
                content = (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs text-slate-500"><CheckCircle2 className="h-4 w-4" /> {smartDevices.filter((device) => device.status === 'online').length} en ligne · {smartDevices.length} appareil(s)</div>
                    {smartDevices.length ? smartDevices.slice(0, 5).map((device) => (
                      <div key={device.id} className="flex items-center justify-between gap-3 text-xs">
                        <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{device.name}<span className="ml-1 text-slate-400">{device.room}</span></span>
                        <span className={device.status === 'online' ? 'shrink-0 text-emerald-700 dark:text-emerald-400' : 'shrink-0 text-slate-500'}>{device.status === 'online' ? (device.isOn ? 'Allumé' : 'Éteint') : 'Hors ligne'}</span>
                      </div>
                    )) : <p className="text-xs text-slate-500">Aucun appareil Tapo/TP-Link détecté.</p>}
                    <button type="button" onClick={() => onNavigate('domotics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Gérer les appareils →</button>
                  </div>
                );
                break;
              case 'cameras':
                content = (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span className="inline-flex items-center gap-2"><Camera className="h-4 w-4" /> {cameras.filter((camera) => camera.status === 'online').length} en ligne · {cameras.length} caméra(s)</span>
                      <button type="button" onClick={() => onNavigate('cameras')} className="font-medium text-sky-700 hover:underline dark:text-sky-400">Ouvrir les caméras →</button>
                    </div>
                    {cameras.length ? (
                      <div className="grid grid-cols-2 gap-2">
                        {cameras.slice(0, 4).map((camera) => (
                          <button key={camera.id} type="button" onClick={() => onNavigate('cameras')} className="group relative aspect-video overflow-hidden rounded-lg bg-slate-950 text-left">
                            <img
                              src={`/api/cameras/${camera.id}/live.jpg?token=${encodeURIComponent(token)}&t=${cameraTick}`}
                              alt={`Aperçu de ${camera.name}`}
                              loading="lazy"
                              className="h-full w-full object-cover transition-opacity group-hover:opacity-80"
                              onError={(event) => {
                                event.currentTarget.style.visibility = 'hidden';
                              }}
                            />
                            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 p-2 text-[11px] font-medium text-white">{camera.name}</span>
                          </button>
                        ))}
                      </div>
                    ) : <p className="text-xs text-slate-500">Aucune caméra enregistrée.</p>}
                  </div>
                );
                break;
              case 'alexa':
                content = (
                  <div className="space-y-3">
                    {!integrations?.hasHomeAssistantToken ? (
                      <p className="text-xs text-slate-500">Configurez Home Assistant pour voir vos lecteurs Alexa.</p>
                    ) : playersError ? <WidgetError message={playersError} /> : players.length ? (
                      players.slice(0, 5).map((player) => (
                        <div key={player.entityId} className="flex items-center justify-between gap-3 text-xs">
                          <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{player.name}</span>
                          <span className={player.state === 'playing' ? 'shrink-0 text-emerald-700 dark:text-emerald-400' : 'shrink-0 text-slate-500'}>
                            {player.state === 'playing' ? 'En lecture' : player.state}
                          </span>
                        </div>
                      ))
                    ) : <p className="text-xs text-slate-500">Aucun lecteur média exposé par Home Assistant.</p>}
                    <button type="button" onClick={() => onNavigate('domotics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Gérer Alexa →</button>
                  </div>
                );
                break;
              case 'playon':
                content = (
                  <div className="space-y-3">
                    {playOnError ? <WidgetError message={playOnError} /> : playOn ? (
                      <>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-300">{playOn.serverName} · v{playOn.currentVersion}</span>
                          <span className={playOn.hasUpdate ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-400'}>
                            {playOn.updateSource !== 'github' ? 'Mise à jour non vérifiée' : playOn.hasUpdate ? `Mise à jour v${playOn.latestVersion}` : 'À jour'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <Metric label="Débit descendant" value={`${formatBytes(playOn.downloadBytesPerSec)}/s`} detail="Trafic serveur" />
                          <Metric label="Débit montant" value={`${formatBytes(playOn.uploadBytesPerSec)}/s`} detail={`${playOn.activeStreams} flux actif(s)`} />
                          <Metric label="Redémarré" value={new Date(playOn.startedAtIso).toLocaleString('fr-CA')} detail={`Uptime ${formatUptime(playOn.uptimeSeconds)}`} />
                          <Metric label="RAM" value={playOn.ram ? `${playOn.ram.usedPercent.toFixed(0)}%` : '—'} detail={playOn.ram ? `${formatBytes(playOn.ram.freeBytes)} libres` : 'Indisponible'} />
                        </div>
                        <div className="space-y-1">
                          {playOn.connectedUsers.slice(0, 4).map((connectedUser, userIndex) => (
                            <p key={`${connectedUser.displayName}-${connectedUser.deviceName}-${userIndex}`} className="truncate text-xs text-slate-600 dark:text-slate-400">
                              {connectedUser.displayName} · {connectedUser.isPlaying ? connectedUser.currentMediaTitle || 'En lecture' : 'Connecté'}
                            </p>
                          ))}
                          {playOn.connectedUsers.length === 0 && <p className="text-xs text-slate-500">Aucun utilisateur connecté.</p>}
                        </div>
                        {playOn.storageDisks?.length ? (
                          <p className="truncate text-xs text-slate-500">
                            {playOn.storageDisks.map((disk) => `${disk.mountLabel}: ${formatBytes(disk.freeBytes)} libres`).join(' · ')}
                          </p>
                        ) : <p className="text-xs text-slate-500">Disques indisponibles.</p>}
                      </>
                    ) : <p className="text-xs text-slate-500">Chargement des métriques PlayOn…</p>}
                    <button type="button" onClick={() => onNavigate('tailscale')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Intégrations PlayOn →</button>
                  </div>
                );
                break;
              case 'streambridge':
                content = (
                  <div className="space-y-3">
                    {streamBridgeError ? <WidgetError message={streamBridgeError} /> : streamBridge?.usage ? (
                      <>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-300">{streamBridge.usage.isPlaying ? 'Lecture active' : 'En attente'}</span>
                          <span className="text-slate-500">Rapport {new Date(streamBridge.usage.reportedAt).toLocaleTimeString('fr-CA')}</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <Metric label="Pistes" value={String(streamBridge.usage.trackCount)} />
                          <Metric label="Playlists" value={String(streamBridge.usage.playlistCount)} />
                          <Metric label="Fournisseurs" value={String(streamBridge.usage.providerCount)} />
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-slate-500">
                        {streamBridge?.config.configured ? 'Aucun rapport reçu pour le moment.' : 'Clé StreamBridge non configurée.'}
                      </p>
                    )}
                    <button type="button" onClick={() => onNavigate('tailscale')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Intégrations StreamBridge →</button>
                  </div>
                );
                break;
              case 'containers':
                content = (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs text-slate-500"><HardDrive className="h-4 w-4" /> {onlineContainers} / {containers.length} services accessibles</div>
                    {containers.length ? containers.slice(0, 5).map((container) => (
                      <div key={container.id} className="flex items-center justify-between gap-3 text-xs">
                        <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{container.name}</span>
                        <span className={container.status === 'online' ? 'shrink-0 text-emerald-700 dark:text-emerald-400' : 'shrink-0 text-amber-700 dark:text-amber-300'}>{container.status}</span>
                      </div>
                    )) : <p className="text-xs text-slate-500">Aucun service surveillé.</p>}
                    <button type="button" onClick={() => onNavigate('containers')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Gérer les services →</button>
                  </div>
                );
                break;
              case 'activity':
                content = (
                  <div className="space-y-2">
                    {logs.length ? logs.slice(0, 5).map((log) => (
                      <div key={log.id} className="border-b border-slate-100 pb-2 last:border-0 dark:border-slate-800">
                        <p className="line-clamp-2 text-xs text-slate-700 dark:text-slate-300">{log.message}</p>
                        <p className="mt-1 text-[10px] text-slate-500">{log.category} · {new Date(log.createdAt).toLocaleString('fr-CA')}</p>
                      </div>
                    )) : <p className="text-xs text-slate-500">Aucune activité récente.</p>}
                    <div className="flex items-center gap-1 text-[11px] text-slate-500"><Activity className="h-3 w-3" /> Journal en temps réel</div>
                  </div>
                );
                break;
            }
            return (
              <WidgetCard
                key={id}
                id={id}
                title={definition.label}
                index={index}
                count={widgets.length}
                onMove={moveWidget}
                onRemove={removeWidget}
                onDragStart={setDraggingWidget}
                onDragEnd={() => setDraggingWidget(null)}
                onDrop={(target) => {
                  if (draggingWidget) setWidgets((current) => moveHomeWidget(current, draggingWidget, target));
                  setDraggingWidget(null);
                }}
              >
                {content}
              </WidgetCard>
            );
          })}
        </div>
      )}
      <p className="text-center text-[11px] text-slate-400">La disposition est enregistrée dans ce navigateur.</p>
    </div>
  );
};

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-950">
      <p className="text-[10px] text-slate-500">{label}</p>
      <p className="mt-1 truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{value}</p>
      {detail && <p className="mt-0.5 truncate text-[10px] text-slate-500">{detail}</p>}
    </div>
  );
}

function WidgetError({ message }: { message: string }) {
  return <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">{message}</p>;
}

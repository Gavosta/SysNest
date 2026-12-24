import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Bell,
  CalendarDays,
  Camera,
  CheckCircle2,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CopyPlus,
  Cpu,
  EyeOff,
  Film,
  GripVertical,
  HardDrive,
  Home,
  Layers,
  LayoutDashboard,
  Lightbulb,
  type LucideIcon,
  MapPin,
  Plus,
  Power,
  Search,
  RefreshCw,
  Settings2,
  Server,
  Smartphone,
  Sun,
  Trash2,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import { apiFetch, formatBytes, formatUptime } from '../lib/api';
import { TelevisionsWidget } from './TelevisionsWidget';
import { TapoHomeBoard } from './TapoHomeBoard';
import {
  createHomeWidget,
  createHomeWidgetInstanceId,
  defaultHomeWidgets,
  HOME_WIDGETS,
  moveHomeWidget,
  normalizeHomeWidgetLayout,
  type HomeWidgetAccent,
  type HomeWidgetInstance,
  type HomeWidgetId,
  type HomeWidgetSize,
} from '../lib/homeDashboardLayout';
import type {
  ActivityLog,
  ContainerMonitor,
  DashboardAnalytics,
  AlexaRemoteDevice,
  AlexaSmarthomeDevice,
  DeviceGroupSummary,
  HomeDevice,
  IntegrationsStatus,
  PlayOnMonitoring,
  SmartAction,
  StreamBridgeIntegrationStatus,
  StreamBridgeUsage,
  WifiTrafficSummary,
} from '../types';

type DestinationTab = 'analytics' | 'domotics' | 'cameras' | 'streaming' | 'containers' | 'tailscale' | 'users' | 'phone' | 'smart' | 'firmware';

interface HomeDashboardViewProps {
  token: string;
  userId: number;
  isAdmin: boolean;
  analytics: DashboardAnalytics | null;
  devices: HomeDevice[];
  deviceGroups?: DeviceGroupSummary[];
  smartActions?: SmartAction[];
  firmwareUpdatesCount?: number;
  integrations: IntegrationsStatus | null;
  logs: ActivityLog[];
  containers: ContainerMonitor[];
  connectedClientCount: number;
  phoneRelayConnected: boolean;
  onPhoneRelayStatus: (connected: boolean) => void;
  onUpdateDevice: (id: number, patch: Partial<HomeDevice>) => Promise<void>;
  onControlDeviceGroup?: (
    groupId: string,
    patch: { isOn?: boolean; brightness?: number; colorTemp?: number; colorHex?: string }
  ) => Promise<{
    ok: boolean;
    controlledCount: number;
    failedCount: number;
    errors: string[];
    groups: DeviceGroupSummary[];
  }>;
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

function readHomeWidgetLayout(userId: number, isAdmin: boolean): HomeWidgetInstance[] {
  try {
    const saved = window.localStorage.getItem(`sysnest.home.widgets.v2.${userId}`);
    if (saved !== null) return normalizeHomeWidgetLayout(JSON.parse(saved) as unknown, isAdmin);
    const legacy = window.localStorage.getItem(`sysnest.home.widgets.v1.${userId}`);
    return legacy === null
      ? defaultHomeWidgets(isAdmin)
      : normalizeHomeWidgetLayout(JSON.parse(legacy) as unknown, isAdmin);
  } catch {
    return defaultHomeWidgets(isAdmin);
  }
}

type WidgetDropSide = 'left' | 'right' | 'top' | 'bottom';

function getWidgetDropPlacement(
  rect: DOMRect,
  clientX: number,
  clientY: number
): { side: WidgetDropSide; position: 'before' | 'after' } {
  const dx = rect.width > 0 ? (clientX - (rect.left + rect.width / 2)) / rect.width : 0;
  const dy = rect.height > 0 ? (clientY - (rect.top + rect.height / 2)) / rect.height : 0;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx < 0 ? { side: 'left', position: 'before' } : { side: 'right', position: 'after' };
  }
  return dy < 0 ? { side: 'top', position: 'before' } : { side: 'bottom', position: 'after' };
}

function WidgetCard({
  widget,
  title,
  index,
  count,
  editing,
  isDragging,
  dropSide,
  onMove,
  onUpdate,
  onDuplicate,
  onRemove,
  onDragStart,
  onDragOverTarget,
  onDragLeaveTarget,
  onDragEnd,
  onDrop,
  onTouchDragStart,
  children,
}: {
  widget: HomeWidgetInstance;
  title: string;
  index: number;
  count: number;
  editing: boolean;
  isDragging: boolean;
  dropSide: WidgetDropSide | null;
  onMove: (id: string, offset: -1 | 1) => void;
  onUpdate: (widget: HomeWidgetInstance) => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
  onDragStart: (id: string) => void;
  onDragOverTarget: (id: string, side: WidgetDropSide) => void;
  onDragLeaveTarget: (id: string) => void;
  onDragEnd: () => void;
  onDrop: (sourceId: string | null, targetId: string, position: 'before' | 'after') => void;
  onTouchDragStart: (id: string) => void;
  children: React.ReactNode;
}) {
  const [customizing, setCustomizing] = useState(false);
  const widgetDefinition = HOME_WIDGETS.find((entry) => entry.id === widget.widgetId);
  const accentClasses: Record<HomeWidgetAccent, string> = {
    blue: 'border-sky-400/25',
    violet: 'border-violet-400/25',
    cyan: 'border-cyan-400/25',
    emerald: 'border-emerald-400/25',
  };
  const widthClass = widget.size === 'wide'
    ? 'md:col-span-2 xl:col-span-4'
    : widget.size === 'medium'
      ? 'md:col-span-2 xl:col-span-2'
      : 'md:col-span-1 xl:col-span-1';
  return (
    <article
      data-widget-id={widget.instanceId}
      draggable={editing}
      onDragStart={(event) => {
        if (!editing) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('input, select, textarea')) {
          event.preventDefault();
          return;
        }
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', widget.instanceId);
        onDragStart(widget.instanceId);
      }}
      onDragOver={(event) => {
        if (!editing) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        const { side } = getWidgetDropPlacement(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
        onDragOverTarget(widget.instanceId, side);
      }}
      onDragLeave={(event) => {
        if (!editing) return;
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onDragLeaveTarget(widget.instanceId);
        }
      }}
      onDrop={(event) => {
        if (!editing) return;
        event.preventDefault();
        event.stopPropagation();
        const sourceId = event.dataTransfer.getData('text/plain') || null;
        const { position } = getWidgetDropPlacement(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY);
        onDrop(sourceId, widget.instanceId, position);
      }}
      onDragEnd={() => {
        if (editing) onDragEnd();
      }}
      className={`group relative min-w-0 overflow-hidden rounded-2xl border bg-white/80 p-4 shadow-sm backdrop-blur-xl transition duration-200 dark:bg-gradient-to-br dark:from-slate-800/85 dark:to-slate-900/80 dark:shadow-[0_16px_40px_-24px_rgba(0,0,0,0.8)] ${accentClasses[widget.accent]} ${widthClass} ${
        editing ? 'cursor-grab select-none active:cursor-grabbing' : 'hover:-translate-y-0.5 hover:shadow-lg'
      } ${isDragging ? 'opacity-45 scale-[0.98] ring-2 ring-sky-400/60' : ''} ${
        dropSide ? 'ring-2 ring-sky-400/80 ring-offset-2 ring-offset-slate-900' : ''
      }`}
    >
      {dropSide === 'left' && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-2 left-0.5 z-20 w-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />
      )}
      {dropSide === 'right' && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-2 right-0.5 z-20 w-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />
      )}
      {dropSide === 'top' && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 top-0.5 z-20 h-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />
      )}
      {dropSide === 'bottom' && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 bottom-0.5 z-20 h-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />
      )}
      <header className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {editing && (
            <button
              type="button"
              onPointerDown={(event) => {
                if (event.pointerType === 'mouse') return;
                event.preventDefault();
                event.stopPropagation();
                onTouchDragStart(widget.instanceId);
              }}
              aria-label={`Déplacer le widget ${title}`}
              title="Glissez dans n'importe quelle direction"
              className="cursor-grab touch-none rounded p-1 text-slate-400 hover:bg-slate-100 active:cursor-grabbing dark:hover:bg-slate-800"
            >
              <GripVertical className="h-4 w-4" />
            </button>
          )}
          {widgetDefinition && <WidgetIcon id={widget.widgetId} />}
          <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{title || widgetDefinition?.label}</h2>
        </div>
        {editing && (
          <div className="flex shrink-0 items-center gap-0.5">
            <button type="button" onClick={() => setCustomizing((value) => !value)} aria-expanded={customizing} aria-label={`Personnaliser ${title}`} className={`rounded p-1.5 ${customizing ? 'text-sky-500' : 'text-slate-500'} hover:bg-slate-100 dark:hover:bg-slate-800`}>
              {customizing ? <X className="h-3.5 w-3.5" /> : <Settings2 className="h-3.5 w-3.5" />}
            </button>
            <button type="button" onClick={() => onMove(widget.instanceId, -1)} disabled={index === 0} aria-label={`Déplacer ${title} vers le haut`} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800">
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => onMove(widget.instanceId, 1)} disabled={index === count - 1} aria-label={`Déplacer ${title} vers le bas`} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800">
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => onDuplicate(widget.instanceId)} aria-label={`Dupliquer ${title}`} title="Dupliquer" className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-sky-600 dark:hover:bg-slate-800 dark:hover:text-cyan-300">
              <CopyPlus className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => onRemove(widget.instanceId)} aria-label={`Supprimer ${title}`} className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/40 dark:hover:text-red-300">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </header>
      {editing && customizing && (
        <div className="mb-3 grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-slate-950/60 sm:grid-cols-3">
          <label className="text-[10px] font-medium text-slate-500">
            Titre
            <input value={widget.title} maxLength={80} onChange={(event) => onUpdate({ ...widget, title: event.target.value })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100" />
          </label>
          <label className="text-[10px] font-medium text-slate-500">
            Taille
            <select value={widget.size} onChange={(event) => onUpdate({ ...widget, size: event.target.value as HomeWidgetSize })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              <option value="small">Petit</option>
              <option value="medium">Moyen</option>
              <option value="wide">Large</option>
            </select>
          </label>
          <label className="text-[10px] font-medium text-slate-500">
            Couleur
            <select value={widget.accent} onChange={(event) => onUpdate({ ...widget, accent: event.target.value as HomeWidgetAccent })} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
              <option value="blue">Bleu</option>
              <option value="violet">Violet</option>
              <option value="cyan">Cyan</option>
              <option value="emerald">Vert</option>
            </select>
          </label>
        </div>
      )}
      {children}
    </article>
  );
}

const WIDGET_ICONS: Record<HomeWidgetId, LucideIcon> = {
  weather: Cloud,
  server: Server,
  system: Cpu,
  traffic: BarChart3,
  network: Wifi,
  devices: Home,
  tapo: CheckCircle2,
  cameras: Camera,
  alexa: Smartphone,
  televisions: Tv,
  phone: Smartphone,
  playon: Film,
  streambridge: Activity,
  containers: HardDrive,
  alerts: Bell,
  calendar: CalendarDays,
  shortcuts: LayoutDashboard,
  activity: Clock3,
};

function WidgetIcon({ id }: { id: HomeWidgetId }) {
  const Icon = WIDGET_ICONS[id];
  return <Icon className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />;
}

function CalendarWidget() {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const leadingDays = (new Date(year, monthIndex, 1).getDay() + 6) % 7;
  const today = new Date();
  const monthLabel = month.toLocaleDateString('fr-CA', { month: 'long', year: 'numeric' });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold capitalize text-slate-800 dark:text-slate-100">{monthLabel}</p>
        <div className="flex gap-1">
          <button type="button" onClick={() => setMonth(new Date(year, monthIndex - 1, 1))} aria-label="Mois précédent" className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><ChevronLeft className="h-4 w-4" /></button>
          <button type="button" onClick={() => setMonth(new Date(year, monthIndex + 1, 1))} aria-label="Mois suivant" className="rounded-md p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((day, index) => <span key={`${day}-${index}`} className="py-1 text-[10px] font-medium text-slate-500">{day}</span>)}
        {Array.from({ length: leadingDays }, (_, index) => <span key={`empty-${index}`} />)}
        {Array.from({ length: daysInMonth }, (_, index) => {
          const day = index + 1;
          const isToday = today.getFullYear() === year && today.getMonth() === monthIndex && today.getDate() === day;
          return <span key={day} className={`grid aspect-square place-items-center rounded-lg text-xs ${isToday ? 'bg-violet-600 font-semibold text-white shadow-lg shadow-violet-900/30' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}>{day}</span>;
        })}
      </div>
      <p className="text-[10px] text-slate-500">Calendrier local · aujourd’hui {today.toLocaleDateString('fr-CA', { day: 'numeric', month: 'short' })}</p>
    </div>
  );
}

function TrafficWidget({ analytics }: { analytics: DashboardAnalytics | null }) {
  const gradientId = useId().replace(/:/g, '');
  const series = analytics?.trafficSeries ?? [];
  const maxTraffic = Math.max(1, ...series.map((point) => point.downloadMbps + point.uploadMbps));
  const points = series.map((point, index) => ({
    ...point,
    x: series.length > 1 ? 12 + (index / (series.length - 1)) * 276 : 150,
    y: 100 - ((point.downloadMbps + point.uploadMbps) / maxTraffic) * 78,
  }));
  const line = points.map((point) => `${point.x},${point.y}`).join(' ');
  const area = points.length ? `12,110 ${line} 288,110` : '';
  const latest = series[series.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {latest ? `${latest.downloadMbps + latest.uploadMbps} Mbps` : '—'}
          </p>
          <p className="text-[10px] text-slate-500">Trafic descendant + montant · échantillons récents</p>
        </div>
        <div className="flex gap-3 text-[10px] text-slate-500">
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-cyan-400" />↓ {latest?.downloadMbps ?? 0}</span>
          <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-violet-400" />↑ {latest?.uploadMbps ?? 0}</span>
        </div>
      </div>
      <svg viewBox="0 0 300 120" role="img" aria-label="Graphique du trafic réseau" className="h-28 w-full overflow-visible">
        <defs>
          <linearGradient id={`${gradientId}-area`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="#22d3ee" stopOpacity=".22" />
            <stop offset="100%" stopColor="#a78bfa" stopOpacity=".28" />
          </linearGradient>
          <linearGradient id={`${gradientId}-line`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="#22d3ee" />
            <stop offset="100%" stopColor="#a78bfa" />
          </linearGradient>
        </defs>
        {[25, 50, 75, 100].map((y) => <line key={y} x1="10" x2="290" y1={y} y2={y} stroke="currentColor" strokeOpacity=".12" strokeDasharray="3 5" />)}
        {points.length > 1 && <polygon points={area} fill={`url(#${gradientId}-area)`} />}
        {points.length > 1 && <polyline points={line} fill="none" stroke={`url(#${gradientId}-line)`} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />}
        {points.map((point) => <circle key={point.hour} cx={point.x} cy={point.y} r="3.5" fill="#a78bfa" stroke="#0f172a" strokeWidth="2" />)}
      </svg>
      {series.length === 0 && <p className="text-xs text-slate-500">Aucune mesure de trafic disponible.</p>}
      <div className="flex justify-between text-[9px] text-slate-500">
        <span>{series[0]?.hour ?? ''}</span><span>{series[Math.floor(series.length / 2)]?.hour ?? ''}</span><span>{latest?.hour ?? ''}</span>
      </div>
    </div>
  );
}

function WeatherWidget() {
  const cityInputId = `weather-city-${useId().replace(/:/g, '')}`;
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
        <label className="sr-only" htmlFor={cityInputId}>Ville pour la météo</label>
        <input
          id={cityInputId}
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
  deviceGroups = [],
  smartActions = [],
  firmwareUpdatesCount = 0,
  integrations,
  logs,
  containers,
  connectedClientCount,
  phoneRelayConnected,
  onPhoneRelayStatus,
  onUpdateDevice,
  onControlDeviceGroup,
  onNavigate,
}) => {
  const modeStorageKey = `sysnest.home.mode.v1.${userId}`;
  const [dashboardMode, setDashboardMode] = useState<'maison' | 'widgets'>(() => {
    try {
      const saved = window.localStorage.getItem(modeStorageKey);
      return saved === 'widgets' ? 'widgets' : 'maison';
    } catch {
      return 'maison';
    }
  });
  const setDashboardModePersist = useCallback((mode: 'maison' | 'widgets') => {
    setDashboardMode(mode);
    try {
      window.localStorage.setItem(modeStorageKey, mode);
    } catch {
      // ignore storage quota errors
    }
  }, [modeStorageKey]);
  const storageKey = `sysnest.home.widgets.v2.${userId}`;
  const [widgets, setWidgets] = useState<HomeWidgetInstance[]>(() => readHomeWidgetLayout(userId, isAdmin));
  const [widgetToAdd, setWidgetToAdd] = useState('');
  const [draggingWidget, setDraggingWidget] = useState<string | null>(null);
  const [dragOverWidget, setDragOverWidget] = useState<string | null>(null);
  const [dragOverWidgetSide, setDragOverWidgetSide] = useState<WidgetDropSide | null>(null);
  const touchWidgetDragRef = useRef<string | null>(null);
  const touchWidgetDropRef = useRef<{ id: string; position: 'before' | 'after' } | null>(null);
  const [customizing, setCustomizing] = useState(false);

  const clearWidgetDrag = useCallback(() => {
    setDraggingWidget(null);
    setDragOverWidget(null);
    setDragOverWidgetSide(null);
    touchWidgetDragRef.current = null;
    touchWidgetDropRef.current = null;
  }, []);

  useEffect(() => {
    if (!customizing) return;
    const handlePointerMove = (event: PointerEvent) => {
      const sourceId = touchWidgetDragRef.current;
      if (!sourceId) return;
      const el = document.elementFromPoint(event.clientX, event.clientY);
      const card = el?.closest<HTMLElement>('[data-widget-id]');
      const targetId = card?.dataset.widgetId ?? null;
      if (!card || !targetId || targetId === sourceId) {
        touchWidgetDropRef.current = null;
        setDragOverWidget(null);
        setDragOverWidgetSide(null);
        return;
      }
      const { side, position } = getWidgetDropPlacement(card.getBoundingClientRect(), event.clientX, event.clientY);
      touchWidgetDropRef.current = { id: targetId, position };
      setDragOverWidget(targetId);
      setDragOverWidgetSide(side);
    };
    const handlePointerUp = () => {
      const sourceId = touchWidgetDragRef.current;
      const drop = touchWidgetDropRef.current;
      if (sourceId && drop) {
        setWidgets((current) => moveHomeWidget(current, sourceId, drop.id, drop.position));
      }
      if (sourceId) clearWidgetDrag();
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [customizing, clearWidgetDrag]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedRoom, setSelectedRoom] = useState('Tout');
  const [deviceControlError, setDeviceControlError] = useState('');
  const [controllingDeviceId, setControllingDeviceId] = useState<number | null>(null);
  const [controllingGroupId, setControllingGroupId] = useState<string | null>(null);
  const [groupControlFeedback, setGroupControlFeedback] = useState<{ type: 'ok' | 'warning' | 'error'; text: string } | null>(null);
  const [storageError, setStorageError] = useState('');
  const [playOn, setPlayOn] = useState<PlayOnMonitoring | null>(null);
  const [playOnError, setPlayOnError] = useState('');
  const [streamBridge, setStreamBridge] = useState<{
    config: StreamBridgeIntegrationStatus;
    usage: StreamBridgeUsage | null;
  } | null>(null);
  const [streamBridgeError, setStreamBridgeError] = useState('');
  const [alexaDevices, setAlexaDevices] = useState<AlexaRemoteDevice[]>([]);
  const [alexaSmarthomeDevices, setAlexaSmarthomeDevices] = useState<AlexaSmarthomeDevice[]>([]);
  const [controllingSmarthomeId, setControllingSmarthomeId] = useState<string | null>(null);
  const [alexaError, setAlexaError] = useState('');
  const [wifiTraffic, setWifiTraffic] = useState<WifiTrafficSummary | null>(null);
  const [wifiError, setWifiError] = useState('');
  const [cameraStreamErrors, setCameraStreamErrors] = useState<Record<number, boolean>>({});
  const [cameraStreamFallbackIds, setCameraStreamFallbackIds] = useState<Record<number, boolean>>({});
  const [cameraStreamReadyIds, setCameraStreamReadyIds] = useState<Record<number, boolean>>({});
  const [cameraSnapTick, setCameraSnapTick] = useState<number>(() => Date.now());
  const dashboardCameraImgRefs = useRef(new Map<number, HTMLImageElement>());
  const dashboardStreamSidRef = useRef(`dash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const [phoneStatusError, setPhoneStatusError] = useState('');
  const enabledWidgetIds = new Set(widgets.map((widget) => widget.widgetId));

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
    if (!isAdmin || !enabledWidgetIds.has('playon')) return;
    void loadPlayOn();
    const timer = window.setInterval(() => void loadPlayOn(), 30_000);
    return () => window.clearInterval(timer);
  }, [isAdmin, enabledWidgetIds.has('playon'), loadPlayOn]);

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
    if (!isAdmin || !enabledWidgetIds.has('streambridge')) return;
    void loadStreamBridge();
    const timer = window.setInterval(() => void loadStreamBridge(), 30_000);
    return () => window.clearInterval(timer);
  }, [isAdmin, enabledWidgetIds.has('streambridge'), loadStreamBridge]);

  const loadAlexaDevices = useCallback(async () => {
    if (!integrations?.hasAlexaAccount) {
      setAlexaDevices([]);
      setAlexaSmarthomeDevices([]);
      setAlexaError('');
      return;
    }
    try {
      const [echoRes, smartRes] = await Promise.allSettled([
        apiFetch<AlexaRemoteDevice[]>('/api/integrations/alexa/devices', token),
        apiFetch<AlexaSmarthomeDevice[]>('/api/integrations/alexa/smarthome', token),
      ]);
      if (echoRes.status === 'fulfilled') {
        setAlexaDevices(echoRes.value);
      }
      if (smartRes.status === 'fulfilled') {
        setAlexaSmarthomeDevices(smartRes.value);
      }
      if (echoRes.status === 'rejected' && smartRes.status === 'rejected') {
        const msg = echoRes.reason instanceof Error ? echoRes.reason.message : 'Appareils Alexa indisponibles.';
        setAlexaError(msg);
      } else {
        setAlexaError('');
      }
    } catch (cause) {
      setAlexaError(cause instanceof Error ? cause.message : 'Appareils Alexa indisponibles.');
    }
  }, [integrations?.hasAlexaAccount, token]);

  useEffect(() => {
    if (!enabledWidgetIds.has('alexa')) return;
    void loadAlexaDevices();
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadAlexaDevices();
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [enabledWidgetIds.has('alexa'), loadAlexaDevices]);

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
    if (!enabledWidgetIds.has('network')) return;
    void loadWifiTraffic();
    const timer = window.setInterval(() => void loadWifiTraffic(), 30_000);
    return () => window.clearInterval(timer);
  }, [enabledWidgetIds.has('network'), loadWifiTraffic]);

  useEffect(() => {
    if (!enabledWidgetIds.has('phone')) return;
    let active = true;
    void apiFetch<{ connected: boolean }>('/api/mobile/phone/status', token)
      .then((status) => {
        if (active) {
          onPhoneRelayStatus(status.connected);
          setPhoneStatusError('');
        }
      })
      .catch((cause: unknown) => {
        if (active) setPhoneStatusError(cause instanceof Error ? cause.message : 'État du téléphone indisponible.');
      });
    return () => {
      active = false;
    };
  }, [enabledWidgetIds.has('phone'), onPhoneRelayStatus, token]);

  function removeWidget(instanceId: string) {
    setWidgets((current) => current.filter((widget) => widget.instanceId !== instanceId));
  }

  function moveWidget(instanceId: string, offset: -1 | 1) {
    setWidgets((current) => {
      const index = current.findIndex((widget) => widget.instanceId === instanceId);
      const target = current[index + offset];
      return target ? moveHomeWidget(current, instanceId, target.instanceId) : current;
    });
  }

  function addWidget() {
    const selected = HOME_WIDGETS.find((widget) => widget.id === widgetToAdd);
    if (!selected || (selected.adminOnly && !isAdmin)) return;
    setWidgets((current) => [...current, createHomeWidget(selected.id)]);
    setWidgetToAdd('');
  }

  function updateWidget(updated: HomeWidgetInstance) {
    setWidgets((current) => current.map((widget) => widget.instanceId === updated.instanceId ? updated : widget));
  }

  function duplicateWidget(instanceId: string) {
    setWidgets((current) => {
      const source = current.find((widget) => widget.instanceId === instanceId);
      if (!source) return current;
      const sourceIndex = current.indexOf(source);
      const copy = {
        ...source,
        instanceId: createHomeWidgetInstanceId(),
        title: `${source.title || HOME_WIDGETS.find((entry) => entry.id === source.widgetId)?.label || 'Widget'} (copie)`,
      };
      return [...current.slice(0, sourceIndex + 1), copy, ...current.slice(sourceIndex + 1)];
    });
  }

  function restoreDefaultWidgets() {
    setWidgets(defaultHomeWidgets(isAdmin));
    setSelectedRoom('Tout');
  }

  async function toggleDevice(device: HomeDevice) {
    setControllingDeviceId(device.id);
    setDeviceControlError('');
    try {
      await onUpdateDevice(device.id, { isOn: !device.isOn });
    } catch (cause) {
      setDeviceControlError(cause instanceof Error ? cause.message : `Impossible de commander ${device.name}.`);
    } finally {
      setControllingDeviceId(null);
    }
  }

  async function changeDeviceColor(device: HomeDevice, colorHex: string) {
    setControllingDeviceId(device.id);
    setDeviceControlError('');
    try {
      await onUpdateDevice(device.id, { colorHex, isOn: true });
    } catch (cause) {
      setDeviceControlError(cause instanceof Error ? cause.message : `Impossible de changer la couleur de ${device.name}.`);
    } finally {
      setControllingDeviceId(null);
    }
  }

  async function controlGroup(group: DeviceGroupSummary, isOn: boolean) {
    if (!onControlDeviceGroup) return;
    setControllingGroupId(group.id);
    setGroupControlFeedback(null);
    setDeviceControlError('');
    try {
      const res = await onControlDeviceGroup(group.id, { isOn });
      const errCount = res.failedCount || res.errors.length;
      if (res.errors.length === 0) {
        setGroupControlFeedback({
          type: 'ok',
          text: `Groupe « ${group.name} » ${isOn ? 'allumé' : 'éteint'} (${res.controlledCount}).`,
        });
      } else if (res.controlledCount > 0) {
        setGroupControlFeedback({
          type: 'warning',
          text: `Groupe « ${group.name} » : ${res.controlledCount} mis à jour, ${errCount} en échec (${res.errors[0]}).`,
        });
      } else {
        setGroupControlFeedback({
          type: 'error',
          text: `Groupe « ${group.name} » : échec (${res.errors[0] || 'aucune réponse'}).`,
        });
      }
    } catch (cause) {
      setGroupControlFeedback({
        type: 'error',
        text: cause instanceof Error ? cause.message : `Impossible de commander le groupe « ${group.name} ».`,
      });
    } finally {
      setControllingGroupId(null);
    }
  }

  async function toggleAlexaSmarthomeDevice(device: AlexaSmarthomeDevice) {
    const nextPower = !(device.isOn ?? false);
    setControllingSmarthomeId(device.entityId);
    setAlexaError('');
    try {
      const res = await apiFetch<{ ok: boolean; isOn?: boolean; power?: boolean }>(
        `/api/integrations/alexa/smarthome/${encodeURIComponent(device.entityId)}/control`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ isOn: nextPower }),
          timeoutMs: 25_000,
        }
      );
      const finalState = typeof res.isOn === 'boolean' ? res.isOn : typeof res.power === 'boolean' ? res.power : nextPower;
      setAlexaSmarthomeDevices((current) =>
        current.map((entry) =>
          entry.entityId === device.entityId
            ? { ...entry, isOn: finalState }
            : entry
        )
      );
    } catch (cause) {
      setAlexaError(cause instanceof Error ? cause.message : `Impossible de commander ${device.name}.`);
    } finally {
      setControllingSmarthomeId(null);
    }
  }

  async function changeAlexaSmarthomeColor(device: AlexaSmarthomeDevice, colorHex: string) {
    setControllingSmarthomeId(device.entityId);
    setAlexaError('');
    try {
      await apiFetch(
        `/api/integrations/alexa/smarthome/${encodeURIComponent(device.entityId)}/control`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ colorHex, isOn: true }),
          timeoutMs: 25_000,
        }
      );
      setAlexaSmarthomeDevices((current) =>
        current.map((entry) =>
          entry.entityId === device.entityId
            ? { ...entry, isOn: true, colorHex }
            : entry
        )
      );
    } catch (cause) {
      setAlexaError(cause instanceof Error ? cause.message : `Impossible de changer la couleur de ${device.name}.`);
    } finally {
      setControllingSmarthomeId(null);
    }
  }

  const roomNames = [
    ...new Set([
      ...devices.map((device) => device.room.trim()),
      ...deviceGroups.map((group) => group.name.trim()),
    ].filter((room) => room && room !== 'Tout' && room !== 'Serveur')),
  ].sort((left, right) => left.localeCompare(right, 'fr'));
  const roomDevices = selectedRoom === 'Tout' || selectedRoom === 'Serveur'
    ? devices
    : devices.filter((device) => device.room === selectedRoom || device.groups.includes(selectedRoom));
  const matchingDevices = roomDevices.filter((device) => {
    const query = searchQuery.trim().toLocaleLowerCase('fr');
    return !query || `${device.name} ${device.room} ${device.groups.join(' ')} ${device.ipAddress} ${device.model}`.toLocaleLowerCase('fr').includes(query);
  });
  const cameras = matchingDevices.filter((device) => device.brand === 'camera');
  const dashboardMjpegCameraIds = new Set(
    cameras
      .slice(0, 4)
      .filter((camera) => !camera.privacyMode && !cameraStreamFallbackIds[camera.id])
      .slice(0, 2)
      .map((camera) => camera.id)
  );
  const shouldRefreshCameraSnapshots =
    dashboardMode === 'widgets' &&
    enabledWidgetIds.has('cameras') &&
    cameras.slice(0, 4).some((camera) => !camera.privacyMode && !dashboardMjpegCameraIds.has(camera.id));

  useEffect(() => {
    const tabSid = dashboardStreamSidRef.current;
    const releaseDashboardStreams = () => {
      dashboardCameraImgRefs.current.forEach((img) => {
        try {
          img.removeAttribute('src');
          img.src = '';
        } catch {
          // Best-effort abort
        }
      });
      if (token) {
        void fetch(`/api/cameras/streams/release?sid=${encodeURIComponent(tabSid)}`, {
          method: 'POST',
          credentials: 'include',
          keepalive: true,
          headers: {
            'X-Requested-With': 'SysNest',
            Authorization: `Bearer ${token}`,
          },
        }).catch(() => {});
      }
    };
    window.addEventListener('pagehide', releaseDashboardStreams);
    return () => {
      window.removeEventListener('pagehide', releaseDashboardStreams);
      releaseDashboardStreams();
    };
  }, [token]);

  useEffect(() => {
    if (!shouldRefreshCameraSnapshots) return;
    const timer = window.setInterval(() => {
      setCameraSnapTick(Date.now());
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [shouldRefreshCameraSnapshots]);
  const smartDevices = matchingDevices.filter(
    (device) =>
      device.brand === 'tapo' ||
      device.brand === 'tplink' ||
      (device.brand === 'alexa' && (device.category === 'plug' || device.category === 'bulb'))
  );
  const lightGroups = deviceGroups.filter((group) => {
    if (group.controllableCount <= 0) return false;
    if (selectedRoom !== 'Tout' && selectedRoom !== 'Serveur' && group.name !== selectedRoom) return false;
    const query = searchQuery.trim().toLocaleLowerCase('fr');
    if (!query) return true;
    const memberNames = devices
      .filter((dev) => group.deviceIds.includes(dev.id))
      .map((dev) => dev.name)
      .join(' ');
    return `${group.name} ${memberNames}`.toLocaleLowerCase('fr').includes(query);
  });
  const sortedWifiClients = [...(wifiTraffic?.devices ?? [])].sort((a, b) =>
    ((b.downloadMbps ?? 0) + (b.uploadMbps ?? 0)) - ((a.downloadMbps ?? 0) + (a.uploadMbps ?? 0))
  );
  const searchNeedle = searchQuery.trim().toLocaleLowerCase('fr');
  const filteredWifiClients = sortedWifiClients.filter((client) =>
    !searchNeedle || `${client.name} ${client.ip} ${client.mac}`.toLocaleLowerCase('fr').includes(searchNeedle)
  );
  const onlineContainers = containers.filter((container) => container.status === 'online').length;
  const roomScopedWidgetIds = new Set<HomeWidgetId>(['devices', 'tapo', 'cameras']);
  const serverWidgetIds = new Set<HomeWidgetId>(['server', 'system', 'traffic', 'network', 'playon', 'streambridge', 'containers', 'activity', 'alerts']);
  const visibleWidgets = widgets.filter((widget) => {
    if (selectedRoom === 'Serveur' && !serverWidgetIds.has(widget.widgetId)) return false;
    const query = searchQuery.trim().toLocaleLowerCase('fr');
    if (!query) return true;
    const definition = HOME_WIDGETS.find((entry) => entry.id === widget.widgetId);
    if (`${widget.title} ${definition?.label ?? ''}`.toLocaleLowerCase('fr').includes(query)) return true;
    if (roomScopedWidgetIds.has(widget.widgetId) && matchingDevices.length > 0) return true;
    if (widget.widgetId === 'network' && filteredWifiClients.length > 0) return true;
    return widget.widgetId === 'alexa' && (
      alexaDevices.some((device) => device.name.toLocaleLowerCase('fr').includes(query)) ||
      alexaSmarthomeDevices.some((device) => device.name.toLocaleLowerCase('fr').includes(query))
    );
  });

  if (dashboardMode === 'maison') {
    return (
      <TapoHomeBoard
        token={token}
        userId={userId}
        devices={devices}
        deviceGroups={deviceGroups}
        smartActions={smartActions}
        firmwareUpdatesCount={firmwareUpdatesCount}
        onUpdateDevice={onUpdateDevice}
        onControlDeviceGroup={onControlDeviceGroup}
        onNavigate={onNavigate}
        onSwitchToWidgets={() => setDashboardModePersist('widgets')}
      />
    );
  }

  return (
    <div className="space-y-5">
      <section className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white/80 p-4 shadow-xl backdrop-blur-xl dark:border-white/10 dark:bg-gradient-to-br dark:from-[#17243a]/95 dark:via-[#111b2d]/95 dark:to-[#101727]/95 sm:p-6">
        <div aria-hidden="true" className="pointer-events-none absolute -right-14 -top-20 h-56 w-56 rounded-full bg-violet-500/10 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 left-1/3 h-48 w-48 rounded-full bg-cyan-400/10 blur-3xl" />
        <div className="relative flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-sky-600 dark:text-cyan-300">
              <span className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-violet-500 text-white shadow-lg shadow-violet-900/30"><Home className="h-3.5 w-3.5" /></span>
              SysNest · Maison intelligente
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white sm:text-3xl">
              {selectedRoom === 'Tout' ? 'Vue d’ensemble' : selectedRoom}
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {connectedClientCount} session(s) connectée(s) · widgets enregistrés dans ce navigateur
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {customizing && (
              <>
                <label className="sr-only" htmlFor="add-home-widget">Choisir un widget</label>
                <select
                  id="add-home-widget"
                  value={widgetToAdd}
                  onChange={(event) => setWidgetToAdd(event.target.value)}
                  className="min-w-48 rounded-xl border border-slate-300 bg-white/80 px-3 py-2.5 text-xs text-slate-800 shadow-sm dark:border-white/10 dark:bg-white/5 dark:text-slate-100"
                >
                  <option value="">Ajouter un widget…</option>
                  {HOME_WIDGETS.filter((widget) => isAdmin || !widget.adminOnly).map((widget) => (
                    <option key={widget.id} value={widget.id}>{widget.label}</option>
                  ))}
                </select>
                <button type="button" onClick={addWidget} disabled={!widgetToAdd} className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-violet-500 px-3.5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-violet-900/20 transition hover:brightness-110 disabled:opacity-40">
                  <Plus className="h-3.5 w-3.5" /> Ajouter
                </button>
                <button type="button" onClick={restoreDefaultWidgets} className="rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-medium text-slate-600 hover:bg-white dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5">
                  Réinitialiser
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setDashboardModePersist('maison')}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white/70 px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition hover:bg-white dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
            >
              <Home className="h-3.5 w-3.5" />
              Ma maison
            </button>
            <button type="button" onClick={() => setCustomizing((value) => !value)} aria-pressed={customizing} className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition ${customizing ? 'border-violet-400/40 bg-violet-500/15 text-violet-700 dark:text-violet-200' : 'border-slate-300 bg-white/70 text-slate-700 hover:bg-white dark:border-white/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10'}`}>
              {customizing ? <X className="h-3.5 w-3.5" /> : <Settings2 className="h-3.5 w-3.5" />}
              {customizing ? 'Terminer' : 'Personnaliser'}
            </button>
          </div>
        </div>
        <div className="relative mt-5 flex flex-col gap-3 border-t border-slate-200 pt-4 dark:border-white/10 lg:flex-row lg:items-center lg:justify-between">
          <nav aria-label="Pièces" className="flex min-w-0 items-center gap-1 overflow-x-auto pb-1">
            {['Tout', 'Serveur', ...roomNames].map((room, index) => (
              <button
                key={`${room}-${index}`}
                type="button"
                onClick={() => setSelectedRoom(room)}
                aria-pressed={selectedRoom === room}
                className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-medium transition ${
                  selectedRoom === room
                    ? 'bg-gradient-to-r from-sky-500 to-violet-500 text-white shadow-md shadow-violet-900/20'
                    : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/5'
                }`}
              >
                {room === 'Tout' ? 'Toutes les pièces' : room}
              </button>
            ))}
          </nav>
          <label className="relative block w-full lg:max-w-xs">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Rechercher widgets et appareils…"
              className="w-full rounded-full border border-slate-300 bg-white/70 py-2.5 pl-9 pr-3 text-xs text-slate-800 outline-none transition focus:border-sky-400 focus:ring-2 focus:ring-sky-400/20 dark:border-white/10 dark:bg-white/5 dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </label>
        </div>
      </section>
      {storageError && <p role="alert" className="text-xs text-amber-700 dark:text-amber-300">{storageError}</p>}
      {customizing && widgets.length > 0 && (
        <div className="rounded-2xl bg-sky-500/10 px-4 py-2.5 text-xs text-slate-700 dark:bg-sky-500/15 dark:text-sky-100">
          Glissez librement vos widgets dans toutes les directions (gauche, droite, haut, bas) pour les réorganiser.
        </div>
      )}
      {widgets.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-white/15 dark:bg-white/[0.02]">
          Aucun widget sur l’accueil. Activez le mode personnalisation pour en ajouter.
        </div>
      ) : visibleWidgets.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-white/15 dark:bg-white/[0.02]">
          Aucun widget ne correspond à cette recherche.
        </div>
      ) : (
        <div
          className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 xl:grid-cols-4"
          onDragOver={(event) => {
            if (!customizing) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
          }}
          onDrop={(event) => {
            if (!customizing) return;
            event.preventDefault();
            clearWidgetDrag();
          }}
        >
          {visibleWidgets.map((widget) => {
            const index = widgets.findIndex((entry) => entry.instanceId === widget.instanceId);
            const definition = HOME_WIDGETS.find((entry) => entry.id === widget.widgetId);
            if (!definition) return null;
            let content: React.ReactNode = null;
            switch (widget.widgetId) {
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
              case 'system':
                content = analytics ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-xl font-semibold text-slate-900 dark:text-slate-100">{analytics.telemetry.hostname}</p>
                        <p className="text-[10px] text-slate-500">{analytics.telemetry.platform} · {formatUptime(analytics.telemetry.uptimeSeconds)}</p>
                      </div>
                      <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">Système actif</span>
                    </div>
                    <div className="space-y-3">
                      <SystemMeter label="CPU" value={analytics.telemetry.cpuLoadPercent} detail={`${analytics.telemetry.cpuCores} cœurs`} color="from-cyan-400 to-sky-500" />
                      <SystemMeter label="RAM" value={analytics.telemetry.ramPercent} detail={`${analytics.telemetry.ramUsedGb} / ${analytics.telemetry.ramTotalGb} Go`} color="from-violet-400 to-fuchsia-500" />
                    </div>
                    <button type="button" onClick={() => onNavigate('analytics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-cyan-300">Ouvrir l’état complet →</button>
                  </div>
                ) : <p className="text-xs text-slate-500">Chargement des données système…</p>;
                break;
              case 'traffic':
                content = <TrafficWidget analytics={analytics} />;
                break;
              case 'network':
                content = (
                  <div className="space-y-3">
                    {wifiError ? <WidgetError message={wifiError} /> : !integrations?.hasGigaHubPassword ? (
                      <p className="text-xs text-slate-500">Configurez le Bell Giga Hub dans Domotique &amp; Wi-Fi pour afficher les clients.</p>
                    ) : filteredWifiClients.length ? (
                      <>
                        <div className="flex items-center gap-2 text-xs text-slate-500"><Wifi className="h-4 w-4" /> {wifiTraffic?.devices.length} clients Wi-Fi · {wifiTraffic?.source}</div>
                        {filteredWifiClients.slice(0, 5).map((client) => (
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
              case 'devices':
                content = (
                  <div className="space-y-3">
                    <div className="flex items-end justify-between">
                      <div>
                        <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100">{matchingDevices.length}</p>
                        <p className="text-[10px] text-slate-500">appareils · {selectedRoom === 'Tout' ? 'toutes les pièces' : selectedRoom}</p>
                      </div>
                      <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[10px] text-emerald-600 dark:text-emerald-300">{matchingDevices.filter((device) => device.status === 'online').length} en ligne</span>
                    </div>
                    {matchingDevices.slice(0, 5).map((device) => (
                      <div key={device.id} className="flex items-center justify-between gap-3 border-t border-slate-200/70 pt-2 dark:border-white/5">
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">{device.name}</p>
                          <p className="truncate text-[10px] text-slate-500">{device.room} · {device.category}</p>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] ${device.status === 'online' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-slate-500/10 text-slate-500'}`}>{device.status === 'online' ? 'En ligne' : 'Hors ligne'}</span>
                      </div>
                    ))}
                    <button type="button" onClick={() => onNavigate('domotics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-cyan-300">Gérer les appareils →</button>
                  </div>
                );
                break;
              case 'tapo':
                content = (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-xs text-slate-500"><CheckCircle2 className="h-4 w-4" /> {smartDevices.filter((device) => device.status === 'online').length} en ligne · {smartDevices.length} appareil(s)</div>
                    {deviceControlError && <WidgetError message={deviceControlError} />}
                    {groupControlFeedback && (
                      <p
                        role="status"
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                          groupControlFeedback.type === 'ok'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : groupControlFeedback.type === 'warning'
                              ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'
                              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                        }`}
                      >
                        {groupControlFeedback.text}
                      </p>
                    )}
                    {onControlDeviceGroup && lightGroups.length > 0 && (
                      <div className="space-y-2 rounded-xl border border-slate-200/70 bg-slate-50/60 p-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          <Layers className="h-3 w-3 text-sky-600 dark:text-cyan-400" />
                          <span>Groupes de lumières ({lightGroups.length})</span>
                        </div>
                        {lightGroups.slice(0, 6).map((group) => {
                          const groupBusy = controllingGroupId === group.id;
                          const groupMembers = devices.filter(
                            (dev) =>
                              (dev.category === 'bulb' || dev.category === 'plug') &&
                              (group.deviceIds.includes(dev.id) ||
                                dev.room.toLocaleLowerCase() === group.name.toLocaleLowerCase() ||
                                dev.groups.some((g) => g.toLocaleLowerCase() === group.name.toLocaleLowerCase()))
                          );
                          return (
                            <div
                              key={group.id}
                              className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/60 pt-2 first:border-t-0 first:pt-0 dark:border-white/5"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <Lightbulb
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                      group.activeCount > 0 ? 'text-amber-500' : 'text-slate-400'
                                    }`}
                                  />
                                  <span className="truncate text-xs font-medium text-slate-800 dark:text-slate-100">
                                    {group.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-slate-400">
                                    {group.activeCount}/{group.deviceCount}
                                  </span>
                                </div>
                                {groupMembers.length > 0 && (
                                  <p className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                                    {groupMembers.map((m) => m.name).join(' · ')}
                                  </p>
                                )}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={controllingGroupId !== null}
                                  onClick={() => void controlGroup(group, true)}
                                  className="inline-flex items-center gap-1 rounded-full bg-emerald-700 px-2.5 py-1 text-[10px] font-medium text-white transition hover:bg-emerald-800 disabled:opacity-45 cursor-pointer"
                                >
                                  <Power className="h-2.5 w-2.5" />
                                  {groupBusy ? '…' : 'Allumer'}
                                </button>
                                <button
                                  type="button"
                                  disabled={controllingGroupId !== null}
                                  onClick={() => void controlGroup(group, false)}
                                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[10px] font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-45 dark:border-white/15 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10 cursor-pointer"
                                >
                                  <Power className="h-2.5 w-2.5" />
                                  Éteindre
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {smartDevices.length ? smartDevices.slice(0, 5).map((device) => (
                      <div key={device.id} className="flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-xs dark:border-white/5">
                        <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{device.name}<span className="ml-1 text-slate-400">{device.room}</span></span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {device.category === 'bulb' && (
                            <input
                              type="color"
                              value={device.colorHex || '#3b82f6'}
                              disabled={controllingDeviceId !== null}
                              aria-label={`Couleur de ${device.name}`}
                              onChange={(e) => void changeDeviceColor(device, e.target.value)}
                              className="h-5 w-6 rounded border-0 bg-transparent p-0 cursor-pointer disabled:opacity-50"
                            />
                          )}
                          <button type="button" disabled={controllingDeviceId !== null} onClick={() => void toggleDevice(device)} className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${device.isOn ? 'bg-amber-400/15 text-amber-700 dark:text-amber-200' : 'bg-slate-500/10 text-slate-500 dark:text-slate-300'}`}>
                            {controllingDeviceId === device.id ? 'Envoi…' : device.isOn ? 'Allumé' : 'Éteint'}
                          </button>
                        </div>
                      </div>
                    )) : <p className="text-xs text-slate-500">Aucun appareil Tapo / TP-Link / Alexa détecté.</p>}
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
                        {cameras.slice(0, 4).map((camera) => {
                          if (camera.privacyMode) {
                            return (
                              <button key={camera.id} type="button" onClick={() => onNavigate('cameras')} className="group relative aspect-video overflow-hidden rounded-lg bg-slate-950 text-left">
                                <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-slate-950/95 px-2 text-center">
                                  <EyeOff className="h-5 w-5 text-amber-400" />
                                  <span className="text-[10px] font-medium text-amber-200">Mode privé · OFF</span>
                                </div>
                                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 p-2 text-[11px] font-medium text-white">{camera.name}</span>
                              </button>
                            );
                          }
                          const useMjpeg = dashboardMjpegCameraIds.has(camera.id);
                          const tabSid = dashboardStreamSidRef.current;
                          const previewSrc = useMjpeg
                            ? `/api/cameras/${camera.id}/live.mjpg?token=${encodeURIComponent(token)}&quality=sub&sid=${encodeURIComponent(tabSid)}`
                            : `/api/cameras/${camera.id}/live.jpg?token=${encodeURIComponent(token)}&t=${cameraSnapTick}`;
                          const isStreamReady = Boolean(cameraStreamReadyIds[camera.id]);
                          return (
                            <button key={camera.id} type="button" onClick={() => onNavigate('cameras')} className="group relative aspect-video overflow-hidden rounded-lg bg-slate-950 text-left">
                              <img
                                ref={(el) => {
                                  if (el) dashboardCameraImgRefs.current.set(camera.id, el);
                                  else dashboardCameraImgRefs.current.delete(camera.id);
                                }}
                                src={previewSrc}
                                alt={`Aperçu de ${camera.name}`}
                                className="h-full w-full object-cover transition-opacity group-hover:opacity-80"
                                onError={() => {
                                  setCameraStreamReadyIds((current) => {
                                    if (!current[camera.id]) return current;
                                    const next = { ...current };
                                    delete next[camera.id];
                                    return next;
                                  });
                                  if (useMjpeg) {
                                    setCameraStreamFallbackIds((current) => (
                                      current[camera.id] ? current : { ...current, [camera.id]: true }
                                    ));
                                  } else {
                                    setCameraStreamErrors((current) => (
                                      current[camera.id] ? current : { ...current, [camera.id]: true }
                                    ));
                                  }
                                }}
                                onLoad={() => {
                                  setCameraStreamReadyIds((current) => (
                                    current[camera.id] ? current : { ...current, [camera.id]: true }
                                  ));
                                  setCameraStreamErrors((current) => {
                                    if (!current[camera.id]) return current;
                                    const next = { ...current };
                                    delete next[camera.id];
                                    return next;
                                  });
                                }}
                              />
                              {!isStreamReady && !cameraStreamErrors[camera.id] && (
                                <span className="absolute inset-0 grid place-items-center bg-slate-950/60 text-[10px] font-medium text-slate-200">
                                  Connexion…
                                </span>
                              )}
                              {cameraStreamErrors[camera.id] && (
                                <span className="absolute inset-0 grid place-items-center bg-slate-950/85 px-3 text-center text-[10px] text-red-200">
                                  Flux indisponible — vérifiez le RTSP et le compte caméra
                                </span>
                              )}
                              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 p-2 text-[11px] font-medium text-white">{camera.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : <p className="text-xs text-slate-500">Aucune caméra enregistrée.</p>}
                  </div>
                );
                break;
              case 'alexa':
                content = (
                  <div className="space-y-3">
                    {!integrations?.hasAlexaAccount ? (
                      <p className="text-xs text-slate-500">Connectez Amazon Alexa depuis Domotique pour voir et contrôler vos appareils.</p>
                    ) : (
                      <>
                        {alexaError && <WidgetError message={alexaError} />}
                        {alexaSmarthomeDevices.length > 0 && (
                          <div className="space-y-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Lumières &amp; prises Alexa</p>
                            {alexaSmarthomeDevices.slice(0, 4).map((device) => (
                              <div key={device.entityId} className="flex items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-xs dark:border-white/5">
                                <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{device.name}</span>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {(device.supportsColor || device.category === 'bulb') && (
                                    <input
                                      type="color"
                                      value={device.colorHex || '#3b82f6'}
                                      disabled={controllingSmarthomeId !== null}
                                      aria-label={`Couleur de ${device.name}`}
                                      onChange={(e) => void changeAlexaSmarthomeColor(device, e.target.value)}
                                      className="h-5 w-6 rounded border-0 bg-transparent p-0 cursor-pointer disabled:opacity-50"
                                    />
                                  )}
                                  <button
                                    type="button"
                                    disabled={controllingSmarthomeId !== null}
                                    onClick={() => void toggleAlexaSmarthomeDevice(device)}
                                    className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                                      device.isOn ? 'bg-amber-400/15 text-amber-700 dark:text-amber-200' : 'bg-slate-500/10 text-slate-500 dark:text-slate-300'
                                    }`}
                                  >
                                    {controllingSmarthomeId === device.entityId ? 'Envoi…' : device.isOn ? 'Allumé' : 'Éteint'}
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                        {alexaDevices.length > 0 ? (
                          <div className="space-y-1.5">
                            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Enceintes Echo</p>
                            {alexaDevices.slice(0, 4).map((device) => (
                              <div key={device.serialNumber} className="flex items-center justify-between gap-3 text-xs">
                                <span className="min-w-0 truncate text-slate-700 dark:text-slate-300">{device.name}</span>
                                <span className={device.online ? 'shrink-0 text-emerald-700 dark:text-emerald-400' : 'shrink-0 text-slate-500'}>
                                  {device.online ? 'En ligne' : 'Hors ligne'}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : alexaSmarthomeDevices.length === 0 && !alexaError ? (
                          <p className="text-xs text-slate-500">Aucun appareil Alexa disponible.</p>
                        ) : null}
                      </>
                    )}
                    <button type="button" onClick={() => onNavigate('domotics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Gérer Alexa →</button>
                  </div>
                );
                break;
              case 'televisions':
                content = <TelevisionsWidget token={token} isAdmin={isAdmin} />;
                break;
              case 'phone':
                content = (
                  <div className="space-y-3">
                    {phoneStatusError && <WidgetError message={phoneStatusError} />}
                    <div className="flex items-center gap-3">
                      <span className={`grid h-10 w-10 place-items-center rounded-xl ${phoneRelayConnected ? 'bg-emerald-500/15 text-emerald-400' : 'bg-slate-500/10 text-slate-400'}`}><Smartphone className="h-5 w-5" /></span>
                      <div>
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{phoneRelayConnected ? 'Téléphone connecté' : 'Téléphone hors ligne'}</p>
                        <p className="text-[10px] text-slate-500">Relais direct · aucune donnée enregistrée sur le serveur</p>
                      </div>
                    </div>
                    <button type="button" onClick={() => onNavigate('phone')} className="text-xs font-medium text-sky-700 hover:underline dark:text-cyan-300">Ouvrir les SMS et notifications →</button>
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
              case 'alerts':
                content = (
                  <div className="space-y-2.5">
                    {logs.length ? logs.slice(0, 4).map((log) => (
                      <div key={log.id} className="flex gap-2.5 border-b border-slate-200/70 pb-2 last:border-0 dark:border-white/5">
                        <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-violet-500/10 text-violet-400"><Bell className="h-3.5 w-3.5" /></span>
                        <div className="min-w-0">
                          <p className="line-clamp-2 text-xs font-medium text-slate-800 dark:text-slate-200">{log.message}</p>
                          <p className="mt-1 text-[10px] text-slate-500">{log.category} · {new Date(log.createdAt).toLocaleTimeString('fr-CA', { hour: '2-digit', minute: '2-digit' })}</p>
                        </div>
                      </div>
                    )) : <p className="py-3 text-center text-xs text-slate-500">Aucune alerte récente.</p>}
                    <button type="button" onClick={() => onNavigate('analytics')} className="text-xs font-medium text-sky-700 hover:underline dark:text-cyan-300">Voir l’activité complète →</button>
                  </div>
                );
                break;
              case 'calendar':
                content = <CalendarWidget />;
                break;
              case 'shortcuts':
                content = (
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      { label: 'Maison', tab: 'domotics' as const, icon: Home, color: 'text-cyan-300 bg-cyan-400/10' },
                      { label: 'Caméras', tab: 'cameras' as const, icon: Camera, color: 'text-violet-300 bg-violet-400/10' },
                      { label: 'Serveur', tab: 'analytics' as const, icon: Server, color: 'text-emerald-300 bg-emerald-400/10' },
                      { label: 'Téléphone', tab: 'phone' as const, icon: Smartphone, color: 'text-sky-300 bg-sky-400/10' },
                    ]).map(({ label, tab, icon: Icon, color }) => (
                      <button key={tab} type="button" onClick={() => onNavigate(tab)} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-2.5 text-left text-xs font-medium text-slate-700 transition hover:border-sky-400/40 hover:bg-white dark:border-white/5 dark:bg-white/[0.03] dark:text-slate-200 dark:hover:bg-white/[0.07]">
                        <span className={`grid h-8 w-8 place-items-center rounded-lg ${color}`}><Icon className="h-4 w-4" /></span>
                        {label}
                      </button>
                    ))}
                  </div>
                );
                break;
            }
            return (
              <WidgetCard
                key={widget.instanceId}
                widget={widget}
                title={widget.title || definition.label}
                index={index}
                count={widgets.length}
                editing={customizing}
                isDragging={customizing && draggingWidget === widget.instanceId}
                dropSide={customizing && dragOverWidget === widget.instanceId && draggingWidget !== widget.instanceId ? dragOverWidgetSide : null}
                onMove={moveWidget}
                onUpdate={updateWidget}
                onDuplicate={duplicateWidget}
                onRemove={removeWidget}
                onDragStart={(id) => {
                  setDraggingWidget(id);
                  setDragOverWidget(null);
                  setDragOverWidgetSide(null);
                }}
                onDragOverTarget={(id, side) => {
                  if (draggingWidget === id) return;
                  if (dragOverWidget !== id) setDragOverWidget(id);
                  if (dragOverWidgetSide !== side) setDragOverWidgetSide(side);
                }}
                onDragLeaveTarget={(id) => {
                  if (dragOverWidget === id) {
                    setDragOverWidget(null);
                    setDragOverWidgetSide(null);
                  }
                }}
                onDragEnd={clearWidgetDrag}
                onDrop={(sourceFromTransfer, target, position) => {
                  const source = draggingWidget || sourceFromTransfer;
                  if (source && source !== target) {
                    setWidgets((current) => moveHomeWidget(current, source, target, position));
                  }
                  clearWidgetDrag();
                }}
                onTouchDragStart={(id) => {
                  touchWidgetDragRef.current = id;
                  touchWidgetDropRef.current = null;
                  setDraggingWidget(id);
                  setDragOverWidget(null);
                  setDragOverWidgetSide(null);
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

function SystemMeter({
  label,
  value,
  detail,
  color,
}: {
  label: string;
  value: number;
  detail: string;
  color: string;
}) {
  const percent = Math.max(0, Math.min(100, value));
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-600 dark:text-slate-300">{label}</span>
        <span className="font-mono tabular-nums text-slate-800 dark:text-slate-100">{percent}% <span className="ml-1 text-[10px] text-slate-500">{detail}</span></span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
        <div className={`h-full rounded-full bg-gradient-to-r ${color} transition-[width] duration-700`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function WidgetError({ message }: { message: string }) {
  return <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">{message}</p>;
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Camera,
  ChevronLeft,
  ChevronRight,
  Circle,
  EyeOff,
  GripVertical,
  LayoutGrid,
  MapPin,
  Maximize2,
  Minimize2,
  Plus,
  Power,
  Settings,
  Settings2,
  Square,
  Star,
  Sun,
  Video,
  X,
} from 'lucide-react';
import { apiFetch, formatBytes } from '../lib/api';
import type {
  CameraRecording,
  CameraRecordingState,
  DeviceGroupSummary,
  HomeDevice,
  SmartAction,
} from '../types';

export type TapoDestinationTab =
  | 'analytics'
  | 'domotics'
  | 'smart'
  | 'cameras'
  | 'firmware'
  | 'streaming'
  | 'containers'
  | 'tailscale'
  | 'users'
  | 'phone';

interface TapoHomeBoardProps {
  token: string;
  userId: number;
  devices: HomeDevice[];
  deviceGroups: DeviceGroupSummary[];
  smartActions?: SmartAction[];
  firmwareUpdatesCount?: number;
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
  onNavigate: (tab: TapoDestinationTab) => void;
  onSwitchToWidgets: () => void;
}

interface PresetSwatch {
  id: string;
  label: string;
  kind: 'auto' | 'white' | 'color';
  colorTemp?: number;
  colorHex?: string;
  brightness: number;
  swatchBg: string;
}

interface LightingScene {
  id: string;
  name: string;
  subtitle: string;
  brightness: number;
  colorTemp?: number;
  colorHex?: string;
  accent: string;
}

type DetailTarget =
  | { kind: 'group'; id: string }
  | { kind: 'device'; id: number };

const DEFAULT_PRESETS: PresetSwatch[] = [
  { id: 'auto', label: 'A', kind: 'auto', colorTemp: 3500, brightness: 85, swatchBg: '#ffffff' },
  { id: 'warm', label: 'Blanc chaud', kind: 'white', colorTemp: 2700, brightness: 80, swatchBg: '#fce8c5' },
  { id: 'blue', label: 'Bleu', kind: 'color', colorHex: '#0026ff', brightness: 70, swatchBg: '#0026ff' },
  { id: 'red', label: 'Rouge', kind: 'color', colorHex: '#ff1200', brightness: 70, swatchBg: '#ff1200' },
  { id: 'green', label: 'Vert', kind: 'color', colorHex: '#0fe012', brightness: 70, swatchBg: '#0fe012' },
  { id: 'violet', label: 'Violet', kind: 'color', colorHex: '#a020f0', brightness: 70, swatchBg: '#a020f0' },
  { id: 'yellow', label: 'Jaune', kind: 'color', colorHex: '#ffe100', brightness: 80, swatchBg: '#ffe100' },
  { id: 'orange', label: 'Ambre', kind: 'color', colorHex: '#ff7a00', brightness: 75, swatchBg: '#ff7a00' },
];

const LIGHTING_SCENES: LightingScene[] = [
  { id: 'lecture', name: 'Lecture', subtitle: '4500 K · 90 %', brightness: 90, colorTemp: 4500, accent: '#f59e0b' },
  { id: 'detente', name: 'Détente', subtitle: '2700 K · 45 %', brightness: 45, colorTemp: 2700, accent: '#fb923c' },
  { id: 'cinema', name: 'Cinéma', subtitle: 'Indigo · 18 %', brightness: 18, colorHex: '#4f46e5', accent: '#6366f1' },
  { id: 'concentration', name: 'Focus', subtitle: '5800 K · 100 %', brightness: 100, colorTemp: 5800, accent: '#0ea5e9' },
  { id: 'nuit', name: 'Veilleuse', subtitle: '2500 K · 8 %', brightness: 8, colorTemp: 2500, accent: '#eab308' },
  { id: 'soiree', name: 'Soirée', subtitle: 'Magenta · 55 %', brightness: 55, colorHex: '#d946ef', accent: '#e879f9' },
];

function hueToHex(hue: number): string {
  const h = ((hue % 360) + 360) % 360;
  const c = 1;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const hex = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function hexToHue(hex: string): number {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 210;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return Math.round(((h * 60) + 360) % 360);
}

function readFavorites(userId: number): string[] | null {
  try {
    const raw = window.localStorage.getItem(`sysnest.tapo.favorites.v1.${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : null;
  } catch {
    return null;
  }
}

function readFavoriteSpans(userId: number): Record<string, 1 | 2> {
  try {
    const raw = window.localStorage.getItem(`sysnest.tapo.favoriteSpans.v1.${userId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Record<string, 1 | 2> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === 1 || v === 2) clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

function readPresets(userId: number): PresetSwatch[] {
  try {
    const raw = window.localStorage.getItem(`sysnest.tapo.presets.v1.${userId}`);
    if (!raw) return DEFAULT_PRESETS;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed as PresetSwatch[];
    }
  } catch {
    // Fallback to defaults
  }
  return DEFAULT_PRESETS;
}

function isCameraDevice(device: HomeDevice): boolean {
  return device.brand === 'camera' || device.category === 'camera';
}

function createStreamSid(): string {
  return `tapo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getCircadianPatch(): { brightness: number; colorTemp: number; label: string } {
  const hour = new Date().getHours();
  if (hour >= 6 && hour < 9) return { brightness: 65, colorTemp: 3500, label: 'Matin doux (3500 K · 65 %)' };
  if (hour >= 9 && hour < 17) return { brightness: 100, colorTemp: 5200, label: 'Lumière du jour (5200 K · 100 %)' };
  if (hour >= 17 && hour < 21) return { brightness: 70, colorTemp: 3200, label: 'Soirée chaude (3200 K · 70 %)' };
  return { brightness: 20, colorTemp: 2500, label: 'Nuit reposante (2500 K · 20 %)' };
}

function CameraGlyph({ muted = false }: { muted?: boolean }) {
  return (
    <svg viewBox="0 0 48 48" className={`h-10 w-10 ${muted ? 'opacity-45 grayscale' : ''}`} aria-hidden="true">
      <rect x="13" y="34" width="22" height="7" rx="3.5" fill="#bfd7f6" />
      <rect x="19" y="29" width="10" height="8" rx="2" fill="#9bc2f0" />
      <circle cx="24" cy="19" r="11" fill="#dbeafe" stroke="#bfdbfe" strokeWidth="1.5" />
      <circle cx="24" cy="19" r="6" fill="#1e3a8a" />
      <circle cx="24" cy="19" r="3" fill="#0f172a" />
      <circle cx="26" cy="17" r="1.4" fill="#93c5fd" />
    </svg>
  );
}

function GroupLightsGlyph({ active = false, count = 3 }: { active?: boolean; count?: number }) {
  const color = active ? '#60a5fa' : '#9ca3af';
  const rail = active ? '#3b82f6' : '#6b7280';
  const pendants = count >= 4 ? [11, 20, 29, 38] : [13, 24, 35];
  return (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      <rect x="7" y="13" width="34" height="3" rx="1.5" fill={rail} />
      {pendants.map((x) => (
        <g key={x}>
          <line x1={x} y1="16" x2={x} y2="27" stroke={rail} strokeWidth="2" strokeLinecap="round" />
          <path d={`M${x - 3.5} 26h7l1 5a4.5 4.5 0 0 1-9 0l1-5Z`} fill={color} />
        </g>
      ))}
    </svg>
  );
}

function LampGlyph({ active = false, offline = false }: { active?: boolean; offline?: boolean }) {
  const shade = offline ? '#cbd5e1' : active ? '#fbbf24' : '#9ca3af';
  const pole = offline ? '#cbd5e1' : active ? '#64748b' : '#9ca3af';
  return (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      {active && !offline && <circle cx="24" cy="16" r="11" fill="#fde68a" opacity="0.35" />}
      <path d="M16 11h16l3 10H13l3-10Z" fill={shade} />
      <rect x="23" y="21" width="2" height="17" rx="1" fill={pole} />
      <rect x="17" y="37" width="14" height="3" rx="1.5" fill={pole} />
    </svg>
  );
}

function HubGlyph({ offline = false }: { offline?: boolean }) {
  return (
    <svg viewBox="0 0 48 48" className={`h-10 w-10 ${offline ? 'opacity-45 grayscale' : ''}`} aria-hidden="true">
      <rect x="9" y="10" width="30" height="28" rx="6" fill="#99e2d8" />
      <rect x="9" y="23" width="30" height="2.2" fill="#469e98" />
      <rect x="9" y="27.5" width="30" height="2.2" fill="#469e98" />
      <rect x="9" y="32" width="30" height="2.2" fill="#469e98" />
    </svg>
  );
}

function PlugGlyph({ active = false, offline = false }: { active?: boolean; offline?: boolean }) {
  const fill = offline ? '#cbd5e1' : active ? '#38bdf8' : '#94a3b8';
  return (
    <svg viewBox="0 0 48 48" className="h-10 w-10" aria-hidden="true">
      <rect x="11" y="11" width="26" height="26" rx="8" fill={active && !offline ? '#e0f2fe' : '#e2e8f0'} />
      <rect x="17" y="20" width="4" height="8" rx="2" fill={fill} />
      <rect x="27" y="20" width="4" height="8" rx="2" fill={fill} />
      <circle cx="24" cy="31" r="2.2" fill={fill} />
    </svg>
  );
}

export const TapoHomeBoard: React.FC<TapoHomeBoardProps> = ({
  token,
  userId,
  devices,
  deviceGroups,
  smartActions = [],
  firmwareUpdatesCount = 0,
  onUpdateDevice,
  onControlDeviceGroup,
  onNavigate,
  onSwitchToWidgets,
}) => {
  const [activeTab, setActiveTab] = useState<string>('favorites');
  const [detailTarget, setDetailTarget] = useState<DetailTarget | null>(null);
  const [presetTab, setPresetTab] = useState<'preset' | 'scenes'>('preset');
  const [editingPreset, setEditingPreset] = useState(false);
  const [colorMode, setColorMode] = useState<'white' | 'color'>('white');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const [favoriteKeys, setFavoriteKeys] = useState<string[] | null>(() => readFavorites(userId));
  const [favoriteSpans, setFavoriteSpans] = useState<Record<string, 1 | 2>>(() => readFavoriteSpans(userId));
  const [organizingFavorites, setOrganizingFavorites] = useState(false);
  const [draggingFavKey, setDraggingFavKey] = useState<string | null>(null);
  const [dragOverFavKey, setDragOverFavKey] = useState<string | null>(null);
  const [dragOverSide, setDragOverSide] = useState<'left' | 'right' | 'top' | 'bottom' | null>(null);
  const touchDragKeyRef = useRef<string | null>(null);
  const touchDropRef = useRef<{ key: string; position: 'before' | 'after' } | null>(null);
  const [presets, setPresets] = useState<PresetSwatch[]>(() => readPresets(userId));

  // Live camera feed lifecycle
  const streamSidRef = useRef<string>(createStreamSid());
  const cameraImgRefs = useRef<Map<number, HTMLImageElement>>(new Map());
  const [cameraFallbackIds, setCameraFallbackIds] = useState<Record<number, boolean>>({});
  const [cameraReadyIds, setCameraReadyIds] = useState<Record<number, boolean>>({});
  const [cameraErrorIds, setCameraErrorIds] = useState<Record<number, boolean>>({});
  const [cameraSnapTick, setCameraSnapTick] = useState<number>(() => Date.now());
  const [recordingCameraIds, setRecordingCameraIds] = useState<Record<number, boolean>>({});
  const [cameraActionBusy, setCameraActionBusy] = useState<Record<string, boolean>>({});

  // Local slider drafts inside the detail view for ultra-smooth dragging
  const [brightnessDraft, setBrightnessDraft] = useState<number>(80);
  const [colorTempDraft, setColorTempDraft] = useState<number>(3500);
  const [hueDraft, setHueDraft] = useState<number>(210);

  const defaultFavoriteOrder = useMemo(() => {
    const order: string[] = [];
    devices.filter(isCameraDevice).slice(0, 4).forEach((d) => order.push(`device:${d.id}`));
    deviceGroups.filter((g) => g.deviceCount > 0).slice(0, 2).forEach((g) => order.push(`group:${g.id}`));
    devices.filter((d) => !isCameraDevice(d)).slice(0, 4).forEach((d) => order.push(`device:${d.id}`));
    return order;
  }, [devices, deviceGroups]);

  const effectiveFavoriteOrder = useMemo(() => {
    if (favoriteKeys !== null) return favoriteKeys;
    return defaultFavoriteOrder;
  }, [favoriteKeys, defaultFavoriteOrder]);

  const effectiveFavorites = useMemo(
    () => new Set(effectiveFavoriteOrder),
    [effectiveFavoriteOrder]
  );

  const persistFavoriteOrder = useCallback(
    (next: string[]) => {
      const deduped = Array.from(new Set(next));
      setFavoriteKeys(deduped);
      try {
        window.localStorage.setItem(`sysnest.tapo.favorites.v1.${userId}`, JSON.stringify(deduped));
      } catch {
        // Ignore storage error
      }
    },
    [userId]
  );

  const persistFavoriteSpans = useCallback(
    (next: Record<string, 1 | 2>) => {
      setFavoriteSpans(next);
      try {
        window.localStorage.setItem(`sysnest.tapo.favoriteSpans.v1.${userId}`, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
    },
    [userId]
  );

  const toggleFavorite = useCallback(
    (key: string) => {
      const current = favoriteKeys ?? defaultFavoriteOrder;
      const exists = current.includes(key);
      const next = exists ? current.filter((item) => item !== key) : [...current, key];
      persistFavoriteOrder(next);
    },
    [favoriteKeys, defaultFavoriteOrder, persistFavoriteOrder]
  );

  const getDropPlacement = useCallback(
    (rect: DOMRect, clientX: number, clientY: number): {
      side: 'left' | 'right' | 'top' | 'bottom';
      position: 'before' | 'after';
    } => {
      const dx = rect.width > 0 ? (clientX - (rect.left + rect.width / 2)) / rect.width : 0;
      const dy = rect.height > 0 ? (clientY - (rect.top + rect.height / 2)) / rect.height : 0;
      if (Math.abs(dx) >= Math.abs(dy)) {
        return dx < 0 ? { side: 'left', position: 'before' } : { side: 'right', position: 'after' };
      }
      return dy < 0 ? { side: 'top', position: 'before' } : { side: 'bottom', position: 'after' };
    },
    []
  );

  const clearFavoriteDrag = useCallback(() => {
    setDraggingFavKey(null);
    setDragOverFavKey(null);
    setDragOverSide(null);
    touchDragKeyRef.current = null;
    touchDropRef.current = null;
  }, []);

  const moveFavoriteToTarget = useCallback(
    (sourceKey: string, targetKey: string, position?: 'before' | 'after') => {
      if (sourceKey === targetKey) return;
      const current = [...(favoriteKeys ?? defaultFavoriteOrder)];
      const fromIndex = current.indexOf(sourceKey);
      const toIndex = current.indexOf(targetKey);
      if (fromIndex === -1 || toIndex === -1) return;
      const [moved] = current.splice(fromIndex, 1);
      if (position === 'before' || position === 'after') {
        const nextTargetIndex = current.indexOf(targetKey);
        const insertIndex = position === 'after' ? nextTargetIndex + 1 : nextTargetIndex;
        current.splice(insertIndex, 0, moved);
      } else {
        current.splice(toIndex, 0, moved);
      }
      persistFavoriteOrder(current);
    },
    [favoriteKeys, defaultFavoriteOrder, persistFavoriteOrder]
  );

  useEffect(() => {
    if (!organizingFavorites) return;
    const handlePointerMove = (e: PointerEvent) => {
      const sourceKey = touchDragKeyRef.current;
      if (!sourceKey) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const card = el?.closest<HTMLElement>('[data-fav-key]');
      const targetKey = card?.dataset.favKey ?? null;
      if (!card || !targetKey || targetKey === sourceKey) {
        touchDropRef.current = null;
        setDragOverFavKey(null);
        setDragOverSide(null);
        return;
      }
      const { side, position } = getDropPlacement(card.getBoundingClientRect(), e.clientX, e.clientY);
      touchDropRef.current = { key: targetKey, position };
      setDragOverFavKey(targetKey);
      setDragOverSide(side);
    };
    const handlePointerUp = () => {
      const sourceKey = touchDragKeyRef.current;
      const drop = touchDropRef.current;
      if (sourceKey && drop) {
        moveFavoriteToTarget(sourceKey, drop.key, drop.position);
      }
      if (sourceKey) clearFavoriteDrag();
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [organizingFavorites, getDropPlacement, moveFavoriteToTarget, clearFavoriteDrag]);

  const shiftFavorite = useCallback(
    (key: string, delta: -1 | 1, visibleKeys: string[]) => {
      const current = [...(favoriteKeys ?? defaultFavoriteOrder)];
      const visIdx = visibleKeys.indexOf(key);
      const targetVisIdx = visIdx + delta;
      if (visIdx === -1 || targetVisIdx < 0 || targetVisIdx >= visibleKeys.length) return;
      const neighborKey = visibleKeys[targetVisIdx];
      const fromIdx = current.indexOf(key);
      const toIdx = current.indexOf(neighborKey);
      if (fromIdx === -1 || toIdx === -1) return;
      const [moved] = current.splice(fromIdx, 1);
      current.splice(toIdx, 0, moved);
      persistFavoriteOrder(current);
    },
    [favoriteKeys, defaultFavoriteOrder, persistFavoriteOrder]
  );

  const toggleFavoriteSpan = useCallback(
    (key: string, defaultSpan: 1 | 2) => {
      const curr = favoriteSpans[key] ?? defaultSpan;
      const nextSpan: 1 | 2 = curr === 2 ? 1 : 2;
      persistFavoriteSpans({ ...favoriteSpans, [key]: nextSpan });
    },
    [favoriteSpans, persistFavoriteSpans]
  );

  const resetFavorites = useCallback(() => {
    setFavoriteKeys(null);
    setFavoriteSpans({});
    try {
      window.localStorage.removeItem(`sysnest.tapo.favorites.v1.${userId}`);
      window.localStorage.removeItem(`sysnest.tapo.favoriteSpans.v1.${userId}`);
    } catch {
      // Ignore storage error
    }
  }, [userId]);

  const persistPresets = useCallback(
    (next: PresetSwatch[]) => {
      setPresets(next);
      try {
        window.localStorage.setItem(`sysnest.tapo.presets.v1.${userId}`, JSON.stringify(next));
      } catch {
        // Ignore storage error
      }
    },
    [userId]
  );

  const rooms = useMemo(() => {
    const names = new Set<string>();
    for (const group of deviceGroups) {
      if (group.name.trim()) names.add(group.name.trim());
    }
    for (const device of devices) {
      if (device.room.trim()) names.add(device.room.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'fr'));
  }, [devices, deviceGroups]);

  const nextSmartAction = useMemo(
    () => smartActions.find((action) => action.enabled) || smartActions[0] || null,
    [smartActions]
  );

  const activeGroup = useMemo(() => {
    if (!detailTarget || detailTarget.kind !== 'group') return null;
    return deviceGroups.find((g) => g.id === detailTarget.id) || null;
  }, [detailTarget, deviceGroups]);

  const activeDevice = useMemo(() => {
    if (!detailTarget || detailTarget.kind !== 'device') return null;
    return devices.find((d) => d.id === detailTarget.id) || null;
  }, [detailTarget, devices]);

  const activeGroupMembers = useMemo(() => {
    if (!activeGroup) return [];
    const idSet = new Set(activeGroup.deviceIds);
    return devices.filter((d) => idSet.has(d.id));
  }, [activeGroup, devices]);

  // Sync slider drafts when opening or switching a detail target
  useEffect(() => {
    if (activeDevice) {
      setBrightnessDraft(Math.max(1, Math.min(100, activeDevice.brightness || 80)));
      setColorTempDraft(Math.max(2500, Math.min(6500, activeDevice.colorTemp || 3500)));
      if (activeDevice.colorHex) {
        setColorMode('color');
        setHueDraft(hexToHue(activeDevice.colorHex));
      } else {
        setColorMode('white');
      }
    } else if (activeGroup) {
      const targetBulb =
        activeGroupMembers.find((d) => d.category === 'bulb' && d.isOn) ||
        activeGroupMembers.find((d) => d.category === 'bulb') ||
        activeGroupMembers[0];
      if (targetBulb) {
        setBrightnessDraft(Math.max(1, Math.min(100, targetBulb.brightness || 80)));
        setColorTempDraft(Math.max(2500, Math.min(6500, targetBulb.colorTemp || 3500)));
        if (targetBulb.colorHex) {
          setColorMode('color');
          setHueDraft(hexToHue(targetBulb.colorHex));
        } else {
          setColorMode('white');
        }
      }
    }
  }, [detailTarget, activeDevice?.id, activeDevice?.brightness, activeDevice?.colorTemp, activeDevice?.colorHex, activeGroup?.id]);

  const releaseCameraStreams = useCallback(() => {
    const tabSid = streamSidRef.current;
    cameraImgRefs.current.forEach((img) => {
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
  }, [token]);

  useEffect(() => {
    window.addEventListener('pagehide', releaseCameraStreams);
    return () => {
      window.removeEventListener('pagehide', releaseCameraStreams);
      releaseCameraStreams();
    };
  }, [releaseCameraStreams]);

  // Compute currently visible cameras for snapshot fallback polling
  const visibleCameraDevices = useMemo(() => {
    if (activeGroup || activeDevice) return [];
    return devices.filter((device) => {
      if (!isCameraDevice(device)) return false;
      if (activeTab === 'favorites') return effectiveFavorites.has(`device:${device.id}`);
      if (activeTab === 'all') return true;
      return (
        device.room.toLowerCase() === activeTab.toLowerCase() ||
        device.groups.some((g) => g.toLowerCase() === activeTab.toLowerCase())
      );
    });
  }, [activeDevice, activeGroup, activeTab, devices, effectiveFavorites]);

  const mjpegCameraIds = useMemo(() => {
    return new Set(
      visibleCameraDevices
        .filter((camera) => camera.status !== 'offline' && !camera.privacyMode && !cameraFallbackIds[camera.id])
        .slice(0, 2)
        .map((camera) => camera.id)
    );
  }, [visibleCameraDevices, cameraFallbackIds]);

  const shouldPollSnapshots = useMemo(() => {
    return visibleCameraDevices.some(
      (camera) => camera.status !== 'offline' && !camera.privacyMode && !mjpegCameraIds.has(camera.id)
    );
  }, [visibleCameraDevices, mjpegCameraIds]);

  useEffect(() => {
    if (!shouldPollSnapshots) return;
    const timer = window.setInterval(() => {
      setCameraSnapTick(Date.now());
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [shouldPollSnapshots]);

  const loadRecordingStatuses = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiFetch<CameraRecordingState>('/api/cameras/recordings', token, {
        timeoutMs: 12_000,
      });
      const active: Record<number, boolean> = {};
      for (const rec of data.recordings || []) {
        if (rec.status === 'recording') {
          active[rec.cameraId] = true;
        }
      }
      setRecordingCameraIds(active);
    } catch {
      // Keep previous state silently when polling
    }
  }, [token]);

  useEffect(() => {
    if (visibleCameraDevices.length === 0) return;
    void loadRecordingStatuses();
    const timer = window.setInterval(() => {
      void loadRecordingStatuses();
    }, 6_000);
    return () => window.clearInterval(timer);
  }, [visibleCameraDevices.length, loadRecordingStatuses]);

  const flashMessage = useCallback((type: 'ok' | 'error', text: string) => {
    setStatusMessage({ type, text });
    window.setTimeout(() => {
      setStatusMessage((curr) => (curr?.text === text ? null : curr));
    }, 3000);
  }, []);

  const handleCameraSnapshot = useCallback(
    async (camera: HomeDevice) => {
      const key = `snap:${camera.id}`;
      setCameraActionBusy((curr) => ({ ...curr, [key]: true }));
      try {
        await apiFetch(`/api/cameras/${camera.id}/snapshot`, token, {
          method: 'POST',
          timeoutMs: 15_000,
        });
        flashMessage('ok', `Photo enregistrée pour ${camera.name}.`);
      } catch (err) {
        flashMessage(
          'error',
          err instanceof Error ? err.message : `Erreur lors de la capture de ${camera.name}.`
        );
      } finally {
        setCameraActionBusy((curr) => {
          const next = { ...curr };
          delete next[key];
          return next;
        });
      }
    },
    [flashMessage, token]
  );

  const handleToggleRecording = useCallback(
    async (camera: HomeDevice) => {
      const key = `rec:${camera.id}`;
      const isRecording = Boolean(recordingCameraIds[camera.id]);
      setCameraActionBusy((curr) => ({ ...curr, [key]: true }));
      try {
        if (isRecording) {
          const stopped = await apiFetch<CameraRecording>(`/api/cameras/${camera.id}/recording`, token, {
            method: 'DELETE',
            timeoutMs: 15_000,
          });
          setRecordingCameraIds((curr) => {
            const next = { ...curr };
            delete next[camera.id];
            return next;
          });
          flashMessage(
            stopped.status === 'complete' ? 'ok' : 'error',
            stopped.status === 'complete'
              ? `Vidéo enregistrée : ${stopped.fileName} (${formatBytes(stopped.sizeBytes)}).`
              : stopped.error || 'Enregistrement arrêté sans fichier vidéo.'
          );
        } else {
          await apiFetch<CameraRecording>(`/api/cameras/${camera.id}/recording`, token, {
            method: 'POST',
            timeoutMs: 25_000,
          });
          setRecordingCameraIds((curr) => ({ ...curr, [camera.id]: true }));
          flashMessage('ok', `Enregistrement démarré pour ${camera.name}.`);
        }
        void loadRecordingStatuses();
      } catch (err) {
        flashMessage(
          'error',
          err instanceof Error
            ? err.message
            : isRecording
              ? `Impossible d’arrêter l’enregistrement de ${camera.name}.`
              : `Impossible d’enregistrer ${camera.name}.`
        );
      } finally {
        setCameraActionBusy((curr) => {
          const next = { ...curr };
          delete next[key];
          return next;
        });
      }
    },
    [flashMessage, loadRecordingStatuses, recordingCameraIds, token]
  );

  async function applyGroupPatch(
    group: DeviceGroupSummary,
    patch: { isOn?: boolean; brightness?: number; colorTemp?: number; colorHex?: string }
  ) {
    if (!onControlDeviceGroup) return;
    setBusyKey(`group:${group.id}`);
    try {
      const res = await onControlDeviceGroup(group.id, patch);
      if (res.failedCount > 0 && res.controlledCount === 0) {
        flashMessage('error', res.errors[0] || `Impossible de piloter ${group.name}.`);
      }
    } catch (err) {
      flashMessage('error', err instanceof Error ? err.message : `Erreur sur ${group.name}.`);
    } finally {
      setBusyKey(null);
    }
  }

  async function applyDevicePatch(device: HomeDevice, patch: Partial<HomeDevice>) {
    setBusyKey(`device:${device.id}`);
    try {
      await onUpdateDevice(device.id, patch);
    } catch (err) {
      flashMessage('error', err instanceof Error ? err.message : `Erreur sur ${device.name}.`);
    } finally {
      setBusyKey(null);
    }
  }

  async function applyDetailPatch(patch: {
    isOn?: boolean;
    brightness?: number;
    colorTemp?: number;
    colorHex?: string;
  }) {
    if (activeGroup) {
      await applyGroupPatch(activeGroup, patch);
    } else if (activeDevice) {
      await applyDevicePatch(activeDevice, patch);
    }
  }

  function handleSaveCurrentAsPreset() {
    const isColor = colorMode === 'color';
    const currentHex = hueToHex(hueDraft);
    const custom: PresetSwatch = {
      id: `custom-${Date.now()}`,
      label: isColor ? currentHex : `${colorTempDraft}K`,
      kind: isColor ? 'color' : 'white',
      colorTemp: isColor ? undefined : colorTempDraft,
      colorHex: isColor ? currentHex : undefined,
      brightness: brightnessDraft,
      swatchBg: isColor ? currentHex : colorTempDraft < 3400 ? '#fde68a' : colorTempDraft > 4800 ? '#dbeafe' : '#fef3c7',
    };
    persistPresets([...presets.slice(0, 7), custom]);
    setEditingPreset(false);
    flashMessage('ok', 'Préréglage enregistré dans ce navigateur.');
  }

  // ==================== DETAIL VIEW (Matches Screenshots 2 & 3) ====================
  if (activeGroup || activeDevice) {
    const targetKey = activeGroup ? `group:${activeGroup.id}` : `device:${activeDevice!.id}`;
    const targetName = activeGroup ? activeGroup.name : activeDevice!.name;
    const targetRoom = activeGroup ? activeGroup.name : activeDevice!.room || 'Maison';
    const isOn = activeGroup ? activeGroup.activeCount > 0 : Boolean(activeDevice!.isOn);
    const isFavorite = effectiveFavorites.has(targetKey);
    const supportsColor = activeGroup
      ? activeGroupMembers.some((d) => d.category === 'bulb') || activeGroup.controllableCount > 0
      : activeDevice!.category === 'bulb';
    const isBusy = busyKey === targetKey;

    return (
      <div className="min-h-[calc(100vh-8rem)] rounded-3xl bg-gradient-to-b from-sky-100/80 via-[#f2f6fb] to-[#f2f6fb] p-4 shadow-sm sm:p-6 dark:from-slate-900 dark:via-[#0b1220] dark:to-[#0b1220]">
        <div className="mx-auto max-w-xl space-y-4">
          {/* Header */}
          <header className="flex items-center justify-between gap-3 py-1">
            <button
              type="button"
              onClick={() => setDetailTarget(null)}
              aria-label="Retour"
              className="grid h-10 w-10 cursor-pointer place-items-center rounded-full text-slate-800 transition hover:bg-white/70 dark:text-slate-100 dark:hover:bg-white/10"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0 text-center">
              <h1 className="truncate text-lg font-semibold text-slate-900 dark:text-white">
                {targetName}
              </h1>
              <p className="flex items-center justify-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                <MapPin className="h-3 w-3" />
                {targetRoom}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('domotics')}
              aria-label="Paramètres des appareils"
              className="grid h-10 w-10 cursor-pointer place-items-center rounded-full text-slate-700 transition hover:bg-white/70 dark:text-slate-200 dark:hover:bg-white/10"
            >
              <Settings className="h-5 w-5" />
            </button>
          </header>

          {statusMessage && (
            <div
              className={`rounded-2xl px-4 py-2.5 text-xs font-medium ${
                statusMessage.type === 'ok'
                  ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                  : 'bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
              }`}
            >
              {statusMessage.text}
            </div>
          )}

          {/* Power card */}
          <section className="flex items-center justify-between gap-3 rounded-3xl bg-white px-5 py-4 shadow-[0_2px_14px_rgba(15,23,42,0.05)] dark:bg-slate-900">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Power</span>
            <div className="inline-flex rounded-full bg-slate-100 p-1 dark:bg-slate-800">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void applyDetailPatch({ isOn: true })}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                  isOn
                    ? 'bg-white text-sky-600 shadow-sm dark:bg-slate-950 dark:text-sky-400'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                Activé
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void applyDetailPatch({ isOn: false })}
                className={`cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                  !isOn
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                Désactivé
              </button>
            </div>
          </section>

          {supportsColor && (
            <>
              {/* Presets & Scenes */}
              <section className="space-y-4 rounded-3xl bg-white p-5 shadow-[0_2px_14px_rgba(15,23,42,0.05)] dark:bg-slate-900">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-5">
                    <button
                      type="button"
                      onClick={() => setPresetTab('preset')}
                      className={`relative cursor-pointer pb-1.5 text-sm font-semibold transition ${
                        presetTab === 'preset'
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      Mon préréglage
                      {presetTab === 'preset' && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-sky-500" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPresetTab('scenes')}
                      className={`relative cursor-pointer pb-1.5 text-sm font-semibold transition ${
                        presetTab === 'scenes'
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      Scènes
                      {presetTab === 'scenes' && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-sky-500" />
                      )}
                    </button>
                  </div>
                  {presetTab === 'preset' && (
                    <button
                      type="button"
                      onClick={() => setEditingPreset((v) => !v)}
                      className="cursor-pointer text-xs font-semibold text-sky-600 hover:text-sky-700 dark:text-sky-400"
                    >
                      {editingPreset ? 'Fermer' : 'Éditer'}
                    </button>
                  )}
                </div>

                {presetTab === 'preset' ? (
                  <>
                    <div className="flex items-center gap-3 overflow-x-auto pb-1">
                      {presets.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={isBusy}
                          title={preset.label}
                          onClick={() => {
                            setBrightnessDraft(preset.brightness);
                            if (preset.kind === 'color' && preset.colorHex) {
                              setColorMode('color');
                              setHueDraft(hexToHue(preset.colorHex));
                              void applyDetailPatch({
                                isOn: true,
                                brightness: preset.brightness,
                                colorHex: preset.colorHex,
                              });
                            } else {
                              setColorMode('white');
                              const temp = preset.colorTemp ?? 3500;
                              setColorTempDraft(temp);
                              void applyDetailPatch({
                                isOn: true,
                                brightness: preset.brightness,
                                colorTemp: temp,
                              });
                            }
                          }}
                          className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-full border border-slate-200 text-xs font-bold text-slate-700 transition hover:scale-105 active:scale-95 dark:border-slate-700 dark:text-slate-900"
                          style={{ backgroundColor: preset.swatchBg }}
                        >
                          {preset.kind === 'auto' ? 'A' : ''}
                        </button>
                      ))}
                    </div>

                    {editingPreset && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 px-4 py-3 text-xs dark:bg-slate-950">
                        <span className="text-slate-600 dark:text-slate-300">
                          Enregistrer l’état actuel ({brightnessDraft}% · {colorMode === 'color' ? hueToHex(hueDraft) : `${colorTempDraft} K`})
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => persistPresets(DEFAULT_PRESETS)}
                            className="cursor-pointer rounded-lg px-2.5 py-1 text-slate-500 hover:bg-slate-200/60 dark:hover:bg-slate-800"
                          >
                            Réinitialiser
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveCurrentAsPreset}
                            className="cursor-pointer rounded-lg bg-sky-500 px-3 py-1 font-semibold text-white hover:bg-sky-600"
                          >
                            Ajouter
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {LIGHTING_SCENES.map((scene) => (
                      <button
                        key={scene.id}
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setBrightnessDraft(scene.brightness);
                          if (scene.colorHex) {
                            setColorMode('color');
                            setHueDraft(hexToHue(scene.colorHex));
                            void applyDetailPatch({
                              isOn: true,
                              brightness: scene.brightness,
                              colorHex: scene.colorHex,
                            });
                          } else if (scene.colorTemp) {
                            setColorMode('white');
                            setColorTempDraft(scene.colorTemp);
                            void applyDetailPatch({
                              isOn: true,
                              brightness: scene.brightness,
                              colorTemp: scene.colorTemp,
                            });
                          }
                        }}
                        className="flex cursor-pointer items-center gap-2.5 rounded-2xl bg-slate-50 p-3 text-left transition hover:bg-slate-100 dark:bg-slate-800/70 dark:hover:bg-slate-800"
                      >
                        <span
                          className="h-7 w-7 shrink-0 rounded-full"
                          style={{ backgroundColor: scene.accent }}
                        />
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                            {scene.name}
                          </span>
                          <span className="block truncate text-[10px] text-slate-500 dark:text-slate-400">
                            {scene.subtitle}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {/* Brightness & White/Color card */}
              <section className="space-y-5 rounded-3xl bg-white p-5 shadow-[0_2px_14px_rgba(15,23,42,0.05)] dark:bg-slate-900">
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">Luminosité</span>
                    <span className="font-mono text-xs font-medium tabular-nums text-slate-500 dark:text-slate-400">
                      {brightnessDraft}%
                    </span>
                  </div>
                  <div className="relative h-12 w-full overflow-hidden rounded-2xl bg-slate-200/80 dark:bg-slate-800">
                    <div
                      className="h-full rounded-2xl bg-gradient-to-r from-amber-400 to-amber-300 transition-[width] duration-75"
                      style={{ width: `${Math.max(2, brightnessDraft)}%` }}
                    />
                    <input
                      type="range"
                      min={1}
                      max={100}
                      value={brightnessDraft}
                      aria-label="Luminosité"
                      onChange={(e) => setBrightnessDraft(Number(e.target.value))}
                      onMouseUp={() => void applyDetailPatch({ isOn: true, brightness: brightnessDraft })}
                      onTouchEnd={() => void applyDetailPatch({ isOn: true, brightness: brightnessDraft })}
                      onKeyUp={() => void applyDetailPatch({ isOn: true, brightness: brightnessDraft })}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </div>
                </div>

                <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-5">
                      <button
                        type="button"
                        onClick={() => setColorMode('white')}
                        className={`relative cursor-pointer pb-1.5 text-sm font-semibold transition ${
                          colorMode === 'white'
                            ? 'text-sky-600 dark:text-sky-400'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                        }`}
                      >
                        Blanc
                        {colorMode === 'white' && (
                          <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-sky-500" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setColorMode('color')}
                        className={`relative cursor-pointer pb-1.5 text-sm font-semibold transition ${
                          colorMode === 'color'
                            ? 'text-sky-600 dark:text-sky-400'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                        }`}
                      >
                        Couleur
                        {colorMode === 'color' && (
                          <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-sky-500" />
                        )}
                      </button>
                    </div>
                    <span className="font-mono text-xs tabular-nums text-slate-400">
                      {colorMode === 'white' ? `${colorTempDraft} K` : hueToHex(hueDraft).toUpperCase()}
                    </span>
                  </div>

                  {colorMode === 'white' ? (
                    <div
                      className="relative h-14 w-full overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-700"
                      style={{
                        background: 'linear-gradient(90deg, #fde8be 0%, #fff7e6 42%, #ffffff 55%, #e0f2fe 100%)',
                      }}
                    >
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-evenly">
                        {[0, 1, 2, 3, 4, 5, 6].map((tick) => (
                          <span key={tick} className="h-5 w-px bg-slate-400/35" />
                        ))}
                      </div>
                      <span
                        className="pointer-events-none absolute top-1/2 h-9 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md ring-2 ring-sky-500/70"
                        style={{ left: `${((colorTempDraft - 2500) / 4000) * 100}%` }}
                      />
                      <input
                        type="range"
                        min={2500}
                        max={6500}
                        step={50}
                        value={colorTempDraft}
                        aria-label="Température de couleur"
                        onChange={(e) => setColorTempDraft(Number(e.target.value))}
                        onMouseUp={() => void applyDetailPatch({ isOn: true, colorTemp: colorTempDraft })}
                        onTouchEnd={() => void applyDetailPatch({ isOn: true, colorTemp: colorTempDraft })}
                        onKeyUp={() => void applyDetailPatch({ isOn: true, colorTemp: colorTempDraft })}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </div>
                  ) : (
                    <div
                      className="relative h-14 w-full overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-700"
                      style={{
                        background:
                          'linear-gradient(90deg, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
                      }}
                    >
                      <span
                        className="pointer-events-none absolute top-1/2 h-9 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md ring-2 ring-slate-900/40"
                        style={{ left: `${(hueDraft / 360) * 100}%` }}
                      />
                      <input
                        type="range"
                        min={0}
                        max={360}
                        value={hueDraft}
                        aria-label="Couleur"
                        onChange={(e) => setHueDraft(Number(e.target.value))}
                        onMouseUp={() => void applyDetailPatch({ isOn: true, colorHex: hueToHex(hueDraft) })}
                        onTouchEnd={() => void applyDetailPatch({ isOn: true, colorHex: hueToHex(hueDraft) })}
                        onKeyUp={() => void applyDetailPatch({ isOn: true, colorHex: hueToHex(hueDraft) })}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </div>
                  )}
                </div>
              </section>

              {/* Effects & Auto-Circadian quick cards */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setBrightnessDraft(48);
                    setColorMode('white');
                    setColorTempDraft(2600);
                    void applyDetailPatch({ isOn: true, brightness: 48, colorTemp: 2600 });
                    flashMessage('ok', 'Ambiance douce activée (2600 K · 48 %).');
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-3xl bg-white px-4 py-5 shadow-[0_2px_14px_rgba(15,23,42,0.05)] transition hover:bg-slate-50 active:scale-[0.98] dark:bg-slate-900 dark:hover:bg-slate-800"
                >
                  <Sun className="h-7 w-7 text-violet-500" />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">Effets</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    const patch = getCircadianPatch();
                    setBrightnessDraft(patch.brightness);
                    setColorMode('white');
                    setColorTempDraft(patch.colorTemp);
                    void applyDetailPatch({
                      isOn: true,
                      brightness: patch.brightness,
                      colorTemp: patch.colorTemp,
                    });
                    flashMessage('ok', `Biorythme : ${patch.label}.`);
                  }}
                  className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-3xl bg-white px-4 py-5 shadow-[0_2px_14px_rgba(15,23,42,0.05)] transition hover:bg-slate-50 active:scale-[0.98] dark:bg-slate-900 dark:hover:bg-slate-800"
                >
                  <Sun className="h-7 w-7 text-amber-500" />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Biorythme automatique
                  </span>
                </button>
              </div>
            </>
          )}

          {/* Group member devices */}
          {activeGroup && activeGroupMembers.length > 0 && (
            <section className="space-y-3 rounded-3xl bg-white p-5 shadow-[0_2px_14px_rgba(15,23,42,0.05)] dark:bg-slate-900">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Appareils de ce groupe
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('domotics')}
                  className="inline-flex cursor-pointer items-center gap-0.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  {activeGroupMembers.length}
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {activeGroupMembers.map((member) => {
                  const offline = member.status === 'offline';
                  const isBulb = member.category === 'bulb';
                  const dotColor = member.colorHex
                    ? member.colorHex
                    : member.isOn && !offline
                      ? member.colorTemp && member.colorTemp < 3600
                        ? '#fde68a'
                        : '#e0f2fe'
                      : 'transparent';
                  return (
                    <div
                      key={member.id}
                      onClick={() => setDetailTarget({ kind: 'device', id: member.id })}
                      className="flex cursor-pointer flex-col justify-between gap-3 rounded-2xl bg-slate-50 p-3.5 transition hover:bg-slate-100 dark:bg-slate-800/60 dark:hover:bg-slate-800"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {member.category === 'plug' ? (
                            <PlugGlyph active={member.isOn} offline={offline} />
                          ) : (
                            <GroupLightsGlyph active={member.isOn && !offline} count={3} />
                          )}
                          {isBulb && !offline && (
                            <div className="flex flex-col items-start gap-0.5">
                              <span
                                className="h-2.5 w-2.5 rounded-full border border-slate-300/60 dark:border-white/20"
                                style={{ backgroundColor: dotColor }}
                              />
                              <span className="font-mono text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-300">
                                {Math.max(1, Math.min(100, member.brightness || 100))}%
                              </span>
                            </div>
                          )}
                        </div>
                        {offline ? (
                          <span className="text-[11px] font-semibold text-amber-500">Hors ligne</span>
                        ) : (
                          <button
                            type="button"
                            aria-label={member.isOn ? `Éteindre ${member.name}` : `Allumer ${member.name}`}
                            disabled={busyKey === `device:${member.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              void applyDevicePatch(member, { isOn: !member.isOn });
                            }}
                            className={`grid h-9 w-9 cursor-pointer place-items-center rounded-full transition ${
                              member.isOn
                                ? 'bg-sky-500 text-white shadow-sm'
                                : 'bg-white text-slate-600 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-200'
                            }`}
                          >
                            <Power className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {member.name}
                        </p>
                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                          {member.room}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Favorites toggle */}
          <section className="flex items-center justify-between rounded-3xl bg-white px-5 py-4 shadow-[0_2px_14px_rgba(15,23,42,0.05)] dark:bg-slate-900">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Favoris</span>
            <button
              type="button"
              role="switch"
              aria-checked={isFavorite}
              aria-label="Afficher dans les favoris"
              onClick={() => toggleFavorite(targetKey)}
              className={`relative h-7 w-12 cursor-pointer rounded-full transition-colors ${
                isFavorite ? 'bg-sky-500' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${
                  isFavorite ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </section>
        </div>
      </div>
    );
  }

  // ==================== MAIN "MA MAISON" TILE BOARD (Screenshot 1) ====================
  type BoardTile =
    | { kind: 'group'; key: string; group: DeviceGroupSummary }
    | { kind: 'device'; key: string; device: HomeDevice };

  const allTiles: BoardTile[] = [
    ...deviceGroups
      .filter((g) => g.deviceCount > 0)
      .map((group) => ({ kind: 'group' as const, key: `group:${group.id}`, group })),
    ...devices.map((device) => ({ kind: 'device' as const, key: `device:${device.id}`, device })),
  ];

  const tileByKey = new Map<string, BoardTile>();
  for (const tile of allTiles) {
    tileByKey.set(tile.key, tile);
  }

  const orderedFavoriteTiles: BoardTile[] = effectiveFavoriteOrder
    .map((key) => tileByKey.get(key))
    .filter((tile): tile is BoardTile => Boolean(tile));

  const visibleFavoriteKeys = orderedFavoriteTiles.map((tile) => tile.key);

  const visibleTiles = allTiles.filter((tile) => {
    if (tile.kind === 'device' && isCameraDevice(tile.device)) return false;
    if (activeTab === 'favorites') return effectiveFavorites.has(tile.key);
    if (activeTab === 'all') return true;
    if (tile.kind === 'group') return tile.group.name.toLowerCase() === activeTab.toLowerCase();
    return (
      tile.device.room.toLowerCase() === activeTab.toLowerCase() ||
      tile.device.groups.some((g) => g.toLowerCase() === activeTab.toLowerCase())
    );
  });

  const activeCount = devices.filter((d) => d.isOn && d.status !== 'offline').length;
  const offlineCount = devices.filter((d) => d.status === 'offline').length;
  const isFavoritesTab = activeTab === 'favorites';
  const hasVisibleContent = isFavoritesTab
    ? orderedFavoriteTiles.length > 0
    : visibleCameraDevices.length > 0 || visibleTiles.length > 0;

  function renderFavoriteToolbar(key: string, label: string, defaultSpan: 1 | 2) {
    const idx = visibleFavoriteKeys.indexOf(key);
    const span = favoriteSpans[key] ?? defaultSpan;
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-wrap items-center justify-between gap-1.5 rounded-2xl bg-slate-900/85 px-2 py-1 text-white shadow-sm backdrop-blur-md"
      >
        <span
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse') return;
            e.preventDefault();
            e.stopPropagation();
            touchDragKeyRef.current = key;
            touchDropRef.current = null;
            setDraggingFavKey(key);
            setDragOverFavKey(null);
            setDragOverSide(null);
          }}
          className="inline-flex touch-none select-none items-center gap-1 text-[10px] font-medium text-slate-300"
        >
          <GripVertical className="h-3.5 w-3.5 cursor-grab active:cursor-grabbing" />
          <span className="hidden sm:inline">Déplacer</span>
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={idx <= 0}
            aria-label={`Déplacer ${label} avant`}
            title="Déplacer vers la gauche / haut"
            onClick={() => shiftFavorite(key, -1, visibleFavoriteKeys)}
            className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-white/15 transition hover:bg-white/30 disabled:opacity-30"
          >
            <ArrowLeft className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={idx === -1 || idx >= visibleFavoriteKeys.length - 1}
            aria-label={`Déplacer ${label} après`}
            title="Déplacer vers la droite / bas"
            onClick={() => shiftFavorite(key, 1, visibleFavoriteKeys)}
            className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-white/15 transition hover:bg-white/30 disabled:opacity-30"
          >
            <ArrowRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            aria-label={span === 2 ? `Réduire ${label}` : `Agrandir ${label}`}
            title={span === 2 ? 'Taille 1×' : 'Taille 2×'}
            onClick={() => toggleFavoriteSpan(key, defaultSpan)}
            className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-white/15 transition hover:bg-white/30"
          >
            {span === 2 ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          </button>
          <button
            type="button"
            aria-label={`Retirer ${label} des favoris`}
            title="Retirer des favoris"
            onClick={() => {
              toggleFavorite(key);
              flashMessage('ok', `${label} retiré des favoris.`);
            }}
            className="grid h-6 w-6 cursor-pointer place-items-center rounded-full bg-rose-500/80 transition hover:bg-rose-600"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  function renderDropIndicator(side: 'left' | 'right' | 'top' | 'bottom' | null) {
    if (!side) return null;
    if (side === 'left') {
      return <span aria-hidden="true" className="pointer-events-none absolute inset-y-2 left-0.5 z-20 w-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />;
    }
    if (side === 'right') {
      return <span aria-hidden="true" className="pointer-events-none absolute inset-y-2 right-0.5 z-20 w-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />;
    }
    if (side === 'top') {
      return <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 top-0.5 z-20 h-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />;
    }
    return <span aria-hidden="true" className="pointer-events-none absolute inset-x-2 bottom-0.5 z-20 h-1.5 rounded-full bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]" />;
  }

  function buildFavoriteDragProps(key: string, isOrganizing: boolean) {
    if (!isOrganizing) return {};
    return {
      'data-fav-key': key,
      draggable: true,
      onDragStart: (e: React.DragEvent) => {
        setDraggingFavKey(key);
        setDragOverFavKey(null);
        setDragOverSide(null);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', key);
      },
      onDragOver: (e: React.DragEvent<HTMLElement>) => {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const source = draggingFavKey || touchDragKeyRef.current;
        if (source === key) return;
        const { side } = getDropPlacement(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
        if (dragOverFavKey !== key) setDragOverFavKey(key);
        if (dragOverSide !== side) setDragOverSide(side);
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          if (dragOverFavKey === key) {
            setDragOverFavKey(null);
            setDragOverSide(null);
          }
        }
      },
      onDrop: (e: React.DragEvent<HTMLElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const source = draggingFavKey || e.dataTransfer.getData('text/plain');
        if (source && source !== key) {
          const { position } = getDropPlacement(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
          moveFavoriteToTarget(source, key, position);
        }
        clearFavoriteDrag();
      },
      onDragEnd: clearFavoriteDrag,
    };
  }

  function renderCameraCard(camera: HomeDevice, inFavoritesGrid: boolean) {
    const key = `device:${camera.id}`;
    const offline = camera.status === 'offline';
    const isFav = effectiveFavorites.has(key);
    const useMjpeg = mjpegCameraIds.has(camera.id);
    const isReady = Boolean(cameraReadyIds[camera.id]);
    const hasError = Boolean(cameraErrorIds[camera.id]);
    const previewSrc = useMjpeg
      ? `/api/cameras/${camera.id}/live.mjpg?token=${encodeURIComponent(token)}&quality=sub&sid=${encodeURIComponent(streamSidRef.current)}`
      : `/api/cameras/${camera.id}/live.jpg?token=${encodeURIComponent(token)}&t=${cameraSnapTick}`;
    const span = favoriteSpans[key] ?? 2;
    const isOrganizing = inFavoritesGrid && organizingFavorites;
    const isDropTarget = isOrganizing && dragOverFavKey === key && draggingFavKey !== key;
    const dragProps = buildFavoriteDragProps(key, isOrganizing);

    return (
      <article
        key={key}
        {...dragProps}
        onClick={() => {
          if (!isOrganizing) onNavigate('cameras');
        }}
        className={`group relative overflow-hidden rounded-3xl bg-slate-950 shadow-[0_2px_14px_rgba(15,23,42,0.08)] transition ${
          inFavoritesGrid && span === 2
            ? 'col-span-2 aspect-video md:row-span-2 md:aspect-auto md:h-full md:min-h-[270px]'
            : 'col-span-1 aspect-video'
        } ${
          isOrganizing ? 'cursor-grab select-none active:cursor-grabbing ring-1 ring-white/20' : 'cursor-pointer hover:-translate-y-0.5 hover:shadow-lg'
        } ${isDropTarget ? 'ring-2 ring-sky-400/80 ring-offset-2 ring-offset-slate-900 scale-[1.01]' : ''} ${
          isOrganizing && draggingFavKey === key ? 'opacity-45 scale-[0.98] ring-2 ring-sky-400/60' : ''
        }`}
      >
        {isDropTarget && renderDropIndicator(dragOverSide)}
        {offline ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-900 text-center">
            <CameraGlyph muted />
            <span className="text-xs font-semibold text-amber-400">Hors ligne</span>
          </div>
        ) : camera.privacyMode ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-slate-950 px-3 text-center">
            <EyeOff className="h-6 w-6 text-amber-400" />
            <span className="text-xs font-medium text-amber-200">Mode privé · OFF</span>
          </div>
        ) : (
          <>
            <img
              ref={(el) => {
                if (el) cameraImgRefs.current.set(camera.id, el);
                else cameraImgRefs.current.delete(camera.id);
              }}
              src={previewSrc}
              alt={`Flux en direct de ${camera.name}`}
              draggable={false}
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              onError={() => {
                setCameraReadyIds((curr) => {
                  if (!curr[camera.id]) return curr;
                  const next = { ...curr };
                  delete next[camera.id];
                  return next;
                });
                if (useMjpeg) {
                  setCameraFallbackIds((curr) => (curr[camera.id] ? curr : { ...curr, [camera.id]: true }));
                } else {
                  setCameraErrorIds((curr) => (curr[camera.id] ? curr : { ...curr, [camera.id]: true }));
                }
              }}
              onLoad={() => {
                setCameraReadyIds((curr) => (curr[camera.id] ? curr : { ...curr, [camera.id]: true }));
                setCameraErrorIds((curr) => {
                  if (!curr[camera.id]) return curr;
                  const next = { ...curr };
                  delete next[camera.id];
                  return next;
                });
              }}
            />
            {!isReady && !hasError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-slate-950/65 text-xs font-medium text-slate-200">
                <span className="h-2 w-2 animate-pulse rounded-full bg-sky-400" />
                Connexion au flux…
              </div>
            )}
            {hasError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-slate-950/85 px-4 text-center">
                <span className="text-xs font-medium text-rose-200">Flux indisponible</span>
                <span className="text-[11px] text-slate-400">Touchez pour vérifier la caméra</span>
              </div>
            )}
          </>
        )}

        {/* Top overlay */}
        {isOrganizing ? (
          <div className="absolute inset-x-2.5 top-2.5 z-10">
            {renderFavoriteToolbar(key, camera.name, 2)}
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between p-3">
            {!offline && !camera.privacyMode && recordingCameraIds[camera.id] ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-600/90 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-white shadow-sm backdrop-blur-sm">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                REC
              </span>
            ) : !offline && !camera.privacyMode && isReady && !hasError ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-950/60 px-2.5 py-1 text-[10px] font-semibold tracking-wide text-white backdrop-blur-sm">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                EN DIRECT
              </span>
            ) : (
              <span />
            )}
            <div className="pointer-events-auto flex items-center gap-1.5">
              <button
                type="button"
                aria-label={isFav ? `Retirer ${camera.name} des favoris` : `Ajouter ${camera.name} aux favoris`}
                title={isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFavorite(key);
                  flashMessage('ok', isFav ? `${camera.name} retiré des favoris.` : `${camera.name} ajouté aux favoris.`);
                }}
                className={`grid h-9 w-9 cursor-pointer place-items-center rounded-full backdrop-blur-sm transition ${
                  isFav
                    ? 'bg-amber-400/25 text-amber-300 hover:bg-amber-400/35'
                    : 'bg-slate-950/50 text-white/75 hover:bg-slate-950/75 hover:text-amber-300'
                }`}
              >
                <Star className={`h-4 w-4 ${isFav ? 'fill-amber-400 text-amber-400' : ''}`} />
              </button>
              <button
                type="button"
                aria-label={`Ouvrir ${camera.name}`}
                title="Ouvrir en grand"
                onClick={(e) => {
                  e.stopPropagation();
                  onNavigate('cameras');
                }}
                className="grid h-9 w-9 cursor-pointer place-items-center rounded-full bg-sky-500/95 text-white shadow-md backdrop-blur-sm transition hover:bg-sky-600"
              >
                <Video className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Bottom label & quick capture/record controls */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-3.5 pb-3 pt-10">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-white">{camera.name}</h2>
            <p className="truncate text-[11px] text-slate-200/85">{camera.room}</p>
          </div>

          {!isOrganizing && !offline && !camera.privacyMode && (
            <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={Boolean(cameraActionBusy[`snap:${camera.id}`])}
                aria-label={`Prendre une photo sur ${camera.name}`}
                title="Prendre une photo"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCameraSnapshot(camera);
                }}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-white/20 px-2.5 text-[11px] font-medium text-white backdrop-blur-md transition hover:bg-white/30 disabled:opacity-50"
              >
                <Camera className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Photo</span>
              </button>

              <button
                type="button"
                disabled={Boolean(cameraActionBusy[`rec:${camera.id}`])}
                aria-label={
                  recordingCameraIds[camera.id]
                    ? `Arrêter l’enregistrement de ${camera.name}`
                    : `Enregistrer ${camera.name}`
                }
                title={recordingCameraIds[camera.id] ? 'Arrêter' : 'Enregistrer'}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleToggleRecording(camera);
                }}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11px] font-semibold text-white backdrop-blur-md transition disabled:opacity-50 ${
                  recordingCameraIds[camera.id]
                    ? 'bg-rose-600/95 shadow-sm hover:bg-rose-700'
                    : 'bg-white/20 hover:bg-rose-600/85'
                }`}
              >
                {recordingCameraIds[camera.id] ? (
                  <>
                    <Square className="h-3 w-3 fill-current" />
                    <span className="hidden sm:inline">Stop</span>
                  </>
                ) : (
                  <>
                    <Circle className="h-3 w-3 fill-rose-400 text-rose-400" />
                    <span className="hidden sm:inline">REC</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </article>
    );
  }

  function renderBoardTileCard(tile: BoardTile, inFavoritesGrid: boolean) {
    if (tile.kind === 'device' && isCameraDevice(tile.device)) {
      return renderCameraCard(tile.device, inFavoritesGrid);
    }

    const key = tile.key;
    const isFav = effectiveFavorites.has(key);
    const span = favoriteSpans[key] ?? 1;
    const isOrganizing = inFavoritesGrid && organizingFavorites;
    const isDropTarget = isOrganizing && dragOverFavKey === key && draggingFavKey !== key;
    const dragProps = buildFavoriteDragProps(key, isOrganizing);

    if (tile.kind === 'group') {
      const { group } = tile;
      const isOn = group.activeCount > 0;
      const isBusy = busyKey === `group:${group.id}`;
      return (
        <article
          key={key}
          {...dragProps}
          onClick={() => {
            if (!isOrganizing) setDetailTarget({ kind: 'group', id: group.id });
          }}
          className={`relative flex min-h-[128px] flex-col justify-between gap-2 rounded-3xl bg-white p-4 shadow-[0_2px_14px_rgba(15,23,42,0.05)] transition dark:bg-slate-900 ${
            inFavoritesGrid && span === 2 ? 'col-span-2' : 'col-span-1'
          } ${
            isOrganizing
              ? 'cursor-grab select-none active:cursor-grabbing ring-1 ring-sky-400/40'
              : 'cursor-pointer hover:-translate-y-0.5 hover:shadow-md'
          } ${isDropTarget ? 'ring-2 ring-sky-500/80 ring-offset-2 ring-offset-slate-900 scale-[1.01]' : ''} ${
            isOrganizing && draggingFavKey === key ? 'opacity-45 scale-[0.98] ring-2 ring-sky-400/60' : ''
          }`}
        >
          {isDropTarget && renderDropIndicator(dragOverSide)}
          {isOrganizing && renderFavoriteToolbar(key, group.name, 1)}

          <div className="flex items-start justify-between gap-2">
            <div className="grid h-11 w-11 place-items-center rounded-2xl bg-slate-50 dark:bg-slate-800">
              <GroupLightsGlyph active={isOn} count={group.deviceCount} />
            </div>
            <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
              {!isOrganizing && (
                <button
                  type="button"
                  aria-label={isFav ? `Retirer ${group.name} des favoris` : `Ajouter ${group.name} aux favoris`}
                  title={isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                  onClick={() => {
                    toggleFavorite(key);
                    flashMessage('ok', isFav ? `${group.name} retiré des favoris.` : `${group.name} ajouté aux favoris.`);
                  }}
                  className={`grid h-8 w-8 cursor-pointer place-items-center rounded-full transition ${
                    isFav
                      ? 'text-amber-400 hover:bg-amber-400/15'
                      : 'text-slate-400 hover:bg-slate-100 hover:text-amber-400 dark:text-slate-500 dark:hover:bg-slate-800'
                  }`}
                >
                  <Star className={`h-4 w-4 ${isFav ? 'fill-amber-400' : ''}`} />
                </button>
              )}
              <div className="inline-flex overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  disabled={isBusy}
                  aria-label={`Allumer ${group.name}`}
                  onClick={() => void applyGroupPatch(group, { isOn: true })}
                  className={`cursor-pointer px-3 py-2 text-xs font-bold transition ${
                    isOn
                      ? 'bg-sky-500 text-white'
                      : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700'
                  }`}
                >
                  I
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  aria-label={`Éteindre ${group.name}`}
                  onClick={() => void applyGroupPatch(group, { isOn: false })}
                  className={`cursor-pointer px-3 py-2 text-xs font-bold transition ${
                    !isOn
                      ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-950 dark:text-slate-100'
                      : 'text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700'
                  }`}
                >
                  ○
                </button>
              </div>
            </div>
          </div>

          <div className="mt-1 min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
              {group.name}
            </h2>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {group.deviceCount} appareil(s)
            </p>
          </div>
        </article>
      );
    }

    const { device } = tile;
    const offline = device.status === 'offline';
    const isHub = device.category === 'router' || device.category === 'sensor' || device.category === 'echo';
    const isBusy = busyKey === `device:${device.id}`;

    return (
      <article
        key={key}
        {...dragProps}
        onClick={() => {
          if (!isOrganizing) setDetailTarget({ kind: 'device', id: device.id });
        }}
        className={`relative flex min-h-[128px] flex-col justify-between gap-2 rounded-3xl p-4 shadow-[0_2px_14px_rgba(15,23,42,0.05)] transition ${
          offline ? 'bg-white/75 dark:bg-slate-900/60' : 'bg-white dark:bg-slate-900'
        } ${inFavoritesGrid && span === 2 ? 'col-span-2' : 'col-span-1'} ${
          isOrganizing
            ? 'cursor-grab select-none active:cursor-grabbing ring-1 ring-sky-400/40'
            : 'cursor-pointer hover:-translate-y-0.5 hover:shadow-md'
        } ${isDropTarget ? 'ring-2 ring-sky-500/80 ring-offset-2 ring-offset-slate-900 scale-[1.01]' : ''} ${
          isOrganizing && draggingFavKey === key ? 'opacity-45 scale-[0.98] ring-2 ring-sky-400/60' : ''
        }`}
      >
        {isDropTarget && renderDropIndicator(dragOverSide)}
        {isOrganizing && renderFavoriteToolbar(key, device.name, 1)}

        <div className="flex items-start justify-between gap-2">
          {isHub ? (
            <HubGlyph offline={offline} />
          ) : device.category === 'plug' ? (
            <PlugGlyph active={device.isOn} offline={offline} />
          ) : (
            <LampGlyph active={device.isOn} offline={offline} />
          )}

          <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {!isOrganizing && (
              <button
                type="button"
                aria-label={isFav ? `Retirer ${device.name} des favoris` : `Ajouter ${device.name} aux favoris`}
                title={isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}
                onClick={() => {
                  toggleFavorite(key);
                  flashMessage('ok', isFav ? `${device.name} retiré des favoris.` : `${device.name} ajouté aux favoris.`);
                }}
                className={`grid h-8 w-8 cursor-pointer place-items-center rounded-full transition ${
                  isFav
                    ? 'text-amber-400 hover:bg-amber-400/15'
                    : 'text-slate-400 hover:bg-slate-100 hover:text-amber-400 dark:text-slate-500 dark:hover:bg-slate-800'
                }`}
              >
                <Star className={`h-4 w-4 ${isFav ? 'fill-amber-400' : ''}`} />
              </button>
            )}

            {offline ? (
              <span className="pt-1 text-xs font-semibold text-amber-500">Hors ligne</span>
            ) : isHub ? (
              <span className="grid h-10 w-10 place-items-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                <Bell className="h-4 w-4" />
              </span>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                aria-label={device.isOn ? `Éteindre ${device.name}` : `Allumer ${device.name}`}
                onClick={() => void applyDevicePatch(device, { isOn: !device.isOn })}
                className={`grid h-10 w-10 cursor-pointer place-items-center rounded-full transition ${
                  device.isOn
                    ? 'bg-sky-500 text-white shadow-sm hover:bg-sky-600'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                <Power className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        <div className="mt-1 min-w-0">
          <h2
            className={`truncate text-sm font-semibold ${
              offline ? 'text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {device.name}
          </h2>
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
            {device.room}
          </p>
        </div>
      </article>
    );
  }

  return (
    <div className="min-h-[calc(100vh-8rem)] space-y-5 rounded-3xl bg-gradient-to-b from-sky-100/85 via-[#f2f6fb] to-[#f2f6fb] p-4 shadow-sm sm:p-6 dark:from-slate-900 dark:via-[#0b1220] dark:to-[#0b1220]">
      {/* Header */}
      <header className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Ma maison
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {activeCount} allumé(s)
            {offlineCount > 0 && (
              <>
                <span aria-hidden="true"> · </span>
                <span className="text-amber-600 dark:text-amber-400">{offlineCount} hors ligne</span>
              </>
            )}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isFavoritesTab && (
            <button
              type="button"
              onClick={() => setOrganizingFavorites((v) => !v)}
              aria-pressed={organizingFavorites}
              title="Organiser l’ordre et la taille des favoris"
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold shadow-sm backdrop-blur transition ${
                organizingFavorites
                  ? 'bg-sky-500 text-white hover:bg-sky-600'
                  : 'bg-white/80 text-slate-700 hover:bg-white dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {organizingFavorites ? <X className="h-3.5 w-3.5" /> : <Settings2 className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{organizingFavorites ? 'Terminer' : 'Organiser'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onSwitchToWidgets}
            title="Afficher les widgets serveur"
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white/80 px-3 py-2 text-xs font-medium text-slate-700 shadow-sm backdrop-blur transition hover:bg-white dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Widgets</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('firmware')}
            aria-label="Mises à jour et alertes"
            title="Mises à jour firmware"
            className="relative grid h-9 w-9 cursor-pointer place-items-center rounded-full bg-white/80 text-slate-700 shadow-sm transition hover:bg-white dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Bell className="h-4 w-4" />
            {firmwareUpdatesCount > 0 && (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() => onNavigate('domotics')}
            aria-label="Ajouter ou gérer les appareils"
            title="Gérer les appareils"
            className="grid h-9 w-9 cursor-pointer place-items-center rounded-full bg-white/80 text-slate-700 shadow-sm transition hover:bg-white dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Quiet Smart Action banner */}
      {nextSmartAction && (
        <button
          type="button"
          onClick={() => onNavigate('smart')}
          className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl bg-slate-900/5 px-4 py-2.5 text-left text-xs font-medium text-slate-700 transition hover:bg-slate-900/10 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
        >
          <span className="truncate">{nextSmartAction.name}</span>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
        </button>
      )}

      {statusMessage && (
        <div
          className={`rounded-2xl px-4 py-2.5 text-xs font-medium ${
            statusMessage.type === 'ok'
              ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
              : 'bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Room / Filter Text Tabs */}
      <nav aria-label="Filtres pièces" className="flex items-center gap-6 overflow-x-auto pb-1">
        {[
          { id: 'favorites', label: 'Favoris' },
          { id: 'all', label: 'Tous les appareils' },
          ...rooms.map((room) => ({ id: room, label: room })),
        ].map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id !== 'favorites') setOrganizingFavorites(false);
              }}
              className={`relative shrink-0 cursor-pointer pb-2 text-sm transition ${
                active
                  ? 'font-semibold text-slate-900 dark:text-white'
                  : 'font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
              {active && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-sky-500" />}
            </button>
          );
        })}
      </nav>

      {isFavoritesTab && organizingFavorites && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-sky-500/10 px-4 py-2.5 text-xs text-slate-700 dark:bg-sky-500/15 dark:text-sky-100">
          <span>
            Glissez librement vos tuiles dans toutes les directions (gauche, droite, haut, bas) pour les réorganiser, ajustez leur taille (1×/2×) ou retirez-les avec ×.
          </span>
          <button
            type="button"
            onClick={() => {
              resetFavorites();
              flashMessage('ok', 'Disposition des favoris réinitialisée.');
            }}
            className="cursor-pointer rounded-full bg-white/80 px-3 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-white dark:bg-slate-800 dark:text-slate-200"
          >
            Réinitialiser
          </button>
        </div>
      )}

      {/* Live Camera Feeds & Device Tile Grid */}
      {!hasVisibleContent ? (
        <div className="rounded-3xl bg-white/80 p-10 text-center dark:bg-slate-900/70">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {isFavoritesTab ? 'Aucun favori sélectionné' : 'Aucun appareil dans cet espace'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {isFavoritesTab
              ? 'Ouvrez « Tous les appareils » et cliquez sur l’étoile des caméras, groupes ou appareils que vous voulez garder ici.'
              : 'Synchronisez vos appareils Tapo, TP-Link ou Alexa depuis Maison & Wi-Fi.'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (isFavoritesTab) setActiveTab('all');
              else onNavigate('domotics');
            }}
            className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-full bg-sky-500 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-600"
          >
            {isFavoritesTab ? <Star className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            {isFavoritesTab ? 'Choisir dans Tous les appareils' : 'Ajouter des appareils'}
          </button>
        </div>
      ) : isFavoritesTab ? (
        <div
          className="grid grid-flow-dense grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-4"
          onDragOver={(e) => {
            if (!organizingFavorites) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }}
          onDrop={(e) => {
            if (!organizingFavorites) return;
            e.preventDefault();
            clearFavoriteDrag();
          }}
        >
          {orderedFavoriteTiles.map((tile) => renderBoardTileCard(tile, true))}
        </div>
      ) : (
        <div className="space-y-4">
          {visibleCameraDevices.length > 0 && (
            <section
              aria-label="Caméras en direct"
              className={`grid gap-3.5 ${
                visibleCameraDevices.length === 1
                  ? 'max-w-2xl grid-cols-1'
                  : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
              }`}
            >
              {visibleCameraDevices.map((camera) => renderCameraCard(camera, false))}
            </section>
          )}

          {visibleTiles.length > 0 && (
            <div className="grid grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-4">
              {visibleTiles.map((tile) => renderBoardTileCard(tile, false))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

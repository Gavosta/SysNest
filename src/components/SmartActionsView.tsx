import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronRight,
  Clock,
  Film,
  History,
  Home,
  Lightbulb,
  Mic,
  Moon,
  Pencil,
  Play,
  Plug,
  Plus,
  Power,
  RefreshCw,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  Volume2,
  Workflow,
  X,
  Zap,
  Pointer,
  Timer,
  Layers,
  Info,
} from 'lucide-react';
import type {
  AlexaRoutine,
  DeviceGroupSummary,
  HomeDevice,
  IntegrationsStatus,
  SmartAction,
  SmartActionCondition,
  SmartActionEffectiveTime,
  SmartActionKind,
  SmartActionLog,
  SmartActionStep,
  SmartActionSyncTargets,
  SmartActionTrigger,
} from '../types';

interface SmartActionsViewProps {
  smartActions: SmartAction[];
  logs: SmartActionLog[];
  devices: HomeDevice[];
  deviceGroups: DeviceGroupSummary[];
  routines: AlexaRoutine[];
  integrations: IntegrationsStatus | null;
  onCreate: (payload: SmartActionDraftPayload) => Promise<SmartAction>;
  onUpdate: (id: number, payload: Partial<SmartActionDraftPayload> & { enabled?: boolean }) => Promise<SmartAction>;
  onDelete: (id: number) => Promise<void>;
  onRun: (id: number) => Promise<SmartAction>;
  onSyncOne: (id: number) => Promise<SmartAction>;
  onSyncAll: () => Promise<{ notes: string[]; smartActions: SmartAction[] }>;
  onLoadLogs: () => Promise<void>;
}

export interface SmartActionDraftPayload {
  name: string;
  kind: SmartActionKind;
  icon: string;
  enabled: boolean;
  effectiveTime: SmartActionEffectiveTime;
  triggers: SmartActionTrigger[];
  conditions: SmartActionCondition[];
  actions: SmartActionStep[];
  syncTargets: SmartActionSyncTargets;
}

type SmartTab = 'recommended' | 'shortcut' | 'automation';

const DAY_LABELS: Array<{ day: number; short: string }> = [
  { day: 1, short: 'Lun' },
  { day: 2, short: 'Mar' },
  { day: 3, short: 'Mer' },
  { day: 4, short: 'Jeu' },
  { day: 5, short: 'Ven' },
  { day: 6, short: 'Sam' },
  { day: 7, short: 'Dim' },
];

const ICON_OPTIONS: Array<{ id: string; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'zap', label: 'Éclair', Icon: Zap },
  { id: 'lightbulb', label: 'Lumière', Icon: Lightbulb },
  { id: 'moon', label: 'Nuit', Icon: Moon },
  { id: 'sun', label: 'Jour', Icon: Sun },
  { id: 'camera', label: 'Caméra', Icon: Camera },
  { id: 'shield', label: 'Sécurité', Icon: Shield },
  { id: 'film', label: 'Cinéma', Icon: Film },
  { id: 'home', label: 'Maison', Icon: Home },
  { id: 'plug', label: 'Prise', Icon: Plug },
  { id: 'clock', label: 'Horaire', Icon: Clock },
  { id: 'volume', label: 'Voix', Icon: Volume2 },
  { id: 'sparkles', label: 'Scène', Icon: Sparkles },
];

function getSmartIcon(iconId: string) {
  return ICON_OPTIONS.find((i) => i.id === iconId)?.Icon || Zap;
}

function formatDaysSummary(days?: number[]): string {
  if (!days || days.length === 0 || days.length === 7) return 'Tous les jours';
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.join(',') === '1,2,3,4,5') return 'Semaine';
  if (sorted.join(',') === '6,7') return 'Fin de semaine';
  return sorted.map((d) => DAY_LABELS.find((x) => x.day === d)?.short || '').filter(Boolean).join(', ');
}

function formatEffectiveTime(et: SmartActionEffectiveTime): string {
  if (et.mode !== 'window' || !et.start || !et.end) return 'Toujours';
  return `${et.start} – ${et.end} · ${formatDaysSummary(et.days)}`;
}

function describeTrigger(t: SmartActionTrigger, devices: HomeDevice[]): string {
  if (t.type === 'time') return `${t.time} (${formatDaysSummary(t.days)})`;
  if (t.type === 'voice') return `« Alexa, ${t.phrase} »`;
  if (t.type === 'device_state') {
    const dev = devices.find((d) => d.id === t.deviceId);
    const label = dev?.name || t.deviceName || `Appareil #${t.deviceId}`;
    if (t.event === 'motion_detected') return `${label} détecte un mouvement`;
    return `${label} ${t.event === 'turned_on' ? 's’allume' : 's’éteint'}`;
  }
  return 'Déclenchement manuel';
}

function describeCondition(c: SmartActionCondition, devices: HomeDevice[]): string {
  if (c.type === 'time_range') return `Entre ${c.start} et ${c.end} (${formatDaysSummary(c.days)})`;
  const dev = devices.find((d) => d.id === c.deviceId);
  const label = dev?.name || c.deviceName || `Appareil #${c.deviceId}`;
  if (c.expect === 'on') return `${label} est allumé`;
  if (c.expect === 'off') return `${label} est éteint`;
  if (c.expect === 'privacy_on') return `${label} en mode privé`;
  return `${label} active (hors privé)`;
}

function describeStep(
  s: SmartActionStep,
  devices: HomeDevice[],
  groups: DeviceGroupSummary[],
  shortcuts: SmartAction[]
): string {
  if (s.type === 'delay') return `Attendre ${s.seconds} s`;
  if (s.type === 'alexa_speak') return `Alexa dit « ${s.message} »${s.echoDevice ? ` (${s.echoDevice})` : ''}`;
  if (s.type === 'alexa_routine') return `Routine Alexa : ${s.routineName || s.externalId || ''}`;
  if (s.type === 'shortcut') {
    const sc = shortcuts.find((x) => x.id === s.shortcutId);
    return `Raccourci : ${sc?.name || s.shortcutName || `#${s.shortcutId}`}`;
  }
  if (s.type === 'group') {
    const grp = groups.find((g) => g.id === s.groupId);
    const parts = [s.power === 'on' ? 'allumer' : s.power === 'off' ? 'éteindre' : ''];
    if (typeof s.brightness === 'number') parts.push(`${s.brightness}%`);
    if (s.colorHex) parts.push(s.colorHex);
    return `${grp?.name || s.groupName || 'Groupe'} : ${parts.filter(Boolean).join(', ')}`;
  }
  const dev = devices.find((d) => d.id === s.deviceId);
  const label = dev?.name || s.deviceName || `Appareil #${s.deviceId}`;
  const parts: string[] = [];
  if (s.power === 'on') parts.push('allumer');
  else if (s.power === 'off') parts.push('éteindre');
  else if (s.power === 'toggle') parts.push('basculer');
  if (typeof s.brightness === 'number') parts.push(`${s.brightness}%`);
  if (typeof s.colorTemp === 'number') parts.push(`${s.colorTemp}K`);
  if (s.colorHex) parts.push(s.colorHex);
  if (typeof s.privacyMode === 'boolean') parts.push(s.privacyMode ? 'mode privé ON' : 'mode privé OFF');
  if (typeof s.motionEnabled === 'boolean') parts.push(s.motionEnabled ? 'mouvement ON' : 'mouvement OFF');
  if (typeof s.nightMode === 'boolean') parts.push(s.nightMode ? 'vision nuit ON' : 'vision nuit OFF');
  return `${label} : ${parts.join(', ') || 'action'}`;
}

function getSyncBadgeClass(status?: string): string {
  if (status === 'synced') {
    return 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900/70';
  }
  if (status === 'error') {
    return 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900/70';
  }
  if (status === 'unsupported') {
    return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900/60';
  }
  return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';
}

function getSyncShortLabel(status?: string): string {
  if (status === 'synced') return 'Synchro';
  if (status === 'error') return 'Erreur';
  if (status === 'unsupported') return 'Direct';
  if (status === 'not_connected') return 'Déconnecté';
  return 'Local';
}

export const SmartActionsView: React.FC<SmartActionsViewProps> = ({
  smartActions,
  logs,
  devices,
  deviceGroups,
  routines,
  integrations,
  onCreate,
  onUpdate,
  onDelete,
  onRun,
  onSyncOne,
  onSyncAll,
  onLoadLogs,
}) => {
  const [tab, setTab] = useState<SmartTab>('automation');
  const [showChoiceModal, setShowChoiceModal] = useState(false);
  const [showLogsModal, setShowLogsModal] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [runningId, setRunningId] = useState<number | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'info' | 'error'; text: string } | null>(null);
  const [editorError, setEditorError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Draft editor state
  const [draftKind, setDraftKind] = useState<SmartActionKind>('automation');
  const [draftName, setDraftName] = useState('');
  const [draftIcon, setDraftIcon] = useState('zap');
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftEffectiveTime, setDraftEffectiveTime] = useState<SmartActionEffectiveTime>({ mode: 'always' });
  const [draftTriggers, setDraftTriggers] = useState<SmartActionTrigger[]>([]);
  const [draftConditions, setDraftConditions] = useState<SmartActionCondition[]>([]);
  const [draftActions, setDraftActions] = useState<SmartActionStep[]>([]);
  const [draftSyncTargets, setDraftSyncTargets] = useState<SmartActionSyncTargets>({
    alexa: true,
    tapo: true,
    tplink: true,
  });

  // Sub-picker states inside Editor modal
  const [pickerSection, setPickerSection] = useState<'none' | 'trigger' | 'condition' | 'action'>('none');
  const [newTriggerType, setNewTriggerType] = useState<'time' | 'voice' | 'device_state'>('time');
  const [newTriggerTime, setNewTriggerTime] = useState('22:00');
  const [newTriggerDays, setNewTriggerDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [newTriggerPhrase, setNewTriggerPhrase] = useState('');
  const [newTriggerDeviceId, setNewTriggerDeviceId] = useState<number>(devices[0]?.id || 0);
  const [newTriggerEvent, setNewTriggerEvent] = useState<'turned_on' | 'turned_off' | 'motion_detected'>('turned_on');

  const [newCondType, setNewCondType] = useState<'device_state' | 'time_range'>('device_state');
  const [newCondDeviceId, setNewCondDeviceId] = useState<number>(devices[0]?.id || 0);
  const [newCondExpect, setNewCondExpect] = useState<'on' | 'off' | 'privacy_on' | 'privacy_off'>('on');
  const [newCondStart, setNewCondStart] = useState('18:00');
  const [newCondEnd, setNewCondEnd] = useState('23:00');
  const [newCondDays, setNewCondDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);

  const [newStepType, setNewStepType] = useState<'device' | 'group' | 'delay' | 'alexa_speak' | 'alexa_routine' | 'shortcut'>('device');
  const [newStepDeviceId, setNewStepDeviceId] = useState<number>(devices[0]?.id || 0);
  const [newStepPower, setNewStepPower] = useState<'on' | 'off' | 'toggle' | ''>('on');
  const [newStepBrightness, setNewStepBrightness] = useState<string>('');
  const [newStepColorHex, setNewStepColorHex] = useState<string>('');
  const [newStepPrivacy, setNewStepPrivacy] = useState<'unchanged' | 'on' | 'off'>('unchanged');
  const [newStepGroupId, setNewStepGroupId] = useState<string>(deviceGroups[0]?.id || '');
  const [newStepDelaySec, setNewStepDelaySec] = useState<number>(5);
  const [newStepEcho, setNewStepEcho] = useState('');
  const [newStepSpeak, setNewStepSpeak] = useState('');
  const [newStepRoutineId, setNewStepRoutineId] = useState<number>(routines[0]?.id || 0);
  const [newStepShortcutId, setNewStepShortcutId] = useState<number>(0);

  const shortcuts = useMemo(() => smartActions.filter((a) => a.kind === 'shortcut'), [smartActions]);
  const automations = useMemo(() => smartActions.filter((a) => a.kind === 'automation'), [smartActions]);
  const controllableDevices = useMemo(
    () => devices.filter((d) => d.brand !== 'wifi_client' || d.category !== 'client'),
    [devices]
  );

  const recommendedTemplates = useMemo(() => {
    const firstBulb = devices.find((d) => d.category === 'bulb');
    const allLights = devices.filter((d) => d.category === 'bulb');
    const firstCam = devices.find((d) => d.brand === 'camera' || d.category === 'camera');
    const allPlugs = devices.filter((d) => d.category === 'plug');
    return [
      {
        title: 'Tout éteindre',
        subtitle: 'Éteint toutes les lumières et prises en un clic',
        kind: 'shortcut' as const,
        icon: 'power',
        actions: [...allLights, ...allPlugs].slice(0, 8).map((d) => ({
          type: 'device' as const,
          deviceId: d.id,
          deviceName: d.name,
          power: 'off' as const,
        })),
        triggers: [{ type: 'manual' as const }],
      },
      {
        title: 'Mode Nuit',
        subtitle: 'Éteint les lumières à 23:00 et active la confidentialité caméra OFF',
        kind: 'automation' as const,
        icon: 'moon',
        triggers: [{ type: 'time' as const, time: '23:00', days: [1, 2, 3, 4, 5, 6, 7] }],
        actions: [
          ...allLights.slice(0, 5).map((d) => ({
            type: 'device' as const,
            deviceId: d.id,
            deviceName: d.name,
            power: 'off' as const,
          })),
          ...(firstCam
            ? [{ type: 'device' as const, deviceId: firstCam.id, deviceName: firstCam.name, privacyMode: false }]
            : []),
        ],
      },
      {
        title: 'Ambiance Cinéma',
        subtitle: 'Tamise l’éclairage à 20% avec annonce Alexa optionnelle',
        kind: 'shortcut' as const,
        icon: 'film',
        triggers: [{ type: 'manual' as const }],
        actions: firstBulb
          ? [{ type: 'device' as const, deviceId: firstBulb.id, deviceName: firstBulb.name, power: 'on' as const, brightness: 20 }]
          : [],
      },
      {
        title: 'Caméra Cuisine / Sécurité',
        subtitle: 'Allume automatiquement la caméra sur horaire ou arrivée',
        kind: 'automation' as const,
        icon: 'camera',
        triggers: [{ type: 'time' as const, time: '22:00', days: [1, 2, 3, 4, 5, 6, 7] }],
        actions: firstCam
          ? [{ type: 'device' as const, deviceId: firstCam.id, deviceName: firstCam.name, privacyMode: false }]
          : [],
      },
    ];
  }, [devices]);

  function openNewEditor(kind: SmartActionKind, preset?: {
    name?: string;
    icon?: string;
    triggers?: SmartActionTrigger[];
    actions?: SmartActionStep[];
  }) {
    setEditingId(null);
    setDraftKind(kind);
    setDraftName(preset?.name || '');
    setDraftIcon(preset?.icon || (kind === 'shortcut' ? 'zap' : 'clock'));
    setDraftEnabled(true);
    setDraftEffectiveTime({ mode: 'always' });
    setDraftTriggers(preset?.triggers || (kind === 'shortcut' ? [{ type: 'manual' }] : []));
    setDraftConditions([]);
    setDraftActions(preset?.actions || []);
    setDraftSyncTargets({ alexa: true, tapo: true, tplink: true });
    setNewTriggerDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewCondDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewStepDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewStepGroupId(deviceGroups[0]?.id || '');
    setNewStepRoutineId(routines[0]?.id || 0);
    setNewStepShortcutId(shortcuts[0]?.id || 0);
    setPickerSection('none');
    setEditorError('');
    setShowChoiceModal(false);
    setEditorOpen(true);
  }

  function openEditEditor(action: SmartAction) {
    setEditingId(action.id);
    setDraftKind(action.kind);
    setDraftName(action.name);
    setDraftIcon(action.icon);
    setDraftEnabled(action.enabled);
    setDraftEffectiveTime(action.effectiveTime);
    setDraftTriggers(action.triggers);
    setDraftConditions(action.conditions);
    setDraftActions(action.actions);
    setDraftSyncTargets(action.syncTargets);
    setNewTriggerDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewCondDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewStepDeviceId(controllableDevices[0]?.id || devices[0]?.id || 0);
    setNewStepGroupId(deviceGroups[0]?.id || '');
    setNewStepRoutineId(routines[0]?.id || 0);
    setNewStepShortcutId(shortcuts.find((s) => s.id !== action.id)?.id || 0);
    setPickerSection('none');
    setEditorError('');
    setEditorOpen(true);
  }

  function toggleDay(list: number[], setList: (next: number[]) => void, day: number) {
    if (list.includes(day)) {
      const next = list.filter((d) => d !== day);
      setList(next.length > 0 ? next : [day]);
    } else {
      setList([...list, day].sort((a, b) => a - b));
    }
  }

  function handleAddTrigger() {
    if (newTriggerType === 'time') {
      setDraftTriggers((prev) => [...prev, { type: 'time', time: newTriggerTime, days: newTriggerDays }]);
    } else if (newTriggerType === 'voice') {
      const clean = newTriggerPhrase.trim();
      if (!clean) {
        setEditorError('Entrez une phrase vocale Alexa (ex. : Mode Cinéma).');
        return;
      }
      setDraftTriggers((prev) => [...prev, { type: 'voice', phrase: clean }]);
      setNewTriggerPhrase('');
    } else {
      const dev = devices.find((d) => d.id === newTriggerDeviceId);
      if (!dev) {
        setEditorError('Sélectionnez un appareil déclencheur.');
        return;
      }
      setDraftTriggers((prev) => [
        ...prev,
        { type: 'device_state', deviceId: dev.id, deviceName: dev.name, event: newTriggerEvent },
      ]);
    }
    setEditorError('');
    setPickerSection('none');
  }

  function handleAddCondition() {
    if (newCondType === 'time_range') {
      setDraftConditions((prev) => [
        ...prev,
        { type: 'time_range', start: newCondStart, end: newCondEnd, days: newCondDays },
      ]);
    } else {
      const dev = devices.find((d) => d.id === newCondDeviceId);
      if (!dev) {
        setEditorError('Sélectionnez un appareil pour la condition.');
        return;
      }
      setDraftConditions((prev) => [
        ...prev,
        { type: 'device_state', deviceId: dev.id, deviceName: dev.name, expect: newCondExpect },
      ]);
    }
    setEditorError('');
    setPickerSection('none');
  }

  function handleAddStep() {
    if (newStepType === 'device') {
      const dev = devices.find((d) => d.id === newStepDeviceId);
      if (!dev) {
        setEditorError('Sélectionnez un appareil cible.');
        return;
      }
      const isCam = dev.brand === 'camera' || dev.category === 'camera';
      const step: Extract<SmartActionStep, { type: 'device' }> = {
        type: 'device',
        deviceId: dev.id,
        deviceName: dev.name,
      };
      if (isCam && newStepPrivacy !== 'unchanged') {
        step.privacyMode = newStepPrivacy === 'on';
      } else {
        if (newStepPower) step.power = newStepPower;
        const bVal = Number(newStepBrightness);
        if (newStepBrightness.trim() && Number.isFinite(bVal)) {
          step.brightness = Math.max(1, Math.min(100, Math.round(bVal)));
        }
        if (/^#[0-9a-fA-F]{6}$/.test(newStepColorHex.trim())) {
          step.colorHex = newStepColorHex.trim().toLowerCase();
        }
      }
      if (
        step.power === undefined &&
        step.brightness === undefined &&
        step.colorHex === undefined &&
        step.privacyMode === undefined
      ) {
        setEditorError('Choisissez au moins un réglage pour cet appareil.');
        return;
      }
      setDraftActions((prev) => [...prev, step]);
      setNewStepBrightness('');
      setNewStepColorHex('');
      setNewStepPrivacy('unchanged');
    } else if (newStepType === 'group') {
      const grp = deviceGroups.find((g) => g.id === newStepGroupId);
      if (!grp) {
        setEditorError('Sélectionnez un groupe.');
        return;
      }
      const step: Extract<SmartActionStep, { type: 'group' }> = {
        type: 'group',
        groupId: grp.id,
        groupName: grp.name,
        power: newStepPower === 'off' ? 'off' : 'on',
      };
      const bVal = Number(newStepBrightness);
      if (newStepBrightness.trim() && Number.isFinite(bVal)) {
        step.brightness = Math.max(1, Math.min(100, Math.round(bVal)));
      }
      setDraftActions((prev) => [...prev, step]);
      setNewStepBrightness('');
    } else if (newStepType === 'delay') {
      setDraftActions((prev) => [...prev, { type: 'delay', seconds: Math.max(1, Math.min(300, Number(newStepDelaySec) || 5)) }]);
    } else if (newStepType === 'alexa_speak') {
      if (!newStepSpeak.trim()) {
        setEditorError('Entrez le message à faire lire par Alexa.');
        return;
      }
      setDraftActions((prev) => [...prev, { type: 'alexa_speak', echoDevice: newStepEcho.trim(), message: newStepSpeak.trim() }]);
      setNewStepSpeak('');
    } else if (newStepType === 'alexa_routine') {
      const rt = routines.find((r) => r.id === newStepRoutineId);
      if (!rt) {
        setEditorError('Sélectionnez une routine Alexa synchronisée.');
        return;
      }
      setDraftActions((prev) => [
        ...prev,
        { type: 'alexa_routine', routineId: rt.id, externalId: rt.externalId, routineName: rt.name },
      ]);
    } else if (newStepType === 'shortcut') {
      const sc = shortcuts.find((s) => s.id === newStepShortcutId);
      if (!sc) {
        setEditorError('Sélectionnez un raccourci existant.');
        return;
      }
      setDraftActions((prev) => [...prev, { type: 'shortcut', shortcutId: sc.id, shortcutName: sc.name }]);
    }
    setEditorError('');
    setPickerSection('none');
  }

  async function handleSaveEditor(e: React.FormEvent) {
    e.preventDefault();
    if (!draftName.trim()) {
      setEditorError('Donnez un nom à votre raccourci ou automatisation.');
      return;
    }
    if (draftKind === 'automation' && draftTriggers.length === 0) {
      setEditorError('Ajoutez au moins un déclencheur dans « Quand ».');
      return;
    }
    if (draftActions.length === 0) {
      setEditorError('Ajoutez au moins une action à exécuter.');
      return;
    }
    setSaving(true);
    setEditorError('');
    try {
      const payload: SmartActionDraftPayload = {
        name: draftName.trim(),
        kind: draftKind,
        icon: draftIcon,
        enabled: draftEnabled,
        effectiveTime: draftEffectiveTime,
        triggers: draftKind === 'shortcut' ? [{ type: 'manual' }] : draftTriggers,
        conditions: draftKind === 'shortcut' ? [] : draftConditions,
        actions: draftActions,
        syncTargets: draftSyncTargets,
      };
      const saved = editingId
        ? await onUpdate(editingId, payload)
        : await onCreate(payload);
      setEditorOpen(false);
      setTab(saved.kind);
      const syncSummaries = Object.entries(saved.syncStatus)
        .filter(([, st]) => Boolean(st))
        .map(([eco, st]) => `${eco.toUpperCase()} : ${getSyncShortLabel(st?.status)}`);
      setFeedback({
        type: 'ok',
        text: `« ${saved.name} » enregistré${syncSummaries.length ? ` (${syncSummaries.join(' · ')})` : ''}.`,
      });
    } catch (err) {
      setEditorError(err instanceof Error ? err.message : 'Impossible d’enregistrer.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(action: SmartAction) {
    try {
      await onUpdate(action.id, { enabled: !action.enabled });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Impossible de modifier l’état.' });
    }
  }

  async function handleRun(action: SmartAction) {
    setRunningId(action.id);
    setFeedback(null);
    try {
      const updated = await onRun(action.id);
      setFeedback({
        type: updated.lastError ? 'error' : 'ok',
        text: updated.lastError
          ? `« ${action.name} » : ${updated.lastError}`
          : `« ${action.name} » exécuté sur vos appareils.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erreur d’exécution.' });
    } finally {
      setRunningId(null);
    }
  }

  async function handleSyncOne(action: SmartAction) {
    setSyncingId(action.id);
    try {
      const updated = await onSyncOne(action.id);
      const summary = Object.entries(updated.syncStatus)
        .map(([k, v]) => `${k.toUpperCase()}: ${v?.detail || getSyncShortLabel(v?.status)}`)
        .join(' · ');
      setFeedback({ type: 'info', text: summary || 'Synchronisation terminée.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erreur de synchronisation.' });
    } finally {
      setSyncingId(null);
    }
  }

  async function handleSyncAllClick() {
    setSyncingAll(true);
    setFeedback(null);
    try {
      const res = await onSyncAll();
      setFeedback({ type: 'info', text: res.notes.join(' · ') || 'Synchronisation terminée.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Impossible de synchroniser.' });
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleOpenLogs() {
    setShowLogsModal(true);
    await onLoadLogs().catch(() => {});
  }

  const displayedList = tab === 'shortcut' ? shortcuts : automations;

  return (
    <div className="space-y-5">
      {/* Header matching Tapo Intelligent tab */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-sky-600 dark:text-cyan-400" />
              Actions intelligentes
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Créez vos raccourcis et automatisations comme dans Tapo, avec synchronisation Alexa, Tapo et TP-Link.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleOpenLogs()}
              title="Historique d’exécution"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
            >
              <History className="w-3.5 h-3.5" />
              Historique
            </button>
            <button
              type="button"
              disabled={syncingAll}
              onClick={() => void handleSyncAllClick()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              {syncingAll ? 'Synchro…' : 'Synchroniser'}
            </button>
            <button
              type="button"
              onClick={() => setShowChoiceModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white shadow-sm cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Ajouter
            </button>
          </div>
        </div>

        {/* Sub-tabs: Recommandé | Raccourcis | Automatisation */}
        <div className="mt-5 flex items-center gap-6 border-b border-slate-200 dark:border-slate-800 overflow-x-auto">
          {(
            [
              { id: 'recommended', label: 'Recommandé' },
              { id: 'shortcut', label: `Raccourcis (${shortcuts.length})` },
              { id: 'automation', label: `Automatisation (${automations.length})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`pb-2.5 text-sm font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                tab === item.id
                  ? 'border-sky-600 text-slate-900 dark:border-cyan-400 dark:text-white'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {feedback && (
          <div
            className={`mt-4 flex items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                : feedback.type === 'error'
                  ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'
                  : 'border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-cyan-200'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Sync info note (honest capability breakdown) */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/50 px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
        <Info className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0 mt-0.5" />
        <p>
          Les actions pilotent vos appareils <strong>Alexa</strong> ({integrations?.hasAlexaAccount ? 'connecté' : 'non connecté'}),{' '}
          <strong>Tapo</strong> et <strong>TP-Link</strong> ({integrations?.tapoEmail ? 'connecté' : 'non connecté'}) en temps réel.
          Les routines sont poussées vers l’API Amazon Alexa lorsque disponible ; si l’API cloud TP-Link/Tapo n’expose pas la création distante de scènes, le badge affiche <strong>Direct</strong> et l’automatisation est exécutée directement par SysNest sur vos appareils.
        </p>
      </div>

      {/* Recommandé tab */}
      {tab === 'recommended' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {recommendedTemplates.map((tpl) => {
            const Icon = getSmartIcon(tpl.icon);
            return (
              <div
                key={tpl.title}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex items-start justify-between gap-4 hover:border-sky-400/50 transition"
              >
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-cyan-300">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{tpl.title}</h3>
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {tpl.kind === 'shortcut' ? 'Raccourci' : 'Automatisation'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{tpl.subtitle}</p>
                    <p className="text-[11px] text-slate-400 mt-1.5">
                      {tpl.actions.length > 0
                        ? `${tpl.actions.length} action(s) préconfigurée(s) avec vos appareils`
                        : 'Configurez vos appareils dans l’éditeur'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openNewEditor(tpl.kind, { name: tpl.title, icon: tpl.icon, triggers: tpl.triggers, actions: tpl.actions })}
                  className="shrink-0 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 cursor-pointer"
                >
                  Utiliser
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Raccourcis / Automatisation list matching Tapo Screenshot 1 */}
      {tab !== 'recommended' && (
        <div className="space-y-3">
          {displayedList.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-10 text-center space-y-3">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-cyan-300">
                {tab === 'shortcut' ? <Pointer className="w-6 h-6" /> : <Workflow className="w-6 h-6" />}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {tab === 'shortcut' ? 'Aucun raccourci créé' : 'Aucune automatisation créée'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {tab === 'shortcut'
                    ? 'Appuyez sur « Ajouter » pour créer un raccourci en un geste.'
                    : 'Définissez un déclencheur « Quand », des conditions « Si » et des actions « Alors ».'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => openNewEditor(tab)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {tab === 'shortcut' ? 'Nouveau raccourci' : 'Nouvelle automatisation'}
              </button>
            </div>
          ) : (
            displayedList.map((action) => {
              const Icon = getSmartIcon(action.icon);
              const isRunning = runningId === action.id;
              const isSyncing = syncingId === action.id;
              return (
                <div
                  key={action.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`grid h-8 w-8 place-items-center rounded-xl ${action.enabled ? 'bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-cyan-300' : 'bg-slate-100 text-slate-400 dark:bg-slate-800'}`}>
                          <Icon className="w-4 h-4" />
                        </span>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {action.name}
                        </h3>
                        {action.source !== 'local' && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-cyan-300 uppercase">
                            {action.source}
                          </span>
                        )}
                      </div>

                      {action.invalidActions && (
                        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Actions invalides — {action.invalidReason}
                        </div>
                      )}

                      {/* Flow chain like Tapo: trigger icon -> target action icons */}
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400 pt-1">
                        {action.kind === 'automation' && (
                          <>
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300">
                              {action.triggers[0]?.type === 'time' ? (
                                <Clock className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                              ) : action.triggers[0]?.type === 'voice' ? (
                                <Mic className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                              ) : (
                                <Zap className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400" />
                              )}
                              {action.triggers.length > 0
                                ? describeTrigger(action.triggers[0], devices)
                                : 'Aucun déclencheur'}
                              {action.triggers.length > 1 ? ` +${action.triggers.length - 1}` : ''}
                            </span>
                            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                          </>
                        )}
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          {action.actions.slice(0, 3).map((step, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 text-[11px] text-slate-700 dark:text-slate-300"
                            >
                              {step.type === 'delay' ? (
                                <Timer className="w-3 h-3 text-slate-400" />
                              ) : step.type === 'alexa_speak' ? (
                                <Volume2 className="w-3 h-3 text-sky-500" />
                              ) : step.type === 'group' ? (
                                <Layers className="w-3 h-3 text-indigo-500" />
                              ) : (
                                <Power className="w-3 h-3 text-emerald-500" />
                              )}
                              <span className="max-w-[200px] truncate">{describeStep(step, devices, deviceGroups, shortcuts)}</span>
                            </span>
                          ))}
                          {action.actions.length > 3 && (
                            <span className="text-[11px] text-slate-400">+{action.actions.length - 3}</span>
                          )}
                        </span>
                      </div>

                      {action.kind === 'automation' && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Temps effectif : {formatEffectiveTime(action.effectiveTime)}
                          {action.conditions.length > 0 ? ` · ${action.conditions.length} condition(s)` : ''}
                          {action.lastRunAt ? ` · Dernière exéc. : ${new Date(action.lastRunAt).toLocaleString('fr-CA')}` : ''}
                        </div>
                      )}
                    </div>

                    {/* Right control: Toggle for automation, Run button for shortcut */}
                    <div className="flex items-center gap-2 shrink-0">
                      {action.kind === 'automation' ? (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={action.enabled}
                          aria-label={action.enabled ? 'Désactiver' : 'Activer'}
                          onClick={() => void handleToggle(action)}
                          className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors cursor-pointer ${
                            action.enabled ? 'bg-sky-600 dark:bg-cyan-500' : 'bg-slate-300 dark:bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                              action.enabled ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => void handleRun(action)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl bg-sky-600 hover:bg-sky-700 text-white disabled:opacity-50 cursor-pointer"
                        >
                          <Play className={`w-3.5 h-3.5 ${isRunning ? 'animate-pulse' : ''}`} />
                          {isRunning ? 'Exécution…' : 'Exécuter'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Footer: Ecosystem sync badges + actions */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['alexa', 'tapo', 'tplink'] as const).map((eco) => {
                        if (!action.syncTargets[eco]) return null;
                        const st = action.syncStatus[eco];
                        return (
                          <span
                            key={eco}
                            title={st?.detail || 'En attente de synchronisation'}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-medium ${getSyncBadgeClass(st?.status)}`}
                          >
                            {st?.status === 'synced' ? (
                              <CheckCircle2 className="w-3 h-3" />
                            ) : st?.status === 'error' ? (
                              <AlertTriangle className="w-3 h-3" />
                            ) : null}
                            {eco === 'alexa' ? 'Alexa' : eco === 'tapo' ? 'Tapo' : 'TP-Link'} · {getSyncShortLabel(st?.status)}
                          </span>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1">
                      {action.kind === 'automation' && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={() => void handleRun(action)}
                          title="Tester maintenant"
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Play className="w-3 h-3" />
                          Tester
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isSyncing}
                        onClick={() => void handleSyncOne(action)}
                        title="Resynchroniser"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditEditor(action)}
                        title="Modifier"
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      {confirmDeleteId === action.id ? (
                        <div className="inline-flex items-center gap-1 ml-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void onDelete(action.id);
                            }}
                            className="px-2 py-1 text-[10px] font-semibold rounded bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
                          >
                            Confirmer
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-1.5 py-1 text-[10px] rounded bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Annuler
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(action.id)}
                          title="Supprimer"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Choice Modal ("Ajouter une action intelligente" — Screenshot 2) */}
      {showChoiceModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Lightbulb className="w-5 h-5 text-amber-400" />
                Ajouter une action intelligente
              </h3>
              <button
                type="button"
                onClick={() => setShowChoiceModal(false)}
                className="p-1.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => openNewEditor('shortcut')}
              className="w-full text-left flex items-center gap-4 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:border-sky-500 hover:bg-sky-50/60 dark:hover:bg-sky-950/30 transition cursor-pointer"
            >
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-sky-100 text-sky-600 dark:bg-sky-950 dark:text-cyan-300">
                <Pointer className="w-6 h-6" />
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">Raccourcis</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Appuyez pour exécuter un raccourci. Exemple : allumez toutes les lumières.
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => openNewEditor('automation')}
              className="w-full text-left flex items-center gap-4 p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 hover:border-sky-500 hover:bg-sky-50/60 dark:hover:bg-sky-950/30 transition cursor-pointer"
            >
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-cyan-100 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300">
                <Workflow className="w-6 h-6" />
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold text-slate-900 dark:text-white">Automatisation</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Lorsque les conditions sont remplies, il exécutera automatiquement les actions. Par exemple, lorsqu’une caméra détecte un mouvement, les lumières s’allument.
                </p>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          </div>
        </div>
      )}

      {/* Editor Modal ("Nouvelle Automatisation" / "Nouveau Raccourci" — Screenshots 3 & 4) */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-3 sm:p-5">
          <form
            onSubmit={(e) => void handleSaveEditor(e)}
            className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl"
          >
            {/* Top bar */}
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  {editingId
                    ? draftKind === 'shortcut'
                      ? 'Modifier le Raccourci'
                      : 'Modifier l’Automatisation'
                    : draftKind === 'shortcut'
                      ? 'Nouveau Raccourci'
                      : 'Nouvelle Automatisation'}
                </h3>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Enregistrement…' : editingId ? 'Enregistrer' : 'Créer'}
              </button>
            </div>

            <div className="p-5 space-y-5">
              {editorError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
                  {editorError}
                </div>
              )}

              {/* Name & Icon */}
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom</label>
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder={draftKind === 'shortcut' ? 'Ex. : Allumer toutes les lumières' : 'Ex. : Lumière de nuit'}
                    className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ICON_OPTIONS.map(({ id, label, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      title={label}
                      onClick={() => setDraftIcon(id)}
                      className={`grid h-9 w-9 place-items-center rounded-xl border transition cursor-pointer ${
                        draftIcon === id
                          ? 'border-sky-600 bg-sky-50 text-sky-600 dark:border-cyan-400 dark:bg-sky-950/60 dark:text-cyan-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </button>
                  ))}
                </div>
              </div>

              {draftKind === 'shortcut' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Procédez comme suit lorsque vous appuyez sur ce raccourci.
                </p>
              )}

              {/* Automation: Temps effectif */}
              {draftKind === 'automation' && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">Temps effectif</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {formatEffectiveTime(draftEffectiveTime)}
                      </div>
                    </div>
                    <select
                      value={draftEffectiveTime.mode}
                      onChange={(e) =>
                        setDraftEffectiveTime(
                          e.target.value === 'window'
                            ? { mode: 'window', start: '22:00', end: '07:00', days: [1, 2, 3, 4, 5, 6, 7] }
                            : { mode: 'always' }
                        )
                      }
                      className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100"
                    >
                      <option value="always">Toujours</option>
                      <option value="window">Plage horaire</option>
                    </select>
                  </div>
                  {draftEffectiveTime.mode === 'window' && (
                    <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-700/70">
                      <div className="grid grid-cols-2 gap-3">
                        <label className="text-xs text-slate-600 dark:text-slate-300">
                          De
                          <input
                            type="time"
                            value={draftEffectiveTime.start || '22:00'}
                            onChange={(e) => setDraftEffectiveTime((p) => ({ ...p, start: e.target.value }))}
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </label>
                        <label className="text-xs text-slate-600 dark:text-slate-300">
                          À
                          <input
                            type="time"
                            value={draftEffectiveTime.end || '07:00'}
                            onChange={(e) => setDraftEffectiveTime((p) => ({ ...p, end: e.target.value }))}
                            className="mt-1 w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {DAY_LABELS.map(({ day, short }) => {
                          const active = (draftEffectiveTime.days || [1, 2, 3, 4, 5, 6, 7]).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              onClick={() =>
                                toggleDay(
                                  draftEffectiveTime.days || [1, 2, 3, 4, 5, 6, 7],
                                  (next) => setDraftEffectiveTime((p) => ({ ...p, days: next })),
                                  day
                                )
                              }
                              className={`px-2.5 py-1 text-[11px] font-medium rounded-lg cursor-pointer ${
                                active
                                  ? 'bg-sky-600 text-white'
                                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {short}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Automation: Quand (Triggers) */}
              {draftKind === 'automation' && (
                <div className="space-y-2.5">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-2.5">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">Quand</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">L’un des déclencheurs suivants</div>
                    </div>
                    {draftTriggers.map((t, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs">
                        <span className="text-slate-800 dark:text-slate-200">{describeTrigger(t, devices)}</span>
                        <button
                          type="button"
                          onClick={() => setDraftTriggers((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPickerSection(pickerSection === 'trigger' ? 'none' : 'trigger')}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:hover:bg-sky-950/70 dark:text-cyan-300 text-xs font-semibold transition cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Ajouter un Déclencheur
                  </button>

                  {pickerSection === 'trigger' && (
                    <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 p-4 space-y-3">
                      <select
                        value={newTriggerType}
                        onChange={(e) => setNewTriggerType(e.target.value as 'time' | 'voice' | 'device_state')}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="time">Heure programmée</option>
                        <option value="voice">Phrase vocale Alexa</option>
                        <option value="device_state">État d’un appareil / mouvement</option>
                      </select>
                      {newTriggerType === 'time' && (
                        <div className="space-y-2">
                          <input
                            type="time"
                            value={newTriggerTime}
                            onChange={(e) => setNewTriggerTime(e.target.value)}
                            className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                          <div className="flex flex-wrap gap-1.5">
                            {DAY_LABELS.map(({ day, short }) => (
                              <button
                                key={day}
                                type="button"
                                onClick={() => toggleDay(newTriggerDays, setNewTriggerDays, day)}
                                className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer ${
                                  newTriggerDays.includes(day)
                                    ? 'bg-sky-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
                                }`}
                              >
                                {short}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {newTriggerType === 'voice' && (
                        <input
                          type="text"
                          value={newTriggerPhrase}
                          onChange={(e) => setNewTriggerPhrase(e.target.value)}
                          placeholder="Ex. : bonne nuit"
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      )}
                      {newTriggerType === 'device_state' && (
                        <div className="grid sm:grid-cols-2 gap-2">
                          <select
                            value={newTriggerDeviceId}
                            onChange={(e) => setNewTriggerDeviceId(Number(e.target.value))}
                            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            {devices.map((d) => (
                              <option key={d.id} value={d.id}>{d.name}</option>
                            ))}
                          </select>
                          <select
                            value={newTriggerEvent}
                            onChange={(e) => setNewTriggerEvent(e.target.value as 'turned_on' | 'turned_off' | 'motion_detected')}
                            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="turned_on">S’allume</option>
                            <option value="turned_off">S’éteint</option>
                            <option value="motion_detected">Détecte un mouvement</option>
                          </select>
                        </div>
                      )}
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setPickerSection('none')} className="px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700 cursor-pointer">Annuler</button>
                        <button type="button" onClick={handleAddTrigger} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white cursor-pointer">Ajouter</button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Automation: Si (Conditions) */}
              {draftKind === 'automation' && (
                <div className="space-y-2.5">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-2.5">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-white">Si</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Les conditions sont remplies (Facultatif)</div>
                    </div>
                    {draftConditions.map((c, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs">
                        <span className="text-slate-800 dark:text-slate-200">{describeCondition(c, devices)}</span>
                        <button
                          type="button"
                          onClick={() => setDraftConditions((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPickerSection(pickerSection === 'condition' ? 'none' : 'condition')}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:hover:bg-sky-950/70 dark:text-cyan-300 text-xs font-semibold transition cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Ajouter une condition
                  </button>

                  {pickerSection === 'condition' && (
                    <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 p-4 space-y-3">
                      <select
                        value={newCondType}
                        onChange={(e) => setNewCondType(e.target.value as 'device_state' | 'time_range')}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        <option value="device_state">État d’un appareil</option>
                        <option value="time_range">Plage horaire</option>
                      </select>
                      {newCondType === 'device_state' ? (
                        <div className="grid sm:grid-cols-2 gap-2">
                          <select
                            value={newCondDeviceId}
                            onChange={(e) => setNewCondDeviceId(Number(e.target.value))}
                            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            {devices.map((d) => (
                              <option key={d.id} value={d.id}>{d.name}</option>
                            ))}
                          </select>
                          <select
                            value={newCondExpect}
                            onChange={(e) => setNewCondExpect(e.target.value as 'on' | 'off' | 'privacy_on' | 'privacy_off')}
                            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="on">Est allumé</option>
                            <option value="off">Est éteint</option>
                            <option value="privacy_on">Mode privé actif</option>
                            <option value="privacy_off">Mode privé désactivé</option>
                          </select>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <input type="time" value={newCondStart} onChange={(e) => setNewCondStart(e.target.value)} className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
                            <input type="time" value={newCondEnd} onChange={(e) => setNewCondEnd(e.target.value)} className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900" />
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {DAY_LABELS.map(({ day, short }) => (
                              <button
                                key={day}
                                type="button"
                                onClick={() => toggleDay(newCondDays, setNewCondDays, day)}
                                className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer ${
                                  newCondDays.includes(day) ? 'bg-sky-600 text-white' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700'
                                }`}
                              >
                                {short}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setPickerSection('none')} className="px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700 cursor-pointer">Annuler</button>
                        <button type="button" onClick={handleAddCondition} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white cursor-pointer">Ajouter</button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Alors / Actions */}
              <div className="space-y-2.5">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-2.5">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      {draftKind === 'shortcut' ? 'Actions' : 'Alors'}
                    </div>
                    {draftKind === 'automation' && (
                      <div className="text-xs text-slate-500 dark:text-slate-400">Effectuez les actions suivantes</div>
                    )}
                  </div>
                  {draftActions.map((s, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs">
                      <span className="text-slate-800 dark:text-slate-200">
                        {idx + 1}. {describeStep(s, devices, deviceGroups, shortcuts)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDraftActions((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setPickerSection(pickerSection === 'action' ? 'none' : 'action')}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-950/40 dark:hover:bg-sky-950/70 dark:text-cyan-300 text-xs font-semibold transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Ajouter une Action
                </button>

                {pickerSection === 'action' && (
                  <div className="rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/40 dark:bg-sky-950/20 p-4 space-y-3">
                    <select
                      value={newStepType}
                      onChange={(e) => setNewStepType(e.target.value as typeof newStepType)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                    >
                      <option value="device">Contrôler un appareil (Tapo / TP-Link / Alexa / Caméra)</option>
                      <option value="group">Contrôler un groupe / une pièce</option>
                      <option value="delay">Ajouter un délai</option>
                      <option value="alexa_speak">Annonce vocale Alexa</option>
                      <option value="alexa_routine">Lancer une routine Alexa</option>
                      <option value="shortcut">Exécuter un raccourci</option>
                    </select>

                    {newStepType === 'device' && (() => {
                      const selDev = devices.find((d) => d.id === newStepDeviceId);
                      const isCam = selDev && (selDev.brand === 'camera' || selDev.category === 'camera');
                      return (
                        <div className="space-y-2.5">
                          <select
                            value={newStepDeviceId}
                            onChange={(e) => setNewStepDeviceId(Number(e.target.value))}
                            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            {devices.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name} ({d.brand.toUpperCase()})
                              </option>
                            ))}
                          </select>
                          {isCam ? (
                            <select
                              value={newStepPrivacy}
                              onChange={(e) => setNewStepPrivacy(e.target.value as 'unchanged' | 'on' | 'off')}
                              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            >
                              <option value="unchanged">Choisir une action caméra…</option>
                              <option value="off">Activer la caméra (Mode privé OFF)</option>
                              <option value="on">Couper la caméra (Mode privé ON)</option>
                            </select>
                          ) : (
                            <div className="grid sm:grid-cols-3 gap-2">
                              <select
                                value={newStepPower}
                                onChange={(e) => setNewStepPower(e.target.value as 'on' | 'off' | 'toggle' | '')}
                                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                              >
                                <option value="on">Allumer</option>
                                <option value="off">Éteindre</option>
                                <option value="toggle">Basculer</option>
                                <option value="">Laisser tel quel</option>
                              </select>
                              <input
                                type="number"
                                min={1}
                                max={100}
                                value={newStepBrightness}
                                onChange={(e) => setNewStepBrightness(e.target.value)}
                                placeholder="Luminosité %"
                                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                              />
                              <input
                                type="text"
                                value={newStepColorHex}
                                onChange={(e) => setNewStepColorHex(e.target.value)}
                                placeholder="#ffaa00 (optionnel)"
                                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {newStepType === 'group' && (
                      <div className="grid sm:grid-cols-3 gap-2">
                        <select
                          value={newStepGroupId}
                          onChange={(e) => setNewStepGroupId(e.target.value)}
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          {deviceGroups.map((g) => (
                            <option key={g.id} value={g.id}>{g.name}</option>
                          ))}
                        </select>
                        <select
                          value={newStepPower === 'off' ? 'off' : 'on'}
                          onChange={(e) => setNewStepPower(e.target.value as 'on' | 'off')}
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="on">Allumer</option>
                          <option value="off">Éteindre</option>
                        </select>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={newStepBrightness}
                          onChange={(e) => setNewStepBrightness(e.target.value)}
                          placeholder="Luminosité %"
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {newStepType === 'delay' && (
                      <input
                        type="number"
                        min={1}
                        max={300}
                        value={newStepDelaySec}
                        onChange={(e) => setNewStepDelaySec(Number(e.target.value))}
                        placeholder="Secondes"
                        className="w-36 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    )}

                    {newStepType === 'alexa_speak' && (
                      <div className="grid sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newStepEcho}
                          onChange={(e) => setNewStepEcho(e.target.value)}
                          placeholder="Enceinte Echo (optionnel)"
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                        <input
                          type="text"
                          value={newStepSpeak}
                          onChange={(e) => setNewStepSpeak(e.target.value)}
                          placeholder="Message à annoncer"
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {newStepType === 'alexa_routine' && (
                      <select
                        value={newStepRoutineId}
                        onChange={(e) => setNewStepRoutineId(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        {routines.length === 0 ? (
                          <option value={0}>Aucune routine Alexa synchronisée</option>
                        ) : (
                          routines.map((rt) => (
                            <option key={rt.id} value={rt.id}>{rt.name}</option>
                          ))
                        )}
                      </select>
                    )}

                    {newStepType === 'shortcut' && (
                      <select
                        value={newStepShortcutId}
                        onChange={(e) => setNewStepShortcutId(Number(e.target.value))}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        {shortcuts.filter((s) => s.id !== editingId).length === 0 ? (
                          <option value={0}>Aucun autre raccourci</option>
                        ) : (
                          shortcuts.filter((s) => s.id !== editingId).map((sc) => (
                            <option key={sc.id} value={sc.id}>{sc.name}</option>
                          ))
                        )}
                      </select>
                    )}

                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setPickerSection('none')} className="px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700 cursor-pointer">Annuler</button>
                      <button type="button" onClick={handleAddStep} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white cursor-pointer">Ajouter</button>
                    </div>
                  </div>
                )}
              </div>

              {/* Ecosystem Sync Targets */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Synchroniser avec les applications
                </div>
                <div className="flex flex-wrap gap-3">
                  {(
                    [
                      { key: 'alexa', label: 'Amazon Alexa' },
                      { key: 'tapo', label: 'Tapo' },
                      { key: 'tplink', label: 'TP-Link / Kasa' },
                    ] as const
                  ).map(({ key, label }) => (
                    <label key={key} className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draftSyncTargets[key]}
                        onChange={(e) =>
                          setDraftSyncTargets((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* History Logs Modal (top-right icon in Tapo Screenshot 1) */}
      {showLogsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg max-h-[80vh] flex flex-col rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <History className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
                Historique des actions intelligentes
              </h3>
              <button
                type="button"
                onClick={() => setShowLogsModal(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 p-4">
              {logs.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">Aucune exécution enregistrée pour l’instant.</p>
              ) : (
                logs.map((entry) => (
                  <div key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <span>{entry.actionName}</span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                            entry.status === 'ok'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : entry.status === 'partial'
                                ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                          }`}
                        >
                          {entry.status === 'ok' ? 'OK' : entry.status === 'partial' ? 'Partiel' : 'Erreur'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{entry.summary}</p>
                    </div>
                    <div className="text-right shrink-0 text-[10px] text-slate-400">
                      <div>{new Date(entry.createdAt).toLocaleString('fr-CA')}</div>
                      <div>{entry.actor}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

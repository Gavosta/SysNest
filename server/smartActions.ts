import type {
  DeviceGroupSummary,
  HomeDevice,
  SmartAction,
  SmartActionCondition,
  SmartActionEffectiveTime,
  SmartActionKind,
  SmartActionStep,
  SmartActionSyncStatusMap,
  SmartActionSyncTargets,
  SmartActionTrigger,
} from '../src/types.ts';

const VALID_ICONS = new Set([
  'zap',
  'lightbulb',
  'moon',
  'sun',
  'camera',
  'shield',
  'film',
  'home',
  'clock',
  'plug',
  'power',
  'volume',
  'sparkles',
]);

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [1, 2, 3, 4, 5, 6, 7];
  const unique = Array.from(
    new Set(
      raw
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
    )
  ).sort((a, b) => a - b);
  return unique.length > 0 ? unique : [1, 2, 3, 4, 5, 6, 7];
}

export function sanitizeEffectiveTime(raw: unknown): SmartActionEffectiveTime {
  if (!isRecord(raw) || raw.mode !== 'window') {
    return { mode: 'always' };
  }
  const start = typeof raw.start === 'string' && TIME_RE.test(raw.start) ? raw.start : '22:00';
  const end = typeof raw.end === 'string' && TIME_RE.test(raw.end) ? raw.end : '07:00';
  const days = sanitizeDays(raw.days);
  return { mode: 'window', start, end, days };
}

export function sanitizeTriggers(raw: unknown, kind: SmartActionKind): SmartActionTrigger[] {
  if (kind === 'shortcut') return [{ type: 'manual' }];
  if (!Array.isArray(raw)) return [];
  const out: SmartActionTrigger[] = [];
  for (const item of raw.slice(0, 10)) {
    if (!isRecord(item)) continue;
    if (item.type === 'time') {
      const time = typeof item.time === 'string' && TIME_RE.test(item.time) ? item.time : '20:00';
      out.push({ type: 'time', time, days: sanitizeDays(item.days) });
    } else if (item.type === 'voice') {
      const phrase = typeof item.phrase === 'string' ? item.phrase.trim().slice(0, 100) : '';
      if (phrase) out.push({ type: 'voice', phrase });
    } else if (item.type === 'device_state') {
      const deviceId = Number(item.deviceId);
      const event = item.event;
      if (
        Number.isInteger(deviceId) &&
        deviceId > 0 &&
        (event === 'turned_on' || event === 'turned_off' || event === 'motion_detected')
      ) {
        const deviceName = typeof item.deviceName === 'string' ? item.deviceName.trim().slice(0, 80) : undefined;
        out.push({ type: 'device_state', deviceId, ...(deviceName ? { deviceName } : {}), event });
      }
    } else if (item.type === 'manual') {
      out.push({ type: 'manual' });
    }
  }
  return out;
}

export function sanitizeConditions(raw: unknown, kind: SmartActionKind): SmartActionCondition[] {
  if (kind === 'shortcut') return [];
  if (!Array.isArray(raw)) return [];
  const out: SmartActionCondition[] = [];
  for (const item of raw.slice(0, 10)) {
    if (!isRecord(item)) continue;
    if (item.type === 'device_state') {
      const deviceId = Number(item.deviceId);
      const expect = item.expect;
      if (
        Number.isInteger(deviceId) &&
        deviceId > 0 &&
        (expect === 'on' || expect === 'off' || expect === 'privacy_on' || expect === 'privacy_off')
      ) {
        const deviceName = typeof item.deviceName === 'string' ? item.deviceName.trim().slice(0, 80) : undefined;
        out.push({ type: 'device_state', deviceId, ...(deviceName ? { deviceName } : {}), expect });
      }
    } else if (item.type === 'time_range') {
      const start = typeof item.start === 'string' && TIME_RE.test(item.start) ? item.start : '18:00';
      const end = typeof item.end === 'string' && TIME_RE.test(item.end) ? item.end : '23:00';
      out.push({ type: 'time_range', start, end, days: sanitizeDays(item.days) });
    }
  }
  return out;
}

export function sanitizeSteps(raw: unknown): SmartActionStep[] {
  if (!Array.isArray(raw)) return [];
  const out: SmartActionStep[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!isRecord(item)) continue;
    if (item.type === 'device') {
      const deviceId = Number(item.deviceId);
      if (!Number.isInteger(deviceId) || deviceId <= 0) continue;
      const step: Extract<SmartActionStep, { type: 'device' }> = {
        type: 'device',
        deviceId,
      };
      if (typeof item.deviceName === 'string' && item.deviceName.trim()) {
        step.deviceName = item.deviceName.trim().slice(0, 80);
      }
      if (item.power === 'on' || item.power === 'off' || item.power === 'toggle') {
        step.power = item.power;
      }
      if (typeof item.brightness === 'number' && Number.isFinite(item.brightness)) {
        step.brightness = Math.max(1, Math.min(100, Math.round(item.brightness)));
      }
      if (typeof item.colorTemp === 'number' && Number.isFinite(item.colorTemp)) {
        step.colorTemp = Math.max(2200, Math.min(6500, Math.round(item.colorTemp)));
      }
      if (typeof item.colorHex === 'string' && HEX_COLOR_RE.test(item.colorHex.trim())) {
        step.colorHex = item.colorHex.trim().toLowerCase();
      }
      if (typeof item.privacyMode === 'boolean') step.privacyMode = item.privacyMode;
      if (typeof item.motionEnabled === 'boolean') step.motionEnabled = item.motionEnabled;
      if (typeof item.nightMode === 'boolean') step.nightMode = item.nightMode;
      const hasEffect =
        step.power !== undefined ||
        step.brightness !== undefined ||
        step.colorTemp !== undefined ||
        step.colorHex !== undefined ||
        step.privacyMode !== undefined ||
        step.motionEnabled !== undefined ||
        step.nightMode !== undefined;
      if (hasEffect) out.push(step);
    } else if (item.type === 'group') {
      const groupId = typeof item.groupId === 'string' ? item.groupId.trim().slice(0, 120) : '';
      if (!groupId) continue;
      const step: Extract<SmartActionStep, { type: 'group' }> = {
        type: 'group',
        groupId,
      };
      if (typeof item.groupName === 'string' && item.groupName.trim()) {
        step.groupName = item.groupName.trim().slice(0, 80);
      }
      if (item.power === 'on' || item.power === 'off') step.power = item.power;
      if (typeof item.brightness === 'number' && Number.isFinite(item.brightness)) {
        step.brightness = Math.max(1, Math.min(100, Math.round(item.brightness)));
      }
      if (typeof item.colorHex === 'string' && HEX_COLOR_RE.test(item.colorHex.trim())) {
        step.colorHex = item.colorHex.trim().toLowerCase();
      }
      if (step.power !== undefined || step.brightness !== undefined || step.colorHex !== undefined) {
        out.push(step);
      }
    } else if (item.type === 'delay') {
      const seconds = Number(item.seconds);
      if (Number.isFinite(seconds) && seconds > 0) {
        out.push({ type: 'delay', seconds: Math.min(300, Math.max(1, Math.round(seconds))) });
      }
    } else if (item.type === 'alexa_speak') {
      const echoDevice = typeof item.echoDevice === 'string' ? item.echoDevice.trim().slice(0, 100) : '';
      const message = typeof item.message === 'string' ? item.message.trim().slice(0, 240) : '';
      if (message) out.push({ type: 'alexa_speak', echoDevice, message });
    } else if (item.type === 'alexa_routine') {
      const routineId = Number.isInteger(Number(item.routineId)) && Number(item.routineId) > 0 ? Number(item.routineId) : undefined;
      const externalId = typeof item.externalId === 'string' && item.externalId.trim() ? item.externalId.trim().slice(0, 160) : undefined;
      const routineName = typeof item.routineName === 'string' && item.routineName.trim() ? item.routineName.trim().slice(0, 100) : undefined;
      if (routineId || externalId) {
        out.push({ type: 'alexa_routine', ...(routineId ? { routineId } : {}), ...(externalId ? { externalId } : {}), ...(routineName ? { routineName } : {}) });
      }
    } else if (item.type === 'shortcut') {
      const shortcutId = Number(item.shortcutId);
      if (Number.isInteger(shortcutId) && shortcutId > 0) {
        const shortcutName = typeof item.shortcutName === 'string' ? item.shortcutName.trim().slice(0, 80) : undefined;
        out.push({ type: 'shortcut', shortcutId, ...(shortcutName ? { shortcutName } : {}) });
      }
    }
  }
  return out;
}

export function sanitizeSyncTargets(raw: unknown): SmartActionSyncTargets {
  if (!isRecord(raw)) {
    return { alexa: true, tapo: true, tplink: true };
  }
  return {
    alexa: raw.alexa !== false,
    tapo: raw.tapo !== false,
    tplink: raw.tplink !== false,
  };
}

export interface SanitizedSmartActionInput {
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

export function sanitizeSmartActionInput(raw: unknown): { ok: true; value: SanitizedSmartActionInput } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Données invalides.' };
  }
  const kind: SmartActionKind = raw.kind === 'automation' ? 'automation' : raw.kind === 'shortcut' ? 'shortcut' : 'shortcut';
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
  if (!name) {
    return { ok: false, error: 'Veuillez donner un nom à cette action intelligente.' };
  }
  const rawIcon = typeof raw.icon === 'string' ? raw.icon.trim().toLowerCase() : 'zap';
  const icon = VALID_ICONS.has(rawIcon) ? rawIcon : 'zap';
  const enabled = raw.enabled !== false;
  const effectiveTime = sanitizeEffectiveTime(raw.effectiveTime);
  const triggers = sanitizeTriggers(raw.triggers, kind);
  const conditions = sanitizeConditions(raw.conditions, kind);
  const actions = sanitizeSteps(raw.actions);
  const syncTargets = sanitizeSyncTargets(raw.syncTargets);

  if (actions.length === 0) {
    return { ok: false, error: 'Ajoutez au moins une action dans la section « Alors / Actions ».' };
  }
  if (kind === 'automation' && triggers.length === 0) {
    return { ok: false, error: 'Ajoutez au moins un déclencheur dans la section « Quand ».' };
  }

  return {
    ok: true,
    value: {
      name,
      kind,
      icon,
      enabled,
      effectiveTime,
      triggers,
      conditions,
      actions,
      syncTargets,
    },
  };
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function validateSmartActionReferences(
  action: Pick<SmartAction, 'actions' | 'triggers' | 'conditions'>,
  devices: HomeDevice[],
  groups: DeviceGroupSummary[],
  existingShortcutIds?: Set<number>
): { invalid: boolean; reason: string } {
  const deviceIds = new Set(devices.map((d) => d.id));
  const groupIds = new Set(groups.map((g) => g.id));

  for (const step of action.actions) {
    if (step.type === 'device' && !deviceIds.has(step.deviceId)) {
      return {
        invalid: true,
        reason: `Appareil introuvable (${step.deviceName || `#${step.deviceId}`})`,
      };
    }
    if (step.type === 'group' && !groupIds.has(step.groupId)) {
      return {
        invalid: true,
        reason: `Groupe introuvable (${step.groupName || step.groupId})`,
      };
    }
    if (step.type === 'shortcut' && existingShortcutIds && !existingShortcutIds.has(step.shortcutId)) {
      return {
        invalid: true,
        reason: `Raccourci introuvable (${step.shortcutName || `#${step.shortcutId}`})`,
      };
    }
  }
  for (const trigger of action.triggers) {
    if (trigger.type === 'device_state' && !deviceIds.has(trigger.deviceId)) {
      return {
        invalid: true,
        reason: `Appareil déclencheur introuvable (${trigger.deviceName || `#${trigger.deviceId}`})`,
      };
    }
  }
  for (const condition of action.conditions) {
    if (condition.type === 'device_state' && !deviceIds.has(condition.deviceId)) {
      return {
        invalid: true,
        reason: `Appareil de condition introuvable (${condition.deviceName || `#${condition.deviceId}`})`,
      };
    }
  }
  return { invalid: false, reason: '' };
}

export function mapSmartActionRow(
  row: Record<string, unknown>,
  devices: HomeDevice[],
  groups: DeviceGroupSummary[],
  existingShortcutIds?: Set<number>
): SmartAction {
  const kind: SmartActionKind = String(row.kind) === 'automation' ? 'automation' : 'shortcut';
  const effectiveTime = sanitizeEffectiveTime(safeJsonParse(row.effective_time_json, { mode: 'always' }));
  const triggers = sanitizeTriggers(safeJsonParse(row.triggers_json, []), kind);
  const conditions = sanitizeConditions(safeJsonParse(row.conditions_json, []), kind);
  const actions = sanitizeSteps(safeJsonParse(row.actions_json, []));
  const syncTargets = sanitizeSyncTargets(safeJsonParse(row.sync_targets_json, {}));
  const syncStatus = safeJsonParse<SmartActionSyncStatusMap>(row.sync_status_json, {});
  const validation = validateSmartActionReferences({ actions, triggers, conditions }, devices, groups, existingShortcutIds);

  const rawSource = String(row.source || 'local');
  const source: SmartAction['source'] =
    rawSource === 'alexa' || rawSource === 'tapo' ? rawSource : 'local';

  return {
    id: Number(row.id),
    name: String(row.name || ''),
    kind,
    icon: VALID_ICONS.has(String(row.icon || '')) ? String(row.icon) : 'zap',
    enabled: Boolean(row.enabled),
    effectiveTime,
    triggers,
    conditions,
    actions,
    syncTargets,
    syncStatus,
    externalAlexaId: String(row.external_alexa_id || ''),
    externalTapoId: String(row.external_tapo_id || ''),
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    lastError: String(row.last_error || ''),
    runCount: Number(row.run_count || 0),
    source,
    invalidActions: validation.invalid,
    invalidReason: validation.reason,
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function getIsoWeekday(date: Date): number {
  const d = date.getDay();
  return d === 0 ? 7 : d;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function getTimeKey(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function getMinuteBucketKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${getTimeKey(date)}`;
}

export function isWithinTimeRange(
  now: Date,
  start: string,
  end: string,
  days: number[] = [1, 2, 3, 4, 5, 6, 7]
): boolean {
  const weekday = getIsoWeekday(now);
  if (days.length > 0 && !days.includes(weekday)) return false;
  const currentMin = now.getHours() * 60 + now.getMinutes();
  const startMin = toMinutes(start);
  const endMin = toMinutes(end);
  if (startMin === endMin) return true;
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin <= endMin;
  }
  // Overnight window (e.g. 22:00 -> 07:00)
  return currentMin >= startMin || currentMin <= endMin;
}

export function isEffectiveTimeActive(effectiveTime: SmartActionEffectiveTime, now: Date): boolean {
  if (effectiveTime.mode !== 'window' || !effectiveTime.start || !effectiveTime.end) {
    return true;
  }
  return isWithinTimeRange(now, effectiveTime.start, effectiveTime.end, effectiveTime.days);
}

export function isSmartActionScheduledNow(action: Pick<SmartAction, 'kind' | 'enabled' | 'effectiveTime' | 'triggers'>, now: Date): boolean {
  if (action.kind !== 'automation' || !action.enabled) return false;
  if (!isEffectiveTimeActive(action.effectiveTime, now)) return false;
  const currentTime = getTimeKey(now);
  const weekday = getIsoWeekday(now);
  return action.triggers.some(
    (t) =>
      t.type === 'time' &&
      t.time === currentTime &&
      (t.days.length === 0 || t.days.includes(weekday))
  );
}

export function evaluateSmartActionConditions(
  conditions: SmartActionCondition[],
  devicesById: Map<number, HomeDevice>,
  now: Date
): boolean {
  for (const cond of conditions) {
    if (cond.type === 'time_range') {
      if (!isWithinTimeRange(now, cond.start, cond.end, cond.days)) return false;
    } else if (cond.type === 'device_state') {
      const dev = devicesById.get(cond.deviceId);
      if (!dev) return false;
      if (cond.expect === 'on' && !dev.isOn) return false;
      if (cond.expect === 'off' && dev.isOn) return false;
      if (cond.expect === 'privacy_on' && !dev.privacyMode) return false;
      if (cond.expect === 'privacy_off' && dev.privacyMode) return false;
    }
  }
  return true;
}

export function buildAlexaTextCommandsForAction(
  actions: SmartActionStep[],
  devices: HomeDevice[],
  groups: DeviceGroupSummary[]
): { commands: string[]; speakMessage?: string; echoDevice?: string } {
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const commands: string[] = [];
  let speakMessage: string | undefined;
  let echoDevice: string | undefined;

  for (const step of actions) {
    if (step.type === 'device') {
      const dev = deviceById.get(step.deviceId);
      const name = (dev?.name || step.deviceName || '').trim();
      if (!name) continue;
      if (step.power === 'on') commands.push(`Allume ${name}`);
      else if (step.power === 'off') commands.push(`Éteins ${name}`);
      if (typeof step.brightness === 'number') {
        commands.push(`Règle ${name} à ${step.brightness} pour cent`);
      }
    } else if (step.type === 'group') {
      const grp = groupById.get(step.groupId);
      const name = (grp?.name || step.groupName || '').trim();
      if (!name) continue;
      if (step.power === 'on') commands.push(`Allume ${name}`);
      else if (step.power === 'off') commands.push(`Éteins ${name}`);
      if (typeof step.brightness === 'number') {
        commands.push(`Règle ${name} à ${step.brightness} pour cent`);
      }
    } else if (step.type === 'alexa_speak') {
      if (!speakMessage && step.message.trim()) {
        speakMessage = step.message.trim();
        echoDevice = step.echoDevice.trim() || undefined;
      }
    }
  }

  return { commands: commands.slice(0, 6), speakMessage, echoDevice };
}

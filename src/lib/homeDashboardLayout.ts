export type HomeWidgetSize = 'small' | 'medium' | 'wide';
export type HomeWidgetAccent = 'blue' | 'violet' | 'cyan' | 'emerald';

export const HOME_WIDGETS = [
  { id: 'weather', label: 'Météo · 7 jours', adminOnly: false, defaultSize: 'medium' },
  { id: 'server', label: 'Serveur maison', adminOnly: false, defaultSize: 'small' },
  { id: 'system', label: 'État du système', adminOnly: false, defaultSize: 'small' },
  { id: 'traffic', label: 'Performance et trafic', adminOnly: false, defaultSize: 'wide' },
  { id: 'network', label: 'Réseau Wi-Fi', adminOnly: false, defaultSize: 'medium' },
  { id: 'devices', label: 'Appareils de la maison', adminOnly: false, defaultSize: 'medium' },
  { id: 'tapo', label: 'Commandes Tapo / TP-Link', adminOnly: false, defaultSize: 'medium' },
  { id: 'cameras', label: 'Caméras', adminOnly: false, defaultSize: 'wide' },
  { id: 'alexa', label: 'Alexa / Echo', adminOnly: false, defaultSize: 'medium' },
  { id: 'televisions', label: 'Téléviseurs Fire TV / Samsung', adminOnly: false, defaultSize: 'wide' },
  { id: 'phone', label: 'Relais du téléphone', adminOnly: false, defaultSize: 'small' },
  { id: 'playon', label: 'Serveur PlayOn', adminOnly: true, defaultSize: 'medium' },
  { id: 'streambridge', label: 'StreamBridge', adminOnly: true, defaultSize: 'small' },
  { id: 'containers', label: 'Services du serveur', adminOnly: false, defaultSize: 'small' },
  { id: 'alerts', label: 'Alertes et notifications', adminOnly: false, defaultSize: 'medium' },
  { id: 'calendar', label: 'Calendrier', adminOnly: false, defaultSize: 'medium' },
  { id: 'shortcuts', label: 'Raccourcis', adminOnly: false, defaultSize: 'small' },
  { id: 'activity', label: 'Activité récente', adminOnly: false, defaultSize: 'medium' },
] as const;

export type HomeWidgetId = (typeof HOME_WIDGETS)[number]['id'];

export interface HomeWidgetInstance {
  instanceId: string;
  widgetId: HomeWidgetId;
  title: string;
  size: HomeWidgetSize;
  accent: HomeWidgetAccent;
}

let fallbackInstanceSequence = 0;

export function createHomeWidgetInstanceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  fallbackInstanceSequence += 1;
  return `widget-${Date.now().toString(36)}-${fallbackInstanceSequence}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createHomeWidget(widgetId: HomeWidgetId, instanceId: string = createHomeWidgetInstanceId()): HomeWidgetInstance {
  const definition = HOME_WIDGETS.find((widget) => widget.id === widgetId);
  if (!definition) throw new Error(`Unknown home widget: ${widgetId}`);
  return {
    instanceId,
    widgetId,
    title: definition.label,
    size: definition.defaultSize,
    accent: 'blue',
  };
}

export function defaultHomeWidgets(isAdmin: boolean): HomeWidgetInstance[] {
  return HOME_WIDGETS
    .filter((widget) => isAdmin || !widget.adminOnly)
    .map((widget) => createHomeWidget(widget.id, `default-${widget.id}`));
}

export function normalizeHomeWidgetLayout(value: unknown, isAdmin: boolean): HomeWidgetInstance[] {
  if (!Array.isArray(value)) return defaultHomeWidgets(isAdmin);
  const allowed = new Set<HomeWidgetId>(
    HOME_WIDGETS.filter((widget) => isAdmin || !widget.adminOnly).map((widget) => widget.id)
  );
  const seen = new Set<string>();
  const result: HomeWidgetInstance[] = [];

  value.forEach((candidate, index) => {
    if (typeof candidate === 'string') {
      const definition = HOME_WIDGETS.find((widget) => widget.id === candidate);
      if (!definition || !allowed.has(definition.id)) return;
      if (result.some((item) => item.widgetId === definition.id)) return;
      result.push(createHomeWidget(definition.id, `migrated-${index}-${definition.id}`));
      return;
    }

    if (typeof candidate !== 'object' || candidate === null) return;
    const record = candidate as Record<string, unknown>;
    const widgetId = record.widgetId;
    const definition = HOME_WIDGETS.find((widget) => widget.id === widgetId);
    if (!definition || !allowed.has(definition.id)) return;
    const instanceId = typeof record.instanceId === 'string' && record.instanceId.trim()
      ? record.instanceId.slice(0, 100)
      : `restored-${index}-${definition.id}`;
    if (seen.has(instanceId)) return;
    seen.add(instanceId);

    const created = createHomeWidget(definition.id, instanceId);
    const title = typeof record.title === 'string'
      ? record.title.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80)
      : '';
    const size = record.size;
    result.push({
      ...created,
      title: title || definition.label,
      size: size === 'small' || size === 'medium' || size === 'wide' ? size : created.size,
      accent: record.accent === 'blue' || record.accent === 'violet' ||
        record.accent === 'cyan' || record.accent === 'emerald'
        ? record.accent
        : created.accent,
    });
  });

  return result;
}

export function moveHomeWidget(
  widgets: HomeWidgetInstance[],
  movingId: string,
  targetId: string,
  position?: 'before' | 'after'
): HomeWidgetInstance[] {
  const from = widgets.findIndex((widget) => widget.instanceId === movingId);
  const to = widgets.findIndex((widget) => widget.instanceId === targetId);
  if (from < 0 || to < 0 || from === to) return widgets;
  const reordered = [...widgets];
  const [moving] = reordered.splice(from, 1);
  if (position === 'before' || position === 'after') {
    const targetIndex = reordered.findIndex((widget) => widget.instanceId === targetId);
    const insertAt = position === 'after' ? targetIndex + 1 : targetIndex;
    reordered.splice(insertAt, 0, moving);
    return reordered;
  }
  reordered.splice(from < to ? to - 1 : to, 0, moving);
  return reordered;
}

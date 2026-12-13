export const HOME_WIDGETS = [
  { id: 'weather', label: 'Météo · 7 jours', adminOnly: false },
  { id: 'server', label: 'Serveur maison', adminOnly: false },
  { id: 'network', label: 'Réseau Wi-Fi', adminOnly: false },
  { id: 'tapo', label: 'Appareils Tapo / TP-Link', adminOnly: false },
  { id: 'cameras', label: 'Caméras', adminOnly: false },
  { id: 'alexa', label: 'Alexa / Home Assistant', adminOnly: false },
  { id: 'playon', label: 'Serveur PlayOn', adminOnly: true },
  { id: 'streambridge', label: 'StreamBridge', adminOnly: true },
  { id: 'containers', label: 'Services du serveur', adminOnly: false },
  { id: 'activity', label: 'Activité récente', adminOnly: false },
] as const;

export type HomeWidgetId = (typeof HOME_WIDGETS)[number]['id'];

const ADMIN_WIDGETS = new Set<HomeWidgetId>(
  HOME_WIDGETS.filter((widget) => widget.adminOnly).map((widget) => widget.id)
);

export function defaultHomeWidgets(isAdmin: boolean): HomeWidgetId[] {
  return HOME_WIDGETS
    .filter((widget) => isAdmin || !widget.adminOnly)
    .map((widget) => widget.id);
}

export function normalizeHomeWidgetLayout(value: unknown, isAdmin: boolean): HomeWidgetId[] {
  if (!Array.isArray(value)) return defaultHomeWidgets(isAdmin);
  const allowed = new Set<HomeWidgetId>(defaultHomeWidgets(isAdmin));
  const seen = new Set<HomeWidgetId>();
  const result: HomeWidgetId[] = [];
  for (const candidate of value) {
    if (typeof candidate !== 'string') continue;
    const widget = HOME_WIDGETS.find((entry) => entry.id === candidate)?.id;
    if (!widget || !allowed.has(widget) || seen.has(widget)) continue;
    seen.add(widget);
    result.push(widget);
  }
  return result;
}

export function moveHomeWidget(
  widgets: HomeWidgetId[],
  movingId: HomeWidgetId,
  targetId: HomeWidgetId
): HomeWidgetId[] {
  const from = widgets.indexOf(movingId);
  const to = widgets.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return widgets;
  const reordered = [...widgets];
  const [moving] = reordered.splice(from, 1);
  reordered.splice(from < to ? to - 1 : to, 0, moving);
  return reordered;
}

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createHomeWidget,
  defaultHomeWidgets,
  moveHomeWidget,
  normalizeHomeWidgetLayout,
} from './homeDashboardLayout.ts';

function hasWidget(widgets: ReturnType<typeof defaultHomeWidgets>, widgetId: string): boolean {
  return widgets.some((widget) => widget.widgetId === widgetId);
}

test('default widget sets expose the full home catalog and restrict admin integrations', () => {
  const adminWidgets = defaultHomeWidgets(true);
  const memberWidgets = defaultHomeWidgets(false);
  assert.ok(hasWidget(adminWidgets, 'televisions'));
  assert.ok(hasWidget(memberWidgets, 'calendar'));
  assert.ok(hasWidget(adminWidgets, 'playon'));
  assert.ok(hasWidget(adminWidgets, 'streambridge'));
  assert.ok(!hasWidget(memberWidgets, 'playon'));
  assert.ok(!hasWidget(memberWidgets, 'streambridge'));
});

test('normalizes legacy layouts and preserves custom titles, sizes, duplicates, and empty layouts', () => {
  assert.deepEqual(
    normalizeHomeWidgetLayout(['weather', 'weather', 'playon', 42, 'unknown'], false)
      .map((widget) => widget.widgetId),
    ['weather']
  );
  const custom = normalizeHomeWidgetLayout([
    { instanceId: 'weather-main', widgetId: 'weather', title: 'Ma météo', size: 'wide' },
    { instanceId: 'weather-room', widgetId: 'weather', title: 'Météo chambre', size: 'small' },
    { instanceId: 'admin-widget', widgetId: 'playon', title: 'PlayOn', size: 'medium' },
  ], false);
  assert.deepEqual(custom.map(({ title, size }) => ({ title, size })), [
    { title: 'Ma météo', size: 'wide' },
    { title: 'Météo chambre', size: 'small' },
  ]);
  assert.deepEqual(normalizeHomeWidgetLayout([], true), []);
  assert.ok(normalizeHomeWidgetLayout(null, false).length > 0);
});

test('moves a widget instance to the dropped instance position', () => {
  const widgets = [
    createHomeWidget('weather', 'weather'),
    createHomeWidget('server', 'server'),
    createHomeWidget('tapo', 'tapo'),
  ];
  assert.deepEqual(
    moveHomeWidget(widgets, 'tapo', 'weather').map((widget) => widget.instanceId),
    ['tapo', 'weather', 'server']
  );
  assert.deepEqual(
    moveHomeWidget(widgets, 'weather', 'tapo').map((widget) => widget.instanceId),
    ['server', 'weather', 'tapo']
  );
  assert.deepEqual(
    moveHomeWidget(widgets, 'weather', 'server', 'after').map((widget) => widget.instanceId),
    ['server', 'weather', 'tapo']
  );
  assert.deepEqual(
    moveHomeWidget(widgets, 'tapo', 'server', 'before').map((widget) => widget.instanceId),
    ['weather', 'tapo', 'server']
  );
  assert.deepEqual(
    moveHomeWidget(widgets, 'weather', 'tapo', 'after').map((widget) => widget.instanceId),
    ['server', 'tapo', 'weather']
  );
});

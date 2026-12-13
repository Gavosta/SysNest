import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultHomeWidgets,
  moveHomeWidget,
  normalizeHomeWidgetLayout,
} from './homeDashboardLayout.ts';

test('default widget sets include admin integrations only for administrators', () => {
  assert.ok(defaultHomeWidgets(true).includes('playon'));
  assert.ok(defaultHomeWidgets(true).includes('streambridge'));
  assert.ok(!defaultHomeWidgets(false).includes('playon'));
  assert.ok(!defaultHomeWidgets(false).includes('streambridge'));
});

test('normalizes saved layouts and preserves an intentionally empty dashboard', () => {
  assert.deepEqual(
    normalizeHomeWidgetLayout(['weather', 'weather', 'playon', 42, 'unknown'], false),
    ['weather']
  );
  assert.deepEqual(normalizeHomeWidgetLayout([], true), []);
  assert.ok(normalizeHomeWidgetLayout(null, false).length > 0);
});

test('moves a widget to the dropped widget position', () => {
  assert.deepEqual(
    moveHomeWidget(['weather', 'server', 'tapo'], 'tapo', 'weather'),
    ['tapo', 'weather', 'server']
  );
  assert.deepEqual(
    moveHomeWidget(['weather', 'server', 'tapo'], 'weather', 'tapo'),
    ['server', 'weather', 'tapo']
  );
});

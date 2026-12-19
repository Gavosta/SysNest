import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAlexaTextCommandsForAction,
  evaluateSmartActionConditions,
  isEffectiveTimeActive,
  isSmartActionScheduledNow,
  sanitizeSmartActionInput,
  validateSmartActionReferences,
} from './smartActions.ts';
import type { HomeDevice } from '../src/types.ts';

function makeDevice(overrides: Partial<HomeDevice>): HomeDevice {
  return {
    id: 1,
    name: 'Lampe Salon',
    brand: 'tapo',
    category: 'bulb',
    room: 'Salon',
    ipAddress: '192.168.1.50',
    macAddress: 'AA:BB:CC:DD:EE:01',
    status: 'online',
    isOn: true,
    powerWatts: 8,
    brightness: 80,
    colorTemp: 4000,
    colorHex: '',
    hue: null,
    saturation: null,
    signalDbm: -45,
    wifiBand: '2.4 GHz',
    bandwidthMbps: 0.2,
    streamUrl: '',
    snapshotUrl: '',
    motionEnabled: true,
    privacyMode: false,
    ptzPan: 0,
    ptzTilt: 0,
    nightMode: false,
    qosPriority: 'normal',
    source: 'tapo_cloud',
    externalId: 'tapo-1',
    model: 'L530',
    groups: ['Salon'],
    authUser: '',
    hasAuthPass: false,
    updatedAt: '2026-12-18T12:00:00Z',
    ...overrides,
  };
}

test('sanitizes valid shortcuts and automations and rejects missing triggers or actions', () => {
  const shortcut = sanitizeSmartActionInput({
    name: 'Mode Cinéma',
    kind: 'shortcut',
    icon: 'film',
    actions: [{ type: 'device', deviceId: 1, power: 'on', brightness: 20 }],
  });
  assert.equal(shortcut.ok, true);
  if (shortcut.ok) {
    assert.deepEqual(shortcut.value.triggers, [{ type: 'manual' }]);
    assert.equal(shortcut.value.actions.length, 1);
  }

  const badAuto = sanitizeSmartActionInput({
    name: 'Sans déclencheur',
    kind: 'automation',
    actions: [{ type: 'device', deviceId: 1, power: 'off' }],
  });
  assert.equal(badAuto.ok, false);

  const emptyActions = sanitizeSmartActionInput({
    name: 'Sans action',
    kind: 'shortcut',
    actions: [],
  });
  assert.equal(emptyActions.ok, false);
});

test('evaluates overnight effective time windows and scheduled triggers accurately', () => {
  // Wednesday 23:15
  const lateNight = new Date(2026, 11, 16, 23, 15, 0);
  // Wednesday 12:00
  const noon = new Date(2026, 11, 16, 12, 0, 0);
  assert.equal(isEffectiveTimeActive({ mode: 'window', start: '22:00', end: '07:00', days: [1, 2, 3, 4, 5, 6, 7] }, lateNight), true);
  assert.equal(isEffectiveTimeActive({ mode: 'window', start: '22:00', end: '07:00', days: [1, 2, 3, 4, 5, 6, 7] }, noon), false);

  assert.equal(
    isSmartActionScheduledNow(
      {
        kind: 'automation',
        enabled: true,
        effectiveTime: { mode: 'always' },
        triggers: [{ type: 'time', time: '23:15', days: [3] }], // Wed = 3
      },
      lateNight
    ),
    true
  );

  assert.equal(
    isSmartActionScheduledNow(
      {
        kind: 'automation',
        enabled: false,
        effectiveTime: { mode: 'always' },
        triggers: [{ type: 'time', time: '23:15', days: [3] }],
      },
      lateNight
    ),
    false
  );
});

test('detects invalid device references and evaluates conditions', () => {
  const d1 = makeDevice({ id: 1, isOn: true, privacyMode: false });
  const checkOk = validateSmartActionReferences(
    { actions: [{ type: 'device', deviceId: 1, power: 'off' }], triggers: [], conditions: [] },
    [d1],
    []
  );
  assert.equal(checkOk.invalid, false);

  const checkMissing = validateSmartActionReferences(
    { actions: [{ type: 'device', deviceId: 99, deviceName: 'Veilleuse', power: 'off' }], triggers: [], conditions: [] },
    [d1],
    []
  );
  assert.equal(checkMissing.invalid, true);
  assert.match(checkMissing.reason, /Veilleuse/);

  const map = new Map([[d1.id, d1]]);
  assert.equal(evaluateSmartActionConditions([{ type: 'device_state', deviceId: 1, expect: 'on' }], map, new Date()), true);
  assert.equal(evaluateSmartActionConditions([{ type: 'device_state', deviceId: 1, expect: 'off' }], map, new Date()), false);
});

test('translates smart action steps into Alexa French voice commands', () => {
  const d1 = makeDevice({ id: 1, name: 'Lumière Salon' });
  const result = buildAlexaTextCommandsForAction(
    [
      { type: 'device', deviceId: 1, power: 'on', brightness: 35 },
      { type: 'alexa_speak', echoDevice: 'Echo Salon', message: 'Mode nuit activé.' },
    ],
    [d1],
    []
  );
  assert.deepEqual(result.commands, ['Allume Lumière Salon', 'Règle Lumière Salon à 35 pour cent']);
  assert.equal(result.speakMessage, 'Mode nuit activé.');
  assert.equal(result.echoDevice, 'Echo Salon');
});

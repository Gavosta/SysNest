import assert from 'node:assert/strict';
import test from 'node:test';
import { classifySmartWifiDevice } from './networkDiscovery.ts';

test('classifies Tapo bulb, plug, sensor, and camera by model prefix', () => {
  const bulb = classifySmartWifiDevice({
    ip: '192.168.1.40',
    mac: '50:91:E3:11:22:33',
    model: 'L530E',
  });
  assert.equal(bulb.brand, 'tapo');
  assert.equal(bulb.category, 'bulb');
  assert.equal(bulb.confidence, 'high');

  const plug = classifySmartWifiDevice({
    ip: '192.168.1.41',
    mac: '50:91:E3:11:22:34',
    model: 'P110',
  });
  assert.equal(plug.brand, 'tapo');
  assert.equal(plug.category, 'plug');
  assert.equal(plug.confidence, 'high');

  const sensor = classifySmartWifiDevice({
    ip: '192.168.1.42',
    mac: '50:91:E3:11:22:35',
    model: 'T315',
  });
  assert.equal(sensor.brand, 'tapo');
  assert.equal(sensor.category, 'sensor');
  assert.equal(sensor.confidence, 'high');

  const camera = classifySmartWifiDevice({
    ip: '192.168.1.43',
    mac: '50:91:E3:11:22:36',
    model: 'C200',
    ports: [554, 2020],
  });
  assert.equal(camera.brand, 'camera');
  assert.equal(camera.category, 'camera');
  assert.equal(camera.streamUrl, 'rtsp://192.168.1.43:554/stream1');
});

test('classifies Kasa models and port 9999', () => {
  const hsPlug = classifySmartWifiDevice({
    ip: '192.168.1.50',
    mac: '50:C7:BF:AA:BB:CC',
    model: 'HS103',
  });
  assert.equal(hsPlug.brand, 'tplink');
  assert.equal(hsPlug.category, 'plug');

  const kasaPort = classifySmartWifiDevice({
    ip: '192.168.1.51',
    mac: '12:34:56:78:9A:BC',
    ports: [9999],
  });
  assert.equal(kasaPort.brand, 'tplink');
  assert.equal(kasaPort.category, 'plug');
  assert.equal(kasaPort.confidence, 'high');
});

test('classifies WiZ, Yeelight, Philips Hue, Shelly, Tuya, and Sonoff devices', () => {
  const wiz = classifySmartWifiDevice({
    ip: '192.168.1.60',
    mac: '44:4F:8E:01:02:03',
    hasWizResponse: true,
  });
  assert.equal(wiz.category, 'bulb');
  assert.equal(wiz.vendor, 'WiZ');
  assert.equal(wiz.confidence, 'high');

  const yeelight = classifySmartWifiDevice({
    ip: '192.168.1.61',
    mac: 'AA:BB:CC:11:22:33',
    ports: [55443],
  });
  assert.equal(yeelight.category, 'bulb');
  assert.equal(yeelight.vendor, 'Yeelight');
  assert.equal(yeelight.confidence, 'high');

  const hue = classifySmartWifiDevice({
    ip: '192.168.1.62',
    mac: '00:17:88:AA:BB:CC',
    httpHint: 'Philips Hue',
  });
  assert.equal(hue.category, 'bulb');
  assert.equal(hue.vendor, 'Philips Hue');
  assert.equal(hue.confidence, 'high');

  const shelly = classifySmartWifiDevice({
    ip: '192.168.1.63',
    mac: '3C:61:05:11:22:33',
    httpHint: 'Shelly Plug S',
  });
  assert.equal(shelly.category, 'plug');
  assert.equal(shelly.vendor, 'Shelly');
  assert.equal(shelly.confidence, 'high');

  const tuya = classifySmartWifiDevice({
    ip: '192.168.1.64',
    mac: '50:8A:06:11:22:33',
    ports: [6668],
  });
  assert.equal(tuya.category, 'plug');
  assert.equal(tuya.vendor, 'Tuya / Smart Life');
  assert.equal(tuya.confidence, 'high');

  const sonoff = classifySmartWifiDevice({
    ip: '192.168.1.65',
    mac: '60:01:94:11:22:33',
    ports: [8081],
  });
  assert.equal(sonoff.category, 'plug');
  assert.equal(sonoff.vendor, 'Sonoff / eWeLink');
  assert.equal(sonoff.confidence, 'high');
});

test('classifies unknown hosts as wifi_client and router IPs as router', () => {
  const router = classifySmartWifiDevice({
    ip: '192.168.1.1',
    mac: 'AA:BB:CC:DD:EE:01',
    ports: [80, 443],
  });
  assert.equal(router.category, 'router');

  const unknown = classifySmartWifiDevice({
    ip: '192.168.1.199',
    mac: 'DE:AD:BE:EF:00:01',
    ports: [443],
  });
  assert.equal(unknown.brand, 'wifi_client');
  assert.equal(unknown.category, 'client');
  assert.equal(unknown.confidence, 'low');
});

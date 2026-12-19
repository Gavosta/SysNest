import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTapoCloudCommand,
  controlTapoCloudCameraPrivacy,
  controlTapoCloudDevice,
  hexToHsv,
  hsvToHex,
  listTapoCloudDevices,
  resolveColorHsv,
} from './tapoCloud.ts';
import {
  decryptTapoCameraResponse,
  deriveTapoCameraKeys,
  encryptTapoCameraRequest,
} from './networkDiscovery.ts';

test('builds relay and smart-bulb cloud commands', () => {
  assert.deepEqual(buildTapoCloudCommand('plug', { isOn: true }), {
    system: { set_relay_state: { state: 1 } },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { brightness: 45, colorTemp: 3200 }), {
    'smartlife.iot.smartbulb.lightingservice': {
      transition_light_state: { on_off: 1, brightness: 45, color_temp: 3200 },
    },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { isOn: false }), {
    'smartlife.iot.smartbulb.lightingservice': {
      transition_light_state: { on_off: 0 },
    },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { colorTemp: 4200 }), {
    'smartlife.iot.smartbulb.lightingservice': {
      transition_light_state: { on_off: 1, color_temp: 4200 },
    },
  });
});

test('sends a cloud bulb command and surfaces device errors', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: URL; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url, body });
    const response = requests.length === 1
      ? { error_code: 0, result: { token: 'test-token' } }
      : requests.length === 2
        ? { error_code: 0, result: { deviceList: [{
            deviceId: 'device-1',
            deviceMac: 'AA:BB:CC:DD:EE:FF',
            appServerUrl: 'https://device-cloud.example.test/',
          }] } }
        : { error_code: 0, result: { responseData: JSON.stringify({
            'smartlife.iot.smartbulb.lightingservice': {
              transition_light_state: { err_code: -1 },
            },
          }) } };
    return new Response(JSON.stringify(response), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await assert.rejects(controlTapoCloudDevice({
    email: 'user@example.test',
    password: 'not-a-real-password',
    category: 'bulb',
    externalId: 'device-1',
    macAddress: 'AA:BB:CC:DD:EE:FF',
    ipAddress: '',
    deviceName: '',
    model: '',
    patch: { brightness: 40 },
  }), /code -1/);

  assert.equal(requests.length, 3);
  assert.equal(requests[2].url.searchParams.get('token'), 'test-token');
  const passthrough = requests[2].body.params as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(passthrough.requestData)), buildTapoCloudCommand('bulb', { brightness: 40 }));
});

test('finds a synced device by its decoded cloud alias when stored IDs are stale', async (t) => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ body: Record<string, unknown> }> = [];
  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ body });
    const response = requests.length === 1
      ? { error_code: 0, result: { token: 'test-token' } }
      : requests.length === 2
        ? { error_code: 0, result: { deviceList: [{
            deviceId: 'current-cloud-id',
            deviceMac: 'AA:BB:CC:DD:EE:FF',
            deviceType: 'SMART.TAPOBULB',
            deviceModel: 'L530',
            alias: Buffer.from('Lampe salon').toString('base64'),
            appServerUrl: 'https://device-cloud.example.test/',
          }] } }
        : { error_code: 0, result: { responseData: '{"smartlife.iot.smartbulb.lightingservice":{"transition_light_state":{"err_code":0}}}' } };
    return new Response(JSON.stringify(response), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await controlTapoCloudDevice({
    email: 'user@example.test',
    password: 'not-a-real-password',
    category: 'bulb',
    externalId: 'stale-local-id',
    macAddress: '00:00:00:00:00:00',
    ipAddress: 'Tapo Cloud',
    deviceName: 'Lampe salon',
    model: 'L530',
    patch: { isOn: true },
  });

  const passthrough = requests[2].body.params as Record<string, unknown>;
  assert.equal(passthrough.deviceId, 'current-cloud-id');
});

test('falls back to another TP-Link cloud region', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'eu-wap.tplinkcloud.com') {
      return new Response(JSON.stringify({ error_code: -1, msg: 'wrong region' }), { status: 200 });
    }
    if (url.hostname === 'wap.tplinkcloud.com') {
      return new Response(JSON.stringify({
        error_code: 0,
        result: url.searchParams.has('token')
          ? { deviceList: [{ deviceId: 'device-us', appServerUrl: 'https://device-us.example.test/' }] }
          : { token: 'us-token' },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ error_code: -1 }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const devices = await listTapoCloudDevices('user@example.test', 'password');
  assert.equal(devices.length, 1);
  assert.equal(devices[0].deviceId, 'device-us');
});

test('builds Tapo RPC set_device_info commands for Tapo models and types', () => {
  assert.deepEqual(buildTapoCloudCommand('plug', { isOn: true }, 'SMART.TAPOPLUG'), {
    method: 'set_device_info',
    params: { device_on: true },
  });
  assert.deepEqual(buildTapoCloudCommand('plug', { isOn: false }, 'P110'), {
    method: 'set_device_info',
    params: { device_on: false },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { brightness: 60, colorTemp: 3000 }, 'SMART.TAPOBULB'), {
    method: 'set_device_info',
    params: { device_on: true, brightness: 60, color_temp: 3000 },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { isOn: false }, 'L530'), {
    method: 'set_device_info',
    params: { device_on: false },
  });
});

test('surfaces Tapo RPC error_code and retries monochrome bulb without color_temp', async (t) => {
  const originalFetch = globalThis.fetch;
  const commandsSent: unknown[] = [];
  let passthroughAttempt = 0;

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body.method === 'login') {
      return new Response(JSON.stringify({ error_code: 0, result: { token: 'tapo-token' } }), { status: 200 });
    }
    if (body.method === 'getDeviceList') {
      return new Response(JSON.stringify({
        error_code: 0,
        result: {
          deviceList: [{
            deviceId: 'tapo-l510',
            deviceMac: '11:22:33:44:55:66',
            deviceType: 'SMART.TAPOBULB',
            deviceModel: 'L510',
            appServerUrl: 'https://tapo-cloud.example.test/',
          }],
        },
      }), { status: 200 });
    }

    passthroughAttempt += 1;
    const params = body.params as Record<string, unknown>;
    commandsSent.push(JSON.parse(String(params.requestData)));
    const responseData = passthroughAttempt === 1
      ? JSON.stringify({ error_code: -1008 })
      : JSON.stringify({ error_code: 0 });
    return new Response(JSON.stringify({ error_code: 0, result: { responseData } }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const resolved = await controlTapoCloudDevice({
    email: 'user@example.test',
    password: 'not-a-real-password',
    category: 'bulb',
    externalId: 'tapo-l510',
    macAddress: '11:22:33:44:55:66',
    ipAddress: '',
    deviceName: 'Lampe monochrome',
    model: 'L510',
    patch: { isOn: true, brightness: 80, colorTemp: 3500 },
  });

  assert.equal(resolved.deviceId, 'tapo-l510');
  assert.equal(commandsSent.length, 2);
  assert.deepEqual(commandsSent[0], {
    method: 'set_device_info',
    params: { device_on: true, brightness: 80, color_temp: 3500 },
  });
  assert.deepEqual(commandsSent[1], {
    method: 'set_device_info',
    params: { device_on: true, brightness: 80 },
  });
});

test('falls back from Tapo RPC to Kasa format when -1003 error_code occurs', async (t) => {
  const originalFetch = globalThis.fetch;
  const commandsSent: unknown[] = [];
  let passthroughAttempt = 0;

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body.method === 'login') {
      return new Response(JSON.stringify({ error_code: 0, result: { token: 'kasa-token' } }), { status: 200 });
    }
    if (body.method === 'getDeviceList') {
      return new Response(JSON.stringify({
        error_code: 0,
        result: {
          deviceList: [{
            deviceId: 'ambiguous-plug',
            deviceMac: 'AA:11:BB:22:CC:33',
            deviceType: 'SMART.TAPOPLUG',
            deviceModel: 'P100',
            appServerUrl: 'https://tapo-cloud.example.test/',
          }],
        },
      }), { status: 200 });
    }

    passthroughAttempt += 1;
    const params = body.params as Record<string, unknown>;
    commandsSent.push(JSON.parse(String(params.requestData)));
    const responseData = passthroughAttempt === 1
      ? JSON.stringify({ error_code: -1003 })
      : JSON.stringify({ system: { set_relay_state: { err_code: 0 } } });
    return new Response(JSON.stringify({ error_code: 0, result: { responseData } }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await controlTapoCloudDevice({
    email: 'user@example.test',
    password: 'not-a-real-password',
    category: 'plug',
    externalId: 'ambiguous-plug',
    macAddress: 'AA:11:BB:22:CC:33',
    ipAddress: '',
    deviceName: 'Prise',
    model: 'P100',
    patch: { isOn: true },
  });

  assert.equal(commandsSent.length, 2);
  assert.deepEqual(commandsSent[0], {
    method: 'set_device_info',
    params: { device_on: true },
  });
  assert.deepEqual(commandsSent[1], {
    system: { set_relay_state: { state: 1 } },
  });
});

test('converts hex colors to HSV and builds Tapo/Kasa RGB color commands', () => {
  assert.deepEqual(hexToHsv('#ff0000'), { hue: 0, saturation: 100, brightness: 100 });
  assert.deepEqual(hexToHsv('#00ff00'), { hue: 120, saturation: 100, brightness: 100 });
  assert.deepEqual(hexToHsv('#0000ff'), { hue: 240, saturation: 100, brightness: 100 });
  assert.equal(hsvToHex(240, 100, 100), '#0000ff');
  assert.deepEqual(resolveColorHsv({ colorHex: '#00ff00' }), {
    hue: 120,
    saturation: 100,
    hex: '#00ff00',
  });

  assert.deepEqual(buildTapoCloudCommand('bulb', { colorHex: '#0000ff' }, 'L530'), {
    method: 'set_device_info',
    params: { device_on: true, hue: 240, saturation: 100, color_temp: 0 },
  });
  assert.deepEqual(buildTapoCloudCommand('bulb', { hue: 120, saturation: 85 }), {
    'smartlife.iot.smartbulb.lightingservice': {
      transition_light_state: { on_off: 1, hue: 120, saturation: 85, color_temp: 0 },
    },
  });
});

test('disables camera privacy mode (lens_mask) via Tapo cloud passthrough', async (t) => {
  const originalFetch = globalThis.fetch;
  const passthroughPayloads: unknown[] = [];

  globalThis.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body.method === 'login') {
      return new Response(JSON.stringify({ error_code: 0, result: { token: 'cam-token' } }), { status: 200 });
    }
    if (body.method === 'getDeviceList') {
      return new Response(JSON.stringify({
        error_code: 0,
        result: {
          deviceList: [{
            deviceId: 'cam-c210',
            deviceMac: 'AA:BB:CC:11:22:33',
            deviceType: 'SMART.IPCAMERA',
            deviceModel: 'C210',
            appServerUrl: 'https://cam-cloud.example.test/',
          }],
        },
      }), { status: 200 });
    }

    const params = body.params as Record<string, unknown>;
    passthroughPayloads.push(JSON.parse(String(params.requestData)));
    return new Response(
      JSON.stringify({ error_code: 0, result: { responseData: JSON.stringify({ error_code: 0 }) } }),
      { status: 200 }
    );
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await controlTapoCloudCameraPrivacy({
    email: 'user@example.test',
    password: 'not-a-real-password',
    externalId: 'cam-c210',
    macAddress: 'AA:BB:CC:11:22:33',
    ipAddress: '192.168.1.50',
    deviceName: 'Salon C210',
    model: 'C210',
    privacyMode: false,
  });

  assert.equal(passthroughPayloads.length, 1);
  assert.deepEqual(passthroughPayloads[0], {
    method: 'set',
    lens_mask: { lens_mask_info: { enabled: 'off' } },
  });
});

test('refreshes cached cloud session and falls back to cloudUrl when passthrough returns -20571', async (t) => {
  const originalFetch = globalThis.fetch;
  const passthroughHosts: string[] = [];
  let loginCount = 0;

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body.method === 'login') {
      loginCount += 1;
      return new Response(JSON.stringify({ error_code: 0, result: { token: `tok-${loginCount}` } }), { status: 200 });
    }
    if (body.method === 'getDeviceList') {
      return new Response(JSON.stringify({
        error_code: 0,
        result: {
          deviceList: [{
            deviceId: `dev-${loginCount}`,
            deviceMac: 'CC:DD:EE:11:22:33',
            deviceType: 'SMART.TAPOBULB',
            deviceModel: 'L530',
            appServerUrl: 'https://stale-app-server.example.test/',
          }],
        },
      }), { status: 200 });
    }

    passthroughHosts.push(url.hostname);
    if (url.hostname === 'stale-app-server.example.test') {
      return new Response(JSON.stringify({ error_code: -20571, msg: 'Device is offline' }), { status: 200 });
    }
    return new Response(JSON.stringify({ error_code: 0, result: { responseData: JSON.stringify({ error_code: 0 }) } }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  await controlTapoCloudDevice({
    email: 'offline-retry@example.test',
    password: 'not-a-real-password',
    category: 'bulb',
    externalId: 'dev-1',
    macAddress: 'CC:DD:EE:11:22:33',
    ipAddress: '192.168.2.62',
    deviceName: 'L530E(CA)',
    model: 'L530E(CA)',
    patch: { isOn: true },
  });

  assert.equal(loginCount, 1);
  assert.equal(passthroughHosts[0], 'stale-app-server.example.test');
  assert.equal(passthroughHosts.length, 2);
});

test('derives Tapo camera encrypt_type 3 keys and round-trips securePassthrough payload', () => {
  const keys = deriveTapoCameraKeys('test-pass-123', 'AABBCCDD11223344', '9988776655443322', 100);
  assert.equal(keys.lsk.length, 16);
  assert.equal(keys.ivb.length, 16);
  assert.equal(keys.seq, 100);

  const cmd = { method: 'set', lens_mask: { lens_mask_info: { enabled: 'off' } } };
  const wrapped = encryptTapoCameraRequest(
    {
      lsk: keys.lsk,
      ivb: keys.ivb,
      passwordHash: keys.passwordHash,
      cnonce: 'AABBCCDD11223344',
      seq: keys.seq,
    },
    cmd
  );

  assert.equal(wrapped.body.method, 'securePassthrough');
  assert.equal(wrapped.seq, 100);
  assert.match(wrapped.tapoTag, /^[0-9A-F]{64}$/);
  const params = wrapped.body.params as { request: string };
  assert.equal(typeof params.request, 'string');
  assert.deepEqual(decryptTapoCameraResponse(keys, params.request), cmd);
});

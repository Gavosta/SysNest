import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { GigaHubClient } from './gigaHub.ts';

test('reads Wi-Fi client identity and calculates rates from router counters', async (t) => {
  let bytesSent = 10_000_000;
  let bytesReceived = 2_000_000;
  let sawSessionCookie = false;
  const requests: Array<Record<string, unknown>> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const request = JSON.parse(form.get('req') || '{}').request as Record<string, unknown> & {
      actions: Array<{ method: string; xpath?: string }>;
    };
    requests.push(request);
    if (req.headers.cookie?.includes('sid=test')) sawSessionCookie = true;

    const actions = request.actions.map((action) => {
      if (action.method === 'logIn') {
        return { callbacks: [{ parameters: { id: 17, nonce: 'server-nonce' } }] };
      }

      const value = action.xpath === 'Device/WiFi/SSIDs'
        ? {
            SSID: [{
              UID: '1',
              Enable: true,
              Alias: 'Home WiFi',
              LowerLayers: 'Device/WiFi/Radios/Radio[RADIO5G]',
            }],
          }
        : action.xpath === 'Device/Hosts/Hosts'
          ? {
              Host: [{
                PhysAddress: 'aa:bb:cc:dd:ee:ff',
                IPAddress: '192.168.2.20',
                UserFriendlyName: 'Pixel',
              }],
            }
          : action.xpath?.includes('/AssociatedDevices')
            ? {
                AssociatedDevice: [{
                  Active: true,
                  MacAddress: 'aa:bb:cc:dd:ee:ff',
                  SignalStrength: '-48',
                  Stats: { BytesSent: String(bytesSent), BytesReceived: String(bytesReceived) },
                }],
              }
            : { Client: [] };
      return { callbacks: [{ parameters: { value } }] };
    });

    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'sid=test; Path=/; HttpOnly',
    });
    res.end(JSON.stringify({
      reply: {
        error: { description: 'XMO_REQUEST_NO_ERR' },
        actions,
      },
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new GigaHubClient(`127.0.0.1:${address.port}`, 'admin', 'test-password');
  const first = await client.getWifiTraffic();
  const loginRequest = requests[0];
  assert.equal(loginRequest.id, 0);
  const nonce = loginRequest.cnonce;
  const hash = (value: string) => crypto.createHash('sha512').update(value, 'utf8').digest('hex');
  const passwordHash = hash('test-password');
  const initialCredentials = hash(`admin::${passwordHash}`);
  assert.equal(loginRequest['auth-key'], hash(`${initialCredentials}:0:${nonce}:JSON:/cgi/json-req`));
  assert.equal(requests[1]['session-id'], 17);
  const firstRead = requests[1];
  const loggedInCredentials = hash(`admin:server-nonce:${passwordHash}`);
  assert.equal(firstRead['auth-key'], hash(`${loggedInCredentials}:1:${firstRead.cnonce}:JSON:/cgi/json-req`));
  assert.equal(first.devices.length, 1);
  assert.equal(first.devices[0].name, 'Pixel');
  assert.equal(first.devices[0].ip, '192.168.2.20');
  assert.equal(first.devices[0].band, '5 GHz');
  assert.equal(first.devices[0].downloadMbps, null);

  await new Promise((resolve) => setTimeout(resolve, 50));
  bytesSent += 5_000_000;
  bytesReceived += 1_000_000;
  const second = await client.getWifiTraffic();
  assert.ok((second.devices[0].downloadMbps || 0) > 0);
  assert.ok((second.devices[0].uploadMbps || 0) > 0);
  assert.equal(sawSessionCookie, true);
});

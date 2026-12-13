import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import dgram from 'node:dgram';
import https from 'node:https';
import { promisify } from 'node:util';
import tls from 'node:tls';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);

export type TvBrand = 'fire_tv' | 'samsung';
export type TvAction = 'power_on' | 'power_off' | 'volume_up' | 'volume_down' | 'mute';

export interface SamsungCredentials {
  token: string;
  certificate: string;
}

interface WebSocketWithTlsSocket extends WebSocket {
  _socket?: tls.TLSSocket;
}

function getPeerCertificate(socket: WebSocket): string {
  const peer = (socket as WebSocketWithTlsSocket)._socket?.getPeerCertificate(true);
  if (!peer?.raw) throw new Error('Le téléviseur Samsung n’a pas présenté de certificat TLS.');
  return new X509Certificate(peer.raw).toString();
}

function samsungSocketUrl(ipAddress: string, token?: string): string {
  const query = new URLSearchParams({
    name: Buffer.from('SysNest').toString('base64'),
  });
  if (token) query.set('token', token);
  return `wss://${ipAddress}:8002/api/v2/channels/samsung.remote.control?${query}`;
}

async function openSamsungSocket(
  ipAddress: string,
  token: string,
  certificate: string,
  waitForPairing: boolean
): Promise<{ socket: WebSocket; credentials: SamsungCredentials }> {
  const agent = new https.Agent({
    rejectUnauthorized: Boolean(certificate),
    ...(certificate ? {
      ca: certificate,
      checkServerIdentity: (_hostname, peer) => {
        if (!peer.raw) return new Error('Le téléviseur Samsung n’a pas présenté de certificat TLS.');
        const expected = new X509Certificate(certificate).fingerprint256;
        const actual = new X509Certificate(peer.raw).fingerprint256;
        return expected === actual ? undefined : new Error('Le certificat Samsung a changé; associez de nouveau la TV.');
      },
    } : {}),
  });
  const socket = new WebSocket(samsungSocketUrl(ipAddress, token || undefined), { agent });

  return new Promise((resolve, reject) => {
    let settled = false;
    let peerCertificate = '';
    const timeout = setTimeout(() => fail(new Error(
      waitForPairing
        ? 'Appuyez sur Autoriser sur le téléviseur Samsung pour terminer l’association.'
        : 'Le téléviseur Samsung n’a pas répondu.'
    )), waitForPairing ? 60_000 : 10_000);

    const cleanup = () => {
      clearTimeout(timeout);
      socket.removeListener('open', onOpen);
      socket.removeListener('message', onMessage);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.terminate();
      reject(error);
    };
    const succeed = (resolvedToken: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        socket,
        credentials: { token: resolvedToken, certificate: peerCertificate },
      });
    };
    const onOpen = () => {
      try {
        peerCertificate = getPeerCertificate(socket);
      } catch (cause) {
        fail(cause instanceof Error ? cause : new Error('Certificat Samsung invalide.'));
        return;
      }
      if (!waitForPairing && token) succeed(token);
    };
    const onMessage = (data: WebSocket.RawData) => {
      if (!waitForPairing) return;
      try {
        const message: unknown = JSON.parse(data.toString());
        if (
          typeof message === 'object' &&
          message !== null &&
          'event' in message &&
          message.event === 'ms.channel.connect' &&
          'data' in message &&
          typeof message.data === 'object' &&
          message.data !== null &&
          'token' in message.data &&
          typeof message.data.token === 'string' &&
          message.data.token.length > 0
        ) {
          succeed(message.data.token);
        }
      } catch {
        // Ignore non-JSON and unrelated Samsung channel messages while pairing.
      }
    };
    const onError = () => fail(new Error('Connexion au téléviseur Samsung impossible.'));
    const onClose = () => {
      if (!settled) fail(new Error(
        waitForPairing
          ? 'Association Samsung refusée ou interrompue.'
          : 'Le téléviseur Samsung a fermé la connexion.'
      ));
    };

    socket.once('close', () => agent.destroy());
    socket.once('open', onOpen);
    socket.on('message', onMessage);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

export async function pairSamsungTv(ipAddress: string): Promise<SamsungCredentials> {
  const connection = await openSamsungSocket(ipAddress, '', '', true);
  connection.socket.close();
  return connection.credentials;
}

export async function sendSamsungTvCommand(
  ipAddress: string,
  credentials: SamsungCredentials,
  action: Exclude<TvAction, 'power_on'>
): Promise<void> {
  const connection = await openSamsungSocket(
    ipAddress,
    credentials.token,
    credentials.certificate,
    false
  );
  const key = action === 'power_off'
    ? 'KEY_POWER'
    : action === 'volume_up'
      ? 'KEY_VOLUP'
      : action === 'volume_down'
        ? 'KEY_VOLDOWN'
        : 'KEY_MUTE';
  connection.socket.send(JSON.stringify({
    method: 'ms.remote.control',
    params: {
      Cmd: 'Click',
      DataOfCmd: key,
      Option: 'false',
      TypeOfRemote: 'SendRemoteKey',
    },
  }));
  connection.socket.close();
}

export async function wakeTvByMac(macAddress: string): Promise<void> {
  const mac = macAddress.replace(/[^a-f\d]/gi, '');
  if (!/^[a-f\d]{12}$/i.test(mac)) throw new Error('Adresse MAC invalide pour Wake-on-LAN.');
  const address = Buffer.from(mac, 'hex');
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => address)]);
  const socket = dgram.createSocket('udp4');

  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, () => {
      socket.setBroadcast(true);
      socket.send(packet, 9, '255.255.255.255', (error) => {
        socket.close();
        if (error) reject(error);
        else resolve();
      });
    });
  });
}

async function runAdb(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('adb', args, {
    timeout: 10_000,
    maxBuffer: 256 * 1024,
  });
  return stdout;
}

async function connectFireTv(ipAddress: string): Promise<void> {
  await runAdb(['connect', `${ipAddress}:5555`]);
}

async function getFireTvPowerState(ipAddress: string): Promise<'on' | 'off'> {
  await connectFireTv(ipAddress);
  const output = await runAdb(['-s', `${ipAddress}:5555`, 'shell', 'dumpsys', 'power']);
  if (/mWakefulness=Awake|Display Power: state=ON/i.test(output)) return 'on';
  if (/mWakefulness=Asleep|Display Power: state=OFF/i.test(output)) return 'off';
  throw new Error('État d’alimentation Fire TV indéterminé; vérifiez ADB et le débogage réseau.');
}

export async function controlFireTv(
  ipAddress: string,
  macAddress: string,
  action: TvAction
): Promise<'on' | 'off' | null> {
  if (action === 'power_on' || action === 'power_off') {
    const currentState = await getFireTvPowerState(ipAddress);
    const targetState = action === 'power_on' ? 'on' : 'off';
    if (currentState !== targetState) {
      await runAdb(['-s', `${ipAddress}:5555`, 'shell', 'input', 'keyevent', 'KEYCODE_POWER']);
      if (action === 'power_on') {
        await runAdb(['-s', `${ipAddress}:5555`, 'shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
      }
    }
    return targetState;
  }

  await connectFireTv(ipAddress);
  const key = action === 'volume_up'
    ? 'KEYCODE_VOLUME_UP'
    : action === 'volume_down'
      ? 'KEYCODE_VOLUME_DOWN'
      : 'KEYCODE_VOLUME_MUTE';
  await runAdb(['-s', `${ipAddress}:5555`, 'shell', 'input', 'keyevent', key]);
  return null;
}

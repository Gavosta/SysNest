import crypto from 'crypto';
import type { DeviceCategory } from '../src/types.ts';

const TAPO_CLOUD_URL = 'https://eu-wap.tplinkcloud.com/';

type TapoCloudDevice = {
  deviceId: string;
  deviceMac?: string;
  ip?: string;
  appServerUrl: string;
  alias?: string;
  deviceName?: string;
  deviceModel?: string;
  deviceType?: string;
};

type TapoCloudResponse = {
  error_code?: number;
  msg?: string;
  error_msg?: string;
  result?: Record<string, unknown>;
};

type TapoCommandPatch = { isOn?: boolean; brightness?: number; colorTemp?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeMac(value: string): string {
  return value.replace(/[^a-f\d]/gi, '').toUpperCase();
}

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function decodeAlias(alias: string): string {
  try {
    return Buffer.from(alias, 'base64').toString('utf8');
  } catch {
    return alias;
  }
}

function isTapoCloudDevice(value: unknown): value is TapoCloudDevice {
  return isRecord(value) && typeof value.deviceId === 'string' && typeof value.appServerUrl === 'string';
}

async function postCloudRequest(url: string, payload: unknown, token?: string): Promise<TapoCloudResponse> {
  const endpoint = new URL(url);
  if (token) endpoint.searchParams.set('token', token);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`réponse HTTP ${response.status}`);

  const data: unknown = await response.json();
  if (!isRecord(data)) throw new Error('réponse TP-Link invalide');
  const errorCode = Number(data.error_code ?? 0);
  if (errorCode !== 0) {
    const message = typeof data.msg === 'string'
      ? data.msg
      : typeof data.error_msg === 'string' ? data.error_msg : '';
    throw new Error(`code ${errorCode}${message ? ` : ${message}` : ''}`);
  }
  return data as TapoCloudResponse;
}

export function buildTapoCloudCommand(category: DeviceCategory, patch: TapoCommandPatch): Record<string, unknown> {
  if (category === 'plug') {
    if (typeof patch.isOn !== 'boolean') throw new Error('commande non prise en charge pour cette prise');
    return { system: { set_relay_state: { state: patch.isOn ? 1 : 0 } } };
  }

  if (category === 'bulb') {
    if (typeof patch.colorTemp === 'number' && (patch.colorTemp < 2500 || patch.colorTemp > 6500)) {
      throw new Error('température de couleur hors plage (2500–6500 K)');
    }
    if (typeof patch.brightness === 'number' && (patch.brightness < 1 || patch.brightness > 100)) {
      throw new Error('luminosité hors plage (1–100 %)');
    }
    const state: Record<string, number> = {};
    if (typeof patch.isOn === 'boolean') state.on_off = patch.isOn ? 1 : 0;
    else if (typeof patch.brightness === 'number') state.on_off = 1;
    if (typeof patch.brightness === 'number') state.brightness = patch.brightness;
    if (typeof patch.colorTemp === 'number') state.color_temp = patch.colorTemp;
    if (Object.keys(state).length === 0) throw new Error('aucune commande d’ampoule à envoyer');
    return { 'smartlife.iot.smartbulb.lightingservice': { transition_light_state: state } };
  }

  throw new Error('type d’appareil non pris en charge par Tapo Cloud');
}

function checkDeviceResponse(responseData: unknown): void {
  let data = responseData;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data) as unknown;
    } catch {
      throw new Error('réponse de commande de l’appareil invalide');
    }
  }
  const visit = (value: unknown): number | undefined => {
    if (!isRecord(value)) return undefined;
    const code = Number(value.err_code);
    if ('err_code' in value && Number.isFinite(code) && code !== 0) return code;
    for (const nested of Object.values(value)) {
      const code = visit(nested);
      if (code !== undefined) return code;
    }
    return undefined;
  };
  const errorCode = visit(data);
  if (errorCode !== undefined) throw new Error(`l’appareil a refusé la commande (code ${errorCode})`);
}

export async function controlTapoCloudDevice(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
  patch: TapoCommandPatch;
}): Promise<void> {
  const login = await postCloudRequest(TAPO_CLOUD_URL, {
    method: 'login',
    params: {
      appType: 'Tapo_Android',
      cloudUserName: options.email,
      cloudPassword: options.password,
      terminalUUID: crypto.randomUUID(),
    },
  });
  const token = login.result?.token;
  if (typeof token !== 'string' || !token) throw new Error('jeton de session manquant');

  const devicesResponse = await postCloudRequest(TAPO_CLOUD_URL, { method: 'getDeviceList' }, token);
  const deviceList = devicesResponse.result?.deviceList;
  if (!Array.isArray(deviceList)) throw new Error('liste des appareils TP-Link invalide');

  const devices = deviceList.filter(isTapoCloudDevice);
  const targetIds = new Set([options.externalId.trim().toLocaleLowerCase()].filter(Boolean));
  const targetMacs = new Set([options.macAddress, options.externalId.replace(/^tapo-/i, '')]
    .map(normalizeMac)
    .filter((mac) => mac.length === 12));
  const device = devices.find((candidate) => {
    const candidateId = candidate.deviceId.trim().toLocaleLowerCase();
    const candidateMac = normalizeMac(candidate.deviceMac || '');
    const idIsMac = normalizeMac(candidate.deviceId);
    return targetIds.has(candidateId) ||
      targetMacs.has(candidateMac) ||
      targetMacs.has(idIsMac) ||
      Boolean(options.ipAddress && candidate.ip === options.ipAddress);
  }) ?? (() => {
    const targetName = normalizeName(options.deviceName);
    const nameMatches = targetName
      ? devices.filter((candidate) => [
          candidate.alias || '',
          candidate.alias ? decodeAlias(candidate.alias) : '',
          candidate.deviceName || '',
        ].some((name) => normalizeName(name) === targetName))
      : [];
    if (nameMatches.length === 1) return nameMatches[0];

    const targetModel = normalizeName(options.model);
    const modelMatches = targetModel
      ? devices.filter((candidate) =>
          normalizeName(candidate.deviceModel || '') === targetModel &&
          (options.category === 'bulb'
            ? candidate.deviceType?.toUpperCase().includes('BULB')
            : options.category === 'plug' && candidate.deviceType?.toUpperCase().includes('PLUG'))
        )
      : [];
    return modelMatches.length === 1 ? modelMatches[0] : undefined;
  })();
  if (!device) throw new Error('appareil absent du compte TP-Link; relancez la synchronisation Tapo');

  const command = buildTapoCloudCommand(options.category, options.patch);
  const response = await postCloudRequest(device.appServerUrl, {
    method: 'passthrough',
    params: {
      deviceId: device.deviceId,
      requestData: JSON.stringify(command),
    },
  }, token);
  const result = response.result;
  if (!result || !('responseData' in result)) throw new Error('réponse de commande TP-Link incomplète');
  checkDeviceResponse(result.responseData);
}

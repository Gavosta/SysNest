import crypto from 'crypto';
import type { DeviceCategory } from '../src/types.ts';

const DEFAULT_TAPO_CLOUD_URLS = [
  process.env.TAPO_CLOUD_URL?.trim(),
  'https://wap.tplinkcloud.com/',
  'https://use1-wap.tplinkcloud.com/',
  'https://eu-wap.tplinkcloud.com/',
  'https://aps1-wap.tplinkcloud.com/',
].filter((url, index, urls): url is string => Boolean(url) && urls.indexOf(url) === index);

let preferredCloudUrl = '';
let cachedCloudSession: {
  credKey: string;
  token: string;
  cloudUrl: string;
  devices: TapoCloudDevice[];
  expiresAt: number;
} | null = null;

export type TapoCloudDevice = {
  deviceId: string;
  deviceMac?: string;
  ip?: string;
  appServerUrl: string;
  alias?: string;
  deviceName?: string;
  deviceModel?: string;
  deviceType?: string;
  status?: number;
  fwVer?: string;
  hwVer?: string;
  familyId?: string;
  roomId?: string;
  roomName?: string;
  groupName?: string;
};

export type TapoCloudGroupInfo = {
  groupId: string;
  name: string;
  deviceIds: string[];
};

export type TapoCloudAccountSnapshot = {
  devices: TapoCloudDevice[];
  roomsByDeviceId: Record<string, string>;
  groupsByDeviceId: Record<string, string[]>;
  groups: TapoCloudGroupInfo[];
};

type TapoCloudResponse = {
  error_code?: number;
  msg?: string;
  error_msg?: string;
  result?: Record<string, unknown>;
};

export type TapoCommandPatch = {
  isOn?: boolean;
  brightness?: number;
  colorTemp?: number;
  colorHex?: string;
  hue?: number;
  saturation?: number;
};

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
  if (!alias) return '';
  try {
    const decoded = Buffer.from(alias, 'base64').toString('utf8');
    return decoded && /[\p{L}\p{N}]/u.test(decoded) ? decoded : alias;
  } catch {
    return alias;
  }
}

function isTapoCloudDevice(value: unknown): value is TapoCloudDevice {
  return isRecord(value) && typeof value.deviceId === 'string' && typeof value.appServerUrl === 'string';
}

export function hexToHsv(hex: string): { hue: number; saturation: number; brightness: number } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let hue = 0;
  if (delta > 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue = Math.round(hue * 60);
    if (hue < 0) hue += 360;
  }

  const saturation = max === 0 ? 0 : Math.round((delta / max) * 100);
  const brightness = Math.max(1, Math.round(max * 100));
  return {
    hue: Math.max(0, Math.min(360, hue)),
    saturation: Math.max(0, Math.min(100, saturation)),
    brightness,
  };
}

export function hsvToHex(hue: number, saturation: number, valuePercent = 100): string {
  const h = ((hue % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, saturation)) / 100;
  const v = Math.max(1, Math.min(100, valuePercent)) / 100;

  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;

  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  const toHex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function resolveColorHsv(patch: Pick<TapoCommandPatch, 'colorHex' | 'hue' | 'saturation'>): {
  hue: number;
  saturation: number;
  hex: string;
} | null {
  if (typeof patch.hue === 'number' && Number.isFinite(patch.hue)) {
    const hue = ((Math.round(patch.hue) % 360) + 360) % 360;
    const saturation = typeof patch.saturation === 'number' && Number.isFinite(patch.saturation)
      ? Math.max(0, Math.min(100, Math.round(patch.saturation)))
      : 100;
    return { hue, saturation, hex: hsvToHex(hue, saturation) };
  }
  if (typeof patch.colorHex === 'string' && patch.colorHex.trim()) {
    const parsed = hexToHsv(patch.colorHex);
    if (parsed) {
      return {
        hue: parsed.hue,
        saturation: parsed.saturation,
        hex: `#${patch.colorHex.trim().replace(/^#/, '').toLowerCase()}`,
      };
    }
  }
  return null;
}

async function postCloudRequest(url: string, payload: unknown, token?: string): Promise<TapoCloudResponse> {
  const endpoint = new URL(url);
  if (token) endpoint.searchParams.set('token', token);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5_000),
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

function makeCredKey(email: string, password: string): string {
  return crypto.createHash('sha256').update(`${email}\0${password}`).digest('hex');
}

function invalidateCachedCloudSession(email: string, password: string): void {
  if (cachedCloudSession && cachedCloudSession.credKey === makeCredKey(email, password)) {
    cachedCloudSession = null;
  }
}

async function loginAndFetchCloudSession(
  email: string,
  password: string,
  forceRefresh = false
): Promise<{
  token: string;
  cloudUrl: string;
  devices: TapoCloudDevice[];
  fromCache: boolean;
}> {
  const credKey = makeCredKey(email, password);
  if (!forceRefresh && cachedCloudSession && cachedCloudSession.credKey === credKey && cachedCloudSession.expiresAt > Date.now()) {
    return {
      token: cachedCloudSession.token,
      cloudUrl: cachedCloudSession.cloudUrl,
      devices: cachedCloudSession.devices,
      fromCache: true,
    };
  }

  const urls = preferredCloudUrl
    ? [preferredCloudUrl, ...DEFAULT_TAPO_CLOUD_URLS.filter((u) => u !== preferredCloudUrl)]
    : DEFAULT_TAPO_CLOUD_URLS;

  let loginError: unknown;
  for (const url of urls) {
    try {
      const login = await postCloudRequest(url, {
        method: 'login',
        params: {
          appType: 'Tapo_Android',
          cloudUserName: email,
          cloudPassword: password,
          terminalUUID: crypto.randomUUID(),
        },
      });
      const token = login.result?.token;
      if (typeof token !== 'string' || !token) throw new Error('jeton de session TP-Link manquant');

      const devicesResponse = await postCloudRequest(url, { method: 'getDeviceList' }, token);
      const deviceList = devicesResponse.result?.deviceList;
      if (!Array.isArray(deviceList)) throw new Error('liste des appareils TP-Link invalide');
      const devices = deviceList.filter(isTapoCloudDevice);
      preferredCloudUrl = url;
      cachedCloudSession = {
        credKey,
        token,
        cloudUrl: url,
        devices,
        expiresAt: Date.now() + 5 * 60_000,
      };
      return {
        token,
        cloudUrl: url,
        devices,
        fromCache: false,
      };
    } catch (error) {
      loginError = error;
    }
  }
  throw loginError instanceof Error
    ? loginError
    : new Error('connexion TP-Link Tapo indisponible');
}

export async function listTapoCloudDevices(email: string, password: string): Promise<TapoCloudDevice[]> {
  const session = await loginAndFetchCloudSession(email, password);
  return session.devices;
}

function addDeviceToRoomAndGroup(
  deviceId: string,
  roomName: string | undefined,
  groupName: string | undefined,
  roomsByDeviceId: Record<string, string>,
  groupsByDeviceId: Record<string, Set<string>>
) {
  if (!deviceId) return;
  const cleanRoom = roomName?.trim();
  const cleanGroup = groupName?.trim();
  if (cleanRoom && !roomsByDeviceId[deviceId]) {
    roomsByDeviceId[deviceId] = cleanRoom;
  }
  if (!groupsByDeviceId[deviceId]) groupsByDeviceId[deviceId] = new Set<string>();
  if (cleanRoom) groupsByDeviceId[deviceId].add(cleanRoom);
  if (cleanGroup) groupsByDeviceId[deviceId].add(cleanGroup);
}

export async function listTapoCloudWithRoomsAndGroups(email: string, password: string): Promise<TapoCloudAccountSnapshot> {
  const { token, cloudUrl, devices } = await loginAndFetchCloudSession(email, password);
  const roomsByDeviceId: Record<string, string> = {};
  const groupSetsByDeviceId: Record<string, Set<string>> = {};
  const groupsMap = new Map<string, TapoCloudGroupInfo>();

  // Extract inline room/group metadata if present on device entries
  for (const dev of devices) {
    addDeviceToRoomAndGroup(dev.deviceId, dev.roomName, dev.groupName, roomsByDeviceId, groupSetsByDeviceId);
  }

  // Best-effort query TP-Link family/room/group structures without breaking sync if unsupported
  const candidateUrls = [cloudUrl, ...devices.map((d) => d.appServerUrl)]
    .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

  for (const endpoint of candidateUrls) {
    try {
      const famRes = await postCloudRequest(endpoint, { method: 'getFamilyList', params: {} }, token);
      const familyList = Array.isArray(famRes.result?.familyList) ? famRes.result.familyList : [];
      for (const rawFamily of familyList) {
        if (!isRecord(rawFamily)) continue;
        const familyId = typeof rawFamily.familyId === 'string' ? rawFamily.familyId : '';
        const familyName = typeof rawFamily.familyName === 'string' ? decodeAlias(rawFamily.familyName) : '';
        const rooms = Array.isArray(rawFamily.rooms) ? rawFamily.rooms : [];
        for (const rawRoom of rooms) {
          if (!isRecord(rawRoom)) continue;
          const roomName = typeof rawRoom.roomName === 'string' ? decodeAlias(rawRoom.roomName) : '';
          const roomId = typeof rawRoom.roomId === 'string' ? rawRoom.roomId : roomName;
          const devIds = Array.isArray(rawRoom.deviceIds)
            ? rawRoom.deviceIds.filter((id): id is string => typeof id === 'string')
            : [];
          if (roomName && devIds.length > 0) {
            const key = `tapo-room:${roomId || roomName}`;
            const existing = groupsMap.get(key) || { groupId: roomId || roomName, name: roomName, deviceIds: [] };
            for (const devId of devIds) {
              if (!existing.deviceIds.includes(devId)) existing.deviceIds.push(devId);
              addDeviceToRoomAndGroup(devId, roomName, familyName || undefined, roomsByDeviceId, groupSetsByDeviceId);
            }
            groupsMap.set(key, existing);
          }
        }

        if (familyId && rooms.length === 0) {
          try {
            const roomRes = await postCloudRequest(endpoint, { method: 'getRoomList', params: { familyId } }, token);
            const roomList = Array.isArray(roomRes.result?.roomList) ? roomRes.result.roomList : [];
            for (const rawRoom of roomList) {
              if (!isRecord(rawRoom)) continue;
              const roomName = typeof rawRoom.roomName === 'string' ? decodeAlias(rawRoom.roomName) : '';
              const roomId = typeof rawRoom.roomId === 'string' ? rawRoom.roomId : roomName;
              const devIds = Array.isArray(rawRoom.deviceIds)
                ? rawRoom.deviceIds.filter((id): id is string => typeof id === 'string')
                : [];
              if (roomName && devIds.length > 0) {
                const key = `tapo-room:${roomId || roomName}`;
                const existing = groupsMap.get(key) || { groupId: roomId || roomName, name: roomName, deviceIds: [] };
                for (const devId of devIds) {
                  if (!existing.deviceIds.includes(devId)) existing.deviceIds.push(devId);
                  addDeviceToRoomAndGroup(devId, roomName, familyName || undefined, roomsByDeviceId, groupSetsByDeviceId);
                }
                groupsMap.set(key, existing);
              }
            }
          } catch {
            // Optional room query
          }
        }
      }
      if (groupsMap.size > 0) break;
    } catch {
      // Optional family query
    }
  }

  for (const endpoint of candidateUrls) {
    try {
      const grpRes = await postCloudRequest(endpoint, { method: 'getGroupList', params: {} }, token);
      const groupList = Array.isArray(grpRes.result?.groupList) ? grpRes.result.groupList : [];
      for (const rawGrp of groupList) {
        if (!isRecord(rawGrp)) continue;
        const groupName = typeof rawGrp.groupName === 'string' ? decodeAlias(rawGrp.groupName) : '';
        const groupId = typeof rawGrp.groupId === 'string' ? rawGrp.groupId : groupName;
        const devIds = Array.isArray(rawGrp.deviceIds)
          ? rawGrp.deviceIds.filter((id): id is string => typeof id === 'string')
          : Array.isArray(rawGrp.deviceList)
            ? rawGrp.deviceList.map((d) => (isRecord(d) && typeof d.deviceId === 'string' ? d.deviceId : '')).filter(Boolean)
            : [];
        if (groupName) {
          const key = `tapo-group:${groupId || groupName}`;
          const existing = groupsMap.get(key) || { groupId: groupId || groupName, name: groupName, deviceIds: [] };
          for (const devId of devIds) {
            if (!existing.deviceIds.includes(devId)) existing.deviceIds.push(devId);
            addDeviceToRoomAndGroup(devId, undefined, groupName, roomsByDeviceId, groupSetsByDeviceId);
          }
          groupsMap.set(key, existing);
        }
      }
      if (groupList.length > 0) break;
    } catch {
      // Optional group query
    }
  }

  const groupsByDeviceId: Record<string, string[]> = {};
  for (const [devId, set] of Object.entries(groupSetsByDeviceId)) {
    groupsByDeviceId[devId] = Array.from(set);
  }

  return {
    devices,
    roomsByDeviceId,
    groupsByDeviceId,
    groups: Array.from(groupsMap.values()),
  };
}

function isTapoProtocolDevice(modelOrType?: string): boolean {
  const value = (modelOrType || '').trim().toUpperCase();
  if (!value) return false;
  if (value.includes('SMART.TAPO')) return true;
  if (value.includes('IOT.SMART')) return false;
  if (/^(HS|KP|KL|LB|EP|KS|KT)\d{2,3}/.test(value)) return false;
  return /^(TAPO|P\d{3}|L\d{3}|S[25]\d\d|TP\d{2}|H\d{3})/.test(value) || value.includes('TAPO');
}

export function buildTapoCloudCommand(
  category: DeviceCategory,
  patch: TapoCommandPatch,
  modelOrType?: string
): Record<string, unknown> {
  const color = resolveColorHsv(patch);

  if (isTapoProtocolDevice(modelOrType)) {
    if (category !== 'plug' && category !== 'bulb') {
      throw new Error('type d’appareil non pris en charge par Tapo Cloud');
    }
    if (typeof patch.colorTemp === 'number' && (patch.colorTemp < 2200 || patch.colorTemp > 6500)) {
      throw new Error('température de couleur hors plage (2200–6500 K)');
    }
    if (typeof patch.brightness === 'number' && (patch.brightness < 1 || patch.brightness > 100)) {
      throw new Error('luminosité hors plage (1–100 %)');
    }
    const params: Record<string, boolean | number> = {};
    if (typeof patch.isOn === 'boolean') params.device_on = patch.isOn;
    else if (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || color) params.device_on = true;

    if (category === 'bulb' && typeof patch.brightness === 'number') params.brightness = patch.brightness;
    if (category === 'bulb' && color) {
      params.hue = color.hue;
      params.saturation = color.saturation;
      params.color_temp = 0;
    } else if (category === 'bulb' && typeof patch.colorTemp === 'number') {
      params.color_temp = Math.max(2500, Math.min(6500, Math.round(patch.colorTemp)));
    }
    if (Object.keys(params).length === 0) throw new Error('aucune commande Tapo à envoyer');
    return { method: 'set_device_info', params };
  }

  if (category === 'plug') {
    if (typeof patch.isOn !== 'boolean') throw new Error('commande non prise en charge pour cette prise');
    return { system: { set_relay_state: { state: patch.isOn ? 1 : 0 } } };
  }

  if (category === 'bulb') {
    if (typeof patch.colorTemp === 'number' && (patch.colorTemp < 2200 || patch.colorTemp > 6500)) {
      throw new Error('température de couleur hors plage (2200–6500 K)');
    }
    if (typeof patch.brightness === 'number' && (patch.brightness < 1 || patch.brightness > 100)) {
      throw new Error('luminosité hors plage (1–100 %)');
    }
    const state: Record<string, number> = {};
    if (typeof patch.isOn === 'boolean') state.on_off = patch.isOn ? 1 : 0;
    else if (typeof patch.brightness === 'number' || typeof patch.colorTemp === 'number' || color) state.on_off = 1;

    if (typeof patch.brightness === 'number') state.brightness = patch.brightness;
    if (color) {
      state.hue = color.hue;
      state.saturation = color.saturation;
      state.color_temp = 0;
    } else if (typeof patch.colorTemp === 'number') {
      state.color_temp = Math.max(2500, Math.min(6500, Math.round(patch.colorTemp)));
    }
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
    if ('err_code' in value) {
      const code = Number(value.err_code);
      if (Number.isFinite(code) && code !== 0) return code;
    }
    if ('error_code' in value) {
      const code = Number(value.error_code);
      if (Number.isFinite(code) && code !== 0) return code;
    }
    for (const nested of Object.values(value)) {
      const code = visit(nested);
      if (code !== undefined) return code;
    }
    return undefined;
  };
  const errorCode = visit(data);
  if (errorCode !== undefined) throw new Error(`l’appareil a refusé la commande (code ${errorCode})`);
}

function findMatchingCloudDevice(
  devices: TapoCloudDevice[],
  options: {
    externalId: string;
    macAddress: string;
    ipAddress: string;
    deviceName: string;
    model: string;
    category: DeviceCategory;
  }
): TapoCloudDevice | undefined {
  const targetIds = new Set([options.externalId.trim().toLocaleLowerCase()].filter(Boolean));
  const targetMacs = new Set([options.macAddress, options.externalId.replace(/^tapo-/i, '')]
    .map(normalizeMac)
    .filter((mac) => mac.length === 12));
  return devices.find((candidate) => {
    const candidateId = candidate.deviceId.trim().toLocaleLowerCase();
    const candidateMac = normalizeMac(candidate.deviceMac || '');
    const idIsMac = normalizeMac(candidate.deviceId);
    return targetIds.has(candidateId) ||
      targetMacs.has(candidateMac) ||
      targetMacs.has(idIsMac) ||
      Boolean(options.ipAddress && candidate.ip === options.ipAddress);
  }) ?? (() => {
    const stripModel = (value: string) =>
      value
        .replace(/\s*[-–—]\s*(?:tapo|tp-?link|kasa|alexa|smart\s*home)\b.*$/iu, '')
        .replace(/\s*\((?:tapo|tp-?link|kasa)[^)]*\)\s*$/iu, '')
        .trim();
    const targetName = normalizeName(options.deviceName);
    const strippedTargetName = normalizeName(stripModel(options.deviceName));
    const nameMatches = targetName
      ? devices.filter((candidate) => [
          candidate.alias || '',
          candidate.alias ? decodeAlias(candidate.alias) : '',
          candidate.deviceName || '',
        ].some((name) => {
          const norm = normalizeName(name);
          const strippedNorm = normalizeName(stripModel(name));
          return (
            norm === targetName ||
            (strippedTargetName && (norm === strippedTargetName || strippedNorm === strippedTargetName))
          );
        }))
      : [];
    if (nameMatches.length === 1) return nameMatches[0];

    const targetModel = normalizeName(options.model);
    const modelMatches = targetModel
      ? devices.filter((candidate) =>
          normalizeName(candidate.deviceModel || '') === targetModel &&
          (options.category === 'bulb'
            ? candidate.deviceType?.toUpperCase().includes('BULB')
            : options.category === 'plug'
              ? candidate.deviceType?.toUpperCase().includes('PLUG')
              : options.category === 'camera' && candidate.deviceType?.toUpperCase().includes('CAM'))
        )
      : [];
    return modelMatches.length === 1 ? modelMatches[0] : undefined;
  })();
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
}): Promise<{ deviceId: string; ip?: string; model?: string; mac?: string }> {
  let session = await loginAndFetchCloudSession(options.email, options.password);
  let device = findMatchingCloudDevice(session.devices, options);
  if (!device && session.fromCache) {
    session = await loginAndFetchCloudSession(options.email, options.password, true);
    device = findMatchingCloudDevice(session.devices, options);
  }
  if (!device) throw new Error('appareil absent du compte TP-Link; relancez la synchronisation Tapo');

  const postPassthroughTo = async (url: string, targetDeviceId: string, command: Record<string, unknown>, token: string) => {
    const response = await postCloudRequest(url, {
      method: 'passthrough',
      params: {
        deviceId: targetDeviceId,
        requestData: JSON.stringify(command),
      },
    }, token);
    const result = response.result;
    if (!result || !('responseData' in result)) throw new Error('réponse de commande TP-Link incomplète');
    checkDeviceResponse(result.responseData);
  };

  const sendPassthrough = async (command: Record<string, unknown>) => {
    try {
      await postPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isTokenError = /(-20651|-20652|token)/i.test(msg);
      const isOfflineError = /(-20571|device is offline)/i.test(msg);

      if (isTokenError || (isOfflineError && session.fromCache)) {
        invalidateCachedCloudSession(options.email, options.password);
        session = await loginAndFetchCloudSession(options.email, options.password, true);
        device = findMatchingCloudDevice(session.devices, options) ?? device;
        try {
          await postPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
          return;
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : '';
          if (/(-20571|device is offline)/i.test(retryMsg) && device!.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
            await postPassthroughTo(session.cloudUrl, device!.deviceId, command, session.token);
            return;
          }
          throw retryErr;
        }
      }

      if (isOfflineError && device!.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
        await postPassthroughTo(session.cloudUrl, device!.deviceId, command, session.token);
        return;
      }

      throw err;
    }
  };

  const detectedHint = device.deviceType || device.deviceModel || options.model;
  const preferTapo = isTapoProtocolDevice(detectedHint);
  const primaryPatch = options.patch;

  try {
    await sendPassthrough(buildTapoCloudCommand(options.category, primaryPatch, preferTapo ? (detectedHint || 'SMART.TAPO') : ''));
  } catch (primaryErr) {
    const message = primaryErr instanceof Error ? primaryErr.message : '';
    const hasColor = Boolean(resolveColorHsv(primaryPatch));
    // If color/colorTemp wasn't supported by a white/dimmable bulb, retry without color when power/brightness exists
    if (
      options.category === 'bulb' &&
      (typeof primaryPatch.colorTemp === 'number' || hasColor) &&
      (typeof primaryPatch.isOn === 'boolean' || typeof primaryPatch.brightness === 'number') &&
      /(-1008|-1003|code -1)/i.test(message)
    ) {
      const reducedPatch: TapoCommandPatch = {
        isOn: primaryPatch.isOn,
        brightness: primaryPatch.brightness,
      };
      await sendPassthrough(buildTapoCloudCommand(options.category, reducedPatch, preferTapo ? (detectedHint || 'SMART.TAPO') : ''));
    } else if (/(-1003|-1002|module not support|malformed|invalide)/i.test(message) || (preferTapo && /code -1\b/i.test(message))) {
      // Fallback between Tapo RPC and Kasa format in case deviceModel/deviceType was ambiguous
      await sendPassthrough(buildTapoCloudCommand(options.category, primaryPatch, preferTapo ? 'IOT.SMARTPLUGSWITCH' : 'SMART.TAPO'));
    } else {
      throw primaryErr;
    }
  }

  return {
    deviceId: device.deviceId,
    ip: device.ip,
    model: device.deviceModel || device.deviceName,
    mac: device.deviceMac,
  };
}

export async function controlTapoCloudCameraPrivacy(options: {
  email: string;
  password: string;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
  privacyMode: boolean;
}): Promise<{ deviceId: string; ip?: string }> {
  let session = await loginAndFetchCloudSession(options.email, options.password);
  let device = findMatchingCloudDevice(session.devices, { ...options, category: 'camera' });
  if (!device && session.fromCache) {
    session = await loginAndFetchCloudSession(options.email, options.password, true);
    device = findMatchingCloudDevice(session.devices, { ...options, category: 'camera' });
  }
  if (!device) throw new Error('caméra absente du compte TP-Link; relancez la synchronisation Tapo');

  const enabledStr = options.privacyMode ? 'on' : 'off';
  const postCamPassthroughTo = async (url: string, targetDeviceId: string, command: Record<string, unknown>, token: string) => {
    const response = await postCloudRequest(url, {
      method: 'passthrough',
      params: {
        deviceId: targetDeviceId,
        requestData: JSON.stringify(command),
      },
    }, token);
    const result = response.result;
    if (!result || !('responseData' in result)) throw new Error('réponse de commande caméra TP-Link incomplète');
    checkDeviceResponse(result.responseData);
  };

  const sendPassthrough = async (command: Record<string, unknown>) => {
    try {
      await postCamPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isTokenError = /(-20651|-20652|token)/i.test(msg);
      const isOfflineError = /(-20571|device is offline)/i.test(msg);

      if (isTokenError || (isOfflineError && session.fromCache)) {
        invalidateCachedCloudSession(options.email, options.password);
        session = await loginAndFetchCloudSession(options.email, options.password, true);
        device = findMatchingCloudDevice(session.devices, { ...options, category: 'camera' }) ?? device;
        try {
          await postCamPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
          return;
        } catch (retryErr) {
          const retryMsg = retryErr instanceof Error ? retryErr.message : '';
          if (/(-20571|device is offline)/i.test(retryMsg) && device!.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
            await postCamPassthroughTo(session.cloudUrl, device!.deviceId, command, session.token);
            return;
          }
          throw retryErr;
        }
      }

      if (isOfflineError && device!.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
        await postCamPassthroughTo(session.cloudUrl, device!.deviceId, command, session.token);
        return;
      }

      throw err;
    }
  };

  try {
    await sendPassthrough({
      method: 'set',
      lens_mask: { lens_mask_info: { enabled: enabledStr } },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/(-20571|offline|délai|timeout)/i.test(msg)) {
      throw err;
    }
    await sendPassthrough({
      method: 'setLensMaskConfig',
      params: { lens_mask: { enabled: enabledStr } },
    });
  }

  return { deviceId: device.deviceId, ip: device.ip };
}

export function invalidateTapoCloudCache(): void {
  cachedCloudSession = null;
}

export async function renameTapoCloudDevice(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
  newName: string;
}): Promise<{ synced: boolean; deviceId?: string; detail: string }> {
  const cleanName = options.newName.trim().slice(0, 64);
  if (!cleanName) {
    return { synced: false, detail: 'Nom vide.' };
  }

  let session = await loginAndFetchCloudSession(options.email, options.password);
  let device = findMatchingCloudDevice(session.devices, options);
  if (!device && session.fromCache) {
    session = await loginAndFetchCloudSession(options.email, options.password, true);
    device = findMatchingCloudDevice(session.devices, options);
  }
  if (!device) {
    return {
      synced: false,
      detail: 'Appareil absent du compte TP-Link Tapo (renommé localement uniquement).',
    };
  }

  const postPassthroughTo = async (url: string, targetDeviceId: string, command: Record<string, unknown>, token: string) => {
    const response = await postCloudRequest(url, {
      method: 'passthrough',
      params: {
        deviceId: targetDeviceId,
        requestData: JSON.stringify(command),
      },
    }, token);
    const result = response.result;
    if (!result || !('responseData' in result)) throw new Error('réponse TP-Link incomplète');
    checkDeviceResponse(result.responseData);
  };

  const sendPassthrough = async (command: Record<string, unknown>) => {
    try {
      await postPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isTokenError = /(-20651|-20652|token)/i.test(msg);
      const isOfflineError = /(-20571|device is offline)/i.test(msg);
      if (isTokenError || (isOfflineError && session.fromCache)) {
        invalidateCachedCloudSession(options.email, options.password);
        session = await loginAndFetchCloudSession(options.email, options.password, true);
        device = findMatchingCloudDevice(session.devices, options) ?? device;
        await postPassthroughTo(device!.appServerUrl, device!.deviceId, command, session.token);
        return;
      }
      if (isOfflineError && device!.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
        await postPassthroughTo(session.cloudUrl, device!.deviceId, command, session.token);
        return;
      }
      throw err;
    }
  };

  const detectedHint = device.deviceType || device.deviceModel || options.model;
  const preferTapo = isTapoProtocolDevice(detectedHint) || options.category === 'camera';
  const tapoPayload: Record<string, unknown> = options.category === 'camera'
    ? { method: 'setDeviceAlias', params: { system: { sys: { dev_alias: cleanName } } } }
    : {
        method: 'set_device_info',
        params: { nickname: Buffer.from(cleanName, 'utf8').toString('base64') },
      };
  const kasaPayload: Record<string, unknown> = {
    system: { set_dev_alias: { alias: cleanName } },
  };

  try {
    await sendPassthrough(preferTapo ? tapoPayload : kasaPayload);
  } catch (primaryErr) {
    const msg = primaryErr instanceof Error ? primaryErr.message : '';
    if (/(-1003|-1002|module not support|malformed|invalide|code -1\b)/i.test(msg)) {
      await sendPassthrough(preferTapo ? kasaPayload : tapoPayload);
    } else {
      return {
        synced: false,
        deviceId: device.deviceId,
        detail: `Tapo Cloud : renommage refusé (${msg || 'erreur inconnue'}).`,
      };
    }
  }

  invalidateCachedCloudSession(options.email, options.password);
  return {
    synced: true,
    deviceId: device.deviceId,
    detail: 'Renommé sur TP-Link Tapo Cloud.',
  };
}

export async function trySyncTapoCloudGroup(options: {
  email: string;
  password: string;
  action: 'create' | 'update' | 'delete';
  groupId?: string;
  name: string;
  deviceIds: string[];
}): Promise<{ synced: boolean; externalId?: string; detail: string }> {
  const cleanName = options.name.trim().slice(0, 60);
  if (!cleanName && options.action !== 'delete') {
    return { synced: false, detail: 'Nom de groupe invalide.' };
  }

  try {
    const { token, cloudUrl, devices } = await loginAndFetchCloudSession(options.email, options.password);
    const candidateUrls = [cloudUrl, ...devices.map((d) => d.appServerUrl)]
      .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

    const methodCandidates: Array<{ method: string; params: Record<string, unknown> }> =
      options.action === 'create'
        ? [
            {
              method: 'addGroup',
              params: {
                groupName: Buffer.from(cleanName, 'utf8').toString('base64'),
                deviceIds: options.deviceIds,
              },
            },
            {
              method: 'createGroup',
              params: {
                groupName: cleanName,
                deviceIds: options.deviceIds,
              },
            },
          ]
        : options.action === 'update'
          ? [
              {
                method: 'modifyGroup',
                params: {
                  groupId: options.groupId || '',
                  groupName: Buffer.from(cleanName, 'utf8').toString('base64'),
                  deviceIds: options.deviceIds,
                },
              },
              {
                method: 'setGroup',
                params: {
                  groupId: options.groupId || '',
                  groupName: cleanName,
                  deviceIds: options.deviceIds,
                },
              },
            ]
          : [
              {
                method: 'deleteGroup',
                params: { groupId: options.groupId || '' },
              },
              {
                method: 'removeGroup',
                params: { groupId: options.groupId || '' },
              },
            ];

    let lastErr = '';
    for (const endpoint of candidateUrls.slice(0, 2)) {
      for (const candidate of methodCandidates) {
        if (options.action !== 'create' && !options.groupId) continue;
        try {
          const res = await postCloudRequest(endpoint, candidate, token);
          const returnedId =
            typeof res.result?.groupId === 'string' && res.result.groupId.trim()
              ? res.result.groupId.trim()
              : options.groupId;
          return {
            synced: true,
            externalId: returnedId,
            detail:
              options.action === 'delete'
                ? 'Groupe supprimé sur TP-Link Tapo Cloud.'
                : 'Groupe synchronisé avec TP-Link Tapo Cloud.',
          };
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
    }

    return {
      synced: false,
      detail: lastErr
        ? `Tapo Cloud : gestion des groupes non prise en charge hors app Tapo (${lastErr}).`
        : 'Tapo Cloud : groupe enregistré localement (gestion distante non exposée par TP-Link).',
    };
  } catch (err) {
    return {
      synced: false,
      detail: `Tapo Cloud : ${err instanceof Error ? err.message : 'synchronisation indisponible'}.`,
    };
  }
}

export interface TapoSmartActionSyncOutcome {
  synced: boolean;
  status: 'synced' | 'unsupported' | 'error' | 'not_connected';
  externalId?: string;
  detail: string;
}

export interface TapoCloudSmartActionRecord {
  externalId: string;
  name: string;
  kind: 'shortcut' | 'automation';
  enabled: boolean;
}

export async function listTapoCloudSmartActions(
  email: string,
  password: string
): Promise<{ supported: boolean; items: TapoCloudSmartActionRecord[]; detail: string }> {
  if (!email.trim() || !password) {
    return { supported: false, items: [], detail: 'Compte Tapo / TP-Link non configuré.' };
  }
  try {
    const { token, cloudUrl, devices } = await loginAndFetchCloudSession(email, password);
    const candidateUrls = [cloudUrl, ...devices.map((d) => d.appServerUrl)]
      .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);
    const methods = [
      { method: 'getSmartActionList', params: {} },
      { method: 'getRuleList', params: {} },
      { method: 'getAutomationList', params: {} },
    ];
    let lastErr = '';
    for (const endpoint of candidateUrls.slice(0, 2)) {
      for (const reqBody of methods) {
        try {
          const res = await postCloudRequest(endpoint, reqBody, token);
          const list =
            (Array.isArray(res.result?.smartActionList) ? res.result.smartActionList : null) ||
            (Array.isArray(res.result?.ruleList) ? res.result.ruleList : null) ||
            (Array.isArray(res.result?.automationList) ? res.result.automationList : null) ||
            [];
          const items: TapoCloudSmartActionRecord[] = [];
          for (const entry of list) {
            if (!isRecord(entry)) continue;
            const externalId = String(entry.id || entry.ruleId || entry.actionId || '').trim();
            const rawName = String(entry.name || entry.alias || '').trim();
            if (!externalId || !rawName) continue;
            const kind = String(entry.type || '').toLowerCase().includes('short') ? 'shortcut' : 'automation';
            items.push({
              externalId,
              name: decodeAlias(rawName),
              kind,
              enabled: entry.enable !== false && entry.enabled !== false,
            });
          }
          return {
            supported: true,
            items,
            detail: `${items.length} action(s) intelligente(s) lue(s) depuis Tapo Cloud.`,
          };
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
    }
    return {
      supported: false,
      items: [],
      detail: lastErr
        ? `TP-Link Cloud n’expose pas la liste des raccourcis/automatisations (${lastErr}).`
        : 'TP-Link Cloud n’expose pas la liste des raccourcis/automatisations.',
    };
  } catch (err) {
    return {
      supported: false,
      items: [],
      detail: `Tapo Cloud : ${err instanceof Error ? err.message : 'synchronisation indisponible'}.`,
    };
  }
}

export async function trySyncTapoCloudSmartAction(options: {
  email: string;
  password: string;
  action: 'create' | 'update' | 'delete' | 'toggle';
  externalId?: string;
  name: string;
  kind: 'shortcut' | 'automation';
  enabled: boolean;
  triggers?: unknown[];
  actions?: unknown[];
}): Promise<TapoSmartActionSyncOutcome> {
  if (!options.email.trim() || !options.password) {
    return {
      synced: false,
      status: 'not_connected',
      detail: 'Compte Tapo / TP-Link non connecté.',
    };
  }
  const cleanName = options.name.trim().slice(0, 64);
  try {
    const { token, cloudUrl, devices } = await loginAndFetchCloudSession(options.email, options.password);
    const candidateUrls = [cloudUrl, ...devices.map((d) => d.appServerUrl)]
      .filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

    const encodedName = Buffer.from(cleanName, 'utf8').toString('base64');
    const ruleType = options.kind === 'shortcut' ? 'shortcut' : 'automation';

    const methodCandidates: Array<{ method: string; params: Record<string, unknown> }> =
      options.action === 'create'
        ? [
            {
              method: 'addSmartAction',
              params: {
                name: encodedName,
                type: ruleType,
                enable: options.enabled,
                triggers: options.triggers || [],
                actions: options.actions || [],
              },
            },
            {
              method: 'createSmartAction',
              params: {
                name: cleanName,
                type: ruleType,
                enabled: options.enabled,
              },
            },
          ]
        : options.action === 'update' || options.action === 'toggle'
          ? [
              {
                method: 'modifySmartAction',
                params: {
                  id: options.externalId || '',
                  name: encodedName,
                  type: ruleType,
                  enable: options.enabled,
                },
              },
              {
                method: 'enableSmartAction',
                params: {
                  id: options.externalId || '',
                  enable: options.enabled,
                },
              },
            ]
          : [
              {
                method: 'deleteSmartAction',
                params: { id: options.externalId || '' },
              },
            ];

    let lastErr = '';
    for (const endpoint of candidateUrls.slice(0, 2)) {
      for (const candidate of methodCandidates) {
        if (options.action !== 'create' && !options.externalId) continue;
        try {
          const res = await postCloudRequest(endpoint, candidate, token);
          const returnedId =
            typeof res.result?.id === 'string' && res.result.id.trim()
              ? res.result.id.trim()
              : typeof res.result?.actionId === 'string' && res.result.actionId.trim()
                ? res.result.actionId.trim()
                : options.externalId;
          return {
            synced: true,
            status: 'synced',
            externalId: returnedId,
            detail:
              options.action === 'delete'
                ? 'Supprimé sur TP-Link Tapo Cloud.'
                : 'Synchronisé avec TP-Link Tapo Cloud.',
          };
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
    }

    return {
      synced: false,
      status: 'unsupported',
      detail: lastErr
        ? `Exécuté en direct sur vos appareils Tapo/TP-Link ; la création directe dans l’app Tapo n’est pas exposée par l’API TP-Link (${lastErr}).`
        : 'Exécuté en direct sur vos appareils Tapo/TP-Link ; la création directe dans l’app Tapo n’est pas exposée par l’API TP-Link.',
    };
  } catch (err) {
    return {
      synced: false,
      status: 'error',
      detail: `Tapo Cloud : ${err instanceof Error ? err.message : 'synchronisation indisponible'}.`,
    };
  }
}

export interface TapoFirmwareProbeResult {
  supported: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseDate: string;
  releaseNote: string;
  canInstall: boolean;
  detail: string;
  model?: string;
}

export interface TapoFirmwareProgressResult {
  status: 'idle' | 'downloading' | 'upgrading' | 'complete' | 'error';
  progressPercent: number | null;
  detail: string;
}

function parsePassthroughResult(responseData: unknown): Record<string, unknown> {
  let data = responseData;
  if (typeof data === 'string') {
    data = JSON.parse(data) as unknown;
  }
  if (!isRecord(data)) return {};
  return data;
}

function extractResultPayload(parsed: Record<string, unknown>): Record<string, unknown> {
  return isRecord(parsed.result) ? parsed.result : parsed;
}

function normalizeVersionText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 80);
}

function versionsDifferForUpgrade(currentVer: string, latestVer: string): boolean {
  const cur = currentVer.trim().replace(/^v/i, '');
  const lat = latestVer.trim().replace(/^v/i, '');
  if (!lat) return false;
  if (!cur) return true;
  if (cur.toLowerCase() === lat.toLowerCase()) return false;
  const curBase = cur.split(/\s+/)[0];
  const latBase = lat.split(/\s+/)[0];
  return curBase.toLowerCase() !== latBase.toLowerCase();
}

async function sendCloudDeviceRpc(
  options: {
    email: string;
    password: string;
    category: DeviceCategory;
    externalId: string;
    macAddress: string;
    ipAddress: string;
    deviceName: string;
    model: string;
  },
  command: Record<string, unknown>
): Promise<{ device: TapoCloudDevice; data: Record<string, unknown> }> {
  let session = await loginAndFetchCloudSession(options.email, options.password);
  let device = findMatchingCloudDevice(session.devices, options);
  if (!device && session.fromCache) {
    session = await loginAndFetchCloudSession(options.email, options.password, true);
    device = findMatchingCloudDevice(session.devices, options);
  }
  if (!device) {
    throw new Error('Appareil absent du compte TP-Link Tapo.');
  }

  const execute = async (url: string, targetDeviceId: string, token: string) => {
    const response = await postCloudRequest(
      url,
      {
        method: 'passthrough',
        params: {
          deviceId: targetDeviceId,
          requestData: JSON.stringify(command),
        },
      },
      token
    );
    const result = response.result;
    if (!result || !('responseData' in result)) {
      throw new Error('Réponse TP-Link incomplète.');
    }
    checkDeviceResponse(result.responseData);
    return parsePassthroughResult(result.responseData);
  };

  try {
    const data = await execute(device.appServerUrl, device.deviceId, session.token);
    return { device, data };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    const isTokenError = /(-20651|-20652|token)/i.test(msg);
    const isOfflineError = /(-20571|device is offline)/i.test(msg);
    if (isTokenError || (isOfflineError && session.fromCache)) {
      invalidateCachedCloudSession(options.email, options.password);
      session = await loginAndFetchCloudSession(options.email, options.password, true);
      device = findMatchingCloudDevice(session.devices, options) ?? device;
      const data = await execute(device.appServerUrl, device.deviceId, session.token);
      return { device, data };
    }
    if (isOfflineError && device.appServerUrl.replace(/\/+$/, '') !== session.cloudUrl.replace(/\/+$/, '')) {
      const data = await execute(session.cloudUrl, device.deviceId, session.token);
      return { device, data };
    }
    throw err;
  }
}

export async function checkTapoCloudFirmware(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
}): Promise<TapoFirmwareProbeResult> {
  const session = await loginAndFetchCloudSession(options.email, options.password);
  let device = findMatchingCloudDevice(session.devices, options);
  if (!device && session.fromCache) {
    const refreshed = await loginAndFetchCloudSession(options.email, options.password, true);
    device = findMatchingCloudDevice(refreshed.devices, options);
  }
  if (!device) {
    throw new Error('Appareil absent du compte TP-Link Tapo.');
  }

  let currentVersion = normalizeVersionText(device.fwVer);
  const detectedHint = device.deviceType || device.deviceModel || options.model;
  const isCamera = options.category === 'camera' || String(device.deviceType || '').toUpperCase().includes('CAM');
  const preferTapo = isTapoProtocolDevice(detectedHint);

  if (isCamera) {
    try {
      const infoResp = await sendCloudDeviceRpc(options, {
        method: 'get',
        device_info: { name: ['basic_info'] },
      });
      const resObj = extractResultPayload(infoResp.data);
      const devInfo = isRecord(resObj.device_info) ? resObj.device_info : {};
      const basic = isRecord(devInfo.basic_info) ? devInfo.basic_info : {};
      const swVer = normalizeVersionText(basic.sw_version || basic.fw_ver);
      if (swVer) currentVersion = swVer;
    } catch {
      // Keep fwVer from cloud list
    }

    const cameraChecks: Record<string, unknown>[] = [
      { method: 'get', cloud_config: { name: ['check_fw_version', 'upgrade_info'] } },
      { method: 'getFirmwareUpdateStatus', params: { firmware: {} } },
    ];
    for (const cmd of cameraChecks) {
      try {
        const fwResp = await sendCloudDeviceRpc(options, cmd);
        const resObj = extractResultPayload(fwResp.data);
        const cloudCfg = isRecord(resObj.cloud_config) ? resObj.cloud_config : {};
        const upgradeInfo = isRecord(cloudCfg.upgrade_info)
          ? cloudCfg.upgrade_info
          : isRecord(resObj.firmware)
            ? resObj.firmware
            : resObj;
        const latestVersion = normalizeVersionText(
          upgradeInfo.version || upgradeInfo.fw_ver || upgradeInfo.latest_version || upgradeInfo.new_version
        );
        const releaseNote = typeof upgradeInfo.release_log === 'string'
          ? upgradeInfo.release_log.trim().slice(0, 600)
          : typeof upgradeInfo.release_note === 'string'
            ? upgradeInfo.release_note.trim().slice(0, 600)
            : '';
        const releaseDate = normalizeVersionText(upgradeInfo.release_date);
        const flagNeed = upgradeInfo.need_to_upgrade === true || upgradeInfo.need_to_upgrade === 1 || upgradeInfo.has_new_version === true;
        const updateAvailable = flagNeed || versionsDifferForUpgrade(currentVersion, latestVersion);
        return {
          supported: true,
          currentVersion,
          latestVersion: latestVersion || currentVersion,
          updateAvailable,
          releaseDate,
          releaseNote,
          canInstall: updateAvailable,
          model: device.deviceModel || device.deviceName,
          detail: updateAvailable
            ? `Nouveau firmware caméra disponible (${latestVersion || 'nouvelle version'}).`
            : 'Firmware caméra à jour.',
        };
      } catch {
        // Try next camera RPC format
      }
    }

    return {
      supported: false,
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      releaseDate: '',
      releaseNote: '',
      canInstall: false,
      model: device.deviceModel || device.deviceName,
      detail: currentVersion
        ? `Version actuelle lue (${currentVersion}). Vérification de mise à jour non exposée par cette caméra.`
        : 'Vérification de mise à jour non exposée par cette caméra Tapo.',
    };
  }

  if (preferTapo) {
    if (!currentVersion) {
      try {
        const infoResp = await sendCloudDeviceRpc(options, { method: 'get_device_info' });
        const infoRes = extractResultPayload(infoResp.data);
        currentVersion = normalizeVersionText(infoRes.fw_ver);
      } catch {
        // Keep empty if unavailable
      }
    }

    const fwResp = await sendCloudDeviceRpc(options, { method: 'get_latest_fw' });
    const fwRes = extractResultPayload(fwResp.data);
    const latestVersion = normalizeVersionText(fwRes.fw_ver);
    const releaseDate = normalizeVersionText(fwRes.release_date);
    const releaseNote = typeof fwRes.release_note === 'string'
      ? fwRes.release_note.trim().slice(0, 600)
      : '';
    const needFlag = fwRes.need_to_upgrade === true || fwRes.need_to_upgrade === 1;
    const updateAvailable = needFlag || versionsDifferForUpgrade(currentVersion, latestVersion);

    return {
      supported: true,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      updateAvailable,
      releaseDate,
      releaseNote,
      canInstall: updateAvailable,
      model: device.deviceModel || device.deviceName,
      detail: updateAvailable
        ? `Mise à jour disponible (${currentVersion || '?'} → ${latestVersion}).`
        : 'Firmware à jour.',
    };
  }

  if (!currentVersion) {
    try {
      const sysResp = await sendCloudDeviceRpc(options, { system: { get_sysinfo: {} } });
      const sys = isRecord(sysResp.data.system) ? sysResp.data.system : {};
      const info = isRecord(sys.get_sysinfo) ? sys.get_sysinfo : {};
      currentVersion = normalizeVersionText(info.sw_ver);
    } catch {
      // Ignore optional sysinfo error
    }
  }

  return {
    supported: false,
    currentVersion,
    latestVersion: currentVersion,
    updateAvailable: false,
    releaseDate: '',
    releaseNote: '',
    canInstall: false,
    model: device.deviceModel || device.deviceName,
    detail: currentVersion
      ? `Version actuelle : ${currentVersion}. Les mises à jour TP-Link Kasa s’installent depuis l’application Kasa/Tapo.`
      : 'Les mises à jour TP-Link Kasa s’installent depuis l’application Kasa/Tapo.',
  };
}

export async function installTapoCloudFirmware(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
}): Promise<{ ok: boolean; detail: string }> {
  const isCamera = options.category === 'camera';
  if (isCamera) {
    const candidates: Record<string, unknown>[] = [
      { method: 'do', cloud_config: { firmware_download: {} } },
      { method: 'startFirmwareUpgrade', params: { cloud_config: {} } },
    ];
    let lastErr: unknown;
    for (const cmd of candidates) {
      try {
        await sendCloudDeviceRpc(options, cmd);
        return {
          ok: true,
          detail: 'Installation du firmware lancée sur la caméra Tapo. Elle redémarrera automatiquement.',
        };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error
      ? lastErr
      : new Error('Impossible de déclencher la mise à jour de la caméra Tapo.');
  }

  await sendCloudDeviceRpc(options, { method: 'fw_download' });
  return {
    ok: true,
    detail: 'Téléchargement et installation du firmware lancés via Tapo Cloud.',
  };
}

export async function getTapoCloudFirmwareProgress(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
}): Promise<TapoFirmwareProgressResult> {
  if (options.category === 'camera') {
    const resp = await sendCloudDeviceRpc(options, {
      method: 'get',
      cloud_config: { name: ['upgrade_status'] },
    });
    const resObj = extractResultPayload(resp.data);
    const cloudCfg = isRecord(resObj.cloud_config) ? resObj.cloud_config : {};
    const st = isRecord(cloudCfg.upgrade_status) ? cloudCfg.upgrade_status : resObj;
    const rawProgress = Number(st.download_progress ?? st.progress ?? NaN);
    const progressPercent = Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress)))
      : null;
    const rawStatus = String(st.status ?? st.state ?? '').toLowerCase();
    if (/fail|error/.test(rawStatus)) {
      return { status: 'error', progressPercent, detail: 'Échec de la mise à jour caméra.' };
    }
    if (/complete|success|finish|idle|0/.test(rawStatus) && (progressPercent === 100 || rawStatus === 'complete' || rawStatus === 'success')) {
      return { status: 'complete', progressPercent: 100, detail: 'Mise à jour caméra terminée.' };
    }
    return {
      status: rawStatus.includes('upgrad') ? 'upgrading' : 'downloading',
      progressPercent,
      detail: progressPercent !== null
        ? `Mise à jour caméra en cours (${progressPercent} %)`
        : 'Mise à jour caméra en cours…',
    };
  }

  const resp = await sendCloudDeviceRpc(options, { method: 'get_fw_download_state' });
  const resObj = extractResultPayload(resp.data);
  const rawStatus = Number(resObj.status ?? 0);
  const rawProgress = Number(resObj.download_progress ?? NaN);
  const progressPercent = Number.isFinite(rawProgress)
    ? Math.max(0, Math.min(100, Math.round(rawProgress)))
    : null;

  if (rawStatus < 0) {
    return { status: 'error', progressPercent, detail: `Échec de la mise à jour firmware (code ${rawStatus}).` };
  }
  if (rawStatus === 1) {
    return {
      status: 'downloading',
      progressPercent,
      detail: progressPercent !== null
        ? `Téléchargement du firmware (${progressPercent} %)`
        : 'Téléchargement du firmware en cours…',
    };
  }
  if (rawStatus === 2) {
    return {
      status: 'upgrading',
      progressPercent: progressPercent ?? 90,
      detail: 'Installation du firmware et redémarrage en cours…',
    };
  }
  if (rawStatus === 3) {
    return { status: 'complete', progressPercent: 100, detail: 'Firmware installé avec succès.' };
  }
  return { status: 'idle', progressPercent, detail: 'Aucune mise à jour en cours.' };
}

export interface TapoCloudLiveState {
  isOn: boolean;
  brightness?: number;
  colorTemp?: number;
  hue?: number | null;
  saturation?: number | null;
  colorHex?: string;
  signalDbm?: number;
  ip?: string;
}

export async function getTapoCloudDeviceState(options: {
  email: string;
  password: string;
  category: DeviceCategory;
  externalId: string;
  macAddress: string;
  ipAddress: string;
  deviceName: string;
  model: string;
}): Promise<TapoCloudLiveState | null> {
  if (options.category === 'camera' || options.category === 'sensor' || options.category === 'router') {
    return null;
  }
  const preferTapo = isTapoProtocolDevice(options.model);
  const commands: Array<{ isTapo: boolean; cmd: Record<string, unknown> }> = preferTapo
    ? [
        { isTapo: true, cmd: { method: 'get_device_info' } },
        { isTapo: false, cmd: { system: { get_sysinfo: {} } } },
      ]
    : [
        { isTapo: false, cmd: { system: { get_sysinfo: {} } } },
        { isTapo: true, cmd: { method: 'get_device_info' } },
      ];

  for (const entry of commands) {
    try {
      const resp = await sendCloudDeviceRpc(options, entry.cmd);
      const raw = extractResultPayload(resp.data);
      const info = entry.isTapo
        ? raw
        : isRecord(raw.system) && isRecord(raw.system.get_sysinfo)
          ? raw.system.get_sysinfo
          : isRecord(raw.get_sysinfo)
            ? raw.get_sysinfo
            : raw;

      const lightState = isRecord(info.light_state) ? info.light_state : null;
      const isOn =
        typeof info.device_on === 'boolean'
          ? info.device_on
          : typeof info.relay_state === 'number'
            ? info.relay_state === 1
            : lightState && typeof lightState.on_off === 'number'
              ? lightState.on_off === 1
              : undefined;

      if (typeof isOn !== 'boolean') continue;

      const src = lightState ?? info;
      const rawBrightness = Number(src.brightness ?? NaN);
      const brightness = Number.isFinite(rawBrightness)
        ? Math.max(1, Math.min(100, Math.round(rawBrightness)))
        : undefined;

      const rawColorTemp = Number(src.color_temp ?? NaN);
      const hasColorTemp = Number.isFinite(rawColorTemp) && rawColorTemp >= 2200 && rawColorTemp <= 7000;
      const colorTemp = hasColorTemp ? Math.round(rawColorTemp) : undefined;

      const rawHue = Number(src.hue ?? NaN);
      const rawSat = Number(src.saturation ?? NaN);
      const inColorMode =
        Number.isFinite(rawHue) &&
        Number.isFinite(rawSat) &&
        (!Number.isFinite(rawColorTemp) || rawColorTemp === 0);

      const hue = inColorMode ? ((Math.round(rawHue) % 360) + 360) % 360 : null;
      const saturation = inColorMode ? Math.max(0, Math.min(100, Math.round(rawSat))) : null;
      const colorHex = inColorMode && hue !== null && saturation !== null ? hsvToHex(hue, saturation, 100) : '';

      const rawRssi = Number(info.rssi ?? NaN);
      const signalDbm = Number.isFinite(rawRssi) && rawRssi < 0 ? Math.round(rawRssi) : undefined;
      const ip = typeof info.ip === 'string' && info.ip.trim() ? info.ip.trim() : undefined;

      return { isOn, brightness, colorTemp, hue, saturation, colorHex, signalDbm, ip };
    } catch {
      // Try next protocol variant
    }
  }
  return null;
}

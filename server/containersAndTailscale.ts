import { execFile } from 'child_process';
import fs from 'fs';
import http from 'http';
import https from 'https';
import tls from 'tls';
import { promisify } from 'util';
import type { ContainerStatus, DockerContainerInfo } from '../src/types.ts';

const execFileAsync = promisify(execFile);

const TAILSCALE_PLACEHOLDERS = new Set([
  'sysnest-windows.tailnet-home.ts.net',
  'sysnest-windows.tailnet.ts.net',
  '',
]);

export function isPlaceholderTailscaleHost(hostname: string): boolean {
  return TAILSCALE_PLACEHOLDERS.has(hostname.trim().toLowerCase());
}

export function normalizeTailscaleHostInput(rawInput: string): { hostname: string; port: number | null } {
  const trimmed = rawInput.trim();
  if (!trimmed) return { hostname: '', port: null };

  try {
    const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/[^a-z0-9.-]/g, '').slice(0, 120);
    const parsedPort = parsed.port ? Number(parsed.port) : null;
    const port = parsedPort && [443, 8443, 10000].includes(parsedPort) ? parsedPort : null;
    return { hostname, port };
  } catch {
    const cleaned = trimmed
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split(':')[0]
      .replace(/\.$/, '')
      .replace(/[^a-z0-9.-]/g, '')
      .slice(0, 120);
    return { hostname: cleaned, port: null };
  }
}

interface CliTailscaleCache {
  checkedAt: number;
  cliFound: boolean;
  dnsName: string | null;
  funnelActive: boolean;
  funnelPort: number | null;
}

let cliTailscaleCache: CliTailscaleCache | null = null;

async function execTailscale(args: string[], timeoutMs = 2200): Promise<string | null> {
  const candidates = process.platform === 'win32'
    ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
    : ['tailscale'];

  for (const bin of candidates) {
    if (bin.includes('\\') && !fs.existsSync(bin)) continue;
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: timeoutMs, windowsHide: true });
      return stdout;
    } catch {
      // Try next binary candidate
    }
  }
  return null;
}

export async function probeLocalTailscaleCli(force = false): Promise<CliTailscaleCache> {
  if (!force && cliTailscaleCache && Date.now() - cliTailscaleCache.checkedAt < 10_000) {
    return cliTailscaleCache;
  }

  let cliFound = false;
  let dnsName: string | null = null;
  let funnelActive = false;
  let funnelPort: number | null = null;

  const statusOut = await execTailscale(['status', '--json'], 2200);
  if (statusOut) {
    cliFound = true;
    try {
      const parsed = JSON.parse(statusOut) as { Self?: { DNSName?: string } };
      const rawDns = parsed?.Self?.DNSName;
      if (typeof rawDns === 'string' && rawDns.trim()) {
        const normalized = rawDns.trim().toLowerCase().replace(/\.$/, '');
        if (normalized.includes('.')) {
          dnsName = normalized;
        }
      }
    } catch {
      // Ignore malformed status JSON
    }
  }

  if (cliFound) {
    const funnelOut = await execTailscale(['funnel', 'status', '--json'], 1800);
    if (funnelOut) {
      try {
        const parsedFunnel = JSON.parse(funnelOut) as Record<string, unknown>;
        const allowFunnel = parsedFunnel.AllowFunnel as Record<string, boolean> | undefined;
        if (allowFunnel && Object.values(allowFunnel).some(Boolean)) {
          funnelActive = true;
          const keys = Object.keys(allowFunnel).filter((k) => allowFunnel[k]);
          for (const key of keys) {
            const portPart = Number(key.split(':').pop());
            if ([443, 8443, 10000].includes(portPart)) {
              funnelPort = portPart;
              break;
            }
          }
        }
      } catch {
        // Ignore funnel JSON parse failures
      }
    }
  }

  cliTailscaleCache = {
    checkedAt: Date.now(),
    cliFound,
    dnsName,
    funnelActive,
    funnelPort,
  };
  return cliTailscaleCache;
}

export function extractTailscaleHostFromRequest(req: http.IncomingMessage): { hostname: string | null; port: number | null } {
  const candidates = [
    req.headers['x-forwarded-host'],
    req.headers.host,
  ]
    .flatMap((v) => (Array.isArray(v) ? v : v ? String(v).split(',') : []))
    .map((v) => v.trim());

  for (const cand of candidates) {
    const { hostname, port } = normalizeTailscaleHostInput(cand);
    if (hostname.endsWith('.ts.net')) {
      return { hostname, port };
    }
  }
  return { hostname: null, port: null };
}

export function validateContainerHttpsUrl(
  rawUrl: string
): { ok: true; url: string; port: number } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'L’URL HTTPS/HTTP du service est requise.' };
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: 'URL invalide. Utilisez un format du type https://app.domaine.ts.net' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Seuls les protocoles HTTPS et HTTP sont autorisés.' };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (
    !hostLower ||
    hostLower === '0.0.0.0' ||
    hostLower === 'metadata.google.internal' ||
    hostLower.startsWith('169.254.') ||
    hostLower === '[::]'
  ) {
    return { ok: false, error: 'Adresse cible non autorisée.' };
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  return {
    ok: true,
    url: parsed.toString().replace(/\/$/, parsed.pathname === '/' && !parsed.search ? '' : '/'),
    port,
  };
}

export interface ContainerProbeResult {
  status: ContainerStatus;
  httpStatus: number;
  latencyMs: number;
  tlsValid: boolean;
  tlsIssuer: string;
  tlsExpiresAt: string;
  pageTitle: string;
  serverHeader: string;
  lastError: string;
}

function cleanHtmlTitle(html: string): string {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match || !match[1]) return '';
  return match[1]
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

export function probeContainerEndpoint(targetUrl: string): Promise<ContainerProbeResult> {
  return new Promise((resolve) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      resolve({
        status: 'offline',
        httpStatus: 0,
        latencyMs: 0,
        tlsValid: false,
        tlsIssuer: '',
        tlsExpiresAt: '',
        pageTitle: '',
        serverHeader: '',
        lastError: 'URL invalide',
      });
      return;
    }

    const startTime = performance.now();
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        timeout: 6500,
        rejectUnauthorized: false,
        headers: {
          'User-Agent': 'SysNest-ContainerMonitor/1.0',
          Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
        },
      },
      (res) => {
        const latencyMs = Math.max(1, Math.round(performance.now() - startTime));
        const httpStatus = res.statusCode || 0;
        const serverHeader = typeof res.headers.server === 'string' ? res.headers.server.slice(0, 80) : '';

        let tlsValid = false;
        let tlsIssuer = '';
        let tlsExpiresAt = '';

        if (isHttps && res.socket instanceof tls.TLSSocket) {
          tlsValid = Boolean(res.socket.authorized);
          const cert = res.socket.getPeerCertificate();
          if (cert && Object.keys(cert).length > 0) {
            const issuerObj = cert.issuer as { O?: string; CN?: string } | undefined;
            tlsIssuer = String(issuerObj?.O || issuerObj?.CN || '').slice(0, 80);
            tlsExpiresAt = cert.valid_to ? String(cert.valid_to).slice(0, 40) : '';
          }
        }

        const chunks: Buffer[] = [];
        let collected = 0;
        res.on('data', (chunk: Buffer) => {
          if (collected < 16384) {
            chunks.push(chunk);
            collected += chunk.length;
          } else {
            res.destroy();
          }
        });

        const finalize = () => {
          const bodySnippet = Buffer.concat(chunks).toString('utf8');
          const pageTitle = cleanHtmlTitle(bodySnippet);
          const status: ContainerStatus =
            (httpStatus >= 200 && httpStatus < 400) || httpStatus === 401 || httpStatus === 403
              ? 'online'
              : httpStatus >= 400
                ? 'degraded'
                : 'offline';

          resolve({
            status,
            httpStatus,
            latencyMs,
            tlsValid,
            tlsIssuer,
            tlsExpiresAt,
            pageTitle,
            serverHeader,
            lastError: status === 'degraded' ? `Code HTTP ${httpStatus}` : '',
          });
        };

        res.on('end', finalize);
        res.on('close', finalize);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Délai dépassé (6.5s)'));
    });

    req.on('error', (err) => {
      const latencyMs = Math.max(1, Math.round(performance.now() - startTime));
      resolve({
        status: 'offline',
        httpStatus: 0,
        latencyMs,
        tlsValid: false,
        tlsIssuer: '',
        tlsExpiresAt: '',
        pageTitle: '',
        serverHeader: '',
        lastError: err.message.slice(0, 120),
      });
    });

    req.end();
  });
}

async function execDocker(args: string[], timeoutMs = 2800): Promise<string | null> {
  const candidates = process.platform === 'win32'
    ? ['docker', 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe']
    : ['docker'];

  for (const bin of candidates) {
    if (bin.includes('\\') && !fs.existsSync(bin)) continue;
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: timeoutMs, windowsHide: true });
      return stdout;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export async function listLocalDockerContainers(): Promise<{
  dockerAvailable: boolean;
  containers: DockerContainerInfo[];
}> {
  const stdout = await execDocker(['ps', '-a', '--format', '{{json .}}'], 2500);
  if (stdout === null) {
    return { dockerAvailable: false, containers: [] };
  }

  const containers: DockerContainerInfo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as {
        ID?: string;
        Names?: string;
        Image?: string;
        State?: string;
        Status?: string;
        Ports?: string;
      };
      containers.push({
        id: String(parsed.ID || ''),
        name: String(parsed.Names || ''),
        image: String(parsed.Image || ''),
        state: String(parsed.State || ''),
        status: String(parsed.Status || ''),
        ports: String(parsed.Ports || ''),
      });
    } catch {
      // Skip malformed line
    }
  }

  return { dockerAvailable: true, containers };
}

export async function runDockerContainerAction(
  containerId: string,
  action: 'start' | 'stop' | 'restart'
): Promise<boolean> {
  if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(containerId)) {
    return false;
  }
  const out = await execDocker([action, containerId], 8000);
  return out !== null;
}

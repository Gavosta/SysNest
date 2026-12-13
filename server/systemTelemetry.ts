import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface NetworkCounters {
  receivedBytes: number;
  sentBytes: number;
}

export interface DiskUsage {
  mount: string;
  totalBytes: number;
  freeBytes: number;
}

export async function readNetworkCounters(): Promise<NetworkCounters | null> {
  if (os.platform() === 'linux') {
    try {
      const contents = fs.readFileSync('/proc/net/dev', 'utf8');
      const rows = contents.split('\n').slice(2);
      let receivedBytes = 0;
      let sentBytes = 0;
      for (const row of rows) {
        const [name, values] = row.trim().split(':');
        if (!name || name === 'lo' || !values) continue;
        const counters = values.trim().split(/\s+/).map(Number);
        if (Number.isFinite(counters[0]) && Number.isFinite(counters[8])) {
          receivedBytes += counters[0];
          sentBytes += counters[8];
        }
      }
      return { receivedBytes, sentBytes };
    } catch {
      return null;
    }
  }

  if (os.platform() === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-NetAdapterStatistics | Select-Object ReceivedBytes,SentBytes | ConvertTo-Json -Compress',
        ],
        { timeout: 3000, maxBuffer: 64 * 1024 }
      );
      const parsed: unknown = JSON.parse(stdout);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows.reduce<NetworkCounters>(
        (total, row) => {
          if (!row || typeof row !== 'object') return total;
          const counters = row as { ReceivedBytes?: number; SentBytes?: number };
          total.receivedBytes += Number(counters.ReceivedBytes) || 0;
          total.sentBytes += Number(counters.SentBytes) || 0;
          return total;
        },
        { receivedBytes: 0, sentBytes: 0 }
      );
    } catch {
      return null;
    }
  }

  return null;
}

export function readDiskUsage(): DiskUsage[] {
  const mounts: string[] = [];
  if (os.platform() === 'win32') {
    for (let code = 67; code <= 90; code++) mounts.push(`${String.fromCharCode(code)}:\\`);
  } else if (os.platform() === 'linux') {
    try {
      const mountRows = fs.readFileSync('/proc/mounts', 'utf8').trim().split('\n');
      for (const row of mountRows) {
        const fields = row.split(' ');
        const type = fields[2];
        if (!type || /^(proc|sysfs|devtmpfs|devpts|tmpfs|cgroup2?|securityfs|pstore|debugfs|tracefs|mqueue|fusectl|configfs|rpc_pipefs)$/.test(type)) {
          continue;
        }
        const mount = fields[1]?.replace(/\\040/g, ' ').replace(/\\011/g, '\t');
        if (mount) mounts.push(mount);
      }
    } catch {
      mounts.push('/');
    }
  } else {
    mounts.push('/');
    if (os.platform() === 'darwin') {
      try {
        for (const name of fs.readdirSync('/Volumes')) mounts.push(`/Volumes/${name}`);
      } catch {
        // The root volume is still available when /Volumes cannot be read.
      }
    }
  }

  const seen = new Set<string>();
  const disks: DiskUsage[] = [];
  for (const mount of mounts) {
    try {
      const mountStat = fs.statSync(mount);
      if (!mountStat.isDirectory()) continue;
      const stats = fs.statfsSync(mount);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      const key = `${mountStat.dev}:${totalBytes}`;
      if (totalBytes <= 0 || seen.has(key)) continue;
      seen.add(key);
      disks.push({ mount, totalBytes, freeBytes });
    } catch {
      // Some mount points can disappear or be inaccessible between enumeration and stat.
    }
  }
  return disks;
}

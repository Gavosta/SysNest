import React, { useEffect, useState } from 'react';
import { Monitor, Smartphone, Cpu, Activity, ArrowUpRight, Wifi, HardDrive } from 'lucide-react';
import { apiFetch, formatBytes, formatUptime } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type { ActivityLog, ConnectedClient, DashboardAnalytics } from '../types';

interface AnalyticsViewProps {
  token: string;
  analytics: DashboardAnalytics | null;
  logs: ActivityLog[];
  connectedClients: ConnectedClient[];
  onNavigate: (
    tab: 'analytics' | 'domotics' | 'cameras' | 'streaming' | 'music' | 'cloud' | 'containers' | 'tailscale' | 'users'
  ) => void;
  onRefreshLogs: () => Promise<void>;
}

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  token,
  analytics,
  logs,
  connectedClients,
  onNavigate,
  onRefreshLogs,
}) => {
  const [hoveredHour, setHoveredHour] = useState<string | null>(null);
  const [selectedLogIds, setSelectedLogIds] = useState<number[]>([]);

  useEffect(() => {
    const validIds = new Set(logs.map((l) => l.id));
    setSelectedLogIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [logs]);

  if (!analytics) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 animate-pulse" />
          ))}
        </div>
        <div className="h-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  const { telemetry, counts, trafficSeries, storageBreakdown } = analytics;
  const maxTraffic = Math.max(
    10,
    ...trafficSeries.map((d) => d.downloadMbps + d.uploadMbps)
  );
  const activeBar = hoveredHour
    ? trafficSeries.find((t) => t.hour === hoveredHour) || trafficSeries[trafficSeries.length - 1]
    : trafficSeries[trafficSeries.length - 1];

  return (
    <div className="space-y-8">
      {/* Top 4-column KPI Strip */}
      <section aria-label="Indicateurs clés du serveur domestique" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate('domotics')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
            <span>Écosystème Wi-Fi & Domotique</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {counts.devicesOnline} / {counts.devicesTotal}
          </div>
          <div className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            <span>{counts.tapoActive} Tapo actifs</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>{counts.camerasOnline} caméras</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('domotics')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
            <span>Consommation Électrique</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {counts.totalPowerWatts} W
          </div>
          <div className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            <span>Prises P110 &amp; éclairages L530</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('streaming')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
            <span>Débit Réseau Local</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {counts.totalBandwidthMbps} Mbps
          </div>
          <div className="mt-2 text-xs text-slate-600 dark:text-slate-400">
            <span>{counts.wifiClients} clients Wi-Fi</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>{counts.mediaVideoCount + counts.mediaMusicCount} médias</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cloud')}
          className="text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-xl p-5 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
            <span>Cloud Personnel Local</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {counts.cloudFilesCount} fichiers
          </div>
          <div className="mt-2 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
            <span>{formatBytes(counts.cloudBytesUsed)} indexés</span>
          </div>
        </button>
      </section>

      {/* Main 2-Column Analytical Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Traffic Chart + Storage */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-4 mb-6">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Bande passante réseau en temps réel
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Débit mesuré · réception et envoi réseau (Mbps)
                </p>
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {activeBar.hour} : ↓ {activeBar.downloadMbps} · ↑ {activeBar.uploadMbps} Mbps
              </div>
            </div>

            {/* Clean Interactive SVG Stacked Bar Chart */}
            <div className="w-full pt-2">
              <div className="grid grid-cols-1 gap-3 items-end h-48 border-b border-slate-200 dark:border-slate-800 pb-3">
                {trafficSeries.map((pt) => {
                  const total = pt.downloadMbps + pt.uploadMbps;
                  const hDownload = pt.downloadMbps > 0 ? Math.max(4, Math.round((pt.downloadMbps / maxTraffic) * 168)) : 0;
                  const hUpload = pt.uploadMbps > 0 ? Math.max(4, Math.round((pt.uploadMbps / maxTraffic) * 168)) : 0;
                  const isFocused = hoveredHour === pt.hour;
                  return (
                    <button
                      key={pt.hour}
                      type="button"
                      onMouseEnter={() => setHoveredHour(pt.hour)}
                      onFocus={() => setHoveredHour(pt.hour)}
                      onMouseLeave={() => setHoveredHour(null)}
                      className="flex flex-col items-center justify-end h-full group cursor-pointer focus:outline-none"
                      aria-label={`${pt.hour} : ${pt.downloadMbps} Mbps téléchargés, ${pt.uploadMbps} Mbps envoyés`}
                    >
                      <span className={`text-[11px] font-mono tabular-nums mb-1.5 transition-opacity ${isFocused ? 'text-slate-900 dark:text-slate-100 font-semibold' : 'text-slate-400 dark:text-slate-500'}`}>
                        {total} Mbps
                      </span>
                      <div className="w-full max-w-[120px] mx-auto flex flex-col-reverse gap-0.5 rounded-t overflow-hidden">
                        <div style={{ height: `${hDownload}px` }} className="w-full bg-sky-700 dark:bg-sky-600 transition-opacity group-hover:opacity-90" />
                        <div style={{ height: `${hUpload}px` }} className="w-full bg-slate-500 dark:bg-slate-400 transition-opacity group-hover:opacity-90" />
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-1 gap-3 pt-2 text-center">
                {trafficSeries.map((pt) => (
                  <span key={pt.hour} className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {pt.hour}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 mt-5 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs bg-sky-700 dark:bg-sky-600 inline-block" />
                Téléchargement ({activeBar.downloadMbps} Mbps)
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs bg-slate-500 dark:bg-slate-400 inline-block" />
                Envoi ({activeBar.uploadMbps} Mbps)
              </span>
            </div>
          </div>

          {/* Storage Allocation Divider Section */}
          <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
              Répartition du stockage sur la station hôte
            </h3>
            <div className="space-y-3">
              {storageBreakdown.map((item) => (
                <div key={item.label}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {item.gb} Go · {item.percent}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-slate-700 dark:bg-sky-600 rounded-full"
                      style={{ width: `${item.percent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Host Telemetry + Connected Windows & Mobile Sessions */}
        <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-6">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Serveur Hôte &amp; Sessions Synchronisées
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                  {telemetry.hostname} · {telemetry.platform} {telemetry.arch}
                </p>
              </div>
              <Cpu className="w-4 h-4 text-slate-400" />
            </div>

            <div className="grid grid-cols-3 gap-3 py-4 border-y border-slate-200 dark:border-slate-800">
              <div>
                <span className="block text-xs text-slate-500 dark:text-slate-400">Charge CPU</span>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {telemetry.cpuLoadPercent}%
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                  {telemetry.cpuCores} cœurs
                </span>
              </div>
              <div>
                <span className="block text-xs text-slate-500 dark:text-slate-400">Mémoire RAM</span>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {telemetry.ramPercent}%
                </span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  {telemetry.ramUsedGb} / {telemetry.ramTotalGb} Go
                </span>
              </div>
              <div>
                <span className="block text-xs text-slate-500 dark:text-slate-400">Disponibilité</span>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatUptime(telemetry.uptimeSeconds)}
                </span>
                <span className="block text-[11px] text-emerald-700 dark:text-emerald-400">
                  Version {telemetry.appVersion}
                </span>
                <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                  SysNest lancé {new Date(telemetry.appStartedAt).toLocaleString()}
                </span>
                <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                  Redémarré {new Date(telemetry.hostRestartedAt).toLocaleString()}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 mt-4">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 p-3">
                <span className="block text-xs text-slate-500 dark:text-slate-400">Téléchargement</span>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {telemetry.downloadMbps === null ? '—' : `${telemetry.downloadMbps} Mbps`}
                </span>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 p-3">
                <span className="block text-xs text-slate-500 dark:text-slate-400">Envoi</span>
                <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {telemetry.uploadMbps === null ? '—' : `${telemetry.uploadMbps} Mbps`}
                </span>
              </div>
            </div>

            {/* Interfaces Réseau Locales détectées */}
            <div className="mt-5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                <Wifi className="w-3.5 h-3.5 text-slate-500" />
                <span>Interfaces réseau détectées</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {telemetry.localInterfaces.length === 0 ? (
                  <p className="py-2 text-slate-500 dark:text-slate-400">Interface locale loopback uniquement.</p>
                ) : (
                  telemetry.localInterfaces.slice(0, 3).map((iface) => (
                    <div key={`${iface.name}-${iface.address}`} className="py-2 flex items-center justify-between">
                      <span className="text-slate-600 dark:text-slate-400 truncate max-w-[160px]">{iface.name}</span>
                      <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{iface.address}</span>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-5">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  <HardDrive className="w-3.5 h-3.5 text-slate-500" />
                  <span>Disques utilisés par SysNest</span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {telemetry.disks.length === 0 ? (
                    <p className="py-2 text-slate-500 dark:text-slate-400">Capacité des disques indisponible.</p>
                  ) : (
                    telemetry.disks.map((disk) => {
                      const usedBytes = Math.max(0, disk.totalBytes - disk.freeBytes);
                      const percent = disk.totalBytes > 0 ? Math.round((usedBytes / disk.totalBytes) * 100) : 0;
                      return (
                        <div key={disk.mount} className="py-2">
                          <div className="flex items-center justify-between gap-3">
                            <span className="truncate text-slate-600 dark:text-slate-400">{disk.mount}</span>
                            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              {formatBytes(disk.freeBytes)} libres / {formatBytes(disk.totalBytes)}
                            </span>
                          </div>
                          <div className="w-full h-1 mt-1 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                            <div className="h-full bg-sky-700 dark:bg-sky-500" style={{ width: `${percent}%` }} />
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Connected Windows / Mobile WebSocket Sessions */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Terminaux connectés en temps réel
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {connectedClients.length} actif(s)
              </span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {connectedClients.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-2">
                  Synchronisation WebSocket en cours...
                </p>
              ) : (
                connectedClients.map((client) => (
                  <div key={client.clientId} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {client.platform === 'Mobile' || client.platform === 'Tablette' ? (
                        <Smartphone className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                      ) : (
                        <Monitor className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {client.displayName} · {client.platform}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                          {client.ip} · {client.viaTailscale ? 'Via Tailscale Funnel' : 'Session locale / directe'}
                        </div>
                      </div>
                    </div>
                    <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap shrink-0">
                      Synchronisé
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Unified Activity Stream */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Journal centralisé en temps réel
            </h2>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Windows · Mobile · Tapo · Alexa · Cloud
            </span>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const allSelected = logs.every((l) => selectedLogIds.includes(l.id));
                  setSelectedLogIds(allSelected ? [] : logs.map((l) => l.id));
                }}
                className="px-2.5 py-1 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {logs.every((l) => selectedLogIds.includes(l.id)) ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
            )}
          </div>
        </div>

        <SelectionBar
          selectedCount={selectedLogIds.length}
          totalVisibleCount={logs.length}
          allVisibleSelected={logs.length > 0 && logs.every((l) => selectedLogIds.includes(l.id))}
          onToggleSelectAll={() => {
            const allSelected = logs.every((l) => selectedLogIds.includes(l.id));
            setSelectedLogIds(allSelected ? [] : logs.map((l) => l.id));
          }}
          onClearSelection={() => setSelectedLogIds([])}
          onDeleteSelected={async () => {
            await apiFetch('/api/activity-logs/bulk-delete', token, {
              method: 'POST',
              body: JSON.stringify({ ids: selectedLogIds }),
            });
            setSelectedLogIds([]);
            await onRefreshLogs();
          }}
        />

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-3 w-8">
                  <input
                    type="checkbox"
                    aria-label="Sélectionner toutes les entrées du journal"
                    checked={logs.length > 0 && logs.every((l) => selectedLogIds.includes(l.id))}
                    onChange={() => {
                      const allSelected = logs.length > 0 && logs.every((l) => selectedLogIds.includes(l.id));
                      setSelectedLogIds(allSelected ? [] : logs.map((l) => l.id));
                    }}
                    className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                  />
                </th>
                <th className="py-2.5 pr-4">Horodatage</th>
                <th className="py-2.5 pr-4">Source</th>
                <th className="py-2.5 pr-4">Domaine</th>
                <th className="py-2.5">Événement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500 dark:text-slate-400">
                    Aucune activité enregistrée pour le moment.
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const isChecked = selectedLogIds.includes(log.id);
                  return (
                    <tr
                      key={log.id}
                      className={`transition-colors ${
                        isChecked
                          ? 'bg-sky-50/70 dark:bg-sky-950/30'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <td className="py-2.5 pr-3">
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner l’événement ${log.id}`}
                          checked={isChecked}
                          onChange={() =>
                            setSelectedLogIds((prev) =>
                              prev.includes(log.id) ? prev.filter((id) => id !== log.id) : [...prev, log.id]
                            )
                          }
                          className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {log.createdAt.replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2.5 pr-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {log.actor} · {log.clientType}
                      </td>
                      <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {log.category}
                      </td>
                      <td className="py-2.5 text-slate-900 dark:text-slate-100">
                        {log.message}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

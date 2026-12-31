import React, { useCallback, useEffect, useState } from 'react';
import {
  Globe,
  Copy,
  Check,
  Download,
  Users,
  Shield,
  Smartphone,
  Monitor,
  ExternalLink,
  FileText,
  BookOpen,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AuthUser, DesktopSettings, TailscaleConfig, TailscaleConnectionInfo } from '../types';

interface TailscaleViewProps {
  token: string;
  currentUser: AuthUser;
  onOpenUsers?: () => void;
  onConfigUpdated?: (config: TailscaleConfig) => void;
}

interface TailscaleResponse {
  config: TailscaleConfig;
  connection: TailscaleConnectionInfo;
}

type SectionTab = 'guide' | 'releases' | 'config';

const RELEASE_CHANGES = [
  'Mémorisation sécurisée de session et identifiants pour navigateur, Windows et APK Android',
  'Onglet Container HTTPS relié aux sites et applications auto-hébergées avec moniteur temps réel',
  'Détection automatique et synchronisation de l’URL HTTPS Tailscale réelle de votre PC Windows',
  'Onglet dédié Utilisateurs pour ajouter, modifier, changer les rôles et réinitialiser les mots de passe',
  'Supervision Wi-Fi TP-Link, prises/ampoules Tapo, caméras IP RTSP/ONVIF et routines Alexa',
  'Serveur streaming vidéo, lecteur musique synchronisé et Cloud personnel sur disque Windows',
];

function normalizeTailscaleInputClient(raw: string): { hostname: string; port: number | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { hostname: '', port: null };
  try {
    const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
    const u = new URL(withScheme);
    const hostname = u.hostname.toLowerCase().replace(/\.$/, '').replace(/[^a-z0-9.-]/g, '');
    const p = u.port ? Number(u.port) : null;
    return { hostname, port: p && [443, 8443, 10000].includes(p) ? p : null };
  } catch {
    return {
      hostname: trimmed
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .split(':')[0]
        .replace(/\.$/, '')
        .replace(/[^a-z0-9.-]/g, ''),
      port: null,
    };
  }
}

const WINDOWS_PORT_STORAGE_KEY = 'sysnest.windowsLocalPort';
const DEFAULT_WINDOWS_LOCAL_PORT = 3470;

function readStoredWindowsPort(): string {
  try {
    const raw = Number(localStorage.getItem(WINDOWS_PORT_STORAGE_KEY));
    if (Number.isInteger(raw) && raw >= 1 && raw <= 65535) return String(raw);
  } catch {
    // Ignore storage errors
  }
  return String(DEFAULT_WINDOWS_LOCAL_PORT);
}

export const TailscaleView: React.FC<TailscaleViewProps> = ({
  token,
  currentUser,
  onOpenUsers,
  onConfigUpdated,
}) => {
  const [section, setSection] = useState<SectionTab>('guide');
  const [config, setConfig] = useState<TailscaleConfig | null>(null);
  const [connection, setConnection] = useState<TailscaleConnectionInfo | null>(null);
  const [hostInput, setHostInput] = useState('');
  const [localPortInput, setLocalPortInput] = useState<string>(() => readStoredWindowsPort());
  const [saving, setSaving] = useState(false);
  const [refreshingDetect, setRefreshingDetect] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const desktopBridge = typeof window !== 'undefined' ? window.sysnestDesktop : undefined;
  const [desktopSettings, setDesktopSettings] = useState<DesktopSettings>({
    openAtLogin: true,
    minimizeToTray: true,
    startMinimized: true,
  });
  const [desktopSaving, setDesktopSaving] = useState(false);

  useEffect(() => {
    if (!desktopBridge) return;
    let active = true;
    void desktopBridge.getSettings().then((loaded) => {
      if (active) setDesktopSettings(loaded);
    }).catch(() => {});
    const unsubscribe = desktopBridge.onSettingsChanged((next) => {
      if (active) setDesktopSettings(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktopBridge]);

  async function updateDesktopOption(patch: Partial<DesktopSettings>) {
    if (!desktopBridge) return;
    setDesktopSaving(true);
    try {
      const updated = await desktopBridge.updateSettings(patch);
      setDesktopSettings(updated);
    } finally {
      setDesktopSaving(false);
    }
  }

  const loadTailscale = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshingDetect(true);
      try {
        const res = await apiFetch<TailscaleResponse>(
          forceRefresh ? '/api/tailscale?refresh=1' : '/api/tailscale',
          token
        );
        setConfig(res.config);
        setConnection(res.connection);
        setHostInput(res.config.tailnetHostname);
        onConfigUpdated?.(res.config);
      } finally {
        if (forceRefresh) setRefreshingDetect(false);
      }
    },
    [token, onConfigUpdated]
  );

  useEffect(() => {
    loadTailscale(false);
  }, [loadTailscale]);

  async function saveTailscaleConfig(nextConfig: TailscaleConfig, rawHostOverride?: string) {
    setSaving(true);
    setSavedMsg(null);
    try {
      const parsed = normalizeTailscaleInputClient(rawHostOverride ?? hostInput);
      const payload: TailscaleConfig = {
        ...nextConfig,
        tailnetHostname: parsed.hostname || nextConfig.tailnetHostname,
        funnelPort: parsed.port || nextConfig.funnelPort,
      };
      const updated = await apiFetch<TailscaleConfig>('/api/tailscale', token, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setConfig(updated);
      setHostInput(updated.tailnetHostname);
      onConfigUpdated?.(updated);
      await loadTailscale(false);
      setSavedMsg('URL HTTPS Tailscale et paramètres Funnel enregistrés.');
      setTimeout(() => setSavedMsg(null), 3500);
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!config) return;
    await saveTailscaleConfig(config, hostInput);
  }

  async function handleApplyDetectedUrl() {
    if (!config || !connection?.detectedHostname) return;
    const updatedPort = connection.detectedFunnelPort || config.funnelPort;
    await saveTailscaleConfig(
      {
        ...config,
        tailnetHostname: connection.detectedHostname,
        funnelPort: updatedPort,
      },
      connection.detectedHostname
    );
  }

  function copyCmd(key: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    });
  }

  const parsedLocalPort = Number(localPortInput.trim());
  const safeLocalPort =
    Number.isInteger(parsedLocalPort) && parsedLocalPort >= 1 && parsedLocalPort <= 65535
      ? parsedLocalPort
      : DEFAULT_WINDOWS_LOCAL_PORT;

  function handleLocalPortChange(raw: string) {
    setLocalPortInput(raw);
    const parsed = Number(raw.trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      try {
        localStorage.setItem(WINDOWS_PORT_STORAGE_KEY, String(parsed));
      } catch {
        // Ignore storage errors
      }
    }
  }

  function downloadWindowsScript() {
    if (!config) return;
    const targetUrl = `https://${config.tailnetHostname}${config.funnelPort === 443 ? '' : `:${config.funnelPort}`}`;
    const script = [
      '# Script de demarrage SysNest + Tailscale Funnel sur Windows',
      '$ErrorActionPreference = "Stop"',
      `$env:HUB_PORT = "${safeLocalPort}"`,
      `Write-Host "Demarrage du serveur local SysNest (${config.windowsDataDir}) sur le port ${safeLocalPort}..."`,
      'Start-Process -NoNewWindow -FilePath "npm" -ArgumentList "run start"',
      'Start-Sleep -Seconds 3',
      'tailscale up',
      `tailscale funnel --bg --https=${config.funnelPort} http://127.0.0.1:${safeLocalPort}`,
      'tailscale funnel status',
      `Write-Host "Acces distant actif sur : ${targetUrl}"`,
    ].join('\r\n');

    const blob = new Blob([script], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'start-sysnest-windows.ps1';
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!config) {
    return <div className="h-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />;
  }

  const publicUrl = `https://${config.tailnetHostname}${config.funnelPort === 443 ? '' : `:${config.funnelPort}`}`;
  const funnelCmd = `tailscale funnel --bg --https=${config.funnelPort} http://127.0.0.1:${safeLocalPort}`;
  const safeRepo = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(config.githubRepo)
    ? config.githubRepo
    : 'mon-compte/sysnest';
  const safeTag = config.releaseTag.replace(/[^a-zA-Z0-9._-]/g, '') || 'v1.0.0';
  const githubReleasePage = `https://github.com/${safeRepo}/releases/tag/${safeTag}`;
  const windowsExeUrl = `https://github.com/${safeRepo}/releases/download/${safeTag}/SysNest-Windows-${safeTag.replace(/^v/, '')}-x64.exe`;
  const androidApkUrl = `https://github.com/${safeRepo}/releases/download/${safeTag}/SysNest-Mobile-${safeTag}.apk`;

  const guideSteps = [
    {
      step: '01',
      title: 'Installer Tailscale sur Windows et activer MagicDNS',
      summary:
        'Installez le client officiel Tailscale sur votre PC Windows, connectez-vous à votre compte puis vérifiez que votre station apparaît avec son nom MagicDNS.',
      details: [
        'Téléchargez Tailscale for Windows et ouvrez votre session.',
        'Dans la console Tailscale (DNS), activez MagicDNS et HTTPS Certificates.',
        `Adresse MagicDNS active : ${connection?.detectedHostname || config.tailnetHostname}`,
      ],
      command: 'tailscale status',
      image: '/assets/aistudio/image_21c3759d_b0f78f72.jpg',
      caption: 'Client Windows Tailscale connecté avec nom MagicDNS actif',
    },
    {
      step: '02',
      title: `Activer Tailscale Funnel (HTTPS ${config.funnelPort} vers port local ${safeLocalPort})`,
      summary:
        'Autorisez l’attribut Funnel dans vos ACL Tailscale puis redirigez le trafic HTTPS externe vers le serveur local SysNest qui tourne sur votre PC Windows.',
      details: [
        `Démarrez SysNest sur Windows (port local ${safeLocalPort} via HUB_PORT=${safeLocalPort}).`,
        'Ouvrez PowerShell en administrateur et lancez la redirection Funnel.',
        `Vérifiez que l’état affiche le routage actif vers 127.0.0.1:${safeLocalPort}.`,
      ],
      command: funnelCmd,
      image: '/assets/aistudio/image_21c3759d_b0f78f72.jpg',
      caption: `Redirection sécurisée PowerShell vers le serveur local ${safeLocalPort}`,
    },
    {
      step: '03',
      title: 'Connecter l’APK Mobile SysNest depuis la 4G/5G ou le Wi-Fi',
      summary:
        'Installez l’APK Android SysNest sur votre téléphone, saisissez votre URL HTTPS Tailscale Funnel dans la barre supérieure et authentifiez-vous avec votre compte.',
      details: [
        `Ouvrez SysNest Mobile et entrez ${connection?.detectedUrl || publicUrl}`,
        'Appuyez sur Connecter : l’application mémorise votre serveur et vos identifiants.',
        'Accédez à vos Container HTTPS, vos caméras et vos appareils Tapo/Alexa.',
      ],
      command: connection?.detectedUrl || publicUrl,
      image: '/assets/aistudio/image_21c3759d_b0f78f72.jpg',
      caption: 'Supervision SysNest sur smartphone en mobilité via Tailscale Funnel',
    },
    {
      step: '04',
      title: 'Télécharger chaque mise à jour Windows & Mobile sur GitHub Releases',
      summary:
        'À chaque nouveau tag GitHub, le workflow automatique compile l’installeur Windows (.exe) et l’application Android (.apk) avec le détail des modifications.',
      details: [
        'Poussez un tag Git (ex. git tag v1.0.0 && git push origin v1.0.0).',
        'GitHub Actions génère SysNest-Windows.exe et SysNest-Mobile.apk.',
        'Téléchargez directement les deux paquets depuis l’onglet Releases ci-contre.',
      ],
      command: 'git tag v1.0.0 && git push origin v1.0.0',
      image: '/assets/aistudio/image_21c3759d_b0f78f72.jpg',
      caption: 'Page GitHub Releases regroupant l’installeur Windows EXE et l’APK Android',
    },
  ];

  return (
    <div className="space-y-8">
      {/* Live Connection Status Banner */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Connexion Tailscale Funnel &amp; Distribution Releases
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
              Hôte actuel : {connection?.currentHost} · IP : {connection?.clientIp || 'locale'} ·{' '}
              {connection?.detectedTailscale ? 'Tunnel Tailscale actif' : 'Accès local / direct'}
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <span className="text-slate-700 dark:text-slate-300 font-mono">
                URL enregistrée : <strong className="text-slate-900 dark:text-slate-100">{publicUrl}</strong>
              </span>
              {connection?.detectedUrl && (
                <span className="text-emerald-700 dark:text-emerald-400 font-mono">
                  URL Tailscale détectée : <strong>{connection.detectedUrl}</strong>
                </span>
              )}
            </div>
            <div className="mt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-sky-200 bg-sky-50 p-3 dark:border-sky-900 dark:bg-sky-950/30">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  URL Funnel détectée sur le serveur SysNest
                </div>
                <div className="mt-1 break-all font-mono text-xs text-sky-800 dark:text-sky-300">
                  {connection?.serverFunnelUrl || 'Aucune URL CLI détectée sur ce serveur Windows'}
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Détection exécutée par SysNest sur l’hôte Windows, pas sur le navigateur du poste client.
                  {connection?.tailscaleCliFound
                    ? connection.funnelActive ? ' Funnel actif.' : ' Tailscale est installé; aucun Funnel actif détecté.'
                    : ' CLI Tailscale introuvable sur l’hôte.'}
                </p>
              </div>
              <button
                type="button"
                disabled={!connection?.serverFunnelUrl}
                onClick={() => connection?.serverFunnelUrl && copyCmd('server-funnel-url', connection.serverFunnelUrl)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
              >
                {copiedKey === 'server-funnel-url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Copier l’URL du serveur
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={refreshingDetect}
              onClick={() => loadTailscale(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingDetect ? 'animate-spin' : ''}`} />
              <span>Détecter URL</span>
            </button>
            <button
              type="button"
              onClick={downloadWindowsScript}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Script Windows (.ps1)
            </button>
            <a
              href={`/api/releases/notes?token=${encodeURIComponent(token)}`}
              download="RELEASE_NOTES.md"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              Notes (.md)
            </a>
          </div>
        </div>

        {/* Mismatch Auto-Sync Prompt */}
        {connection?.hostnameMismatch && connection.detectedUrl && (
          <div className="p-4 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  L’URL Tailscale détectée ne correspond pas à celle enregistrée dans SysNest.
                </div>
                <div className="mt-0.5 font-mono">
                  Détectée : {connection.detectedUrl} · Configurée : {publicUrl}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={handleApplyDetectedUrl}
              className="px-3.5 py-2 bg-amber-700 hover:bg-amber-800 text-white text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              Synchroniser avec mon URL détectée
            </button>
          </div>
        )}
      </section>

      {/* Sub-Section Segmented Control */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setSection('guide')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
            section === 'guide'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          Guide Tailscale illustré
        </button>
        <button
          type="button"
          onClick={() => setSection('releases')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
            section === 'releases'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Download className="w-3.5 h-3.5" />
          Releases Windows &amp; APK
        </button>
        <button
          type="button"
          onClick={() => setSection('config')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
            section === 'config'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          <Shield className="w-3.5 h-3.5" />
          Paramètres Funnel &amp; URL HTTPS
        </button>
      </div>

      {/* SECTION 1: Illustrated Step-by-Step Tailscale Guide */}
      {section === 'guide' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {guideSteps.map((item) => (
              <article
                key={item.step}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col justify-between"
              >
                <div className="aspect-video bg-slate-100 dark:bg-slate-950 relative overflow-hidden">
                  <img
                    src={item.image}
                    alt={item.caption}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 via-black/30 to-transparent pointer-events-none" />
                  <div className="absolute bottom-2.5 left-4 right-4 text-[11px] font-mono text-slate-100">
                    Étape {item.step} · {item.caption}
                  </div>
                </div>

                <div className="p-6 space-y-4 flex-1 flex flex-col justify-between">
                  <div className="space-y-3">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {item.step}. {item.title}
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {item.summary}
                    </p>
                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
                      {item.details.map((line) => (
                        <li key={line} className="flex items-start gap-2">
                          <span className="text-sky-700 dark:text-sky-400 font-bold" aria-hidden="true">•</span>
                          <span>{line}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                    <code className="text-xs font-mono text-slate-800 dark:text-slate-200 truncate">
                      {item.command}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyCmd(`guide-${item.step}`, item.command)}
                      className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer shrink-0"
                      aria-label={`Copier commande étape ${item.step}`}
                    >
                      {copiedKey === `guide-${item.step}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 2: GitHub Releases */}
      {section === 'releases' && (
        <div className="space-y-6">
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  SysNest {safeTag} — Paquets Windows &amp; Mobile Android (APK)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Compilés automatiquement par GitHub Actions à chaque nouvelle release sur votre dépôt{' '}
                  <span className="font-mono text-slate-700 dark:text-slate-300">{safeRepo}</span>
                </p>
              </div>
              <a
                href={githubReleasePage}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-medium rounded-lg whitespace-nowrap shrink-0"
              >
                <span>Ouvrir la Release GitHub</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-semibold text-sm">
                    <Monitor className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                    <span>Application Windows (Serveur &amp; Bureau)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Exécutable Electron + serveur local Node/SQLite + WebSockets prêt pour Windows 10/11 (64 bits).
                  </p>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    SysNest-Windows-{safeTag.replace(/^v/, '')}-x64.exe · Cible : desktop-windows/
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={windowsExeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Télécharger Windows (.exe)
                  </a>
                  <button
                    type="button"
                    onClick={downloadWindowsScript}
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    Script PowerShell (.ps1)
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-semibold text-sm">
                    <Smartphone className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                    <span>Application Mobile Android (APK)</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Client Android Kotlin avec saisie directe de votre URL Tailscale Funnel ou IP Wi-Fi locale, transfert de fichiers Cloud et lecture média.
                  </p>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    SysNest-Mobile-{safeTag}.apk · Cible : mobile-android/
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={androidApkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Télécharger APK Android
                  </a>
                  <a
                    href={`/api/releases/notes?token=${encodeURIComponent(token)}`}
                    download="RELEASE_NOTES.md"
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap"
                  >
                    Guide &amp; Changelog
                  </a>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Modifications et contenu détaillé de la release {safeTag}
              </h4>
              <ul className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs text-slate-700 dark:text-slate-300">
                {RELEASE_CHANGES.map((change) => (
                  <li key={change} className="flex items-start gap-2">
                    <span className="text-sky-700 dark:text-sky-400 font-bold" aria-hidden="true">•</span>
                    <span>{change}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}

      {/* SECTION 3: Tailscale Funnel Settings */}
      {section === 'config' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <form
              onSubmit={handleSaveConfig}
              className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
            >
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Paramètres Tailscale Funnel &amp; Dépôt GitHub
              </h3>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Votre URL HTTPS ou nom d’hôte MagicDNS Tailscale
                  </label>
                  <input
                    type="text"
                    value={hostInput}
                    onChange={(e) => setHostInput(e.target.value)}
                    placeholder="https://mon-pc.tailxxxx.ts.net"
                    className="w-full px-3.5 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Vous pouvez coller directement votre URL complète (ex. https://mon-pc.tail9a2b.ts.net) : l’application l’aligne automatiquement.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Dépôt GitHub (owner/repo)
                    </label>
                    <input
                      type="text"
                      value={config.githubRepo}
                      onChange={(e) => setConfig({ ...config, githubRepo: e.target.value })}
                      placeholder="mon-compte/sysnest"
                      className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Tag de Release actif
                    </label>
                    <input
                      type="text"
                      value={config.releaseTag}
                      onChange={(e) => setConfig({ ...config, releaseTag: e.target.value })}
                      placeholder="v1.0.0"
                      className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Port HTTPS Funnel
                    </label>
                    <select
                      value={config.funnelPort}
                      onChange={(e) => setConfig({ ...config, funnelPort: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    >
                      <option value={443}>443 (Standard)</option>
                      <option value={8443}>8443</option>
                      <option value={10000}>10000</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Port local Windows
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={localPortInput}
                      onChange={(e) => handleLocalPortChange(e.target.value)}
                      onBlur={() => setLocalPortInput(String(safeLocalPort))}
                      className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Dossier données Windows
                    </label>
                    <input
                      type="text"
                      value={config.windowsDataDir}
                      onChange={(e) => setConfig({ ...config, windowsDataDir: e.target.value })}
                      className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Services exposés via Tailscale Funnel
                  </span>
                  {(
                    [
                      ['exposeStreaming', 'Serveur Streaming Vidéo'],
                      ['exposeMusic', 'Application Musique'],
                      ['exposeCameras', 'Caméras Wi-Fi & PTZ'],
                      ['exposeDomotics', 'Supervision Tapo, TP-Link & Alexa'],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className="flex items-center justify-between py-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={Boolean(config[field])}
                        onChange={(e) => setConfig({ ...config, [field]: e.target.checked })}
                        className="w-4 h-4 accent-sky-700 cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {savedMsg && (
                <div className="px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 rounded-lg">
                  {savedMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 px-4 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
              >
                {saving ? 'Enregistrement...' : 'Enregistrer la configuration'}
              </button>
            </form>

            {/* CLI Commands for Windows PowerShell */}
            <section className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Commandes PowerShell pour votre PC Windows
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Exécutez ces commandes sur Windows pour ouvrir l’accès externe HTTPS à l’APK Android.
                </p>
              </div>

              <div className="space-y-4">
                {[
                  {
                    key: 'url',
                    label: 'URL HTTPS externe à saisir dans SysNest Mobile (APK)',
                    cmd: publicUrl,
                  },
                  {
                    key: 'up',
                    label: '1. Connecter la station Windows au Tailnet',
                    cmd: 'tailscale up',
                  },
                  {
                    key: 'funnel',
                    label: '2. Exposer SysNest en HTTPS via Tailscale Funnel',
                    cmd: funnelCmd,
                  },
                  {
                    key: 'status',
                    label: '3. Vérifier l’état du tunnel',
                    cmd: 'tailscale funnel status',
                  },
                ].map((item) => (
                  <div key={item.key} className="space-y-1.5">
                    <div className="text-xs font-medium text-slate-700 dark:text-slate-300">{item.label}</div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                      <code className="text-xs font-mono text-slate-900 dark:text-slate-100 truncate">
                        {item.cmd}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyCmd(item.key, item.cmd)}
                        className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer shrink-0"
                        aria-label="Copier la commande"
                      >
                        {copiedKey === item.key ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Monitor className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Application Windows — Démarrage &amp; barre des tâches
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {desktopBridge
                      ? 'Activez le lancement automatique avec Windows et la réduction dans la zone de notification.'
                      : 'Options actives dans l’application Windows (SysNest.exe), aussi accessibles par clic droit sur l’icône près de l’horloge.'}
                  </p>
                </div>
              </div>
              {desktopBridge && (
                <button
                  type="button"
                  onClick={() => void desktopBridge.hideToTray()}
                  className="px-3.5 py-2 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
                >
                  Réduire maintenant
                </button>
              )}
            </div>

            <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <label className={`flex items-center justify-between py-1 text-xs ${desktopBridge ? 'text-slate-700 dark:text-slate-300 cursor-pointer' : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'}`}>
                <span>Lancer SysNest automatiquement au démarrage de Windows</span>
                <input
                  type="checkbox"
                  checked={desktopSettings.openAtLogin}
                  disabled={!desktopBridge || desktopSaving}
                  onChange={(e) => void updateDesktopOption({ openAtLogin: e.target.checked })}
                  className="w-4 h-4 accent-sky-700 disabled:cursor-not-allowed cursor-pointer"
                />
              </label>

              <label className={`flex items-center justify-between py-1 text-xs ${desktopBridge ? 'text-slate-700 dark:text-slate-300 cursor-pointer' : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'}`}>
                <span>Minimiser dans la zone de notification à la fermeture (X)</span>
                <input
                  type="checkbox"
                  checked={desktopSettings.minimizeToTray}
                  disabled={!desktopBridge || desktopSaving}
                  onChange={(e) => void updateDesktopOption({ minimizeToTray: e.target.checked })}
                  className="w-4 h-4 accent-sky-700 disabled:cursor-not-allowed cursor-pointer"
                />
              </label>

              <label className={`flex items-center justify-between py-1 text-xs ${desktopBridge && desktopSettings.openAtLogin ? 'text-slate-700 dark:text-slate-300 cursor-pointer' : 'text-slate-400 dark:text-slate-500 cursor-not-allowed'}`}>
                <span>Démarrer réduit en arrière-plan à l’ouverture de Windows</span>
                <input
                  type="checkbox"
                  checked={desktopSettings.startMinimized}
                  disabled={!desktopBridge || !desktopSettings.openAtLogin || desktopSaving}
                  onChange={(e) => void updateDesktopOption({ startMinimized: e.target.checked })}
                  className="w-4 h-4 accent-sky-700 disabled:cursor-not-allowed cursor-pointer"
                />
              </label>
            </div>
          </section>

          {currentUser.role === 'admin' && onOpenUsers && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Users className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Gestion des comptes utilisateurs
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Ajoutez, modifiez ou réinitialisez les mots de passe dans l’onglet dédié Utilisateurs.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenUsers}
                className="px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer"
              >
                Ouvrir l’onglet Utilisateurs
              </button>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

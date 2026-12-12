import React, { useEffect, useState } from 'react';
import {
  Globe,
  Copy,
  Check,
  Download,
  UserPlus,
  Trash2,
  Shield,
  Smartphone,
  Monitor,
  ExternalLink,
  FileText,
  BookOpen,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AuthUser, TailscaleConfig } from '../types';

interface TailscaleViewProps {
  token: string;
  currentUser: AuthUser;
}

interface TailscaleResponse {
  config: TailscaleConfig;
  connection: {
    detectedTailscale: boolean;
    currentHost: string;
    clientIp: string;
    protocol: string;
  };
}

interface UserRow {
  id: number;
  username: string;
  displayName: string;
  role: string;
  createdAt: string;
}

type SectionTab = 'guide' | 'releases' | 'config';

const GUIDE_STEPS = [
  {
    step: '01',
    title: 'Installer Tailscale sur Windows et activer MagicDNS',
    summary:
      'Installez le client officiel Tailscale sur votre PC Windows, connectez-vous à votre compte puis vérifiez dans la barre des tâches que votre station apparaît avec son nom MagicDNS.',
    details: [
      'Téléchargez Tailscale for Windows et ouvrez votre session.',
      'Dans la console Tailscale (DNS), activez MagicDNS et HTTPS Certificates.',
      'Relevez l’adresse de votre machine (ex. sysnest-windows.tailnet-home.ts.net).',
    ],
    command: 'tailscale up',
    image: '/src/assets/images/tailscale_step1_install_1797115614916.jpg',
    caption: 'Client Windows Tailscale connecté avec nom MagicDNS actif',
  },
  {
    step: '02',
    title: 'Activer Tailscale Funnel (HTTPS 443 vers port local 3000)',
    summary:
      'Autorisez l’attribut Funnel dans vos ACL Tailscale puis redirigez le trafic HTTPS externe vers le serveur local SysNest qui tourne sur votre PC Windows.',
    details: [
      'Démarrez SysNest sur Windows (port local 3000).',
      'Ouvrez PowerShell en administrateur et lancez la redirection Funnel.',
      'Vérifiez que l’état affiche le routage actif vers 127.0.0.1:3000.',
    ],
    command: 'tailscale funnel --bg --https=443 http://127.0.0.1:3000',
    image: '/src/assets/images/tailscale_step2_funnel_1797115614720.jpg',
    caption: 'Redirection sécurisée PowerShell du port 443 vers le serveur local 3000',
  },
  {
    step: '03',
    title: 'Connecter l’APK Mobile SysNest depuis la 4G/5G ou le Wi-Fi',
    summary:
      'Installez l’APK Android SysNest sur votre téléphone, saisissez votre URL HTTPS Tailscale Funnel dans la barre supérieure et authentifiez-vous avec votre compte local.',
    details: [
      'Ouvrez SysNest Mobile et entrez https://votre-pc.votre-tailnet.ts.net.',
      'Appuyez sur Connecter : l’application mémorise automatiquement votre serveur.',
      'Accédez à votre Cloud, vos films, votre musique, vos caméras et vos appareils Tapo/Alexa en temps réel.',
    ],
    command: 'https://sysnest-windows.tailnet-home.ts.net',
    image: '/src/assets/images/tailscale_step3_mobile_1797115615298.jpg',
    caption: 'Supervision SysNest sur smartphone en mobilité via Tailscale Funnel',
  },
  {
    step: '04',
    title: 'Télécharger chaque mise à jour Windows & Mobile sur GitHub Releases',
    summary:
      'À chaque nouveau tag GitHub (v1.0.0, v1.1.0…), le workflow automatique compile l’installeur Windows (.exe) et l’application Android (.apk) avec le détail complet des modifications.',
    details: [
      'Poussez un tag Git (ex. git tag v1.0.0 && git push origin v1.0.0).',
      'GitHub Actions génère SysNest-Windows.exe et SysNest-Mobile.apk.',
      'Téléchargez directement les deux paquets depuis l’onglet Releases ci-contre.',
    ],
    command: 'git tag v1.0.0 && git push origin v1.0.0',
    image: '/src/assets/images/tailscale_step4_release_1797115614961.jpg',
    caption: 'Page GitHub Releases regroupant l’installeur Windows EXE et l’APK Android',
  },
];

const RELEASE_CHANGES = [
  'Authentification locale sécurisée (username / mot de passe haché scrypt) et jetons signés pour Windows & Mobile',
  'Base de données SQLite locale (sysnest.db en mode WAL) avec synchronisation temps réel par WebSockets',
  'Tableau de bord analytique complet (CPU/RAM Windows, bande passante, stockage, journal unifié)',
  'Supervision Wi-Fi TP-Link, prises et ampoules Tapo, enceintes et routines Amazon Alexa',
  'Caméras IP Wi-Fi avec contrôles PTZ Pan/Tilt, vision nocturne, détection de mouvement et captures',
  'Serveur de streaming vidéo, lecteur de musique synchronisé et Cloud personnel sur disque local',
  'Application Android APK dédiée (mobile-android/) et installeur Windows Electron (desktop-windows/) compilés par GitHub Actions',
];

export const TailscaleView: React.FC<TailscaleViewProps> = ({ token, currentUser }) => {
  const [section, setSection] = useState<SectionTab>('guide');
  const [config, setConfig] = useState<TailscaleConfig | null>(null);
  const [connection, setConnection] = useState<TailscaleResponse['connection'] | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Admin Users Management
  const [users, setUsers] = useState<UserRow[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [userError, setUserError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<TailscaleResponse>('/api/tailscale', token).then((res) => {
      setConfig(res.config);
      setConnection(res.connection);
    });
    if (currentUser.role === 'admin') {
      apiFetch<UserRow[]>('/api/users', token).then(setUsers).catch(() => {});
    }
  }, [token, currentUser.role]);

  async function handleSaveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setSavedMsg(null);
    try {
      const updated = await apiFetch<TailscaleConfig>('/api/tailscale', token, {
        method: 'PUT',
        body: JSON.stringify(config),
      });
      setConfig(updated);
      setSavedMsg('Configuration Tailscale Funnel et GitHub enregistrée.');
      setTimeout(() => setSavedMsg(null), 3500);
    } finally {
      setSaving(false);
    }
  }

  function copyCmd(key: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    });
  }

  function downloadWindowsScript() {
    if (!config) return;
    const script = [
      '# Script de demarrage SysNest + Tailscale Funnel sur Windows',
      '$ErrorActionPreference = "Stop"',
      `Write-Host "Demarrage du serveur local SysNest (${config.windowsDataDir})..."`,
      'Start-Process -NoNewWindow -FilePath "npm" -ArgumentList "run start"',
      'Start-Sleep -Seconds 3',
      'tailscale up',
      `tailscale funnel --bg --https=${config.funnelPort} http://127.0.0.1:3000`,
      'tailscale funnel status',
      `Write-Host "Acces distant actif sur : https://${config.tailnetHostname}"`,
    ].join('\r\n');

    const blob = new Blob([script], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'start-sysnest-windows.ps1';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setUserError(null);
    try {
      await apiFetch('/api/users', token, {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername,
          displayName: newDisplay || newUsername,
          password: newPassword,
          role: newRole,
        }),
      });
      setNewUsername('');
      setNewDisplay('');
      setNewPassword('');
      const refreshed = await apiFetch<UserRow[]>('/api/users', token);
      setUsers(refreshed);
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erreur création compte.');
    }
  }

  async function handleDeleteUser(id: number) {
    await apiFetch(`/api/users/${id}`, token, { method: 'DELETE' });
    setUsers((prev) => prev.filter((u) => u.id !== id));
  }

  if (!config) {
    return <div className="h-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />;
  }

  const publicUrl = `https://${config.tailnetHostname}${config.funnelPort === 443 ? '' : `:${config.funnelPort}`}`;
  const funnelCmd = `tailscale funnel --bg --https=${config.funnelPort} http://127.0.0.1:3000`;
  const safeRepo = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(config.githubRepo)
    ? config.githubRepo
    : 'mon-compte/sysnest';
  const safeTag = config.releaseTag.replace(/[^a-zA-Z0-9._-]/g, '') || 'v1.0.0';
  const githubReleasePage = `https://github.com/${safeRepo}/releases/tag/${safeTag}`;
  const windowsExeUrl = `https://github.com/${safeRepo}/releases/download/${safeTag}/SysNest-Windows-${safeTag.replace(/^v/, '')}-x64.exe`;
  const androidApkUrl = `https://github.com/${safeRepo}/releases/download/${safeTag}/SysNest-Mobile-${safeTag}.apk`;

  return (
    <div className="space-y-8">
      {/* Live Connection Status Banner */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Connexion Tailscale Funnel &amp; Distribution Releases
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Hôte actuel : {connection?.currentHost} · IP : {connection?.clientIp || 'locale'} ·{' '}
            {connection?.detectedTailscale ? 'Tunnel Tailscale détecté' : 'Accès local / direct'}
          </p>
          <p className="text-xs text-slate-600 dark:text-slate-300 font-mono">
            URL externe configurée : {publicUrl}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={downloadWindowsScript}
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Script Windows (.ps1)
          </button>
          <a
            href={`/api/releases/notes?token=${encodeURIComponent(token)}`}
            download="RELEASE_NOTES.md"
            className="inline-flex items-center gap-2 px-3.5 py-2 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            Notes de version (.md)
          </a>
        </div>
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
          Paramètres Funnel &amp; Comptes
        </button>
      </div>

      {/* SECTION 1: Illustrated Step-by-Step Tailscale Guide with Photos */}
      {section === 'guide' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {GUIDE_STEPS.map((item) => (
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

      {/* SECTION 2: GitHub Releases (Windows EXE & Android APK) */}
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
              {/* Windows Package Card */}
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

              {/* Android APK Package Card */}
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

            {/* Complete Release Modifications Summary */}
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

      {/* SECTION 3: Tailscale Funnel Settings, PowerShell CLI & Multi-User Accounts */}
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
                    Nom d’hôte MagicDNS Tailscale
                  </label>
                  <input
                    type="text"
                    value={config.tailnetHostname}
                    onChange={(e) => setConfig({ ...config, tailnetHostname: e.target.value })}
                    className="w-full px-3.5 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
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

                <div className="grid grid-cols-2 gap-4">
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
                      ['exposeCloud', 'Cloud Personnel Local'],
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

          {/* Multi-User Access Control (Admin Only) */}
          {currentUser.role === 'admin' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-slate-500" />
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Comptes d’accès Windows &amp; Mobile
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Créez des identifiants dédiés pour vos téléphones ou membres du foyer (mots de passe hachés localement via scrypt).
                  </p>
                </div>
              </div>

              <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Identifiant</label>
                  <input
                    required
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    placeholder="ex. mobile_salon"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Nom affiché</label>
                  <input
                    value={newDisplay}
                    onChange={(e) => setNewDisplay(e.target.value)}
                    placeholder="Téléphone Perso"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Mot de passe</label>
                  <input
                    required
                    type="password"
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="6 car. min"
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Rôle</label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value as 'member' | 'admin')}
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="member">Membre</option>
                    <option value="admin">Administrateur</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Ajouter accès
                </button>
              </form>

              {userError && <div className="text-xs text-red-600 dark:text-red-400">{userError}</div>}

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-4">Username</th>
                      <th className="py-2 pr-4">Nom</th>
                      <th className="py-2 pr-4">Rôle</th>
                      <th className="py-2 pr-4">Créé le</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {users.map((u) => (
                      <tr key={u.id}>
                        <td className="py-2.5 pr-4 font-mono text-slate-900 dark:text-slate-100">{u.username}</td>
                        <td className="py-2.5 pr-4 text-slate-700 dark:text-slate-300">{u.displayName}</td>
                        <td className="py-2.5 pr-4 text-slate-600 dark:text-slate-400">
                          {u.role === 'admin' ? 'Administrateur' : 'Membre'}
                        </td>
                        <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {u.createdAt.slice(0, 10)}
                        </td>
                        <td className="py-2.5 text-right">
                          {u.id !== currentUser.id && (
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(u.id)}
                              className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                              aria-label={`Supprimer ${u.username}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
};

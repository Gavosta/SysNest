import React, { useState } from 'react';
import {
  Cloud,
  CloudOff,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  LogOut,
  Upload,
  Download,
  GitMerge,
  ShieldCheck,
  Cpu,
  Layers,
  SlidersHorizontal,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { GoogleSyncCounts, GoogleSyncStatus } from '../lib/useGoogleCloudSync';

interface GoogleSyncViewProps {
  authReady: boolean;
  googleUser: User | null;
  status: GoogleSyncStatus;
  autoSync: boolean;
  lastSyncedAt: string | null;
  lastActionSummary: string | null;
  error: string | null;
  counts: GoogleSyncCounts;
  localDeviceCount: number;
  localGroupCount: number;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onToggleAutoSync: (enabled: boolean) => void;
  onPushAll: (pruneRemoved: boolean) => Promise<void>;
  onPullAll: (pruneLocal: boolean) => Promise<void>;
  onMerge: () => Promise<void>;
}

function formatTime(iso: string | null): string {
  if (!iso) return 'Jamais';
  try {
    return new Date(iso).toLocaleString('fr-CA', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export const GoogleSyncView: React.FC<GoogleSyncViewProps> = ({
  authReady,
  googleUser,
  status,
  autoSync,
  lastSyncedAt,
  lastActionSummary,
  error,
  counts,
  localDeviceCount,
  localGroupCount,
  onSignIn,
  onSignOut,
  onToggleAutoSync,
  onPushAll,
  onPullAll,
  onMerge,
}) => {
  const [confirmReplaceCloud, setConfirmReplaceCloud] = useState(false);
  const [confirmReplaceLocal, setConfirmReplaceLocal] = useState(false);
  const busy = status === 'connecting' || status === 'syncing';

  const statusLabel =
    status === 'syncing'
      ? 'Synchronisation…'
      : status === 'connecting'
        ? 'Connexion Google…'
        : status === 'error'
          ? 'Erreur de synchro'
          : googleUser
            ? autoSync
              ? 'Synchronisation active'
              : 'Connecté (manuel)'
            : 'Non connecté';

  return (
    <div className="space-y-6">
      {/* Main Account Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-4 min-w-0">
            {googleUser?.photoURL ? (
              <img
                src={googleUser.photoURL}
                alt={googleUser.displayName || 'Compte Google'}
                referrerPolicy="no-referrer"
                className="h-12 w-12 rounded-xl object-cover ring-1 ring-slate-200 dark:ring-slate-700 shrink-0"
              />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-500/15 to-violet-500/20 text-sky-600 dark:text-cyan-300">
                {googleUser ? <Cloud className="h-6 w-6" /> : <CloudOff className="h-6 w-6" />}
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {googleUser
                    ? googleUser.displayName || 'Compte Google connecté'
                    : 'Synchronisation avec un compte Google'}
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    status === 'error'
                      ? 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                      : googleUser
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {busy && <RefreshCw className="h-3 w-3 animate-spin" />}
                  {statusLabel}
                </span>
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {googleUser
                  ? `${googleUser.email || ''} · Dernière synchro : ${formatTime(lastSyncedAt)}`
                  : 'Connectez votre compte Google pour sauvegarder et synchroniser vos appareils, groupes et paramètres sur tous vos postes.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!googleUser ? (
              <button
                type="button"
                disabled={!authReady || busy}
                onClick={() => void onSignIn()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-violet-500 px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50"
              >
                <Cloud className="h-4 w-4" />
                <span>{busy ? 'Connexion…' : 'Se connecter avec Google'}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSignOut()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-red-950/40 dark:hover:text-red-300 disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Déconnecter</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {lastActionSummary && !error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{lastActionSummary}</span>
          </div>
        )}
      </section>

      {/* Counts Comparison */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Appareils</span>
            <Cpu className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono">
            <span className="text-2xl font-bold text-slate-900 dark:text-slate-100">{localDeviceCount}</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              locaux · {googleUser ? `${counts.devices} cloud` : '—'}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Groupes personnalisés</span>
            <Layers className="h-4 w-4 text-violet-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-2 font-mono">
            <span className="text-2xl font-bold text-slate-900 dark:text-slate-100">{localGroupCount}</span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              locaux · {googleUser ? `${counts.groups} cloud` : '—'}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Paramètres</span>
            <SlidersHorizontal className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            {googleUser
              ? counts.hasPreferences
                ? 'Sauvegardés dans le cloud'
                : 'En attente du premier envoi'
              : 'Stockés en local uniquement'}
          </div>
        </div>
      </div>

      {/* Sync Controls (active when signed in) */}
      {googleUser && (
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Mode &amp; actions de synchronisation
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Les ajouts, renommages, modifications de pièces/groupes, suppressions et préférences d’interface sont propagés automatiquement.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 shrink-0">
              <span>Synchro automatique temps réel</span>
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => onToggleAutoSync(e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-sky-600"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 pt-2 md:grid-cols-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onMerge()}
              className="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-sky-200 bg-sky-50/70 p-4 text-left transition hover:bg-sky-100/70 disabled:opacity-50 dark:border-sky-900/70 dark:bg-sky-950/30 dark:hover:bg-sky-950/60"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-sky-900 dark:text-sky-200">
                <GitMerge className="h-4 w-4" />
                <span>Fusionner (recommandé)</span>
              </div>
              <p className="text-[11px] text-sky-800/80 dark:text-sky-300/80">
                Combine local et cloud sans rien supprimer.
              </p>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmReplaceCloud(true)}
              className="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-slate-200 bg-slate-50 p-4 text-left transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/60 dark:hover:bg-slate-800"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Upload className="h-4 w-4" />
                <span>Envoyer vers Google</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Copie exactement l’état local vers le cloud.
              </p>
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmReplaceLocal(true)}
              className="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-slate-200 bg-slate-50 p-4 text-left transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950/60 dark:hover:bg-slate-800"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                <Download className="h-4 w-4" />
                <span>Restaurer depuis Google</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Applique exactement les données du cloud ici.
              </p>
            </button>
          </div>

          {confirmReplaceCloud && (
            <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <span>
                Choisissez comment envoyer : conserver les éléments déjà présents dans le cloud ou remplacer entièrement le cloud par l’état local ?
              </span>
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReplaceCloud(false);
                    void onPushAll(false);
                  }}
                  className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white dark:bg-slate-100 dark:text-slate-900"
                >
                  Ajouter / mettre à jour
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReplaceCloud(false);
                    void onPushAll(true);
                  }}
                  className="cursor-pointer rounded-lg bg-amber-700 px-3 py-1.5 font-medium text-white"
                >
                  Remplacer le cloud
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplaceCloud(false)}
                  className="cursor-pointer rounded-lg border border-amber-300 px-3 py-1.5 font-medium dark:border-amber-800"
                >
                  Annuler
                </button>
              </div>
            </div>
          )}

          {confirmReplaceLocal && (
            <div className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <span>
                Choisissez comment restaurer : importer les éléments du cloud en gardant vos locaux ou aligner exactement ce poste sur le cloud ?
              </span>
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReplaceLocal(false);
                    void onPullAll(false);
                  }}
                  className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white dark:bg-slate-100 dark:text-slate-900"
                >
                  Importer sans supprimer
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmReplaceLocal(false);
                    void onPullAll(true);
                  }}
                  className="cursor-pointer rounded-lg bg-amber-700 px-3 py-1.5 font-medium text-white"
                >
                  Aligner sur le cloud
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplaceLocal(false)}
                  className="cursor-pointer rounded-lg border border-amber-300 px-3 py-1.5 font-medium dark:border-amber-800"
                >
                  Annuler
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Privacy & Scope Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div className="space-y-2 text-xs text-slate-600 dark:text-slate-400">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Données synchronisées &amp; confidentialité
            </h3>
            <p>
              <strong className="text-slate-800 dark:text-slate-200">Synchronisé :</strong>{' '}
              noms et pièces des appareils, ajouts/suppressions/modifications, modèles, adresses réseau locales, priorité QoS, groupes personnalisés et horaires, thème clair/sombre, barre minimaliste et configuration publique Tailscale.
            </p>
            <p>
              <strong className="text-slate-800 dark:text-slate-200">Jamais envoyé dans le cloud :</strong>{' '}
              mots de passe Tapo et RTSP, jetons Alexa / Home Assistant / Giga Hub, enregistrements vidéo et fichiers personnels. Chaque compte Google n’accède strictement qu’à ses propres données.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};

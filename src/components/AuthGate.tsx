import React, { useEffect, useState } from 'react';
import { Lock, Monitor, Smartphone, ShieldCheck, ArrowRight } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { AuthUser, ClientPlatform } from '../types';

interface AuthGateProps {
  platform: ClientPlatform;
  onPlatformChange: (p: ClientPlatform) => void;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

interface AuthStatusResponse {
  needsSetup: boolean;
  envPasscodeActive: boolean;
  hasUsers: boolean;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  platform,
  onPlatformChange,
  onAuthenticated,
}) => {
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<AuthStatusResponse>('/api/auth/status', null)
      .then((res) => {
        setStatus(res);
        if (res.needsSetup) {
          setUsername('admin');
          setDisplayName('Administrateur Maison');
        }
      })
      .catch(() => {
        setStatus({ needsSetup: false, envPasscodeActive: false, hasUsers: true });
      });
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!status) return;

    if (status.needsSetup && password !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = status.needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const body = status.needsSetup
        ? { username, displayName, password, platform }
        : { username, password, platform };

      const res = await apiFetch<{ token: string; user: AuthUser }>(endpoint, null, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur de connexion.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              SysNest
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Serveur local Windows · Accès Tailscale Funnel
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200">
            {status?.needsSetup ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
        </div>

        <div className="mb-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {status?.needsSetup
              ? 'Initialiser le compte administrateur local'
              : 'Connexion sécurisée au serveur maison'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {status?.needsSetup
              ? 'Définissez votre identifiant et mot de passe. Ils seront hachés localement dans la base SQLite de votre machine.'
              : 'Saisissez vos identifiants pour synchroniser vos appareils Windows et Mobile en temps réel.'}
          </p>
        </div>

        <div className="mb-5">
          <span className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
            Type de terminal connecté
          </span>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => onPlatformChange('Windows')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                platform === 'Windows'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Station Windows
            </button>
            <button
              type="button"
              onClick={() => onPlatformChange('Mobile')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                platform === 'Mobile'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              App Mobile
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="hub-username" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Nom d’utilisateur
            </label>
            <input
              id="hub-username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ex. admin"
              className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
          </div>

          {status?.needsSetup && (
            <div>
              <label htmlFor="hub-displayname" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Nom affiché
              </label>
              <input
                id="hub-displayname"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Administrateur Maison"
                className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>
          )}

          <div>
            <label htmlFor="hub-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Mot de passe
            </label>
            <input
              id="hub-password"
              type="password"
              autoComplete={status?.needsSetup ? 'new-password' : 'current-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="6 caractères minimum"
              className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
          </div>

          {status?.needsSetup && (
            <div>
              <label htmlFor="hub-confirm" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Confirmer le mot de passe
              </label>
              <input
                id="hub-confirm"
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Répétez le mot de passe"
                className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>
          )}

          {error && (
            <div role="alert" className="px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded-lg">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !status}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
          >
            <span>{submitting ? 'Vérification...' : status?.needsSetup ? 'Créer le compte et ouvrir' : 'Ouvrir la session'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        {status?.envPasscodeActive && (
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            Code d’accès serveur configuré via variable d’environnement pour le compte <span className="font-mono">admin</span>.
          </p>
        )}
      </div>
    </div>
  );
};

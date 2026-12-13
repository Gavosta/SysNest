import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageSquareText, Bell, Smartphone, Send, ShieldCheck, ExternalLink, Search } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PhoneApp, PhoneAppLaunchResult, PhoneNotification, PhoneSmsMessage } from '../types';

interface PhoneViewProps {
  token: string;
  messages: PhoneSmsMessage[];
  notifications: PhoneNotification[];
  apps: PhoneApp[];
  relayConnected: boolean;
  sendResult: { id: string; ok: boolean; error: string } | null;
  appLaunchResult: PhoneAppLaunchResult | null;
  onRelayStatus: (connected: boolean) => void;
}

function formatPhoneDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('fr-CA', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PhoneView({
  token,
  messages,
  notifications,
  apps,
  relayConnected,
  sendResult,
  appLaunchResult,
  onRelayStatus,
}: PhoneViewProps) {
  const [recipient, setRecipient] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingSendId, setPendingSendId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [screenFrame, setScreenFrame] = useState('');
  const [screenError, setScreenError] = useState('');
  const [appSearch, setAppSearch] = useState('');
  const [launchingPackage, setLaunchingPackage] = useState('');
  const [pendingLaunchId, setPendingLaunchId] = useState('');
  const [appLaunchMessage, setAppLaunchMessage] = useState('');
  const screenFrameUrl = useRef('');

  useEffect(() => {
    let active = true;
    void apiFetch<{ connected: boolean }>('/api/mobile/phone/status', token)
      .then((status) => {
        if (active) onRelayStatus(status.connected);
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : 'État du téléphone indisponible.');
      });
    return () => {
      active = false;
    };
  }, [onRelayStatus, token]);

  useEffect(() => {
    let active = true;
    let timer = 0;

    async function refreshScreen() {
      try {
        const response = await fetch('/api/mobile/phone/display', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        if (!response.ok) {
          let message = 'Ouvrez SysNest sur Android et activez le partage d’écran.';
          try {
            const body = await response.json() as { error?: unknown };
            if (typeof body.error === 'string') message = body.error;
          } catch {
            // Keep the actionable default message.
          }
          throw new Error(message);
        }
        const blob = await response.blob();
        if (!blob.type.startsWith('image/') || blob.size < 100) {
          throw new Error('Le téléphone a transmis une image d’écran invalide.');
        }
        if (!active) return;
        const nextUrl = URL.createObjectURL(blob);
        if (screenFrameUrl.current) URL.revokeObjectURL(screenFrameUrl.current);
        screenFrameUrl.current = nextUrl;
        setScreenFrame(nextUrl);
        setScreenError('');
      } catch (requestError) {
        if (!active) return;
        setScreenError(requestError instanceof Error ? requestError.message : 'Écran du téléphone indisponible.');
      } finally {
        if (active) timer = window.setTimeout(() => void refreshScreen(), 1500);
      }
    }

    if (relayConnected) void refreshScreen();
    else {
      setScreenFrame('');
      setScreenError('Connectez le téléphone Android pour afficher son écran.');
    }

    return () => {
      active = false;
      window.clearTimeout(timer);
      if (screenFrameUrl.current) URL.revokeObjectURL(screenFrameUrl.current);
      screenFrameUrl.current = '';
    };
  }, [relayConnected, token]);

  useEffect(() => {
    if (!sendResult || sendResult.id !== pendingSendId) return;
    setNotice(sendResult.ok ? 'SMS envoyé par le téléphone.' : 'Échec de l’envoi : ' + sendResult.error);
    setError(sendResult.ok ? '' : sendResult.error);
    setPendingSendId('');
  }, [pendingSendId, sendResult]);

  useEffect(() => {
    if (!appLaunchResult || appLaunchResult.id !== pendingLaunchId) return;
    setAppLaunchMessage(
      appLaunchResult.ok
        ? appLaunchResult.error ||
          `${apps.find((app) => app.packageName === appLaunchResult.packageName)?.label || 'Application'} ouverte sur Android.`
        : appLaunchResult.error || 'Android n’a pas pu ouvrir cette application.'
    );
    setLaunchingPackage('');
    setPendingLaunchId('');
  }, [appLaunchResult, apps, pendingLaunchId]);

  async function sendSms(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setNotice('');
    setError('');
    try {
      const result = await apiFetch<{ id: string }>('/api/mobile/phone/reply', token, {
        method: 'POST',
        body: JSON.stringify({ recipient, text }),
      });
      setPendingSendId(result.id);
      setNotice('Commande transmise au téléphone; envoi en cours.');
      setText('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Impossible d’envoyer ce SMS.');
    } finally {
      setSending(false);
    }
  }

  async function launchApp(app: PhoneApp) {
    setLaunchingPackage(app.packageName);
    setAppLaunchMessage('');
    try {
      const result = await apiFetch<{ id: string }>('/api/mobile/phone/apps/launch', token, {
        method: 'POST',
        body: JSON.stringify({ packageName: app.packageName }),
      });
      setPendingLaunchId(result.id);
      setAppLaunchMessage(`Demande d’ouverture envoyée à Android : ${app.label}.`);
    } catch (requestError) {
      setLaunchingPackage('');
      setAppLaunchMessage(requestError instanceof Error ? requestError.message : 'Impossible d’ouvrir cette application.');
    }
  }

  const matchingApps = apps.filter((app) =>
    `${app.label} ${app.packageName}`.toLowerCase().includes(appSearch.trim().toLowerCase())
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold">Téléphone</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Écran, applications, SMS et notifications Android
          </p>
        </div>
        <span className={`inline-flex w-fit items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium ${
          relayConnected
            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
        }`}>
          <span className={`h-2 w-2 rounded-full ${relayConnected ? 'bg-emerald-500' : 'bg-slate-400'}`} />
          {relayConnected ? 'Android connecté' : 'Android hors ligne'}
        </span>
      </header>

      <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-950 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
        <p className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="h-4 w-4 shrink-0" /> Relais éphémère et sécurisé
        </p>
        <p className="mt-1 text-xs leading-relaxed">
          Les captures d’écran, messages et notifications transitent uniquement par HTTPS/WebSocket et ne sont jamais enregistrés par SysNest.
          L’affichage est temporaire dans le navigateur; les SMS peuvent être retransmis depuis le stockage local du téléphone
          à chaque connexion. Les notifications relayées sont celles qui sont actives sur Android. Le téléphone doit rester
          connecté; aucun SMS n’est mis en file s’il est hors ligne. Utilisez une adresse HTTPS, par exemple Tailscale.
        </p>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Smartphone className="h-4 w-4" /> Écran du téléphone
          </h3>
          <div className="relative grid min-h-64 place-items-center overflow-hidden rounded-lg bg-slate-950">
            {screenFrame ? (
              <img src={screenFrame} alt="Écran Android partagé en direct" className="max-h-[70vh] max-w-full object-contain" />
            ) : (
              <p className="max-w-sm px-6 text-center text-xs text-slate-300">
                {relayConnected
                  ? screenError || 'En attente de l’écran Android…'
                  : 'Connectez le relais Android.'}
              </p>
            )}
            {screenFrame && screenError && (
              <span className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-[10px] text-amber-200">
                {screenError}
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Pour commencer, ouvrez l’application SysNest sur Android et choisissez « Partager l’écran ». Android demandera votre autorisation.
          </p>
        </section>

        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <ExternalLink className="h-4 w-4" /> Applications Android
            <span className="ml-auto text-[11px] font-normal text-slate-500">{apps.length}</span>
          </h3>
          <label className="relative block">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={appSearch}
              onChange={(event) => setAppSearch(event.target.value)}
              placeholder="Rechercher une application"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </label>
          {appLaunchMessage && <p role="status" className="text-xs text-sky-700 dark:text-sky-300">{appLaunchMessage}</p>}
          <div className="max-h-[42vh] space-y-1 overflow-y-auto">
            {matchingApps.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">
                {relayConnected ? 'Ouvrez l’onglet Téléphone pour synchroniser les applications Android.' : 'Connectez le relais Android pour charger les applications.'}
              </p>
            ) : matchingApps.map((app) => (
              <div key={app.packageName} className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 hover:bg-slate-50 dark:hover:bg-slate-950">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">{app.label}</p>
                  <p className="truncate text-[10px] text-slate-500">{app.packageName}</p>
                </div>
                <button
                  type="button"
                  disabled={!relayConnected || Boolean(launchingPackage)}
                  onClick={() => void launchApp(app)}
                  className="shrink-0 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {launchingPackage === app.packageName ? 'Ouverture…' : 'Ouvrir'}
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="grid gap-5 xl:grid-cols-2">
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <MessageSquareText className="h-4 w-4" /> SMS en direct
          </h3>
          <form onSubmit={(event) => void sendSms(event)} className="space-y-2">
            <input
              aria-label="Numéro du destinataire"
              type="tel"
              autoComplete="tel"
              value={recipient}
              onChange={(event) => setRecipient(event.target.value)}
              placeholder="Numéro de téléphone"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
            <textarea
              aria-label="Texte du SMS"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Votre message"
              rows={3}
              maxLength={5000}
              className="w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
            <button
              type="submit"
              disabled={!relayConnected || sending || !recipient.trim() || !text.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" /> Envoyer depuis Android
            </button>
          </form>

          {notice && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</p>}
          {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}

          <div className="max-h-[55vh] space-y-2 overflow-y-auto border-t border-slate-100 pt-3 dark:border-slate-800">
            {messages.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">Aucun SMS reçu pendant cette connexion.</p>
            ) : messages.map((message) => (
              <article key={message.sourceId} className="rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{message.address || 'Numéro inconnu'}</span>
                  <span className="text-slate-500">{message.direction === 'incoming' ? 'Reçu' : 'Envoyé'} · {formatPhoneDate(message.date)}</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words">{message.body}</p>
                <button
                  type="button"
                  onClick={() => setRecipient(message.address)}
                  disabled={!message.address}
                  className="mt-2 text-xs font-medium text-sky-700 hover:underline disabled:opacity-50 dark:text-sky-300"
                >
                  Répondre
                </button>
              </article>
            ))}
          </div>
        </section>

        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Bell className="h-4 w-4" /> Notifications Android
          </h3>
          <div className="max-h-[70vh] space-y-2 overflow-y-auto">
            {notifications.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500">Aucune notification reçue pendant cette connexion.</p>
            ) : notifications.map((notification) => (
              <article key={notification.sourceId} className="rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold">{notification.appName}</span>
                  <span className="shrink-0 text-slate-500">{formatPhoneDate(notification.date)}</span>
                </div>
                {notification.title && <p className="mt-1 font-medium">{notification.title}</p>}
                {notification.body && <p className="mt-1 whitespace-pre-wrap break-words text-slate-600 dark:text-slate-300">{notification.body}</p>}
              </article>
            ))}
          </div>
        </section>
      </div>

      <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
        <Smartphone className="mt-0.5 h-4 w-4 shrink-0" />
        Android nécessite SysNest comme application SMS par défaut et l’autorisation d’accès aux notifications.
        Sur iPhone, iOS ne permet pas aux apps tierces de lire les SMS ni les notifications d’autres apps; SysNest y
        affiche seulement les données Android relayées et ses propres notifications.
      </p>
    </div>
  );
}

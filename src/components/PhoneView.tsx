import { useEffect, useState, type FormEvent } from 'react';
import { MessageSquareText, Bell, Smartphone, Send, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { PhoneNotification, PhoneSmsMessage } from '../types';

interface PhoneViewProps {
  token: string;
  messages: PhoneSmsMessage[];
  notifications: PhoneNotification[];
  relayConnected: boolean;
  sendResult: { id: string; ok: boolean; error: string } | null;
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
  relayConnected,
  sendResult,
  onRelayStatus,
}: PhoneViewProps) {
  const [recipient, setRecipient] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [pendingSendId, setPendingSendId] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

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
    if (!sendResult || sendResult.id !== pendingSendId) return;
    setNotice(sendResult.ok ? 'SMS envoyé par le téléphone.' : 'Échec de l’envoi : ' + sendResult.error);
    setError(sendResult.ok ? '' : sendResult.error);
    setPendingSendId('');
  }, [pendingSendId, sendResult]);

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

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold">Téléphone</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            SMS et notifications Android en direct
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
          Les messages et notifications transitent uniquement par HTTPS/WebSocket et ne sont jamais enregistrés par SysNest.
          L’affichage est temporaire dans le navigateur; les SMS peuvent être retransmis depuis le stockage local du téléphone
          à chaque connexion. Les notifications relayées sont celles qui sont actives sur Android. Le téléphone doit rester
          connecté; aucun SMS n’est mis en file s’il est hors ligne. Utilisez une adresse HTTPS, par exemple Tailscale.
        </p>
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

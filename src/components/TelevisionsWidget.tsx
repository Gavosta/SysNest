import { useCallback, useEffect, useId, useState } from 'react';
import { LoaderCircle, Power, RefreshCw, Tv, Volume2, VolumeX } from 'lucide-react';
import type { FormEvent, ReactNode } from 'react';
import { apiFetch } from '../lib/api';
import type { TelevisionDevice } from '../types';

type TvAction = 'power_on' | 'power_off' | 'volume_up' | 'volume_down' | 'mute';

export function TelevisionsWidget({
  token,
  isAdmin,
}: {
  token: string;
  isAdmin: boolean;
}) {
  const formId = `tv-config-${useId().replace(/:/g, '')}`;
  const [televisions, setTelevisions] = useState<TelevisionDevice[]>([]);
  const [name, setName] = useState('');
  const [brand, setBrand] = useState<TelevisionDevice['brand']>('fire_tv');
  const [ipAddress, setIpAddress] = useState('');
  const [macAddress, setMacAddress] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadTelevisions = useCallback(async () => {
    try {
      setTelevisions(await apiFetch<TelevisionDevice[]>('/api/tvs', token));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Téléviseurs indisponibles.');
    }
  }, [token]);

  useEffect(() => {
    void loadTelevisions();
  }, [loadTelevisions]);

  async function addTelevision(event: FormEvent) {
    event.preventDefault();
    setBusy('add');
    setError('');
    setNotice('');
    try {
      await apiFetch<TelevisionDevice>('/api/tvs', token, {
        method: 'POST',
        body: JSON.stringify({ name, brand, ipAddress, macAddress }),
      });
      setName('');
      setIpAddress('');
      setMacAddress('');
      setNotice('Téléviseur enregistré.');
      await loadTelevisions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible d’enregistrer le téléviseur.');
    } finally {
      setBusy(null);
    }
  }

  async function runAction(tv: TelevisionDevice, action: TvAction) {
    const key = `${tv.id}:${action}`;
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await apiFetch<{ ok: boolean; state: 'on' | 'off' | null }>(`/api/tvs/${tv.id}/control`, token, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setNotice(`${tv.name} · commande envoyée.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Commande impossible pour ${tv.name}.`);
    } finally {
      setBusy(null);
    }
  }

  async function pairTelevision(tv: TelevisionDevice) {
    setBusy(`${tv.id}:pair`);
    setError('');
    setNotice('Acceptez la demande de connexion sur votre téléviseur Samsung.');
    try {
      await apiFetch<{ paired: boolean }>(`/api/tvs/${tv.id}/pair`, token, { method: 'POST' });
      setNotice(`${tv.name} est associé.`);
      await loadTelevisions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Association impossible pour ${tv.name}.`);
      setNotice('');
    } finally {
      setBusy(null);
    }
  }

  async function removeTelevision(tv: TelevisionDevice) {
    setBusy(`${tv.id}:delete`);
    setError('');
    try {
      await apiFetch<{ ok: boolean }>(`/api/tvs/${tv.id}`, token, { method: 'DELETE' });
      await loadTelevisions();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Impossible de retirer ${tv.name}.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
      {notice && <p role="status" className="rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">{notice}</p>}
      <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
        <span className="inline-flex items-center gap-2"><Tv className="h-4 w-4" /> {televisions.length} téléviseur(s)</span>
        <button type="button" onClick={() => void loadTelevisions()} disabled={busy !== null} aria-label="Actualiser les téléviseurs" className="rounded p-1 hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800">
          <RefreshCw className={`h-3.5 w-3.5 ${busy === 'load' ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {televisions.map((tv) => {
        const controlsDisabled = busy !== null || (tv.brand === 'samsung' && !tv.paired);
        return (
          <section key={tv.id} className="space-y-2 rounded-lg bg-slate-50 p-3 dark:bg-slate-950">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-slate-800 dark:text-slate-200">{tv.name}</p>
                <p className="text-[10px] text-slate-500">{tv.brand === 'fire_tv' ? 'Amazon Fire TV' : 'Samsung Smart TV'} · {tv.ipAddress}</p>
              </div>
              {isAdmin && (
                <button type="button" onClick={() => void removeTelevision(tv)} disabled={busy !== null} className="shrink-0 rounded px-2 py-1 text-[10px] text-red-600 hover:bg-red-100 disabled:opacity-40 dark:hover:bg-red-950/40">
                  Retirer
                </button>
              )}
            </div>
            {tv.brand === 'samsung' && !tv.paired && (
              isAdmin ? (
                <button type="button" onClick={() => void pairTelevision(tv)} disabled={busy !== null} className="inline-flex items-center gap-1.5 rounded-md bg-sky-700 px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-50">
                  {busy === `${tv.id}:pair` && <LoaderCircle className="h-3 w-3 animate-spin" />}
                  Associer · accepter sur la TV
                </button>
              ) : <p className="text-[10px] text-slate-500">Un administrateur doit associer cette TV; Wake-on-LAN reste disponible.</p>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                <TvButton label="Allumer" disabled={busy !== null} onClick={() => void runAction(tv, 'power_on')} icon={<Power className="h-3.5 w-3.5" />} />
                <TvButton label="Éteindre" disabled={controlsDisabled} onClick={() => void runAction(tv, 'power_off')} icon={<Power className="h-3.5 w-3.5" />} />
                <TvButton label="Volume −" disabled={controlsDisabled} onClick={() => void runAction(tv, 'volume_down')} icon={<Volume2 className="h-3.5 w-3.5" />} />
                <TvButton label="Volume +" disabled={controlsDisabled} onClick={() => void runAction(tv, 'volume_up')} icon={<Volume2 className="h-3.5 w-3.5" />} />
                <TvButton label="Muet" disabled={controlsDisabled} onClick={() => void runAction(tv, 'mute')} icon={<VolumeX className="h-3.5 w-3.5" />} />
              </div>
              {tv.brand === 'samsung' && isAdmin && tv.paired && (
                <button type="button" onClick={() => void pairTelevision(tv)} disabled={busy !== null} className="text-[10px] font-medium text-sky-700 hover:underline disabled:opacity-40 dark:text-sky-400">
                  Réassocier la TV Samsung
                </button>
              )}
            </div>
          </section>
        );
      })}
      {televisions.length === 0 && <p className="text-xs text-slate-500">Aucune TV configurée. Ajoutez une TV depuis le formulaire ci-dessous.</p>}
      {isAdmin && (
        <form onSubmit={(event) => void addTelevision(event)} className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          <label className="sr-only" htmlFor={`${formId}-name`}>Nom du téléviseur</label>
          <input id={`${formId}-name`} value={name} onChange={(event) => setName(event.target.value)} placeholder="Nom (ex. Salon)" required maxLength={80} className="min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
          <label className="sr-only" htmlFor={`${formId}-brand`}>Marque et type</label>
          <select id={`${formId}-brand`} value={brand} onChange={(event) => setBrand(event.target.value as TelevisionDevice['brand'])} className="min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900">
            <option value="fire_tv">Fire TV / Stick</option>
            <option value="samsung">Samsung Smart TV</option>
          </select>
          <label className="sr-only" htmlFor={`${formId}-ip`}>Adresse IP locale</label>
          <input id={`${formId}-ip`} value={ipAddress} onChange={(event) => setIpAddress(event.target.value)} placeholder="Adresse IP locale" required inputMode="decimal" className="min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
          <label className="sr-only" htmlFor={`${formId}-mac`}>Adresse MAC</label>
          <input id={`${formId}-mac`} value={macAddress} onChange={(event) => setMacAddress(event.target.value)} placeholder="Adresse MAC (Wake-on-LAN)" required className="min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900" />
          <button type="submit" disabled={busy !== null || !name.trim() || !ipAddress.trim() || !macAddress.trim()} className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-md bg-sky-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">
            {busy === 'add' && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            Ajouter une TV
          </button>
          <p className="col-span-2 text-[10px] text-slate-500">
            Fire TV : activez le débogage ADB et installez ADB sur le serveur SysNest. Samsung : appairage local requis; l’association est chiffrée sur le serveur. L’adresse IP doit être locale.
          </p>
        </form>
      )}
    </div>
  );
}

function TvButton({
  label,
  disabled,
  onClick,
  icon,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  icon: ReactNode;
}) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[10px] text-slate-700 hover:border-sky-400 hover:text-sky-700 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
      {icon}{label}
    </button>
  );
}

import React, { useState } from 'react';
import {
  Power,
  Lightbulb,
  Plug,
  Router,
  Speaker,
  Plus,
  Play,
  Trash2,
  X,
  Radio,
} from 'lucide-react';
import type { AlexaRoutine, DeviceBrand, DeviceCategory, HomeDevice, QosPriority } from '../types';

interface DomoticsViewProps {
  devices: HomeDevice[];
  routines: AlexaRoutine[];
  onUpdateDevice: (id: number, patch: Partial<HomeDevice>) => Promise<void>;
  onCreateDevice: (payload: {
    name: string;
    brand: DeviceBrand;
    category: DeviceCategory;
    room: string;
    ipAddress: string;
    macAddress: string;
    wifiBand: string;
  }) => Promise<void>;
  onDeleteDevice: (id: number) => Promise<void>;
  onRunRoutine: (id: number) => Promise<void>;
}

type FilterTab = 'all' | 'tapo' | 'network' | 'alexa';

export const DomoticsView: React.FC<DomoticsViewProps> = ({
  devices,
  routines,
  onUpdateDevice,
  onCreateDevice,
  onDeleteDevice,
  onRunRoutine,
}) => {
  const [filter, setFilter] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [runningRoutineId, setRunningRoutineId] = useState<number | null>(null);

  // Add Device form state
  const [newName, setNewName] = useState('');
  const [newBrand, setNewBrand] = useState<DeviceBrand>('tapo');
  const [newCategory, setNewCategory] = useState<DeviceCategory>('plug');
  const [newRoom, setNewRoom] = useState('Salon');
  const [newIp, setNewIp] = useState('192.168.1.82');
  const [newMac, setNewMac] = useState('50:91:E3:44:12:90');
  const [newBand, setNewBand] = useState('2.4 GHz');

  const query = search.trim().toLowerCase();
  const matchesSearch = (d: HomeDevice) =>
    !query ||
    d.name.toLowerCase().includes(query) ||
    d.room.toLowerCase().includes(query) ||
    d.ipAddress.toLowerCase().includes(query);

  const tapoDevices = devices.filter((d) => d.brand === 'tapo' && matchesSearch(d));
  const networkDevices = devices.filter(
    (d) => (d.brand === 'tplink' || d.brand === 'wifi_client' || d.brand === 'tapo' || d.brand === 'alexa' || d.brand === 'camera') && matchesSearch(d)
  );
  const alexaDevices = devices.filter((d) => d.brand === 'alexa' && matchesSearch(d));

  async function handleAddSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    await onCreateDevice({
      name: newName.trim(),
      brand: newBrand,
      category: newCategory,
      room: newRoom.trim() || 'Salon',
      ipAddress: newIp.trim() || '192.168.1.90',
      macAddress: newMac.trim() || '00:11:22:33:44:55',
      wifiBand: newBand,
    });
    setNewName('');
    setShowAddModal(false);
  }

  async function triggerRoutine(id: number) {
    setRunningRoutineId(id);
    try {
      await onRunRoutine(id);
    } finally {
      setRunningRoutineId(null);
    }
  }

  return (
    <div className="space-y-8">
      {/* Toolbar: Segmented Filter + Search + Add */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
          {(
            [
              { id: 'all', label: 'Vue complète' },
              { id: 'tapo', label: 'Accessoires Tapo' },
              { id: 'network', label: 'TP-Link & Wi-Fi' },
              { id: 'alexa', label: 'Alexa & Routines' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filter === t.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrer par nom, pièce ou IP..."
            className="w-full sm:w-56 px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
          />
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Ajouter appareil
          </button>
        </div>
      </div>

      {/* Tapo Accessories Section */}
      {(filter === 'all' || filter === 'tapo') && (
        <section className="space-y-4">
          <div className="flex items-baseline justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Accessoires TP-Link Tapo
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Prises connectées P110 · Ampoules L530 · Capteurs T100 sur Wi-Fi local
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {tapoDevices.filter((d) => d.isOn).length} / {tapoDevices.length} actifs
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {tapoDevices.map((d) => (
              <div
                key={d.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {d.category === 'bulb' ? (
                        <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      ) : d.category === 'sensor' ? (
                        <Radio className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                      ) : (
                        <Plug className="w-4 h-4 text-slate-700 dark:text-slate-300 shrink-0" />
                      )}
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {d.name}
                      </h3>
                    </div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                      <span>{d.room}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>{d.ipAddress}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onUpdateDevice(d.id, { isOn: !d.isOn })}
                    aria-label={`Basculer ${d.name}`}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      d.isOn
                        ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    {d.isOn ? 'Actif' : 'Arrêt'}
                  </button>
                </div>

                {d.category === 'bulb' && (
                  <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-slate-600 dark:text-slate-400">Luminosité</span>
                        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{d.brightness}%</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={100}
                        value={d.brightness}
                        onChange={(e) => onUpdateDevice(d.id, { brightness: Number(e.target.value), isOn: true })}
                        className="w-full accent-sky-700 cursor-pointer"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-xs mb-1">
                        <span className="text-slate-600 dark:text-slate-400">Température couleur</span>
                        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">{d.colorTemp} K</span>
                      </div>
                      <input
                        type="range"
                        min={2500}
                        max={6500}
                        step={100}
                        value={d.colorTemp}
                        onChange={(e) => onUpdateDevice(d.id, { colorTemp: Number(e.target.value) })}
                        className="w-full accent-amber-600 cursor-pointer"
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {d.isOn ? `${d.powerWatts} W` : '0.3 W veille'} · {d.signalDbm} dBm
                  </span>
                  <button
                    type="button"
                    onClick={() => onDeleteDevice(d.id)}
                    className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 p-1 cursor-pointer"
                    aria-label={`Supprimer ${d.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Alexa Connected & Routines */}
      {(filter === 'all' || filter === 'alexa') && (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Enceintes Amazon Alexa
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Supervision Echo locale &amp; volume
                </p>
              </div>
              <Speaker className="w-4 h-4 text-slate-400" />
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {alexaDevices.map((echo) => (
                <div key={echo.id} className="py-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{echo.name}</div>
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        {echo.room} · {echo.ipAddress} · {echo.wifiBand}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onUpdateDevice(echo.id, { isOn: !echo.isOn })}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                        echo.isOn
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {echo.isOn ? 'En ligne' : 'Muet'}
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-slate-500 dark:text-slate-400 w-14">Volume</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={echo.brightness}
                      onChange={(e) => onUpdateDevice(echo.id, { brightness: Number(e.target.value) })}
                      className="flex-1 accent-sky-700 cursor-pointer"
                    />
                    <span className="text-xs font-mono tabular-nums text-slate-700 dark:text-slate-300 w-9 text-right">
                      {echo.brightness}%
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Routines Alexa &amp; Automatisations
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Déclenchez vos scénarios depuis Windows ou Mobile pour piloter Tapo et caméras
              </p>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {routines.map((rt) => (
                <div key={rt.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {rt.name}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                      « {rt.triggerPhrase} » · {rt.echoDevice}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {rt.actionsSummary}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={runningRoutineId === rt.id}
                    onClick={() => triggerRoutine(rt.id)}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {runningRoutineId === rt.id ? 'Exécution...' : 'Exécuter'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* TP-Link Router & Wi-Fi Local Clients Table */}
      {(filter === 'all' || filter === 'network') && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Router className="w-4 h-4 text-slate-500" />
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Routeur TP-Link &amp; Appareils Wi-Fi locaux
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Adresses IP locales, bandes Wi-Fi, signal et priorité QoS synchronisés
                </p>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4">Appareil</th>
                  <th className="py-2.5 pr-4">Adresse IP</th>
                  <th className="py-2.5 pr-4">MAC</th>
                  <th className="py-2.5 pr-4">Bande</th>
                  <th className="py-2.5 pr-4 text-right">Signal</th>
                  <th className="py-2.5 pr-4 text-right">Débit</th>
                  <th className="py-2.5 pr-4">État</th>
                  <th className="py-2.5 text-right">Priorité QoS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {networkDevices.map((dev) => (
                  <tr key={dev.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {dev.name}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {dev.ipAddress}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {dev.macAddress}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {dev.wifiBand}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {dev.signalDbm} dBm
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {dev.bandwidthMbps} Mbps
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap">
                      <span
                        className={
                          dev.status === 'online'
                            ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                            : dev.status === 'standby'
                            ? 'text-amber-700 dark:text-amber-400 font-medium'
                            : 'text-red-700 dark:text-red-400 font-medium'
                        }
                      >
                        {dev.status === 'online' ? 'Connecté' : dev.status === 'standby' ? 'Restreint' : 'Hors ligne'}
                      </span>
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      <select
                        aria-label={`Priorité QoS pour ${dev.name}`}
                        value={dev.qosPriority}
                        onChange={(e) => onUpdateDevice(dev.id, { qosPriority: e.target.value as QosPriority })}
                        className="px-2 py-1 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200 cursor-pointer"
                      >
                        <option value="high">Prioritaire</option>
                        <option value="normal">Normal</option>
                        <option value="blocked">Bloqué</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Modal Add Device */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Enregistrer un équipement Wi-Fi local
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Nom de l’appareil</label>
                <input
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="ex. Tapo P110 — Cuisine"
                  className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Écosystème</label>
                  <select
                    value={newBrand}
                    onChange={(e) => setNewBrand(e.target.value as DeviceBrand)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="tapo">Tapo</option>
                    <option value="tplink">TP-Link Réseau</option>
                    <option value="alexa">Amazon Alexa</option>
                    <option value="wifi_client">Client Wi-Fi</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Catégorie</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value as DeviceCategory)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="plug">Prise P100/P110</option>
                    <option value="bulb">Ampoule L530</option>
                    <option value="sensor">Capteur T100</option>
                    <option value="echo">Enceinte Echo</option>
                    <option value="router">Routeur / Répéteur</option>
                    <option value="client">PC / Mobile / TV</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Pièce</label>
                  <input
                    value={newRoom}
                    onChange={(e) => setNewRoom(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Bande Wi-Fi</label>
                  <select
                    value={newBand}
                    onChange={(e) => setNewBand(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="2.4 GHz">2.4 GHz</option>
                    <option value="5 GHz">5 GHz</option>
                    <option value="Ethernet">Ethernet</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">IP Locale</label>
                  <input
                    value={newIp}
                    onChange={(e) => setNewIp(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Adresse MAC</label>
                  <input
                    value={newMac}
                    onChange={(e) => setNewMac(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 text-white rounded-lg cursor-pointer"
                >
                  Enregistrer
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

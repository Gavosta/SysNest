import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { UserPlus, Pencil, Trash2, Shield, Search, X, Check, KeyRound, Clock3 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { SelectionBar } from './SelectionBar';
import type { AuthUser, ConnectedClient, MediaPlayHistoryItem, UserAccount, UserRole } from '../types';

interface UsersViewProps {
  token: string;
  currentUser: AuthUser;
  connectedClients: ConnectedClient[];
  onCurrentUserUpdated: (user: AuthUser) => void;
}

export const UsersView: React.FC<UsersViewProps> = ({
  token,
  currentUser,
  connectedClients,
  onCurrentUserUpdated,
}) => {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [expandedHistoryUserId, setExpandedHistoryUserId] = useState<number | null>(null);
  const [mediaHistory, setMediaHistory] = useState<MediaPlayHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Add User Modal / Form State
  const [showAddModal, setShowAddModal] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [creating, setCreating] = useState(false);

  // Edit User Modal State
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [editUsername, setEditUsername] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('member');
  const [editPassword, setEditPassword] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Self Profile Update State
  const [profileDisplayName, setProfileDisplayName] = useState(currentUser.displayName);
  const [profilePassword, setProfilePassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    setProfileDisplayName(currentUser.displayName);
  }, [currentUser.displayName]);

  const loadUsers = useCallback(async () => {
    if (currentUser.role !== 'admin') return;
    setLoading(true);
    try {
      const list = await apiFetch<UserAccount[]>('/api/users', token);
      setUsers(list);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de charger les utilisateurs.',
      });
    } finally {
      setLoading(false);
    }
  }, [token, currentUser.role]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q)
      );
    });
  }, [users, search, roleFilter]);

  const selectableFilteredUsers = useMemo(
    () => filteredUsers.filter((u) => u.id !== currentUser.id),
    [filteredUsers, currentUser.id]
  );

  useEffect(() => {
    const validIds = new Set(users.filter((u) => u.id !== currentUser.id).map((u) => u.id));
    setSelectedUserIds((prev) => prev.filter((id) => validIds.has(id)));
  }, [users, currentUser.id]);

  const adminCount = useMemo(() => users.filter((u) => u.role === 'admin').length, [users]);
  const memberCount = useMemo(() => users.filter((u) => u.role === 'member').length, [users]);

  async function toggleMediaHistory(userId: number) {
    if (expandedHistoryUserId === userId) {
      setExpandedHistoryUserId(null);
      return;
    }
    setExpandedHistoryUserId(userId);
    setMediaHistory([]);
    setHistoryLoading(true);
    try {
      const history = await apiFetch<MediaPlayHistoryItem[]>(`/api/users/${userId}/media-history`, token);
      setMediaHistory(history);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de charger l’historique média.',
      });
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setCreating(true);
    try {
      await apiFetch<UserAccount>('/api/users', token, {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername,
          displayName: newDisplayName || newUsername,
          password: newPassword,
          role: newRole,
        }),
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setNewRole('member');
      setShowAddModal(false);
      await loadUsers();
      setFeedback({ type: 'ok', text: 'Utilisateur ajouté avec succès.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erreur lors de la création.',
      });
    } finally {
      setCreating(false);
    }
  }

  function openEditModal(u: UserAccount) {
    setEditingUser(u);
    setEditUsername(u.username);
    setEditDisplayName(u.displayName);
    setEditRole(u.role);
    setEditPassword('');
    setFeedback(null);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setFeedback(null);
    setSavingEdit(true);
    try {
      const updated = await apiFetch<UserAccount>(`/api/users/${editingUser.id}`, token, {
        method: 'PATCH',
        body: JSON.stringify({
          username: editUsername,
          displayName: editDisplayName,
          role: editRole,
          ...(editPassword ? { password: editPassword } : {}),
        }),
      });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      if (updated.id === currentUser.id) {
        onCurrentUserUpdated({
          id: updated.id,
          username: updated.username,
          displayName: updated.displayName,
          role: updated.role,
        });
      }
      setEditingUser(null);
      setFeedback({ type: 'ok', text: `Compte « ${updated.username} » mis à jour.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Impossible de modifier cet utilisateur.',
      });
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleDeleteUser(u: UserAccount) {
    setFeedback(null);
    try {
      await apiFetch(`/api/users/${u.id}`, token, { method: 'DELETE' });
      setUsers((prev) => prev.filter((item) => item.id !== u.id));
      setFeedback({ type: 'ok', text: `Compte « ${u.username} » supprimé.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Suppression impossible.',
      });
    }
  }

  async function handleBulkDeleteUsers() {
    if (selectedUserIds.length === 0) return;
    setFeedback(null);
    try {
      const res = await apiFetch<{ ok: boolean; deleted: number; deletedIds: number[] }>(
        '/api/users/bulk-delete',
        token,
        {
          method: 'POST',
          body: JSON.stringify({ ids: selectedUserIds }),
        }
      );
      const removed = new Set(res.deletedIds || selectedUserIds);
      setUsers((prev) => prev.filter((u) => !removed.has(u.id)));
      setSelectedUserIds([]);
      setFeedback({ type: 'ok', text: `${res.deleted} compte(s) utilisateur supprimé(s).` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Suppression groupée impossible.',
      });
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSavingProfile(true);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/profile', token, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: profileDisplayName,
          ...(profilePassword ? { password: profilePassword } : {}),
        }),
      });
      onCurrentUserUpdated(res.user);
      setProfilePassword('');
      if (currentUser.role === 'admin') {
        await loadUsers();
      }
      setFeedback({ type: 'ok', text: 'Votre profil et mot de passe ont été mis à jour.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erreur lors de la mise à jour du profil.',
      });
    } finally {
      setSavingProfile(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Header & Summary */}
      {currentUser.role === 'admin' && (
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Comptes enregistrés</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
              {users.length}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Administrateurs</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-sky-700 dark:text-sky-400 mt-1">
              {adminCount}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Membres du foyer</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
              {memberCount}
            </div>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Terminaux connectés</div>
            <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
              {connectedClients.length}
            </div>
          </div>
        </section>
      )}

      {feedback && (
        <div
          role="status"
          className={`px-4 py-3 text-xs font-medium rounded-lg border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900'
              : 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border-red-200 dark:border-red-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Admin Users Management Table */}
      {currentUser.role === 'admin' ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-sky-700 dark:text-sky-400" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Gestion des utilisateurs Windows &amp; Mobile
                </h2>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Ajoutez, modifiez ou réinitialisez les accès pour chaque membre et appareil connecté via Tailscale.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-sky-700 hover:bg-sky-800 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Ajouter un utilisateur</span>
            </button>
          </div>

          {/* Search & Filter */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Rechercher un identifiant ou nom..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
                />
              </div>

              {selectableFilteredUsers.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const allSelected = selectableFilteredUsers.every((u) =>
                      selectedUserIds.includes(u.id)
                    );
                    setSelectedUserIds(
                      allSelected ? [] : selectableFilteredUsers.map((u) => u.id)
                    );
                  }}
                  className="px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {selectableFilteredUsers.every((u) => selectedUserIds.includes(u.id))
                    ? 'Tout désélectionner'
                    : 'Tout sélectionner'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
              {(
                [
                  ['all', 'Tous'],
                  ['admin', 'Administrateurs'],
                  ['member', 'Membres'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setRoleFilter(val)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    roleFilter === val
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <SelectionBar
            selectedCount={selectedUserIds.length}
            totalVisibleCount={selectableFilteredUsers.length}
            allVisibleSelected={
              selectableFilteredUsers.length > 0 &&
              selectableFilteredUsers.every((u) => selectedUserIds.includes(u.id))
            }
            onToggleSelectAll={() => {
              const allSelected = selectableFilteredUsers.every((u) =>
                selectedUserIds.includes(u.id)
              );
              setSelectedUserIds(allSelected ? [] : selectableFilteredUsers.map((u) => u.id));
            }}
            onClearSelection={() => setSelectedUserIds([])}
            onDeleteSelected={handleBulkDeleteUsers}
          />

          {/* Users Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-3 w-8">
                    <input
                      type="checkbox"
                      aria-label="Sélectionner tous les comptes supprimables"
                      checked={
                        selectableFilteredUsers.length > 0 &&
                        selectableFilteredUsers.every((u) => selectedUserIds.includes(u.id))
                      }
                      disabled={selectableFilteredUsers.length === 0}
                      onChange={() => {
                        const allSelected =
                          selectableFilteredUsers.length > 0 &&
                          selectableFilteredUsers.every((u) => selectedUserIds.includes(u.id));
                        setSelectedUserIds(
                          allSelected ? [] : selectableFilteredUsers.map((u) => u.id)
                        );
                      }}
                      className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer disabled:opacity-40"
                    />
                  </th>
                  <th className="py-2.5 pr-4">Identifiant</th>
                  <th className="py-2.5 pr-4">Nom affiché</th>
                  <th className="py-2.5 pr-4">Rôle</th>
                  <th className="py-2.5 pr-4">Sessions actives</th>
                  <th className="py-2.5 pr-4">Créé le</th>
                  <th className="py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {loading && users.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      Chargement des comptes...
                    </td>
                  </tr>
                ) : filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      Aucun compte ne correspond à votre recherche.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const activeSessions = connectedClients.filter((c) => c.username === u.username);
                    const isSelf = u.id === currentUser.id;
                    const isChecked = selectedUserIds.includes(u.id);
                    return (
                      <React.Fragment key={u.id}>
                        <tr
                          className={`transition-colors ${
                            isChecked
                              ? 'bg-sky-50/70 dark:bg-sky-950/30'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                          }`}
                        >
                        <td className="py-3 pr-3">
                          <input
                            type="checkbox"
                            disabled={isSelf}
                            title={isSelf ? 'Session active protégée' : `Sélectionner ${u.username}`}
                            aria-label={`Sélectionner ${u.username}`}
                            checked={isChecked}
                            onChange={() => {
                              if (isSelf) return;
                              setSelectedUserIds((prev) =>
                                prev.includes(u.id)
                                  ? prev.filter((id) => id !== u.id)
                                  : [...prev, u.id]
                              );
                            }}
                            className="rounded border-slate-300 dark:border-slate-700 accent-sky-700 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="py-3 pr-4 font-mono font-medium text-slate-900 dark:text-slate-100">
                          {u.username}
                          {isSelf && (
                            <span className="ml-2 text-sky-700 dark:text-sky-400 font-sans font-normal">
                              · Vous
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-slate-700 dark:text-slate-300">{u.displayName}</td>
                        <td className="py-3 pr-4">
                          <span
                            className={
                              u.role === 'admin'
                                ? 'font-medium text-sky-700 dark:text-sky-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }
                          >
                            {u.role === 'admin' ? 'Administrateur' : 'Membre'}
                          </span>
                        </td>
                        <td className="py-3 pr-4 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {activeSessions.length > 0
                            ? `${activeSessions.length} (${activeSessions.map((s) => s.platform).join(', ')})`
                            : 'Hors ligne'}
                        </td>
                        <td className="py-3 pr-4 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {u.createdAt.slice(0, 10)}
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => toggleMediaHistory(u.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-md font-medium cursor-pointer"
                            >
                              <Clock3 className="w-3 h-3" />
                              <span>Historique</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-md font-medium cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Modifier</span>
                            </button>
                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => handleDeleteUser(u)}
                                className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                                aria-label={`Supprimer ${u.username}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        </tr>
                        {expandedHistoryUserId === u.id && (
                          <tr>
                            <td colSpan={7} className="px-8 py-3 bg-slate-50 dark:bg-slate-950/60">
                              <div className="font-medium text-slate-700 dark:text-slate-300 mb-2">
                                10 derniers titres distincts · {u.displayName}
                              </div>
                              {historyLoading ? (
                                <p className="text-slate-500 dark:text-slate-400">Chargement de l’historique...</p>
                              ) : mediaHistory.length === 0 ? (
                                <p className="text-slate-500 dark:text-slate-400">Aucune lecture enregistrée.</p>
                              ) : (
                                <div className="space-y-1.5">
                                  {mediaHistory.map((item) => (
                                    <div key={item.id} className="flex items-center justify-between gap-4">
                                      <span className="text-slate-800 dark:text-slate-200">
                                        {item.title} <span className="text-slate-500">· {item.type === 'music' ? 'Musique' : 'Vidéo'}</span>
                                      </span>
                                      <time className="font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                        {new Date(item.playedAt).toLocaleString()}
                                      </time>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Droits d’accès du compte
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
            Votre compte (<span className="font-mono">{currentUser.username}</span>) dispose du rôle Membre.
            Contactez un administrateur pour ajouter ou modifier d’autres utilisateurs.
          </p>
          <div className="mt-4">
            <button
              type="button"
              onClick={() => toggleMediaHistory(currentUser.id)}
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 rounded-lg cursor-pointer"
            >
              <Clock3 className="w-3.5 h-3.5" />
              {expandedHistoryUserId === currentUser.id ? 'Masquer mon historique' : 'Voir mon historique média'}
            </button>
            {expandedHistoryUserId === currentUser.id && (
              <div className="mt-3 space-y-2 text-xs">
                {historyLoading ? (
                  <p className="text-slate-500 dark:text-slate-400">Chargement de l’historique...</p>
                ) : mediaHistory.length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">Aucune lecture enregistrée.</p>
                ) : (
                  mediaHistory.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-4">
                      <span className="text-slate-800 dark:text-slate-200">
                        {item.title} <span className="text-slate-500">· {item.type === 'music' ? 'Musique' : 'Vidéo'}</span>
                      </span>
                      <time className="font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {new Date(item.playedAt).toLocaleString()}
                      </time>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Current User Self Profile & Password Update */}
      {currentUser.id > 0 && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-slate-500" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Mon compte et mot de passe
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Modifiez votre nom affiché ou changez le mot de passe de votre session (<span className="font-mono">{currentUser.username}</span>).
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveProfile} className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Nom affiché
              </label>
              <input
                type="text"
                required
                value={profileDisplayName}
                onChange={(e) => setProfileDisplayName(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Nouveau mot de passe (optionnel)
              </label>
              <input
                type="password"
                minLength={6}
                value={profilePassword}
                onChange={(e) => setProfilePassword(e.target.value)}
                placeholder="Laisser vide pour conserver l’actuel"
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{savingProfile ? 'Enregistrement...' : 'Mettre à jour mon compte'}</span>
            </button>
          </form>
        </section>
      )}

      {/* Modal: Create User */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Ajouter un utilisateur
              </h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Identifiant (username)
                </label>
                <input
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="ex. telephone_salon"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Nom affiché
                </label>
                <input
                  value={newDisplayName}
                  onChange={(e) => setNewDisplayName(e.target.value)}
                  placeholder="Téléphone Perso"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Mot de passe
                </label>
                <input
                  required
                  type="password"
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="6 caractères minimum"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Rôle
                </label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="member">Membre</option>
                  <option value="admin">Administrateur</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                >
                  {creating ? 'Création...' : 'Créer le compte'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Edit User */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Modifier l’utilisateur « {editingUser.username} »
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Identifiant (username)
                </label>
                <input
                  required
                  value={editUsername}
                  onChange={(e) => setEditUsername(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Nom affiché
                </label>
                <input
                  required
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Rôle
                </label>
                <select
                  value={editRole}
                  disabled={editingUser.id === currentUser.id}
                  onChange={(e) => setEditRole(e.target.value as UserRole)}
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-60"
                >
                  <option value="member">Membre</option>
                  <option value="admin">Administrateur</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Nouveau mot de passe (optionnel)
                </label>
                <input
                  type="password"
                  minLength={6}
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="Laisser vide pour conserver le mot de passe actuel"
                  className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="px-4 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 text-xs font-medium bg-sky-700 hover:bg-sky-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
                >
                  {savingEdit ? 'Enregistrement...' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

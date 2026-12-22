'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ProgramClanFilter } from '@/components/shared/ProgramClanFilter';
import { Loader2, Plus, Search, ShieldCheck, SlidersHorizontal, Trash2, UserPlus, Pencil, Ban, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';

import { apiClient } from '@/lib/services/api-client';
import { CoMentorPermissionsDrawer } from '@/components/shared/CoMentorPermissionsDrawer';
import { TablePagination } from '@/components/shared/TablePagination';
import { usePagination } from '@/lib/hooks/shared/usePagination';
import { useDebounce } from '@/lib/hooks/shared/useDebounce';
import {
  accessApi,
  type CustomRole,
  type DirectoryUser,
  type RoleCatalogEntry,
  type UserAccess,
} from '@/lib/services/access-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { Avatar } from '@/components/shared/Avatar';
import { Drawer } from '@/components/shared/Drawer';
import { useConfirm } from '@/lib/context/ConfirmContext';

type NamedOption = { id: string; name: string };

/** Reduce a list from the API to the id + name a picker needs. */
const toOptions = (list: unknown): NamedOption[] =>
  (Array.isArray(list) ? list.map((o: NamedOption) => ({ id: o.id, name: o.name })) : []);

const PERMISSION_GROUPS = [
  { label: 'Programs & curriculum', perms: ['program.create', 'program.manage', 'program.publish', 'cohort.manage', 'roadmap.author', 'roadmap.publish_local'] },
  { label: 'Intake', perms: ['intake.manage', 'assessment.author', 'invite.create'] },
  { label: 'People & clans', perms: ['clan.create', 'clan.manage_members', 'mentee.view', 'mentee.manage', 'mentee.add', 'user.manage'] },
  { label: 'Work', perms: ['task.assign', 'task.review', 'library.manage'] },
  { label: 'Community & rewards', perms: ['community.post', 'community.moderate', 'announcement.post', 'gamification.manage'] },
  { label: 'Platform', perms: ['analytics.view', 'access.manage', 'system.settings'] },
];
const prettyPerm = (p: string) => p.replace(/[._]/g, ' ');
const SCOPE_LABEL: Record<string, string> = { org: 'Organization-wide', program: 'A program', clan: 'A clan', self: 'The user only' };

/** Shows exactly what a selected role can do, so the admin grants with eyes open. */
function RolePermissionList({ role }: { role?: RoleCatalogEntry }) {
  if (!role) return null;
  const perms = role.permissions;
  return (
    <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-2.5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400 mb-1.5">What this role can do</p>
      {perms === '*' ? (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 dark:text-brand-300"><ShieldCheck className="w-3.5 h-3.5" /> Full access: every permission</span>
      ) : perms.length === 0 ? (
        <p className="text-xs text-slate-400">No permissions granted.</p>
      ) : (
        <div className="flex flex-wrap gap-1">
          {perms.map((p) => (
            <span key={p} className="px-1.5 py-0.5 rounded bg-card border border-slate-200 dark:border-slate-700 text-[11px] text-slate-600 dark:text-slate-300 capitalize">{prettyPerm(p)}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RolesAccessPage() {
  const [tab, setTab] = useState<'people' | 'roles'>('people');
  return (
    <div className="space-y-6">
      <div className="admin-page-heading">
        <h1 className="text-slate-900 mb-2 inline-flex items-center gap-2"><ShieldCheck className="w-6 h-6 text-brand-600" /> Roles &amp; Access</h1>
        <p className="text-slate-600">Grant scoped roles to people, and define your own custom roles. Changes take effect immediately.</p>
      </div>

      <div className="inline-flex gap-1 rounded-2xl border border-border bg-card p-1.5">
        {(['people', 'roles'] as const).map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-xl px-4 py-2.5 text-sm font-medium transition-colors ${tab === t ? 'bg-brand-600 text-white' : 'text-muted-foreground hover:bg-muted'}`}
          >
            {t === 'people' ? 'People & access' : 'Custom role templates'}
          </button>
        ))}
      </div>

      {tab === 'people' ? <PeopleTab /> : <CustomRolesTab />}
    </div>
  );
}

/* ─────────────────────────── People ─────────────────────────── */
const ROLE_TABS: { key: string; label: string; role?: string; status?: string }[] = [
  { key: '', label: 'All' },
  { key: 'admin', label: 'Admins', role: 'admin' },
  { key: 'mentor', label: 'Mentors', role: 'mentor' },
  { key: 'mentee', label: 'Mentees', role: 'mentee' },
  { key: 'blocked', label: 'Blocked', status: 'suspended' },
];

function PeopleTab() {
  const [query, setQuery] = useState('');
  const debouncedSearch = useDebounce(query, 350);
  const [roleFilter, setRoleFilter] = useState('');
  /**
   * On a workspace of a thousand people, "All" is a list nobody can act on.
   * Finding the members of one fellowship meant already knowing their names.
   */
  const [programId, setProgramId] = useState('');
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<DirectoryUser | null>(null);
  const [inviting, setInviting] = useState(false);
  const pagination = usePagination({ initialPage: 1, initialLimit: 20 });

  const activeTab = ROLE_TABS.find((t) => t.key === roleFilter) || ROLE_TABS[0];

  // Monotonic request token — only the latest in-flight fetch is allowed to
  // write state, so an earlier (e.g. page-3) response can never overwrite a
  // later (page-1) one. This is what kills the pagination "glitch".
  const reqRef = useRef(0);
  const load = useCallback(async () => {
    const token = ++reqRef.current;
    setLoading(true);
    try {
      const res = await accessApi.directory({
        search: debouncedSearch.trim() || undefined,
        role: activeTab.role,
        status: activeTab.status,
        programId: programId || undefined,
        page: pagination.page,
        limit: pagination.limit,
      });
      if (token !== reqRef.current) return; // superseded by a newer request
      setUsers(res.users);
      pagination.setTotal(res.total);
    } catch { if (token === reqRef.current) setUsers([]); }
    finally { if (token === reqRef.current) setLoading(false); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch, activeTab.role, activeTab.status, programId, pagination.page, pagination.limit]);

  // Single load effect. When the search/role filter changes we snap back to
  // page 1 FIRST (and skip this run) so we never fetch a now-out-of-range page;
  // the page change re-triggers the effect and fetches page 1 exactly once.
  const prevFilters = useRef({ s: debouncedSearch, r: roleFilter, p: programId });
  useEffect(() => {
    const changed = prevFilters.current.s !== debouncedSearch
      || prevFilters.current.r !== roleFilter
      || prevFilters.current.p !== programId;
    prevFilters.current = { s: debouncedSearch, r: roleFilter, p: programId };
    if (changed && pagination.page !== 1) { pagination.goToPage(1); return; }
    load();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="min-w-0">
        <div className="rounded-3xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search people by name or email…"
                className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card"
              />
            </div>
            <button onClick={() => setInviting(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 shrink-0">
              <UserPlus className="w-4 h-4" /> Invite
            </button>
          </div>

          {/* Role & Status filter */}
          <div className="mt-3 flex items-center gap-1 overflow-x-auto">
            {ROLE_TABS.map((t) => (
              <button key={t.key} onClick={() => setRoleFilter(t.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 ${roleFilter === t.key ? (t.key === 'blocked' ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400' : 'bg-brand-100 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300') : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
                {t.label}
              </button>
            ))}
            <span className="ml-auto text-xs text-slate-400 tabular-nums shrink-0">{pagination.total} {pagination.total === 1 ? 'person' : 'people'}</span>
          </div>

          {/*
            * Narrow to one programme. Somebody counts as being on it if they
            * are enrolled, belong to one of its clans in any capacity, or hold
            * a role scoped to it - an admin asking for "the people on Qantara"
            * means all three, not just the mentees.
            */}
          <div className="mt-3">
            <ProgramClanFilter
              labels={false}
              showClan={false}
              value={{ programId, clanId: '' }}
              onChange={(next) => setProgramId(next.programId)}
            />
          </div>

          {/* Adaptive height: the list grows with its content but is capped to the
              viewport MINUS the page header + card chrome + pagination, so the whole
              card always fits without the page itself scrolling (no double scrollbar,
              pagination always visible), and short/filtered lists stay compact instead
              of leaving a big empty gap. */}
          <div className="mt-4 divide-y divide-border">
            {loading ? (
              <div className="py-8 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
            ) : users.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-400">{query.trim() || roleFilter ? 'No matches.' : 'No users yet. Invite someone to get started.'}</p>
            ) : users.map((u) => {
              const isBlocked = u.status === 'suspended';
              return (
                <button
                  key={u.id}
                  aria-label={`Manage access for ${u.firstName} ${u.lastName}`}
                  onClick={() => setSelected(u)}
                  className={`w-full text-left px-2 py-2.5 rounded-lg flex items-center justify-between gap-2 ${selected?.id === u.id ? 'bg-brand-50 dark:bg-brand-500/15' : 'hover:bg-slate-50'}`}
                >
                  <Avatar name={`${u.firstName} ${u.lastName}`} src={u.profilePictureUrl} size="sm"/>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-900 truncate">{`${u.firstName} ${u.lastName}`.trim() || u.email}</p>
                    <p className="text-xs text-slate-500 truncate">{u.email} · {u.role}</p>
                  </div>
                  <span className="hidden sm:inline-flex rounded-full bg-muted px-3 py-1 text-xs capitalize">{u.role}</span>
                  <span className="text-xs font-medium text-brand-700">Manage access →</span>
                  {isBlocked && (
                    <span className="shrink-0 px-2 py-0.5 rounded text-[10px] font-semibold tracking-wide uppercase bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400 border border-rose-200 dark:border-rose-800/50">
                      Blocked
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {pagination.total > pagination.limit && (
            <TablePagination pagination={pagination} isLoading={loading} showPageSize={false} stack className="pt-3 mt-1 border-t border-slate-100" />
          )}
        </div>
      </div>
      {selected && <Drawer open onClose={() => setSelected(null)} title="Access details" subtitle="Review existing roles before changing access." width="lg"><AccessPanel key={selected.id} user={selected} onUpdated={load} /></Drawer>}


      {inviting && <InviteWithAccessDrawer onClose={() => setInviting(false)} onInvited={() => { setInviting(false); setQuery(''); load(); }} />}
    </div>
  );
}

function InviteWithAccessDrawer({ onClose, onInvited }: { onClose: () => void; onInvited: () => void }) {
  const [catalog, setCatalog] = useState<RoleCatalogEntry[]>([]);
  const [email, setEmail] = useState('');
  const [baseRole, setBaseRole] = useState<'mentor' | 'mentee'>('mentor');
  const [roleKey, setRoleKey] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [programs, setPrograms] = useState<{ id: string; name: string }[]>([]);
  const [clans, setClans] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    accessApi.roleCatalog().then(setCatalog).catch(() => {});
    apiClient.get<{ data?: unknown }>('/programs', { params: { limit: 100 } }).then((r) => setPrograms(toOptions(r.data))).catch(() => {});
    apiClient.get<{ data?: { clans?: unknown } }>('/clans').then((r) => setClans(toOptions(r.data?.clans || r.data))).catch(() => {});
  }, []);

  const role = catalog.find((r) => r.key === roleKey);
  const scopeLevel = role?.scope || 'org';
  const needsTarget = scopeLevel === 'program' || scopeLevel === 'clan';
  const builtIn = catalog.filter((r) => !r.custom);
  const custom = catalog.filter((r) => r.custom);

  const submit = async () => {
    if (!email.trim()) { toast.error('Enter an email'); return; }
    if (!roleKey) { toast.error('Pick a role to grant'); return; }
    if (needsTarget && !scopeId) { toast.error(`Select a ${scopeLevel}`); return; }
    setSaving(true);
    try {
      await accessApi.invite({
        email: email.trim(),
        baseRole,
        role: roleKey,
        scopeType: scopeLevel,
        scopeId: scopeLevel === 'self' ? null : needsTarget ? scopeId : null,
      });
      toast.success('Invite sent - the role applies when they register');
      onInvited();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not send invite')); }
    finally { setSaving(false); }
  };

  return (
    <Drawer open onClose={onClose} title="Invite someone" subtitle="They'll get the role automatically when they register"
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Cancel</button>
          <button onClick={submit} disabled={saving} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Send invite
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="person@example.com" className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Account type</label>
          <div className="grid grid-cols-2 gap-2">
            {(['mentor', 'mentee'] as const).map((r) => (
              <button key={r} type="button" onClick={() => setBaseRole(r)}
                className={`rounded-lg border px-3 py-2 text-sm capitalize ${baseRole === r ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/15 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                {r}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">Their base account; the role below is layered on top.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Role to grant</label>
          <select value={roleKey} onChange={(e) => { setRoleKey(e.target.value); setScopeId(''); }} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="">Select a role…</option>
            <optgroup label="Built-in">{builtIn.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</optgroup>
            {custom.length > 0 && <optgroup label="Custom">{custom.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</optgroup>}
          </select>
          {role && <p className="mt-1 text-xs text-slate-500">{role.description} · Scope: {SCOPE_LABEL[role.scope]}</p>}
          <RolePermissionList role={role} />
        </div>
        {needsTarget && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">{scopeLevel === 'program' ? 'Program' : 'Clan'}</label>
            <select value={scopeId} onChange={(e) => setScopeId(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
              <option value="">Select…</option>
              {(scopeLevel === 'program' ? programs : clans).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </div>
        )}
      </div>
    </Drawer>
  );
}

function AccessPanel({ user, onUpdated }: { user: DirectoryUser; onUpdated?: () => void }) {
  const confirm = useConfirm();
  const [access, setAccess] = useState<UserAccess | null>(null);
  const [loading, setLoading] = useState(true);
  const [granting, setGranting] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [permClanId, setPermClanId] = useState<string | null>(null);
  const userName = `${user.firstName} ${user.lastName}`.trim() || user.email;

  const load = useCallback(() => {
    setLoading(true);
    accessApi.userAccess(user.id).then(setAccess).catch(() => toast.error('Could not load access')).finally(() => setLoading(false));
  }, [user.id]);
  useEffect(load, [load]);

  const revoke = async (id: string) => {
    try { await accessApi.revoke(id); toast.success('Role revoked'); load(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Could not revoke')); }
  };

  const currentStatus = access?.user?.status || user.status || 'active';
  const isBlocked = currentStatus === 'suspended';

  const handleToggleBlock = async () => {
    if (isBlocked) {
      if (!(await confirm({
        title: `Unblock ${userName}?`,
        description: 'This user will be able to log in and access Pathment again.',
        confirmLabel: 'Unblock user',
        variant: 'default',
      }))) return;

      setBlocking(true);
      try {
        await accessApi.unblockUser(user.id);
        toast.success(`${userName} has been unblocked`);
        load();
        onUpdated?.();
      } catch (e) {
        toast.error(extractApiErrorMessage(e, 'Could not unblock user'));
      } finally {
        setBlocking(false);
      }
    } else {
      if (!(await confirm({
        title: `Block ${userName}?`,
        description: 'They will be logged out immediately and prevented from logging in or using Pathment until unblocked.',
        confirmLabel: 'Block user',
        variant: 'danger',
      }))) return;

      setBlocking(true);
      try {
        await accessApi.blockUser(user.id);
        toast.success(`${userName} has been blocked`);
        load();
        onUpdated?.();
      } catch (e) {
        toast.error(extractApiErrorMessage(e, 'Could not block user'));
      } finally {
        setBlocking(false);
      }
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="font-semibold text-slate-900 text-base">{userName}</h2>
            {isBlocked ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400 border border-rose-200 dark:border-rose-800/50">
                <Ban className="w-3.5 h-3.5" /> Blocked
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/50">
                <CheckCircle2 className="w-3.5 h-3.5" /> Active
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 mt-0.5">{user.email}</p>
        </div>
        <div className="flex items-center gap-2">
          {isBlocked ? (
            <button
              onClick={handleToggleBlock}
              disabled={blocking}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 dark:bg-slate-800 dark:border-slate-700 dark:text-emerald-400 dark:hover:bg-emerald-950/30 transition-colors disabled:opacity-50"
            >
              {blocking ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 text-emerald-600" />} Unblock user
            </button>
          ) : (
            <button
              onClick={handleToggleBlock}
              disabled={blocking}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50/50 px-3 py-2 text-sm font-medium text-rose-700 hover:bg-rose-100/70 dark:bg-rose-950/20 dark:border-rose-900/50 dark:text-rose-400 dark:hover:bg-rose-950/50 transition-colors disabled:opacity-50"
            >
              {blocking ? <Loader2 className="w-4 h-4 animate-spin" /> : <Ban className="w-4 h-4 text-rose-600" />} Block user
            </button>
          )}
          <button onClick={() => setGranting(true)} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 shrink-0">
            <UserPlus className="w-4 h-4" /> Grant role
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-10 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-brand-600" /></div>
      ) : (
        <div className="mt-5 space-y-5">
          <section>
            <h3 className="text-xs font-medium uppercase tracking-wide text-slate-400 mb-2">Granted roles</h3>
            {access && access.explicit.length > 0 ? (
              <div className="space-y-2">
                {access.explicit.map((a) => (
                  <div key={a.id} className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
                    <div>
                      <p className="text-sm font-medium text-slate-900">{a.roleLabel}</p>
                      <p className="text-xs text-slate-500">{a.scopeLabel}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      {a.role === 'co_mentor' && a.scopeType === 'clan' && a.scopeId && (
                        <button onClick={() => setPermClanId(a.scopeId)} className="p-1.5 rounded-md text-slate-400 hover:text-brand-600 hover:bg-brand-50" aria-label="Edit permissions" title="Edit co-mentor permissions"><SlidersHorizontal className="w-4 h-4" /></button>
                      )}
                      <button onClick={() => revoke(a.id)} className="p-1.5 rounded-md text-rose-500 hover:bg-rose-50" aria-label="Revoke"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
              </div>
            ) : <p className="text-sm text-slate-400">No directly-granted roles yet.</p>}
          </section>

          <section>
            <h3 className="text-xs font-medium uppercase tracking-wide text-slate-400 mb-2">From clans &amp; account (read-only)</h3>
            {access && access.derived.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {access.derived.map((d, i) => (
                  <span key={i} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">
                    {d.roleLabel} <span className="text-slate-400">· {d.scopeLabel}</span>
                  </span>
                ))}
              </div>
            ) : <p className="text-sm text-slate-400">None.</p>}
          </section>
        </div>
      )}

      {granting && <GrantDrawer user={user} onClose={() => setGranting(false)} onGranted={() => { setGranting(false); load(); }} />}
      {permClanId && (
        <CoMentorPermissionsDrawer clanId={permClanId} userId={user.id} name={userName} onClose={() => setPermClanId(null)} />
      )}
    </div>
  );
}

function GrantDrawer({ user, onClose, onGranted }: { user: DirectoryUser; onClose: () => void; onGranted: () => void }) {
  const [catalog, setCatalog] = useState<RoleCatalogEntry[]>([]);
  const [roleKey, setRoleKey] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [programs, setPrograms] = useState<{ id: string; name: string }[]>([]);
  const [clans, setClans] = useState<{ id: string; name: string }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    accessApi.roleCatalog().then(setCatalog).catch(() => {});
    apiClient.get<{ data?: unknown }>('/programs', { params: { limit: 100 } }).then((r) => setPrograms(toOptions(r.data))).catch(() => {});
    apiClient.get<{ data?: { clans?: unknown } }>('/clans').then((r) => setClans(toOptions(r.data?.clans || r.data))).catch(() => {});
  }, []);

  const role = catalog.find((r) => r.key === roleKey);
  const scopeLevel = role?.scope || 'org';
  const needsTarget = scopeLevel === 'program' || scopeLevel === 'clan';

  const grant = async () => {
    if (!roleKey) { toast.error('Pick a role'); return; }
    if (needsTarget && !scopeId) { toast.error(`Select a ${scopeLevel}`); return; }
    setSaving(true);
    try {
      await accessApi.grant({
        userId: user.id, role: roleKey, scopeType: scopeLevel,
        scopeId: scopeLevel === 'self' ? user.id : needsTarget ? scopeId : null,
      });
      toast.success('Role granted');
      onGranted();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not grant role')); }
    finally { setSaving(false); }
  };

  const builtIn = catalog.filter((r) => !r.custom);
  const custom = catalog.filter((r) => r.custom);

  return (
    <Drawer open onClose={onClose} title="Grant a role" subtitle={`To ${user.firstName} ${user.lastName}`.trim()}
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Cancel</button>
          <button onClick={grant} disabled={saving} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Grant
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Role</label>
          <select value={roleKey} onChange={(e) => { setRoleKey(e.target.value); setScopeId(''); }} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="">Select a role…</option>
            <optgroup label="Built-in">
              {builtIn.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </optgroup>
            {custom.length > 0 && (
              <optgroup label="Custom">
                {custom.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </optgroup>
            )}
          </select>
          {role && <p className="mt-1 text-xs text-slate-500">{role.description} · Scope: {SCOPE_LABEL[role.scope]}</p>}
          <RolePermissionList role={role} />
        </div>

        {needsTarget && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">{scopeLevel === 'program' ? 'Program' : 'Clan'}</label>
            <select value={scopeId} onChange={(e) => setScopeId(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
              <option value="">Select…</option>
              {(scopeLevel === 'program' ? programs : clans).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </div>
        )}
      </div>
    </Drawer>
  );
}

/* ─────────────────────────── Custom roles ─────────────────────────── */
function CustomRolesTab() {
  const confirm = useConfirm();
  const [roles, setRoles] = useState<CustomRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<CustomRole | 'new' | null>(null);

  const load = () => { setLoading(true); accessApi.listCustomRoles().then(setRoles).catch(() => {}).finally(() => setLoading(false)); };
  // First load: `loading` already starts true, so only the fetch runs here.
  useEffect(() => {
    accessApi.listCustomRoles().then(setRoles).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const remove = async (id: string) => {
    if (!(await confirm({ title: 'Delete this custom role?', variant: 'danger', confirmLabel: 'Delete' }))) return;
    try { await accessApi.deleteCustomRole(id); toast.success('Deleted'); load(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Could not delete')); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button onClick={() => setEditing('new')} className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
          <Plus className="w-4 h-4" /> New custom role
        </button>
      </div>
      {loading ? (
        <div className="py-16 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-brand-600" /></div>
      ) : roles.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-card p-12 text-center text-slate-400">No custom roles yet. Create one to bundle permissions your way.</div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {roles.map((r) => (
            <div key={r.id} className="rounded-2xl border border-slate-200 bg-card p-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-medium text-slate-900">{r.label}</p>
                  <p className="text-xs text-slate-500">{SCOPE_LABEL[r.scopeLevel]}</p>
                </div>
                <div className="flex items-center gap-1">
                  <button onClick={() => setEditing(r)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-500"><Pencil className="w-4 h-4" /></button>
                  <button onClick={() => remove(r.id)} className="p-1.5 rounded-md hover:bg-rose-50 text-rose-500"><Trash2 className="w-4 h-4" /></button>
                </div>
              </div>
              {r.description && <p className="mt-1.5 text-sm text-slate-500 line-clamp-2">{r.description}</p>}
              <p className="mt-3 text-xs text-slate-400">{r.permissions.length} permissions</p>
            </div>
          ))}
        </div>
      )}
      {editing && <CustomRoleDrawer role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function CustomRoleDrawer({ role, onClose, onSaved }: { role: CustomRole | null; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(role?.label || '');
  const [description, setDescription] = useState(role?.description || '');
  const [scopeLevel, setScopeLevel] = useState(role?.scopeLevel || 'org');
  const [perms, setPerms] = useState<string[]>(role?.permissions || []);
  const [saving, setSaving] = useState(false);

  const toggle = (p: string) => setPerms((prev) => prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]);

  const save = async () => {
    if (!label.trim()) { toast.error('Give the role a name'); return; }
    if (perms.length === 0) { toast.error('Pick at least one permission'); return; }
    setSaving(true);
    try {
      if (role) await accessApi.updateCustomRole(role.id, { label: label.trim(), description, scopeLevel, permissions: perms });
      else await accessApi.createCustomRole({ label: label.trim(), description, scopeLevel, permissions: perms });
      toast.success('Saved');
      onSaved();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not save')); }
    finally { setSaving(false); }
  };

  return (
    <Drawer open onClose={onClose} title={role ? 'Edit custom role' : 'New custom role'} width="lg"
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Name</label>
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. TA Lead" className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Description</label>
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Scope level</label>
          <select value={scopeLevel} onChange={(e) => setScopeLevel(e.target.value as CustomRole['scopeLevel'])} className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="org">Organization-wide</option>
            <option value="program">Per program</option>
            <option value="clan">Per clan</option>
            <option value="self">Self only</option>
          </select>
          <p className="mt-1 text-xs text-slate-500">Where this role is granted. It applies to that scope and everything beneath it.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-2">Permissions</label>
          <div className="space-y-4">
            {PERMISSION_GROUPS.map((g) => (
              <div key={g.label}>
                <p className="text-xs font-medium text-slate-500 mb-1.5">{g.label}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {g.perms.map((p) => (
                    <label key={p} className="flex items-center gap-2 text-sm text-slate-700 rounded-lg px-2 py-1 hover:bg-slate-50 cursor-pointer">
                      <input type="checkbox" checked={perms.includes(p)} onChange={() => toggle(p)} className="accent-brand-600" />
                      <span className="capitalize">{prettyPerm(p)}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Drawer>
  );
}

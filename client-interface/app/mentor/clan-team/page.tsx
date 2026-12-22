'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useClan, ALL_CLANS, isHistoricalCohortClan } from '@/lib/context/ClanContext';
import { Check, ChevronDown, ChevronUp, Crown, HandHeart, HeartHandshake, Inbox, Link2, Loader2, Search, Shield, SlidersHorizontal, Trash2, UserPlus, Users2, X, Copy, RefreshCw, History } from 'lucide-react';
import { toast } from 'sonner';

import { apiClient } from '@/lib/services/api-client';
import { clanApi } from '@/lib/services/clan-api';
import { completionApi } from '@/lib/services/program-completion-api';
import { clanRequestsApi } from '@/lib/services/clan-requests-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { formatRelativeTime } from '@/lib/utils/date';
import Link from 'next/link';
import { Drawer } from '@/components/shared/Drawer';
import { Avatar } from '@/components/shared/Avatar';
import { ClanAvatar } from '@/components/shared/ClanAvatar';
import { ClanAvatarEditor } from '@/components/shared/ClanAvatarEditor';
import { CoMentorPermissionsDrawer } from '@/components/shared/CoMentorPermissionsDrawer';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { IncomingTransfers, OutgoingTransfers } from '@/components/mentor/IncomingTransfers';
import { PushToPoolDrawer } from '@/components/shared/pool/PushToPoolDrawer';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { publicJoinBlockedMessage, publicJoinRequestLabel, publicJoinRequesterLocation, useClanPublicJoin } from '@/lib/hooks/mentor';
import { todayInZone } from '@/lib/utils/datetime';

interface Member {
  role: 'lead_mentor' | 'co_mentor' | 'core_team' | 'mentee';
  user: { id: string; firstName: string; lastName: string; email: string; role: string; profilePictureUrl?: string | null };
}
interface ClanDetail {
  kind?: 'cohort' | 'standing';
  frozenAt?: string | null;
  avatarUrl?: string | null;
  id: string;
  name: string;
  program?: { id: string; name: string };
  memberships: Member[];
  whatsappGroupLink?: string | null;
}
interface MyMembership {
  role: string;
  clan: { id: string; name: string; programId: string; status: string };
}

const ROLE_LABEL: Record<Member['role'], string> = {
  lead_mentor: 'lead mentor',
  co_mentor: 'co-mentor',
  core_team: 'core team',
  mentee: 'mentee',
};

const name = (u: { firstName: string; lastName: string; email: string }) => `${u.firstName} ${u.lastName}`.trim() || u.email;
const initials = (u: { firstName: string; lastName: string; email: string }) =>
  (`${u.firstName?.[0] || ''}${u.lastName?.[0] || ''}`.trim() || u.email[0] || '?').toUpperCase();

export default function ClanTeamPage() {
  const [memberships, setMemberships] = useState<MyMembership[]>([]);
  const [loading, setLoading] = useState(true);
  // The sidebar picker is the ONLY clan control. This page used to stack every
  // clan the mentor runs, one full roster after another, so picking "Viral Loop"
  // still left Core Team's 37 mentees above it — a wall to scroll past and a
  // contradiction of the control they had just used.
  const { clans, activeClanId } = useClan();

  useEffect(() => {
    clanApi.myMemberships()
      .then((r: any) => {
        const mine: MyMembership[] = (r.data?.memberships || [])
          .filter((m: any) => ['lead_mentor', 'co_mentor'].includes(m.role));
        setMemberships(mine);
      })
      .catch(() => toast.error('Could not load your clans'))
      .finally(() => setLoading(false));
  }, []);

  // 'All clans' is a deliberate choice, so it still shows every roster.
  const visible = useMemo(
    () => (activeClanId === ALL_CLANS ? memberships : memberships.filter((m) => m.clan.id === activeClanId)),
    [memberships, activeClanId]
  );
  const hiddenByClan = memberships.length - visible.length;
  const activeClanName = clans.find((c) => c.id === activeClanId)?.name ?? null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-slate-900 mb-2 inline-flex items-center gap-2"><Users2 className="w-6 h-6 text-brand-600" /> Clan Team</h1>
        <p className="text-slate-600">Add or remove mentees, co-mentors, and core-team members.</p>
      </div>

      {/* Requests waiting on YOU come before the clans themselves — an incoming
          mentee is a decision someone else is blocked on. */}
      <IncomingTransfers />
      <PendingCoverInvites />
      <OutgoingTransfers />

      {loading ? (
        <div className="py-20 flex justify-center"><Loader2 className="w-8 h-8 animate-spin text-brand-600" /></div>
      ) : memberships.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-card p-12 text-center text-slate-400">
          You&apos;re not part of any clan as a mentor yet.
        </div>
      ) : visible.length === 0 ? (
        // Selected a clan they mentor but hold no team role in. Say so rather
        // than rendering nothing.
        <div className="rounded-2xl border border-dashed border-slate-200 bg-card p-12 text-center text-slate-400">
          You don&apos;t manage a team in {activeClanName || 'this clan'}.
          {hiddenByClan > 0 && ` Switch clans in the sidebar to see your other ${hiddenByClan === 1 ? 'one' : hiddenByClan}.`}
        </div>
      ) : (
        <div className="space-y-5">
          {visible.map((m) => (
            <ClanTeamCard key={m.clan.id} clanId={m.clan.id} myRole={m.role} />
          ))}
        </div>
      )}
    </div>
  );
}

function ClanTeamCard({ clanId, myRole }: { clanId: string; myRole: string }) {
  const [clan, setClan] = useState<ClanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [addingMentees, setAddingMentees] = useState(false);
  const [permMember, setPermMember] = useState<Member | null>(null);
  const [canManageTeam, setCanManageTeam] = useState(myRole === 'lead_mentor');
  const [canAddMentees, setCanAddMentees] = useState(myRole === 'lead_mentor');
  // Handing the clan on survives a frozen cohort, so it is tracked separately
  // from canManageTeam, which does not.
  const [canHandOver, setCanHandOver] = useState(myRole === 'lead_mentor');
  const [canEditAvatar, setCanEditAvatar] = useState(myRole === 'lead_mentor' || myRole === 'co_mentor');
  const confirm = useConfirm();

  const [isEditingLink, setIsEditingLink] = useState(false);
  const [tempLink, setTempLink] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([
      clanApi.get(clanId),
      clanApi.myClanAccess(clanId).catch(() => null),
    ])
      .then(([clanRes, accessRes]: any[]) => {
        const clanData = clanRes.data?.clan || clanRes.data;
        setClan(clanData);
        setTempLink(clanData?.whatsappGroupLink || '');
        const access = accessRes?.data;
        if (access) {
          setCanManageTeam(Boolean(access.canManageTeam));
          setCanAddMentees(Boolean(access.canAddMentees));
          setCanHandOver(Boolean(access.canHandOver));
          setCanEditAvatar(Boolean(access.canEditAvatar));
        } else {
          setCanManageTeam(myRole === 'lead_mentor');
          setCanAddMentees(myRole === 'lead_mentor');
          setCanHandOver(myRole === 'lead_mentor');
          setCanEditAvatar(myRole === 'lead_mentor' || myRole === 'co_mentor');
        }
      })
      .catch(() => toast.error('Could not load clan'))
      .finally(() => setLoading(false));
  }, [clanId, myRole]);
  useEffect(load, [load]);

  const handleSaveLink = async () => {
    if (tempLink && !tempLink.startsWith('http://') && !tempLink.startsWith('https://')) {
      toast.error('Please enter a valid URL starting with http:// or https://');
      return;
    }
    setSavingLink(true);
    try {
      await clanApi.update(clanId, { whatsappGroupLink: tempLink.trim() || null });
      toast.success('WhatsApp group link updated successfully');
      setIsEditingLink(false);
      load();
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not update WhatsApp link'));
    } finally {
      setSavingLink(false);
    }
  };

  const members = clan?.memberships || [];

  /**
   * What each mentee did BEFORE this standing clan.
   *
   * Their work is not moved here — it stays in the clan where it happened, so
   * the completed programme's report and their certificate still account for
   * it. This is the read-only view of it, so a mentor continuing with somebody
   * can see what they already did without any of it counting as activity here.
   */
  const [priorByMentee, setPriorByMentee] = useState<Record<string, {
    certificate: { tier: string } | null;
    priorClans: { clanName: string | null; tasksAssigned: number; tasksCompleted: number; tasksUnfinished: number; openBlockers: number }[];
  }>>({});

  useEffect(() => {
    if (!clan || clan.kind !== 'standing') { setPriorByMentee({}); return; }
    let cancelled = false;
    completionApi.priorRecord(clan.id)
      .then((rows) => {
        if (cancelled) return;
        setPriorByMentee(Object.fromEntries(rows.map((r) => [r.menteeId, r])));
      })
      // Context is a bonus on this screen; never let it blank the roster.
      .catch(() => { if (!cancelled) setPriorByMentee({}); });
    return () => { cancelled = true; };
  }, [clan]);
  // People holding a mentor role here AND still learning here as a mentee. They
  // appear in two sections on purpose.
  const dualRole = new Set(
    members
      .filter((m) => m.role === 'mentee')
      .map((m) => m.user.id)
      .filter((id) => members.some((m) => m.role !== 'mentee' && m.user.id === id))
  );

  // Scoped to the role of the row you clicked: someone who is both a mentee and a
  // co-mentor here keeps the other role.
  // Offering this whole clan to the pool - the closing-cohort case.
  const [handingOverClan, setHandingOverClan] = useState(false);

  const remove = async (m: Member) => {
    const label = name(m.user);
    const asRole = ROLE_LABEL[m.role];
    if (!(await confirm({
      title: `Remove ${label} as ${asRole}?`,
      description: dualRole.has(m.user.id)
        ? `They'll keep their other role in this clan. Only ${asRole} is removed.`
        : "They'll be unassigned from this clan and can be placed again.",
      variant: 'danger',
      confirmLabel: 'Remove',
    }))) return;
    try { await clanApi.removeMember(clanId, m.user.id, m.role); toast.success('Removed'); load(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Could not remove')); }
  };

  if (loading) {
    return <div className="rounded-2xl border border-slate-200 bg-card p-6 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-brand-600" /></div>;
  }
  if (!clan) return null;

  const historical = isHistoricalCohortClan(clan);
  const HISTORICAL_TITLE = 'Completed programs are read-only';
  const lead = members.filter((m) => m.role === 'lead_mentor');
  const co = members.filter((m) => m.role === 'co_mentor');
  const core = members.filter((m) => m.role === 'core_team');
  const mentees = members.filter((m) => m.role === 'mentee');
  const menteeCount = mentees.length;

  const Person = ({ m, removable, managePerms }: { m: Member; removable: boolean; managePerms?: boolean }) => {
    const inner = (
      <>
        <Avatar name={name(m.user)} src={m.user.profilePictureUrl} initials={initials(m.user)} size="md" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-900 truncate">
            {name(m.user)}
            {dualRole.has(m.user.id) && (
              <span className="ml-2 align-middle rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                also {m.role === 'mentee' ? 'on the team' : 'a mentee here'}
              </span>
            )}
          </p>
          <p className="text-xs text-slate-500 truncate">{m.user.email}</p>
          {m.role === 'mentee' && priorByMentee[m.user.id] && (
            <PriorRecordLine record={priorByMentee[m.user.id]} />
          )}
        </div>
      </>
    );
    return (
    <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
      {/* Mentees link to their full profile; mentors have no mentee-profile page. */}
      {m.role === 'mentee' ? (
        <Link href={`/mentor/mentees/${m.user.id}`} className="flex items-center gap-3 min-w-0 flex-1 rounded-lg -mx-1 px-1 py-0.5 hover:bg-slate-50">
          {inner}
        </Link>
      ) : (
        <div className="flex items-center gap-3 min-w-0">{inner}</div>
      )}
      <div className="flex items-center gap-1 shrink-0">
        {managePerms && canManageTeam && (
          <button onClick={() => setPermMember(m)} disabled={historical} title={historical ? HISTORICAL_TITLE : 'Edit permissions'} className="p-1.5 rounded-md text-slate-400 hover:text-brand-600 hover:bg-brand-50 disabled:opacity-50" aria-label="Edit permissions"><SlidersHorizontal className="w-4 h-4" /></button>
        )}
        {removable && canManageTeam && (
          <button onClick={() => remove(m)} disabled={historical} title={historical ? HISTORICAL_TITLE : undefined} className="p-1.5 rounded-md text-rose-500 hover:bg-rose-50 disabled:opacity-50" aria-label={`Remove as ${ROLE_LABEL[m.role]}`}><Trash2 className="w-4 h-4" /></button>
        )}
      </div>
    </div>
    );
  };

  const Section = ({ icon, title, items, removable, managePerms }: { icon: React.ReactNode; title: string; items: Member[]; removable: boolean; managePerms?: boolean }) => (
    items.length === 0 ? null : (
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-slate-400 mb-2 inline-flex items-center gap-1.5">{icon} {title}</p>
        <div className="grid sm:grid-cols-2 gap-2">{items.map((m) => <Person key={m.user.id} m={m} removable={removable} managePerms={managePerms} />)}</div>
      </div>
    )
  );

  return (
    <div className="rounded-2xl border border-slate-200 bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 max-w-full">
          <ClanAvatar name={clan.name} src={clan.avatarUrl} size="lg" />
          <div className="min-w-0">
            <h2 className="font-semibold text-slate-900">{clan.name}</h2>
            <p className="text-sm text-slate-500">{clan.program?.name} · {menteeCount} mentee{menteeCount === 1 ? '' : 's'}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {canManageTeam && (
            <>
              <button onClick={() => setAddingMentees(true)} disabled={historical} title={historical ? HISTORICAL_TITLE : undefined} className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 dark:bg-brand-500/15 px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-100 disabled:opacity-50">
                <Users2 className="w-4 h-4" /> Add mentees
              </button>
              <button onClick={() => setAdding(true)} disabled={historical} title={historical ? HISTORICAL_TITLE : undefined} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
                <UserPlus className="w-4 h-4" /> Add to team
              </button>
            </>
          )}
          {!canManageTeam && canAddMentees && (
            <button onClick={() => setAddingMentees(true)} disabled={historical} title={historical ? HISTORICAL_TITLE : undefined} className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 dark:bg-brand-500/15 px-3 py-2 text-sm font-medium text-brand-700 hover:bg-brand-100 disabled:opacity-50">
              <Users2 className="w-4 h-4" /> Add mentees
            </button>
          )}
          {/*
            * Deliberately outside the manage-team branch, and never disabled
            * for a historical clan. A closed cohort is precisely when a mentor
            * needs this - the programme has ended and somebody else should
            * pick these people up - and it writes nothing to the clan: the
            * mentees stay in it, with their work, until another mentor takes
            * them. Riding on canManageTeam hid it on every frozen clan, which
            * is the only place it was ever meant to matter.
            */}
          {canHandOver && menteeCount > 0 && (
            <button onClick={() => setHandingOverClan(true)} title="Offer these mentees to another clan" className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
              <HandHeart className="w-4 h-4" /> Hand over clan
            </button>
          )}
          {!canManageTeam && !canAddMentees && !canHandOver && (
            <span className="text-xs text-slate-400">View only (co-mentor)</span>
          )}
        </div>
      </div>

      <PushToPoolDrawer
        open={handingOverClan}
        onClose={() => setHandingOverClan(false)}
        clanId={clan.id}
        clanName={clan.name}
        menteeCount={menteeCount}
      />

      {canEditAvatar && !historical && (
        <div className="mt-4">
          <ClanAvatarEditor
            clanId={clanId}
            name={clan.name}
            avatarUrl={clan.avatarUrl}
            onChanged={(avatarUrl) => setClan((prev) => (prev ? { ...prev, avatarUrl } : prev))}
          />
        </div>
      )}
      
      {/* WhatsApp Group Link Section */}
      {isEditingLink ? (
        <div className="mt-4 p-4 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 flex flex-col gap-3">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">WhatsApp Invite Link</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={tempLink}
              onChange={(e) => setTempLink(e.target.value)}
              placeholder="https://chat.whatsapp.com/..."
              className="flex-1 px-3 py-2 border border-slate-200 dark:border-slate-700 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500 text-slate-950 dark:text-slate-50"
              disabled={savingLink}
            />
            <div className="flex gap-2 shrink-0">
              <button
                onClick={handleSaveLink}
                disabled={savingLink || historical}
                title={historical ? HISTORICAL_TITLE : undefined}
                className="px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-brand-400 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5"
              >
                {savingLink && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Save
              </button>
              <button
                onClick={() => {
                  setIsEditingLink(false);
                  setTempLink(clan.whatsappGroupLink || '');
                }}
                disabled={savingLink}
                className="px-4 py-2 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-4 p-4 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 shrink-0">
              <Link2 className="w-5 h-5 text-emerald-600" />
            </div>
            <div className="min-w-0 flex-1">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">WhatsApp Group Link</h4>
              <p className="text-xs text-slate-500 truncate">
                {clan.whatsappGroupLink ? (
                  <a
                    href={clan.whatsappGroupLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-600 dark:text-emerald-500 hover:underline break-all"
                  >
                    {clan.whatsappGroupLink}
                  </a>
                ) : (
                  'No link set. Add one so your mentees can join your group.'
                )}
              </p>
            </div>
          </div>
          {canManageTeam && (
            <button
              onClick={() => setIsEditingLink(true)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              {clan.whatsappGroupLink ? 'Change Link' : 'Add Link'}
            </button>
          )}
        </div>
      )}

      {myRole === 'lead_mentor' && !(clan.frozenAt && clan.kind !== 'standing') && <PublicJoinLeadPanel clanId={clanId} onChanged={load} />}

      <div className="mt-5 space-y-5">
        <Section icon={<Crown className="w-3.5 h-3.5" />} title="Lead mentor" items={lead} removable={false} />
        <Section icon={<Shield className="w-3.5 h-3.5" />} title="Co-mentors" items={co} removable managePerms />
        <Section icon={<Users2 className="w-3.5 h-3.5" />} title="Core team" items={core} removable />
        <Section icon={<HeartHandshake className="w-3.5 h-3.5" />} title={`Mentees (${menteeCount})`} items={mentees} removable />
        {co.length === 0 && core.length === 0 && mentees.length === 0 && (
          <p className="text-sm text-slate-400">No members yet.</p>
        )}
      </div>

      {canManageTeam && <CrossClanSection clanId={clanId} clanName={clan.name} />}

      {canManageTeam && adding && <AddTeamMemberDrawer clanId={clanId} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); load(); }} />}
      {canAddMentees && addingMentees && <AddMenteesDrawer clanId={clanId} clanName={clan.name} standing={clan.kind === 'standing'} onClose={() => setAddingMentees(false)} onChanged={() => load()} />}
      {canManageTeam && permMember && <CoMentorPermissionsDrawer clanId={clanId} userId={permMember.user.id} name={name(permMember.user)} onClose={() => setPermMember(null)} onSaved={load} />}
    </div>
  );
}

/** Lead-mentor public joining link + pending join requests (drawer). */
function PublicJoinLeadPanel({ clanId, onChanged }: { clanId: string; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<{ id: string; name: string } | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const {
    state,
    requests,
    pendingCount,
    loading,
    busy,
    actingId,
    windowDraft,
    setWindowDraft,
    copyLink,
    generate,
    saveJoinWindow,
    disable,
    regenerate,
    approve,
    reject,
  } = useClanPublicJoin(clanId);

  const field = 'w-full rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500';
  // Same floor as cohort apply window: start cannot be before today; end cannot be before start or today.
  const todayStr = todayInZone();
  const endsMin = [windowDraft.startsDate, todayStr].filter(Boolean).sort().pop() as string;

  const onApprove = async (requestId: string) => {
    if (await approve(requestId)) onChanged?.();
  };

  const closeRejectModal = () => {
    setRejectTarget(null);
    setRejectNote('');
  };

  const confirmReject = async () => {
    if (!rejectTarget) return;
    const ok = await reject(rejectTarget.id, rejectNote);
    if (ok) {
      closeRejectModal();
      onChanged?.();
    }
  };

  const windowHint = state?.publicJoinWindowStatus && state.publicJoinWindowStatus !== 'active'
    ? `Window ${state.publicJoinWindowStatus}`
    : null;

  return (
    <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/80">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex-1 min-w-0 flex items-center gap-3 text-left rounded-xl px-1 py-0.5 hover:bg-slate-100/80"
        >
          <span className="w-10 h-10 rounded-xl bg-brand-100 text-brand-700 inline-flex items-center justify-center shrink-0">
            <Link2 className="w-5 h-5" />
          </span>
          <span className="min-w-0">
            <span className="text-sm font-semibold text-slate-900 block">Public clan joining</span>
            <span className="text-xs text-slate-500 mt-0.5 block">
              {open
                ? 'Anyone with the link can request to join. Membership still requires your approval.'
                : windowHint || (state?.publicJoinEnabled ? 'Public joining link is active.' : 'Expand to manage the joining link and window.')}
            </span>
          </span>
        </button>
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label={open ? 'Hide public joining details' : 'Show public joining details'}
            className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold shadow-sm transition-colors ${
              open
                ? 'border border-slate-200 bg-card text-slate-700 hover:bg-slate-50'
                : 'bg-brand-600 text-white hover:bg-brand-700'
            }`}
          >
            {open ? 'Hide details' : 'Show details'}
            {open ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
          </button>
          <button
            type="button"
            onClick={() => setRequestsOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <Inbox className="w-4 h-4 text-brand-600" />
            Join requests
            <span className={`min-w-5 h-5 px-1.5 rounded-full text-[11px] font-semibold inline-flex items-center justify-center ${
              pendingCount > 0 ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500'
            }`}>
              {pendingCount}
            </span>
          </button>
        </div>
      </div>

      {open && (
      <div className="px-4 pb-4 space-y-4">
      {loading ? (
        <div className="flex justify-center py-4"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
      ) : !state?.publicJoinAllowed ? (
        <p className="text-sm text-slate-600 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          Public joining has not been enabled for this clan by an administrator.
          Contact an administrator if this clan should use a public joining link.
        </p>
      ) : (
        <div className="space-y-3">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <p className="text-xs font-medium text-slate-500">
                Optional join window <span className="font-normal">· leave blank for no limit</span>
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={saveJoinWindow}
                className="text-xs font-medium text-brand-700 hover:text-brand-800 disabled:opacity-40"
              >
                {busy ? 'Saving…' : 'Save window'}
              </button>
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Starts</label>
                <input
                  type="date"
                  min={todayStr}
                  value={windowDraft.startsDate}
                  onChange={(e) => setWindowDraft({ startsDate: e.target.value })}
                  className={`${field} [color-scheme:light] dark:[color-scheme:dark]`}
                />
                <input type="time" value={windowDraft.startsTime} onChange={(e) => setWindowDraft({ startsTime: e.target.value })} className={`${field} mt-1.5`} />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">Ends</label>
                <input
                  type="date"
                  min={endsMin}
                  value={windowDraft.endsDate}
                  onChange={(e) => setWindowDraft({ endsDate: e.target.value })}
                  className={`${field} [color-scheme:light] dark:[color-scheme:dark]`}
                />
                <input type="time" value={windowDraft.endsTime} onChange={(e) => setWindowDraft({ endsTime: e.target.value })} className={`${field} mt-1.5`} />
              </div>
            </div>
            {state.publicJoinWindowStatus && state.publicJoinWindowStatus !== 'active' ? (
              <p className="text-xs text-amber-700 mt-2">
                Window {state.publicJoinWindowStatus}
              </p>
            ) : null}
          </div>

          {state.publicJoinEnabled && state.publicJoinUrl ? (
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                readOnly
                value={state.publicJoinUrl}
                className="flex-1 rounded-lg border border-slate-200 bg-card px-3 py-2 text-xs text-slate-700"
              />
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={copyLink} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  <Copy className="w-4 h-4" /> Copy
                </button>
                <button type="button" disabled={busy} onClick={regenerate} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-card px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                  <RefreshCw className="w-4 h-4" /> Regenerate
                </button>
                <button type="button" disabled={busy} onClick={disable} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50">
                  Disable
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-slate-600">
                {state.publicJoinLinkExists
                  ? 'Public joining is currently disabled.'
                  : 'No public joining link has been generated yet.'}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={generate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
                {state.publicJoinLinkExists ? 'Enable link' : 'Generate public joining link'}
              </button>
            </div>
          )}
        </div>
      )}
      </div>
      )}

      <Drawer
        open={requestsOpen}
        onClose={() => setRequestsOpen(false)}
        title="Join requests"
        subtitle={pendingCount === 0
          ? 'No pending requests right now'
          : `${pendingCount} pending`}
        width="md"
      >
        {pendingCount === 0 ? (
          <div className="py-10 text-center">
            <Inbox className="w-8 h-8 text-slate-300 mx-auto mb-2" />
            <p className="text-sm text-slate-500">You’re all caught up.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {typeof requests[0]?.seatsRemaining === 'number' ? (
              <p className="text-xs text-slate-500 px-0.5 pb-1">
                {requests[0].seatsRemaining} seat{requests[0].seatsRemaining === 1 ? '' : 's'} remaining
              </p>
            ) : null}
            {requests.map((req) => {
              const label = publicJoinRequestLabel(req);
              const acting = actingId === req.id;
              const blocked = publicJoinBlockedMessage(req);
              const location = publicJoinRequesterLocation(req);
              const u = req.user;
              const meta = [u?.currentOccupation, location].filter(Boolean).join(' · ');

              return (
                <div key={req.id} className="bg-card rounded-2xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <Avatar name={label} src={u?.profilePictureUrl} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-900 truncate">{label}</p>
                      <p className="text-xs text-slate-500 truncate mt-0.5">{u?.email}</p>
                      <p className="text-xs text-slate-400 mt-1">
                        Requested {formatRelativeTime(req.createdAt)}
                      </p>
                      {meta ? <p className="text-xs text-slate-600 mt-1 truncate">{meta}</p> : null}
                      {u?.emailVerified === false ? (
                        <p className="text-[11px] text-amber-700 mt-1">Email not verified</p>
                      ) : null}
                    </div>
                  </div>

                  {req.message ? (
                    <div className="rounded-lg bg-slate-50 px-3 py-2">
                      <p className="text-[11px] font-medium text-slate-400 mb-0.5">Applicant&apos;s message</p>
                      <p className="text-xs text-slate-700 whitespace-pre-wrap">“{req.message}”</p>
                    </div>
                  ) : null}

                  {blocked ? (
                    <p className="text-xs text-amber-800 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                      {blocked}
                    </p>
                  ) : null}

                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={acting}
                      onClick={() => setRejectTarget({ id: req.id, name: label })}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 text-xs font-medium hover:border-red-300 hover:text-red-600 disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={acting || Boolean(blocked)}
                      onClick={() => onApprove(req.id)}
                      title={blocked || undefined}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-medium hover:bg-emerald-100 disabled:opacity-50"
                    >
                      {acting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                      Approve
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Drawer>

      {rejectTarget ? (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h3 className="text-slate-900 text-lg font-semibold mb-1">Reject join request?</h3>
            <p className="text-slate-600 text-sm mb-4">
              {rejectTarget.name} can request again later unless you leave the link disabled.
              Add an optional note they will see in their notification.
            </p>
            <label htmlFor="join-reject-note" className="block text-xs font-medium text-slate-500 mb-1.5">
              Decision note <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="join-reject-note"
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value.slice(0, 2000))}
              placeholder="e.g. Clan is focusing on a different skill track this cohort…"
              rows={3}
              maxLength={2000}
              className="w-full border border-slate-200 rounded-xl p-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none mb-4"
            />
            <div className="flex gap-3 justify-end">
              <button
                type="button"
                onClick={closeRejectModal}
                disabled={actingId === rejectTarget.id}
                className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-sm hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmReject}
                disabled={actingId === rejectTarget.id}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm inline-flex items-center gap-2 disabled:opacity-50"
              >
                {actingId === rejectTarget.id ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Confirm rejection
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface CrossClan { id: string; kind: string; user: string | null; userId?: string | null; toClanId?: string | null; fromClan: string | null; toClan: string | null; note: string | null; status?: string; at: string }
interface MyCrossClan { id: string; kind: string; status: string; toClan: string | null; fromClan: string | null; note: string | null; at: string }

const KIND_LABEL: Record<string, string> = {
  cover: 'Cover',
  specialist: 'Specialist',
  co_mentee_access: 'Mentee access',
};

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-700',
  active: 'bg-emerald-100 text-emerald-700',
  declined: 'bg-slate-100 text-slate-500',
};
const STATUS_LABEL: Record<string, string> = { pending: 'Awaiting acceptance', active: 'Active', declined: 'Declined' };

/** A mentor's own inbox of cover requests addressed to them - accept or decline. */
function PendingCoverInvites() {
  const [rows, setRows] = useState<MyCrossClan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    clanRequestsApi.listMyCrossClan()
      .then((r: any) => setRows(r.data?.crossClan || []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  const respond = async (id: string, accept: boolean) => {
    setBusy(id);
    try {
      await clanRequestsApi.respondCrossClan(id, accept);
      toast.success(accept ? 'Accepted - you now have access' : 'Declined');
      load();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not respond')); }
    finally { setBusy(null); }
  };

  const pending = rows.filter((r) => r.status === 'pending');
  const active = rows.filter((r) => r.status === 'active');
  if (loading || (pending.length === 0 && active.length === 0)) return null;

  return (
    <div className="rounded-2xl border border-brand-200 bg-brand-50/60 dark:bg-brand-500/10 p-5 space-y-3">
      <p className="text-sm font-semibold text-slate-900 inline-flex items-center gap-2">
        <HeartHandshake className="w-4 h-4 text-brand-600" /> Cross-clan help for you
      </p>

      {pending.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-card px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-900">
              You’ve been asked to provide {(KIND_LABEL[r.kind] || r.kind).toLowerCase()} for <span className="font-semibold">{r.toClan || 'a clan'}</span>
            </p>
            {r.note && <p className="text-xs text-slate-500 mt-0.5">“{r.note}”</p>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={() => respond(r.id, true)} disabled={busy === r.id}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
              {busy === r.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />} Accept
            </button>
            <button onClick={() => respond(r.id, false)} disabled={busy === r.id}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-600 hover:border-rose-300 hover:text-rose-600 disabled:opacity-50">
              Decline
            </button>
          </div>
        </div>
      ))}

      {active.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-card px-4 py-2.5">
          <p className="text-sm text-slate-700">
            You’re currently providing {(KIND_LABEL[r.kind] || r.kind).toLowerCase()} for <span className="font-medium">{r.toClan || 'a clan'}</span>
          </p>
          <span className="text-[11px] rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5 shrink-0">Active</span>
        </div>
      ))}
    </div>
  );
}

/** Lead-mentor view: who is covering / helping THIS clan, plus a way to request cover. */
function CrossClanSection({ clanId, clanName }: { clanId: string; clanName: string }) {
  const [rows, setRows] = useState<CrossClan[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [permCover, setPermCover] = useState<CrossClan | null>(null);
  const confirm = useConfirm();

  const load = useCallback(() => {
    setLoading(true);
    clanRequestsApi.listCrossClan(clanId)
      .then((r: any) => setRows(r.data?.crossClan || []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [clanId]);
  useEffect(load, [load]);

  const remove = async (id: string, label: string) => {
    if (!(await confirm({ title: 'Remove cross-clan help?', description: `${label} will no longer be helping this clan.`, variant: 'danger', confirmLabel: 'Remove' }))) return;
    try { await clanRequestsApi.removeCrossClan(id); toast.success('Removed'); load(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Could not remove')); }
  };

  return (
    <div className="mt-6 border-t border-slate-100 pt-5">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-400 inline-flex items-center gap-1.5">
            <HeartHandshake className="w-3.5 h-3.5" /> Cover &amp; cross-clan help
          </p>
          <p className="text-xs text-slate-500 mt-1">Bring in a mentor from another clan to cover or lend a hand.</p>
        </div>
        <button onClick={() => setAdding(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 dark:bg-brand-500/15 px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-100 shrink-0">
          <UserPlus className="w-4 h-4" /> Request cover
        </button>
      </div>

      {loading ? (
        <div className="py-4 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-slate-400">No cover or cross-clan helpers right now.</p>
      ) : (
        <div className="grid sm:grid-cols-2 gap-2">
          {rows.map((c) => {
            const incoming = c.toClanId ? c.toClanId === clanId : c.toClan === clanName;
            // An active cover INTO this clan grants co_mentor here → its
            // permissions can be fine-tuned, just like a team co-mentor.
            const canTune = incoming && c.status === 'active' && !!c.userId;
            return (
              <div key={c.id} className="flex items-start justify-between rounded-xl border border-slate-200 px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium text-slate-900 truncate">{c.user || 'Someone'}</p>
                    <span className="text-[11px] rounded-full bg-slate-100 text-slate-600 px-1.5 py-0.5">{KIND_LABEL[c.kind] || c.kind}</span>
                    {c.status && c.status !== 'active' && (
                      <span className={`text-[11px] rounded-full px-1.5 py-0.5 ${STATUS_BADGE[c.status] || 'bg-slate-100 text-slate-500'}`}>{STATUS_LABEL[c.status] || c.status}</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 truncate">
                    {incoming ? 'Helping this clan' : `Lent to ${c.toClan || 'another clan'}`}
                    {c.fromClan ? ` · from ${c.fromClan}` : ''}
                  </p>
                  {c.note && <p className="text-xs text-slate-400 mt-0.5 truncate">{c.note}</p>}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {canTune && (
                    <button onClick={() => setPermCover(c)} className="p-1.5 rounded-md text-slate-400 hover:text-brand-600 hover:bg-brand-50" aria-label="Edit permissions" title="Edit permissions"><SlidersHorizontal className="w-4 h-4" /></button>
                  )}
                  <button onClick={() => remove(c.id, c.user || 'this person')} className="p-1.5 rounded-md text-rose-500 hover:bg-rose-50" aria-label="Remove"><Trash2 className="w-4 h-4" /></button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {adding && <AddCoverDrawer clanId={clanId} clanName={clanName} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); load(); }} />}
      {permCover && permCover.userId && (
        <CoMentorPermissionsDrawer clanId={clanId} userId={permCover.userId} name={permCover.user || undefined} onClose={() => setPermCover(null)} />
      )}
    </div>
  );
}

function AddCoverDrawer({ clanId, clanName, onClose, onAdded }: { clanId: string; clanName: string; onClose: () => void; onAdded: () => void }) {
  const [kind, setKind] = useState<'cover' | 'specialist' | 'co_mentee_access'>('cover');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ id: string; firstName: string; lastName: string; email: string; role: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<{ id: string; firstName: string; lastName: string; email: string } | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      setSearching(true);
      apiClient.get<any>('/messaging/users/search', { params: { q } })
        .then((r) => setResults(r.data?.users || []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const add = async () => {
    if (!picked) { toast.error('Pick a person'); return; }
    setSaving(true);
    try {
      await clanRequestsApi.createCrossClan({ kind, userId: picked.id, toClanId: clanId, note: note.trim() || undefined });
      toast.success(`${name(picked)} will help ${clanName}`);
      onAdded();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not request cover')); }
    finally { setSaving(false); }
  };

  return (
    <Drawer open onClose={onClose} title="Request cross-clan cover" subtitle={`Someone to help ${clanName}`}
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Cancel</button>
          <button onClick={add} disabled={saving || !picked} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Request
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Kind of help</label>
          <div className="grid grid-cols-3 gap-2">
            {(['cover', 'specialist', 'co_mentee_access'] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)}
                className={`rounded-lg border px-2 py-2 text-xs ${kind === k ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/15 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Who will help</label>
          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
              <div>
                <p className="text-sm font-medium text-slate-900">{name(picked)}</p>
                <p className="text-xs text-slate-500">{picked.email}</p>
              </div>
              <button onClick={() => setPicked(null)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-400"><X className="w-4 h-4" /></button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email…" className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-slate-100">
                {searching ? (
                  <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
                ) : results.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-400">{query.trim().length < 2 ? 'Type to search.' : 'No matches.'}</p>
                ) : results.map((u) => (
                  <button key={u.id} onClick={() => { setPicked(u); setResults([]); setQuery(''); }} className="w-full text-left px-2 py-2 rounded-lg hover:bg-slate-50">
                    <p className="text-sm font-medium text-slate-900">{name(u)}</p>
                    <p className="text-xs text-slate-500">{u.email} · {u.role}</p>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Note <span className="text-slate-400 font-normal">(optional)</span></label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="e.g. covering while I'm on leave next week" className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
        </div>
      </div>
    </Drawer>
  );
}

/** Lead-mentor: pull in people (including mentees of other clans), or invite a new one.
 *  Standing clans also offer a completed-clan filter with multi-select add. */
function AddMenteesDrawer({ clanId, clanName, standing = false, onClose, onChanged }: { clanId: string; clanName: string; standing?: boolean; onClose: () => void; onChanged: () => void }) {
  const { clans } = useClan();
  const [query, setQuery] = useState('');
  const [people, setPeople] = useState<{ id: string; name: string; email: string; role?: string; avatarUrl?: string | null; status?: string; placedClanId?: string | null; placedClanName?: string | null }[]>([]);
  /**
   * Whether to show only people who are still active in the organisation.
   *
   * Carrying somebody forward is the mentor's call, and a mentee who went quiet
   * during the programme is often exactly who a continuation is for — so they
   * are listed. Defaulting to active keeps the common case short, and the
   * toggle says plainly how many are being hidden.
   */
  const [onlyActive, setOnlyActive] = useState(true);
  /**
   * Unfinished work from the completed programme, offered after adding.
   *
   * Their history is NOT moved here — it stays in the clan where it happened,
   * so the final report and the certificate still account for it. The only
   * thing worth bringing across is work that never got finished, and that is
   * created as NEW assignments the mentor chooses.
   */
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviting, setInviting] = useState(false);
  // Standing only: filter mentees from a completed cohort clan the mentor ran.
  const [sourceClanId, setSourceClanId] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [alreadyHere, setAlreadyHere] = useState<Set<string>>(new Set());

  const completedClans = useMemo(
    () => clans.filter((c) => c.id !== clanId && c.kind !== 'standing' && c.frozenAt),
    [clans, clanId],
  );
  const fromCompletedClan = standing && Boolean(sourceClanId);

  const loadAvailable = useCallback((q: string) => {
    setLoading(true);
    clanApi.availableMembers(clanId, q || undefined)
      .then((r: any) => setPeople(r.data?.people || []))
      .catch(() => setPeople([]))
      .finally(() => setLoading(false));
  }, [clanId]);

  // Who is already a mentee here — used to hide them when picking from a completed clan.
  useEffect(() => {
    if (!standing) return;
    clanApi.get(clanId)
      .then((r: any) => {
        const memberships: Member[] = r.data?.clan?.memberships || r.data?.memberships || [];
        setAlreadyHere(new Set(memberships.filter((m) => m.role === 'mentee').map((m) => m.user.id)));
      })
      .catch(() => setAlreadyHere(new Set()));
  }, [standing, clanId]);

  useEffect(() => {
    if (fromCompletedClan) {
      setLoading(true);
      setSelected(new Set());
      clanApi.get(sourceClanId)
        .then((r: any) => {
          const memberships: Member[] = r.data?.clan?.memberships || r.data?.memberships || [];
          const mentees = memberships
            .filter((m) => m.role === 'mentee' && !alreadyHere.has(m.user.id))
            .map((m) => ({
              id: m.user.id,
              name: name(m.user),
              email: m.user.email,
              role: m.user.role,
              avatarUrl: (m.user as { profilePictureUrl?: string | null }).profilePictureUrl ?? null,
              status: (m.user as { status?: string }).status,
            }));
          setPeople(mentees);
        })
        .catch(() => setPeople([]))
        .finally(() => setLoading(false));
      return;
    }
    const t = setTimeout(() => loadAvailable(query.trim()), 250);
    return () => clearTimeout(t);
  }, [fromCompletedClan, sourceClanId, alreadyHere, query, loadAvailable]);

  const visiblePeople = useMemo(() => {
    if (!fromCompletedClan) return people;
    const q = query.trim().toLowerCase();
    // `status` is absent when talking to an API that has not been deployed yet;
    // treat unknown as active rather than hiding somebody who is fine.
    const pool = onlyActive
      ? people.filter((p) => (p.status ?? 'active') === 'active')
      : people;
    if (!q) return pool;
    return pool.filter((p) => p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q));
  }, [people, query, fromCompletedClan, onlyActive]);

  /** How many the active-only filter is holding back, for an honest label. */
  const hiddenInactiveCount = useMemo(() => (
    fromCompletedClan && onlyActive
      ? people.filter((p) => (p.status ?? 'active') !== 'active').length
      : 0
  ), [people, fromCompletedClan, onlyActive]);

  const add = async (p: { id: string; name: string }) => {
    setBusy(p.id);
    try {
      if (standing) await completionApi.addMentees(clanId, [p.id]);
      else await clanApi.addMember(clanId, p.id, 'mentee');
      toast.success(`${p.name} added to ${clanName}`);
      setPeople((prev) => prev.filter((x) => x.id !== p.id));
      setSelected((prev) => { const n = new Set(prev); n.delete(p.id); return n; });
      setAlreadyHere((prev) => new Set(prev).add(p.id));
      onChanged();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not add')); }
    finally { setBusy(null); }
  };

  const addSelected = async () => {
    const ids = visiblePeople.filter((p) => selected.has(p.id)).map((p) => p.id);
    if (!ids.length) { toast.error('Select at least one mentee'); return; }
    setBusy('batch');
    try {
      await completionApi.addMentees(clanId, ids);
      toast.success(`${ids.length} mentee${ids.length === 1 ? '' : 's'} added to ${clanName}`);
      // Their work follows them automatically now — adding somebody to a
      // standing clan continues their in-flight roadmaps and custom tasks,
      // resumed where they left off. The old "bring unfinished work across?"
      // prompt here is gone: it asked a question that always had the same
      // answer. Clans approved before that shipped are opted out and still
      // have the manual Continue work launcher.
      setPeople((prev) => prev.filter((p) => !ids.includes(p.id)));
      setSelected(new Set());
      setAlreadyHere((prev) => {
        const n = new Set(prev);
        ids.forEach((id) => n.add(id));
        return n;
      });
      onChanged();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not add')); }
    finally { setBusy(null); }
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const allVisibleSelected = visiblePeople.length > 0 && visiblePeople.every((p) => selected.has(p.id));
  const toggleAll = () => {
    if (allVisibleSelected) {
      setSelected((prev) => {
        const n = new Set(prev);
        visiblePeople.forEach((p) => n.delete(p.id));
        return n;
      });
      return;
    }
    setSelected((prev) => {
      const n = new Set(prev);
      visiblePeople.forEach((p) => n.add(p.id));
      return n;
    });
  };

  const invite = async () => {
    if (!inviteEmail.trim()) { toast.error('Enter an email'); return; }
    setInviting(true);
    try {
      await clanApi.inviteToClan(clanId, inviteEmail.trim());
      toast.success(`Invite sent to ${inviteEmail.trim()}`);
      setInviteEmail('');
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not send invite')); }
    finally { setInviting(false); }
  };

  const selectedCount = visiblePeople.filter((p) => selected.has(p.id)).length;

  return (
    <Drawer open onClose={onClose} title="Add mentees" subtitle={`Bring people into ${clanName}`}
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Close</button>
          {fromCompletedClan && (
            <button
              onClick={addSelected}
              disabled={busy === 'batch' || selectedCount === 0}
              className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {busy === 'batch' ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
              Add{selectedCount ? ` (${selectedCount})` : ''}
            </button>
          )}
        </div>
      }>
      <div className="space-y-5">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Invite someone new</label>
          <div className="flex gap-2">
            <input value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} type="email" placeholder="email@example.com"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); invite(); } }}
              className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
            <button onClick={invite} disabled={inviting} className="px-3 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
              {inviting && <Loader2 className="w-4 h-4 animate-spin" />} Invite
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-400">They get a magic-link to join this clan as a mentee.</p>
        </div>
        {standing && <p className="text-sm text-slate-500">You can also add people already in your organization. They keep other memberships and completed-clan work.</p>}

        <div className="pt-4 border-t border-slate-100 space-y-3">
          {standing && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">From completed clan</label>
              <SelectMenu
                ariaLabel="From completed clan"
                value={sourceClanId}
                onChange={(id) => { setSourceClanId(id); setQuery(''); setSelected(new Set()); }}
                options={[
                  { value: '', label: 'All available people' },
                  ...completedClans.map((c) => ({ value: c.id, label: c.name })),
                ]}
                placeholder={completedClans.length ? 'All available people' : 'No completed clans yet'}
                className="w-full"
              />
              {!completedClans.length && (
                <p className="mt-1 text-xs text-slate-400">Completed clans you mentored will appear here after program close.</p>
              )}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-sm font-medium text-slate-700">
                {fromCompletedClan ? 'Mentees from that clan' : <>Available people <span className="text-slate-400 font-normal">(including mentees of other clans)</span></>}
              </label>
              <div className="flex items-center gap-3">
                {fromCompletedClan && (
                  <button
                    type="button"
                    onClick={() => setOnlyActive((v) => !v)}
                    className="text-xs font-medium text-slate-500 hover:text-slate-700"
                    title="Whether to bring somebody forward is your call. Inactive mentees can be added too."
                  >
                    {onlyActive
                      ? `Active only${hiddenInactiveCount ? ` · show ${hiddenInactiveCount} more` : ''}`
                      : 'Showing everyone · active only'}
                  </button>
                )}
                {fromCompletedClan && visiblePeople.length > 0 && (
                  <button type="button" onClick={toggleAll} className="text-xs font-medium text-brand-600 hover:text-brand-700">
                    {allVisibleSelected ? 'Clear all' : 'Select all'}
                  </button>
                )}
              </div>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email…" className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
            {loading ? (
              <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
            ) : visiblePeople.length === 0 ? (
              <p className="py-6 text-center text-sm text-slate-400">No people{query ? ' match your search' : ' to add right now'}.</p>
            ) : visiblePeople.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 py-2">
                {fromCompletedClan ? (
                  <label className="flex min-w-0 flex-1 items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected.has(p.id)}
                      onChange={() => toggle(p.id)}
                      className="w-4 h-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500 shrink-0"
                    />
                    <Avatar src={p.avatarUrl ?? undefined} name={p.name} size="sm" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {p.name}
                        {p.status && p.status !== 'active' && (
                          // Shown rather than hidden: the mentor decides, but
                          // they should know what they are picking.
                          <span className="ml-2 align-middle rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 capitalize">
                            {p.status}
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{p.email}</p>
                    </div>
                  </label>
                ) : (
                  <>
                    <Avatar src={p.avatarUrl ?? undefined} name={p.name} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-900 truncate">
                        {p.name}
                        {p.role === 'mentor' && (
                          <span className="ml-2 align-middle rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">Mentor (will also learn here)</span>
                        )}
                        {p.placedClanId && (
                          <span className="ml-2 align-middle rounded-full bg-brand-50 px-1.5 py-0.5 text-[10px] font-medium text-brand-700">Also in {p.placedClanName}</span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{p.email}</p>
                    </div>
                    <button onClick={() => add(p)} disabled={busy === p.id} className="px-2.5 py-1.5 rounded-lg bg-brand-50 dark:bg-brand-500/15 text-brand-700 text-xs font-medium hover:bg-brand-100 disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0">
                      {busy === p.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />} Add
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>

          {/* ── Unfinished work, offered after adding ─────────────────── */}
        </div>
      </div>
    </Drawer>
  );
}

/**
 * One line of "what they did before this clan".
 *
 * Deliberately terse and deliberately separate from everything else on the row:
 * this is history from the completed programme, and none of it counts toward
 * what this clan measures. Saying where it came from is what keeps that clear.
 */
function PriorRecordLine({ record }: {
  record: {
    certificate: { tier: string } | null;
    priorClans: { clanName: string | null; tasksAssigned: number; tasksCompleted: number; tasksUnfinished: number; openBlockers: number }[];
  };
}) {
  const prior = record.priorClans[0];
  if (!prior && !record.certificate) return null;

  const bits: string[] = [];
  if (prior) {
    bits.push(`${prior.tasksCompleted}/${prior.tasksAssigned} done`);
    if (prior.tasksUnfinished > 0) bits.push(`${prior.tasksUnfinished} unfinished`);
    if (prior.openBlockers > 0) bits.push(`${prior.openBlockers} open blocker${prior.openBlockers === 1 ? '' : 's'}`);
  }

  return (
    <div className="mt-1.5 rounded-lg border border-slate-100 bg-slate-50/80 px-2 py-1.5 text-[10px] dark:border-slate-800 dark:bg-slate-900/50">
      <div className="flex flex-wrap items-center gap-1.5 text-slate-500 dark:text-slate-400">
        <History className="h-3 w-3 shrink-0 text-slate-400" aria-hidden />
        <span className="font-semibold text-slate-700 dark:text-slate-300">Previous program</span>
        <span className="rounded-full border border-slate-200 bg-card px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-slate-400 dark:border-slate-700">Read only</span>
        {prior?.clanName && <span className="truncate">{prior.clanName}</span>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-slate-500 dark:text-slate-400">
        {bits.map((bit) => <span key={bit}>{bit}</span>)}
        {record.certificate && (
          <span className="font-medium capitalize text-brand-700 dark:text-brand-300">Certificate · {record.certificate.tier}</span>
        )}
      </div>
    </div>
  );
}

function AddTeamMemberDrawer({ clanId, onClose, onAdded }: { clanId: string; onClose: () => void; onAdded: () => void }) {
  const [role, setRole] = useState<'co_mentor' | 'core_team'>('co_mentor');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ id: string; firstName: string; lastName: string; email: string; role: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<{ id: string; firstName: string; lastName: string; email: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      setSearching(true);
      // Consistent candidate pool: ANYONE active (mentor or mentee) not already
      // in this clan — the same source the admin picker uses.
      apiClient.get<any>(`/clans/${clanId}/candidates`, { params: { q } })
        .then((r) => setResults(r.data?.people || []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [query, clanId]);

  const add = async () => {
    if (!picked) { toast.error('Pick a person'); return; }
    setSaving(true);
    try {
      await clanApi.addMember(clanId, picked.id, role);
      toast.success(`Added ${name(picked)} as ${role === 'co_mentor' ? 'co-mentor' : 'core team'}`);
      onAdded();
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Could not add to team')); }
    finally { setSaving(false); }
  };

  return (
    <Drawer open onClose={onClose} title="Add to team" subtitle="Co-mentors help you run the clan"
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm">Cancel</button>
          <button onClick={add} disabled={saving || !picked} className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Add
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Role</label>
          <div className="grid grid-cols-2 gap-2">
            {(['co_mentor', 'core_team'] as const).map((r) => (
              <button key={r} type="button" onClick={() => setRole(r)}
                className={`rounded-lg border px-3 py-2 text-sm ${role === r ? 'border-brand-400 bg-brand-50 dark:bg-brand-500/15 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                {r === 'co_mentor' ? 'Co-mentor' : 'Core team'}
              </button>
            ))}
          </div>
          {role === 'co_mentor' && (
            <p className="mt-1.5 text-xs text-slate-400">Co-mentors get the same access as you by default. You can fine-tune their permissions after adding them.</p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">Person</label>
          {picked ? (
            <div className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2">
              <div>
                <p className="text-sm font-medium text-slate-900">{name(picked)}</p>
                <p className="text-xs text-slate-500">{picked.email}</p>
              </div>
              <button onClick={() => setPicked(null)} className="p-1.5 rounded-md hover:bg-slate-100 text-slate-400"><X className="w-4 h-4" /></button>
            </div>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email…" className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500" />
              </div>
              <div className="mt-2 max-h-56 overflow-y-auto divide-y divide-slate-100">
                {searching ? (
                  <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-brand-600" /></div>
                ) : results.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-400">{query.trim().length < 2 ? 'Type to search.' : 'No matches.'}</p>
                ) : results.map((u) => (
                  <button key={u.id} onClick={() => { setPicked(u); setResults([]); setQuery(''); }} className="w-full text-left px-2 py-2 rounded-lg hover:bg-slate-50">
                    <p className="text-sm font-medium text-slate-900">{name(u)}</p>
                    <p className="text-xs text-slate-500">{u.email} · {u.role}</p>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </Drawer>
  );
}

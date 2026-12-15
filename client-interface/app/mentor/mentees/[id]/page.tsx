'use client';
import { AttendanceHistoryCalendar } from '@/components/mentor/AttendanceHistoryCalendar';
import { ActiveFilters, ChipRow, FilterToggle, TypeChips, taskTypeOf, typeCounts, typeLabel } from '@/components/mentor/WorkFilters';

import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import {
  BookOpen,
  Calendar,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Mail,
  Phone,
  MessageSquare,
  Plus,
  PauseCircle,
  PlayCircle,
  Target,
  TrendingUp,
  TrendingDown,
  Minus,
  Flag,
  Check,
  User,
  Loader2,
  Star,
  ThumbsUp,
  ThumbsDown,
  AlertCircle,
  ChevronLeft,
  Trash2,
  Lock,
  HandHeart,
} from 'lucide-react';
import {
  useMenteeDetailPage,
  useMenteeProfile,
  type CohortRisk,
  type CohortMomentum,
} from '@/lib/hooks/mentor';
import { useAuth } from '@/lib/context/AuthContext';
import { useClan, isHistoricalMentorScope, ALL_CLANS } from '@/lib/context/ClanContext';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { useMenteeActivity } from '@/lib/hooks/mentor/useMenteeActivity';
import { frictionApi } from '@/lib/services/friction-api';
import { mentorApi } from '@/lib/services/mentor-api';
import { PushToPoolDrawer } from '@/components/shared/pool/PushToPoolDrawer';
import { ActivityCard } from '@/components/shared/ActivityCard';
import { DualProgress } from '@/components/mentor/DualProgress';
import { AISummaryPanel } from '@/components/mentor/AISummaryPanel';
import { PersonalityBars } from '@/components/mentor/PersonalityBars';
import { InsightsPanel } from '@/components/mentor/InsightsPanel';
import {
  OneOnOneDrawer,
  type OneOnOneData,
} from '@/components/mentor/OneOnOneDrawer';
import { AssignTaskDrawer } from '@/components/mentor/AssignTaskDrawer';
import { TaskDrawerById } from '@/components/mentor/TaskDrawerById';
import { NudgeButton } from '@/components/mentor/NudgeButton';
import { MoveMenteeButton } from '@/components/mentor/MoveMenteeButton';
import { CollaboratorsCard } from '@/components/mentor/CollaboratorsCard';
import { TracksPanel } from '@/components/mentor/TracksPanel';
import { Drawer } from '@/components/shared/Drawer';
import { Avatar } from '@/components/shared/Avatar';
import { MenteeRecordPanel } from '@/components/mentor/MenteeRecordPanel';
import { DayPlanner } from '@/components/mentee/DayPlanner';
import { ProgramPicture } from '@/components/shared/ProgramPicture';

// ── Small presentational helpers (current indigo/slate design system) ────────
const RISK_PILL: Record<
  CohortRisk,
  { label: string; className: string; dot: string }
> = {
  high: {
    label: 'At risk',
    className: 'bg-red-50 text-red-700 border-red-200',
    dot: 'bg-red-500',
  },
  watch: {
    label: 'Watch',
    className: 'bg-amber-50 text-amber-700 border-amber-200',
    dot: 'bg-amber-500',
  },
  low: {
    label: 'On track',
    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dot: 'bg-emerald-500',
  },
};

function RiskPill({ risk }: { risk: CohortRisk }) {
  const r = RISK_PILL[risk];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium ${r.className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${r.dot}`} />
      {r.label}
    </span>
  );
}

function MomentumPill({ momentum }: { momentum: CohortMomentum }) {
  if (momentum === 'up')
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
        <TrendingUp className="w-3.5 h-3.5" />
        Building
      </span>
    );
  if (momentum === 'down')
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600">
        <TrendingDown className="w-3.5 h-3.5" />
        Slipping
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
      <Minus className="w-3.5 h-3.5" />
      Steady
    </span>
  );
}

function MetricChip({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-card px-4 py-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">
        {value}
      </div>
    </div>
  );
}

const SEVERITY_CLASS: Record<string, string> = {
  high: 'bg-red-100 text-red-700',
  medium: 'bg-amber-100 text-amber-700',
  low: 'bg-slate-100 text-slate-600',
};

const STATUS_META: Record<string, { label: string; className: string }> = {
  submitted: { label: 'Submitted', className: 'bg-blue-100 text-blue-700' },
  under_review: {
    label: 'Under review',
    className: 'bg-blue-100 text-blue-700',
  },
  revision_needed: {
    label: 'Changes needed',
    className: 'bg-orange-100 text-orange-700',
  },
  changes_requested: {
    label: 'Changes needed',
    className: 'bg-orange-100 text-orange-700',
  },
  in_progress: {
    label: 'In progress',
    className: 'bg-brand-100 text-brand-700',
  },
  assigned: { label: 'Assigned', className: 'bg-slate-100 text-slate-600' },
  not_started: {
    label: 'Not started',
    className: 'bg-slate-100 text-slate-600',
  },
  completed: { label: 'Completed', className: 'bg-green-100 text-green-700' },
  cancelled: { label: 'Cancelled', className: 'bg-red-100 text-red-700' },
  rejected: { label: 'Rejected', className: 'bg-red-100 text-red-700' },
};

// The status filter on Work history: the stages a mentor asks about, each
// standing for the raw statuses that mean it.
type StatusFilter = 'all' | 'open' | 'review' | 'completed' | 'closed';
const STATUS_FILTERS: { key: StatusFilter; label: string; statuses: string[] | null }[] = [
  { key: 'all', label: 'All', statuses: null },
  { key: 'open', label: 'In progress', statuses: ['in_progress', 'assigned', 'not_started', 'revision_needed', 'changes_requested'] },
  { key: 'review', label: 'Waiting review', statuses: ['submitted', 'under_review'] },
  { key: 'completed', label: 'Completed', statuses: ['completed'] },
  { key: 'closed', label: 'Cancelled', statuses: ['cancelled', 'rejected'] },
];

function shortDate(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

// Order statuses so the work most needing attention surfaces first.
const STATUS_ORDER = [
  'submitted',
  'under_review',
  'revision_needed',
  'changes_requested',
  'in_progress',
  'assigned',
  'not_started',
  'completed',
  'cancelled',
  'rejected',
];

export default function MenteeDetail() {
  const [section, setSection] = useState('overview');
  const params = useParams();
  const router = useRouter();
  const menteeId = params.id as string;

  const {
    match,
    tasks,
    loadError,
    loading,
    completionLoading,
    rejectReason,
    showRejectModal,
    showCompleteConfirm,
    setRejectReason,
    setShowRejectModal,
    setShowCompleteConfirm,
    handleApproveCompletion,
    handleRejectCompletion,
    fetchMenteeDetails,
  } = useMenteeDetailPage(menteeId);

  const {
    summary: actSummary,
    dailySessions: actSessions,
    recentEvents: actEvents,
    loading: actLoading,
    days: actDays,
    setDays: setActDays,
    refetch: refetchActivity,
  } = useMenteeActivity(section === 'activity' ? menteeId : null);

  const { profile: insights, refetch: refetchProfile } =
    useMenteeProfile(menteeId);
  const { user } = useAuth();
  const { clans, activeClanId } = useClan();
  const historical = isHistoricalMentorScope(clans, activeClanId);
  const confirm = useConfirm();
  const selfName =
    `${user?.firstName || ''} ${user?.lastName || ''}`.trim() || 'You';
  const [frictionBusy, setFrictionBusy] = useState<string | null>(null);

  const onAcceptDelay = async (id: string) => {
    try {
      setFrictionBusy(id);
      await frictionApi.acceptDelay(id);
      await refetchProfile();
      toast.success('Delay accepted - counted in their favour');
    } catch {
      toast.error('Could not update the delay');
    } finally {
      setFrictionBusy(null);
    }
  };

  const onRejectDelay = async (id: string) => {
    const ok = await confirm({
      title: 'Reject this delay?',
      description:
        'It will be removed from the list and earn no fairness credit. Use this to clear duplicate or invalid requests.',
      confirmLabel: 'Reject',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      setFrictionBusy(id);
      await frictionApi.rejectDelay(id);
      await refetchProfile();
      toast.success('Delay rejected and removed');
    } catch {
      toast.error('Could not reject the delay');
    } finally {
      setFrictionBusy(null);
    }
  };

  const onResolveBlocker = async (id: string) => {
    try {
      setFrictionBusy(id);
      await frictionApi.resolveBlocker(id);
      await refetchProfile();
      toast.success('Roadblock resolved');
    } catch {
      toast.error('Could not resolve the roadblock');
    } finally {
      setFrictionBusy(null);
    }
  };

  const [loggingOneOnOne, setLoggingOneOnOne] = useState(false);
  const [assigningTask, setAssigningTask] = useState(false);
  // A clicked work-history task opens in the shared task drawer (like Clan Review).
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  // Work history filters, behind the funnel so the list keeps its room.
  const [showWorkFilters, setShowWorkFilters] = useState(false);
  const [workStatus, setWorkStatus] = useState<StatusFilter>('all');
  const [workType, setWorkType] = useState('all');

  // Full cohort-review attendance record for this mentee (every meeting they
  // were marked on, newest first) — same data as the cohort-review drawer.
  const [showPhone, setShowPhone] = useState(false);
  const [attOpen, setAttOpen] = useState(false);
  const [attLoading, setAttLoading] = useState(false);
  const [attHistory, setAttHistory] = useState<
    {
      sessionId: string;
      date: string | null;
      status: 'present' | 'absent' | 'excused';
      title: string | null;
    }[]
  >([]);
  const openAttendance = async () => {
    setAttOpen(true);
    setAttLoading(true);
    try {
      const r: any = await mentorApi.getMenteeAttendanceHistory(menteeId);
      setAttHistory(r?.data?.history ?? []);
    } catch {
      // eslint-disable-line @typescript-eslint/no-explicit-any
      setAttHistory([]);
    } finally {
      setAttLoading(false);
    }
  };

  // Pause / resume this mentee (paused = kept in clan, out of reports, gets
  // win-back reminders). pauseState comes back on the profile.
  const pauseState = (insights as any)?.pauseState as
    | { paused?: boolean }
    | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
  const [pauseBusy, setPauseBusy] = useState(false);
  // Handing this mentee on to whoever can take them (the handover pool).
  const [showHandover, setShowHandover] = useState(false);
  const togglePause = async () => {
    setPauseBusy(true);
    const clanId = activeClanId !== ALL_CLANS ? activeClanId : undefined;
    try {
      if (pauseState?.paused) {
        await mentorApi.resumeMentee(menteeId, clanId);
        toast.success('Mentee resumed');
      } else {
        await mentorApi.pauseMentee(menteeId, undefined, clanId);
        toast.success('Mentee paused — kept in the clan, out of reports');
      }
      await refetchProfile();
    } catch (err) {
      toast.error(extractApiErrorMessage(err, 'Could not update pause status'));
    } finally {
      setPauseBusy(false);
    }
  };

  const onSavePersonality = async (dims: Record<string, number>) => {
    await mentorApi.updatePersonality(menteeId, dims);
    await refetchProfile();
  };
  const onAddInsight = async (data: {
    kind: string;
    note: string;
    source: string;
  }) => {
    await mentorApi.addInsight(menteeId, data);
    await refetchProfile();
  };
  const onSaveNote = async (data: OneOnOneData) => {
    await mentorApi.addMeetingNote(menteeId, data);
    await refetchProfile();
  };
  const onAddCollaborator = async (data: { name: string; role: string }) => {
    await mentorApi.addCollaborator(menteeId, data);
    await refetchProfile();
  };
  const onRemoveCollaborator = async (id: string) => {
    await mentorApi.removeCollaborator(menteeId, id);
    await refetchProfile();
  };

  const SENTIMENT_CLASS: Record<string, string> = {
    positive: 'bg-emerald-100 text-emerald-700',
    neutral: 'bg-slate-100 text-slate-600',
    low: 'bg-amber-100 text-amber-700',
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-brand-600" />
      </div>
    );
  }

  if (!match) {
    // Say which of the three things actually happened. "Mentee not found" for a
    // 403 sent mentors looking for deleted data when the real cause was an
    // access rule, and gave them nothing to act on.
    const denied = loadError === 'forbidden';
    const broke = loadError === 'failed';
    return (
      <div className="text-center py-12">
        {denied ? (
          <Lock className="w-12 h-12 text-slate-300 mx-auto mb-3" />
        ) : (
          <User className="w-12 h-12 text-slate-300 mx-auto mb-3" />
        )}
        <p className="text-slate-800 font-medium">
          {denied
            ? 'You do not have access to this mentee'
            : broke
              ? 'Could not load this mentee'
              : 'Mentee not found'}
        </p>
        <p className="text-slate-500 text-sm mt-1 max-w-sm mx-auto">
          {denied
            ? 'They may have been moved to another clan, or your permissions for their clan changed. Ask an admin or their lead mentor if you need access.'
            : broke
              ? 'Something went wrong on our end. Try again in a moment.'
              : 'This mentee is not in any of your clans.'}
        </p>
        <div className="mt-4 flex items-center justify-center gap-3">
          {broke && (
            <button
              onClick={() => fetchMenteeDetails()}
              className="text-brand-600 hover:text-brand-700 text-sm font-medium"
            >
              Try again
            </button>
          )}
          <Link
            href="/mentor/mentees"
            className="text-brand-600 hover:text-brand-700 text-sm"
          >
            Back to Mentees
          </Link>
        </div>
      </div>
    );
  }

  const mentee = match.mentee;
  const enrollment = match.enrollment;
  const programLabel: string = insights?.program || enrollment?.program?.name || 'Program';
  const profile = mentee?.menteeProfile;
  const progress =
    insights?.absoluteProgress ??
    (parseFloat(enrollment?.overallProgressPercentage) || 0);

  const levelName = insights?.level || 'Level 1';
  const week = insights?.week ?? enrollment?.currentWeek ?? 1;
  const totalWeeks = insights?.totalWeeks || 0;

  // Work history groups (prefer computed grouping; fall back to raw task list).
  const grouped: Record<string, any[]> =
    insights?.tasksByStatus ??
    (tasks || []).reduce((acc: Record<string, any[]>, t: any) => {
      const k = t.status || 'assigned';
      (acc[k] = acc[k] || []).push({
        id: t.id,
        title: t.titleOverride || t.roadmapTask?.title || t.title,
        type: taskTypeOf(t),
        status: t.status,
        submittedAt: t.submittedAt,
        completedAt: t.completedAt,
        source: t.isCustomTask
          ? 'Custom'
          : t.roadmapName || t.roadmapTask?.roadmap?.name
            ? `Roadmap · ${t.roadmapName || t.roadmapTask?.roadmap?.name}`
            : 'Roadmap',
        points: t.points ?? t.pointsBase ?? t.roadmapTask?.pointsBase ?? null,
      });
      return acc;
    }, {});
  const totalTasks = Object.values(grouped).reduce(
    (n, arr) => n + arr.length,
    0,
  );
  // Filters: the type chips count within the chosen status, and the status
  // chips within the chosen type, so every number is what a click would show.
  const allWork = Object.values(grouped).flat();
  type WorkRow = { type?: string | null; status?: string };
  const typeOfRow = (t: WorkRow) => t.type || 'custom';
  const statusFilter = STATUS_FILTERS.find((f) => f.key === workStatus)!;
  const inStatus = (t: WorkRow, f = statusFilter) => !f.statuses || f.statuses.includes(t.status || 'assigned');
  const inType = (t: WorkRow) => workType === 'all' || typeOfRow(t) === workType;
  const workKinds = typeCounts(allWork.filter((t) => inStatus(t)).map(typeOfRow));
  // Keep the chosen type on offer even when the status leaves none of it.
  if (workType !== 'all' && !workKinds.some((k) => k.type === workType)) workKinds.push({ type: workType, count: 0 });
  const statusCounts = Object.fromEntries(
    STATUS_FILTERS.map((f) => [f.key, allWork.filter((t) => inType(t) && inStatus(t, f)).length]),
  ) as Record<StatusFilter, number>;
  const workFiltered = workStatus !== 'all' || workType !== 'all';
  const shownGroups: typeof grouped = Object.fromEntries(
    Object.entries(grouped).map(([k, arr]) => [k, arr.filter((t) => inStatus(t) && inType(t))]),
  );
  const orderedStatuses = STATUS_ORDER.filter((s) => shownGroups[s]?.length);
  const shownTotal = orderedStatuses.reduce((n, s) => n + shownGroups[s].length, 0);
  const clearWorkFilters = () => { setWorkStatus('all'); setWorkType('all'); };

  return (
    <div className="space-y-6">
      {/* Paused mentees still open (that is the point - you resume them from
          here), but their numbers are frozen and they are out of reports. Say so
          rather than leaving the mentor to infer it from a toggle. */}
      {pauseState?.paused && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <PauseCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-sm text-amber-900">
            <span className="font-medium">This mentee is paused.</span> They
            stay in the clan but are excluded from reports and reminders. Use
            Resume to bring them back.
          </p>
        </div>
      )}

      {/* ── Header ───────────────────────────────────────────────────── */}
      <div>
        <Link
          href="/mentor/mentees"
          className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700 mb-4"
        >
          <ChevronLeft className="w-4 h-4" />
          Back to mentees
        </Link>
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="flex items-start gap-4">
            <Avatar
              name={`${mentee?.firstName ?? ''} ${mentee?.lastName ?? ''}`.trim()}
              src={
                (mentee as { profilePictureUrl?: string | null })
                  ?.profilePictureUrl
              }
              size="lg"
            />
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                  {mentee?.firstName} {mentee?.lastName}
                </h1>
                {insights && <MomentumPill momentum={insights.momentum} />}
                {insights && <RiskPill risk={insights.risk} />}
              </div>
              <div className="mt-1 flex items-center gap-2 text-sm text-slate-500 flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <ProgramPicture
                    name={programLabel}
                    // Two sources name the program; never pair one's name with the other's picture.
                    src={enrollment?.program?.name === programLabel ? enrollment.program.pictureUrl : null}
                    size="xs"
                  />
                  {programLabel}
                </span>
                <span className="text-slate-300">·</span>
                <span>{levelName}</span>
                <span className="text-slate-300">·</span>
                <span>
                  Wk {week}/{totalWeeks || '-'}
                </span>
                <span className="text-slate-300">·</span>
                <span className="inline-flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5" />
                  {mentee?.email}
                </span>
                {(mentee as { phone?: string | null })?.phone && (
                  <>
                    <span className="text-slate-300">·</span>
                    <span className="inline-flex items-center gap-1">
                      <Phone className="w-3.5 h-3.5" />
                      {showPhone ? (
                        <a
                          href={`tel:${(mentee as { phone?: string }).phone}`}
                          className="text-slate-700 hover:text-brand-600"
                        >
                          {(mentee as { phone?: string }).phone}
                        </a>
                      ) : (
                        <button
                          onClick={() => setShowPhone(true)}
                          className="text-brand-600 hover:text-brand-700 font-medium"
                        >
                          View phone number
                        </button>
                      )}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <button
              onClick={() =>
                router.push(`/mentor/messages?participantId=${menteeId}`)
              }
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl transition-colors flex items-center gap-2"
            >
              <MessageSquare className="w-4 h-4" />
              Message
            </button>
            <button
              onClick={() => setAssigningTask(true)}
              disabled={historical}
              title={historical ? 'Completed programs are read-only' : undefined}
              className="px-4 py-2 bg-card hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              Assign task
            </button>
            <NudgeButton
              menteeId={menteeId}
              menteeName={insights?.name}
              disabled={historical}
              className="!rounded-xl !px-4"
            />
            <MoveMenteeButton
              menteeId={menteeId}
              menteeName={
                insights?.name ||
                `${mentee?.firstName ?? ''} ${mentee?.lastName ?? ''}`.trim()
              }
              disabled={historical}
              className="!rounded-xl !px-4 !py-2"
            />
            <button
              onClick={openAttendance}
              disabled={historical}
              title={historical ? 'Completed programs are read-only' : undefined}
              className="px-4 py-2 bg-card hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              <CalendarCheck className="w-4 h-4" />
              Attendance
            </button>
            {/*
              * Read-only stops a NEW pause, not the undo of an old one. The
              * read-only rule exists so a finished programme is not edited
              * after the fact; a pause left behind in one is a loose end from
              * before it closed, and the person it is attached to is the one
              * who most needs it untied.
              */}
            <button
              onClick={togglePause}
              disabled={pauseBusy || (historical && !pauseState?.paused)}
              title={historical && !pauseState?.paused ? 'Completed programs are read-only' : undefined}
              className={`px-4 py-2 rounded-xl transition-colors flex items-center gap-2 border disabled:opacity-50 ${pauseState?.paused ? 'bg-brand-50 border-brand-200 text-brand-700 hover:bg-brand-100' : 'bg-card border-slate-200 text-slate-700 hover:bg-slate-50'}`}
            >
              {pauseState?.paused ? (
                <>
                  <PlayCircle className="w-4 h-4" />
                  Resume
                </>
              ) : (
                <>
                  <PauseCircle className="w-4 h-4" />
                  Pause
                </>
              )}
            </button>
            {(enrollment?.status === 'active' ||
              enrollment?.status === 'matched') && (
              <button
                onClick={() => setShowCompleteConfirm(true)}
                disabled={completionLoading || historical}
                title={historical ? 'Completed programs are read-only' : undefined}
                className="px-4 py-2 bg-green-50 hover:bg-green-100 border border-green-300 text-green-700 rounded-xl transition-colors flex items-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                Complete level
              </button>
            )}
            {/*
              * Not gated on `historical`. A closed programme is the commonest
              * reason to hand somebody on, and the push itself writes nothing
              * to the old clan - the mentee stays in it until another mentor
              * actually takes them.
              */}
            {activeClanId !== ALL_CLANS && (
              <button
                onClick={() => setShowHandover(true)}
                className="px-4 py-2 bg-card hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl transition-colors flex items-center gap-2"
              >
                <HandHeart className="w-4 h-4" />
                Hand over
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Ready-for-sign-off banner ────────────────────────────────── */}
      {enrollment?.status === 'pending_completion' && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="flex items-start gap-3 flex-1">
            <AlertCircle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-amber-900 font-medium text-sm">
                {enrollment.completionRequestedByRole === 'system'
                  ? `${mentee?.firstName} ${mentee?.lastName} has finished their roadmap - ready for your sign-off`
                  : `${mentee?.firstName} ${mentee?.lastName} has requested completion`}
              </p>
              <p className="text-amber-700 text-xs mt-1">
                Review their work, then confirm completion or send it back with
                a note.
              </p>
            </div>
          </div>
          <div className="flex gap-3 shrink-0">
            <button
              onClick={() => setShowRejectModal(true)}
              disabled={completionLoading}
              className="px-4 py-2 bg-card border border-red-300 text-red-700 hover:bg-red-50 rounded-xl text-sm flex items-center gap-2 transition-colors disabled:opacity-50"
            >
              <ThumbsDown className="w-4 h-4" />
              Send back
            </button>
            <button
              onClick={handleApproveCompletion}
              disabled={completionLoading}
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm flex items-center gap-2 transition-colors disabled:opacity-50"
            >
              {completionLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ThumbsUp className="w-4 h-4" />
              )}
              Confirm completion
            </button>
          </div>
        </div>
      )}

      <nav
        aria-label="Mentee profile sections"
        className="flex gap-1 overflow-x-auto rounded-2xl border border-border bg-card p-1.5"
      >
        {['overview', 'work', 'history', 'mentoring', 'activity', 'schedule'].map(
          (tab) => (
            <button
              key={tab}
              type="button"
              aria-current={section === tab ? 'page' : undefined}
              onClick={() => setSection(tab)}
              className={`whitespace-nowrap rounded-xl px-5 py-2.5 text-sm font-medium capitalize ${section === tab ? 'bg-brand-600 text-white' : 'text-muted-foreground hover:bg-muted'}`}
            >
              {tab}
              {tab === 'work' ? ` (${totalTasks})` : ''}
            </button>
          ),
        )}
      </nav>

      {/* ── Metric chips ─────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MetricChip
          label="On-time"
          value={insights ? `${insights.onTimeRate}%` : '-'}
        />
        <MetricChip
          label="Awaiting review"
          value={insights?.pendingApprovals ?? 0}
        />
        <MetricChip
          label="Open roadblocks"
          value={insights?.openBlockers ?? 0}
        />
        <MetricChip
          label="Avg rating"
          value={
            insights && insights.avgRating > 0
              ? insights.avgRating.toFixed(1)
              : '-'
          }
        />
      </div>

      {section === 'overview' && (
        <>
          {/* ── AI summary + measured fairly ─────────────────────────────── */}
          {insights && (
            <div className="grid lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2">
                <AISummaryPanel
                  summary={insights.aiSummary}
                  signals={insights.aiSignals}
                />
              </div>
              <div className="bg-card rounded-2xl border border-slate-200 p-6">
                <h3 className="font-semibold text-slate-900 mb-4">
                  Measured fairly
                </h3>
                <DualProgress
                  absolute={insights.absoluteProgress}
                  relative={insights.relativeProgress}
                />
                {insights.riskReason && (
                  <p className="mt-4 text-xs leading-relaxed text-slate-500 border-t border-slate-100 pt-3">
                    {insights.riskReason}
                  </p>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* ── Weekly schedule (read-only; mentor fills it in Schedules) ─── */}
      {/* Their record across every clan in the org — not just this one. Lazy,
          so the tab costs nothing until it is opened. */}
      {section === 'history' && <MenteeRecordPanel menteeId={menteeId} />}

      {/*
        One schedule surface, not two.
        
        This rendered the planner AND the old read-only "Weekly schedule" card
        underneath it, so the tab showed the same day twice in two different
        shapes — one editable, one not — with no way to tell which was
        authoritative. The planner is the live one and does everything the old
        card did; the roadmap chains it used to show are rendered inside their
        blocks now.
      */}
      {section === 'schedule' && (
        <DayPlanner menteeId={menteeId} clanId={activeClanId !== ALL_CLANS ? activeClanId : null} />
      )}

      {section === 'work' && (
        <>
          {/* ── Work history ─────────────────────────────────────────────── */}
          <div className="bg-card rounded-2xl border border-slate-200">
            <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-slate-900">Work history</h2>
                {totalTasks > 0 && (
                  <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-xs rounded-full">
                    {totalTasks}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {totalTasks > 0 && (
                  <FilterToggle
                    open={showWorkFilters}
                    active={(workStatus !== 'all' ? 1 : 0) + (workType !== 'all' ? 1 : 0)}
                    onClick={() => setShowWorkFilters((v) => !v)}
                  />
                )}
                <button
                  onClick={() => setAssigningTask(true)}
                  disabled={historical}
                  title={historical ? 'Completed programs are read-only' : undefined}
                  className="text-brand-600 hover:text-brand-700 text-sm flex items-center gap-1 disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  Assign task
                </button>
              </div>
            </div>
            {totalTasks > 0 && showWorkFilters && (
              <div className="space-y-2 border-b border-slate-200 bg-slate-50/60 px-6 py-3 dark:bg-white/5">
                <ChipRow
                  label="Status"
                  value={workStatus}
                  onChange={setWorkStatus}
                  options={STATUS_FILTERS.map((f) => ({ key: f.key, label: f.label, count: statusCounts[f.key] }))}
                />
                <TypeChips types={workKinds} value={workType} onChange={setWorkType} />
              </div>
            )}
            {workFiltered && !showWorkFilters && (
              <div className="border-b border-slate-200 px-6 py-2">
                <ActiveFilters
                  parts={[
                    ...(workType !== 'all' ? [typeLabel(workType)] : []),
                    ...(workStatus !== 'all' ? [statusFilter.label.toLowerCase()] : []),
                  ]}
                  onClear={clearWorkFilters}
                />
              </div>
            )}
            <div className="p-6">
              {totalTasks > 0 && shownTotal === 0 ? (
                <div className="text-center py-8">
                  <p className="text-slate-600 text-sm">Nothing matches these filters.</p>
                  <button onClick={clearWorkFilters} className="mt-2 text-sm text-brand-600 hover:text-brand-700">
                    Clear filters
                  </button>
                </div>
              ) : totalTasks === 0 ? (
                <div className="text-center py-8">
                  <CheckCircle2 className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                  <p className="text-slate-600 text-sm">No tasks yet</p>
                </div>
              ) : (
                <div className="space-y-5">
                  {orderedStatuses.map((status) => {
                    const meta = STATUS_META[status] || {
                      label: status,
                      className: 'bg-slate-100 text-slate-600',
                    };
                    return (
                      <details
                        // Re-mount when the filters change, so a filtered view
                        // opens what it found instead of keeping it folded.
                        key={`${status}:${workStatus}:${workType}`}
                        open={
                          workFiltered ||
                          !['completed', 'cancelled', 'rejected'].includes(
                            status,
                          )
                        }
                      >
                        <summary className="flex cursor-pointer items-center gap-2 mb-2 rounded-lg py-1 focus-visible:outline-2 focus-visible:outline-brand-500">
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-medium ${meta.className}`}
                          >
                            {meta.label}
                          </span>
                          <span className="text-xs text-slate-400">
                            {shownGroups[status].length}
                          </span>
                          <span className="ml-auto text-xs text-muted-foreground">
                            Expand / collapse
                          </span>
                        </summary>
                        <div className="space-y-2">
                          {shownGroups[status].map((t: any) => (
                            <button
                              key={t.id}
                              onClick={() => setOpenTaskId(t.id)}
                              className="w-full text-left flex items-center justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200 hover:border-brand-200 transition-colors"
                            >
                              <span className="min-w-0">
                                <span className="block text-sm font-medium text-slate-900 truncate">
                                  {t.title}
                                </span>
                                <span className="block text-[11px] text-slate-500 truncate">
                                  {[
                                    typeLabel(typeOfRow(t), true),
                                    t.source,
                                    t.points != null ? `${t.points} pts` : null,
                                    t.completedAt && t.status === 'completed'
                                      ? `completed ${shortDate(t.completedAt)}`
                                      : t.submittedAt
                                        ? `submitted ${shortDate(t.submittedAt)}`
                                        : null,
                                  ].filter(Boolean).join(' · ')}
                                </span>
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                {t.isLate && (
                                  <span className="text-xs text-red-600">
                                    late
                                  </span>
                                )}
                                {t.finalRating != null && (
                                  <span className="inline-flex items-center gap-0.5 text-xs text-amber-600">
                                    <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                                    {t.finalRating}
                                  </span>
                                )}
                              </div>
                            </button>
                          ))}
                        </div>
                      </details>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {section === 'mentoring' && (
        <>
          {/* ── Blockers + Delays ────────────────────────────────────────── */}
          {insights && (
            <div className="grid lg:grid-cols-2 gap-6">
              {/* Blockers */}
              <div className="bg-card rounded-2xl border border-slate-200">
                <div className="px-6 py-5 border-b border-slate-200 flex items-center gap-2">
                  <Flag className="w-4 h-4 text-red-500" />
                  <h2 className="text-slate-900">Roadblocks</h2>
                </div>
                <div className="p-6">
                  {insights.sectionErrors?.blockers ? (
                    <p className="text-sm text-slate-500">
                      Roadblocks failed to load.
                    </p>
                  ) : insights.blockers.filter((b) => b.status === 'open')
                      .length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No open roadblocks.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {insights.blockers
                        .filter((b) => b.status === 'open')
                        .map((b) => (
                          <div
                            key={b.id}
                            className="flex items-start justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-slate-900">
                                {b.title}
                              </p>
                              <div className="flex items-center gap-2 mt-1 text-xs text-slate-500 flex-wrap">
                                <span
                                  className={`px-1.5 py-0.5 rounded ${SEVERITY_CLASS[b.severity] || SEVERITY_CLASS.low}`}
                                >
                                  {b.severity}
                                </span>
                                <span className="capitalize">{b.category}</span>
                                <span>·</span>
                                <span>{b.daysOpen}d open</span>
                                {b.taskTitle && (
                                  <>
                                    <span>·</span>
                                    <span className="truncate">
                                      {b.taskTitle}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <button
                              onClick={() => onResolveBlocker(b.id)}
                              disabled={frictionBusy === b.id || historical}
                              title={historical ? 'Completed programs are read-only' : undefined}
                              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg disabled:opacity-50"
                            >
                              {frictionBusy === b.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              Resolve
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Delays */}
              <div className="bg-card rounded-2xl border border-slate-200">
                <div className="px-6 py-5 border-b border-slate-200 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-500" />
                  <h2 className="text-slate-900">Logged delays</h2>
                </div>
                <div className="p-6">
                  {insights.sectionErrors?.delays ? (
                    <p className="text-sm text-slate-500">
                      Delays failed to load.
                    </p>
                  ) : insights.delays.length === 0 ? (
                    <p className="text-sm text-slate-500">No delays logged.</p>
                  ) : (
                    <div className="space-y-2">
                      {insights.delays.map((d) => (
                        <div
                          key={d.id}
                          className="flex items-start justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200"
                        >
                          <div className="min-w-0">
                            <p className="text-sm text-slate-900">{d.reason}</p>
                            <div className="flex items-center gap-2 mt-1 text-xs text-slate-500 flex-wrap">
                              <span className="capitalize">{d.kind}</span>
                              <span>·</span>
                              <span>{d.days}d</span>
                              <span>·</span>
                              <span className="capitalize">{d.category}</span>
                            </div>
                            {d.aiRationale && (
                              <p className="text-xs text-slate-400 mt-1">
                                {d.aiRationale}
                              </p>
                            )}
                          </div>
                          <div className="shrink-0 flex items-center gap-1.5">
                            {d.accepted ? (
                              // Accepted = credited toward fair progress, so it's locked (no reject).
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg">
                                <Check className="w-3 h-3" />
                                Accepted
                              </span>
                            ) : (
                              <>
                                <button
                                  onClick={() => onAcceptDelay(d.id)}
                                  disabled={frictionBusy === d.id || historical}
                                  title={historical ? 'Completed programs are read-only' : undefined}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-brand-700 bg-brand-50 hover:bg-brand-100 rounded-lg disabled:opacity-50"
                                >
                                  {frictionBusy === d.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Check className="w-3 h-3" />
                                  )}
                                  Accept
                                </button>
                                <button
                                  onClick={() => onRejectDelay(d.id)}
                                  disabled={frictionBusy === d.id || historical}
                                  title={historical ? 'Completed programs are read-only' : 'Reject and remove this pending delay'}
                                  aria-label="Reject delay"
                                  className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {section === 'mentoring' && (
        <>
          {/* ── Working style + Insights ─────────────────────────────────── */}
          {insights && (
            <div className="grid lg:grid-cols-2 gap-6">
              <PersonalityBars
                personality={insights.personality}
                onSave={onSavePersonality}
              />
              <InsightsPanel
                insights={insights.insights}
                onAdd={onAddInsight}
              />
            </div>
          )}
        </>
      )}

      {section === 'mentoring' && (
        <>
          {/* ── 1:1 notes ────────────────────────────────────────────────── */}
          {insights && (
            <div className="bg-card rounded-2xl border border-slate-200">
              <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-slate-900">1:1 notes</h2>
                <button
                  onClick={() => setLoggingOneOnOne(true)}
                  disabled={historical}
                  title={historical ? 'Completed programs are read-only' : undefined}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-50 text-brand-700 text-sm font-medium hover:bg-brand-100 disabled:opacity-50"
                >
                  <Plus className="w-4 h-4" />
                  Log 1:1
                </button>
              </div>
              <div className="p-6">
                {insights.notes.length === 0 ? (
                  <p className="text-sm text-slate-500">No 1:1s logged yet.</p>
                ) : (
                  <div className="space-y-3">
                    {insights.notes.map((n) => (
                      <div
                        key={n.id}
                        className="p-4 rounded-xl border border-slate-200"
                      >
                        <div className="flex items-center gap-2 mb-1.5">
                          <span className="text-xs font-medium text-slate-700 capitalize">
                            {n.kind}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-xs capitalize ${SENTIMENT_CLASS[n.sentiment] || SENTIMENT_CLASS.neutral}`}
                          >
                            {n.sentiment}
                          </span>
                          <span className="text-xs text-slate-400 ml-auto">
                            {n.date
                              ? new Date(n.date).toLocaleDateString()
                              : ''}
                            {n.by ? ` · ${n.by}` : ''}
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">{n.summary}</p>
                        {n.issues.length > 0 && (
                          <div className="mt-2">
                            <p className="text-xs font-medium text-amber-700 mb-0.5">
                              Issues
                            </p>
                            <ul className="list-disc list-inside text-xs text-slate-600 space-y-0.5">
                              {n.issues.map((x, i) => (
                                <li key={i}>{x}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {n.nextSteps.length > 0 && (
                          <div className="mt-2">
                            <p className="text-xs font-medium text-emerald-700 mb-0.5">
                              Next steps
                            </p>
                            <ul className="list-disc list-inside text-xs text-slate-600 space-y-0.5">
                              {n.nextSteps.map((x, i) => (
                                <li key={i}>{x}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── Collaborators ────────────────────────────────────────────── */}
          {insights && (
            <CollaboratorsCard
              collaborators={insights.collaborators}
              onAdd={onAddCollaborator}
              onRemove={onRemoveCollaborator}
            />
          )}
        </>
      )}

      {/* ── Recent daily logs ────────────────────────────────────────── */}
      {section === 'activity' && insights && insights.dailyLogs.length > 0 && (
        <div className="bg-card rounded-2xl border border-slate-200">
          <div className="px-6 py-5 border-b border-slate-200">
            <h2 className="text-slate-900">Recent daily logs</h2>
          </div>
          <div className="p-6 space-y-2">
            {insights.dailyLogs.map((l) => (
              <div
                key={l.dateKey}
                className="flex items-start gap-3 p-3 rounded-xl border border-slate-200"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">
                    {l.dateKey} · {l.tasksDone} task
                    {l.tasksDone === 1 ? '' : 's'} done
                  </p>
                  {l.note && (
                    <p className="text-xs text-slate-500 mt-0.5">{l.note}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {loggingOneOnOne && insights && (
        <OneOnOneDrawer
          menteeName={insights.name}
          selfName={selfName}
          specialists={insights.collaborators.map((c) => ({
            id: c.id,
            name: c.name,
            role: c.role,
          }))}
          onClose={() => setLoggingOneOnOne(false)}
          onSave={onSaveNote}
        />
      )}

      {assigningTask && (
        <AssignTaskDrawer
          mode="single"
          mentee={{
            id: menteeId,
            name:
              `${mentee?.firstName ?? ''} ${mentee?.lastName ?? ''}`.trim() ||
              'Mentee',
            // Same photo the page header above already renders.
            avatarUrl: (mentee as { profilePictureUrl?: string | null })
              ?.profilePictureUrl ?? null,
          }}
          onClose={() => setAssigningTask(false)}
          onAssigned={fetchMenteeDetails}
        />
      )}

      {openTaskId && (
        <TaskDrawerById
          taskId={openTaskId}
          onClose={() => setOpenTaskId(null)}
          onChanged={() => {
            fetchMenteeDetails();
            refetchProfile();
          }}
        />
      )}

      {/* ── Attendance record — every clan review this mentee was marked on,
          newest first (same data as the cohort-review attendance drawer). ──── */}
      <Drawer
        open={attOpen}
        onClose={() => setAttOpen(false)}
        width="md"
        title="Attendance record"
        subtitle={`${`${mentee?.firstName ?? ''} ${mentee?.lastName ?? ''}`.trim() || insights?.name || 'Mentee'} · ${attHistory.length} recorded meeting${attHistory.length === 1 ? '' : 's'}`}
      >
        {attLoading ? <p className="py-10 text-center text-muted-foreground">Loading attendance…</p> : <AttendanceHistoryCalendar entries={attHistory} />}
      </Drawer>

      {/* ── Learning profile + Activity ──────────────────────────────── */}
      <div>
        {section === 'overview' && (
          <div className="bg-card rounded-2xl border border-slate-200 p-6">
            <h3 className="text-slate-900 mb-4">Learning profile</h3>
            {profile?.learningGoals?.length > 0 && (
              <div className="mb-4">
                <div className="flex items-center gap-2 text-slate-600 text-sm mb-2">
                  <Target className="w-4 h-4" />
                  Goals
                </div>
                <div className="flex flex-wrap gap-2">
                  {profile.learningGoals.map((g: string, i: number) => (
                    <span
                      key={i}
                      className="px-2 py-1 bg-brand-50 text-brand-700 rounded text-xs"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {profile?.interests?.length > 0 && (
              <div className="mb-4">
                <div className="flex items-center gap-2 text-slate-600 text-sm mb-2">
                  <Star className="w-4 h-4" />
                  Interests
                </div>
                <div className="flex flex-wrap gap-2">
                  {profile.interests.map((s: string, i: number) => (
                    <span
                      key={i}
                      className="px-2 py-1 bg-purple-50 text-purple-700 rounded text-xs"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {profile?.priorExperience && (
              <div>
                <div className="flex items-center gap-2 text-slate-600 text-sm mb-2">
                  <BookOpen className="w-4 h-4" />
                  Background
                </div>
                <p className="text-slate-700 text-sm">
                  {profile.priorExperience}
                </p>
              </div>
            )}
            {!profile?.learningGoals?.length &&
              !profile?.interests?.length &&
              !profile?.priorExperience && (
                <p className="text-slate-500 text-sm">
                  No profile information yet.
                </p>
              )}
          </div>
        )}
        {section === 'activity' && (
          <ActivityCard
            summary={actSummary}
            dailySessions={actSessions}
            recentEvents={actEvents}
            loading={actLoading}
            days={actDays}
            onDaysChange={setActDays}
            onRefresh={refetchActivity}
          />
        )}
      </div>

      {/* ── Tracks (personal lanes) ──────────────────────────────────── */}
      {section === 'work' && <TracksPanel menteeId={menteeId} />}

      {/* ── Hand this mentee over to another clan ───────────────────── */}
      <PushToPoolDrawer
        open={showHandover}
        onClose={() => setShowHandover(false)}
        clanId={activeClanId !== ALL_CLANS ? activeClanId : ''}
        clanName={mentee?.clanName || undefined}
        mentee={mentee ? { id: menteeId, name: `${mentee.firstName || ''} ${mentee.lastName || ''}`.trim() } : null}
      />

      {/* ── Complete level confirmation modal ────────────────────────── */}
      {showCompleteConfirm && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h3 className="text-slate-900 text-lg font-semibold mb-2">
              Complete this level?
            </h3>
            {progress < 100 && (
              <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl mb-4">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="text-amber-800 text-sm">
                  This mentee has completed <strong>{progress}%</strong> of
                  tasks. Are you sure they&apos;re ready to advance?
                </p>
              </div>
            )}
            <p className="text-slate-600 text-sm mb-5">
              This marks <strong>{mentee?.firstName}&apos;s</strong> current
              level complete.
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowCompleteConfirm(false)}
                className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-sm hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  setShowCompleteConfirm(false);
                  await handleApproveCompletion();
                }}
                disabled={completionLoading}
                className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm flex items-center gap-2 disabled:opacity-50"
              >
                {completionLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : null}
                Yes, complete level
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Reject completion modal ──────────────────────────────────── */}
      {showRejectModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-card rounded-2xl p-6 w-full max-w-md shadow-xl">
            <h3 className="text-slate-900 text-lg font-semibold mb-2">
              Reject completion request
            </h3>
            <p className="text-slate-600 text-sm mb-4">
              Provide a reason so the mentee knows what still needs doing.
            </p>
            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Final project submission is still outstanding..."
              rows={4}
              className="w-full border border-slate-300 rounded-xl p-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none mb-4"
            />
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => {
                  setShowRejectModal(false);
                  setRejectReason('');
                }}
                className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-sm hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                onClick={handleRejectCompletion}
                disabled={completionLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-sm flex items-center gap-2 disabled:opacity-50"
              >
                {completionLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : null}
                Confirm rejection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

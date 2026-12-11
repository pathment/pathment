'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Check, Wand2, AlertTriangle, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Drawer } from '@/components/shared/Drawer';
import { ClanBoard } from '@/components/shared/clan-suggest/ClanBoard';
import { PlacementRows, type PlacementRow } from '@/components/shared/clan-suggest/PlacementRows';
import { applicationApi, type ClanAssignSettings } from '@/lib/services/intake-api';
import { audienceLabel, plannedBy, type ClanCardData, type ClanFit } from '@/lib/clans/suggest';

interface Row {
  applicationId: string;
  userId: string | null;
  name: string; email: string;
  level: string | null; levelLabel: string | null; gender: string; country?: string | null;
  clanId: string | null; clanName: string | null;
  status: 'assigned' | 'unassigned' | 'already_placed';
  reason: string;
  fit?: ClanFit | null;
  /** Why an accepted person is still unplaced (expired invite, never registered…). */
  note?: string | null;
}
type Mode = 'candidates' | 'unplaced';
type Clan = ClanCardData & { excluded?: boolean };
interface Summary { assigned: number; unassigned: number; alreadyAccepted: number; stuck?: number }

const genderWord = (g: string) => {
  const s = (g || '').toLowerCase();
  if (['f', 'female', 'woman', 'girl'].includes(s)) return 'Female';
  if (['m', 'male', 'man', 'boy'].includes(s)) return 'Male';
  return null;
};

/**
 * Assign intake candidates to the programme's clans — for an intake that does
 * not feed a selection round, this is where everyone accepted gets a clan.
 *
 * The board on top is the programme's clans as they stand: which are taking
 * people and which are not, seats left once this run lands, who each is for
 * (girls, boys, mixed) and how many attend. Each candidate arrives with a clan
 * already suggested by the shared rules — their level, then their gender, then
 * the lightest clan — and any row can be changed before committing, which
 * accepts each candidate with their clan so registering drops them into it.
 */
export function AssignToClansDrawer({
  cohortId, applicationIds, onClose, onDone,
}: {
  cohortId: string;
  applicationIds: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [settings, setSettings] = useState<ClanAssignSettings>({
    capacity: null, matchLevel: true, matchGender: true, matchCountry: false,
    excludeClanIds: [], balanceMode: 'even', allowLevelOverflow: false,
  });
  const [rows, setRows] = useState<Row[]>([]);
  const [suggested, setSuggested] = useState<Record<string, string | null>>({});
  const [clans, setClans] = useState<Clan[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [mode, setMode] = useState<Mode>(applicationIds.length ? 'candidates' : 'unplaced');
  const [showRules, setShowRules] = useState(false);

  const preview = useCallback(async () => {
    setLoading(true);
    try {
      const call = mode === 'unplaced'
        ? applicationApi.previewUnassignedAssignment(cohortId, settings)
        : applicationApi.previewClanAssignment(cohortId, applicationIds, settings);
      const res = await call as { data?: { rows: Row[]; clans: Clan[]; summary: Summary } };
      const next = res?.data?.rows ?? [];
      setRows(next);
      setSuggested(Object.fromEntries(next.map((r) => [r.applicationId, r.clanId])));
      setClans(res?.data?.clans ?? []);
      setSummary(res?.data?.summary ?? null);
    } catch { toast.error('Could not build the assignment preview'); }
    finally { setLoading(false); }
  }, [cohortId, applicationIds, settings, mode]);

  // Re-preview whenever the run settings change.
  useEffect(() => { preview(); }, [preview]);

  const setClan = (applicationId: string, clanId: string | null) => {
    const clan = clans.find((c) => c.id === clanId);
    setRows((prev) => prev.map((r) => r.applicationId === applicationId
      ? { ...r, clanId, clanName: clan?.name ?? null, status: clanId ? 'assigned' : 'unassigned' }
      : r));
  };
  const toggleExclude = (clanId: string) => setSettings((s) => {
    const set = new Set(s.excludeClanIds ?? []);
    if (set.has(clanId)) set.delete(clanId); else set.add(clanId);
    return { ...s, excludeClanIds: [...set] };
  });

  const assigned = rows.filter((r) => r.status === 'assigned' && r.clanId).length;
  const unassigned = rows.filter((r) => r.status === 'unassigned').length;
  const planned = useMemo(() => plannedBy(rows.filter((r) => r.status !== 'already_placed')), [rows]);
  // The board shows each clan's own seats; the run's capacity override is a rule, not a clan fact.
  const boardClans = useMemo(() => clans.map((c) => ({ ...c, cap: settings.capacity ?? c.cap })), [clans, settings.capacity]);

  const placementRows: PlacementRow[] = rows.map((r) => {
    const g = genderWord(r.gender);
    return {
      key: r.applicationId,
      person: { id: r.userId, name: r.name, email: r.email },
      detail: [r.levelLabel, g, r.country].filter(Boolean).join(' · ') || r.email,
      note: r.note,
      clanId: r.clanId,
      suggestedClanId: suggested[r.applicationId] ?? null,
      reason: r.reason,
      fit: r.fit,
      locked: r.status === 'already_placed' ? (r.clanName ? `Already in ${r.clanName}` : r.reason) : null,
    };
  });

  const commit = async () => {
    const ready = rows.filter((r) => r.status === 'assigned' && r.clanId);
    if (!ready.length) { toast.error('Nobody is assigned to a clan yet'); return; }
    setCommitting(true);
    // Batch so a big run can't die on one long request / a mid-flight token
    // expiry. Each batch is idempotent server-side, so a retry never duplicates.
    const CHUNK = 25;
    let done = 0;
    try {
      if (mode === 'unplaced') {
        // Send applicationId as well as userId, and DON'T drop rows without a
        // userId: someone accepted who never registered has no account yet, and
        // the server re-issues their clan-stamped invite from the applicationId.
        const items = ready.map((r) => ({ userId: r.userId, applicationId: r.applicationId, clanId: r.clanId }));
        let invited = 0;
        for (let i = 0; i < items.length; i += CHUNK) {
          const res = await applicationApi.commitUnassignedAssignment(cohortId, items.slice(i, i + CHUNK)) as { data?: { placed: number; invited?: number } };
          done += res?.data?.placed ?? 0;
          invited += res?.data?.invited ?? 0;
          setProgress({ done: Math.min(i + CHUNK, items.length), total: items.length });
        }
        toast.success(invited
          ? `Placed ${done} mentee(s); re-invited ${invited} who hadn't registered`
          : `Placed ${done} mentee(s) into clans`);
      } else {
        const items = ready.map((r) => ({ applicationId: r.applicationId, clanId: r.clanId }));
        for (let i = 0; i < items.length; i += CHUNK) {
          const res = await applicationApi.commitClanAssignment(cohortId, items.slice(i, i + CHUNK)) as { data?: { accepted: number } };
          done += res?.data?.accepted ?? 0;
          setProgress({ done: Math.min(i + CHUNK, items.length), total: items.length });
        }
        toast.success(`Assigned ${done} candidate(s) to clans — invites sent`);
      }
      onDone();
    } catch { toast.error(`Assigned ${done} before the request failed — reopen to finish the rest (nothing is duplicated).`); }
    finally { setCommitting(false); setProgress(null); }
  };

  const inp = 'px-2.5 py-1.5 border border-border rounded-lg text-sm bg-card focus:outline-none focus:ring-2 focus:ring-brand-500';
  const check = (key: keyof ClanAssignSettings, label: string, title?: string) => (
    <label className="flex cursor-pointer items-center gap-1.5" title={title}>
      <input type="checkbox" className="accent-brand-600" checked={!!settings[key]} onChange={(e) => setSettings((s) => ({ ...s, [key]: e.target.checked }))} />
      {label}
    </label>
  );

  return (
    <Drawer
      open
      onClose={() => !committing && onClose()}
      width="xl"
      title="Assign to clans"
      subtitle="Every candidate gets a suggested clan. Change any row, then commit."
      footer={(dismiss) => (
        <div className="flex items-center justify-between gap-2">
          <p className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Wand2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {mode === 'unplaced'
              ? 'Places registered mentees straight into their clan; anyone who never registered gets a fresh clan-stamped invite.'
              : 'Accepts each candidate and emails a clan-stamped invite.'}
          </p>
          <div className="flex shrink-0 gap-2">
            <button onClick={dismiss} disabled={committing} className="rounded-lg border border-border px-4 py-2 text-sm text-foreground">Cancel</button>
            <button onClick={commit} disabled={committing || loading || !assigned} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
              {committing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
              {progress ? `Working ${progress.done}/${progress.total}…`
                : mode === 'unplaced' ? `Place ${assigned} into clans` : `Assign ${assigned} & send invites`}
            </button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4">
        {/* Who: the selected candidates (accept + invite), or accepted people still without a clan. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-border p-0.5 text-sm" role="group" aria-label="Who to assign">
            <button onClick={() => setMode('candidates')} disabled={!applicationIds.length} aria-pressed={mode === 'candidates'}
              className={`rounded-md px-3 py-1.5 disabled:opacity-50 ${mode === 'candidates' ? 'bg-brand-600 text-white' : 'text-muted-foreground'}`}>
              Selected candidates ({applicationIds.length})
            </button>
            <button onClick={() => setMode('unplaced')} aria-pressed={mode === 'unplaced'}
              className={`rounded-md px-3 py-1.5 ${mode === 'unplaced' ? 'bg-brand-600 text-white' : 'text-muted-foreground'}`}>
              Accepted, no clan yet
            </button>
          </div>
          <button onClick={() => setShowRules((v) => !v)} aria-expanded={showRules}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-foreground hover:bg-muted">
            <SlidersHorizontal className="h-4 w-4" aria-hidden />How to distribute
          </button>
        </div>

        {showRules && (
          <div className="space-y-3 rounded-2xl border border-border p-4 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-foreground">
                Seats per clan
                <input type="number" min={1} placeholder="clan's own" value={settings.capacity ?? ''}
                  onChange={(e) => setSettings((s) => ({ ...s, capacity: e.target.value ? parseInt(e.target.value, 10) : null }))}
                  className={`w-28 ${inp}`} />
              </label>
              <div className="flex items-center gap-1.5 text-foreground">
                Spread
                <div className="inline-flex rounded-lg border border-border p-0.5" role="group" aria-label="Spread">
                  {([['even', 'Evenly — lightest clan first'], ['fill', 'Fill one clan, then the next']] as const).map(([key, label]) => (
                    <button key={key} type="button" aria-pressed={settings.balanceMode === key}
                      onClick={() => setSettings((s) => ({ ...s, balanceMode: key }))}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${settings.balanceMode === key ? 'bg-brand-600 text-white' : 'text-muted-foreground hover:text-foreground'}`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {check('matchGender', "Girls to girls' clans, boys to boys'", "A clan is for girls or boys when an admin set it, or when nearly all its mentees are. Mixed clans take anyone.")}
              {check('matchLevel', 'Match level')}
              {check('allowLevelOverflow', 'Use another level\'s clan when theirs is full')}
              {check('matchCountry', 'Match country', 'Send candidates to a clan that serves their country. Clans with no country set take anyone.')}
            </div>
            <p className="text-xs text-muted-foreground">
              Inactive clans and clans with no lead mentor are never suggested — you can still choose them on a row.
              Leave a clan out of this run from its card below.
            </p>
          </div>
        )}

        {summary && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span className="font-medium text-emerald-700 dark:text-emerald-400">{assigned} with a clan</span>
            {unassigned > 0 && <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-300"><AlertTriangle className="h-3.5 w-3.5" aria-hidden />{unassigned} need a clan</span>}
            {summary.alreadyAccepted > 0 && <span className="text-muted-foreground">{summary.alreadyAccepted} already in a clan</span>}
            {(summary.stuck ?? 0) > 0 && <span className="font-medium text-brand-700 dark:text-brand-300">{summary.stuck} accepted but unplaced — assigning fixes them</span>}
          </div>
        )}

        <ClanBoard
          clans={boardClans}
          planned={planned}
          excluded={settings.excludeClanIds ?? []}
          onToggleExclude={toggleExclude}
          unplaced={unassigned}
          title="The programme's clans"
          description={`Grey is who is in each clan now; colour is who this run adds. ${audienceLabel('female')} and ${audienceLabel('male')} clans only get their own; mixed clans take anyone.`}
          collapsible
          // The people are what you work on here; the board's summary line
          // stays in view and the cards open on demand.
          defaultOpen={unassigned > 0}
        />

        {loading ? (
          <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-hidden /></div>
        ) : (
          <PlacementRows
            rows={placementRows}
            clans={boardClans}
            onChange={setClan}
            allowProblemPick
            limit={0}
            emptyText={mode === 'unplaced'
              ? 'No accepted mentees are waiting for a clan — everyone accepted is placed.'
              : 'No candidates in this selection.'}
          />
        )}
      </div>
    </Drawer>
  );
}

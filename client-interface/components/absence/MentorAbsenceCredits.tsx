'use client';

import { useState } from 'react';
import { ArrowLeft, ChevronRight, HandCoins, Loader2, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar } from '@/components/shared/Avatar';
import { Drawer } from '@/components/shared/Drawer';
import { Person } from '@/components/shared/Person';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { TabBar } from '@/components/admin/ui';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { useOrganization } from '@/lib/context/OrganizationContext';
import { useMentorAbsenceCredits } from '@/lib/hooks/useAbsenceCredits';
import { qk, useInvalidate } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { MentorAbsenceView } from '@/lib/types/absence-credits';
import { addTotals, amountText, formatDay, formatBalance, formatMoney, parseAmount } from '@/lib/utils/absence-credits';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { awayLabel, genderOptions, owes, selectPeople, SORT_OPTIONS, STATUS_OPTIONS } from '@/lib/utils/absence-people';
import { PaymentsTab } from './AbsencePayments';
import { AbsencePersonPanel } from './AbsencePersonPanel';
import { EarlierAbsences } from './EarlierAbsences';
import { fieldClass, Pill, primaryButton, quietButton } from './AbsenceParts';

const headerButton = 'px-2.5 py-1.5 sm:px-3 sm:py-2 rounded-lg border border-slate-200 text-slate-700 text-xs sm:text-sm hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-50';

/**
 * The absence credits button on Clan Review, and everything behind it.
 *
 * One click turns it on for this clan, with nobody to ask. After that the same
 * button opens the drawer, where it can be changed or turned off.
 */
export function MentorAbsenceButton({ clanId, readOnly, onExcused }: { clanId: string | null; readOnly: boolean; onExcused: () => void }) {
  const { data } = useMentorAbsenceCredits(clanId);
  // The first clan to use it also gives the workspace its admin page.
  const { refresh: refreshWorkspace } = useOrganization();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // A selection round has no weekly reviews to miss, so it never offers this.
  if (!clanId || !data || data.clan.kind === 'pool') return null;

  const { access, settings, defaults } = data;
  const act = async (work: () => Promise<unknown>, done: string, then?: () => void) => {
    setBusy(true);
    try { await work(); await invalidate(qk.absence.all); toast.success(done); then?.(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'That did not work. Please try again.')); }
    finally { setBusy(false); }
  };
  const openDrawer = () => { void invalidate(qk.absence.all); setOpen(true); };

  // Taken away before this clan ever used it: there is nothing to open or turn on.
  if (!settings && access.status === 'off') return null;

  const label = settings ? 'Absence credits' : 'Enable credits';
  const tip = !settings && defaults
    ? `Turns this on for ${data.clan.name}: ${defaults.freeCredits} free absences each quarter, then ${formatMoney(defaults.fineMinor, defaults.currency)} for each missed review. It counts from today only, and your mentees are told. You can change the amounts or turn it off afterwards.`
    : '';
  const onClick = settings
    ? openDrawer
    : () => act(async () => { await absenceCreditsApi.mentor.enable(clanId); void refreshWorkspace(); }, `Absence credits are on for ${data.clan.name}`, () => setOpen(true));
  const waiting = data.leave.length + data.payments.length;
  const blocked = busy || (readOnly && !settings);

  const button = (
    <button
      type="button"
      disabled={blocked}
      onClick={onClick}
      className={headerButton}
    >
      {busy ? <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin" /> : <HandCoins className="w-3.5 h-3.5 sm:w-4 sm:h-4" />}
      <span>{label}</span>
      {waiting > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-semibold text-white" aria-label={`${waiting} waiting for you`}>{waiting}</span>}
    </button>
  );

  return (
    <>
      {tip ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent sideOffset={6} className="max-w-72 text-left leading-relaxed">{tip}</TooltipContent>
        </Tooltip>
      ) : button}
      {settings && <AbsenceDrawer open={open} onClose={() => setOpen(false)} view={data} readOnly={readOnly} onExcused={onExcused} />}
    </>
  );
}

function AbsenceDrawer({ open, onClose, view, readOnly, onExcused }: {
  open: boolean; onClose: () => void; view: MentorAbsenceView; readOnly: boolean; onExcused: () => void;
}) {
  const [tab, setTab] = useState('people');
  const [menteeId, setMenteeId] = useState<string | null>(null);
  const person = view.people.find((p) => p.menteeId === menteeId) || null;
  const [earlier, setEarlier] = useState(false);
  const close = () => { setMenteeId(null); setEarlier(false); setTab('people'); onClose(); };

  return (
    <Drawer
      open={open}
      onClose={close}
      width="lg"
      zClass="z-[70]" // over the phone header, which would hide the title and the close button
      title={person ? person.name : earlier ? 'Earlier absences' : 'Absence credits'}
      subtitle={person ? `${view.clan.name}${person.inClan ? '' : ` · ${awayLabel(person)}`}` : view.clan.name}
      headerMeta={person || earlier
        ? <button type="button" onClick={() => { setMenteeId(null); setEarlier(false); }} className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"><ArrowLeft className="h-4 w-4" />Everyone</button>
        : <TabBar tabs={[{ id: 'people', label: 'People' }, { id: 'payments', label: view.payments.length ? `Payments (${view.payments.length})` : 'Payments' }, { id: 'settings', label: 'Settings' }]} activeTab={tab} onChange={setTab} variant="pill" />}
    >
      {person ? (
        <AbsencePersonPanel scope="mentor" clanId={view.clan.id} menteeId={person.menteeId} onExcused={onExcused} />
      ) : earlier ? (
        <EarlierAbsences view={view} onAdded={() => setEarlier(false)} onAddDetails={() => { setEarlier(false); setTab('payments'); }} />
      ) : tab === 'people' ? (
        <PeopleTab view={view} onOpen={setMenteeId} onEarlier={readOnly ? undefined : () => setEarlier(true)} />
      ) : tab === 'payments' ? (
        <PaymentsTab view={view} readOnly={readOnly} />
      ) : (
        <SettingsTab key={`${view.clan.id}:${view.settings?.enabled}`} view={view} readOnly={readOnly} />
      )}
    </Drawer>
  );
}

function PeopleTab({ view, onOpen, onEarlier }: { view: MentorAbsenceView; onOpen: (id: string) => void; onEarlier?: () => void }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [gender, setGender] = useState('');
  const [sort, setSort] = useState('unpaid');
  const settings = view.settings!;
  const genders = genderOptions(view.people);
  const rows = selectPeople(view.people, { search, status, gender, sort });

  return (
    <div className="space-y-4">
      {!settings.enabled || view.access.status !== 'active' ? (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          Counting is off for this clan. Amounts that are already open can still be settled here.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {settings.freeCredits === 0 ? 'No free absences' : `${settings.freeCredits} free ${settings.freeCredits === 1 ? 'absence' : 'absences'} a quarter`}, then {formatMoney(settings.fineMinor, settings.currency)} each. An absence counts {view.correctionHours} hours after the review is finished, so a wrong mark can be fixed first.
        </p>
      )}
      {settings.enabled && view.access.status === 'active' && onEarlier && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border px-4 py-3">
          <p className="min-w-48 flex-1 text-sm text-muted-foreground">
            {settings.startedOn < settings.creditsFrom
              ? `Free absences began on ${formatDay(settings.creditsFrom)}. Earlier absences were added from ${formatDay(settings.startedOn)}.`
              : `Reviews before ${formatDay(settings.creditsFrom)} are not counted yet.`}
          </p>
          <button type="button" onClick={onEarlier} className={quietButton}>Add earlier absences</button>
        </div>
      )}
      <div className="flex items-baseline justify-between gap-3 rounded-2xl bg-muted/50 px-4 py-3">
        <span className="text-sm text-muted-foreground">Owed in this clan</span>
        <span className="font-semibold text-foreground tabular-nums">{formatBalance(addTotals(view.people.map((p) => p.owed)), 'to give back')}</span>
      </div>
      <div className="space-y-2">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a name" aria-label="Search a name" className={`${fieldClass} pl-9`} />
        </label>
        <div className={`grid grid-cols-2 gap-2 ${genders ? 'sm:grid-cols-3' : ''}`}>
          <SelectMenu value={status} onChange={setStatus} options={STATUS_OPTIONS} ariaLabel="Status" />
          {genders && <SelectMenu value={gender} onChange={setGender} options={genders} ariaLabel="Gender" />}
          <SelectMenu className={genders ? 'col-span-2 sm:col-span-1' : ''} value={sort} onChange={setSort} options={SORT_OPTIONS} ariaLabel="Sort by" />
        </div>
      </div>
      {rows.length > 0 && rows.length < view.people.length && <p className="text-xs text-muted-foreground">Showing {rows.length} of {view.people.length}</p>}
      {!rows.length ? <p className="py-8 text-center text-sm text-muted-foreground">{view.people.length ? 'Nobody matches.' : 'There are no mentees in this clan yet.'}</p> : (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {rows.map((p) => (
            <li key={p.menteeId}>
              <button type="button" onClick={() => onOpen(p.menteeId)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <Person
                  className="flex-1" size="md" person={p}
                  secondary={p.inClan ? `${p.creditsLeft} ${p.creditsLeft === 1 ? 'credit' : 'credits'} left · ${p.absences} ${p.absences === 1 ? 'absence' : 'absences'}` : awayLabel(p)}
                />
                {p.paymentWaiting && <Pill tone="warn">Payment sent</Pill>}
                {owes(p) ? <span className="shrink-0 text-sm font-semibold text-foreground tabular-nums">{formatBalance(p.owed, 'to give back')}</span>
                  : p.inClan && p.creditsLeft === 0 && settings.freeCredits > 0 ? <Pill tone="warn">No credits left</Pill> : null}
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SettingsTab({ view, readOnly }: { view: MentorAbsenceView; readOnly: boolean }) {
  const confirm = useConfirm();
  const invalidate = useInvalidate();
  const settings = view.settings!;
  const [currency, setCurrency] = useState(settings.currency);
  const [fine, setFine] = useState(amountText(settings.fineMinor));
  const [credits, setCredits] = useState(String(settings.freeCredits));
  const [busy, setBusy] = useState<string | null>(null);
  const on = settings.enabled && view.access.status === 'active';

  const chosen = view.currencies.find((c) => c.code === currency)!;
  const fineMinor = parseAmount(fine);
  const problem = !fineMinor ? 'Enter an amount above zero, like 500 or 4.50'
    : fineMinor > chosen.limitMinor ? `Your admin allows up to ${formatMoney(chosen.limitMinor, currency)}` : null;
  const changed = currency !== settings.currency || fineMinor !== settings.fineMinor || Number(credits) !== settings.freeCredits;

  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast.success(done); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Nothing was saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(null); }
  };
  const turnOff = async () => {
    if (!await confirm({
      title: `Turn this off for ${view.clan.name}?`,
      description: 'Reviews held while it is off are not counted, even if you turn it on again later, unless you add them yourself. Amounts already open stay open until you settle them.',
      confirmLabel: 'Turn off', variant: 'danger',
    })) return;
    await run('toggle', () => absenceCreditsApi.mentor.disable(view.clan.id), 'Turned off');
  };

  if (!on) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">Counting is off for {view.clan.name}. Turning it on counts from that day, never the reviews in between.</p>
        {view.access.status === 'active'
          ? <button type="button" disabled={readOnly || busy !== null} onClick={() => run('toggle', () => absenceCreditsApi.mentor.enable(view.clan.id), 'Turned on')} className={primaryButton}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Turn on</button>
          : <p className="text-sm text-muted-foreground">Pathment turned absence credits off for this workspace.</p>}
      </div>
    );
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || !changed || busy) return;
        void run('save', () => absenceCreditsApi.mentor.saveSettings(view.clan.id, { fineMinor: fineMinor!, currency, freeCredits: Number(credits) }), 'Saved. Your mentees are told.');
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-foreground">
          Fine per absence
          <input value={fine} onChange={(e) => setFine(e.target.value)} inputMode="decimal" aria-invalid={!!problem} aria-describedby="absence-fine-help" className={`${fieldClass} mt-1.5 font-normal`} />
        </label>
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground">Currency</p>
          <SelectMenu
            value={currency} disabled={view.currencyLocked} ariaLabel="Currency"
            onChange={(code) => { setCurrency(code); setFine(amountText(view.currencies.find((c) => c.code === code)!.defaultFineMinor)); }}
            options={view.currencies.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))}
          />
        </div>
      </div>
      <p id="absence-fine-help" role={problem ? 'alert' : undefined} className={`-mt-2 text-xs ${problem ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>
        {problem || `Your admin allows up to ${formatMoney(chosen.limitMinor, currency)}. A new fine applies to absences from now on.`}
        {view.currencyLocked && ' The currency can change once nobody has an open amount.'}
      </p>
      <div>
        <p className="mb-1.5 text-sm font-medium text-foreground">Free absences each quarter</p>
        <SelectMenu value={credits} onChange={setCredits} ariaLabel="Free absences each quarter"
          options={Array.from({ length: view.maxFreeCredits + 1 }, (_, n) => ({ value: String(n), label: n === 0 ? 'None' : String(n) }))} />
        <p className="mt-1.5 text-xs text-muted-foreground">Unused ones do not carry over. Excused absences never use one.</p>
      </div>
      <p className="text-sm text-muted-foreground">Counting since {formatDay(settings.startedOn)}.</p>
      <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
        <button type="button" onClick={turnOff} disabled={busy !== null} className={quietButton}>Turn off</button>
        <button type="submit" disabled={!!problem || !changed || readOnly || busy !== null} className={primaryButton}>{busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}Save</button>
      </div>
    </form>
  );
}

/** Leave requests waiting for an answer, on Clan Review itself. Nothing at all when there are none. */
export function LeaveRequestsPanel({ clanId, readOnly, onDecided }: { clanId: string | null; readOnly: boolean; onDecided: () => void }) {
  const { data } = useMentorAbsenceCredits(clanId);
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState<string | null>(null);
  if (!clanId || !data?.leave.length) return null;

  const decide = async (id: string, approved: boolean) => {
    setBusy(id);
    try { await absenceCreditsApi.mentor.decideLeave(clanId, id, approved); toast.success(approved ? 'Leave approved' : 'Leave declined'); onDecided(); }
    catch (e) { toast.error(extractApiErrorMessage(e, 'Your answer was not saved. Please try again.')); }
    finally { await invalidate(qk.absence.all); setBusy(null); }
  };

  return (
    <section aria-label="Leave requests" className="rounded-2xl border border-border bg-card">
      <h2 className="border-b border-border px-5 py-3 text-sm font-semibold text-foreground">Leave requests ({data.leave.length})</h2>
      <ul className="divide-y divide-border">
        {data.leave.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <Avatar name={l.menteeName} src={l.menteeAvatarUrl} size="md" />
            <div className="min-w-48 flex-1">
              <p className="text-sm text-foreground"><span className="font-medium">{l.menteeName}</span> · {formatDay(l.sessionDate)}</p>
              <p className="break-words text-sm text-muted-foreground">{l.reason}</p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => decide(l.id, false)} disabled={readOnly || busy !== null} className={quietButton}>Decline</button>
              <button type="button" onClick={() => decide(l.id, true)} disabled={readOnly || busy !== null} className={primaryButton}>{busy === l.id && <Loader2 className="h-4 w-4 animate-spin" />}Approve</button>
            </div>
          </li>
        ))}
      </ul>
      <p className="border-t border-border px-5 py-2.5 text-xs text-muted-foreground">Approved leave marks them Excused on that review. It uses no credit and adds no fine.</p>
    </section>
  );
}

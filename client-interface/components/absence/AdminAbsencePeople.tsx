'use client';

import { useMemo, useState } from 'react';
import { CalendarX2, Coins, Download, HandCoins, Search, Wallet } from 'lucide-react';
import { Drawer } from '@/components/shared/Drawer';
import { EmptyState } from '@/components/shared/EmptyState';
import { ErrorState } from '@/components/shared/ErrorState';
import { MetricTile } from '@/components/shared/MetricTile';
import { Person } from '@/components/shared/Person';
import { SelectMenu } from '@/components/shared/SelectMenu';
import { usePermissions } from '@/lib/hooks/usePermissions';
import { qk, STALE, useApiQuery } from '@/lib/query';
import { absenceCreditsApi } from '@/lib/services/absence-credits-api';
import type { AbsencePerson } from '@/lib/types/absence-credits';
import { addTotals, formatBalance, formatTotals, PERIOD_OPTIONS, periodRange, type AbsencePeriod } from '@/lib/utils/absence-credits';
import { peopleCsv, saveCsv } from '@/lib/utils/absence-credits-csv';
import { AbsencePersonPanel } from './AbsencePersonPanel';
import { fieldClass, Pill, quietButton, RowsSkeleton } from './AbsenceParts';

const PAGE = 50;
const STATUS = [
  { value: '', label: 'Any status' },
  { value: 'owes', label: 'Owes money' },
  { value: 'out', label: 'Out of credits' },
  { value: 'clear', label: 'Nothing owed' },
];
const SORT = [
  { value: 'unpaid', label: 'Most unpaid fines' },
  { value: 'absences', label: 'Most absences' },
  { value: 'name', label: 'Name' },
];
const owes = (p: AbsencePerson) => Object.keys(p.owed).length > 0;
const byName = (a: AbsencePerson, b: AbsencePerson) => a.name.localeCompare(b.name) || a.clanName.localeCompare(b.clanName);
/** Sorted by counts, never by money: PKR 500 and USD 5 have no order between them. */
const SORTERS: Record<string, (a: AbsencePerson, b: AbsencePerson) => number> = {
  unpaid: (a, b) => b.unpaidFines - a.unpaidFines || byName(a, b),
  absences: (a, b) => b.absences - a.absences || byName(a, b),
  name: byName,
};

export function AdminAbsencePeople() {
  const { can } = usePermissions();
  const [period, setPeriod] = useState<AbsencePeriod>('start');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [programId, setProgramId] = useState('');
  const [clanId, setClanId] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('unpaid');
  const [search, setSearch] = useState('');
  const [count, setCount] = useState(PAGE);
  const [open, setOpen] = useState<AbsencePerson | null>(null);
  const { from, to } = periodRange(period, custom);
  const { data, loading, error, refetch } = useApiQuery({
    queryKey: qk.absence.admin(from, to),
    queryFn: () => absenceCreditsApi.admin.view({ from, to }),
    staleTime: STALE.short,
    errorMessage: 'Could not load absence credits',
  });

  const programs = useMemo(() => [...new Map((data?.clans || []).filter((c) => c.programId).map((c) => [c.programId!, c.programName || 'Program'])).entries()], [data]);
  const clans = (data?.clans || []).filter((c) => !programId || c.programId === programId);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.people || [])
      .filter((p) => (!programId || p.programId === programId) && (!clanId || p.clanId === clanId))
      .filter((p) => (status === 'owes' ? owes(p) : status === 'out' ? p.inClan && p.creditsLeft === 0 : status === 'clear' ? !owes(p) : true))
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .sort(SORTERS[sort]);
  }, [data, programId, clanId, status, search, sort]);

  if (error) return <ErrorState message={error} onRetry={refetch} />;
  if (!loading && !data?.clans.length) {
    return <EmptyState title="No clan uses absence credits yet" description="A mentor turns it on for their own clan from Clan Review. Nothing counts until they do." />;
  }

  return (
    <div className="space-y-6">
      {loading ? <RowsSkeleton rows={2} /> : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricTile compact label="Owed now" value={<span className="text-xl">{formatBalance(addTotals(rows.map((r) => r.owed)), 'to give back')}</span>} icon={Wallet} tone={1} hint={`${rows.filter(owes).length} with something open`} />
          <MetricTile compact label="Collected" value={<span className="text-xl">{formatTotals(addTotals(rows.map((r) => r.collected)))}</span>} icon={HandCoins} tone={2} hint="For reviews in this period" />
          <MetricTile compact label="Absences" value={rows.reduce((n, r) => n + r.absences, 0)} icon={CalendarX2} tone={0} hint="In this period, not excused" />
          <MetricTile compact label="Out of credits" value={rows.filter((r) => r.inClan && r.creditsLeft === 0).length} icon={Coins} tone={3} hint="Their next absence adds a fine" />
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a name" aria-label="Search a name" className={`${fieldClass} pl-9`} />
        </label>
        <SelectMenu className="w-48" value={programId} onChange={(v) => { setProgramId(v); setClanId(''); }} ariaLabel="Program" options={[{ value: '', label: 'All programs' }, ...programs.map(([value, label]) => ({ value, label }))]} />
        <SelectMenu className="w-44" value={clanId} onChange={setClanId} ariaLabel="Clan" options={[{ value: '', label: 'All clans' }, ...clans.map((c) => ({ value: c.id, label: c.name }))]} />
        <SelectMenu className="w-40" value={status} onChange={setStatus} ariaLabel="Status" options={STATUS} />
        <SelectMenu className="w-52" value={period} onChange={(v) => setPeriod(v as AbsencePeriod)} ariaLabel="Period" options={PERIOD_OPTIONS} />
        <SelectMenu className="w-48" value={sort} onChange={setSort} ariaLabel="Sort by" options={SORT} />
        <button type="button" disabled={!rows.length} onClick={() => saveCsv(peopleCsv(rows), 'absence-credits.csv')} className={quietButton}><Download className="h-4 w-4" />CSV</button>
      </div>
      {period === 'custom' && (
        <div className="flex flex-wrap gap-3">
          <label className="text-xs text-muted-foreground">From<input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={`${fieldClass} mt-1`} /></label>
          <label className="text-xs text-muted-foreground">To<input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={`${fieldClass} mt-1`} /></label>
        </div>
      )}

      {loading ? <RowsSkeleton rows={6} /> : !rows.length ? <EmptyState title="Nobody matches" description="Change the filters to see more people." /> : (
        <div className="overflow-x-auto rounded-2xl border border-border bg-card">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b border-border text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-5 py-3 font-medium">Mentee</th>
                <th className="px-3 py-3 font-medium">Clan</th>
                <th className="px-3 py-3 text-right font-medium">Absences</th>
                <th className="px-3 py-3 text-right font-medium">Credits left</th>
                <th className="px-3 py-3 text-right font-medium">Collected</th>
                <th className="px-5 py-3 text-right font-medium">Owed now</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.slice(0, count).map((p) => (
                <tr key={`${p.clanId}:${p.menteeId}`} onClick={() => setOpen(p)} className="cursor-pointer hover:bg-muted/50">
                  <td className="px-5 py-3">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(p); }} className="w-full rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                      <Person person={{ name: p.name }} secondary={p.inClan ? p.programName : 'Left the clan'} />
                    </button>
                  </td>
                  <td className="px-3 py-3 text-foreground">{p.clanName}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{p.absences}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{!p.inClan ? '–' : p.counting ? p.creditsLeft : <Pill tone="quiet">Off</Pill>}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{formatTotals(p.collected, '–')}</td>
                  <td className="px-5 py-3 text-right font-semibold tabular-nums">{formatBalance(p.owed, 'to give back', '–')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > count && <div className="text-center"><button type="button" onClick={() => setCount((n) => n + PAGE)} className={quietButton}>Show more ({rows.length - count} left)</button></div>}

      <Drawer open={open !== null} onClose={() => setOpen(null)} width="lg" zClass="z-[70]" title={open?.name || ''} subtitle={open ? `${open.clanName}${open.programName ? ` · ${open.programName}` : ''}` : undefined}>
        {open && <AbsencePersonPanel scope="admin" clanId={open.clanId} menteeId={open.menteeId} canManage={can('mentee.manage')} />}
      </Drawer>
    </div>
  );
}

import type { AbsenceCharge, AbsenceTotals } from '../types/absence-credits';

const MINOR_PER_MAJOR = 100;

/** 50000, 'PKR' → 'PKR 500'. The code rather than a symbol, so two currencies can never look alike. */
export function formatMoney(minor: number, currency: string): string {
  const amount = Math.abs(minor) / MINOR_PER_MAJOR;
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `${minor < 0 ? '-' : ''}${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: 2 })}`;
}

/** Each currency on its own: 'PKR 500 + USD 5'. Never added together. */
export function formatTotals(totals: AbsenceTotals, none = 'Nothing'): string {
  const parts = Object.entries(totals).filter(([, minor]) => minor !== 0).map(([code, minor]) => formatMoney(minor, code));
  return parts.length ? parts.join(' + ') : none;
}

/** A balance: what is owed, and, when refunds outweigh it, what is owed back. Never a bare minus sign. */
export function formatBalance(totals: AbsenceTotals, back: string, none = 'Nothing'): string {
  const parts = Object.entries(totals).filter(([, minor]) => minor !== 0)
    .map(([code, minor]) => (minor < 0 ? `${formatMoney(-minor, code)} ${back}` : formatMoney(minor, code)));
  return parts.length ? parts.join(' + ') : none;
}

export function addTotals(rows: AbsenceTotals[]): AbsenceTotals {
  const out: AbsenceTotals = {};
  for (const row of rows) for (const [code, minor] of Object.entries(row)) out[code] = (out[code] || 0) + minor;
  return out;
}

/**
 * What somebody typed → minor units, or null when it is not an amount. Read
 * digit by digit: 19.99 * 100 is 1998.9999999999998 in floating point.
 */
export function parseAmount(text: string): number | null {
  const match = text.trim().replace(/,/g, '').match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  return Number(match[1]) * MINOR_PER_MAJOR + Number((match[2] || '').padEnd(2, '0'));
}

/** 50000 → '500', for an input. */
export function amountText(minor: number): string {
  return minor % MINOR_PER_MAJOR === 0 ? String(minor / MINOR_PER_MAJOR) : (minor / MINOR_PER_MAJOR).toFixed(2);
}

/** '2026-12-16' → 'Wed, 16 Dec 2026'. A review date has no time zone, so it must not be shifted by one. */
export function formatDay(day: string): string {
  return new Date(`${String(day).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  });
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export type AbsencePeriod = 'start' | '4weeks' | 'quarter' | 'custom';
export const PERIOD_OPTIONS: { value: AbsencePeriod; label: string }[] = [
  { value: 'start', label: 'All dates' },
  { value: '4weeks', label: 'Last 4 weeks' },
  { value: 'quarter', label: 'This quarter' },
  { value: 'custom', label: 'Choose dates' },
];

export function periodRange(period: AbsencePeriod, custom: { from: string; to: string }, now = new Date()): { from: string; to: string } {
  if (period === 'custom') return custom;
  if (period === '4weeks') return { from: iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 28)), to: '' };
  if (period === 'quarter') return { from: iso(new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1)), to: '' };
  return { from: '', to: '' };
}

export const inRange = (day: string, { from, to }: { from: string; to: string }) =>
  (!from || day.slice(0, 10) >= from) && (!to || day.slice(0, 10) <= to);

/** The same day `months` ago, or that month's last day when it is shorter: 31 Dec − 1 → 30 Nov. */
export function monthsAgo(months: number, now = new Date()): string {
  const last = new Date(now.getFullYear(), now.getMonth() - months + 1, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${last.getFullYear()}-${pad(last.getMonth() + 1)}-${pad(Math.min(now.getDate(), last.getDate()))}`;
}

/** The fines a mentee can pay now, one currency at a time. Money owed back to them is not a fine. */
export function payableFines(charges: AbsenceCharge[], wanted = ''): { currencies: string[]; currency: string; fines: AbsenceCharge[] } {
  const open = charges.filter((c) => c.kind === 'absence' && c.status === 'open');
  const currencies = [...new Set(open.map((c) => c.currency))];
  const currency = currencies.includes(wanted) ? wanted : currencies[0] || '';
  return { currencies, currency, fines: open.filter((c) => c.currency === currency).sort((a, b) => a.sessionDate.localeCompare(b.sessionDate)) };
}

export const METHOD_LABELS = { cash: 'Cash', bank_transfer: 'Bank transfer', other: 'Other' } as const;

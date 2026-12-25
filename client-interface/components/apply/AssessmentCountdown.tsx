'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CalendarClock, Globe, Loader2, Timer } from 'lucide-react';
import { LaunchFactGrid, type LaunchFacts } from '@/components/apply/AssessmentLaunch';
import { countdownParts, countdownText, serverClock } from '@/lib/assessments/opening';
import { formatMomentIn, getViewerTimeZone, isTimeZone, splitInZone, zoneLabel, zonePlace } from '@/lib/utils/datetime';

/** Ask the server again this often while waiting, in case the time was moved. */
const RECHECK_MS = 2 * 60 * 1000;
/** The time has come but the page isn't open yet (a dropped line): ask again. */
const RETRY_MS = 3000;

/**
 * An assessment that hasn't opened. Counts down on the server's clock and, at
 * zero, asks the server for the open one, which replaces this card with the
 * start button. Nothing here opens anything: the questions aren't in the page
 * and the server refuses a start until its own clock says so.
 */
export function AssessmentCountdownCard({ facts, opensAt, timezone, serverNow, blocker, onRefresh }: {
  facts: LaunchFacts;
  opensAt: string;
  /** The intake's timezone, shown too when it isn't the applicant's. */
  timezone?: string | null;
  serverNow?: string;
  /** What this device can't do, said now while there is time to change it. */
  blocker?: ReactNode;
  /** Load the status again without disturbing the page. */
  onRefresh: () => Promise<void> | void;
}) {
  const [left, setLeft] = useState(() => Date.parse(opensAt) - (serverNow ? Date.parse(serverNow) : Date.now()));
  const refreshRef = useRef(onRefresh);
  useEffect(() => { refreshRef.current = onRefresh; }, [onRefresh]);
  const busyRef = useRef(false);
  const askedAt = useRef(0);

  useEffect(() => {
    const clock = serverClock(serverNow);
    const pageTitle = document.title;
    const ask = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      askedAt.current = performance.now();
      try { await refreshRef.current(); } finally { busyRef.current = false; }
    };
    askedAt.current = performance.now();
    const tick = () => {
      const ms = Date.parse(opensAt) - clock.now();
      setLeft(ms);
      document.title = ms > 0 ? `${countdownText(countdownParts(ms))} · ${facts.title}` : `Opening · ${facts.title}`;
      const waited = performance.now() - askedAt.current;
      if ((ms <= 0 || clock.drifted()) ? waited > RETRY_MS || (ms <= 0 && ms > -1500) : waited > RECHECK_MS) void ask();
    };
    // Back from another tab or from sleep: timers were held, so look at once.
    const onShow = () => { if (document.visibilityState === 'visible') { tick(); if (performance.now() - askedAt.current > RETRY_MS) void ask(); } };
    tick();
    const id = setInterval(tick, 500);
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', onShow);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('online', onShow);
      document.title = pageTitle;
    };
  }, [opensAt, serverNow, facts.title]);

  const parts = countdownParts(left);
  const opening = left <= 0;
  const mine = getViewerTimeZone();
  // Two names for the same clock (Karachi and Tashkent) need saying only once.
  const theirs = isTimeZone(timezone) && JSON.stringify(splitInZone(opensAt, timezone)) !== JSON.stringify(splitInZone(opensAt, mine)) ? timezone : null;
  const tiles: [number, string][] = [[parts.days, 'days'], [parts.hours, 'hours'], [parts.minutes, 'minutes'], [parts.seconds, 'seconds']];

  return (
    <section className="mt-6 overflow-hidden rounded-2xl border border-brand-200 bg-card shadow-sm dark:border-brand-500/30">
      <div className="bg-gradient-to-br from-brand-600 to-brand-700 px-6 py-7 text-white">
        <p className="text-sm font-medium text-brand-50/90">{facts.title}</p>
        <h2 className="mt-1 text-xl font-semibold">{opening ? 'Opening your assessment' : 'Your assessment opens in'}</h2>

        {opening ? (
          <p className="mt-5 inline-flex items-center gap-2.5 text-sm" role="status"><Loader2 className="h-5 w-5 animate-spin" />One moment. The start button will appear here.</p>
        ) : (
          <div role="timer" aria-label={`Opens in ${parts.days} days, ${parts.hours} hours and ${parts.minutes} minutes`} className="mt-5 grid max-w-md grid-cols-4 gap-2 sm:gap-3">
            {tiles.map(([value, label]) => (
              <div key={label} aria-hidden className="rounded-xl bg-white/15 px-1 py-3 text-center">
                <p className="text-3xl font-semibold leading-none tabular-nums sm:text-4xl">{String(value).padStart(2, '0')}</p>
                <p className="mt-1.5 text-xs text-brand-50/90">{label}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-6">
        <div className="space-y-2 text-sm">
          <p className="flex items-start gap-2 text-slate-700">
            <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
            <span><span className="font-semibold text-slate-900">{formatMomentIn(opensAt)}</span>{` your time (${zonePlace(mine)}, ${zoneLabel(mine)})`}</span>
          </p>
          {theirs && (
            <p className="flex items-start gap-2 text-slate-600">
              <Globe className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
              <span>{`${formatMomentIn(opensAt, theirs)} in ${zonePlace(theirs)}`}</span>
            </p>
          )}
          {facts.dueAt && (
            <p className="flex items-start gap-2 text-slate-600">
              <Timer className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
              <span>{facts.timed
                ? `Start by ${formatMomentIn(facts.dueAt)} your time. You get the full ${facts.minutes} minutes once you begin.`
                : `Submit it by ${formatMomentIn(facts.dueAt)} your time.`}</span>
            </p>
          )}
        </div>

        <div className="mt-5"><LaunchFactGrid facts={facts} /></div>

        {blocker ? <div className="mt-5">{blocker}</div> : null}
        <p className="mt-5 text-sm text-slate-600">
          You can keep this page open or come back later with the same link. The start button appears here by itself when the time comes.
          {(facts.proctored || facts.hasVideo || facts.hasAudio) && ' Use the wait to find a quiet place, plug in your computer and disconnect any second screen.'}
        </p>
      </div>
    </section>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { leaveEnds, LONG_AWAY_MS, readLeaves, writeLeaves, type LeaveEnd } from '@/lib/proctoring/leaving';

/**
 * The hard edges of a proctored attempt, on top of what useProctor already
 * watches (tab hidden, fullscreen, copy, right-click, camera, snapshots):
 *
 *   - pasting, cutting and dropping text in are refused everywhere, so an
 *     answer can't be brought in from another app or a phone's clipboard;
 *   - the shortcuts for copying, printing, saving, viewing the source, the
 *     developer tools and find are swallowed;
 *   - selecting the question text is refused (selecting inside an answer
 *     box still works, so people can edit what they typed);
 *   - right-click and copy are refused;
 *   - the questions are covered the instant the page loses focus, so a
 *     snipping tool or another app opened over it finds nothing to capture;
 *   - a screenshot key covers them too, with a warning;
 *   - leaving (another tab, another app, closing or reloading) is counted, and
 *     the count is kept on the device so a refresh doesn't clear it. One
 *     warning; the second leave, or a long absence, ends it (see leaving.ts);
 *   - closing or reloading the page asks first.
 *
 * Every refusal is logged for the reviewers. Nothing here can stop a second
 * device; the camera and the snapshots are what deter that.
 */

const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.closest) return false;
  return !!el.closest('input, textarea, [contenteditable="true"], .cm-editor');
};

/** Ctrl/Cmd + key combinations that are always refused. */
const BLOCKED_WITH_MOD = new Set(['c', 'x', 'v', 'p', 's', 'u', 'f', 'g', 'o', 'r', 't', 'n', 'w']);

/** Print Screen, or the system's own shortcut (Win+Shift+S, Cmd+Shift+3/4/5) where the browser is told about it. */
export const isScreenshotKey = (e: { key: string; code?: string; metaKey: boolean; shiftKey: boolean }) =>
  e.key === 'PrintScreen' || (e.metaKey && e.shiftKey && ['KeyS', 'Digit3', 'Digit4', 'Digit5'].includes(e.code || ''));

export interface ExamLockdown {
  /** They left and came back: the questions are covered until they acknowledge. */
  awayOpen: boolean;
  /** How many times they left during this attempt. */
  awayCount: number;
  /** The page doesn't have focus right now: cover the questions. */
  masked: boolean;
  /** They pressed a screenshot key: covered until they acknowledge. */
  screenshotOpen: boolean;
  /** Leaving ended the attempt, and why. Never goes back. */
  ended: LeaveEnd | null;
  acknowledge: () => void;
  /** Forget this attempt's count (it was submitted). */
  clear: () => void;
}

export function useExamLockdown({ active, log, watchLeaving = true, storageKey = null, initialLeaves = 0, initialEnd = null, pauseAwayWatch = false, onEnd }: {
  active: boolean;
  log: (type: string, meta?: Record<string, unknown>) => void;
  /** Off for a preview: the same keys and menus are refused, but leaving is free. */
  watchLeaving?: boolean;
  /** Identifies the attempt, to remember its leaves on this device. */
  storageKey?: string | null;
  /** Leaves the server already knows about (they may be on another device). */
  initialLeaves?: number;
  /** The server already decided leaving ended it. */
  initialEnd?: LeaveEnd | null;
  /** A moment where losing focus is expected (a permission or screen-share picker is open). */
  pauseAwayWatch?: boolean;
  /** Leaving ended the attempt: submit it. Called again if the attempt comes back unsubmitted. */
  onEnd?: (reason: LeaveEnd) => void;
}): ExamLockdown {
  const [awayOpen, setAwayOpen] = useState(false);
  const [awayCount, setAwayCount] = useState(0);
  const [masked, setMasked] = useState(false);
  const [screenshotOpen, setScreenshotOpen] = useState(false);
  const [ended, setEnded] = useState<LeaveEnd | null>(null);
  const endedRef = useRef(false);
  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; }, [log]);
  const onEndRef = useRef(onEnd);
  useEffect(() => { onEndRef.current = onEnd; }, [onEnd]);
  const initialRef = useRef({ leaves: initialLeaves, end: initialEnd });
  useEffect(() => { initialRef.current = { leaves: initialLeaves, end: initialEnd }; }, [initialLeaves, initialEnd]);
  const countRef = useRef(0);
  const pauseRef = useRef(pauseAwayWatch);
  useEffect(() => { pauseRef.current = pauseAwayWatch; }, [pauseAwayWatch]);

  // Ended but still open: the submit didn't get through (offline, say). Keep trying.
  useEffect(() => {
    if (!active || !ended) return;
    const id = setInterval(() => onEndRef.current?.(ended), 5000);
    return () => clearInterval(id);
  }, [active, ended]);

  useEffect(() => {
    if (!active) return;
    const refuse = (type: string, meta?: Record<string, unknown>) => { if (watchLeaving) logRef.current(type, meta); };
    const end = (reason: LeaveEnd) => {
      if (endedRef.current) return;
      endedRef.current = true;
      setEnded(reason);
      refuse('auto_submitted_left_page', { reason, leaves: countRef.current });
      onEndRef.current?.(reason);
    };

    const onPaste = (e: ClipboardEvent) => { e.preventDefault(); e.stopPropagation(); refuse('paste_blocked'); };
    const onCut = (e: ClipboardEvent) => { e.preventDefault(); refuse('cut_blocked'); };
    const onDrop = (e: DragEvent) => { e.preventDefault(); refuse('drop_blocked'); };
    const onDragStart = (e: DragEvent) => { if (!editable(e.target)) e.preventDefault(); };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    // Logged by useProctor; refused here as well so a preview behaves the same.
    const onQuiet = (e: Event) => e.preventDefault();
    const shot = (e: KeyboardEvent) => {
      refuse('screenshot_key', { key: e.key });
      setScreenshotOpen(true);
      // Overwrite what the key just put on the clipboard, where the browser lets us.
      navigator.clipboard?.writeText('').catch(() => { });
    };
    const onSelectStart = (e: Event) => { if (!editable(e.target)) e.preventDefault(); };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (isScreenshotKey(e)) { e.preventDefault(); if (!e.repeat && e.key !== 'PrintScreen') shot(e); return; }
      const devtools = key === 'f12' || (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) || (e.metaKey && e.altKey && ['i', 'j', 'c', 'u'].includes(key));
      const blocked = devtools
        || key === 'f5'
        || (e.altKey && key === 'tab')
        || (mod && BLOCKED_WITH_MOD.has(key))
        || (mod && key === 'a' && !editable(e.target));
      if (blocked) {
        e.preventDefault();
        e.stopPropagation();
        refuse('shortcut_blocked', { key: `${mod ? (e.metaKey ? 'Cmd+' : 'Ctrl+') : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.key}` });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Windows only reports this key as it is released.
      if (e.key === 'PrintScreen') shot(e);
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };

    // Leaving: the tab hidden, the window losing focus to another app, or the page closed.
    let leftAt = 0;
    let longTimer: ReturnType<typeof setTimeout> | undefined;
    const remember = (closed = false) => writeLeaves(storageKey, { count: countRef.current, ...(leftAt ? { leftAt, closed } : {}) });
    const left = (reason: string) => {
      if (pauseRef.current || leftAt || endedRef.current) return;
      leftAt = Date.now();
      // Counted when they leave, not when they come back: someone who never
      // returns has still left.
      countRef.current += 1;
      setAwayCount(countRef.current);
      setAwayOpen(true);
      remember(reason === 'page_closed');
      refuse('left_assessment', { reason, count: countRef.current });
      const over = leaveEnds(countRef.current);
      if (over) { end(over); return; }
      longTimer = setTimeout(() => end('away_too_long'), LONG_AWAY_MS);
    };
    const back = () => {
      setMasked(false);
      if (!leftAt) return;
      clearTimeout(longTimer);
      const awayMs = Date.now() - leftAt;
      leftAt = 0;
      remember();
      refuse('returned_to_assessment', { awayMs });
      // A sleeping computer doesn't run the timer; the time away still counts.
      const over = leaveEnds(countRef.current, awayMs);
      if (over) end(over);
    };
    // Closing or reloading. The browser may hide the page a moment earlier: same leave.
    const onPageHide = () => {
      if (leftAt) { remember(true); refuse('page_closed'); } else left('page_closed');
    };
    if (watchLeaving) {
      const saved = readLeaves(storageKey);
      const known = Math.max(countRef.current, saved.count, initialRef.current.leaves);
      const fresh = known > countRef.current;
      countRef.current = known;
      setAwayCount(known);
      // Opening the page again: it was closed (or crashed) while they were away.
      const awayMs = saved.leftAt ? Math.max(0, Date.now() - saved.leftAt) : 0;
      if (saved.leftAt) refuse('returned_to_assessment', { awayMs, closed: true });
      const over = initialRef.current.end || leaveEnds(known, awayMs, true);
      if (over) end(over);
      if (fresh) setAwayOpen(true);
      remember();
    }
    const onVisibility = () => { if (document.hidden) left('tab_hidden'); else back(); };
    // Choosing a file opens a window of its own: expected, but not for ever.
    let pickingTimer: ReturnType<typeof setTimeout> | undefined;
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLInputElement | null;
      if (el?.tagName !== 'INPUT' || el.type !== 'file') return;
      clearTimeout(pickingTimer);
      pickingTimer = setTimeout(() => { pickingTimer = undefined; if (!document.hasFocus()) left('window_blur'); }, 60_000);
    };
    const onBlur = () => { if (pauseRef.current || pickingTimer) return; setMasked(true); window.setTimeout(() => { if (!document.hasFocus()) left(document.hidden ? 'tab_hidden' : 'window_blur'); else setMasked(false); }, 300); };
    const onFocus = () => { clearTimeout(pickingTimer); pickingTimer = undefined; back(); };

    const opts = { capture: true } as const;
    document.addEventListener('paste', onPaste, opts);
    document.addEventListener('cut', onCut, opts);
    document.addEventListener('drop', onDrop, opts);
    document.addEventListener('dragstart', onDragStart, opts);
    document.addEventListener('dragover', onDragOver, opts);
    document.addEventListener('selectstart', onSelectStart, opts);
    window.addEventListener('keydown', onKeyDown, opts);
    window.addEventListener('keyup', onKeyUp, opts);
    document.addEventListener('contextmenu', onQuiet, opts);
    document.addEventListener('copy', onQuiet, opts);
    if (watchLeaving) {
      window.addEventListener('beforeunload', onBeforeUnload);
      window.addEventListener('pagehide', onPageHide);
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('blur', onBlur);
      window.addEventListener('focus', onFocus);
      document.addEventListener('click', onClick, opts);
    }
    return () => {
      clearTimeout(longTimer);
      clearTimeout(pickingTimer);
      setMasked(false);
      document.removeEventListener('click', onClick, opts);
      document.removeEventListener('contextmenu', onQuiet, opts);
      document.removeEventListener('copy', onQuiet, opts);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('paste', onPaste, opts);
      document.removeEventListener('cut', onCut, opts);
      document.removeEventListener('drop', onDrop, opts);
      document.removeEventListener('dragstart', onDragStart, opts);
      document.removeEventListener('dragover', onDragOver, opts);
      document.removeEventListener('selectstart', onSelectStart, opts);
      window.removeEventListener('keydown', onKeyDown, opts);
      window.removeEventListener('keyup', onKeyUp, opts);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [active, watchLeaving, storageKey]);

  // Going to another page of this app is leaving too, and never blurs the window.
  const openRef = useRef(false);
  useEffect(() => { openRef.current = active && watchLeaving && !ended; }, [active, watchLeaving, ended]);
  const keyRef = useRef(storageKey);
  useEffect(() => { keyRef.current = storageKey; }, [storageKey]);
  useEffect(() => () => {
    if (!openRef.current) return;
    const saved = readLeaves(keyRef.current);
    if (saved.leftAt) return; // already counted
    writeLeaves(keyRef.current, { count: Math.max(saved.count, countRef.current) + 1, leftAt: Date.now(), closed: true });
    logRef.current('left_assessment', { reason: 'another_page', count: countRef.current + 1 });
  }, []);

  const acknowledge = useCallback(() => { setAwayOpen(false); setScreenshotOpen(false); }, []);
  const clear = useCallback(() => writeLeaves(storageKey, null), [storageKey]);
  return { awayOpen: active && awayOpen, awayCount, masked: active && masked, screenshotOpen: active && screenshotOpen, ended, acknowledge, clear };
}

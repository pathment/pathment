'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { readLeaves, writeLeaves } from '@/lib/proctoring/leaving';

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
 *   - a snip freezes the picture the instant its shortcut is complete, before
 *     the page hears of it or loses focus. So the page goes blank as soon as the
 *     Windows key goes down (Cmd+Shift on a Mac), before the S or the 4;
 *   - a screenshot key covers them too, with a warning;
 *   - so does reaching for the developer tools, and they stay covered while the
 *     tools are docked beside the page;
 *   - leaving (another tab, another app, closing or reloading) is counted, and
 *     the count is kept on the device so a refresh doesn't clear it. They
 *     are warned each time they come back; it never ends the attempt;
 *   - closing or reloading the page asks first.
 *
 * Every refusal is logged for the reviewers. A web page cannot stop every
 * capture: a snip on a timer, a recorder already running, some extensions, or a
 * second device still work. The watermark, the camera and the snapshots are what
 * deter those.
 */

const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  if (!el || !el.closest) return false;
  return !!el.closest('input, textarea, [contenteditable="true"], .cm-editor');
};

/** Ctrl/Cmd + key combinations that are always refused. */
const BLOCKED_WITH_MOD = new Set(['c', 'x', 'v', 'p', 's', 'u', 'f', 'g', 'o', 'r', 't', 'n', 'w']);

/** Print Screen, the system's own shortcut (Win+Shift+S, Cmd+Shift+3/4/5) where the browser is told about it, or the browser's own (Ctrl+Shift+S). */
export const isScreenshotKey = (e: { key: string; code?: string; metaKey: boolean; shiftKey: boolean; ctrlKey?: boolean }) =>
  e.key === 'PrintScreen' || (!!e.ctrlKey && e.shiftKey && e.code === 'KeyS') || (e.metaKey && e.shiftKey && ['KeyS', 'Digit3', 'Digit4', 'Digit5'].includes(e.code || ''));

/** Holding these is how a system screenshot starts: go blank before the last key. */
export const startsScreenshot = (e: { key: string; metaKey: boolean; shiftKey: boolean }, mac: boolean) => {
  const meta = e.metaKey || e.key === 'Meta';
  return mac ? meta && (e.shiftKey || e.key === 'Shift') : meta;
};

/**
 * Developer tools (or a side panel) docked beside a fullscreen page: they take
 * width or height, not both. Zoom changes both alike, so it never looks the same.
 */
export const panelDocked = (w: { innerWidth: number; innerHeight: number; outerWidth: number; outerHeight: number }) => {
  if (!w.innerWidth || !w.innerHeight || !w.outerWidth || !w.outerHeight) return false;
  const across = w.innerWidth / w.outerWidth;
  const down = w.innerHeight / w.outerHeight;
  return Math.min(across, down) / Math.max(across, down) < 0.85;
};

/** Blank the page now, without waiting for a render (see .exam-veil in globals.css). */
const veil = (on: boolean) => document.documentElement.toggleAttribute('data-exam-veil', on);

export interface ExamLockdown {
  /** They left and came back: the questions are covered until they acknowledge. */
  awayOpen: boolean;
  /** How many times they left during this attempt. */
  awayCount: number;
  /** How long the last absence was, once they are back. */
  lastAwayMs: number | null;
  /** The page doesn't have focus right now: cover the questions. */
  masked: boolean;
  /** They pressed a screenshot key: covered until they acknowledge. */
  screenshotOpen: boolean;
  /** They reached for the developer tools: covered until they acknowledge. */
  inspectOpen: boolean;
  /** Developer tools or a side panel are open beside the page: covered until closed. */
  panelOpen: boolean;
  acknowledge: () => void;
  /** Forget this attempt's count (it was submitted). */
  clear: () => void;
}

export function useExamLockdown({ active, log, watchLeaving = true, storageKey = null, initialLeaves = 0, pauseAwayWatch = false }: {
  active: boolean;
  log: (type: string, meta?: Record<string, unknown>) => void;
  /** Off for a preview: the same keys and menus are refused, but leaving is free. */
  watchLeaving?: boolean;
  /** Identifies the attempt, to remember its leaves on this device. */
  storageKey?: string | null;
  /** Leaves the server already knows about (they may be on another device). */
  initialLeaves?: number;
  /** A moment where losing focus is expected (a permission or screen-share picker is open). */
  pauseAwayWatch?: boolean;
}): ExamLockdown {
  const [awayOpen, setAwayOpen] = useState(false);
  const [awayCount, setAwayCount] = useState(0);
  const [masked, setMasked] = useState(false);
  const [screenshotOpen, setScreenshotOpen] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [lastAwayMs, setLastAwayMs] = useState<number | null>(null);
  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; }, [log]);
  const initialRef = useRef(initialLeaves);
  useEffect(() => { initialRef.current = initialLeaves; }, [initialLeaves]);
  const countRef = useRef(0);
  const pauseRef = useRef(pauseAwayWatch);
  useEffect(() => { pauseRef.current = pauseAwayWatch; }, [pauseAwayWatch]);

  useEffect(() => {
    if (!active) return;
    const refuse = (type: string, meta?: Record<string, unknown>) => { if (watchLeaving) logRef.current(type, meta); };

    const onPaste = (e: ClipboardEvent) => { e.preventDefault(); e.stopPropagation(); refuse('paste_blocked'); };
    const onCut = (e: ClipboardEvent) => { e.preventDefault(); refuse('cut_blocked'); };
    const onDrop = (e: DragEvent) => { e.preventDefault(); refuse('drop_blocked'); };
    const onDragStart = (e: DragEvent) => { if (!editable(e.target)) e.preventDefault(); };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    // Logged by useProctor; refused here as well so a preview behaves the same.
    const onQuiet = (e: Event) => e.preventDefault();
    const mac = /mac/i.test(navigator.platform || '');
    let veilTimer: ReturnType<typeof setTimeout> | undefined;
    let snipAt = 0; // when Windows+Shift (Cmd+Shift) was last held
    const hide = () => { clearTimeout(veilTimer); veilTimer = undefined; veil(true); };
    // A moment longer than the keys: the picture may still be being taken.
    const unhide = () => { if (!veilTimer) veilTimer = setTimeout(() => { veilTimer = undefined; veil(false); }, 700); };
    let lastShot = 0;
    const shot = (key: string) => {
      setScreenshotOpen(true);
      if (Date.now() - lastShot < 1000) return; // the same press, heard twice
      lastShot = Date.now();
      refuse('screenshot_key', { key });
      // Overwrite what the key just put on the clipboard, where the browser lets us.
      navigator.clipboard?.writeText('').catch(() => { });
    };
    const onSelectStart = (e: Event) => { if (!editable(e.target)) e.preventDefault(); };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (startsScreenshot(e, mac)) { hide(); if (e.shiftKey || e.key === 'Shift') snipAt = Date.now(); }
      if (isScreenshotKey(e)) { e.preventDefault(); hide(); if (!e.repeat) shot(e.key === 'PrintScreen' ? e.key : `${e.ctrlKey ? 'Ctrl' : mac ? 'Cmd' : 'Win'}+Shift+${e.key}`); if (!e.metaKey) unhide(); return; }
      const devtools = key === 'f12' || (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) || (e.metaKey && e.altKey && ['i', 'j', 'c', 'u'].includes(key));
      const blocked = devtools
        || key === 'f5'
        || (e.altKey && key === 'tab')
        || (mod && BLOCKED_WITH_MOD.has(key))
        || (mod && key === 'a' && !editable(e.target));
      if (blocked) {
        e.preventDefault();
        e.stopPropagation();
        if (devtools || (mod && key === 'u')) { setInspectOpen(true); if (e.repeat) return; }
        refuse('shortcut_blocked', { key: `${mod ? (e.metaKey ? 'Cmd+' : 'Ctrl+') : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.key}` });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // Windows only reports this key as it is released.
      if (e.key === 'PrintScreen') { hide(); shot(e.key); unhide(); }
      else if (!startsScreenshot({ key: '', metaKey: e.metaKey, shiftKey: e.shiftKey }, mac)) { if (document.documentElement.hasAttribute('data-exam-veil')) unhide(); }
    };
    // Only in fullscreen, where nothing else of the browser takes up room.
    const onResize = () => setPanelOpen(!!document.fullscreenElement && panelDocked(window));
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };

    // Leaving: the tab hidden, the window losing focus to another app, or the page closed.
    let leftAt = 0;
    const remember = () => writeLeaves(storageKey, { count: countRef.current, ...(leftAt ? { leftAt } : {}) });
    const left = (reason: string) => {
      if (pauseRef.current || leftAt) return;
      leftAt = Date.now();
      // Counted when they leave, not when they come back: someone who never
      // returns has still left.
      countRef.current += 1;
      setAwayCount(countRef.current);
      setAwayOpen(true);
      setLastAwayMs(null);
      remember();
      refuse('left_assessment', { reason, count: countRef.current });
    };
    const back = () => {
      setMasked(false);
      if (!leftAt) return;
      const awayMs = Date.now() - leftAt;
      leftAt = 0;
      setLastAwayMs(awayMs);
      remember();
      refuse('returned_to_assessment', { awayMs });
    };
    // Closing or reloading. The browser may hide the page a moment earlier: same leave.
    const onPageHide = () => {
      if (leftAt) refuse('page_closed'); else left('page_closed');
    };
    if (watchLeaving) {
      const saved = readLeaves(storageKey);
      const known = Math.max(countRef.current, saved.count, initialRef.current);
      const fresh = known > countRef.current;
      countRef.current = known;
      setAwayCount(known);
      // Opening the page again: it was closed (or crashed) while they were away.
      if (saved.leftAt) {
        const awayMs = Math.max(0, Date.now() - saved.leftAt);
        setLastAwayMs(awayMs);
        refuse('returned_to_assessment', { awayMs, closed: true });
      }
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
    const onBlur = () => {
      // Windows keeps the last key of a snip to itself: the page only loses focus.
      if (Date.now() - snipAt < 1500) { snipAt = 0; shot(mac ? 'Cmd+Shift' : 'Win+Shift'); }
      unhide(); // the cover below takes over; the keys' release may never be heard
      if (pauseRef.current || pickingTimer) return; setMasked(true); window.setTimeout(() => { if (!document.hasFocus()) left(document.hidden ? 'tab_hidden' : 'window_blur'); else setMasked(false); }, 300);
    };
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
    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onResize);
    // Going fullscreen resizes in steps: read it again once it has settled.
    const settle = setInterval(onResize, 1500);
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
      clearTimeout(pickingTimer);
      clearTimeout(veilTimer);
      clearInterval(settle);
      veil(false);
      setMasked(false);
      setPanelOpen(false);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onResize);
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
  useEffect(() => { openRef.current = active && watchLeaving; }, [active, watchLeaving]);
  const keyRef = useRef(storageKey);
  useEffect(() => { keyRef.current = storageKey; }, [storageKey]);
  useEffect(() => () => {
    if (!openRef.current) return;
    const saved = readLeaves(keyRef.current);
    if (saved.leftAt) return; // already counted
    writeLeaves(keyRef.current, { count: Math.max(saved.count, countRef.current) + 1, leftAt: Date.now() });
    logRef.current('left_assessment', { reason: 'another_page', count: countRef.current + 1 });
  }, []);

  const acknowledge = useCallback(() => { setAwayOpen(false); setScreenshotOpen(false); setInspectOpen(false); }, []);
  const clear = useCallback(() => writeLeaves(storageKey, null), [storageKey]);
  return { awayOpen: active && awayOpen, awayCount, lastAwayMs, masked: active && masked, screenshotOpen: active && screenshotOpen, inspectOpen: active && inspectOpen, panelOpen: active && panelOpen, acknowledge, clear };
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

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
 *   - leaving (another tab, another app, a notification click) stops the
 *     questions with a warning they must acknowledge, and each leave is
 *     counted where they can see it; the host decides what a count means
 *     (the intake assessment submits on the third);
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
const BLOCKED_WITH_MOD = new Set(['c', 'x', 'v', 'p', 's', 'u', 'f', 'g', 'o']);

export interface ExamLockdown {
  /** They came back from leaving: the questions are covered until they acknowledge. */
  awayOpen: boolean;
  /** How many times they left during this attempt (in this page). */
  awayCount: number;
  acknowledge: () => void;
}

export function useExamLockdown({ active, log, pauseAwayWatch = false, onLeave }: {
  active: boolean;
  log: (type: string, meta?: Record<string, unknown>) => void;
  /** Called the moment they leave, with how many times they have left so far (1, 2, 3…). */
  onLeave?: (count: number) => void;
  /** A moment where losing focus is expected (the screen-share picker is open). */
  pauseAwayWatch?: boolean;
}): ExamLockdown {
  const [awayOpen, setAwayOpen] = useState(false);
  const [awayCount, setAwayCount] = useState(0);
  const logRef = useRef(log);
  useEffect(() => { logRef.current = log; }, [log]);
  const onLeaveRef = useRef(onLeave);
  useEffect(() => { onLeaveRef.current = onLeave; }, [onLeave]);
  const countRef = useRef(0);
  const pauseRef = useRef(pauseAwayWatch);
  useEffect(() => { pauseRef.current = pauseAwayWatch; }, [pauseAwayWatch]);

  useEffect(() => {
    if (!active) return;
    const refuse = (type: string, meta?: Record<string, unknown>) => logRef.current(type, meta);

    const onPaste = (e: ClipboardEvent) => { e.preventDefault(); e.stopPropagation(); refuse('paste_blocked'); };
    const onCut = (e: ClipboardEvent) => { e.preventDefault(); refuse('cut_blocked'); };
    const onDrop = (e: DragEvent) => { e.preventDefault(); refuse('drop_blocked'); };
    const onDragStart = (e: DragEvent) => { if (!editable(e.target)) e.preventDefault(); };
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onSelectStart = (e: Event) => { if (!editable(e.target)) e.preventDefault(); };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      const devtools = key === 'f12' || (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) || (e.metaKey && e.altKey && ['i', 'j', 'c', 'u'].includes(key));
      const blocked = devtools
        || (mod && BLOCKED_WITH_MOD.has(key))
        || (mod && key === 'a' && !editable(e.target));
      if (blocked) {
        e.preventDefault();
        e.stopPropagation();
        refuse('shortcut_blocked', { key: `${mod ? (e.metaKey ? 'Cmd+' : 'Ctrl+') : ''}${e.shiftKey ? 'Shift+' : ''}${e.altKey ? 'Alt+' : ''}${e.key}` });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        refuse('screenshot_key');
        // Overwrite what the key just put on the clipboard, where the browser lets us.
        navigator.clipboard?.writeText('').catch(() => { });
      }
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };

    // Leaving: the tab hidden, or the window losing focus to another app.
    let leftAt = 0;
    const left = (reason: string) => {
      if (pauseRef.current || leftAt) return;
      leftAt = Date.now();
      // Counted when they leave, not when they come back: someone who never
      // returns has still left, and the host may act on it straight away.
      countRef.current += 1;
      setAwayCount(countRef.current);
      refuse('left_assessment', { reason, count: countRef.current });
      onLeaveRef.current?.(countRef.current);
    };
    const back = () => {
      if (!leftAt) return;
      const awayMs = Date.now() - leftAt;
      leftAt = 0;
      // A blink (a system popup that took focus for a moment) still counts, but is labelled.
      refuse('returned_to_assessment', { awayMs });
      setAwayOpen(true);
    };
    const onVisibility = () => { if (document.hidden) left('tab_hidden'); else back(); };
    const onBlur = () => { window.setTimeout(() => { if (!document.hasFocus()) left(document.hidden ? 'tab_hidden' : 'window_blur'); }, 300); };
    const onFocus = () => back();

    const opts = { capture: true } as const;
    document.addEventListener('paste', onPaste, opts);
    document.addEventListener('cut', onCut, opts);
    document.addEventListener('drop', onDrop, opts);
    document.addEventListener('dragstart', onDragStart, opts);
    document.addEventListener('dragover', onDragOver, opts);
    document.addEventListener('selectstart', onSelectStart, opts);
    window.addEventListener('keydown', onKeyDown, opts);
    window.addEventListener('keyup', onKeyUp, opts);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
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
  }, [active]);

  const acknowledge = useCallback(() => setAwayOpen(false), []);
  return { awayOpen: active && awayOpen, awayCount, acknowledge };
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, LayoutTemplate, Loader2, MoreHorizontal, Pencil, RefreshCw, Save, Trash2 } from 'lucide-react';

import { scheduleApi, type PlanSlot, type SelectableTemplate } from '@/lib/services/schedule-api';
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { Dropdown } from '@/components/shared/Dropdown';
import { appliedMessage, blocksFromDay, dayMatches, templateSummary } from '@/lib/schedule/day-templates';

/**
 * Day templates, inside the day planner.
 *
 * A mentor sets up the same day for mentee after mentee, so this puts their
 * own templates and the workspace's one click from an empty day, saves the day
 * they just arranged as a template, and applies one again after it changes.
 * Re-applying retimes the mentor's blocks by name; the server never touches a
 * block the mentee owns or moved.
 *
 * A mentee sees only what an admin offered them, behind one button, and
 * taking one only ever adds blocks. Which list comes back is the server's call
 * (`GET /schedules/board/:menteeId/templates`), so neither side guesses.
 */
export function DayTemplates({
  menteeId,
  clanId,
  slots,
  mine,
  canAssign,
  onApplied,
}: {
  menteeId: string;
  clanId: string | null;
  slots: PlanSlot[];
  /** The mentee looking at their own day. */
  mine: boolean;
  /** A mentor (or admin) planning this mentee's day. */
  canAssign: boolean;
  onApplied: () => Promise<void> | void;
}) {
  const confirm = useConfirm();
  const mentorSide = canAssign && !mine;
  const [templates, setTemplates] = useState<SelectableTemplate[] | null>(null);
  // An empty day is exactly when a template helps, so it opens by itself then.
  const [open, setOpen] = useState(mentorSide && slots.length === 0);
  const [working, setWorking] = useState<string | null>(null);
  /** The name field: a new template from this day, or renaming one. */
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await scheduleApi.listSelectableTemplates(menteeId, clanId);
      setTemplates(r.data?.templates ?? []);
    } catch {
      // Quiet: a missing list means no button, never an error on someone's day.
      setTemplates([]);
    }
  }, [menteeId, clanId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (key: string, fn: () => Promise<void>, failure: string) => {
    setWorking(key);
    try { await fn(); } catch (e) { toast.error(extractApiErrorMessage(e, failure)); } finally { setWorking(null); }
  };

  const apply = (t: SelectableTemplate) => run(`apply:${t.id}`, async () => {
    const res = await scheduleApi.applySelectableTemplate(menteeId, t.id, clanId);
    toast.success(appliedMessage(res.data ?? {}, { mine }));
    if (mine) setOpen(false);
    await onApplied();
  }, 'Could not apply that template');

  const dayBlocks = blocksFromDay(slots);

  const saveName = () => {
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return;
    return run('save', async () => {
      if (naming.id) {
        await scheduleApi.updateTemplate(naming.id, { name });
        toast.success('Template renamed');
      } else {
        await scheduleApi.createTemplate({ name, blocks: dayBlocks });
        toast.success(`Saved “${name}” with ${dayBlocks.length} block${dayBlocks.length === 1 ? '' : 's'}`);
      }
      setNaming(null);
      await refresh();
    }, 'Could not save that template');
  };

  const updateFromDay = async (t: SelectableTemplate) => {
    const ok = await confirm({
      title: `Update “${t.name}” from this day?`,
      description: `Its blocks become the ${dayBlocks.length} on this day. Days you already set up keep their blocks until you apply it again.`,
      confirmLabel: 'Update template',
    });
    if (!ok) return;
    await run(`update:${t.id}`, async () => {
      await scheduleApi.updateTemplate(t.id, { blocks: dayBlocks });
      toast.success(`Updated “${t.name}”`);
      await refresh();
    }, 'Could not update that template');
  };

  const remove = async (t: SelectableTemplate) => {
    const ok = await confirm({
      title: `Delete “${t.name}”?`,
      description: 'Days already set up from it keep their blocks. This cannot be undone.',
      confirmLabel: 'Delete template',
      variant: 'danger',
    });
    if (!ok) return;
    await run(`delete:${t.id}`, async () => {
      await scheduleApi.deleteTemplate(t.id);
      toast.success('Template deleted');
      await refresh();
    }, 'Could not delete that template');
  };

  if (templates === null) return null;
  // A mentee with nothing on offer gets no button that leads nowhere.
  if (!mentorSide && (!mine || templates.length === 0)) return null;

  const toggle = (
    <button
      type="button"
      onClick={() => setOpen((v) => !v)}
      aria-expanded={open}
      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700 dark:border-slate-700 dark:text-slate-300"
    >
      <LayoutTemplate className="h-4 w-4" aria-hidden />
      {mentorSide ? 'Day templates' : 'Start from a template'}
      {mentorSide && templates.length > 0 && (
        <span className="rounded-full bg-slate-100 px-1.5 text-[11px] tabular-nums text-muted-foreground dark:bg-slate-800">
          {templates.length}
        </span>
      )}
    </button>
  );

  if (!open) return toggle;

  // A fragment, so the button stays beside "Add a block" and the panel takes
  // the next full row of the same flex-wrap.
  return (
    <>
      {toggle}
      <section
        aria-label="Day templates"
        className="basis-full rounded-2xl border border-slate-200 bg-card p-4 dark:border-slate-800 dark:bg-slate-900/40"
      >
        {mentorSide && (
          <div className="mb-3 flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-muted-foreground">
                Apply one to set up this day in one go. Applying again after a change retimes your blocks; theirs stay put.
              </p>
            </div>
            {naming?.id === null ? null : (
              <button
                type="button"
                disabled={dayBlocks.length === 0}
                title={dayBlocks.length === 0 ? 'Add a block first' : undefined}
                onClick={() => setNaming({ id: null, name: '' })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-brand-300 hover:text-brand-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300"
              >
                <Save className="h-3.5 w-3.5" aria-hidden />
                Save this day as a template
              </button>
            )}
          </div>
        )}

        {naming && (
          <form
            onSubmit={(e) => { e.preventDefault(); void saveName(); }}
            className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50/50 p-2.5 dark:border-brand-500/30 dark:bg-brand-500/10"
          >
            <input
              autoFocus
              aria-label="Template name"
              placeholder={naming.id ? 'New name' : 'e.g. Core team day'}
              value={naming.name}
              onChange={(e) => setNaming({ ...naming, name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Escape') setNaming(null); }}
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-card px-2.5 py-1.5 text-sm text-foreground outline-none focus:border-brand-400 dark:border-slate-700"
            />
            <button
              type="submit"
              disabled={!naming.name.trim() || working === 'save'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {working === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Check className="h-3.5 w-3.5" aria-hidden />}
              {naming.id ? 'Rename' : `Save ${dayBlocks.length} block${dayBlocks.length === 1 ? '' : 's'}`}
            </button>
            <button type="button" onClick={() => setNaming(null)} className="px-2 text-xs text-muted-foreground hover:text-foreground">
              Cancel
            </button>
          </form>
        )}

        {templates.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 px-3 py-4 text-center text-xs text-muted-foreground dark:border-slate-700">
            No templates yet. Set up this day, then save it as a template to reuse it for the next mentee.
          </p>
        ) : (
          <ul className={mentorSide ? 'space-y-2' : 'grid gap-2 sm:grid-cols-2'}>
            {templates.map((t) => {
              const applied = dayMatches(slots, t.blocks);
              const applying = working === `apply:${t.id}`;
              return (
                <li
                  key={t.id}
                  className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-800"
                >
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-foreground">
                      <span className="truncate">{t.name}</span>
                      {mentorSide && (
                        <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground dark:bg-slate-800">
                          {t.source === 'mine' ? 'Yours' : 'Workspace'}
                        </span>
                      )}
                      {applied && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-brand-50 px-1.5 py-0.5 text-[10px] font-medium text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
                          <Check className="h-3 w-3" aria-hidden /> On this day
                        </span>
                      )}
                    </p>
                    {t.description && <p className="mt-0.5 text-xs text-muted-foreground">{t.description}</p>}
                    <p className="mt-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {templateSummary(t.blocks)}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={working !== null}
                    onClick={() => void apply(t)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50/70 px-2.5 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-100 disabled:opacity-50 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-300"
                  >
                    {applying && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                    {applied && mentorSide ? 'Apply again' : 'Apply'}
                  </button>
                  {mentorSide && t.source === 'mine' && (
                    <Dropdown
                      align="end"
                      width="w-56"
                      trigger={({ toggle: openMenu }) => (
                        <button
                          type="button"
                          onClick={openMenu}
                          aria-label={`More for ${t.name}`}
                          className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden />
                        </button>
                      )}
                    >
                      {(close) => (
                        <div className="py-1">
                          <MenuItem
                            icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden />}
                            disabled={dayBlocks.length === 0}
                            onClick={() => { close(); void updateFromDay(t); }}
                          >
                            Update from this day
                          </MenuItem>
                          <MenuItem
                            icon={<Pencil className="h-3.5 w-3.5" aria-hidden />}
                            onClick={() => { close(); setNaming({ id: t.id, name: t.name }); }}
                          >
                            Rename
                          </MenuItem>
                          <MenuItem
                            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
                            danger
                            onClick={() => { close(); void remove(t); }}
                          >
                            Delete
                          </MenuItem>
                        </div>
                      )}
                    </Dropdown>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* "Apply template" reads like it might replace the day. It never does. */}
        <p className="mt-2.5 text-[11px] text-muted-foreground">
          {mentorSide
            ? 'Blocks are added to their day, never removed. Work already in a block stays in it.'
            : 'Blocks are added to your day. Nothing you or your mentor already set is changed.'}
        </p>
      </section>
    </>
  );
}

function MenuItem({
  icon, children, onClick, disabled, danger,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50 disabled:opacity-40 dark:hover:bg-slate-800 ${
        danger ? 'text-red-600 dark:text-red-400' : 'text-foreground'
      }`}
    >
      {icon}
      {children}
    </button>
  );
}

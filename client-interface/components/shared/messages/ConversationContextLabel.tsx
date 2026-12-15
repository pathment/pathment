'use client';

import { Users, UserX } from 'lucide-react';

import type { ConversationContext } from '@/lib/types/messaging';
import {
  describeConversationContext,
  headerLine,
  rowLine,
  type ClanLine,
  type ContextTone,
} from '@/lib/utils/conversation-context';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ProgramPicture } from '@/components/shared/ProgramPicture';

/**
 * Where the other person in a conversation is: their clan and programme, as
 * the viewer is allowed to see them. Renders nothing when there is nothing the
 * viewer may see, so a mentee's inbox never hints at a classmate's other clans.
 *
 *   header  one line under the name in the chat header
 *   row     a compact line in the conversation list
 *
 * Every other clan sits behind a "+N" chip; hovering or focusing the line shows
 * all of them with their kind, programme and state.
 */

const TONE_TEXT: Record<ContextTone, string> = {
  brand: 'text-brand-700 dark:text-brand-300',
  amber: 'text-amber-700 dark:text-amber-300',
  muted: 'text-slate-500 dark:text-slate-400',
};

const TONE_DOT: Record<ContextTone, string> = {
  brand: 'bg-brand-500',
  amber: 'bg-amber-500',
  muted: 'bg-slate-400',
};

function ClanDetail({ line, lead }: { line: ClanLine; lead?: boolean }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${TONE_DOT[line.tone]}`} aria-hidden />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold leading-snug text-foreground">
          {line.name}
          {lead && (
            <span className="ml-1.5 rounded-full bg-brand-500/15 px-1.5 py-px text-[10px] font-semibold text-brand-700 dark:text-brand-300">
              Shown first
            </span>
          )}
        </p>
        <p className="text-[11.5px] leading-snug text-muted-foreground">
          {[line.seat, line.kind, line.programName, line.paused ? 'Paused' : null].filter(Boolean).join(' · ')}
        </p>
      </div>
    </li>
  );
}

export default function ConversationContextLabel({
  context,
  variant,
  fallback,
}: {
  context: ConversationContext | null | undefined;
  variant: 'header' | 'row';
  /** Shown in the header when there is no clan context (the email, as before). */
  fallback?: string;
}) {
  const description = describeConversationContext(context);

  if (!description) {
    if (variant === 'header' && fallback) {
      return <p className="text-xs text-muted-foreground truncate">{fallback}</p>;
    }
    return null;
  }

  const { primary, others, summary } = description;
  const isNone = context?.state !== 'clan';
  const Icon = isNone ? UserX : Users;
  const text = variant === 'header' ? headerLine(primary) : rowLine(primary);

  const line = (
    <span
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${
        variant === 'header' ? 'text-xs' : 'text-[11px]'
      } ${TONE_TEXT[primary.tone]}`}
    >
      {variant === 'header' && primary.programName ? (
        <ProgramPicture name={primary.programName} src={primary.programPictureUrl} size="xs" />
      ) : (
        <Icon className={variant === 'header' ? 'size-3.5 shrink-0' : 'size-3 shrink-0'} aria-hidden />
      )}
      <span className="truncate font-medium">{text}</span>
      {variant === 'header' && !isNone && (
        <span className="hidden sm:inline shrink-0 rounded-full border border-border bg-muted/60 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
          {primary.paused ? `${primary.kind}, paused` : primary.kind}
        </span>
      )}
      {variant === 'row' && primary.paused && (
        <span className="shrink-0 text-muted-foreground">· Paused</span>
      )}
      {others.length > 0 && (
        <span className="shrink-0 rounded-full bg-brand-500/10 px-1.5 py-px text-[10px] font-semibold text-brand-700 dark:text-brand-300">
          +{others.length}
        </span>
      )}
    </span>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-label={summary}
          onClick={(event) => event.stopPropagation()}
          className="flex min-w-0 max-w-full cursor-default rounded focus-visible:outline-2 focus-visible:outline-brand-500"
        >
          {line}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        sideOffset={6}
        // The shared tooltip is a dark chip with a matching arrow; this one is
        // a card, so the arrow would point out of nowhere.
        className="[&_.fill-primary]:hidden! max-w-72 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-lg"
      >
        <p className="mb-2 text-[10.5px] font-semibold uppercase tracking-wide text-muted-foreground">
          {isNone ? 'Clan' : others.length ? 'Clans you can see' : 'Clan'}
        </p>
        <ul className="space-y-2">
          <ClanDetail line={primary} lead={others.length > 0} />
          {others.map((other, index) => (
            <ClanDetail key={`${other.name}-${index}`} line={other} />
          ))}
        </ul>
        {fallback && (
          <p className="mt-2.5 border-t border-border pt-2 text-[11px] text-muted-foreground truncate">{fallback}</p>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

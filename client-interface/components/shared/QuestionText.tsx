import { Fragment } from 'react';
import { inlineParts, promptParts } from '@/lib/assessments/prompt';

function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineParts(text).map((p, i) => (p.kind === 'bold' ? <strong key={i} className="font-semibold text-slate-900">{p.text}</strong>
        : p.kind === 'code' ? <code key={i} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[0.9em] [font-variant-ligatures:none] text-slate-900 dark:bg-white/10">{p.text}</code>
          : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}

/**
 * A question as it was written: paragraphs, real lists and code blocks (no font
 * ligatures: `>=` has to look like what they type). The one
 * way to show an assessment question, to applicants (`lg`) and to staff (`sm`).
 */
export function QuestionText({ prompt, size = 'sm', number, required }: {
  prompt: string;
  size?: 'lg' | 'sm';
  /** Shown before the first line. */
  number?: number;
  required?: boolean;
}) {
  const parts = promptParts(prompt);
  const lg = size === 'lg';
  const body = lg ? 'text-base leading-7 text-slate-700 sm:text-[17px]' : 'text-sm leading-relaxed text-slate-600';
  const lead = lg ? 'text-lg font-medium leading-8 text-slate-900 sm:text-xl' : 'text-sm font-medium leading-relaxed text-slate-800';
  return (
    <div className={`min-w-0 break-words ${lg ? 'space-y-4' : 'space-y-2'}`}>
      {parts.map((part, i) => {
        if (part.kind === 'code') {
          return <pre key={i} className={`overflow-x-auto rounded-xl bg-slate-900 font-mono text-slate-100 [font-variant-ligatures:none] ${lg ? 'px-5 py-4 text-[15px] leading-7' : 'px-3 py-2 text-xs leading-relaxed'}`}>{part.text}</pre>;
        }
        if (part.kind === 'list') {
          const List = part.ordered ? 'ol' : 'ul';
          return (
            <List key={i} start={part.ordered ? part.start : undefined}
              className={`${body} ${part.ordered ? 'list-decimal' : 'list-disc'} ${lg ? 'space-y-2 pl-7' : 'space-y-1 pl-5'} marker:font-semibold marker:text-brand-600`}>
              {part.items.map((item, k) => <li key={k} className="whitespace-pre-line pl-1"><Inline text={item} /></li>)}
            </List>
          );
        }
        return (
          <p key={i} className={`whitespace-pre-line ${i === 0 ? lead : body}`}>
            {i === 0 && number !== undefined && <span className="mr-1 font-normal text-slate-400">{number}.</span>}
            <Inline text={part.text} />
            {i === 0 && required && <span className="text-rose-500"> *</span>}
          </p>
        );
      })}
    </div>
  );
}

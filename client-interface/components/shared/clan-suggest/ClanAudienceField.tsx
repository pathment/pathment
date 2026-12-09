'use client';

import type { Audience } from '@/lib/clans/suggest';

/**
 * Who a clan is for: anyone, girls, or boys.
 *
 * Every placement suggestion respects it — a girls' clan is never suggested
 * for a boy, a boys' clan never for a girl, and a girl is offered her clan
 * before a mixed one. Left on "Anyone", a clan whose mentees are nearly all one
 * gender is still read that way; setting it here makes it explicit.
 */
const OPTIONS: { value: '' | 'female' | 'male'; label: string }[] = [
  { value: '', label: 'Anyone (mixed)' },
  { value: 'female', label: 'Girls only' },
  { value: 'male', label: 'Boys only' },
];

export function ClanAudienceField({
  value,
  onChange,
  className = '',
  id = 'clan-audience',
}: {
  value: Audience;
  onChange: (audience: Audience) => void;
  className?: string;
  id?: string;
}) {
  return (
    <div>
      <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-sm" role="radiogroup" aria-labelledby={`${id}-label`}>
        {OPTIONS.map((o) => {
          const on = (value ?? '') === o.value;
          return (
            <button
              key={o.value || 'any'}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange((o.value || null) as Audience)}
              className={`rounded-md px-3 py-1.5 ${on ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-slate-900'} ${className}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-slate-400">
        Suggestions never send a boy to a girls&apos; clan or a girl to a boys&apos; clan. You can still place anyone here by hand.
      </p>
    </div>
  );
}

export default ClanAudienceField;

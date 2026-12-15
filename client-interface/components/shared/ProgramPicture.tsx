'use client';

import { useState } from 'react';
import { BookOpen } from 'lucide-react';
import { programInitials, programPictureSrc, programShade } from '@/lib/utils/program-picture';

/**
 * A program's picture, or its initials when it has none or it will not load.
 *
 * A rounded square, so it never reads as a person or a clan (those are round).
 * It always sits next to the program's name, so it is hidden from screen
 * readers rather than announcing the name twice.
 */

const SIZES = {
  /** Inside a line of text: tables, filters, labels. */
  xs: { px: 24, tile: 'size-6 rounded-md text-[10px]', icon: 'size-3.5' },
  /** List rows. */
  sm: { px: 40, tile: 'size-10 rounded-lg text-sm', icon: 'size-5' },
  /** Cards. */
  md: { px: 56, tile: 'size-14 rounded-xl text-lg', icon: 'size-6' },
  /** Page headers. */
  lg: { px: 96, tile: 'size-20 sm:size-24 rounded-2xl text-3xl', icon: 'size-9' },
} as const;

export type ProgramPictureSize = keyof typeof SIZES;

export function ProgramPicture({
  name,
  src,
  size = 'sm',
  className = '',
}: {
  name?: string | null;
  src?: string | null;
  size?: ProgramPictureSize;
  className?: string;
}) {
  const { px, tile, icon } = SIZES[size];
  // The address that failed, not a flag: a new picture gets its own chance.
  const [failed, setFailed] = useState<string | null>(null);
  const url = programPictureSrc(src, px);

  if (url && failed !== url) {
    return (
      <span aria-hidden className={`${tile} relative inline-block shrink-0 overflow-hidden bg-muted ${className}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(url)} className="h-full w-full object-cover" />
        {/* On top of the image, so a picture on white still has an edge. */}
        <span className="absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-black/10 dark:ring-white/15" />
      </span>
    );
  }

  const initials = programInitials(name || '');
  return (
    <span
      aria-hidden
      className={`${tile} relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden bg-gradient-to-br font-semibold tracking-tight text-white ${programShade(name || '')} ${className}`}
    >
      {/* A soft corner light, so the tile reads as a cover and not a flat chip. */}
      <span className="absolute -right-1/4 -top-1/4 size-3/4 rounded-full bg-white/15" />
      <span className="relative">{initials || <BookOpen className={icon} />}</span>
    </span>
  );
}

export default ProgramPicture;

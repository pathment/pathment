/**
 * The rules of a program's picture, apart from drawing it
 * (components/shared/ProgramPicture) and saving it (ProgramPictureEditor).
 *
 * No program has a picture until an admin adds one, so the initials tile is
 * the normal case, not an error state.
 */

/** Kept equal to server/src/services/programPictureService.js, which decides. */
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
export const PICTURE_MIN_SIDE = 256;
export const PICTURE_MESSAGES = {
  type: 'Choose a PNG or JPG image.',
  size: 'That image is over 5 MB. Please pick a smaller one.',
  small: `This picture is too small. Choose one at least ${PICTURE_MIN_SIDE} × ${PICTURE_MIN_SIDE} px.`,
  failed: 'Could not upload the picture. Your current picture has not changed. Try again.',
};

/** First letters of the first two words, or the first two letters of one word. */
export function programInitials(name: string): string {
  const words = (name || '').match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => [...w][0]) : [...(words[0] ?? '')].slice(0, 2);
  return letters.join('').toUpperCase();
}

/**
 * Brand tokens only, so the tile follows the workspace's accent. White text
 * sits on these: nothing lighter than 600.
 */
const SHADES = [
  'from-brand-600 to-brand-800',
  'from-brand-700 to-brand-900',
  'from-brand-800 to-brand-600',
  'from-brand-600 to-brand-950',
];

export function programShade(name: string): string {
  let hash = 0;
  for (const ch of name || '') hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return SHADES[hash % SHADES.length];
}

const CLOUDINARY = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload)\/(.+)$/;

/** The picture at twice its drawn size (for sharp screens), not the 1024px original. */
export function programPictureSrc(url: string | null | undefined, size: number): string | null {
  if (!url) return null;
  const match = url.match(CLOUDINARY);
  if (!match) return url;
  const px = size * 2;
  return `${match[1]}/c_fill,g_center,w_${px},h_${px},f_auto,q_auto/${match[2]}`;
}

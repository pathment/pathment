/**
 * Downloading an uploaded file under the name it was uploaded with.
 *
 * Files live on Cloudinary, another origin, and a browser ignores
 * `<a download="name">` across origins: it saves Cloudinary's name instead.
 * For documents that name was "file_xxxxx" with no extension, so a perfectly
 * good PDF landed as a file the computer would not open. Fetching the bytes
 * and saving them from a same-origin blob URL keeps the real name. Cloudinary
 * allows the fetch (Access-Control-Allow-Origin: *); if it ever fails, the
 * file still opens in a new tab.
 */

/**
 * The name as the person wrote it. Names uploaded before the server decoded
 * them as UTF-8 were stored as latin1 ("Engineer â€" for "Engineer –"): when
 * every character fits in a byte and those bytes are valid UTF-8, decode them.
 */
export function displayFileName(name: string | null | undefined): string {
  const raw = String(name ?? '');
  if (!/[\u0080-\u00ff]/.test(raw) || /[^\u0000-\u00ff]/.test(raw)) return raw;
  try {
    const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return raw;
  }
}

/** A name safe to save under: the decoded name, with characters no file system allows replaced. */
export function saveAsName(name: string | null | undefined, fallback = 'download'): string {
  const clean = displayFileName(name).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
  return clean || fallback;
}

export async function downloadAs(url: string, name: string | null | undefined): Promise<void> {
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = saveAsName(name);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 30_000);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

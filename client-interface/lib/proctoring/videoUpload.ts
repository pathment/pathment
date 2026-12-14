/**
 * Sending one recorded video answer — the same for interviews and quizzes.
 *
 * Straight to Cloudinary when the server signs for it (no size or time limit
 * from our own servers on the way), else through our server. Each assessment
 * supplies its own three endpoints; everything else is shared.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SignedVideoUpload {
  direct: boolean;
  uploadUrl?: string;
  fields?: Record<string, string>;
  publicId?: string;
}

export interface VideoUploadEndpoints {
  /** Ask the server for a signed direct upload for this answer. */
  sign: (sessionId: string, questionId: string) => Promise<any>;
  /** Tell the server where the direct upload landed. */
  attach: (sessionId: string, questionId: string, publicId: string) => Promise<any>;
  /** The fallback: send the file through our server. */
  uploadFile: (sessionId: string, questionId: string, blob: Blob, onProgress?: (fraction: number) => void) => Promise<any>;
}

/** File extension for a recorded video blob. */
export const videoExt = (blob: Blob) => (blob.type.includes('mp4') ? 'mp4' : 'webm');

/** Multipart body for the fallback upload through our server. */
export function videoFormData(questionId: string, blob: Blob): FormData {
  const fd = new FormData();
  fd.append('questionId', questionId);
  fd.append('video', blob, `answer-${questionId}.${videoExt(blob)}`);
  return fd;
}

/**
 * How big each piece of a large upload is. Cloudinary needs every piece but
 * the last to be at least 5MB; 6MB keeps one piece short enough to get through
 * a weak connection between drops.
 */
export const CHUNK_BYTES = 6 * 1024 * 1024;

/** The byte ranges ([start, end), end exclusive) a file of `size` is sent in. */
export function uploadRanges(size: number, chunk = CHUNK_BYTES): { start: number; end: number }[] {
  if (size <= 0) return [];
  const out: { start: number; end: number }[] = [];
  for (let start = 0; start < size; start += chunk) out.push({ start, end: Math.min(size, start + chunk) });
  // A last piece under the minimum joins the one before it.
  if (out.length > 1 && out[out.length - 1].end - out[out.length - 1].start < 5 * 1024 * 1024) {
    const last = out.pop()!;
    out[out.length - 1].end = last.end;
  }
  return out;
}

/** A progress fraction kept within 0..1, whatever the browser reported. */
export const clampFraction = (f: number) => (Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : 0);

/** How long to wait before retry number `attempt` (0-based) of one piece. */
export const pieceRetryDelay = (attempt: number) => Math.min(30_000, 2000 * 2 ** attempt);

/** One POST of the whole file, or of one piece of it, to a signed upload URL. */
function postOnce(url: string, fields: Record<string, string>, body: Blob, filename: string, headers: Record<string, string>,
  onProgress?: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
    fd.append('file', body, filename);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    // Per piece, not per file: a slow line gets its time on each piece.
    xhr.timeout = 5 * 60 * 1000;
    // A fraction of THIS request. `loaded` counts the whole form (the signed
    // fields and the boundaries too), so it runs past the file's own size;
    // dividing it by the file size is what showed "101%".
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0) onProgress?.(clampFraction(e.loaded / e.total)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(Object.assign(new Error(`upload failed (${xhr.status})`), { status: xhr.status })));
    xhr.onerror = () => reject(new Error('network error'));
    xhr.ontimeout = () => reject(new Error('upload timed out'));
    xhr.send(fd);
  });
}

/**
 * POST a file straight to a signed upload URL, reporting progress.
 *
 * A file bigger than one piece goes in pieces (Cloudinary's chunked upload),
 * each retried on its own while the connection comes and goes. A drop near the
 * end of a 20MB answer used to throw the whole upload away and start again from
 * zero, which on a slow connection meant it never finished.
 */
async function postDirect(url: string, fields: Record<string, string>, blob: Blob, filename: string, onProgress?: (f: number) => void): Promise<void> {
  const ranges = uploadRanges(blob.size);
  if (ranges.length <= 1) {
    await postOnce(url, fields, blob, filename, {}, (f) => onProgress?.(f));
    return;
  }
  const uploadId = `pm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  for (const { start, end } of ranges) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await postOnce(url, fields, blob.slice(start, end, blob.type), filename, {
          'X-Unique-Upload-Id': uploadId,
          'Content-Range': `bytes ${start}-${end - 1}/${blob.size}`,
        }, (f) => onProgress?.(clampFraction((start + f * (end - start)) / blob.size)));
        break;
      } catch (e) {
        const status = (e as { status?: number }).status;
        // Refused outright (a bad signature, say): another try won't help.
        if ((status && status >= 400 && status < 500 && status !== 408 && status !== 429) || attempt >= 4) throw e;
        // Offline: wait for the connection (up to a minute) rather than burning
        // the retries. Never forever: a submit is waiting on this.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          await new Promise<void>((r) => {
            const done = () => { clearTimeout(timer); window.removeEventListener('online', done); r(); };
            const timer = setTimeout(done, 60_000);
            window.addEventListener('online', done);
          });
        } else {
          await new Promise((r) => setTimeout(r, pieceRetryDelay(attempt)));
        }
      }
    }
  }
}

/** Send one video answer and attach it. Resolves with the stored URL; throws if neither path worked. */
export async function uploadVideoAnswer(
  endpoints: VideoUploadEndpoints, sessionId: string, questionId: string, blob: Blob, onProgress?: (fraction: number) => void,
): Promise<string | null> {
  let signed: SignedVideoUpload | null = null;
  try {
    const res = await endpoints.sign(sessionId, questionId);
    signed = res?.data ?? null;
  } catch (e: any) {
    // The session or question refused it: retrying elsewhere won't change that.
    if (e?.response?.status && e.response.status < 500) throw e;
  }
  if (signed?.direct && signed.uploadUrl && signed.fields && signed.publicId) {
    try {
      await postDirect(signed.uploadUrl, signed.fields, blob, `answer.${videoExt(blob)}`, onProgress);
      const res = await endpoints.attach(sessionId, questionId, signed.publicId);
      return res?.data?.videoUrl ?? null;
    } catch {
      // Cloudinary unreachable from here (a filtering network): try our server.
    }
  }
  onProgress?.(0);
  const res = await endpoints.uploadFile(sessionId, questionId, blob, onProgress);
  return res?.data?.videoUrl ?? null;
}

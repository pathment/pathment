/**
 * Recorded questions (video, voice) and the typed answer that may stand in for
 * a recording.
 *
 * An applicant with no camera or microphone, or a browser that can't record,
 * types the answer instead. It is on unless the question switches it off
 * (`config.allowTyped: false`) — the same rule the server enforces in
 * `proctoring/rules.typedAllowed` — and the answer carries `typedInstead` and
 * the reason, so a reviewer knows it was not recorded and why.
 */

export type TypedReason = 'no_camera' | 'no_mic' | 'cannot_record' | 'chose_to_type';

export interface AnswerLike {
  optionIds?: string[];
  text?: string;
  link?: string;
  fileUrl?: string;
  videoUrl?: string | null;
  typedInstead?: boolean;
  typedReason?: TypedReason;
}

export interface QuestionLike {
  type: string;
  required?: boolean;
  config?: Record<string, unknown> | null;
}

export const isRecorded = (q: QuestionLike) => q.type === 'video' || q.type === 'audio';

/** May this recorded question be answered by typing instead? */
export const typedAllowed = (q: QuestionLike) => isRecorded(q) && q.config?.allowTyped !== false;

/** Words a reviewer reads for why an answer was typed. */
export const TYPED_REASON_TEXT: Record<TypedReason, string> = {
  no_camera: 'no camera on their device',
  no_mic: 'no working microphone',
  cannot_record: 'their browser couldn’t record',
  chose_to_type: 'they chose to type it',
};

/** Has this question been answered? (Code left as the starter isn't; a recording or, where allowed, typing counts.) */
export function answered(q: QuestionLike, a?: AnswerLike, take?: Blob | null): boolean {
  if (!a && !take) return false;
  switch (q.type) {
    case 'mcq': case 'multi_select': case 'true_false': return !!a?.optionIds?.length;
    case 'file_upload': return !!a?.fileUrl;
    case 'external_link': return !!a?.link?.trim();
    case 'video': case 'audio': return !!(a?.videoUrl || take || (typedAllowed(q) && a?.text?.trim()));
    case 'code': {
      const starter = String(q.config?.starterCode || '').trim();
      return !!a?.text?.trim() && a.text.trim() !== starter;
    }
    default: return !!a?.text?.trim();
  }
}

/**
 * Why this question can't be recorded on this device right now, or null when
 * it can. Only matters where typing is allowed; elsewhere the runner refuses
 * to start a device that can't record.
 */
export function cannotRecordReason(
  q: QuestionLike,
  device: { recordingSupported: boolean; camera: boolean; mic: boolean },
): TypedReason | null {
  if (!isRecorded(q)) return null;
  if (!device.recordingSupported) return 'cannot_record';
  if (!device.mic) return 'no_mic';
  if (q.type === 'video' && !device.camera) return 'no_camera';
  return null;
}

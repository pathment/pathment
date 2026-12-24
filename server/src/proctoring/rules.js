/**
 * The rules of a proctored assessment (an interview or a quiz), in one place.
 *
 * Who needs what:
 *   - camera  when the mentor asked for proctoring, or any question is answered
 *             on video (you cannot record a video answer without one);
 *   - screen  when the mentor asked for proctoring. "Proctored" means the whole
 *             picture: the face on the camera AND what is on the screen;
 *   - video   when any question is answered on video.
 *
 * A client says what it can do when it starts an attempt. Anything that cannot
 * share a screen or record video (the phone app, an old cached web bundle) is
 * turned away before the clock starts, with a message that says where to take
 * it instead, rather than letting it limp through an attempt it can't run.
 *
 * Pure: no database, so the runners, the reviews and the tests read one truth.
 */

const VIDEO_KIND = 'video';

/** Seconds a single video answer may run. The cap keeps a file inside the upload limit. */
const RECORDING = { min: 15, max: 300, fallback: 120 };

/** How long after submitting a background upload may still land on its answer. */
const LATE_UPLOAD_GRACE_MS = 15 * 60 * 1000;

const CAPABILITIES = ['video', 'screen'];

/**
 * Leaving a fully proctored attempt: one warning, and the second leave submits
 * it. Staying away too long submits it the first time, because someone who has
 * seen the questions and comes back later has had time to look them up.
 * Reopening a closed or refreshed page gets longer: the camera and the screen
 * have to be set up again first. The client enforces the same numbers live
 * (client-interface/lib/proctoring/leaving.ts).
 */
const LEAVING = { limit: 2, longAwayMs: 30 * 1000, reopenMs: 2 * 60 * 1000 };

/**
 * What the log says about leaving, asked when an attempt is reopened. `gapMs`
 * is how long it has been silent, which stands in for the time away when they
 * never reported coming back (another device, cleared storage); a reopened page
 * was closed, so it gets the reopening time. `since` skips an earlier sitting
 * kept in the same log (an interview redo).
 *
 * Events are de-duplicated by the time they happened: a batch can be sent
 * twice when the page dies between the server storing it and the browser
 * forgetting it, and one leave must never count as two.
 */
function leaveVerdict(log = [], { gapMs = 0, since = null } = {}) {
  const from = since ? new Date(since).getTime() : 0;
  const seen = new Set();
  let leaves = 0;
  let open = null;
  let tooLong = false;
  const over = (away, closed) => away >= (closed ? LEAVING.reopenMs : LEAVING.longAwayMs);
  for (const e of Array.isArray(log) ? log : []) {
    if (!e || !['left_assessment', 'returned_to_assessment', 'page_closed'].includes(e.type)) continue;
    if (from && new Date(e.at).getTime() <= from) continue;
    const key = `${e.type}|${e.at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.type === 'left_assessment') { leaves += 1; open = { closed: e.meta?.reason === 'page_closed' }; }
    else if (e.type === 'page_closed') { if (open) open.closed = true; }
    else {
      if (over(Number(e.meta?.awayMs) || 0, e.meta?.closed === true || Boolean(open?.closed))) tooLong = true;
      open = null;
    }
  }
  if (open && over(gapMs, true)) tooLong = true;
  const reason = tooLong ? 'away_too_long' : leaves >= LEAVING.limit ? 'left_again' : null;
  return { leaves, open: Boolean(open), end: Boolean(reason), reason };
}

/** The same for a quiz or interview session, as its runner needs it on start. */
function sessionLeaving(session) {
  const gapMs = session.updatedAt ? Math.max(0, Date.now() - new Date(session.updatedAt).getTime()) : 0;
  const v = leaveVerdict(session.proctorLog || [], { gapMs, since: session.submittedAt });
  return { leaves: v.leaves, endedReason: v.reason };
}

/**
 * May this recorded question be answered by typing instead?
 *
 * Yes unless the question says otherwise (`config.allowTyped: false`). Many
 * applicants take an assessment on a device with no microphone or camera, or
 * one whose browser cannot record; refusing them outright lost them. A typed
 * answer is marked as such, so the reviewer knows it was not recorded.
 */
function typedAllowed(config) {
  return !(config && config.allowTyped === false);
}

/**
 * `proctored`: the mentor's "full proctoring" switch (interviews call it cameraRequired).
 * A video question that may be typed instead (`typedAllowed: true`) does not
 * require recording: a client that cannot record answers it by typing.
 */
function requirementsFor({ proctored, questions = [] }) {
  const video = questions.some((q) => q && q.kind === VIDEO_KIND && !q.typedAllowed);
  return { camera: Boolean(proctored) || video, screen: Boolean(proctored), video };
}

/** The capabilities a client declared, cleaned to the ones we know. */
function parseCapabilities(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return new Set(list.map((c) => String(c).trim().toLowerCase()).filter((c) => CAPABILITIES.includes(c)));
}

/**
 * What this client is missing for these requirements, or null when it can run
 * the interview. Camera is not checked here: every client we ship has one, and
 * a missing camera is caught live by the runner.
 */
function missingCapability(requirements, capabilities) {
  if (requirements.screen && !capabilities.has('screen')) return 'screen';
  if (requirements.video && !capabilities.has('video')) return 'video';
  return null;
}

function unsupportedClientMessage(missing, noun = 'interview') {
  const why = missing === 'screen'
    ? `This ${noun} is proctored with screen sharing`
    : `This ${noun} has questions you answer on video`;
  return `${why}, which this app can't do. Open it on a laptop or desktop in Chrome, Edge or Firefox to take it.`;
}

/** A video question's recording cap, clamped to what an upload can carry. */
function maxRecordingSeconds(config) {
  const n = Number.parseInt(config && config.maxRecordingSeconds, 10);
  if (!Number.isFinite(n)) return RECORDING.fallback;
  return Math.min(RECORDING.max, Math.max(RECORDING.min, n));
}

/**
 * Where one answer's video lives. The session and question are in the path, so
 * a signed upload can only ever land on the answer it was signed for, and the
 * server can tell by the id alone whether a finished upload is theirs.
 */
function videoPublicIdPrefix(area, sessionId, questionId) {
  return `pathment/${area}/videos/${sessionId}/${questionId}-`;
}

/**
 * The audio track of a Cloudinary video as an mp3, for transcription. Cloudinary
 * converts on delivery when the extension changes, which keeps a several-minute
 * video small enough for Whisper. Anything not on Cloudinary is returned as is.
 */
function audioTrackUrl(url) {
  if (!url || !/res\.cloudinary\.com\/[^/]+\/video\/upload\//.test(url)) return url;
  return url.replace(/\.[a-z0-9]+(\?.*)?$/i, '.mp3$1');
}

module.exports = {
  VIDEO_KIND,
  RECORDING,
  LATE_UPLOAD_GRACE_MS,
  LEAVING,
  leaveVerdict,
  sessionLeaving,
  requirementsFor,
  typedAllowed,
  parseCapabilities,
  missingCapability,
  unsupportedClientMessage,
  maxRecordingSeconds,
  videoPublicIdPrefix,
  audioTrackUrl,
};

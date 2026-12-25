'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowLeft, ArrowRight, CalendarClock, Check, CheckCircle2, Clock, Code2, Eye, FileUp, Flag, Globe, Keyboard, ListChecks, Loader2, Send,
  Maximize2, Mic, MonitorX, Pencil, Play, RotateCcw, ShieldCheck, Timer, Upload, Video, VideoOff, Wifi,
} from 'lucide-react';
import {
  publicApi, assessmentProctorApi, assessmentVideoEndpoints,
  type AssessmentAnswer, type PublicAssessmentQuestion,
} from '@/lib/services/public-api';
import { extractApiErrorMessage, getErrorCode } from '@/lib/utils/api-error';
import { audioRecordingSupported, videoRecordingSupported } from '@/lib/proctoring/media';
import { useProctor } from '@/lib/proctoring/useProctor';
import { useScreenShare } from '@/lib/proctoring/useScreenShare';
import { useAnswerUploads } from '@/lib/proctoring/useAnswerUploads';
import { useVideoTake } from '@/lib/proctoring/useVideoTake';
import { VideoAnswer } from '@/components/proctoring/VideoAnswer';
import { CodeEditor } from '@/components/shared/CodeEditor';
import {
  ScreenShareStep, DeviceProblemNotice, UploadProblemDialog, ConnectionBanner, browserCapabilities, deviceProblemFor,
} from '@/components/proctoring/ProctorUI';
import {
  AssessmentReadyCard, CheckAction, CheckActions, CheckRow, InstructionList, LaunchShell, NextButton, PreviewBar, buildInstructionSteps, sectionsOf,
  type LaunchFacts, type LaunchStep,
} from '@/components/apply/AssessmentLaunch';
import {
  listDevices, pictureProblemText, useCameraPicture, useMicHeard, useSecondScreen, type DeviceOption,
} from '@/lib/proctoring/checks';
import { AssessmentCountdownCard } from '@/components/apply/AssessmentCountdown';
import { useExamGuard } from '@/components/proctoring/useExamGuard';
import { leftTimes } from '@/lib/proctoring/leaving';
import { promptParts } from '@/lib/assessments/prompt';
import { ExamShell, ExamTimer, FlagButton, QuestionNav, WarnLine, type NavItem } from '@/components/apply/AssessmentExam';
import { useOfflineSave, readUnsent } from '@/lib/proctoring/useOfflineSave';
import { useOnline } from '@/lib/proctoring/useOnline';
import { requestDevice, mediaProblemText, slowConnection, type MediaProblem } from '@/lib/proctoring/devices';
import { useAudioLevel } from '@/lib/hooks/mentee/useAudioLevel';
import {
  answered, cannotRecordReason, isRecorded, typedAllowed, type TypedReason,
} from '@/lib/assessments/recorded';

/** Shown above a typed stand-in for a recording: why they are typing. */
const TYPING_BECAUSE: Record<TypedReason, string> = {
  no_camera: 'Your camera isn’t available.',
  no_mic: 'Your microphone isn’t working.',
  cannot_record: 'This browser can’t record.',
  chose_to_type: '',
};

/** A device's state in setup: not asked yet, working, or why not. */
type DeviceState = 'ok' | MediaProblem | null;

/** The answers, kept on the device until the server has them. */
const unsentKey = (token: string) => `pathment.answers.assessment.${token}`;

export interface RunnerAssessment {
  id: string;
  title: string;
  description?: string;
  instructions?: string;
  timeLimitMins?: number | null;
  enforceTimeLimit?: boolean;
  proctored?: boolean;
  required: boolean;
  /** The questions are only an outline (no wording): `start` returns the real ones. */
  questionsHeld?: boolean;
  questions: PublicAssessmentQuestion[];
}

export interface RunnerSubmission {
  status: string;
  submittedAt?: string;
  submissionCount?: number;
  startedAt?: string | null;
  deadlineAt?: string | null;
  answers?: Record<string, AssessmentAnswer>;
}

type Phase = 'overview' | 'setup' | 'answering' | 'submitting' | 'done';

const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const mmss = (secs: number) => `${Math.floor(Math.max(0, secs) / 60)}:${String(Math.max(0, secs) % 60).padStart(2, '0')}`;
const input = 'w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-card';

/**
 * An applicant taking their intake assessment, through their private link.
 *
 * One flow for every kind of assessment: an overview that says what it asks of
 * them (time, camera, screen, a computer), a setup step when it needs the
 * camera or the screen, then the questions — every type, with autosave — and a
 * submit that sends every video first. A timed one counts down from when they
 * started (the server's clock, so a refresh doesn't reset it) and submits by
 * itself at zero. A proctored one is watched the same way quizzes and
 * interviews are, through the same hooks and screens.
 *
 * With `preview` it is the shared preview link: the very same screens, for
 * somebody who isn't applying. Nothing reaches the server, nothing is kept on
 * the device, the setup checks are shown passed without asking for a camera or
 * the screen, and leaving the page costs nothing. A recorded question still
 * records, but the take stays in the page.
 */
export function AssessmentRunner({
  token, assessment, submission, canEdit, assessmentDeadline, serverNow, opening, onChanged, applicantName, preview,
}: {
  token: string;
  assessment: RunnerAssessment;
  submission: RunnerSubmission | null;
  /** The server says they may (still) answer: open, not decided, not one-sitting-and-done. */
  canEdit: boolean;
  assessmentDeadline?: string | null;
  serverNow?: string;
  /** It hasn't opened yet: count down instead of offering to start. */
  opening?: { opensAt: string; timezone?: string | null; onRefresh: () => Promise<void> | void } | null;
  /** After a start / submit, so the page reloads its status. */
  onChanged: () => void;
  /** Written faintly across a proctored attempt. */
  applicantName?: string;
  /** The shared preview: same screens, nothing sent or watched. */
  preview?: { onRestart: () => void };
}) {
  const previewing = !!preview;
  /** The questions `start` handed over, when the page only had their outline. */
  const [released, setReleased] = useState<PublicAssessmentQuestion[] | null>(null);
  const questions = released ?? assessment.questions;
  const proctored = !!assessment.proctored;
  const timed = !!(assessment.enforceTimeLimit && assessment.timeLimitMins);
  const hasVideo = questions.some((q) => q.type === 'video');
  const hasAudio = questions.some((q) => q.type === 'audio');
  /** Leaves the server already counted, when an attempt is reopened. */
  const [serverLeaves, setServerLeaves] = useState(0);
  /*
   * Wanted vs required. A recorded question may be typed instead unless it says
   * otherwise, so a camera or mic is only REQUIRED by a question that must be
   * recorded. Proctoring wants the camera too, but a missing or broken one
   * doesn't stop them: it is logged for the reviewers. The screen share is
   * what proctoring always requires.
   */
  const mustRecordVideo = questions.some((q) => q.type === 'video' && !typedAllowed(q));
  const mustRecordAudio = questions.some((q) => q.type === 'audio' && !typedAllowed(q));
  const anyTypable = questions.some((q) => typedAllowed(q));
  const cameraWanted = proctored || hasVideo;
  const cameraRequired = mustRecordVideo;
  const micWanted = hasVideo || hasAudio;
  const micRequired = mustRecordVideo || mustRecordAudio;
  const needsSetup = cameraWanted || micWanted;
  const oneSitting = proctored || timed;
  const deviceProblem = previewing ? null : deviceProblemFor({ screenRequired: proctored, hasVideo: mustRecordVideo });
  const submitted = !!submission && submission.status !== 'in_progress';
  const inProgress = submission?.status === 'in_progress' && !!submission.startedAt;

  const [phase, setPhase] = useState<Phase>(() => (inProgress && !needsSetup ? 'answering' : 'overview'));
  const [answers, setAnswers] = useState<Record<string, AssessmentAnswer>>(() => {
    const server = submission?.answers || {};
    if (submitted) return server;
    // Answers that never reached the server (offline, a crash, a power cut) win
    // over its copy — except recordings, which only the server holds.
    const local = readUnsent<Record<string, AssessmentAnswer>>(unsentKey(token)).answers;
    if (!local) return server;
    const merged: Record<string, AssessmentAnswer> = { ...server };
    for (const [qId, a] of Object.entries(local)) {
      merged[qId] = { ...server[qId], ...a, videoUrl: server[qId]?.videoUrl };
    }
    return merged;
  });
  const answersRef = useRef(answers);
  useEffect(() => { answersRef.current = answers; }, [answers]);
  const [takes, setTakes] = useState<Record<string, Blob>>({});
  const [deadlineAt, setDeadlineAt] = useState<string | null>(submission?.deadlineAt || null);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [uploadProblem, setUploadProblem] = useState<number | null>(null);
  // Where they are (question index; questions.length is the review page) and
  // what they flagged, kept for this tab so a reload lands on the same question.
  const posKey = `pathment.assessment.pos.${token}`;
  const [index, setIndex] = useState<number>(() => {
    if (previewing || typeof window === 'undefined') return 0;
    const n = Number(window.sessionStorage.getItem(posKey));
    return Number.isInteger(n) && n >= 0 && n <= questions.length ? n : 0;
  });
  const [flagged, setFlagged] = useState<Record<string, boolean>>(() => {
    if (previewing || typeof window === 'undefined') return {};
    try { return JSON.parse(window.sessionStorage.getItem(`${posKey}.flags`) || '{}'); } catch { return {}; }
  });
  useEffect(() => {
    if (previewing) return;
    try { window.sessionStorage.setItem(posKey, String(index)); window.sessionStorage.setItem(`${posKey}.flags`, JSON.stringify(flagged)); } catch { /* private mode */ }
  }, [previewing, posKey, index, flagged]);
  const [navOpen, setNavOpen] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(questions[Math.min(index, questions.length - 1)]?.id ?? null);
  const [missing, setMissing] = useState<Set<string>>(new Set());
  const skewRef = useRef(serverNow ? Date.parse(serverNow) - Date.now() : 0);
  const submittingRef = useRef(false);
  /** Time ran out and the submit failed: when the clock may try again. */
  const autoRetryAt = useRef(0);
  const timeUpToldRef = useRef(false);
  const warnedRef = useRef({ five: false, one: false });
  const [timeNote, setTimeNote] = useState<string | null>(null);
  // What setup found, and what the attempt runs with.
  const [devices, setDevices] = useState<{ camera: DeviceState; mic: DeviceState }>({ camera: null, mic: null });
  const [asking, setAsking] = useState(false);
  const [sessionCamera, setSessionCamera] = useState(false);
  const [micOk, setMicOk] = useState(true);
  /** Questions switched to a typed answer (they chose to, or a take couldn't start). */
  const [typedFor, setTypedFor] = useState<Record<string, TypedReason>>({});
  const slow = useMemo(() => slowConnection(), []);
  // The launch: which step, what they agreed to, and the checks' findings.
  const launchSteps: LaunchStep[] = useMemo(
    () => [...(inProgress ? [] : ['rules' as const]), ...(needsSetup ? ['check' as const] : []), ...(proctored ? ['screen' as const] : [])],
    [inProgress, needsSetup, proctored],
  );
  const [step, setStep] = useState<LaunchStep>(launchSteps[0] ?? 'rules');
  const [agreed, setAgreed] = useState(false);
  /** They said the mic opened but isn't picking them up, and will type instead. */
  const [micSkipped, setMicSkipped] = useState(false);
  /** The camera opened with no picture and isn't required: carry on without it. */
  const [camSkipped, setCamSkipped] = useState(false);
  const [cameras, setCameras] = useState<DeviceOption[]>([]);
  const [mics, setMics] = useState<DeviceOption[]>([]);
  const [chosen, setChosen] = useState<{ camera?: string; mic?: string }>({});
  const secondScreen = useSecondScreen();
  const extendedScreen = previewing ? false : secondScreen;
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Setup and the session camera.
  const [setupStream, setSetupStream] = useState<MediaStream | null>(null);
  const setupRef = useRef<MediaStream | null>(null);
  const setupVideoRef = useRef<HTMLVideoElement | null>(null);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const camRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const proctorApi = useMemo(() => assessmentProctorApi(token), [token]);
  const uploadTargets = useMemo(() => ({ video: assessmentVideoEndpoints(token) }), [token]);
  const logRef = useRef<(type: string, meta?: Record<string, unknown>) => void>(() => { });
  const realScreen = useScreenShare((type, meta) => logRef.current(type, meta));
  // A preview shows the share step without ever asking for the viewer's screen.
  const [previewShared, setPreviewShared] = useState(false);
  const screen: typeof realScreen = previewing
    ? { ...realScreen, live: previewShared, start: async () => { setPreviewShared(true); return true; }, stop: () => setPreviewShared(false) }
    : realScreen;
  const answering = phase === 'answering';
  /** Answering for real: what is watched, saved and sent. Never true in a preview. */
  const attempt = answering && !previewing;
  // Unsent takes are kept on the device, so a reload or a crash on a slow
  // connection doesn't lose a recording; they're sent when the attempt reopens.
  const uploads = useAnswerUploads(uploadTargets, { storageKey: previewing ? null : `assessment.${token}`, sessionId: attempt ? token : null });
  const takeOf = (qId: string): Blob | null => takes[qId] || uploads.restored[qId]?.blob || null;
  const proctor = useProctor({
    // The private link stands in for a session id: these endpoints are keyed on it.
    sessionId: attempt ? token : null,
    // Watched when it is proctored, with or without a camera, or when video
    // answers run on a device that has one.
    active: attempt && (proctored || sessionCamera),
    videoRef,
    cameraRequired: sessionCamera,
    cameraSnapshots: proctored && sessionCamera,
    screenStream: proctored && !previewing ? screen.stream : null,
    currentQuestionId: focusedId,
    transport: proctorApi,
    // A proctored assessment can't be answered outside fullscreen.
    fullscreen: proctored && !previewing ? 'required' : 'off',
  });
  const online = useOnline();
  // The mic check in setup: the bar moves when they speak.
  const micLevel = useAudioLevel(phase === 'setup' ? setupStream : null);
  const micHeard = useMicHeard(phase === 'setup' ? setupStream : null);
  // Is the camera picture real (not black, not frozen)?
  const picture = useCameraPicture(phase === 'setup' && setupStream?.getVideoTracks().length ? setupStream : null);

  // Autosave goes through the device: kept there until the server has it.
  const draftSaves = useOfflineSave<Record<string, AssessmentAnswer>>({
    storageKey: attempt && !submitted ? unsentKey(token) : null,
    send: (_key, value) => publicApi.saveAssessmentDraft(token, value),
    onRejected: (_key, e) => {
      const msg = extractApiErrorMessage(e, '');
      if (/time is up/i.test(msg)) { toast.message(msg); onChanged(); }
    },
  });
  const saveDraft = draftSaves.save;
  const clearDraft = draftSaves.clear;
  useEffect(() => { logRef.current = proctor.log; }, [proctor.log]);
  // Every rule of a proctored attempt and every cover they can meet. Leaving
  // warns them and is recorded; it never submits.
  const guard = useExamGuard({
    noun: 'assessment',
    active: answering,
    proctored,
    cameraRequired: sessionCamera,
    proctor,
    screen,
    attemptId: `assessment.${token}`,
    initialLeaves: serverLeaves,
    preview: previewing,
    watermark: previewing ? 'The applicant’s name' : applicantName,
    onRecoverCamera: () => recoverCamera(),
    onWithoutCamera: cameraRequired ? undefined : () => {
      camRef.current?.getTracks().forEach((t) => t.stop());
      camRef.current = null;
      setCamStream(null);
      setSessionCamera(false);
      proctor.log('camera_unavailable', { problem: 'stopped' });
    },
  });

  const setAnswer = useCallback((qId: string, patch: AssessmentAnswer) => {
    setAnswers((prev) => ({ ...prev, [qId]: { ...prev[qId], ...patch } }));
    setMissing((m) => { if (!m.has(qId)) return m; const n = new Set(m); n.delete(qId); return n; });
  }, []);

  const take = useVideoTake({
    getCameraTrack: () => camRef.current?.getVideoTracks()[0] ?? null,
    onTake: (qId, blob) => {
      setTakes((prev) => ({ ...prev, [qId]: blob }));
      if (!previewing) void uploads.upload(token, qId, 'video', blob);
    },
    onCaptions: (qId, text) => setAnswer(qId, { transcript: text }),
    log: proctor.log,
    captureNow: proctor.captureNow,
    // The take couldn't start (no mic, a blocked camera...): where typing is
    // allowed, that question switches to a typed answer.
    onCannotRecord: (qId, reason) => {
      const q = questions.find((x) => x.id === qId);
      if (!q || !typedAllowed(q)) return false;
      setTypedFor((cur) => ({ ...cur, [qId]: reason === 'mic' ? 'no_mic' : reason === 'camera' ? 'no_camera' : 'cannot_record' }));
      if (reason === 'mic') setMicOk(false);
      return true;
    },
  });
  // A finished upload is what the server holds: show it as saved.
  useEffect(() => {
    for (const [qId, st] of Object.entries(uploads.status)) {
      if (st.state === 'saved' && st.url && answersRef.current[qId]?.videoUrl !== st.url) setAnswer(qId, { videoUrl: st.url });
    }
  }, [uploads.status, setAnswer]);

  // ── Autosave (once started) ────────────────────────────────────────────────
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!attempt || submitted) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      setSaveState('saving');
      void saveDraft('answers', answersRef.current).then((ok) => setSaveState(ok ? 'saved' : 'idle'));
    }, 1500);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [answers, attempt, submitted, saveDraft]);

  // ── The clock ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!answering || !deadlineAt) { setRemaining(null); return; }
    const end = Date.parse(deadlineAt);
    const tick = () => {
      const left = Math.round((end - (Date.now() + skewRef.current)) / 1000);
      setRemaining(left);
      // Said under the clock, not in a toast that would cover it.
      if (left <= 300 && left > 60 && !warnedRef.current.five) { warnedRef.current.five = true; setTimeNote('5 minutes left. Check your answers.'); setTimeout(() => setTimeNote(null), 10_000); }
      if (left <= 60 && left > 0 && !warnedRef.current.one) { warnedRef.current.one = true; setTimeNote('1 minute left. Your answers submit automatically at zero.'); }
      if (left <= 0 && !submittingRef.current) {
        // Offline: what they saved is already with us, and the server submits
        // it at the deadline on its own. Wait for the connection instead of
        // firing a submit at a dead line every second.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        // A submit that just failed waits a little before the next one.
        if (Date.now() < autoRetryAt.current) return;
        if (!timeUpToldRef.current) { timeUpToldRef.current = true; toast.message('Time is up. Submitting what you have.'); }
        void submit({ auto: true });
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answering, deadlineAt]);

  // ── Setup ──────────────────────────────────────────────────────────────────
  const releaseSetup = () => { setupRef.current?.getTracks().forEach((t) => t.stop()); setupRef.current = null; setSetupStream(null); };
  /*
   * The camera and the mic are asked for ONE AT A TIME. Asking for both in one
   * call meant a laptop with a camera and no working mic (or the other way
   * round) got neither, and every failure read "access is needed" -- even when
   * the device simply isn't there or another app is holding it.
   */
  const enterSetup = async () => {
    setPhase('setup');
    setStep('check');
    releaseSetup();
    if (previewing) return; // the checks are drawn as passed; no device is opened
    setAsking(true);
    setMicSkipped(false);
    setCamSkipped(false);
    const found: { camera: DeviceState; mic: DeviceState } = { camera: null, mic: null };
    const tracks: MediaStreamTrack[] = [];
    if (cameraWanted) {
      const cam = await requestDevice('camera', chosen.camera);
      found.camera = cam.problem || 'ok';
      if (cam.stream) tracks.push(...cam.stream.getVideoTracks());
    }
    if (micWanted) {
      const mic = await requestDevice('mic', chosen.mic);
      found.mic = mic.problem || 'ok';
      if (mic.stream) tracks.push(...mic.stream.getAudioTracks());
    }
    const stream = tracks.length ? new MediaStream(tracks) : null;
    setupRef.current = stream;
    setSetupStream(stream);
    setDevices(found);
    setAsking(false);
    // Names show only once a device was allowed; list them for "use another".
    if (cameraWanted) setCameras(await listDevices('videoinput'));
    if (micWanted) setMics(await listDevices('audioinput'));
  };

  /** Ask again for one device, leaving the other as it is. */
  const retryDevice = async (device: 'camera' | 'mic') => {
    await switchDevice(device, chosen[device] || '');
    if (device === 'camera') setCameras(await listDevices('videoinput')); else setMics(await listDevices('audioinput'));
  };

  /** Swap one device for another the person picked, keeping the other. */
  const switchDevice = async (device: 'camera' | 'mic', deviceId: string) => {
    setChosen((c) => ({ ...c, [device]: deviceId }));
    setAsking(true);
    const keep = (setupRef.current?.getTracks() ?? []).filter((t) => (device === 'camera' ? t.kind !== 'video' : t.kind !== 'audio'));
    (setupRef.current?.getTracks() ?? []).filter((t) => !keep.includes(t)).forEach((t) => t.stop());
    const got = await requestDevice(device, deviceId);
    const fresh = got.stream ? (device === 'camera' ? got.stream.getVideoTracks() : got.stream.getAudioTracks()) : [];
    const tracks = [...keep, ...fresh];
    const stream = tracks.length ? new MediaStream(tracks) : null;
    setupRef.current = stream;
    setSetupStream(stream);
    setDevices((d) => ({ ...d, [device]: got.problem || 'ok' }));
    if (device === 'mic') setMicSkipped(false); else setCamSkipped(false);
    setAsking(false);
  };
  useEffect(() => {
    if (phase === 'setup' && setupVideoRef.current && setupStream) {
      setupVideoRef.current.srcObject = setupStream;
      setupVideoRef.current.play().catch(() => { });
    }
  }, [phase, step, setupStream]);
  useEffect(() => {
    if (answering && videoRef.current && camStream) {
      videoRef.current.srcObject = camStream;
      videoRef.current.play().catch(() => { });
    }
  }, [answering, camStream]);

  /** Start (or resume): the server starts the clock and checks this browser can run it. True when answering. */
  const begin = async (): Promise<boolean> => {
    if (previewing) {
      setDeadlineAt(timed ? new Date(Date.now() + Number(assessment.timeLimitMins) * 60_000).toISOString() : null);
      setPhase('answering');
      return true;
    }
    try {
      const res = await publicApi.startAssessment(token, browserCapabilities());
      if (res.serverNow) skewRef.current = Date.parse(res.serverNow) - Date.now();
      if (res.status !== 'in_progress') { toast.message('Time is up. Your saved answers were submitted.'); onChanged(); return false; }
      if (assessment.questionsHeld) setReleased(res.questions ?? []);
      setDeadlineAt(res.deadlineAt);
      setServerLeaves(res.leaves || 0);
      setPhase('answering');
      requestAnimationFrame(() => rootRef.current?.scrollIntoView({ block: 'start' }));
      return true;
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not start the assessment'));
      // Closed or moved while they were getting ready: show where it stands.
      if (['ASSESSMENT_CLOSED', 'ASSESSMENT_NOT_OPEN'].includes(getErrorCode(e) || '')) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
        screen.stop();
        onChanged();
      }
      return false;
    }
  };

  const startFromSetup = async () => {
    if (proctored && !screen.live) { toast.error('Share your entire screen to start.'); return; }
    if (proctored && extendedScreen === true) { toast.error('Disconnect your second screen to start.'); return; }
    const video = camSkipped ? [] : (setupRef.current?.getVideoTracks() ?? []);
    if (cameraRequired && !video.length) { toast.error('Turn your camera on to start.'); return; }
    if (video.length > 0 && picture !== 'ok') { toast.error(pictureProblemText(picture) || 'Wait for your camera picture to appear.'); return; }
    if (micRequired && devices.mic !== 'ok') { toast.error(mediaProblemText('mic', (devices.mic || 'unknown') as MediaProblem)); return; }
    if (micRequired && !micHeard) { toast.error('Say something so we can check your microphone picks you up.'); return; }
    // The session camera is the setup's own video track; the preview is only let
    // go once the start has worked, so a failed start leaves them ready to retry.
    // No camera (and none required): the attempt runs without one, and its
    // video questions are typed.
    camRef.current = video.length ? new MediaStream(video) : null;
    setCamStream(camRef.current);
    setSessionCamera(video.length > 0);
    setMicOk(!micWanted || (devices.mic === 'ok' && !micSkipped));
    if (proctored) await proctor.requestFullscreen(); // must ride this click
    if (await begin()) {
      // What they had to do without, for the reviewers.
      if (cameraWanted && !video.length) proctor.log('camera_unavailable', { problem: devices.camera === 'ok' ? picture : devices.camera });
      if (micWanted && (devices.mic !== 'ok' || micSkipped)) proctor.log('mic_unavailable', { problem: devices.mic === 'ok' ? 'not_heard' : devices.mic });
      setupRef.current?.getAudioTracks().forEach((t) => t.stop());
      if (camSkipped) setupRef.current?.getVideoTracks().forEach((t) => t.stop());
      setupRef.current = null;
      setSetupStream(null);
    }
  };

  /** A preview has no session camera: open one only when a video answer is tried. */
  const openPreviewCamera = async () => {
    if (camRef.current?.getVideoTracks().some((t) => t.readyState === 'live')) return;
    const cam = await requestDevice('camera');
    if (!cam.stream) return; // the take then says why, and offers typing
    camRef.current = cam.stream;
    setCamStream(cam.stream);
  };

  const recoverCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      camRef.current?.getTracks().forEach((t) => t.stop());
      camRef.current = stream;
      setCamStream(stream);
      if (videoRef.current) { videoRef.current.srcObject = stream; videoRef.current.play().catch(() => { }); }
    } catch {
      toast.error('Still no camera access. Enable it for this site in your browser, then retry.');
    }
  };

  // Stopping the screen share mid-take stops the take (the overlay covers its button).
  useEffect(() => {
    if (proctored && !screen.live && answering && take.recording) void take.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.live]);

  useEffect(() => () => {
    camRef.current?.getTracks().forEach((t) => t.stop());
    setupRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  // ── Answers ────────────────────────────────────────────────────────────────
  const toggleOption = (q: PublicAssessmentQuestion, optId: string) => {
    const current = answers[q.id]?.optionIds || [];
    if (q.type === 'multi_select') {
      setAnswer(q.id, { optionIds: current.includes(optId) ? current.filter((x) => x !== optId) : [...current, optId] });
    } else {
      setAnswer(q.id, { optionIds: [optId] });
    }
  };
  const handleUpload = async (qId: string, file: File) => {
    if (previewing) { setAnswer(qId, { fileUrl: 'preview', fileName: file.name }); return; }
    setUploadingId(qId);
    try {
      const res = await publicApi.uploadFile(token, file);
      setAnswer(qId, { fileUrl: res.url, fileName: res.fileName });
      toast.success('File uploaded');
    } catch (e) { toast.error(extractApiErrorMessage(e, 'Upload failed')); } finally { setUploadingId(null); }
  };


  // ── Submit ─────────────────────────────────────────────────────────────────
  const submit = async ({ auto = false, force = false }: { auto?: boolean; force?: boolean } = {}) => {
    if (submittingRef.current) return;
    if (!auto && !force) {
      const gaps = questions.filter((q) => q.required && !answered(q, answers[q.id], takeOf(q.id))).map((q) => q.id);
      if (gaps.length) {
        setMissing(new Set(gaps));
        setIndex(questions.length);
        toast.error(`Answer the ${gaps.length === 1 ? 'question' : `${gaps.length} questions`} marked in red first.`);
        return;
      }
    }
    submittingRef.current = true;
    if (previewing) {
      await take.stop();
      camRef.current?.getTracks().forEach((t) => t.stop());
      setPhase('done');
      return;
    }
    setUploadProblem(null);
    setPhase('submitting');
    try {
      await take.stop();
      const unsent = await uploads.flush(token);
      if (unsent.length && !auto && !force) {
        submittingRef.current = false;
        setUploadProblem(unsent.length);
        setPhase('answering');
        return;
      }
      await proctor.flush();
      await publicApi.submitAssessment(token, answersRef.current);
      guard.clear();
      autoRetryAt.current = 0;
      clearDraft();
      camRef.current?.getTracks().forEach((t) => t.stop());
      screen.stop();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
      setPhase('done');
      toast.success('Assessment submitted');
      if (unsent.length) void uploads.flush(token);
      onChanged();
    } catch (e) {
      const msg = extractApiErrorMessage(e, 'Could not submit your assessment');
      submittingRef.current = false;
      // The clock tries again by itself, but not every second.
      if (auto) autoRetryAt.current = Date.now() + 15_000;
      if (/time is up|already submitted/i.test(msg)) { toast.message(msg); setPhase('done'); onChanged(); return; }
      toast.error(msg);
      setPhase('answering');
    }
  };

  // ── Header bits shared by every phase ──────────────────────────────────────
  const meta = (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
      {assessmentDeadline && <span className="inline-flex items-center gap-1"><CalendarClock className="w-3.5 h-3.5" />{`${timed ? 'Start by' : 'Due'} ${fmt(assessmentDeadline)}`}</span>}
      {assessment.timeLimitMins ? (
        <span className="inline-flex items-center gap-1"><Timer className="w-3.5 h-3.5" />{timed ? `${assessment.timeLimitMins} min once you start` : `About ${assessment.timeLimitMins} min`}</span>
      ) : null}
      <span className="inline-flex items-center gap-1"><ListChecks className="w-3.5 h-3.5" />{questions.length} question{questions.length === 1 ? '' : 's'}</span>
      {proctored && <span className="inline-flex items-center gap-1"><Eye className="w-3.5 h-3.5" />Proctored</span>}
    </div>
  );
  const title = (
    <div className="flex items-center gap-2">
      <Clock className="w-4 h-4 text-brand-600" />
      <h2 className="font-semibold text-slate-900">{assessment.title}</h2>
      {assessment.required && <span className="text-xs rounded-full bg-amber-100 text-amber-800 px-2 py-0.5">Required</span>}
    </div>
  );

  // ── Done / closed / submitted ──────────────────────────────────────────────
  const previewBar = preview ? <PreviewBar onRestart={preview.onRestart} /> : null;

  const waiting = !!opening && !submission && phase === 'overview';
  if (phase === 'done' || (submitted && phase === 'overview') || (!canEdit && !waiting && phase === 'overview')) {
    return (
      <div className="mt-6 rounded-2xl border border-slate-200 bg-card p-6">
        {title}
        {meta}
        <div className="mt-4">
          {submitted || phase === 'done' ? (
            <p className="inline-flex items-center gap-1.5 text-sm text-emerald-700">
              <CheckCircle2 className="w-4 h-4" /> Submitted{submission?.submittedAt ? ` · ${fmt(submission.submittedAt)}` : ''}.
              {!oneSitting && (submission?.submissionCount || 1) > 1 ? ` We'll review your latest answers (updated ${submission!.submissionCount}×).` : ' We\'ll review it and be in touch by email.'}
            </p>
          ) : (
            <p className="text-sm text-slate-600">{assessmentDeadline && Date.parse(serverNow || '') > Date.parse(assessmentDeadline)
              ? `This assessment closed on ${fmt(assessmentDeadline)}. Contact the program team if you think this is a mistake.`
              : 'This assessment is closed.'}</p>
          )}
          {uploads.unsent > 0 && (
            <p className="mt-3 inline-flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <Loader2 className="w-4 h-4 animate-spin" />Still sending {uploads.unsent} video{uploads.unsent === 1 ? '' : 's'}. Keep this page open a moment.
            </p>
          )}
          {canEdit && submitted && !oneSitting && phase !== 'done' && (
            <button onClick={() => setPhase('answering')} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 text-slate-700 text-sm font-medium hover:border-brand-300 hover:text-brand-700">
              <Pencil className="w-4 h-4" /> Update my answers
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── The launch facts, shared by the card and the steps ─────────────────────
  const facts: LaunchFacts = {
    title: assessment.title,
    description: assessment.description,
    instructions: assessment.instructions,
    minutes: assessment.timeLimitMins,
    timed,
    proctored,
    questionCount: questions.length,
    sections: sectionsOf(questions),
    hasVideo,
    hasAudio,
    anyTypable,
    mustRecord: mustRecordVideo || mustRecordAudio,
    oneSitting,
    needsCheck: needsSetup,
    dueAt: assessmentDeadline,
  };

  // ── Not open yet: the countdown ────────────────────────────────────────────
  if (waiting && opening) {
    return (
      <AssessmentCountdownCard
        facts={facts}
        opensAt={opening.opensAt}
        timezone={opening.timezone}
        serverNow={serverNow}
        blocker={deviceProblem ? <DeviceProblemNotice problem={deviceProblem} noun="assessment" tone="light" /> : undefined}
        onRefresh={opening.onRefresh}
      />
    );
  }

  // ── Overview: "your assessment is ready" ───────────────────────────────────
  if (phase === 'overview') {
    return (
      <AssessmentReadyCard
        facts={facts}
        resuming={inProgress}
        blocker={deviceProblem ? <DeviceProblemNotice problem={deviceProblem} noun="assessment" tone="light" /> : undefined}
        onStart={() => {
          const first = launchSteps[0];
          if (!first) { void begin(); return; }
          if (first === 'check') { void enterSetup(); return; }
          setStep(first);
          setPhase('setup');
        }}
      />
    );
  }

  // ── The launch: instructions → system check → share screen → begin ─────────
  if (phase === 'setup') {
    const exit = () => { releaseSetup(); screen.stop(); setPhase('overview'); setStep(launchSteps[0] ?? 'rules'); };
    const at = launchSteps.indexOf(step);
    const isLast = at === launchSteps.length - 1;
    const prev = at > 0 ? launchSteps[at - 1] : null;
    const goTo = (next: LaunchStep) => {
      if (next === 'check') { void enterSetup(); return; }
      if (next === 'rules') releaseSetup();
      setStep(next);
    };
    const finish = () => (needsSetup && !previewing ? void startFromSetup() : void begin());

    // What the system check found.
    const camReady = !camSkipped && !!setupStream?.getVideoTracks().length;
    const micReady = devices.mic === 'ok' && !micSkipped;
    const pictureOk = camReady && picture === 'ok';
    // A device that isn't there passes by itself; one that is there but blocked,
    // busy or broken is passed over only when they say so.
    const cameraPass = !cameraWanted || pictureOk || (!cameraRequired && (camSkipped || devices.camera === 'not_found'));
    const micPass = !micWanted || (micReady && micHeard) || (!micRequired && (micSkipped || devices.mic === 'not_found'));
    const camProblem = devices.camera && devices.camera !== 'ok' ? devices.camera : null;
    const micProblem = devices.mic && devices.mic !== 'ok' ? devices.mic : null;
    const badPicture = camReady && (picture === 'blank' || picture === 'frozen');
    // The way on without a device shows as soon as something is wrong with it,
    // beside "Try again": nobody should have to hunt for it. A missing device
    // needs no choice, it passes by itself.
    const maySkipCam = !cameraRequired && !camSkipped && (camProblem ? camProblem !== 'not_found' : badPicture);
    const maySkipMic = !micRequired && !micSkipped && !!micProblem && micProblem !== 'not_found';
    const screensPass = !proctored || extendedScreen !== true;
    const checkPass = previewing || (!asking && cameraPass && micPass && screensPass);
    const screenPass = screen.live && screensPass;
    const noCam = !previewing && cameraWanted && !camReady && cameraPass;
    const noMic = !previewing && micWanted && !micReady && micPass;

    // Why Continue is still grey, said beside it.
    const pending = step !== 'check' || checkPass ? null
      : asking ? 'Checking your devices…'
        : !screensPass ? 'Unplug your second screen to continue.'
          : !cameraPass ? (camProblem || badPicture ? (cameraRequired ? 'Fix your camera to continue.' : 'Fix your camera, or continue without it.') : 'Checking your camera…')
            : !micPass ? (micProblem ? (micRequired ? 'Fix your microphone to continue.' : 'Fix your microphone, or choose to type.') : 'Say something so we can hear you.')
              : null;

    const canGo = step === 'rules' ? agreed : step === 'check' ? checkPass : screenPass;
    const picker = (device: 'camera' | 'mic', options: DeviceOption[]) => (options.length > 1 ? (
      <label className="mt-2 flex items-center gap-2 text-xs text-slate-500">
        Use another {device === 'camera' ? 'camera' : 'microphone'}:
        <select
          value={chosen[device] || (device === 'camera' ? setupStream?.getVideoTracks()[0]?.getSettings().deviceId : setupStream?.getAudioTracks()[0]?.getSettings().deviceId) || ''}
          onChange={(e) => void switchDevice(device, e.target.value)}
          className="min-w-0 max-w-[16rem] truncate rounded-lg border border-slate-200 bg-card px-2 py-1 text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500">
          {options.map((o) => <option key={o.deviceId} value={o.deviceId}>{o.label}</option>)}
        </select>
      </label>
    ) : null);

    return (
      <LaunchShell
        title={assessment.title}
        steps={launchSteps}
        current={step}
        banner={previewBar}
        onExit={exit}
        footer={(
          <>
            <button type="button" onClick={() => (prev ? goTo(prev) : exit())}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
              <ArrowLeft className="h-4 w-4" />{prev ? 'Back' : 'Cancel'}
            </button>
            {isLast ? (
              <button type="button" onClick={finish} disabled={!canGo}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-brand-600 px-6 font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                <Play className="h-4 w-4" />{inProgress ? 'Continue assessment' : timed ? 'Begin, start the clock' : 'Begin assessment'}
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-4">
                {pending && <p role="status" className="hidden text-right text-sm text-slate-600 sm:block">{pending}</p>}
                <NextButton onClick={() => goTo(launchSteps[at + 1])} disabled={!canGo}>Continue</NextButton>
              </div>
            )}
          </>
        )}
      >
        {step === 'rules' && (
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Before you begin</h2>
            <p className="mt-1 text-slate-600">Read these steps carefully. They explain exactly what happens from here until you submit.</p>
            <div className="mt-6 rounded-2xl border border-slate-200 bg-card p-6">
              <InstructionList steps={buildInstructionSteps(facts)} />
            </div>
            {assessment.instructions && (
              <div className="mt-4 rounded-2xl border border-brand-100 bg-brand-50/60 p-5 dark:border-brand-500/30 dark:bg-brand-500/10">
                <p className="text-xs font-semibold uppercase tracking-wide text-brand-700 dark:text-brand-200">A note from the program team</p>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-700 whitespace-pre-wrap">{assessment.instructions}</p>
              </div>
            )}
            <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-card p-4 hover:border-brand-300">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-600" />
              <span className="text-sm text-slate-700">I have read these instructions, and I will complete this assessment on my own, without AI tools, other people or outside help.</span>
            </label>
          </div>
        )}

        {step === 'check' && (
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Check your setup</h2>
            <p className="mt-1 text-slate-600">We make sure everything works before the clock starts. Nothing is recorded on this screen.</p>

            <div className="mt-6 grid gap-5 md:grid-cols-2">
              {cameraWanted ? (
                <div className="relative self-start overflow-hidden rounded-2xl bg-slate-900 aspect-video flex items-center justify-center">
                  {camReady
                    ? <video ref={setupVideoRef} muted playsInline className="absolute inset-0 h-full w-full object-cover -scale-x-100" />
                    : <span className="inline-flex items-center gap-2 text-sm text-slate-400"><VideoOff className="h-4 w-4" />{previewing ? 'Applicants see their own camera here' : asking ? 'Turning on your camera…' : camSkipped ? 'Continuing without a camera' : 'No camera picture'}</span>}
                  {badPicture && (
                    <div className="absolute inset-0 grid place-content-center justify-items-center gap-2 bg-slate-900/85 px-6 text-center text-white">
                      <VideoOff className="h-7 w-7" />
                      <p className="text-sm font-medium">{picture === 'blank' ? 'We can’t see a picture' : 'The picture is frozen'}</p>
                    </div>
                  )}
                  {camReady && picture === 'checking' && (
                    <span className="absolute bottom-3 left-3 rounded-lg bg-black/60 px-2 py-1 text-xs text-white">Checking the picture…</span>
                  )}
                </div>
              ) : <div className="hidden md:block" />}

              <div className="space-y-2.5">
                {cameraWanted && (
                  <CheckRow
                    icon={<Video className="h-4 w-4" />}
                    label="Camera"
                    state={previewing ? 'ok' : asking && !devices.camera ? 'checking' : camSkipped || (devices.camera === 'not_found' && !cameraRequired) ? 'settled' : devices.camera && devices.camera !== 'ok' ? (cameraRequired ? 'problem' : 'warn') : pictureOk ? 'ok' : picture === 'checking' ? 'checking' : cameraRequired ? 'problem' : 'warn'}
                    detail={previewing ? 'working' : asking && !devices.camera ? 'turning on…' : camSkipped ? 'continuing without it' : devices.camera === 'not_found' ? 'none found' : devices.camera && devices.camera !== 'ok' ? 'not working' : pictureOk ? 'working' : picture === 'checking' ? 'checking the picture…' : 'no picture'}
                  >
                    {!camSkipped && devices.camera && devices.camera !== 'ok' && <p className="mt-1 text-sm leading-relaxed text-slate-600">{mediaProblemText('camera', devices.camera)}</p>}
                    {badPicture && <p className="mt-1 text-sm leading-relaxed text-slate-600">{pictureProblemText(picture)}</p>}
                    {!camSkipped && picker('camera', cameras)}
                    {(camSkipped || camProblem || badPicture) && !previewing && (
                      <CheckActions>
                        <CheckAction onClick={() => void retryDevice('camera')} disabled={asking} icon={<RotateCcw className="h-4 w-4" />}>{camSkipped ? 'Try my camera again' : 'Try again'}</CheckAction>
                        {maySkipCam && <CheckAction onClick={() => setCamSkipped(true)} disabled={asking} icon={<VideoOff className="h-4 w-4" />}>Continue without a camera</CheckAction>}
                      </CheckActions>
                    )}
                  </CheckRow>
                )}
                {micWanted && (
                  <CheckRow
                    icon={<Mic className="h-4 w-4" />}
                    label="Microphone"
                    state={previewing ? 'ok' : asking && !devices.mic ? 'checking' : micSkipped || (devices.mic === 'not_found' && !micRequired) ? 'settled' : devices.mic && devices.mic !== 'ok' ? (micRequired ? 'problem' : 'warn') : micHeard ? 'ok' : 'idle'}
                    detail={previewing ? 'we can hear you' : asking && !devices.mic ? 'turning on…' : micSkipped ? 'you’ll type instead' : devices.mic === 'not_found' ? 'none found' : devices.mic && devices.mic !== 'ok' ? 'not working' : micHeard ? 'we can hear you' : 'say something'}
                  >
                    {!micSkipped && devices.mic && devices.mic !== 'ok' && <p className="mt-1 text-sm leading-relaxed text-slate-600">{mediaProblemText('mic', devices.mic)}</p>}
                    {(micSkipped || micProblem) && !previewing && (
                      <CheckActions>
                        <CheckAction onClick={() => void retryDevice('mic')} disabled={asking} icon={<RotateCcw className="h-4 w-4" />}>{micSkipped ? 'Try my microphone again' : 'Try again'}</CheckAction>
                        {maySkipMic && <CheckAction onClick={() => setMicSkipped(true)} disabled={asking} icon={<Keyboard className="h-4 w-4" />}>Type my spoken answers</CheckAction>}
                      </CheckActions>
                    )}
                    {devices.mic === 'ok' && !micSkipped && (
                      <>
                        <div className="mt-2 flex items-center gap-2">
                          <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                            <div className={`h-full transition-[width] duration-100 ${micHeard ? 'bg-emerald-500' : 'bg-brand-500'}`} style={{ width: `${Math.round(micLevel * 100)}%` }} />
                          </div>
                        </div>
                        {!micHeard && <p className="mt-2 text-sm leading-relaxed text-slate-600">Say &ldquo;Hello, my name is…&rdquo; out loud. The bar should move and this turns green.</p>}
                        {picker('mic', mics)}
                        {!micHeard && !micRequired && (
                          <CheckActions>
                            <CheckAction onClick={() => setMicSkipped(true)} disabled={asking} icon={<Keyboard className="h-4 w-4" />}>It can&apos;t hear me, I&apos;ll type instead</CheckAction>
                          </CheckActions>
                        )}
                      </>
                    )}
                  </CheckRow>
                )}
                {proctored && (
                  <CheckRow
                    icon={<MonitorX className="h-4 w-4" />}
                    label="One screen"
                    state={extendedScreen === true ? 'problem' : extendedScreen === false ? 'ok' : 'warn'}
                    detail={extendedScreen === true ? 'a second screen is connected' : extendedScreen === false ? 'only one screen' : 'can’t be checked in this browser'}
                  >
                    {extendedScreen === true && <p className="mt-1 text-sm leading-relaxed text-slate-600">Unplug the extra monitor or TV. This turns green by itself.</p>}
                    {extendedScreen === null && <p className="mt-1 text-sm leading-relaxed text-slate-600">Make sure only one screen is connected. Chrome or Edge can check this for you.</p>}
                  </CheckRow>
                )}
                <CheckRow
                  icon={slow ? <Wifi className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
                  label="Connection"
                  state={!online ? 'problem' : slow ? 'settled' : 'ok'}
                  detail={!online ? 'offline' : slow ? 'slow, but fine' : 'good'}
                >
                  {!online && <p className="mt-1 text-sm leading-relaxed text-slate-600">Reconnect to the internet to continue.</p>}
                  {online && slow && <p className="mt-1 text-sm leading-relaxed text-slate-600">Your answers save as you go, and recordings keep sending in the background.</p>}
                </CheckRow>
              </div>
            </div>

            {(noCam || noMic) && (
              <p className="mt-4 flex items-start gap-2 rounded-xl border border-slate-200 bg-card p-4 text-sm leading-relaxed text-slate-700">
                <Keyboard className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                <span>
                  That’s fine. You can take the assessment without a {noCam && noMic ? 'camera or microphone' : noCam ? 'camera' : 'microphone'}, and the reviewers will see that.
                  {(noMic || (noCam && hasVideo)) && ' Questions you can’t record will ask you to type your answer instead.'}
                </span>
              </p>
            )}
          </div>
        )}

        {step === 'screen' && (
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Share your entire screen</h2>
            <p className="mt-1 text-slate-600">This is the last step. Press Share screen, choose &ldquo;Entire screen&rdquo; in the window that opens, then press Share.</p>
            <div className="mt-6 space-y-3">
              {extendedScreen === true && (
                <CheckRow icon={<MonitorX className="h-4 w-4" />} label="Second screen connected" state="problem">
                  <p className="mt-0.5 text-xs text-slate-600">Unplug the extra monitor or TV before you begin.</p>
                </CheckRow>
              )}
              <ScreenShareStep screen={screen} tone="light" />
              <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-card p-4 text-sm text-slate-600">
                <Maximize2 className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                <span>When you press Begin, the assessment opens in fullscreen{timed ? ' and the clock starts' : ''}. Stay in fullscreen and keep your {previewing || camReady ? 'camera and screen sharing' : 'screen sharing'} on until you submit.</span>
              </div>
              <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-card p-4 text-sm text-slate-600">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                <span>Turning off the camera, stopping the share or connecting a second screen pauses you until it is fixed, and is recorded for the reviewers.</span>
              </div>
            </div>
          </div>
        )}
      </LaunchShell>
    );
  }

  // ── Answering / submitting: one question at a time ───────────────────────────
  const total = questions.length;
  const reviewing = index >= total;
  const q = reviewing ? null : questions[index];
  const sectionOf = (x: PublicAssessmentQuestion) => (typeof x.config?.section === 'string' ? x.config.section : '');
  const navItems: NavItem[] = questions.map((x) => ({
    id: x.id, section: sectionOf(x), answered: answered(x, answers[x.id], takeOf(x.id)), flagged: !!flagged[x.id], missing: missing.has(x.id),
  }));
  const unansweredCount = navItems.filter((i) => !i.answered).length;
  const flaggedCount = navItems.filter((i) => i.flagged).length;
  const navLocked = take.recording || phase === 'submitting';
  const go = (i: number) => {
    if (take.recording) { toast.message('Stop the recording before you move to another question.'); return; }
    const next = Math.max(0, Math.min(total, i));
    setIndex(next);
    setNavOpen(false);
    if (next < total) setFocusedId(questions[next].id);
  };
  const hintFor = (x: PublicAssessmentQuestion) => {
    switch (x.type) {
      case 'mcq': return 'Choose one answer.';
      case 'true_false': return 'Choose True or False.';
      case 'multi_select': return 'Select all that apply.';
      case 'short_text': return 'Write a short answer.';
      case 'long_text': return 'Write your answer in full sentences.';
      case 'code': return 'Write your code or pseudocode below.';
      case 'file_upload': return 'Upload a file.';
      case 'external_link': return 'Paste a link that starts with https://.';
      case 'audio': return `Record your answer out loud, up to ${mmss(Number(x.config?.maxRecordingSeconds) || 120)}.`;
      case 'video': return `Record a video answer, up to ${mmss(Number(x.config?.maxRecordingSeconds) || 120)}.`;
      default: return '';
    }
  };
  const renderAnswer = (q: PublicAssessmentQuestion) => {
    const a = answers[q.id];
    return (
      <>
            {(q.type === 'mcq' || q.type === 'multi_select' || q.type === 'true_false') && (
              <div role={q.type === 'multi_select' ? 'group' : 'radiogroup'} className={q.type === 'true_false' ? 'grid grid-cols-2 gap-3 max-w-md' : 'space-y-2.5'}>
                {(q.type === 'true_false' && !q.options?.length ? [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }] : q.options).map((opt, oi) => {
                  const checked = (a?.optionIds || []).includes(opt.id);
                  const multi = q.type === 'multi_select';
                  return (
                    <label key={opt.id} className={`flex items-start gap-3 rounded-xl border-2 px-4 py-3.5 cursor-pointer text-[15px] transition focus-within:ring-2 focus-within:ring-brand-400 ${checked ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/15' : 'border-slate-200 bg-card hover:border-slate-300 hover:bg-slate-50 dark:hover:bg-white/5'}`}>
                      <input type={multi ? 'checkbox' : 'radio'} name={q.id} checked={checked} onChange={() => toggleOption(q, opt.id)} className="sr-only" />
                      <span className={`grid h-7 w-7 shrink-0 place-items-center text-xs font-semibold ${multi ? 'rounded-md' : 'rounded-full'} ${checked ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'}`}>
                        {checked && multi ? <Check className="h-4 w-4" /> : String.fromCharCode(65 + oi)}
                      </span>
                      <span className="min-w-0 pt-0.5 text-slate-800 whitespace-pre-wrap">{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            )}
            {q.type === 'short_text' && <textarea rows={3} value={a?.text || ''} placeholder="Write your answer…" onChange={(e) => setAnswer(q.id, { text: e.target.value })} className={`${input} text-base`} />}
            {q.type === 'long_text' && <textarea rows={9} value={a?.text || ''} placeholder="Write your answer…" onChange={(e) => setAnswer(q.id, { text: e.target.value })} className={`${input} text-base`} />}
            {q.type === 'external_link' && <input type="url" placeholder="https://…" value={a?.link || ''} onChange={(e) => setAnswer(q.id, { link: e.target.value })} className={`${input} h-12 text-base`} />}
            {q.type === 'file_upload' && (
              <div>
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm cursor-pointer hover:bg-slate-50 dark:hover:bg-white/5">
                  {uploadingId === q.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}{a?.fileName ? 'Replace file' : 'Upload file'}
                  <input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUpload(q.id, f); }} />
                </label>
                {a?.fileName && <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-slate-600"><FileUp className="w-4 h-4 text-brand-600" /> {a.fileName}</p>}
              </div>
            )}
            {q.type === 'code' && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2 bg-slate-900 text-slate-300 text-xs">
                  <span className="inline-flex items-center gap-1.5"><Code2 className="w-3.5 h-3.5" />{String(q.config?.codeLanguage || 'code')}</span>
                  <span className="text-slate-500">{proctored ? 'Paste disabled · ' : ''}reviewed by the team</span>
                </div>
                <CodeEditor
                  value={a?.text ?? String(q.config?.starterCode || '')}
                  language={String(q.config?.codeLanguage || 'javascript')}
                  onChange={(v) => setAnswer(q.id, { text: v })}
                  allowPaste={!proctored}
                  onPasteBlocked={() => { proctor.log('paste_blocked', { field: 'code' }); toast.message('Pasting is disabled in this assessment.'); }}
                  minHeight="260px"
                />
              </div>
            )}
            {isRecorded(q) && (() => {
              const take0 = takeOf(q.id);
              const supported = q.type === 'audio' ? audioRecordingSupported() : videoRecordingSupported();
              const forced = typedAllowed(q)
                ? cannotRecordReason(q, { recordingSupported: supported, camera: sessionCamera || previewing, mic: micOk })
                : null;
              const reason = typedFor[q.id] || forced;
              // A recording they already made always shows; otherwise a
              // question that can't be recorded here is typed.
              if (reason && typedAllowed(q) && !a?.videoUrl && !take0) {
                return (
                  <div>
                    <p className="mb-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">
                      <Keyboard className="w-3.5 h-3.5 shrink-0 mt-px" />
                      {TYPING_BECAUSE[reason] ? `${TYPING_BECAUSE[reason]} ` : ''}Type what you would have said. The reviewers will see it was typed.
                    </p>
                    <textarea rows={6} value={a?.text || ''} placeholder="Write your answer…"
                      onChange={(e) => setAnswer(q.id, { text: e.target.value, typedInstead: true, typedReason: reason })}
                      className={input} />
                    {!forced && (
                      <button type="button" onClick={() => setTypedFor((cur) => { const n = { ...cur }; delete n[q.id]; return n; })}
                        className="mt-1.5 inline-flex items-center gap-1 text-xs text-brand-600 hover:text-brand-700">
                        {q.type === 'audio' ? <Mic className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}Record instead
                      </button>
                    )}
                  </div>
                );
              }
              return (
                <div>
                  <VideoAnswer
                    tone="light"
                    audioOnly={q.type === 'audio'}
                    supported={supported}
                    recording={take.recording && take.questionId === q.id}
                    elapsed={take.elapsed}
                    maxSeconds={Number(q.config?.maxRecordingSeconds) || 120}
                    liveStream={take.stream}
                    cameraStream={camStream}
                    takeBlob={take0}
                    savedUrl={a?.videoUrl || null}
                    upload={uploads.status[q.id]}
                    transcript={a?.transcript || ''}
                    disabled={take.recording || (q.type === 'video' && sessionCamera && !proctor.cameraLive)}
                    onStart={async () => {
                      setFocusedId(q.id);
                      if (previewing && q.type === 'video') await openPreviewCamera();
                      void take.start(q.id, Number(q.config?.maxRecordingSeconds) || 120, { audioOnly: q.type === 'audio' });
                    }}
                    onStop={() => void take.stop()}
                    onRetry={() => { const b = takeOf(q.id); if (b) void uploads.upload(token, q.id, 'video', b); }}
                  />
                  {typedAllowed(q) && !a?.videoUrl && !take0 && !(take.recording && take.questionId === q.id) && (
                    <button type="button" onClick={() => setTypedFor((cur) => ({ ...cur, [q.id]: 'chose_to_type' }))}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand-700">
                      <Keyboard className="w-3.5 h-3.5" />Can&apos;t record? Type your answer instead
                    </button>
                  )}
                </div>
              );
            })()}
      </>
    );
  };
  const submitButton = (wide = false) => (
    <button onClick={() => void submit()} disabled={phase === 'submitting' || take.recording}
      className={`${wide ? 'w-full h-12 text-base' : 'h-11 px-5'} inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 font-semibold text-white hover:bg-brand-700 disabled:opacity-50`}>
      {phase === 'submitting' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
      {phase === 'submitting' ? (uploads.unsent ? `Sending ${uploads.unsent} recording${uploads.unsent === 1 ? '' : 's'}…` : 'Submitting…') : submitted ? 'Save changes' : 'Submit assessment'}
    </button>
  );
  const saveText = saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'All answers saved' : '';

  return (
    <>
      {/* Behind the exam: what the status page shows while it runs. */}
      <div ref={rootRef} className="mt-6 rounded-2xl border border-slate-200 bg-card p-6 text-sm text-slate-600 scroll-mt-4">
        <p className="font-semibold text-slate-900">{assessment.title}</p>
        <p className="mt-1">Your assessment is open.</p>
      </div>

      <ExamShell>
        {previewBar}
        {/* ── Top bar: where they are, and the clock ── */}
        <header className="border-b border-slate-200 bg-card">
          <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5 sm:py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-brand-600">{reviewing ? 'Review' : sectionOf(q!) || 'Assessment'}</p>
              <p className="truncate font-semibold text-slate-900">
                <span className="hidden sm:inline">{assessment.title}</span>
                <span className="sm:hidden">{reviewing ? 'Review your answers' : `Question ${index + 1} of ${total}`}</span>
              </p>
            </div>
            <div className="hidden text-center sm:block">
              <p className="text-sm font-semibold text-slate-900 tabular-nums">{reviewing ? 'Review' : `Question ${index + 1} of ${total}`}</p>
              <p className="text-xs text-slate-500 tabular-nums">{total - unansweredCount} answered</p>
            </div>
            {proctored && (
              <span title={sessionCamera || previewing ? 'Camera and screen are being recorded' : 'Your screen is being recorded'} className={`hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium md:inline-flex ${guard.leaves ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200' : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'}`}>
                <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />Proctored{guard.leaves ? ` · ${leftTimes(guard.leaves)}` : ''}
              </span>
            )}
            {remaining !== null ? <ExamTimer remaining={remaining} total={assessment.timeLimitMins} /> : (
              <span className="text-xs text-slate-500">{saveText}</span>
            )}
          </div>
          <div className="h-1 bg-slate-100 dark:bg-white/10">
            <div className="h-full bg-brand-500 transition-[width] duration-300" style={{ width: `${Math.round(((total - unansweredCount) / Math.max(1, total)) * 100)}%` }} />
          </div>
          {timeNote && (
            <p role="alert" className={`px-4 py-2 text-center text-sm font-medium ${remaining !== null && remaining <= 60 ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-100'}`}>{timeNote}</p>
          )}
          {!online && <div className="mx-auto max-w-6xl px-4 py-2"><ConnectionBanner online={online} /></div>}
          {!online && remaining !== null && remaining <= 0 && (
            <p className="mx-auto max-w-6xl px-4 pb-2 text-xs text-amber-700">Time&apos;s up. Everything you saved is already with us; we&apos;ll finish submitting as soon as you&apos;re back online.</p>
          )}
        </header>

        {/* ── The question (or the review), with the navigator beside it ── */}
        <div className="min-h-0 flex-1">
          <div className="mx-auto flex h-full max-w-6xl gap-6 px-4">
            {/* Room to scroll the last questions clear of the camera in the corner. */}
            <aside className={`hidden w-64 shrink-0 overflow-y-auto pt-6 lg:block ${sessionCamera || (previewing && proctored) ? 'pb-36' : 'pb-6'}`}>
              <div className="rounded-2xl border border-slate-200 bg-card p-4">
                <p className="mb-3 text-sm font-semibold text-slate-900">Questions</p>
                <QuestionNav items={navItems} current={index} onGo={go} disabled={navLocked} />
                <button type="button" onClick={() => go(total)} disabled={navLocked}
                  className={`mt-4 w-full rounded-lg px-3 py-2 text-sm font-medium ${reviewing ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-200' : 'border border-slate-200 text-slate-700 hover:border-brand-300 hover:text-brand-700'}`}>
                  Review and submit
                </button>
              </div>
            </aside>

            <main className="min-w-0 flex-1 overflow-y-auto py-6 sm:py-8">
              {q && (
                <div key={q.id} className="mx-auto max-w-3xl" onPointerDown={() => setFocusedId(q.id)}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-slate-500">
                      <span className="hidden sm:inline">Question <span className="text-slate-900">{index + 1}</span> of {total}</span>
                      {!q.required && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] dark:bg-white/10">Optional</span>}
                    </p>
                    <FlagButton flagged={!!flagged[q.id]} onToggle={() => setFlagged((f) => ({ ...f, [q.id]: !f[q.id] }))} />
                  </div>
                  <div className={`mt-3 rounded-2xl border bg-card p-5 shadow-sm sm:p-7 ${missing.has(q.id) ? 'border-rose-300 ring-2 ring-rose-200 dark:ring-rose-500/30' : 'border-slate-200'}`}>
                    <div className={`space-y-3 ${proctored ? 'select-none' : ''}`}>
                      {promptParts(q.prompt).map((part, pi) => (part.kind === 'code' ? (
                        <pre key={pi} className="overflow-x-auto rounded-xl bg-slate-900 px-4 py-3 font-mono text-[15px] leading-relaxed text-slate-100">{part.text}</pre>
                      ) : (
                        <p key={pi} className="whitespace-pre-wrap text-lg font-medium leading-relaxed text-slate-900 sm:text-xl">{part.text}</p>
                      )))}
                    </div>
                    {hintFor(q) && <p className="mt-2 text-sm text-slate-500">{hintFor(q)}</p>}
                    <div className="mt-6">{renderAnswer(q)}</div>
                  </div>
                  {missing.has(q.id) && <div className="mt-3"><WarnLine>This question needs an answer before you can submit.</WarnLine></div>}
                </div>
              )}

              {reviewing && (
                <div className="mx-auto max-w-3xl">
                  <h2 className="text-2xl font-semibold text-slate-900">Review your answers</h2>
                  <p className="mt-1 text-slate-600">Check everything before you submit. Select a question to go back to it.</p>
                  <div className="mt-5 grid grid-cols-3 gap-3">
                    {[
                      { label: 'Answered', value: total - unansweredCount, cls: 'text-brand-700 dark:text-brand-200' },
                      { label: 'Not answered', value: unansweredCount, cls: unansweredCount ? 'text-rose-600' : 'text-slate-900' },
                      { label: 'Flagged', value: flaggedCount, cls: flaggedCount ? 'text-amber-600' : 'text-slate-900' },
                    ].map((t) => (
                      <div key={t.label} className="rounded-xl border border-slate-200 bg-card p-3.5">
                        <p className="text-xs text-slate-500">{t.label}</p>
                        <p className={`mt-0.5 text-2xl font-semibold tabular-nums ${t.cls}`}>{t.value}</p>
                      </div>
                    ))}
                  </div>
                  <ol className="mt-5 divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-card">
                    {questions.map((x, i) => {
                      const it = navItems[i];
                      return (
                        <li key={x.id}>
                          <button type="button" onClick={() => go(i)} disabled={navLocked} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-white/5">
                            <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg text-xs font-semibold tabular-nums ${it.missing ? 'bg-rose-50 text-rose-700' : it.answered ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'}`}>{i + 1}</span>
                            <span className="min-w-0 flex-1 truncate text-sm text-slate-700">{x.prompt}</span>
                            {it.flagged && <Flag className="h-4 w-4 shrink-0 fill-amber-400 text-amber-500" />}
                            <span className={`shrink-0 text-xs font-medium ${it.answered ? 'text-emerald-700' : x.required ? 'text-rose-600' : 'text-slate-400'}`}>
                              {it.answered ? 'Answered' : x.required ? 'Not answered' : 'Skipped'}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  <div className="mt-6 rounded-2xl border border-slate-200 bg-card p-5">
                    {submitButton(true)}
                    <p className="mt-2 text-center text-xs text-slate-500">
                      {take.recording ? 'Stop recording before you submit.'
                        : oneSitting ? 'Once you submit, your answers are final and you cannot change them.'
                          : assessmentDeadline ? <>You can update your answers until <span className="font-medium">{fmt(assessmentDeadline)}</span>. We review your latest version.</> : 'We review your latest version.'}
                    </p>
                  </div>
                </div>
              )}
            </main>
          </div>
        </div>

        {/* ── Bottom bar: back, the navigator on small screens, next ── */}
        <footer className="border-t border-slate-200 bg-card">
          <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3">
            <button type="button" onClick={() => go(index - 1)} disabled={index === 0 || navLocked}
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:hover:bg-white/5">
              <ArrowLeft className="h-4 w-4" /><span className="hidden sm:inline">Previous</span>
            </button>
            <button type="button" onClick={() => setNavOpen((o) => !o)}
              className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-medium text-slate-700 lg:hidden">
              <ListChecks className="h-4 w-4" />{total - unansweredCount}/{total}
            </button>
            <p className="hidden flex-1 text-center text-xs text-slate-500 sm:block">{saveText}</p>
            <span className="flex-1 sm:hidden" />
            {reviewing ? submitButton() : (
              <button type="button" onClick={() => go(index + 1)} disabled={navLocked}
                className="inline-flex h-11 items-center gap-1.5 rounded-xl bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                {index === total - 1 ? 'Review answers' : 'Next'}<ArrowRight className="h-4 w-4" />
              </button>
            )}
          </div>
        </footer>

        {navOpen && (
          <div className="fixed inset-0 z-[41] flex items-end bg-slate-950/40 lg:hidden" onClick={() => setNavOpen(false)}>
            <div className="max-h-[75vh] w-full overflow-y-auto rounded-t-2xl bg-card p-5" onClick={(e) => e.stopPropagation()}>
              <div className="mb-3 flex items-center justify-between">
                <p className="font-semibold text-slate-900">Questions</p>
                <button type="button" onClick={() => go(total)} className="text-sm font-medium text-brand-700">Review and submit</button>
              </div>
              <QuestionNav items={navItems} current={index} onGo={go} disabled={navLocked} />
            </div>
          </div>
        )}

        {/* Corner camera preview: the snapshots are taken from it. */}
        {sessionCamera && (
          <div className="fixed bottom-20 right-4 z-[42] sm:right-6 lg:left-[max(1.5rem,calc((100vw-72rem)/2+1rem))] lg:right-auto">
            <video ref={videoRef} muted playsInline className="h-20 w-28 rounded-xl border border-slate-200 bg-slate-900 object-cover shadow-lg -scale-x-100 sm:h-24 sm:w-36" />
            <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />{proctored ? 'PROCTORED' : 'CAMERA'}
            </span>
          </div>
        )}

        {previewing && proctored && (
          <div aria-hidden className="fixed bottom-20 right-4 z-[42] grid h-20 w-28 place-items-center rounded-xl border border-slate-200 bg-slate-900 text-slate-400 shadow-lg sm:right-6 sm:h-24 sm:w-36 lg:left-[max(1.5rem,calc((100vw-72rem)/2+1rem))] lg:right-auto">
            <span className="px-2 text-center text-[10px] leading-tight">The applicant&apos;s camera shows here</span>
          </div>
        )}

        {guard.overlays}
        {uploadProblem !== null && (
          <UploadProblemDialog count={uploadProblem} onRetry={() => void submit({ force: false, auto: false })} onSubmitAnyway={() => void submit({ force: true })} />
        )}
      </ExamShell>
    </>
  );
}

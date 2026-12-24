'use client';

import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMenteeScope } from '@/lib/hooks/mentee';
import { toast } from 'sonner';
import {
  Loader2, ArrowRight, ArrowLeft, CheckCircle2, AlertTriangle, Play, RotateCcw,
  Clock, Sparkles, ClipboardCheck, XCircle, ListChecks, Video, Monitor, Eye, Maximize2, ShieldCheck, Code2,
} from 'lucide-react';
import { CodeEditor } from '@/components/shared/CodeEditor';
import {
  quizApi, quizVideoEndpoints, quizProctorApi, type CandidateQuiz, type CandidateQuizQuestion, type QuizSubmitResult,
  type QuizResultItem,
} from '@/lib/services/quiz-api';
import { useProctor } from '@/lib/proctoring/useProctor';
import { useScreenShare } from '@/lib/proctoring/useScreenShare';
import { useAnswerUploads } from '@/lib/proctoring/useAnswerUploads';
import { useVideoTake } from '@/lib/proctoring/useVideoTake';
import { videoRecordingSupported } from '@/lib/proctoring/media';
import { VideoAnswer } from '@/components/proctoring/VideoAnswer';
import {
  ScreenShareStep, DeviceProblemNotice, UploadProblemDialog, ConnectionBanner, browserCapabilities, deviceProblemFor,
} from '@/components/proctoring/ProctorUI';
import { useExamGuard } from '@/components/proctoring/useExamGuard';
import { LEAVE_END_TEXT, LEAVE_LIMIT, LEAVE_RULE_TEXT, type LeaveEnd } from '@/lib/proctoring/leaving';
import { useSecondScreen } from '@/lib/proctoring/checks';
import { useAuth } from '@/lib/context/AuthContext';
import { useOfflineSave, readUnsent } from '@/lib/proctoring/useOfflineSave';
import { useOnline } from '@/lib/proctoring/useOnline';

/** One autosaved answer, kept on the device until the server has it. */
type QuizSave = Parameters<typeof quizApi.saveAnswer>[1];
const unsentKey = (sessionId: string) => `pathment.answers.quiz.${sessionId}`;
import { extractApiErrorMessage } from '@/lib/utils/api-error';
import { useConfirm } from '@/lib/context/ConfirmContext';
import { useClan, isHistoricalCohortClan } from '@/lib/context/ClanContext';

type Phase = 'loading' | 'intro' | 'setup' | 'active' | 'submitting' | 'done' | 'error';
interface Answer {
  selectedOptionIds: string[]; answerText: string;
  /** Video questions: this visit's take, the stored one (after a resume), and its captions. */
  videoBlob: Blob | null; videoUrl: string | null; transcript: string;
}

const blank = (): Answer => ({ selectedOptionIds: [], answerText: '', videoBlob: null, videoUrl: null, transcript: '' });
const VIDEO_UPLOADS = { video: quizVideoEndpoints };

function mmss(total: number): string {
  const s = Math.max(0, total);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

export default function QuizRunnerPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = use(params);
  const router = useRouter();
  const confirm = useConfirm();
  const { menteeClans, menteeActiveClanId } = useClan();
  const historical = isHistoricalCohortClan(
    menteeClans.find((c) => c.id === menteeActiveClanId),
  );
  const HISTORICAL_TITLE = 'Completed programs are read-only';

  const [phase, setPhase] = useState<Phase>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const [data, setData] = useState<CandidateQuiz | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionStartedAt, setSessionStartedAt] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [remaining, setRemaining] = useState<number | null>(null);
  const [result, setResult] = useState<QuizSubmitResult | null>(null);
  // Setup (camera / screen) and the session camera.
  const [setupStream, setSetupStream] = useState<MediaStream | null>(null);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const setupStreamRef = useRef<MediaStream | null>(null);
  const setupVideoRef = useRef<HTMLVideoElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // Video answers that didn't send when they pressed Submit (how many).
  const [uploadProblem, setUploadProblem] = useState<number | null>(null);

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockSkewRef = useRef(0);
  const answersRef = useRef<Record<string, Answer>>({});
  const idxRef = useRef(0);
  const submittingRef = useRef(false);

  useEffect(() => { answersRef.current = answers; }, [answers]);
  useEffect(() => { idxRef.current = idx; }, [idx]);

  const questions = useMemo(() => data?.questions ?? [], [data]);
  const q: CandidateQuizQuestion | undefined = questions[idx];
  const opts = data?.options;

  // ── Proctoring and video answers ────────────────────────────────────────────
  // Camera: full proctoring, or any video question. Screen: full proctoring.
  const cameraRequired = !!opts?.cameraRequired;
  const screenRequired = !!opts?.screenShareRequired;
  const hasVideo = !!opts?.videoAnswers || questions.some((qq) => qq.kind === 'video');
  const deviceProblem = data ? deviceProblemFor({ screenRequired, hasVideo }) : null;

  const logRef = useRef<(type: string, meta?: Record<string, unknown>) => void>(() => { });
  const screen = useScreenShare((type, meta) => logRef.current(type, meta));
  // Unsent takes are kept on the device until they land (slow connections, reloads).
  const uploads = useAnswerUploads(VIDEO_UPLOADS, { storageKey: sessionId ? `quiz.${sessionId}` : null, sessionId });
  const proctor = useProctor({
    sessionId,
    // An ordinary quiz isn't watched at all; one with a camera is.
    active: phase === 'active' && cameraRequired,
    videoRef,
    cameraRequired,
    cameraSnapshots: screenRequired,
    screenStream: screenRequired ? screen.stream : null,
    currentQuestionId: q?.id ?? null,
    transport: quizProctorApi,
    // A quiz proctored with screen sharing can't be answered outside fullscreen.
    fullscreen: screenRequired ? 'required' : 'off',
  });
  useEffect(() => { logRef.current = proctor.log; }, [proctor.log]);
  // Full proctoring: the same rules and covers as an intake assessment.
  const { user } = useAuth();
  const secondScreen = useSecondScreen();
  const [leaving, setLeaving] = useState<{ leaves: number; endedReason: LeaveEnd | null }>({ leaves: 0, endedReason: null });
  const [leftOut, setLeftOut] = useState<LeaveEnd | null>(null);
  const endRef = useRef<() => void>(() => { });
  const guard = useExamGuard({
    noun: 'quiz',
    active: phase === 'active',
    proctored: screenRequired,
    cameraRequired,
    proctor,
    screen,
    attemptId: sessionId ? `quiz.${sessionId}` : null,
    initialLeaves: leaving.leaves,
    initialEnd: leaving.endedReason,
    watermark: user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email : null,
    onRecoverCamera: () => recoverCamera(),
    onEnd: (why) => {
      setLeftOut(why);
      // Offline: called again until it gets through.
      if (typeof navigator === 'undefined' || navigator.onLine !== false) endRef.current();
    },
  });
  const online = useOnline();

  // Answers are kept on the device until the server has them (offline, a crash, a power cut).
  const answerSaves = useOfflineSave<QuizSave>({
    storageKey: sessionId ? unsentKey(sessionId) : null,
    send: (_questionId, payload) => quizApi.saveAnswer(sessionId as string, payload),
  });
  const saveOffline = answerSaves.save;

  /*
   * One runner, two kinds of work.
   *
   * It used to tell them apart by the URL it was mounted at — `/candidate/…`
   * versus `/mentee/…` — which stopped working when the candidate area moved
   * into the learner workspace. The scope answers it properly now, and the
   * `?pool=1` the task screen needs comes with it, so "back to task" lands on
   * the right screen instead of a 404 for work a clan query cannot see.
   */
  const { inPool } = useMenteeScope();
  const taskHref = `/mentee/tasks/${taskId}${inPool ? '?pool=1' : ''}`;
  const backToTask = () => router.push(taskHref);

  const isAnswered = useCallback((question: CandidateQuizQuestion): boolean => {
    const a = answersRef.current[question.id];
    if (!a) return false;
    if (question.kind === 'video') return !!(a.videoBlob || a.videoUrl);
    // Code counts once it's more than the starting code they were given.
    if (question.kind === 'code') return !!a.answerText.trim() && a.answerText.trim() !== (question.starterCode || '').trim();
    if (question.kind === 'short') return !!a.answerText.trim();
    return a.selectedOptionIds.length > 0;
  }, []);

  // ── Load ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    let active = true;
    quizApi.getCandidateQuiz(taskId)
      .then((res: { data: CandidateQuiz }) => {
        if (!active) return;
        const d = res?.data;
        setData(d);
        if (d?.serverNow) clockSkewRef.current = Date.parse(d.serverNow) - Date.now();
        setSessionStartedAt(d?.state?.sessionStartedAt || null);
        const seed: Record<string, Answer> = {};
        // Answers that never reached the server (offline, a crash, a power cut) win over the server's copy.
        const unsent = readUnsent<QuizSave>(d?.state?.activeSessionId ? unsentKey(d.state.activeSessionId) : null);
        d.questions.forEach((qq) => {
          const saved = d.state.savedAnswers.find((a) => a.questionId === qq.id);
          const local = unsent[qq.id];
          const options = local ? local.selectedOptionIds : saved?.selectedOptionIds;
          const text = local ? local.answerText : saved?.answerText;
          seed[qq.id] = {
            selectedOptionIds: options ? [...options] : [],
            // A code question opens on its starting code until they've written something.
            answerText: text || (qq.kind === 'code' ? (qq.starterCode || '') : ''),
            videoBlob: null,
            videoUrl: saved?.videoUrl || null,
            transcript: (local?.transcript ?? saved?.transcript) || '',
          };
        });
        setAnswers(seed);
        answersRef.current = seed;
        setPhase('intro');
      })
      .catch((e: unknown) => {
        if (active) { setErrorMsg(extractApiErrorMessage(e, 'Could not load this quiz')); setPhase('error'); }
      });
    return () => { active = false; };
  }, [taskId]);

  // ── Autosave ─────────────────────────────────────────────────────────────────
  const persistAnswer = useCallback(async (questionId: string) => {
    if (!sessionId) return;
    const a = answersRef.current[questionId];
    if (!a) return;
    const isVideo = questions.find((qq) => qq.id === questionId)?.kind === 'video';
    await saveOffline(questionId, {
      questionId,
      selectedOptionIds: a.selectedOptionIds,
      answerText: a.answerText.trim() ? a.answerText : null,
      ...(isVideo ? { transcript: a.transcript || null } : {}),
    });
  }, [sessionId, questions, saveOffline]);

  const setAnswer = useCallback((questionId: string, patch: Partial<Answer>) => {
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: { ...(prev[questionId] ?? blank()), ...patch } };
      answersRef.current = next;
      return next;
    });
    if (!sessionId) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void persistAnswer(questionId); }, 800);
  }, [sessionId, persistAnswer]);

  const flushCurrent = useCallback(async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const current = questions[idxRef.current];
    if (current) await persistAnswer(current.id);
  }, [questions, persistAnswer]);

  // ── Video takes ───────────────────────────────────────────────────────────────
  const take = useVideoTake({
    getCameraTrack: () => camStreamRef.current?.getVideoTracks()[0] ?? null,
    onTake: (questionId, blob) => {
      setAnswers((prev) => {
        const next = { ...prev, [questionId]: { ...(prev[questionId] ?? blank()), videoBlob: blob } };
        answersRef.current = next;
        return next;
      });
      if (sessionId) void uploads.upload(sessionId, questionId, 'video', blob);
    },
    onCaptions: (questionId, text) => setAnswer(questionId, { transcript: text }),
    log: proctor.log,
    captureNow: proctor.captureNow,
  });

  // Stopping the screen share mid-take stops the take: the overlay covers its button.
  useEffect(() => {
    if (screenRequired && !screen.live && phase === 'active' && take.recording) void take.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen.live]);

  // ── Setup: camera and screen, before the clock starts ────────────────────────
  const needsSetup = cameraRequired || screenRequired;
  const releaseSetup = () => {
    setupStreamRef.current?.getTracks().forEach((t) => t.stop());
    setupStreamRef.current = null;
    setSetupStream(null);
  };
  const enterSetup = async () => {
    setPhase('setup');
    try {
      // The mic is asked for now too when there are video answers, so the
      // permission prompt comes before the clock, not in the middle of it.
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: hasVideo });
      setupStreamRef.current = stream;
      setSetupStream(stream);
    } catch {
      toast.error(hasVideo ? 'Camera and microphone access are needed. Allow them and try again.' : 'Camera access is needed. Allow it and try again.');
    }
  };
  useEffect(() => {
    if (phase === 'setup' && setupVideoRef.current && setupStream) {
      setupVideoRef.current.srcObject = setupStream;
      setupVideoRef.current.play().catch(() => { });
    }
  }, [phase, setupStream]);
  // The session camera into the corner preview (which the snapshots read).
  useEffect(() => {
    if (phase === 'active' && videoRef.current && camStream) {
      videoRef.current.srcObject = camStream;
      videoRef.current.play().catch(() => { });
    }
  }, [phase, camStream]);

  const startFromSetup = async () => {
    if (screenRequired && !screen.live) { toast.error('Share your entire screen to start.'); return; }
    if (screenRequired && secondScreen === true) { toast.error('Disconnect your second screen to start.'); return; }
    const video = setupStreamRef.current?.getVideoTracks() ?? [];
    if (cameraRequired && !video.length) { toast.error('Turn your camera on to start.'); return; }
    // Keep the camera for the quiz; the recorder opens the mic per take.
    setupStreamRef.current?.getAudioTracks().forEach((t) => t.stop());
    camStreamRef.current = new MediaStream(video);
    setCamStream(camStreamRef.current);
    setupStreamRef.current = null;
    setSetupStream(null);
    if (screenRequired) await proctor.requestFullscreen(); // must ride this click
    await startQuiz();
  };

  const recoverCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      camStreamRef.current = stream;
      setCamStream(stream);
      if (videoRef.current) { videoRef.current.srcObject = stream; videoRef.current.play().catch(() => { }); }
    } catch {
      toast.error('Still no camera access. Enable it for this site in your browser, then retry.');
    }
  };

  const begin = () => (needsSetup ? void enterSetup() : void startQuiz());

  // ── Start / resume ───────────────────────────────────────────────────────────
  const startQuiz = async () => {
    try {
      const res: { data: { session?: { id: string; startedAt?: string; leaves?: number; endedReason?: LeaveEnd | null } } } = await quizApi.startQuiz(taskId, browserCapabilities());
      const session = res?.data?.session;
      if (!session?.id) throw new Error('No session returned');
      setSessionId(session.id);
      setLeaving({ leaves: session.leaves || 0, endedReason: session.endedReason || null });
      const startedAt = session.startedAt || data?.state.sessionStartedAt || new Date().toISOString();
      setSessionStartedAt(startedAt);
      const resume = Math.min(Math.max(0, data?.state.currentPosition ?? 0), Math.max(0, questions.length - 1));
      setIdx(resume);
      idxRef.current = resume;
      submittingRef.current = false;
      setPhase('active');
    } catch (e) {
      toast.error(extractApiErrorMessage(e, 'Could not start the quiz'));
    }
  };

  // ── Total countdown (one timer, wall-clock, server-skew corrected) ───────────
  useEffect(() => {
    if (phase !== 'active') return;
    const limit = opts?.timeLimitSeconds;
    if (!limit) { setRemaining(null); return; }
    const startMs = sessionStartedAt ? Date.parse(sessionStartedAt) : Date.now();
    const skew = clockSkewRef.current;
    const deadline = startMs + limit * 1000;
    const compute = () => Math.round((deadline - (Date.now() + skew)) / 1000);

    let left = compute();
    setRemaining(left);
    if (left <= 0) { void submit({ auto: true }); return; }
    const tick = setInterval(() => {
      if (submittingRef.current) { clearInterval(tick); return; }
      left = compute();
      setRemaining(left);
      if (left <= 0) { clearInterval(tick); void submit({ auto: true }); }
    }, 1000);
    return () => clearInterval(tick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, sessionStartedAt]);

  // ── Navigation ───────────────────────────────────────────────────────────────
  const goTo = async (next: number) => {
    if (take.recording) return; // stop the recording first
    await flushCurrent();
    const clamped = Math.min(Math.max(0, next), questions.length - 1);
    setIdx(clamped);
    idxRef.current = clamped;
  };

  // ── Submit ───────────────────────────────────────────────────────────────────
  /**
   * Every video is sent first. One that still won't send stops a hand-pressed
   * Submit so they can retry (the video IS that answer); when the clock forces
   * it (`auto`) or they choose to (`force`), the quiz is submitted and the page
   * keeps trying, which the server accepts for a short while after submit.
   */
  const submit = async ({ auto = false, force = false, confirmed = false, left = false }: { auto?: boolean; force?: boolean; confirmed?: boolean; left?: boolean } = {}) => {
    if (!sessionId || submittingRef.current) return;
    if (!auto && !force && !confirmed) {
      const blanks = questions.filter((qq) => qq.required && !isAnswered(qq)).length;
      if (blanks > 0) {
        const ok = await confirm({
          title: 'Submit with unanswered questions?',
          description: `${blanks} required question${blanks === 1 ? '' : 's'} ${blanks === 1 ? 'is' : 'are'} still blank. Blank answers score zero. You can submit anyway.`,
          confirmLabel: 'Submit anyway',
          cancelLabel: 'Keep answering',
          variant: 'danger',
        });
        if (!ok) return;
      }
    }
    submittingRef.current = true;
    setUploadProblem(null);
    setPhase('submitting');
    try {
      await take.stop();
      await flushCurrent();
      const unsent = await uploads.flush(sessionId);
      if (unsent.length && !auto && !force) {
        submittingRef.current = false;
        setUploadProblem(unsent.length);
        setPhase('active');
        return;
      }
      await proctor.flush();
      const res: { data: QuizSubmitResult } = await quizApi.submitQuiz(sessionId);
      guard.clear();
      setResult(res.data);
      camStreamRef.current?.getTracks().forEach((t) => t.stop());
      screen.stop();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
      setPhase('done');
      if (unsent.length) void uploads.flush(sessionId);
    } catch (e) {
      if (!left) toast.error(extractApiErrorMessage(e, 'Could not submit the quiz'));
      submittingRef.current = false;
      setPhase('active');
    }
  };

  useEffect(() => { endRef.current = () => void submit({ force: true, left: true }); });

  useEffect(() => () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    camStreamRef.current?.getTracks().forEach((t) => t.stop());
    setupStreamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);

  // ── Loading / submitting / error ─────────────────────────────────────────────
  if (phase === 'loading') {
    return <Stage><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></Stage>;
  }

  if (phase === 'submitting') {
    return (
      <Stage>
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-brand-600 mx-auto mb-3" />
          <p className="text-slate-800 font-medium">Submitting your quiz…</p>
          <p className="text-slate-500 text-sm mt-1">
            {uploads.unsent > 0 ? `Sending ${uploads.unsent} video${uploads.unsent === 1 ? '' : 's'}. Keep this page open.` : 'Grading your answers.'}
          </p>
        </div>
      </Stage>
    );
  }

  if (phase === 'error') {
    return (
      <Stage>
        <div className="text-center max-w-sm">
          <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
          <p className="text-slate-800 font-medium">{errorMsg}</p>
          <button onClick={backToTask} className="mt-5 px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm">Back to task</button>
        </div>
      </Stage>
    );
  }

  // ── Done ─────────────────────────────────────────────────────────────────────
  if (phase === 'done' && result) {
    return (
      <>
        {leftOut && (
          <p role="status" className="mx-auto mt-6 flex max-w-2xl items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />This quiz was submitted automatically because {LEAVE_END_TEXT[leftOut]}. The answers you gave up to then are included.
          </p>
        )}
        <ResultScreen result={result} onBack={backToTask} unsent={uploads.unsent} />
      </>
    );
  }

  // ── Intro ────────────────────────────────────────────────────────────────────
  if (phase === 'intro') {
    const resuming = !!data?.state.activeSessionId;
    const last = data?.state.lastResult;
    const auto = opts?.evaluationMode === 'auto';

    // Completed at least once (and not mid-attempt) — show the previous result,
    // plus a Retake button when the assignment allows another attempt.
    if (last && !resuming) {
      const canRetake = !!data?.state.canStart;
      return (
        <Stage>
          <div className="max-w-md w-full">
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
              <div className="w-14 h-14 rounded-full bg-brand-50 flex items-center justify-center mx-auto mb-4">
                <ClipboardCheck className="w-7 h-7 text-brand-600" />
              </div>
              <h1 className="text-lg font-semibold text-slate-900">{data?.kit.title}</h1>
              <p className="text-slate-500 text-sm mt-1">You&apos;ve already completed this quiz.</p>

              {last.scorePercent !== null ? (
                <div className="mt-6">
                  <div className="text-4xl font-bold text-slate-900 tabular-nums">{Math.round(last.scorePercent)}%</div>
                  {last.autoScore !== null && last.maxScore !== null && (
                    <div className="text-sm text-slate-500 mt-1 tabular-nums">{last.autoScore} / {last.maxScore} points</div>
                  )}
                  {last.passed !== null && <PassPill passed={last.passed} className="mt-3" />}
                </div>
              ) : (
                <p className="text-sm text-slate-500 mt-5">Your mentor is reviewing your submission.</p>
              )}

              <div className="mt-7 flex items-center justify-center gap-2">
                {canRetake && (
                  <button onClick={begin} disabled={historical || !!deviceProblem} title={historical ? HISTORICAL_TITLE : undefined} className="px-5 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50">
                    <RotateCcw className="w-4 h-4" /> Retake quiz
                  </button>
                )}
                <button onClick={backToTask} className="px-5 py-2.5 border border-slate-300 text-slate-700 rounded-xl text-sm font-medium hover:bg-slate-50">Back to task</button>
              </div>
            </div>
          </div>
        </Stage>
      );
    }

    return (
      <Stage>
        <div className="max-w-lg w-full">
          <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
            <div className="w-14 h-14 rounded-2xl bg-brand-50 flex items-center justify-center mb-5">
              <ListChecks className="w-7 h-7 text-brand-600" />
            </div>
            <h1 className="text-xl font-semibold text-slate-900">{data?.kit.title}</h1>
            {data?.kit.description && (/<[a-z][\s\S]*>/i.test(data.kit.description) ? (
              <div className="prose prose-sm max-w-none text-slate-500 mt-1.5" dangerouslySetInnerHTML={{ __html: data.kit.description }} />
            ) : (
              <p className="text-slate-500 mt-1.5 text-sm whitespace-pre-wrap">{data.kit.description}</p>
            ))}

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 mt-5 text-sm text-slate-600">
              <span>{questions.length} question{questions.length === 1 ? '' : 's'}</span>
              <span className="tabular-nums">{data?.kit.totalPoints} pts</span>
              {opts?.passScore != null && <span className="tabular-nums">Pass ≥ {opts.passScore}%</span>}
            </div>

            <div className="flex flex-wrap gap-2 mt-5">
              <Badge tone={auto ? 'emerald' : 'brand'} icon={auto ? Sparkles : ClipboardCheck}>
                {auto ? 'Auto-graded. You’ll see your score right away' : 'Your mentor will review and confirm your score'}
              </Badge>
              {opts?.timeLimitSeconds ? (
                <Badge tone="amber" icon={Clock}>Timed: {Math.round(opts.timeLimitSeconds / 60)} min</Badge>
              ) : null}
              {!opts?.allowRetake && <Badge tone="slate" icon={AlertTriangle}>One attempt</Badge>}
              {hasVideo && <Badge tone="brand" icon={Video}>Some answers are recorded on camera</Badge>}
              {screenRequired && <Badge tone="amber" icon={Monitor}>Proctored: camera on and entire screen shared</Badge>}
            </div>

            {screenRequired && (
              <div className="mt-5 flex items-start gap-2 text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3">
                <ShieldCheck className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />
                Your camera stays on and your entire screen is shared the whole time. Pictures of both are taken at random moments for your mentor, and copying, pasting and screenshots are blocked. {LEAVE_RULE_TEXT} Use Chrome or Edge with one screen connected.
              </div>
            )}

            {opts?.timeLimitSeconds ? (
              <div className="mt-5 flex items-start gap-2 text-xs text-slate-500 bg-amber-50 border border-amber-100 rounded-lg p-3">
                <Clock className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                Once you start, the clock runs continuously. It won’t pause if you close or lose connection. The quiz auto-submits when time is up.
              </div>
            ) : null}

            {deviceProblem ? (
              <div className="mt-6"><DeviceProblemNotice problem={deviceProblem} noun="quiz" tone="light" /></div>
            ) : (
              <button onClick={begin} disabled={historical} title={historical ? HISTORICAL_TITLE : undefined} className="mt-7 inline-flex items-center gap-2 px-6 py-3 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-medium disabled:opacity-50">
                {resuming ? <><RotateCcw className="w-4 h-4" /> Resume quiz</> : needsSetup ? <><Play className="w-4 h-4" /> Continue to setup</> : <><Play className="w-4 h-4" /> Start quiz</>}
              </button>
            )}
          </div>
        </div>
      </Stage>
    );
  }

  // ── Setup (camera / screen) ──────────────────────────────────────────────────
  if (phase === 'setup') {
    const camReady = !cameraRequired || !!setupStream?.getVideoTracks().length;
    const ready = camReady && (!screenRequired || screen.live);
    return (
      <Stage>
        <div className="max-w-md w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Set up for this quiz</h1>
          <p className="text-sm text-slate-500 mt-1">
            {screenRequired ? 'Turn on your camera and share your entire screen.' : 'Turn on your camera. Some answers are recorded on video.'}
          </p>
          <div className="mt-4 rounded-xl overflow-hidden bg-slate-900 aspect-video flex items-center justify-center">
            {setupStream?.getVideoTracks().length
              ? <video ref={setupVideoRef} muted playsInline className="w-full h-full object-cover -scale-x-100" />
              : <span className="text-slate-400 text-sm inline-flex items-center gap-2"><Video className="w-4 h-4" />Waiting for your camera…</span>}
          </div>
          {!camReady && (
            <button type="button" onClick={() => void enterSetup()} className="mt-2 text-xs text-brand-600 hover:text-brand-700">Ask for the camera again</button>
          )}
          {screenRequired && <div className="mt-4"><ScreenShareStep screen={screen} tone="light" /></div>}
          <div className="mt-4 flex items-start gap-2 text-xs text-slate-500 bg-slate-50 rounded-lg p-3 border border-slate-200">
            <ShieldCheck className="w-4 h-4 text-brand-500 shrink-0 mt-0.5" />
            Once you start, the clock runs continuously. Turning the camera off{screenRequired ? ' or stopping the screen share' : ''} pauses you until it&apos;s back, and is noted for your mentor.
          </div>
          <div className="mt-5 flex items-center justify-between gap-3">
            <button onClick={() => { releaseSetup(); screen.stop(); setPhase('intro'); }} className="px-4 py-2 text-slate-600 text-sm hover:text-slate-900">Back</button>
            <button onClick={() => void startFromSetup()} disabled={!ready}
              className="inline-flex items-center gap-2 px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-medium disabled:opacity-50">
              Start quiz <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </Stage>
    );
  }

  // ── Active ───────────────────────────────────────────────────────────────────
  if (phase === 'active' && q) {
    const a = answers[q.id] ?? blank();
    const isLast = idx === questions.length - 1;
    const answeredCount = questions.filter((qq) => isAnswered(qq)).length;
    const lowTime = remaining !== null && remaining <= 30;

    const toggleOption = (optionId: string) => {
      if (q.multiple) {
        const has = a.selectedOptionIds.includes(optionId);
        setAnswer(q.id, {
          selectedOptionIds: has ? a.selectedOptionIds.filter((id) => id !== optionId) : [...a.selectedOptionIds, optionId],
        });
      } else {
        setAnswer(q.id, { selectedOptionIds: [optionId] });
      }
    };

    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        {/* Top bar */}
        <div className="border-b border-slate-200 bg-white">
          <div className="max-w-3xl mx-auto px-6 py-4">
            <div className="flex items-center justify-between gap-4 mb-3">
              <div className="text-sm text-slate-500">
                Question <span className="text-slate-900 font-medium tabular-nums">{idx + 1}</span> of <span className="tabular-nums">{questions.length}</span>
                <span className="ml-2 text-slate-400">· {q.points} pt{q.points === 1 ? '' : 's'}</span>
              </div>
              <div className="flex items-center gap-2">
                {screenRequired && (
                  <span title={`Proctored${guard.leaves ? ` · left the page ${guard.leaves} of ${LEAVE_LIMIT}` : ''}`}
                    className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg ${guard.leaves ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                    <Eye className="w-3.5 h-3.5" />Proctored{guard.leaves > 0 && <span className="tabular-nums">· left {guard.leaves} of {LEAVE_LIMIT}</span>}
                  </span>
                )}
                {remaining !== null && (
                  <div className={`inline-flex items-center gap-1.5 text-sm px-2.5 py-1 rounded-lg tabular-nums font-medium ${lowTime ? 'bg-red-50 text-red-600' : 'bg-slate-100 text-slate-600'}`}>
                    <Clock className="w-3.5 h-3.5" />{mmss(remaining)}
                  </div>
                )}
              </div>
            </div>
            {/* Segmented progress */}
            <div className="flex items-center gap-1.5">
              {questions.map((qq, i) => (
                <div
                  key={qq.id}
                  className={`h-1.5 flex-1 rounded-full ${i === idx ? 'bg-brand-500' : isAnswered(qq) ? 'bg-brand-300' : 'bg-slate-200'}`}
                />
              ))}
            </div>
          </div>
        </div>

        {!online && <div className="max-w-3xl mx-auto w-full px-6 pt-3"><ConnectionBanner online={online} /></div>}
        {/* Question */}
        <div className="flex-1 overflow-y-auto">
          <div key={q.id} className="max-w-3xl mx-auto px-6 py-8">
            <div className="flex items-start gap-2">
              <h1 className="text-lg sm:text-xl font-medium text-slate-900 leading-relaxed">{q.prompt}</h1>
              {q.required && <span className="text-red-500 mt-1" title="Required">*</span>}
            </div>
            {q.kind === 'multi' && <p className="text-xs text-slate-500 mt-1">Select all that apply.</p>}

            <div className="mt-6 space-y-2.5">
              {(q.kind === 'single' || q.kind === 'boolean' || q.kind === 'multi') && q.options.map((opt) => {
                const selected = a.selectedOptionIds.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggleOption(opt.id)}
                    className={`w-full flex items-center gap-3 text-left px-4 py-3 rounded-xl border transition-colors ${selected ? 'border-brand-500 bg-brand-50' : 'border-slate-200 bg-white hover:border-slate-300'}`}
                  >
                    <span className={`w-5 h-5 shrink-0 flex items-center justify-center border-2 ${q.multiple ? 'rounded-md' : 'rounded-full'} ${selected ? 'border-brand-500 bg-brand-500' : 'border-slate-300'}`}>
                      {selected && (q.multiple
                        ? <CheckCircle2 className="w-3.5 h-3.5 text-white" />
                        : <span className="w-2 h-2 rounded-full bg-white" />)}
                    </span>
                    <span className={`text-sm ${selected ? 'text-slate-900 font-medium' : 'text-slate-700'}`}>{opt.label}</span>
                  </button>
                );
              })}

              {q.kind === 'video' && (
                <VideoAnswer
                  tone="light"
                  supported={videoRecordingSupported()}
                  recording={take.recording && take.questionId === q.id}
                  elapsed={take.elapsed}
                  maxSeconds={q.maxRecordingSeconds || 120}
                  liveStream={take.stream}
                  cameraStream={camStream}
                  takeBlob={a.videoBlob}
                  savedUrl={a.videoUrl}
                  upload={uploads.status[q.id]}
                  transcript={a.transcript}
                  disabled={take.recording || (cameraRequired && !proctor.cameraLive)}
                  onStart={() => void take.start(q.id, q.maxRecordingSeconds || 120)}
                  onStop={() => void take.stop()}
                  onRetry={() => { if (sessionId && a.videoBlob) void uploads.upload(sessionId, q.id, 'video', a.videoBlob); }}
                />
              )}

              {q.kind === 'code' && (
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2 bg-slate-900 text-slate-300 text-xs">
                    <span className="inline-flex items-center gap-1.5"><Code2 className="w-3.5 h-3.5" />{q.codeLanguage || 'code'}</span>
                    <span className="text-slate-500">Autosaved{screenRequired ? ' · paste disabled' : ''} · your mentor scores this</span>
                  </div>
                  <CodeEditor
                    value={a.answerText}
                    language={q.codeLanguage}
                    onChange={(v) => setAnswer(q.id, { answerText: v })}
                    allowPaste={!screenRequired}
                    onPasteBlocked={() => { proctor.log('paste_blocked', { field: 'code' }); toast.message('Pasting is disabled in this quiz.'); }}
                    minHeight="320px"
                  />
                </div>
              )}

              {q.kind === 'short' && (
                <textarea
                  value={a.answerText}
                  onChange={(e) => setAnswer(q.id, { answerText: e.target.value })}
                  rows={5}
                  placeholder="Type your answer…"
                  className="w-full bg-white border border-slate-200 text-slate-900 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 placeholder:text-slate-400"
                />
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="border-t border-slate-200 bg-white">
          <div className="max-w-3xl mx-auto px-6 py-4 flex items-center justify-between gap-3">
            <button
              onClick={() => goTo(idx - 1)}
              disabled={idx === 0 || take.recording}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <ArrowLeft className="w-4 h-4" /> Previous
            </button>

            <span className="text-xs text-slate-400 tabular-nums hidden sm:block">{answeredCount} of {questions.length} answered</span>

            {take.recording ? (
              <span className="text-xs text-slate-500">Stop recording before moving on.</span>
            ) : isLast ? (
              <button
                onClick={() => submit()}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-medium text-sm"
              >
                <CheckCircle2 className="w-4 h-4" /> Submit quiz
              </button>
            ) : (
              <button
                onClick={() => goTo(idx + 1)}
                className="inline-flex items-center gap-2 px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl font-medium text-sm"
              >
                Next <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Corner camera preview — the snapshots are taken from it. */}
        {cameraRequired && (
          <div className="fixed bottom-24 right-6 z-10">
            <video ref={videoRef} muted playsInline className="w-36 h-24 rounded-xl object-cover bg-slate-900 border border-slate-200 shadow-lg -scale-x-100" />
            <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-black/50 text-white">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />{screenRequired ? 'PROCTORED' : 'CAMERA'}
            </span>
          </div>
        )}

        {guard.overlays}
        {uploadProblem !== null && (
          <UploadProblemDialog count={uploadProblem} onRetry={() => void submit({ confirmed: true })} onSubmitAnyway={() => void submit({ force: true })} />
        )}
      </div>
    );
  }

  return <Stage><Loader2 className="w-7 h-7 animate-spin text-brand-600" /></Stage>;
}

// ── Result screen ─────────────────────────────────────────────────────────────
function ResultScreen({ result, onBack, unsent = 0 }: { result: QuizSubmitResult; onBack: () => void; unsent?: number }) {
  const { finalized, scorePercent, autoScore, maxScore, passed, review } = result;

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-6">
      <div className="max-w-2xl mx-auto">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
          {finalized ? (
            <>
              <div className="w-16 h-16 rounded-full bg-emerald-50 flex items-center justify-center mx-auto mb-4">
                <Sparkles className="w-8 h-8 text-emerald-500" />
              </div>
              <h1 className="text-xl font-semibold text-slate-900">Quiz complete</h1>
              <div className="text-5xl font-bold text-slate-900 tabular-nums mt-5">{Math.round(scorePercent)}%</div>
              <div className="text-sm text-slate-500 mt-1 tabular-nums">{autoScore} / {maxScore} points</div>
              {passed !== null && <PassPill passed={passed} className="mt-4" />}
            </>
          ) : (
            <>
              <div className="w-16 h-16 rounded-full bg-brand-50 flex items-center justify-center mx-auto mb-4">
                <ClipboardCheck className="w-8 h-8 text-brand-600" />
              </div>
              <h1 className="text-xl font-semibold text-slate-900">Submitted</h1>
              <p className="text-slate-500 mt-2 text-sm">Your mentor will review and confirm your score. You’ll see the result on your task page.</p>
            </>
          )}
          {unsent > 0 && (
            <p className="mt-4 inline-flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <Loader2 className="w-4 h-4 animate-spin" />Still sending {unsent} video{unsent === 1 ? '' : 's'}. Keep this page open a moment.
            </p>
          )}
          <button onClick={onBack} className="mt-7 px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-sm font-medium block mx-auto">Back to task</button>
        </div>

        {review && review.length > 0 && (
          <div className="mt-6 space-y-3">
            <h2 className="text-sm font-semibold text-slate-700 px-1">Answer breakdown</h2>
            {review.map((item, i) => <ReviewItem key={item.questionId} item={item} n={i + 1} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function ReviewItem({ item, n }: { item: QuizResultItem; n: number }) {
  if (item.kind === 'code') {
    const pending = item.isCorrect === null;
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start gap-3">
          <Code2 className="w-5 h-5 text-brand-500 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium text-slate-900">{n}. {item.prompt}</p>
              <span className="text-xs text-slate-400 tabular-nums shrink-0">
                {pending ? `– / ${item.points}` : `${item.pointsAwarded ?? 0}/${item.points}`} pt{item.points === 1 ? '' : 's'}
              </span>
            </div>
            {item.answerText
              ? <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100 whitespace-pre">{item.answerText}</pre>
              : <p className="mt-2 text-sm text-slate-500">No code was written.</p>}
            {pending && <p className="mt-2 text-xs text-slate-500">Your mentor scores this answer.</p>}
          </div>
        </div>
      </div>
    );
  }
  if (item.kind === 'video') {
    const pending = item.isCorrect === null;
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start gap-3">
          <Video className="w-5 h-5 text-brand-500 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm font-medium text-slate-900">{n}. {item.prompt}</p>
              <span className="text-xs text-slate-400 tabular-nums shrink-0">
                {pending ? `– / ${item.points}` : `${item.pointsAwarded ?? 0}/${item.points}`} pt{item.points === 1 ? '' : 's'}
              </span>
            </div>
            {item.videoUrl
              ? <video controls playsInline preload="metadata" src={item.videoUrl} className="mt-2 w-full max-h-64 rounded-lg bg-black" />
              : <p className="mt-2 text-sm text-slate-500">No video was recorded.</p>}
            {pending && <p className="mt-2 text-xs text-slate-500">Your mentor scores this answer.</p>}
          </div>
        </div>
      </div>
    );
  }
  const labelFor = (id: string) => item.options.find((o) => o.id === id)?.label ?? id;
  const correctText = item.kind === 'short'
    ? item.acceptedAnswers.join(', ')
    : item.correctOptionIds.map(labelFor).join(', ');
  const yourText = item.kind === 'short'
    ? (item.answerText || '—')
    : (item.selectedOptionIds.length ? item.selectedOptionIds.map(labelFor).join(', ') : '—');

  return (
    <div className={`rounded-xl border bg-white p-4 ${item.isCorrect ? 'border-emerald-200' : 'border-red-200'}`}>
      <div className="flex items-start gap-3">
        {item.isCorrect
          ? <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
          : <XCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-medium text-slate-900">{n}. {item.prompt}</p>
            <span className="text-xs text-slate-400 tabular-nums shrink-0">{item.pointsAwarded}/{item.points} pt{item.points === 1 ? '' : 's'}</span>
          </div>
          <div className="mt-2 text-sm space-y-1">
            <p className={item.isCorrect ? 'text-slate-600' : 'text-red-600'}>
              <span className="text-slate-400">Your answer:</span> {yourText}
            </p>
            {!item.isCorrect && correctText && (
              <p className="text-emerald-700"><span className="text-slate-400">Correct:</span> {correctText}</p>
            )}
            {item.explanation && (
              <p className="text-slate-500 text-xs mt-2 bg-slate-50 rounded-lg p-2.5 border border-slate-100">{item.explanation}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Small presentational helpers ──────────────────────────────────────────────
function PassPill({ passed, className = '' }: { passed: boolean; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium ${passed ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'} ${className}`}>
      {passed ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
      {passed ? 'Passed' : 'Not passed'}
    </span>
  );
}

function Badge({ tone, icon: Icon, children }: {
  tone: 'brand' | 'emerald' | 'amber' | 'slate';
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  const tones: Record<string, string> = {
    brand: 'bg-brand-50 text-brand-700 border-brand-100',
    emerald: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    slate: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium ${tones[tone]}`}>
      <Icon className="w-3.5 h-3.5" />{children}
    </span>
  );
}

/** Centered canvas for the transitional / card phases. */
function Stage({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50">{children}</div>;
}

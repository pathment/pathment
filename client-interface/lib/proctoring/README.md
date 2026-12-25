# Proctoring

One package that watches a timed attempt. Interviews, quizzes and intake assessments all use it, and a new system plugs in without touching it.

| Side | Where | What |
| --- | --- | --- |
| Client | `lib/proctoring/` | Hooks and types |
| Client | `components/proctoring/` | The candidate's screens and the reviewer's summary |
| Server | `server/src/proctoring/` | Rules, the proctor log, snapshots, video answers, the review summary |

The package knows nothing about any host. A host gives it a **transport**, the place an attempt's events and snapshots go, and stores the log on its own attempts table.

## What it does

### While an attempt runs

- **Camera.** Snapshots are taken at random moments, about every 25 s. If the camera goes off, the questions are covered (`CameraOffOverlay`) until it's back. A host that passes `onWithoutCamera` (intake assessments) lets them continue without it once a retry has failed; that is logged as `camera_unavailable`.
- **Entire screen.** Only a whole-monitor share is accepted, and screen snapshots are taken at random moments. When the candidate leaves the tab or window, the screen is captured on the spot. If sharing stops, the questions are covered (`ScreenOffOverlay`).
- **Fullscreen.** `fullscreen: 'required'`:
  - Esc is locked (Chrome and Edge), so leaving needs a press-and-hold.
  - If they leave anyway, the questions are covered (`FullscreenRequiredOverlay`) until they return.
  - The clock keeps running, and every exit is logged with how long they were out.
  - If their browser can't go fullscreen at all, they can continue, and that is flagged.
  - `'track'` only logs, and `'off'` ignores fullscreen.
- **A covered camera.** If the picture goes black, the questions are covered until it shows something. A frozen picture and a virtual camera (OBS and similar) are logged.
- **Lockdown** (`useExamLockdown`). Copy, cut, paste, drag, right-click and shortcuts are refused and logged. The page goes blank the moment it loses focus.
  - **Screenshots.** Windows freezes the picture the instant Win+Shift+S is complete, before the page hears of it, so the page goes blank as soon as the Windows key goes down (Cmd+Shift on a Mac). Print Screen and Ctrl+Shift+S are caught as well.
  - **Developer tools.** Their shortcuts are refused and cover the questions, and the questions stay covered while the tools are docked beside a fullscreen page. An assessment takes the question off the page while any cover is up.
  - **What a web page cannot stop:** a snip set on a timer, a recorder that was already running, some extensions, and a phone. The watermark, the camera and the screen snapshots are there for those.
- **Leaving** (`leaving.ts`). Never ends the attempt. Every time they come back they get a warning with how long they were away and how many times they have left. Another tab, another app, a refresh and closing the page all count, and each leave and its length is logged.
  - The count is kept on the device, and the server counts from its own log (`rules.countLeaves`) when an attempt is reopened, so another device does not start it over.
  - A crash or a power cut is not a leave. The reviewer sees the gap.
- **One screen.** A second monitor covers the questions. Only Chrome and Edge can report one, so full proctoring needs either of them.
- **Watermark.** The candidate's name, faint, across the page.
- **Video and audio answers.**
  - Recorded in the browser and sent straight to Cloudinary with a signed upload, falling back to the host's server.
  - A file over 6MB goes up in pieces (Cloudinary chunked upload, `uploadRanges`), each retried on its own, so a drop near the end doesn't restart it from zero.
  - Retried with backoff, and again when the connection comes back. Offline, retries are not spent against a dead line.
  - On a slow connection or with data saver on (`slowConnection()`), takes are recorded at about half the bitrate.
  - Kept in IndexedDB (`recordingStore`, pass `storageKey` to `useAnswerUploads`) until stored, so a reload or a crash doesn't lose one; restored takes come back as `restored` and are sent when the attempt reopens. Closing the tab asks first.

### When things go wrong

| What happens | What the package does |
| --- | --- |
| **No camera or mic, or one that's blocked or busy** | Camera and mic are asked for separately (`requestDevice`), and a failure says which device and what to do (`mediaProblemText`: blocked, not found, in use, needs https). In intake assessments a recorded question can be typed instead unless it sets `config.allowTyped: false`; the answer carries `typedInstead` and `typedReason` and the reviewer sees it. A proctored intake assessment can also be started without a camera: a missing one passes by itself, a busy or broken one when they say so, and a blocked one only after a second check (`canGoWithout`). The reviewer sees which device was missing and why. |
| **Connection lost** | The candidate keeps answering, and an offline banner (`ConnectionBanner`) says so. Answers are saved on the device (`useOfflineSave`) and sent when the connection is back; events wait the same way. The drop and its length are logged. |
| **Crash, closed tab, power cut** | Unsent answers and events stay on the device (localStorage) and go out the next time the attempt opens. The clock lives on the host's server, so it kept running. Every opening is logged, and on the same device we also know how long they were away. |
| **Reopened on another device** | The second opening is logged, so the reviewer still sees that they came back. |

### What the reviewer sees

`ProctorSummary` shows:
- **Low, medium or high risk,** and a timeline of what happened with the camera and screen pictures taken nearest each moment (`review.ts` holds the rule, and the screen shows it).
- **Leaving in numbers:** how many times they left, how many times they came back, the total time away and the longest.
- **Interruptions:** coming back after closing the page (with time away), going offline (with how long), and leaving fullscreen (with how long).
- **Flags in words:** for example "Left the tab · 2" or "Paste blocked · 1".
- **Every snapshot,** marked as webcam or screen.

### What a browser can't do

A web page can't stop a candidate from:
- holding Esc,
- switching apps with the OS (Alt+Tab, the Windows key),
- using a second device,
- recording or sharing the screen with another program,
- mirroring the display to another monitor (it is not reported as a second screen).

The package makes all of these visible:
- Leaving fullscreen covers the questions.
- Switches are counted and captured on screen.
- Snapshots are random.

Only a lockdown browser (for example Safe Exam Browser) can stop them outright.

## Adding it to a new system

### Server

1. **Give your attempts table a log column:** `proctor_log jsonb NOT NULL DEFAULT '[]'`, plus `updated_at`. For a timed attempt, also store `started_at` and enforce the deadline on the server.
2. **Register the table once, at load:**
   ```js
   const { media, rules } = require('../proctoring');
   media.registerLogTable('exam_attempts');
   ```
3. **Expose two endpoints** that check the caller owns the attempt:
   ```js
   // POST /exams/attempts/:id/proctor  { events }
   await media.appendProctorEvents('exam_attempts', attempt.id, media.cleanClientEvents(req.body.events));

   // POST /exams/attempts/:id/snapshot  (multipart: image, questionId, source)
   await media.storeSnapshot('exam_attempts', attempt.id, req.file, {
     questionId: req.body.questionId, source: req.body.source, folder: 'pathment/exams/snapshots',
   });
   ```
4. **For video or audio answers**, add sign and attach endpoints. `media.signDirectVideo(rules.videoPublicIdPrefix('exams', attempt.id, questionId) + Date.now())` signs, and `media.resolveVideo({ file, publicId, prefix, folder })` checks and stores. `media.removeRecording(oldPublicId)` deletes a replaced take.
5. **Before the clock starts**, check the client can do what the attempt needs: `rules.missingCapability(rules.requirementsFor(...), rules.parseCapabilities(req.body.capabilities))`.
6. **For review**, send `media.splitProctorLog(attempt.proctorLog)`. It returns `{ snapshots, flags, flagCounts, stats }`, and `ProctorSummary` takes it as is.

### Client

```tsx
import { useProctor, useScreenShare, useOfflineSave, useOnline, type ProctorTransport } from '@/lib/proctoring';
import {
  ScreenShareStep, ConnectionBanner, useExamGuard,
} from '@/components/proctoring';

const transport: ProctorTransport = {
  logProctor: (id, events) => api.post(`/exams/attempts/${id}/proctor`, { events }),
  uploadSnapshot: (id, blob, questionId, source) => api.post(`/exams/attempts/${id}/snapshot`, form(blob, questionId, source)),
};

const screen = useScreenShare((type, meta) => proctor.log(type, meta));
const proctor = useProctor({
  sessionId: attempt?.id ?? null, active: running, transport, videoRef, cameraRequired: true,
  screenStream: screen.stream, currentQuestionId: question?.id, fullscreen: 'required',
});
// Every rule and every cover, in one call. Render {guard.overlays} inside the attempt.
const guard = useExamGuard({
  noun: 'exam', active: running, proctored: true, cameraRequired: true, proctor, screen,
  attemptId: attempt ? `exam.${attempt.id}` : null, watermark: candidateName,
  initialLeaves: started.leaves, // rules.sessionLeaving(attempt), from your start endpoint
  onRecoverCamera: reopenCamera,
  onWithoutCamera: carryOnWithoutIt, // optional: leave it out when the camera is required
});
const saves = useOfflineSave({
  storageKey: attempt ? `exam.${attempt.id}` : null,
  send: (questionId, answer) => api.patch(`/exams/attempts/${attempt.id}/answers/${questionId}`, answer),
});
const online = useOnline();
```

- **Start click:** call `proctor.requestFullscreen()` from the click, because the browser only allows fullscreen from a user's click.
- **On load:** lay `readUnsent(storageKey)` over the answers the server returned, so a candidate who comes back sees their latest typing.
- **Screens:**
  - `guard.overlays` covers camera, screen, second monitor, fullscreen and leaving, one at a time.
  - `ConnectionBanner` when offline.
- **After a submit:** call `guard.clear()`.
- **Review:** render `<ProctorSummary proctor={splitProctorLogResult} />`.

Hosts today: `app/mentee/interviews/[taskId]`, `app/mentee/quizzes/[taskId]` and `components/apply/AssessmentRunner.tsx`.

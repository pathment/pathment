# Talks, playlists and talks with meals

**What it is:** a library of talks, mostly picked from SafeStream (a reviewed video library), playlists that put talks in an order, and a
daily plan that gives a mentee one talk with each meal.

## Data model
- `Talk`, `TalkCategory`, `TalkCategoryLink`, `TalkReview`: the library. One talk per video:
  a SafeStream link is keyed by its id there (`safestream:<id>`) and a YouTube link by its video id
  (`youtube:<id>`), however it was pasted. A SafeStream video can be one part of a YouTube video, so
  the two are never treated as the same talk.
- `TalkPlaylist`: name, topic (`categoryId`), and `sourceUrl` / `sourceKey` when it came from a SafeStream series
  or a YouTube playlist.
- `TalkPlaylistItem`: a talk's `position` in a playlist. A talk can be in several.
- `assigned_tasks.playlist_id`, `meal_slot_id`, `meal_date`: the series, the meal and the day a
  talk was given for. The unique index `assigned_tasks_one_talk_per_meal` allows one per meal per day.

- `TalkWatch`: how much of one SafeStream talk was played for one task, as spans of seconds.

Playlists and the three columns arrive with **migration 175**, `talk_watches` with **migration 177**.

## Who may do what
Everyone in the workspace reads and watches. `library.manage` (mentors, admins) adds talks and
playlists. Only the person who made a playlist, or an admin, changes it. Setting meals needs
`schedule.assign` in the mentee's clan.

## Backend
- `/api/talk-playlists` (`talkPlaylistsService`): list, get, create, change (`talkIds` is the whole
  new order), save one talk to the end, delete. `GET /import-preview`, `POST /import` and
  `POST /:id/sync` read a SafeStream series or a YouTube playlist from its link (`/youtube-preview` and
  `/youtube` are the old names of the first two).
- `GET /api/talks/safestream` and `GET /api/talk-playlists/safestream` search SafeStream and mark what
  the library already has. `utils/safestream.js` reads its public catalogue: no key, no copy kept here.
  `SAFESTREAM_API_URL` and `SAFESTREAM_WEB_URL` change where it looks.
- `utils/youtubePlaylist.js` reads YouTube's public playlist page, up to 500 videos. No API key.
  It depends on YouTube's page shape; when it cannot read one it says so and nothing is saved.
- `PUT /api/schedules/talk-meals` and `POST /api/schedules/talk-meals/status` (`mealTalksService`).
  The rules without a database are in `utils/mealTalks.js`.

## Watching is logged, and hands the task in
SafeStream's player reports the seconds it really played, and `POST /api/talks/:id/watch`
(`talkWatchService`) puts them on every open task the caller has with that talk, wherever in Pathment
it was played.

- **Log:** the day gets a progress entry with `source: 'safestream'` ("Watched 12 of 20 min of …"). The
  mentee may write over it; how much they watched is still shown beside it, to them and the mentor.
- **Done:** at nine tenths of a talk. When every talk of the task is done it is submitted for review, once.
  Work a mentor sent back is the mentee's to submit again. A meal talk is ticked off, as it has no review.
- **What counts:** a skipped part does not, nor a part played twice, nor more seconds than the time since
  the last report allows. The length comes from SafeStream's API. The rest is the browser's word, so it is
  a good record of honest watching and not proof against somebody determined to fake it.
- **What cannot be measured:** a talk from YouTube or anywhere else, and a video opened on SafeStream's own
  site. A task with such a talk in it is handed in by the mentee.

## One talk with each meal
A meal is a block in `MenteeSchedule.schedule` with `kind: 'playlist'`. Talks are given when the
meals are saved, on the hourly scheduler tick, and when a mentee finishes a waiting talk. "Today"
is the mentee's own day.

- The next talk is the first in the series this mentee has not had. Two meals on one series take
  one talk each, so three meals move three talks a day.
- A meal whose talk is unfinished waits: a missed day leaves one talk, not a pile.
- An empty block already named after the meal is used at its own time. Otherwise one is added. A
  block in use, or one the mentee made, is never taken over.
- A new day template keeps the meals.
- A meal talk is a task with `selfAssigned` (it ends on a tick, with no review), `isOptional` (it does
  not move programme progress) and no due date (it sends no overdue mail).
- A playlist in use by meals cannot be deleted.

Choosing a playlist in the task form is different: it copies the playlist's talks into one task.
Later changes to the playlist do not change that task.

## Frontend
- **Talks:** `components/shared/talks/` on `/admin/talks`, `/mentor/talks`, `/mentee/talks`.
- **Assigning:** `components/shared/TalkPicker.tsx` searches the library and SafeStream together. A
  video picked from SafeStream is added to the library first, under the topic with the same name.
- **Playing:** `lib/utils/video.ts` shows a SafeStream talk in SafeStream's own player
  (`/embed/<id>`), which keeps to the part that was reviewed. `NEXT_PUBLIC_SAFESTREAM_URL` must match
  the server's `SAFESTREAM_WEB_URL`.
- **Meals:** Schedule → Talks with meals (`components/mentor/MealTalksTab.tsx`).
- **Mentee:** the day planner shows each talk in its block with Play and a tick box.

## Tests
`server/tests/unit/{meal-talks,youtube-playlist,safestream,watch-spans}.test.js` (no database),
`server/tests/mentor/{talks,talk-playlists,safestream-talks,talk-watching}.test.js`, `server/tests/migrations/175-talk-playlists.test.js`.

## Related
[Scheduling & 1:1s](./scheduling.md) · [Roadmaps & Tasks](./roadmaps-and-tasks.md)

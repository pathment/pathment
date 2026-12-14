# Messaging

**What it is:** real-time 1:1 chat over Socket.IO with WhatsApp-style **delivery/read ticks**
and emoji **reactions**.

**Why it exists:** mentors and mentees need to talk in-context, with the same legibility
people expect from a modern messenger (did it send? was it seen?).

## Data model
`Conversation` (type `direct|system`, lastMessage, related task/enrollment). `ConversationParticipant`
(lastReadMessageId, lastReadAt). `Message` (senderId, recipientId, threadId, messageText,
`isRead`, `readAt`, **`deliveredAt`**). `MessageAttachment`, `MessageReaction`
(one emoji per user per message). See [DATABASE.md §8](../DATABASE.md). Migration 042.

## Backend
- **`/api/messaging`:** `users/search`, `conversations` (+ `direct`, `:id/messages`, `:id/read`), `POST /messages`, `POST /messages/:id/reactions` (toggle), notification endpoints.
- **Real-time** (`socket/index.js`): rooms `user:{id}` + `conversation:{id}`; events `message:new`, `message:delivered`, `conversation:read`, `message:reaction`. On send, `deliveredAt` is set **only if the recipient has a live socket**; otherwise it's set when they next connect (`markDelivered`) → ticks flip live.
- `messagingService` (listMessages includes reactions; sendMessage sets deliveredAt; markDelivered; toggleReaction).

## Frontend
`components/shared/messages/MessageCenter.tsx` (used by `/{role}/messages`). Connects its own
socket, listens for new/delivered/read/reaction events, renders:
- **Ticks (own messages):** single ✓ = sent (recipient offline) · double ✓✓ = delivered (recipient online) · double ✓✓ blue = seen. Hover shows Sent/Delivered/Seen.
- **Reactions:** a floating picker pops above the bubble on hover (👍❤️😂🎉🙏, scale animations); reaction chips sit on the bubble's bottom edge, your reaction highlighted, count shown when >1; click toggles.

## Role flows
- **All roles** use the same Message Center. A mentee can only message their mentor(s) + clan members (recipient allow-list); mentors/admins are less restricted.
- **Selection-pool candidates** (`candidate` capability: in a pool, no clan, no enrollment, so none
  of the three portal capabilities) reach **only** the workspace's admins and the admins of the
  programme their round belongs to — resolved from the pools they are in, never a clan roster.
  Candidates cannot reach each other. The route admits `candidate` explicitly; without it every
  messaging call was a 403 before anything looked at it. The reverse direction is covered too: a
  programme-scoped admin's in-scope set includes the candidates in their own rounds, who are in no
  clan and so were previously unreachable to reply to.
- Open a conversation → messages mark read → the sender's ticks flip blue in real time.

## Where a message comes from (clan context)
Every direct conversation carries `context`: the other person's clan and programme, as the
reader may see them. It shows under the name in the chat header and in the conversation list;
hovering or focusing it lists every clan the reader can see.

- **Nothing is stored.** A conversation has no clan of its own (`related_task_id` and
  `related_enrollment_id` are almost never set). The context is worked out on each read from
  `clan_memberships`, so a mentee who moves from a finished cohort to a standing clan reads as
  the standing clan without anything to backfill.
- **One query** for the whole list: the viewer's and every counterpart's active or paused
  memberships, with clan and programme, through the ORM (so tenant-scoped). See
  `messagingService.#counterpartContexts`; the rule itself is in
  `server/src/services/conversationContext.js`.
- **Which clan leads:** one the reader shares with them, then a mentoring seat before a
  learner seat, then active before paused, then live clans before finished cohorts before a
  selection round before the Open pool, then the most recent join. The rest show as "+N".
- **Who sees what:** only clans in the reader's programme scope (`programScopeFor` for the
  portal they are in). An unrestricted admin sees every clan; a programme admin sees their
  programmes' clans; a mentor sees the clans they mentor; a mentee sees only clans they are in
  themselves, so never a classmate's other clans.
- **No clan** is said to admins only: "No clan yet" for an unrestricted admin, "No clan in
  your programs" for a programme admin (which reveals nothing about other programmes). Anyone
  else simply sees no clan line.
- The Open pool is the pool-kind clan named "Open pool"; any other pool clan is a selection
  round.

## Rules & edge cases
- **Delivered = the recipient's app is connected** (even a background tab), not "actively looking." App fully closed/logged out → stays single ✓ until they reconnect.
- Read receipts are always on; reactions are one-per-user (re-react replaces, same emoji removes).
- Conversations are direct (1:1); a `system` type exists for system messages.

## Related
[Notifications & Email](./notifications-and-email.md) (a new message also creates a notification) · [Community](./community.md)

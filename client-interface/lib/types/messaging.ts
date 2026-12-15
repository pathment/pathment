export interface ConversationParticipantUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  profilePictureUrl?: string;
  role: 'admin' | 'mentor' | 'mentee';
}

export interface MessageAttachment {
  id: string;
  messageId: string;
  fileName: string;
  fileUrl: string;
  fileType?: string;
  fileSizeBytes?: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  recipientId: string;
  threadId: string;
  parentMessageId?: string;
  subject?: string;
  messageText: string;
  isRead: boolean;
  readAt?: string;
  deliveredAt?: string | null;
  createdAt: string;
  updatedAt: string;
  sender?: ConversationParticipantUser;
  attachments?: MessageAttachment[];
  reactions?: MessageReaction[];
}

export interface MessageReaction {
  id: string;
  userId: string;
  emoji: string;
}

/** One clan membership of the other person in a conversation. */
export interface ConversationClanRef {
  id: string;
  name: string;
  kind: 'cohort' | 'standing' | 'pool';
  isOpenPool: boolean;
  finished: boolean;
  paused: boolean;
  role: 'mentee' | 'lead_mentor' | 'co_mentor' | 'core_team' | string;
  programId: string | null;
  programName: string | null;
  programPictureUrl?: string | null;
}

/**
 * The clan a conversation is about, worked out by the server from memberships
 * and limited to clans the viewer may see.
 *   clan    the other person is in at least one clan you can see
 *   none    you are an admin and they are in no clan (in your programmes, when
 *           `scope` is 'programs')
 *   hidden  nothing you may see; show no clan line at all
 */
export interface ConversationContext {
  state: 'clan' | 'none' | 'hidden';
  scope?: 'workspace' | 'programs';
  clan: ConversationClanRef | null;
  others: ConversationClanRef[];
}

export interface ConversationSummary {
  id: string;
  type: 'direct' | 'system' | 'group';
  relatedTaskId?: string;
  relatedEnrollmentId?: string;
  lastMessageAt?: string;
  unreadCount: number;
  participants: ConversationParticipantUser[];
  /** Clans the other participant(s) belong to — lets the mentor view scope by clan. */
  clanIds?: string[];
  /** Where the other person is, clan-wise, as you may see it. Direct threads only. */
  context?: ConversationContext | null;
  isArchived?: boolean;
  lastMessage?: ChatMessage;
}

export interface NotificationItem {
  id: string;
  userId: string;
  type: 'task' | 'feedback' | 'badge' | 'milestone' | 'message' | 'system' | 'challenge';
  // Which role's "hat" this notification concerns; 'any' = shown in every role.
  audience?: 'mentor' | 'mentee' | 'admin' | 'any';
  /** Clan the work belongs to — null = legacy / unattributable (show in every clan). */
  clanId?: string | null;
  title: string;
  message: string;
  status: 'unread' | 'read' | 'archived';
  actionUrl?: string;
  actionLabel?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  readAt?: string;
  createdAt: string;
}

export interface SearchableUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  role: 'admin' | 'mentor' | 'mentee';
  profilePictureUrl?: string;
}

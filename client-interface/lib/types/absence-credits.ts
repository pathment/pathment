/** Money is always whole minor units (paisa, cents). See lib/utils/absence-credits.ts for showing it. */
export type AbsenceTotals = Record<string, number>;

export interface AbsenceAccess {
  /** In use, free for a mentor to turn on, or taken away by Pathment. */
  status: 'active' | 'available' | 'off';
}

export interface AbsenceSettings {
  enabled: boolean;
  fineMinor: number;
  currency: string;
  freeCredits: number;
  /** The day counting started in this clan, YYYY-MM-DD. */
  startedOn: string;
  /** The day the free absences began. Earlier reviews count only if the mentor added them. */
  creditsFrom: string;
}

export interface AbsencePerson {
  clanId: string;
  clanName: string;
  programId: string | null;
  programName: string | null;
  menteeId: string;
  name: string;
  avatarUrl: string | null;
  /** Absent when the viewer may not edit this mentee, null when they never said. */
  gender?: 'female' | 'male' | null;
  /** Active in the clan. False for somebody paused or gone who still has a record. */
  inClan: boolean;
  paused: boolean;
  /** They sent a payment that nobody has answered yet. */
  paymentWaiting: boolean;
  absences: number;
  unpaidFines: number;
  creditsLeft: number;
  counting: boolean;
  owed: AbsenceTotals;
  collected: AbsenceTotals;
  waived: AbsenceTotals;
}

export interface AbsenceCharge {
  id: string;
  sessionId: string | null;
  sessionDate: string;
  quarter: string;
  /** A refund is a negative amount: money to give back. */
  kind: 'absence' | 'refund';
  status: 'covered' | 'open' | 'settled' | 'waived';
  active: boolean;
  amountMinor: number;
  currency: string;
  reason: string | null;
  closedAt: string | null;
  createdAt: string;
}

export type AbsenceMethod = 'cash' | 'bank_transfer' | 'other';

export interface PaymentAccount {
  id: string;
  /** The bank or wallet: 'JazzCash'. */
  label: string;
  accountName: string;
  accountNumber: string;
}
export interface PaymentDetails { accounts: PaymentAccount[]; note: string }

/** A transfer a mentee says they made. It settles nothing until it is confirmed. */
export interface AbsencePayment {
  id: string;
  clanId: string;
  menteeId: string;
  menteeName: string;
  menteeAvatarUrl: string | null;
  amountMinor: number;
  currency: string;
  items: { chargeId: string; sessionDate: string; kind: string; amountMinor: number }[];
  paidTo: string | null;
  reference: string;
  /** `undone`: confirmed, then taken back by an admin. */
  status: 'waiting' | 'confirmed' | 'rejected' | 'withdrawn' | 'undone';
  reason: string | null;
  settlementId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AbsenceSettlement {
  id: string;
  amountMinor: number;
  currency: string;
  method: AbsenceMethod;
  items: { chargeId: string; sessionDate: string; kind: string; amountMinor: number }[];
  createdAt: string;
  undoneAt: string | null;
  recordedBy: string;
  canUndo: boolean;
  /** What the mentee sent, when this was recorded by confirming it. */
  payment: AbsencePayment | null;
}

export interface AbsenceEvent {
  id: string;
  type: string;
  text: string;
  clanName: string | null;
  menteeName: string | null;
  actorName: string;
  createdAt: string;
}

export interface AbsencePersonDetail {
  person: AbsencePerson;
  settings: AbsenceSettings;
  renewsOn: string;
  charges: AbsenceCharge[];
  settlements: AbsenceSettlement[];
  waitingPayment: AbsencePayment | null;
  reviews: {
    sessionId: string;
    sessionDate: string;
    attendance: 'present' | 'absent' | 'excused' | null;
    charge: AbsenceCharge['status'] | null;
  }[];
  activity: AbsenceEvent[];
}

export interface AbsenceLeave {
  id: string;
  clanId: string;
  clanName?: string;
  menteeId: string;
  menteeName?: string;
  menteeAvatarUrl?: string | null;
  sessionDate: string;
  reason: string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled';
  decidedAt: string | null;
  createdAt: string;
}

export interface MentorAbsenceView {
  /** False for people who help run the clan but may not handle its money; nothing else is sent then. */
  canManage: boolean;
  access: AbsenceAccess;
  clan: { id: string; name: string; kind: string };
  settings: AbsenceSettings | null;
  defaults: { currency: string; fineMinor: number; freeCredits: number } | null;
  currencies: { code: string; name: string; defaultFineMinor: number; limitMinor: number }[];
  maxFreeCredits: number;
  correctionHours: number;
  currencyLocked: boolean;
  people: AbsencePerson[];
  leave: AbsenceLeave[];
  payTo: PaymentDetails | null;
  maxPaymentAccounts: number;
  payments: AbsencePayment[];
}

export interface MyAbsenceClan {
  clanId: string;
  clanName: string;
  counting: boolean;
  settings: AbsenceSettings;
  creditsLeft: number;
  renewsOn: string;
  owed: AbsenceTotals;
  charges: AbsenceCharge[];
  leave: AbsenceLeave[];
  leaveDates: string[];
  /** Null when there is no fine to pay. */
  payTo: PaymentDetails | null;
  /** Newest first. */
  payments: AbsencePayment[];
}

export interface AdminAbsenceView {
  access: AbsenceAccess;
  clans: { id: string; name: string; programId: string | null; programName: string | null; settings: AbsenceSettings }[];
  people: AbsencePerson[];
}

export interface AbsenceLimit {
  code: string;
  name: string;
  limitMinor: number;
  clans: number;
  highestFineMinor: number;
}

/** What adding the absences from before `creditsFrom` would charge. */
export interface EarlierAbsences {
  from: string;
  reviews: number;
  /** Marks left empty in those reviews. They never count. */
  unmarked: number;
  count: number;
  fineMinor: number;
  currency: string;
  totalMinor: number;
  people: { menteeId: string; name: string; avatarUrl: string | null; dates: string[]; amountMinor: number }[];
}

export interface AbsenceWorkspace {
  organization: { id: string; name: string; slug: string; status: string };
  /** Null when an operator turned it on rather than a mentor. */
  startedBy: string | null;
  startedAt: string;
}

export interface SendPaymentInput {
  clanId: string;
  chargeIds: string[];
  expectedMinor: number;
  reference: string;
  accountId: string;
  requestKey: string;
  screenshot: File;
}

export interface SettleInput {
  chargeIds: string[];
  /** The total on the screen. The server refuses when it no longer matches. */
  expectedMinor: number;
  method: AbsenceMethod;
  /** One per attempt, so a retry never records the same payment twice. */
  requestKey: string;
}

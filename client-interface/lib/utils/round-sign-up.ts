import type { InvitationState, RoundSignUpSummary } from "@/lib/services/round-api";

/**
 * The words for people a selection round is waiting on: accepted through its
 * intake, invited, not signed up yet. Kept apart from the components so the
 * banner, the tab and the tests say the same thing.
 */

export type SignUpTone = "brand" | "amber" | "red" | "muted";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The banner's heading, or null when the round is waiting on nobody. */
export function bannerTitle(summary: RoundSignUpSummary | null | undefined): string | null {
  if (!summary?.total) return null;
  return `${plural(summary.total, "accepted applicant hasn't", "accepted applicants haven't")} signed up yet`;
}

/** The banner's second line: what happens next, and what needs doing. */
export function bannerDetail(summary: RoundSignUpSummary): string {
  const parts = ["They join this round automatically the moment they create their account."];
  if (summary.needsResend) {
    parts.push(`${plural(summary.needsResend, "invitation has", "invitations have")} expired and should be sent again.`);
  } else if (summary.expiringSoon) {
    parts.push(`${plural(summary.expiringSoon, "invitation expires", "invitations expire")} within 3 days.`);
  }
  return parts.join(" ");
}

/** The banner is amber when somebody's invitation needs a person, calm otherwise. */
export function bannerTone(summary: RoundSignUpSummary): SignUpTone {
  return summary.needsResend || summary.expiringSoon ? "amber" : "brand";
}

/** "Expires in 12 days", "Expires today", "Expired": one person's countdown. */
export function countdownLabel(state: InvitationState, daysLeft: number | null): string {
  switch (state) {
    case "expired":
      return "Invitation expired";
    case "revoked":
      return "Invitation withdrawn";
    case "not_sent":
      return "No invitation sent";
    case "used":
      return "Signed up";
    default:
      if (daysLeft === null) return "Invitation sent";
      if (daysLeft <= 0) return "Expires today";
      if (daysLeft === 1) return "Expires tomorrow";
      return `Expires in ${daysLeft} days`;
  }
}

export function countdownTone(state: InvitationState): SignUpTone {
  if (state === "expired" || state === "revoked" || state === "not_sent") return "red";
  if (state === "expiring_soon") return "amber";
  if (state === "used") return "muted";
  return "brand";
}

/** Does this person's invitation need sending again before it can work? */
export const needsResend = (state: InvitationState) =>
  state === "expired" || state === "revoked" || state === "not_sent";

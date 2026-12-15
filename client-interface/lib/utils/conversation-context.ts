import type { ConversationClanRef, ConversationContext } from "@/lib/types/messaging";

/**
 * The words for where a direct message comes from.
 *
 * Kept apart from the component so every case reads the same in the chat
 * header, the conversation list and the tooltip, and so it can be tested
 * without rendering. The server has already decided which clan leads and which
 * clans the viewer may see; this only says it.
 */

export type ContextTone = "brand" | "amber" | "muted";

export interface ClanLine {
  /** The clan, or the plain-language state when there is no clan. */
  name: string;
  /** "Lead mentor", "Co-mentor", "Core team"; nothing for a mentee. */
  seat: string | null;
  /** "Standing clan", "Finished cohort", "Selection round", "Open pool" … */
  kind: string;
  programName: string | null;
  programPictureUrl?: string | null;
  paused: boolean;
  tone: ContextTone;
}

export interface ContextDescription {
  primary: ClanLine;
  others: ClanLine[];
  /** One sentence for screen readers and the tooltip's heading. */
  summary: string;
}

const SEATS: Record<string, string> = {
  lead_mentor: "Lead mentor",
  co_mentor: "Co-mentor",
  core_team: "Core team",
};

export function kindLabel(clan: ConversationClanRef): string {
  if (clan.kind === "pool") return clan.isOpenPool ? "Open pool" : "Selection round";
  if (clan.kind === "standing") return clan.finished ? "Inactive standing clan" : "Standing clan";
  return clan.finished ? "Finished cohort" : "Cohort";
}

function toneOf(clan: ConversationClanRef): ContextTone {
  if (clan.kind === "pool") return clan.isOpenPool ? "muted" : "amber";
  if (clan.finished || clan.paused) return "muted";
  return "brand";
}

export function describeClan(clan: ConversationClanRef): ClanLine {
  return {
    name: clan.isOpenPool ? "Open pool" : clan.name,
    seat: SEATS[clan.role] ?? null,
    kind: clan.isOpenPool ? "Not placed in a clan yet" : kindLabel(clan),
    // The Open pool is a waiting room, not part of a programme's story.
    programName: clan.isOpenPool ? null : clan.programName,
    programPictureUrl: clan.isOpenPool ? null : clan.programPictureUrl ?? null,
    paused: clan.paused,
    tone: toneOf(clan),
  };
}

/**
 * What to show for a conversation, or null when nothing should be shown (a
 * group chat, or a person in no clan you are allowed to see).
 */
export function describeConversationContext(
  context: ConversationContext | null | undefined,
): ContextDescription | null {
  if (!context || context.state === "hidden") return null;

  if (context.state === "none" || !context.clan) {
    const inPrograms = context.scope === "programs";
    return {
      primary: {
        name: inPrograms ? "No clan in your programs" : "No clan yet",
        seat: null,
        kind: inPrograms ? "Not in any clan of the programs you manage" : "Not placed in any clan",
        programName: null,
        paused: false,
        tone: "muted",
      },
      others: [],
      summary: inPrograms ? "Not in a clan in your programs" : "Not in any clan yet",
    };
  }

  const primary = describeClan(context.clan);
  const others = context.others.map(describeClan);
  const where = [primary.seat ? `${primary.seat} in` : "In", primary.name].join(" ");
  const also = others.length ? `, and ${others.length} more` : "";
  return { primary, others, summary: `${where}${also}` };
}

/** "Co-mentor, Night Owls", the compact list line. */
export function rowLine(line: ClanLine): string {
  return line.seat ? `${line.seat}, ${line.name}` : line.name;
}

/** "Night Owls · Full Stack 2026", the short header line. */
export function headerLine(line: ClanLine): string {
  return [line.seat ? `${line.seat}, ${line.name}` : line.name, line.programName]
    .filter(Boolean)
    .join(" · ");
}

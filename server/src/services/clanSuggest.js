/**
 * clanSuggest — the one answer to "which clan should this person go to?".
 *
 * Every screen that proposes a clan asks it: intake assignment (accepted
 * applicants into the programme's clans), round placement (selected
 * candidates), the handover pool (mentees a mentor offered on) and a mentee's
 * clan change. They used to carry four rule sets that disagreed — one matched
 * level and gender, one only level, one only load, one only activity. This is
 * the shared one; each flow only decides WHICH clans and people it passes in.
 *
 * Pure: plain objects in, plain objects out, no database. The loader that
 * builds the clan objects is clanBoard.js.
 *
 * ── A clan ──────────────────────────────────────────────────────────────────
 *   { id, name, status, active, paused, seated, cap, levels[], countries[],
 *     audience: 'female'|'male'|null, audienceSource: 'set'|'mentees'|'lead'|null,
 *     problem: string|null, reviewWeeks }
 *   seated = active + paused, what capacity counts. `problem` is a reason the
 *   clan cannot take anybody at all (no lead mentor, closed).
 *
 * ── A person ────────────────────────────────────────────────────────────────
 *   { level?, levelLabel?, gender?, country?, fromClanId?, excludeClanIds?,
 *     preferredClanId?, preferredLabel? }
 *
 * ── The order ───────────────────────────────────────────────────────────────
 * Never: inactive, archived, full, a clan with a problem, their own clan, a
 * clan they are already in, a clan excluded from the run, the other gender's
 * clan (when the clan is SET or CLEARLY that gender — a lead's gender is only
 * a hint), and another level's clan when overflow is off.
 *
 * Then, in this order: their stated preference; a clan for their level, then
 * one open to any level, then another level's; their country (only when
 * asked); their gender's clan, then a mixed one, then one that merely leans the
 * other way; and finally load — the fewest ACTIVE mentees (a paused mentee
 * holds a seat but puts no load on the mentor), counting people already
 * proposed in the same run, ties to the clan whose mentors actually hold
 * reviews, then the most room, then the name so a re-run proposes the same.
 */
const { isClanSuggestable } = require('../config/clanStatus');

const SUGGEST_DEFAULTS = Object.freeze({
  matchLevel: true,
  matchGender: true,
  matchCountry: false,
  allowLevelOverflow: true,
  balance: 'even',
  capacity: null,
  excludeClanIds: [],
});

const FEMALE = new Set(['f', 'female', 'woman', 'women', 'girl', 'girls', 'lady', 'ladies']);
const MALE = new Set(['m', 'male', 'man', 'men', 'boy', 'boys', 'gent', 'gents']);
/** Tags an admin puts on a clan to say who it is for. Single letters are too easy to mean something else. */
const FEMALE_TAGS = new Set(['female', 'women', 'woman', 'girls', 'girl', 'ladies', 'sisters']);
const MALE_TAGS = new Set(['male', 'men', 'man', 'boys', 'boy', 'gents', 'brothers']);

/** The audience tags the clan settings write. Exported so the writer and reader never disagree. */
const AUDIENCE_TAG = { female: 'girls', male: 'boys' };

/** 'female' | 'male' | null. Self-reported, so anything else is simply unknown. */
function normGender(v) {
  const s = v == null ? '' : String(v).trim().toLowerCase();
  if (FEMALE.has(s)) return 'female';
  if (MALE.has(s)) return 'male';
  return null;
}

/** "Girls'" / "Boys'", as in "Girls' clan". */
const audienceWord = (g) => (g === 'female' ? "Girls'" : g === 'male' ? "Boys'" : 'Mixed');

/**
 * Who a clan is for.
 *   set      an admin tagged it (girls / boys) — decides, whatever else is true
 *   mentees  at least three of its mentees have a known gender and 80% share one
 *   lead     too few known mentees, so the lead mentor's gender is a HINT only
 * A clan that is plainly mixed is for anyone, whoever leads it.
 */
function audienceOf({ tags = [], female = 0, male = 0, leadGender = null } = {}) {
  for (const raw of tags || []) {
    const t = String(raw || '').trim().toLowerCase();
    if (FEMALE_TAGS.has(t)) return { audience: 'female', source: 'set' };
    if (MALE_TAGS.has(t)) return { audience: 'male', source: 'set' };
  }
  const known = (female || 0) + (male || 0);
  if (known >= 3) {
    if (female / known >= 0.8) return { audience: 'female', source: 'mentees' };
    if (male / known >= 0.8) return { audience: 'male', source: 'mentees' };
    return { audience: null, source: null };
  }
  const lead = normGender(leadGender);
  return lead ? { audience: lead, source: 'lead' } : { audience: null, source: null };
}

const norm = (v) => (v == null ? '' : String(v).trim().toLowerCase());

/**
 * How well a clan fits a person, per dimension — what the chips beside a clan
 * say. null means "not considered" (no data, or the rule is off).
 *   level    match | open (any level) | other
 *   gender   match | mixed | lean (lead hints the other way) | other | unknown
 *            (person's gender unknown, clan is for one gender)
 *   country  match | open | other
 */
function fitOf(person, clan, rules = SUGGEST_DEFAULTS) {
  const levels = clan.levels || [];
  const level = !rules.matchLevel || !person.level ? null
    : !levels.length ? 'open' : levels.includes(person.level) ? 'match' : 'other';

  let gender = null;
  if (rules.matchGender) {
    const g = normGender(person.gender);
    if (!g) gender = clan.audience ? 'unknown' : null;
    else if (!clan.audience) gender = 'mixed';
    else if (clan.audience === g) gender = 'match';
    else gender = clan.audienceSource === 'lead' ? 'lean' : 'other';
  }

  const countries = (clan.countries || []).map(norm);
  const c = norm(person.country);
  const country = !rules.matchCountry || !c ? null
    : !countries.length ? 'open' : countries.includes(c) ? 'match' : 'other';

  return { level, gender, country };
}

const LEVEL_RANK = { match: 0, open: 1, other: 2 };
const COUNTRY_RANK = { match: 0, open: 1, other: 2 };
const GENDER_RANK = { match: 0, mixed: 1, unknown: 2, lean: 2 };

/**
 * Every clan, best first, each with whether it may be suggested and why not.
 * Ineligible clans stay in the list (after the eligible ones) so a picker can
 * still offer them by hand with the reason beside them.
 */
function rank(person = {}, clans = [], { rules = {}, planned = new Map() } = {}) {
  const r = { ...SUGGEST_DEFAULTS, ...rules };
  const excluded = new Set(r.excludeClanIds || []);
  const mine = new Set(person.excludeClanIds || []);

  const rows = clans.map((clan) => {
    const extra = planned.get(clan.id) || 0;
    const cap = r.capacity != null ? r.capacity : clan.cap;
    const room = cap ? cap - (clan.seated || 0) - extra : Infinity;
    const fit = fitOf(person, clan, r);
    let blocked = null;
    if (person.fromClanId && clan.id === person.fromClanId) blocked = 'Their current clan';
    else if (mine.has(clan.id)) blocked = 'Already in it';
    else if (excluded.has(clan.id)) blocked = 'Excluded from this run';
    else if (!isClanSuggestable(clan.status)) blocked = clan.status === 'archived' ? 'Archived' : 'Inactive';
    else if (clan.problem) blocked = clan.problem;
    else if (room <= 0) blocked = 'Full';
    else if (fit.gender === 'other') blocked = `${audienceWord(clan.audience)} clan`;
    else if (fit.level === 'other' && !r.allowLevelOverflow) blocked = 'Another level';
    return {
      clanId: clan.id,
      clan,
      eligible: !blocked,
      blocked,
      fit,
      room,
      cap: cap || null,
      load: (clan.active || 0) + extra,
      planned: extra,
      preferred: !!person.preferredClanId && clan.id === person.preferredClanId,
    };
  });

  const tier = (x) => [
    x.preferred ? 0 : 1,
    x.fit.level ? LEVEL_RANK[x.fit.level] : 0,
    x.fit.country ? COUNTRY_RANK[x.fit.country] : 0,
    x.fit.gender ? GENDER_RANK[x.fit.gender] ?? 1 : 1,
  ];
  const balance = r.balance === 'fill'
    ? (a, b) => a.room - b.room
    : (a, b) => (a.load - b.load)
      || ((b.clan.reviewWeeks || 0) - (a.clan.reviewWeeks || 0))
      || (b.room - a.room);

  return rows.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    const ta = tier(a);
    const tb = tier(b);
    for (let i = 0; i < ta.length; i += 1) if (ta[i] !== tb[i]) return ta[i] - tb[i];
    return balance(a, b) || String(a.clan.name || '').localeCompare(String(b.clan.name || ''));
  });
}

const cap1 = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The sentence beside a suggestion, so the admin can trust it at a glance. */
function reasonFor(person, pick, rules) {
  const r = { ...SUGGEST_DEFAULTS, ...rules };
  if (pick.preferred) return person.preferredLabel || 'Their preference';
  const parts = [];
  const levelName = person.levelLabel || person.level;
  if (pick.fit.level === 'match') parts.push(`Serves ${levelName}`);
  else if (pick.fit.level === 'open') parts.push('Open to any level');
  else if (pick.fit.level === 'other') parts.push(`No clan for ${levelName} has room`);
  if (pick.fit.country === 'match') parts.push(`Serves ${person.country}`);
  else if (pick.fit.country === 'other') parts.push(`No ${person.country} clan has room`);
  if (pick.fit.gender === 'match') parts.push(`${audienceWord(pick.clan.audience)} clan`);
  const c = pick.clan;
  if (r.balance === 'fill') {
    parts.push(`filling up (${(c.seated || 0) + pick.planned + 1}${pick.cap ? `/${pick.cap}` : ''})`);
  } else {
    parts.push(`fewest active mentees (${pick.load} active${c.paused ? `, ${c.paused} paused` : ''})`);
  }
  return parts.map((p, i) => (i === 0 ? cap1(p) : p)).join(' · ');
}

const NOT_A_CANDIDATE = new Set(['Their current clan', 'Already in it', 'Excluded from this run']);

/** Why nobody could be suggested, worded as what to do about it. */
function noFitReason(person, ranked, rules) {
  const r = { ...SUGGEST_DEFAULTS, ...rules };
  const open = ranked.filter((x) => !NOT_A_CANDIDATE.has(x.blocked) && isClanSuggestable(x.clan.status) && !x.clan.problem);
  if (!open.length) return 'No active clan with a lead mentor — create one or mark a clan active';
  const withRoom = open.filter((x) => x.room > 0);
  if (!withRoom.length) return 'Every active clan is full — raise capacity or free a seat';
  const g = normGender(person.gender);
  if (g && withRoom.every((x) => x.fit.gender === 'other')) {
    return `No ${audienceWord(g).toLowerCase()} or mixed clan has room — assign manually`;
  }
  if (withRoom.some((x) => x.blocked === 'Another level') && !r.allowLevelOverflow) {
    return `No clan for ${person.levelLabel || person.level} has room (level overflow is off) — assign manually`;
  }
  return 'No clan fits — assign manually';
}

/**
 * The suggestion for one person: { clanId, clan, fit, reason } — clanId null,
 * with the reason, when nothing may be suggested.
 */
function suggest(person = {}, clans = [], { rules = {}, planned = new Map() } = {}) {
  const ranked = rank(person, clans, { rules, planned });
  const best = ranked.find((x) => x.eligible) || null;
  if (!best) return { clanId: null, clan: null, fit: null, reason: noFitReason(person, ranked, rules) };
  let reason = reasonFor(person, best, rules);
  if (person.preferredClanId && !best.preferred) {
    const wanted = ranked.find((x) => x.preferred);
    if (wanted) reason = `${wanted.clan.name}: ${String(wanted.blocked || 'unavailable').toLowerCase()} — moved · ${reason}`;
  }
  return { clanId: best.clanId, clan: best.clan, fit: best.fit, reason };
}

/**
 * Suggestions for a batch, in the order given, each one counting the people
 * already proposed — so twenty people spread over the clans instead of all
 * landing on whichever was emptiest at the start, and no clan overfills.
 * Returns { rows: [{ key, clanId, clan, fit, reason }], planned: Map }.
 */
function plan(people = [], clans = [], { rules = {}, planned = new Map() } = {}) {
  const counts = new Map(planned);
  const rows = people.map((p) => {
    const s = suggest(p, clans, { rules, planned: counts });
    if (s.clanId) counts.set(s.clanId, (counts.get(s.clanId) || 0) + 1);
    return { key: p.key, ...s };
  });
  return { rows, planned: counts };
}

module.exports = {
  SUGGEST_DEFAULTS,
  AUDIENCE_TAG,
  normGender,
  audienceOf,
  audienceWord,
  fitOf,
  rank,
  suggest,
  plan,
  reasonFor,
};

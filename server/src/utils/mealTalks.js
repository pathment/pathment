const crypto = require('crypto');

/**
 * The rules for giving a talk with each meal, with no database in them.
 *
 * A meal is a block in the mentee's day with `kind: 'playlist'`:
 *   { meal: 'lunch', playlist: { id, title, mentorId, startsOn }, addedForTalks? }
 */
const MEALS = {
  breakfast: { label: 'Breakfast', time: '08:00', word: /\bbreakfast\b/i },
  lunch: { label: 'Lunch', time: '13:00', word: /\blunch\b/i },
  dinner: { label: 'Dinner', time: '20:00', word: /\bdinner\b/i },
};

const isMealSlot = (slot) => slot?.kind === 'playlist' && Boolean(slot.playlist?.id);
const byTime = (a, b) => String(a.time || '').localeCompare(String(b.time || ''));

/**
 * Put a playlist on one meal of a day, or take it off (`playlist: null`).
 *
 * An empty block the mentor's side already named after the meal is used as it
 * stands, at its own time, so the talk fits the day somebody planned. Anything
 * else in the day is left alone: a "Lunch" block already running a roadmap
 * keeps it, and the mentee's own blocks are never taken over. With no block to
 * use, one is added, and that one is removed again when the meal is stopped.
 *
 * Returns { slots, slot } where `slot` is the block changed, or null.
 */
function applyMeal(slots, { meal, time, playlist }) {
  const rule = MEALS[meal];
  if (!rule) throw new Error(`Unknown meal: ${meal}`);
  const day = [...slots];
  let index = day.findIndex((s) => isMealSlot(s) && s.meal === meal);

  if (!playlist) {
    if (index === -1) return { slots: day, slot: null };
    const slot = day[index];
    if (slot.addedForTalks) day.splice(index, 1);
    else day[index] = { ...slot, kind: 'empty', meal: null, playlist: null };
    return { slots: day, slot };
  }

  if (index === -1) {
    index = day.findIndex((s) => (s.kind || 'empty') === 'empty' && s.owner !== 'mentee' && rule.word.test(s.label || ''));
  }
  let slot;
  if (index === -1) {
    slot = {
      id: `slot-talk-${meal}-${crypto.randomUUID()}`,
      label: rule.label, time: time || rule.time, days: 'everyday',
      owner: 'mentor', locked: false, editedByMentee: false, addedForTalks: true,
    };
    day.push(slot);
    index = day.length - 1;
  } else {
    slot = { ...day[index] };
    // Only a block we added follows the mentor's time, and only until the
    // mentee moves it to when they really eat.
    if (slot.addedForTalks && !slot.editedByMentee && time) slot.time = time;
  }
  day[index] = { ...slot, kind: 'playlist', meal, playlist, roadmapChain: [], recurring: null };
  const changed = day[index];
  day.sort(byTime);
  return { slots: day, slot: changed };
}

/** Meals survive a new day template: they take the place of its own empty meal block. */
function keepMeals(templateSlots, currentSlots) {
  const meals = (Array.isArray(currentSlots) ? currentSlots : []).filter(isMealSlot);
  if (!meals.length) return templateSlots;
  return [
    ...templateSlots.filter((s) => !meals.some((m) => MEALS[m.meal]?.word.test(s.label || ''))),
    ...meals,
  ].sort(byTime);
}

/** Does this block run on this day ('YYYY-MM-DD')? */
function runsOn(slot, dayKey) {
  if (slot.playlist?.startsOn && slot.playlist.startsOn > dayKey) return false;
  const weekday = new Date(`${dayKey}T12:00:00Z`).getUTCDay();
  const weekend = weekday === 0 || weekday === 6;
  if (slot.days === 'weekdays') return !weekend;
  if (slot.days === 'weekends') return weekend;
  return true;
}

/** The first talk of the series this mentee has not been given yet, or null at the end. */
function nextTalk(orderedTalkIds, givenTalkIds) {
  const given = new Set([...givenTalkIds].map(String));
  return orderedTalkIds.find((id) => !given.has(String(id))) || null;
}

module.exports = { MEALS, isMealSlot, applyMeal, keepMeals, runsOn, nextTalk };

'use strict';

/** One talk with each meal: how a meal finds its block, and which talk comes next. */

const { applyMeal, keepMeals, runsOn, nextTalk, isMealSlot } = require('../../src/utils/mealTalks');

const seerah = { id: 'p1', title: 'Seerah Series', mentorId: 'm1', startsOn: '2026-12-17' };
const quran = { id: 'p2', title: 'Get to Know Quran', mentorId: 'm1', startsOn: '2026-12-17' };
const day = () => [
  { id: 'standup', label: 'Standup', time: '09:00', kind: 'recurring', recurring: { title: 'Standup' }, owner: 'mentor' },
  { id: 'lunch', label: 'Lunch break', time: '12:30', kind: 'empty', owner: 'mentor' },
];

describe('putting a playlist on a meal', () => {
  it('fills the empty block already named after the meal, at its own time', () => {
    const { slots, slot } = applyMeal(day(), { meal: 'lunch', time: '13:00', playlist: seerah });
    expect(slots).toHaveLength(2);
    expect(slot).toMatchObject({ id: 'lunch', time: '12:30', kind: 'playlist', meal: 'lunch', playlist: seerah });
  });

  it('adds a block in time order when the day has none, and takes it away when stopped', () => {
    const { slots, slot } = applyMeal(day(), { meal: 'breakfast', time: '07:30', playlist: seerah });
    expect(slots.map((s) => s.time)).toEqual(['07:30', '09:00', '12:30']);
    const stopped = applyMeal(slots, { meal: 'breakfast', playlist: null });
    expect(stopped.slots.map((s) => s.id)).toEqual(['standup', 'lunch']);
    expect(stopped.slot.id).toBe(slot.id);
  });

  it('empties a block that was there before, rather than removing it', () => {
    const filled = applyMeal(day(), { meal: 'lunch', playlist: seerah }).slots;
    const { slots } = applyMeal(filled, { meal: 'lunch', playlist: null });
    expect(slots.find((s) => s.id === 'lunch')).toMatchObject({ kind: 'empty', playlist: null });
    expect(slots.some(isMealSlot)).toBe(false);
  });

  it('never takes over a block that is in use, or one the mentee made', () => {
    const busy = [
      { id: 'lunch', label: 'Lunch', time: '13:00', kind: 'roadmap', roadmapChain: ['r1'], owner: 'mentor' },
      { id: 'mine', label: 'Lunch with family', time: '13:30', kind: 'empty', owner: 'mentee' },
    ];
    const { slots } = applyMeal(busy, { meal: 'lunch', playlist: seerah });
    expect(slots).toHaveLength(3);
    expect(slots.find((s) => s.id === 'lunch')).toEqual(busy[0]);
    expect(slots.find((s) => s.id === 'mine')).toEqual(busy[1]);
  });

  it('changes the series in the same block, and leaves a time the mentee chose', () => {
    let { slots, slot } = applyMeal([], { meal: 'dinner', time: '20:00', playlist: seerah });
    slots = slots.map((s) => ({ ...s, time: '21:15', editedByMentee: true }));
    const next = applyMeal(slots, { meal: 'dinner', time: '19:00', playlist: quran });
    expect(next.slots).toHaveLength(1);
    expect(next.slot).toMatchObject({ id: slot.id, time: '21:15', playlist: quran });
  });
});

it('keeps the meals when a mentor assigns a new day template', () => {
  const current = applyMeal([], { meal: 'lunch', time: '13:00', playlist: seerah }).slots;
  const kept = keepMeals([{ id: 'a', label: 'Deep work', time: '10:00', kind: 'empty' }, { id: 'b', label: 'Lunch', time: '12:00', kind: 'empty' }], current);
  expect(kept.map((s) => s.label)).toEqual(['Deep work', 'Lunch']);
  expect(kept[1].playlist).toEqual(seerah);
});

it('runs on the block’s days, from the day it was set up', () => {
  expect(runsOn({ days: 'everyday', playlist: seerah }, '2026-12-16')).toBe(false);
  expect(runsOn({ days: 'everyday', playlist: seerah }, '2026-12-17')).toBe(true);
  expect(runsOn({ days: 'weekdays', playlist: seerah }, '2026-12-19')).toBe(false); // a Saturday
  expect(runsOn({ days: 'weekends', playlist: seerah }, '2026-12-20')).toBe(true);
});

it('gives the first talk they have not had, so a reordered or longer series still works', () => {
  expect(nextTalk(['a', 'b', 'c'], [])).toBe('a');
  expect(nextTalk(['new', 'a', 'b', 'c'], ['a', 'b'])).toBe('new');
  expect(nextTalk(['a', 'b'], ['b', 'a'])).toBeNull();
});

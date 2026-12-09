'use strict';

/**
 * The one set of rules every "which clan should this person go to?" screen
 * shares: intake assignment, round placement, the handover pool and a mentee's
 * clan change. Pure — no database — so every use case is pinned here.
 */

const {
  normGender, audienceOf, fitOf, rank, suggest, plan, SUGGEST_DEFAULTS,
} = require('../../src/services/clanSuggest');

const clan = (id, over = {}) => ({
  id, name: id, status: 'active', active: 0, paused: 0, seated: 0, cap: 25,
  levels: [], countries: [], audience: null, audienceSource: null, problem: null, reviewWeeks: 0,
  ...over,
});

describe('reading a gender', () => {
  test.each([
    ['F', 'female'], ['female', 'female'], ['Woman', 'female'], ['girl', 'female'], [' Female ', 'female'],
    ['M', 'male'], ['male', 'male'], ['Man', 'male'], ['boy', 'male'],
  ])('%s reads as %s', (raw, want) => expect(normGender(raw)).toBe(want));

  test.each([[null], [''], ['prefer not to say'], ['other']])('%s reads as unknown', (raw) => {
    expect(normGender(raw)).toBeNull();
  });
});

describe('who a clan is for', () => {
  test('an admin-set tag decides, whatever the mentees are', () => {
    expect(audienceOf({ tags: ['frontend', 'Girls'], female: 1, male: 9 })).toEqual({ audience: 'female', source: 'set' });
    expect(audienceOf({ tags: ['boys'] })).toEqual({ audience: 'male', source: 'set' });
  });

  test('a clan whose mentees are clearly one gender is that gender', () => {
    expect(audienceOf({ female: 9, male: 1 })).toEqual({ audience: 'female', source: 'mentees' });
    expect(audienceOf({ female: 0, male: 4 })).toEqual({ audience: 'male', source: 'mentees' });
  });

  test('a mixed clan is for anyone, even with a female lead', () => {
    expect(audienceOf({ female: 5, male: 5, leadGender: 'female' })).toEqual({ audience: null, source: null });
  });

  test('too few known mentees: the lead is only a hint', () => {
    expect(audienceOf({ female: 2, male: 0, leadGender: 'F' })).toEqual({ audience: 'female', source: 'lead' });
    expect(audienceOf({ female: 0, male: 0 })).toEqual({ audience: null, source: null });
  });
});

describe('what is never suggested', () => {
  test('an inactive clan is ranked (so it can be picked by hand) but not suggested', () => {
    const clans = [clan('Quiet', { status: 'inactive' }), clan('Busy', { active: 20, seated: 20 })];
    expect(suggest({}, clans).clanId).toBe('Busy');
    const quiet = rank({}, clans).find((r) => r.clanId === 'Quiet');
    expect(quiet).toMatchObject({ eligible: false, blocked: 'Inactive' });
  });

  test('a full clan, a clan with a problem, the clan they are leaving, and excluded clans', () => {
    const clans = [
      clan('Full', { seated: 25, active: 25 }),
      clan('NoLead', { problem: 'No lead mentor' }),
      clan('Leaving'),
      clan('Excluded'),
      clan('Mine'),
      clan('Open', { active: 10, seated: 10 }),
    ];
    const person = { fromClanId: 'Leaving', excludeClanIds: ['Mine'] };
    const out = suggest(person, clans, { rules: { excludeClanIds: ['Excluded'] } });
    expect(out.clanId).toBe('Open');
    const blocked = Object.fromEntries(rank(person, clans, { rules: { excludeClanIds: ['Excluded'] } }).map((r) => [r.clanId, r.blocked]));
    expect(blocked).toMatchObject({ Full: 'Full', NoLead: 'No lead mentor', Leaving: 'Their current clan', Excluded: 'Excluded from this run', Mine: 'Already in it' });
  });

  test('a capacity override for the run replaces each clan\'s own limit', () => {
    const clans = [clan('A', { seated: 10, active: 10, cap: 25 })];
    expect(suggest({}, clans, { rules: { capacity: 10 } }).clanId).toBeNull();
    expect(suggest({}, clans, { rules: { capacity: 11 } }).clanId).toBe('A');
  });

  test('a clan with no limit always has room', () => {
    expect(suggest({}, [clan('A', { cap: null, seated: 500, active: 500 })]).clanId).toBe('A');
  });
});

describe('gender', () => {
  const girls = clan('Girls', { audience: 'female', audienceSource: 'set', active: 18, seated: 18 });
  const boys = clan('Boys', { audience: 'male', audienceSource: 'mentees', active: 2, seated: 2 });
  const mixed = clan('Mixed', { active: 5, seated: 5 });

  test('a girl goes to the girls\' clan before a lighter mixed clan', () => {
    const out = suggest({ gender: 'female' }, [girls, boys, mixed]);
    expect(out.clanId).toBe('Girls');
    expect(out.fit.gender).toBe('match');
    expect(out.reason).toMatch(/Girls' clan/);
  });

  test('a boy never goes to the girls\' clan; the lightest clan for him wins', () => {
    expect(suggest({ gender: 'male' }, [girls, boys, mixed]).clanId).toBe('Boys');
    const g = rank({ gender: 'male' }, [girls, boys, mixed]).find((r) => r.clanId === 'Girls');
    expect(g).toMatchObject({ eligible: false, blocked: "Girls' clan" });
  });

  test('when only the other gender\'s clan has room, nobody is suggested and it says why', () => {
    const out = suggest({ gender: 'female' }, [boys, clan('MixedFull', { seated: 25, active: 25 })]);
    expect(out.clanId).toBeNull();
    expect(out.reason).toMatch(/girls' or mixed clan/i);
  });

  test('a lead\'s gender is only a hint: used last, never a wall', () => {
    const femaleLed = clan('FemaleLed', { audience: 'female', audienceSource: 'lead' });
    const out = suggest({ gender: 'male' }, [femaleLed]);
    expect(out.clanId).toBe('FemaleLed');
    expect(out.fit.gender).toBe('lean');
    // ...but a mixed clan beats it even when busier.
    expect(suggest({ gender: 'male' }, [femaleLed, clan('Mixed', { active: 9, seated: 9 })]).clanId).toBe('Mixed');
  });

  test('someone whose gender is unknown prefers a mixed clan', () => {
    expect(suggest({}, [girls, clan('Mixed', { active: 20, seated: 20 })]).clanId).toBe('Mixed');
  });

  test('turning gender matching off ignores it', () => {
    expect(suggest({ gender: 'male' }, [girls], { rules: { matchGender: false } }).clanId).toBe('Girls');
  });
});

describe('level', () => {
  const seniors = clan('Seniors', { levels: ['senior'], active: 20, seated: 20 });
  const anyone = clan('Anyone', { active: 3, seated: 3 });
  const beginners = clan('Beginners', { levels: ['beginner'], active: 0, seated: 0 });

  test('a clan for their level beats an any-level clan, which beats another level\'s', () => {
    const out = suggest({ level: 'senior' }, [beginners, anyone, seniors]);
    expect(out).toMatchObject({ clanId: 'Seniors' });
    expect(out.reason).toMatch(/^Serves senior/);
    expect(suggest({ level: 'senior' }, [beginners, anyone]).clanId).toBe('Anyone');
  });

  test('another level\'s clan only when overflow is allowed, and it says so', () => {
    const out = suggest({ level: 'senior' }, [beginners]);
    expect(out.clanId).toBe('Beginners');
    expect(out.reason).toMatch(/No clan for senior has room/);
    const off = suggest({ level: 'senior' }, [beginners], { rules: { allowLevelOverflow: false } });
    expect(off.clanId).toBeNull();
    expect(off.reason).toMatch(/level overflow is off/);
  });

  test('a level label reads better than its key', () => {
    expect(suggest({ level: 'l2', levelLabel: 'Level 2' }, [clan('X', { levels: ['l2'] })]).reason).toMatch(/^Serves Level 2/);
  });

  test('level comes before gender: a senior girl goes to the senior mixed clan', () => {
    const girlsBeginners = clan('GirlsBeginners', { levels: ['beginner'], audience: 'female', audienceSource: 'set' });
    expect(suggest({ level: 'senior', gender: 'female' }, [girlsBeginners, seniors]).clanId).toBe('Seniors');
  });
});

describe('country', () => {
  test('only when asked: a clan for their country beats a catch-all', () => {
    const pk = clan('PK', { countries: ['pakistan'], active: 9, seated: 9 });
    const any = clan('Any');
    expect(suggest({ country: 'Pakistan' }, [pk, any]).clanId).toBe('Any');
    expect(suggest({ country: 'Pakistan' }, [pk, any], { rules: { matchCountry: true } }).clanId).toBe('PK');
  });
});

describe('load', () => {
  test('fewest ACTIVE mentees wins; paused ones hold a seat but not the mentor', () => {
    const busy = clan('Busy', { active: 4, seated: 4 });
    const light = clan('Light', { active: 1, paused: 4, seated: 5 });
    const out = suggest({}, [busy, light]);
    expect(out.clanId).toBe('Light');
    expect(out.reason).toBe('Fewest active mentees (1 active, 4 paused)');
  });

  test('a tie goes to the clan whose mentors actually hold reviews, then room, then name', () => {
    const quietMentors = clan('A', { active: 3, seated: 3, reviewWeeks: 0 });
    const meeting = clan('B', { active: 3, seated: 3, reviewWeeks: 4 });
    expect(suggest({}, [quietMentors, meeting]).clanId).toBe('B');
    expect(suggest({}, [clan('Z'), clan('A')]).clanId).toBe('A');
  });

  test('"fill" tops one clan up before the next', () => {
    const nearly = clan('Nearly', { active: 23, seated: 23 });
    const empty = clan('Empty');
    expect(suggest({}, [nearly, empty], { rules: { balance: 'fill' } }).clanId).toBe('Nearly');
  });
});

describe('a preference', () => {
  test('a chosen clan is kept while it still has room', () => {
    const out = suggest({ preferredClanId: 'Busy', preferredLabel: 'Chosen clan' }, [clan('Busy', { active: 20, seated: 20 }), clan('Empty')]);
    expect(out.clanId).toBe('Busy');
    expect(out.reason).toMatch(/^Chosen clan/);
  });

  test('...and dropped, with the reason, when it is full', () => {
    const out = suggest({ preferredClanId: 'Busy', preferredLabel: 'Chosen clan' }, [clan('Busy', { seated: 25, active: 25 }), clan('Empty')]);
    expect(out.clanId).toBe('Empty');
    expect(out.reason).toMatch(/Busy: full — moved/);
  });
});

describe('a batch', () => {
  test('spreads people across clans, counting the ones already proposed', () => {
    const busy = clan('Busy', { active: 4, seated: 4 });
    const light = clan('Light', { active: 1, paused: 4, seated: 5 });
    const out = plan([{ key: 1 }, { key: 2 }, { key: 3 }, { key: 4 }], [busy, light]);
    // Light 1→2→3→4, then a tie at 4 goes to room: Busy has 21, Light 25-8=17.
    expect(out.rows.map((r) => r.clanId)).toEqual(['Light', 'Light', 'Light', 'Busy']);
    expect(out.planned.get('Light')).toBe(3);
  });

  test('never overfills a clan inside one run', () => {
    const out = plan([{ key: 1 }, { key: 2 }, { key: 3 }], [clan('Small', { cap: 2 })]);
    expect(out.rows.map((r) => r.clanId)).toEqual(['Small', 'Small', null]);
    expect(out.rows[2].reason).toMatch(/full/i);
  });

  test('girls and boys land in their own clans in one run', () => {
    const girls = clan('Girls', { audience: 'female', audienceSource: 'set' });
    const boys = clan('Boys', { audience: 'male', audienceSource: 'set' });
    const out = plan([{ key: 'a', gender: 'female' }, { key: 'b', gender: 'male' }, { key: 'c', gender: 'F' }], [girls, boys]);
    expect(out.rows.map((r) => [r.key, r.clanId])).toEqual([['a', 'Girls'], ['b', 'Boys'], ['c', 'Girls']]);
  });
});

describe('when nobody can be suggested', () => {
  test('no active clan at all', () => {
    expect(suggest({}, [clan('Q', { status: 'inactive' })]).reason).toMatch(/No active clan/);
    expect(suggest({}, []).reason).toMatch(/No active clan/);
  });

  test('every active clan full', () => {
    expect(suggest({}, [clan('A', { seated: 25 })]).reason).toMatch(/Every active clan is full/);
  });
});

describe('fit, for the chips beside each clan', () => {
  test('describes level, gender and country against the person', () => {
    const c = clan('C', { levels: ['senior'], audience: 'female', audienceSource: 'set', countries: ['pakistan'] });
    expect(fitOf({ level: 'senior', gender: 'female', country: 'Pakistan' }, c, { ...SUGGEST_DEFAULTS, matchCountry: true }))
      .toEqual({ level: 'match', gender: 'match', country: 'match' });
    expect(fitOf({ level: 'junior', gender: 'male' }, c, SUGGEST_DEFAULTS))
      .toEqual({ level: 'other', gender: 'other', country: null });
    expect(fitOf({}, clan('D'), SUGGEST_DEFAULTS)).toEqual({ level: null, gender: null, country: null });
  });
});

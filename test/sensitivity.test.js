const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  SENSITIVITY_LEVELS,
  SENSITIVE_OPT_OUT_REASON,
  SENSITIVE_CATEGORIES,
  BLOCKED_CATEGORIES,
  classifySensitivity,
  sensitivityDecision,
  isSensitiveHidden,
} = require('../src/sensitivity');

describe('sensitivity taxonomy', () => {
  it('has three ordered tiers and the published category lists', () => {
    assert.deepEqual(SENSITIVITY_LEVELS, ['standard', 'sensitive', 'blocked']);
    assert.deepEqual(Object.keys(SENSITIVE_CATEGORIES), [
      'health', 'race', 'ethnicity', 'religion', 'politics', 'gender_identity',
      'trade_union', 'genetic', 'biometric', 'sex_life',
    ]);
    assert.deepEqual(Object.keys(BLOCKED_CATEGORIES), ['government_id', 'criminal_history', 'immigration_status']);
    assert.equal(SENSITIVE_OPT_OUT_REASON, 'sensitive_opt_out');
  });
});

describe('classifySensitivity (backstop)', () => {
  const blocked = [
    ['SSN 123-45-6789 on file', 'government_id'],
    ['Passport number: AB 123 456 789 for the visa run', 'government_id'],
    ['Client has a criminal record from 2019', 'criminal_history'],
    ['He was arrested for fraud last year', 'criminal_history'],
    ['Her immigration status is pending', 'immigration_status'],
    ['They overstayed their visa in 2024', 'immigration_status'],
  ];
  for (const [text, category] of blocked) {
    it(`blocks: ${text}`, () => {
      const r = classifySensitivity({ title: 't', content: text });
      assert.equal(r.level, 'blocked');
      assert.deepEqual(r.categories, [category]);
    });
  }

  const sensitive = [
    ['User was diagnosed with ADHD in 2022', 'health'],
    ['Takes insulin twice a day', 'health'],
    ['User identifies as Black and cares about representation', 'race'],
    ['Partner is of Kurdish descent', 'ethnicity'],
    ['User is a practising Muslim; avoid scheduling during Friday prayers', 'religion'],
    ['Voted for the Greens in the last election', 'politics'],
    ['User is non-binary and uses they/them', 'gender_identity'],
    ['She is a union member and on the strike committee', 'trade_union'],
    ['Joined the Unite union last spring', 'trade_union'],
    ['He is a trade-union rep at the plant', 'trade_union'],
    ['Pays union dues every month', 'trade_union'],
    ['Genetic test results showed a higher risk of heart disease', 'genetic'],
    ['User carries the BRCA2 mutation', 'genetic'],
    ['Tested positive for the HFE gene', 'genetic'],
    ['Her 23andMe results revealed an inherited condition', 'genetic'],
    ['Talked about their sex life with the therapist', 'sex_life'],
    ['User is polyamorous; two partners', 'sex_life'],
  ];
  for (const [text, category] of sensitive) {
    it(`flags sensitive: ${text}`, () => {
      const r = classifySensitivity({ title: 't', content: text });
      assert.equal(r.level, 'sensitive');
      assert.ok(r.categories.includes(category), r.categories.join(','));
    });
  }

  it('leaves ordinary engineering content standard', () => {
    const texts = [
      'We chose pgbouncer in transaction mode for the API.',
      'Deploy target moved from Heroku to Fly on 2026-03-01.',
      'Prefers 2-space indent and trailing commas.',
      'The health endpoint returns 503 when the DB is down.',
      'Race condition in the token refresh path — fixed with a mutex.',
      'Run the migration with a 30s timeout and check the party column.',
      'Meeting with Sam on Thursday about the visa pipeline for the HR product.',
      // Art. 9 categories added 2026-12: the words are common in engineering notes.
      'Use a union type for the API response: Success | Failure.',
      'The query needs UNION ALL instead of UNION to keep duplicates.',
      'Implemented union-find for the clustering step; the union of the two sets is small.',
      'Germany is a member of the European Union, so GDPR applies.',
      'Integrated with a credit union API; members of the credit union get lower fees.',
      'Tried a genetic algorithm for the scheduler; mutation rate 0.05.',
      'The DNA test fixtures live in tests/fixtures/dna.',
      'Added biometric login with Face ID and fingerprint fallback.',
      'Mutation testing found three surviving mutants in the parser.',
      'The relationship between orders and invoices is one-to-many.',
    ];
    for (const text of texts) {
      assert.equal(classifySensitivity({ title: 'note', content: text }).level, 'standard', text);
    }
  });

  it('returns blocked when both tiers match', () => {
    const r = classifySensitivity({ content: 'diagnosed with PTSD after serving a sentence' });
    assert.equal(r.level, 'blocked');
  });
});

describe('sensitivityDecision', () => {
  const on = { sensitive_topics: true };
  const off = { sensitive_topics: false };

  it('stores standard content regardless of the toggle', () => {
    for (const config of [on, off, {}]) {
      const d = sensitivityDecision({ content: 'use pgbouncer' }, config);
      assert.deepEqual([d.level, d.action], ['standard', 'store']);
    }
  });

  it('quarantines declared-sensitive content until the user opts in', () => {
    const mem = { content: 'prefers morning meetings', sensitivity: 'sensitive' };
    assert.equal(sensitivityDecision(mem, off).action, 'quarantine');
    assert.equal(sensitivityDecision(mem, {}).action, 'quarantine');
    assert.equal(sensitivityDecision(mem, on).action, 'store');
    assert.equal(sensitivityDecision(mem, on).level, 'sensitive');
  });

  it('lets the backstop raise but never lower the caller\'s label', () => {
    const raised = sensitivityDecision({ content: 'User was diagnosed with ADHD', sensitivity: 'standard' }, on);
    assert.equal(raised.level, 'sensitive');
    assert.equal(raised.requested, 'standard');
    const kept = sensitivityDecision({ content: 'likes tea', sensitivity: 'sensitive' }, on);
    assert.equal(kept.level, 'sensitive');
    const blocked = sensitivityDecision({ content: 'SSN 123-45-6789', sensitivity: 'standard' }, on);
    assert.deepEqual([blocked.level, blocked.action], ['blocked', 'refuse']);
  });

  it('refuses blocked content whatever the toggle says, and rejects unknown labels', () => {
    assert.equal(sensitivityDecision({ content: 'x', sensitivity: 'blocked' }, on).action, 'refuse');
    assert.match(sensitivityDecision({ content: 'x', sensitivity: 'secret' }, on).error, /Unknown sensitivity "secret"/);
  });
});

describe('isSensitiveHidden (read-side gate)', () => {
  it('hides sensitive entries unless opted in globally or vetted individually', () => {
    const entry = { sensitivity: 'sensitive' };
    assert.equal(isSensitiveHidden(entry, {}), true);
    assert.equal(isSensitiveHidden(entry, { sensitive_topics: false }), true);
    assert.equal(isSensitiveHidden(entry, { sensitive_topics: true }), false);
    assert.equal(isSensitiveHidden({ ...entry, vetted: true }, {}), false);
    assert.equal(isSensitiveHidden({ title: 'plain' }, {}), false);
    assert.equal(isSensitiveHidden(null, {}), false);
    assert.equal(isSensitiveHidden({ sensitivity: 'blocked', vetted: true }, { sensitive_topics: true }), true);
  });
});

describe('classifySensitivity: ordinary sentences and the cases next to them', () => {
  const level = (content, extra = {}) => classifySensitivity({ title: 'note', content, ...extra }).level;

  it('leaves engineering and design sentences standard', () => {
    for (const text of [
      'The cost estimate is conservative and leaves headroom.',
      'This is a conservative estimate of the load.',
      'The parser is liberal in what it accepts.',
      'Body text is white on a dark card; the icon is black.',
      'The team voted for Kubernetes at the planning meeting.',
      'Our ethnicity field in the survey schema is optional.',
      'The union membership table joins on user id.',
      'We came out as the fastest team in the benchmark.',
      'The build came out as expected after the cache fix.',
    ]) assert.equal(level(text), 'standard', text);
  });

  it('still flags the same words said about a person', () => {
    for (const [text, category] of [
      ['He is conservative and votes in every election.', 'politics'],
      ['Sarah is liberal.', 'politics'],
      ['My manager is a conservative.', 'politics'],
      ['The candidate is a liberal from the north.', 'politics'],
      ['User is a registered Democrat.', 'politics'],
      ['She is a socialist.', 'politics'],
      ['I voted for Labour.', 'politics'],
      ['My father always votes for the Tories.', 'politics'],
      ['Voted against the Republicans again.', 'politics'],
      ['The village voted for independence in the referendum.', 'politics'],
      ['Half the office voted for the Greens.', 'politics'],
      ['She is Black.', 'race'],
      ['I am white and grew up in Leeds.', 'race'],
      ['My wife is black.', 'race'],
      ['User identifies as white.', 'race'],
      ['Her ethnicity is Kurdish.', 'ethnicity'],
      ['Ethnicity: Tamil', 'ethnicity'],
      ['His ethnic background matters to him.', 'ethnicity'],
      ['Her union membership is a secret at work.', 'trade_union'],
      ['Union membership since 2019.', 'trade_union'],
      ['He came out as gay last year.', 'gender_identity'],
      ['She came out as a trans woman.', 'gender_identity'],
      ['Sam came out as non-binary to the team.', 'gender_identity'],
      ['He came out as the first openly gay player in the league.', 'gender_identity'],
    ]) {
      const r = classifySensitivity({ title: 'note', content: text });
      assert.equal(r.level, 'sensitive', text);
      assert.ok(r.categories.includes(category), `${text}: ${r.categories.join(',')}`);
    }
  });

  it('does not read a date, a phone number or "sin" with a number as an identification number', () => {
    for (const text of [
      'My passport expires 2031-04-18, renew six months before.',
      'renew passport 2031-04-18',
      'Passport renewal appointment on 18-04-2031 at the consulate.',
      'Nino can be reached on 06 1234 5678 for the garden work.',
      'The DSP fixture feeds a sin wave at 440000 Hz into the filter.',
      'The loop computed sin 314159265 times in the benchmark.',
    ]) assert.equal(level(text), 'standard', text);
  });

  it('still blocks identification numbers', () => {
    for (const text of [
      'Passport number 123456789',
      'My passport expires 2031-04-18, number 12345678.',
      'passport 2031-04-18 X1234567 8',
      'SIN 046 454 286',
      'My SIN is 046-454-286',
      'my sin is 046454286',
      'sin number 046454286',
      'NINO: 12 34 56 78',
      'her nino no. 12345678',
      'BSN 123456782',
      'social security 078051120',
      'SSN 078-05-1120',
    ]) {
      const r = classifySensitivity({ title: 'note', content: text });
      assert.equal(r.level, 'blocked', text);
      assert.deepEqual(r.categories, ['government_id'], text);
    }
  });

  it('reads cues, tags and source for blocked content too', () => {
    assert.equal(level('Travel papers', { cues: ['ssn 123-45-6789'] }), 'blocked');
    assert.equal(level('Travel papers', { tags: ['passport-number-98765432'] }), 'blocked');
    assert.equal(level('Travel papers', { source: 'passport number 98765432' }), 'blocked');
    assert.equal(level('Travel papers', { cues: ['does he have a criminal record?'] }), 'blocked');
    assert.equal(level('Travel papers', { cues: ['when does it expire?'], tags: ['travel', 'passport'], source: 'chat 2026-12-25' }), 'standard');
    // Malformed fields are ignored, not thrown on.
    assert.equal(level('Travel papers', { cues: 'x', tags: null, source: { a: 1 } }), 'standard');
  });
});

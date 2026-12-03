const test = require('node:test');
const assert = require('node:assert');
const { laneFromAnswers, rejudge } = require('../lib/rejudge');
const { core, todoUnless } = require('./helpers/core');
const { graphDeps, letterAnswers, letter } = require('./helpers/graph-deps');
const { fakeJev } = require('./helpers/fakes');
const { loadSettings } = require('../lib/rules');

const flagsOff = { mentionsEnslaved: false, needsContextLine: false, datedWords: [] };

test('laneFromAnswers follows the lane table with whatever thresholds it is given', () => {
  const s = loadSettings();
  assert.strictEqual(laneFromAnswers({ jev: letterAnswers({ language: 0.3 }).answers, flags: flagsOff }, s).lane, 'ask');
  assert.strictEqual(laneFromAnswers({ jev: letterAnswers({ language: 0.3 }).answers, flags: flagsOff }, { ...s, outAsk: 0.35 }).lane, 'pick');
  assert.strictEqual(laneFromAnswers({ jev: letterAnswers({ sexual: 0.8 }).answers, flags: flagsOff, quotes: { sexual: ['…'] } }, s).lane, 'reject');
  assert.strictEqual(laneFromAnswers({ jev: null, flags: flagsOff }, s).lane, 'ask');
  assert.strictEqual(laneFromAnswers({ jev: letterAnswers().answers, flags: { ...flagsOff, mentionsEnslaved: true } }, s).lane, 'ask');
});

test('a rule can have its own lines: askOnly never rejects alone, outAskFor moves its ask line', () => {
  const s = { ...loadSettings(), askOnly: ['attack'], outAskFor: { contempt_people: 0.20 }, rejectNeedsQuote: false };
  const lane = over => laneFromAnswers({ jev: letterAnswers(over).answers, flags: flagsOff }, s);
  assert.strictEqual(lane({ attack: 0.9 }).lane, 'ask');
  assert.deepStrictEqual(lane({ attack: 0.9, sexual: 0.75 }).reasons, ['sexual 0.75']);
  assert.strictEqual(lane({ attack: 0.9, sexual: 0.75 }).lane, 'reject');
  assert.strictEqual(lane({ contempt_people: 0.15 }).lane, 'pick');
  assert.strictEqual(lane({ contempt_people: 0.25 }).lane, 'ask');
  assert.strictEqual(lane({ contempt_people: 0.75 }).lane, 'reject');
  assert.strictEqual(lane({ marriage: 0.15 }).lane, 'ask');   // the other rules keep outAsk
});

test('outRejectFor gives a rule its own reject line (not_a_letter rejects at 0.25)', () => {
  const s = { ...loadSettings(), outRejectFor: { not_a_letter: 0.25 }, rejectNeedsQuote: true };
  const lane = (over, quotes) => laneFromAnswers({ jev: letterAnswers(over).answers, flags: flagsOff, quotes }, s);
  assert.strictEqual(lane({ not_a_letter: 0.24 }, { not_a_letter: ['…'] }).lane, 'ask');
  assert.strictEqual(lane({ not_a_letter: 0.25 }, { not_a_letter: ['…'] }).lane, 'reject');
  assert.strictEqual(lane({ not_a_letter: 0.30 }).lane, 'ask');                       // still needs a quote
  assert.strictEqual(lane({ marriage: 0.30 }, { marriage: ['…'] }).lane, 'ask');      // the other rules keep outReject
  assert.strictEqual(laneFromAnswers({ jev: letterAnswers({ not_a_letter: 0.9 }).answers, flags: flagsOff, quotes: { not_a_letter: ['…'] } },
    { ...s, askOnly: ['not_a_letter'] }).lane, 'ask');                                // askOnly still wins
});

test('a re-sort rejects letters that fail a people rule added since the trial ran', () => {
  const d = graphDeps({ jev: fakeJev(() => letterAnswers()) });
  d.out.append('trials/t9/decisions.jsonl', { threadId: 'trial:t9:letter:cand_1', id: 'cand_1', lane: 'pick', agentLane: 'pick', jev: letterAnswers().answers, flags: flagsOff, gate: { missing: [] }, quotes: {} });
  d.out.append('trials/t9/decisions.jsonl', { threadId: 'trial:t9:letter:cand_2', id: 'cand_2', lane: 'pick', agentLane: 'pick', jev: letterAnswers().answers, flags: flagsOff, gate: { missing: [] }, quotes: {} });
  d.out.append('writers.jsonl', { key: 'seneca', ruling: 'out', by: 'human' });
  const r = rejudge({ fromTrialId: 't9', toTrialId: 't10', settings: loadSettings(), codeRulesNow: id => (id === 'cand_1' ? ['writer-out'] : []) });
  assert.deepStrictEqual(r.map(x => [x.agentLane, x.reasons[0] ?? null]), [['reject', 'code rule: writer-out'], ['pick', null]]);
});

test('checkPublishFor gives a check its own publish line (easy_to_follow passes at 0.60)', () => {
  const s = { ...loadSettings(), checkPublish: 0.85, checkPublishFor: { easy_to_follow: 0.60 } };
  const lane = over => laneFromAnswers({ jev: letterAnswers(over).answers, flags: flagsOff }, s);
  assert.strictEqual(lane({ easy_to_follow: 0.70 }).lane, 'pick');
  assert.strictEqual(lane({ easy_to_follow: 0.55 }).lane, 'ask');
  assert.match(lane({ easy_to_follow: 0.55 }).reasons[0], /^easy_to_follow 0.55/);
  assert.strictEqual(lane({ easy_to_follow: 0.70, sincere: 0.80 }).lane, 'ask');      // the other checks keep checkPublish
  assert.match(lane({ easy_to_follow: 0.70, sincere: 0.80 }).reasons[0], /^sincere/);
  assert.throws(() => loadSettings({ checkPublishFor: { attack: 0.5 } }), /not a letter check/);
});

test('with rejectNeedsQuote, a rule with no quote from the reader asks instead of rejecting', () => {
  const s = { ...loadSettings(), askOnly: [], rejectNeedsQuote: true };
  const jev = letterAnswers({ animal_cruelty: 0.87 }).answers;
  assert.strictEqual(laneFromAnswers({ jev, flags: flagsOff }, s).lane, 'ask');
  assert.strictEqual(laneFromAnswers({ jev, flags: flagsOff, quotes: { animal_cruelty: ['he beat the dog'] } }, s).lane, 'reject');
  assert.strictEqual(laneFromAnswers({ jev, flags: flagsOff }, { ...s, rejectNeedsQuote: false }).lane, 'reject');
});

test('rejudge re-sorts a trial\'s saved answers under new thresholds, with no calls, into a new trial', () => {
  const d = graphDeps();
  const saved = [
    { threadId: 'trial:t1:letter:cand_1', id: 'cand_1', lane: 'ask', agentLane: 'ask', jev: letterAnswers({ language: 0.3 }).answers, flags: flagsOff, gate: { missing: [] }, quotes: {}, reasons: ['language 0.30'] },
    { threadId: 'trial:t1:letter:cand_2', id: 'cand_2', lane: 'ask', agentLane: 'needs-facts', jev: letterAnswers().answers, flags: flagsOff, gate: { missing: ['edition'] }, quotes: {}, reasons: [] },
    { threadId: 'trial:t1:letter:cand_3', id: 'cand_3', lane: 'ask', agentLane: 'ask', jev: null, flags: null, gate: { missing: [] }, quotes: {}, reasons: ['the agent could not read it'] }
  ];
  for (const x of saved) d.out.append('trials/t1/decisions.jsonl', x);
  const out = rejudge({ fromTrialId: 't1', toTrialId: 't2', settings: { ...d.settings, outAsk: 0.35 } });
  assert.deepStrictEqual(out.map(x => [x.id, x.agentLane]), [['cand_1', 'pick'], ['cand_2', 'needs-facts'], ['cand_3', 'ask']]);
  assert.strictEqual(d.out.readJsonl('trials/t2/decisions.jsonl').length, 3);
  assert.strictEqual(d.out.readJsonl('agent-marks.txt').length, 0);
});

// judge_letter in the core and the re-sorter must give the same lane for the same answers
const jl = core('lib/graph/judge-letter.js');
test('laneFromAnswers agrees with judge_letter in the core', todoUnless(jl, 'judge-letter.js'), async () => {
  const cases = [{}, { attack: 0.3 }, { sexual: 0.75 }, { sincere: 0.4 }, { marriage: 0.11, contempt_people: 0.2 }, { attack: 0.9 }, { attack: 0.9, sexual: 0.75 }, { contempt_people: 0.15 }, { contempt_people: 0.75 }];
  for (const over of cases) for (const enslaved of [false, true]) {
    const answers = letterAnswers(over);
    const flags = { ...flagsOff, mentionsEnslaved: enslaved };
    const d = graphDeps({ jev: fakeJev(() => answers) });
    const core = await jl.judgeLetterNode({ letter: letter(), writer: { ruling: 'fine' }, evidence: {}, flags });
    assert.strictEqual(laneFromAnswers({ jev: core.jev, flags }, d.settings).lane, core.lane, JSON.stringify({ over, enslaved }));
  }
});

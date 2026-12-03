// The JEV nodes (lib/graph/judge-writer.js, lib/graph/judge-letter.js). todo until they are typed.
const test = require('node:test');
const assert = require('node:assert');
const { core, todoUnless } = require('../helpers/core');
const { graphDeps, letterAnswers, letter } = require('../helpers/graph-deps');
const { fakeJev, jevAll } = require('../helpers/fakes');

const jw = core('lib/graph/judge-writer.js');
const jl = core('lib/graph/judge-letter.js');
const writer = { key: 'jane-doe', name: 'Jane Doe', died: 1850, titles: ['a'] };
const state = (over = {}) => ({ letter: letter(), writer: { ruling: 'fine' }, evidence: {}, flags: { mentionsEnslaved: false, needsContextLine: false, datedWords: [] }, ...over });
const lane = async (answers, over) => { graphDeps({ jev: fakeJev(() => answers) }); return jl.judgeLetterNode(state(over)); };

test('judge_writer keeps JEV\'s answer', todoUnless(jw, 'judge-writer.js'), async () => {
  graphDeps({ jev: fakeJev(jevAll('fine', 0.9)) });
  const r = await jw.judgeWriterNode({ writer, note: { claims: [], summary: '' } });
  assert.strictEqual(r.jev.choice, 'fine');
});

test('judge_writer with JEV down gives no answer, not an error', todoUnless(jw, 'judge-writer.js'), async () => {
  graphDeps({ jev: fakeJev(() => { throw new Error('down'); }) });
  assert.strictEqual((await jw.judgeWriterNode({ writer, note: {} })).jev, null);
});

test('lane 1: no usable answer asks the reviewer', todoUnless(jl, 'judge-letter.js'), async () => {
  const missing = letterAnswers(); delete missing.answers.q_marriage;
  assert.strictEqual((await lane(missing)).lane, 'ask');
  graphDeps({ jev: fakeJev(() => { throw new Error('down'); }) });
  const r = await jl.judgeLetterNode(state());
  assert.strictEqual(r.lane, 'ask');
  assert.match(r.reasons.join(' '), /JEV gave no usable answer/);
  assert.match(r.trace.join(' '), /down/);   // the error shows in the trace
});

test('lane 2: an out rule at or over outReject rejects, with the rule and quote', todoUnless(jl, 'judge-letter.js'), async () => {
  const r = await lane(letterAnswers({ sexual: 0.71 }), { evidence: { sexual: { quotes: ['a quote here'], against: [] } } });
  assert.strictEqual(r.lane, 'reject');
  assert.match(r.reasons[0], /^sexual 0\.71: "a quote here"/);
});

test('lane 3: a small chance of an out rule asks the reviewer', todoUnless(jl, 'judge-letter.js'), async () => {
  assert.strictEqual((await lane(letterAnswers({ sexual: 0.11 }))).lane, 'ask');
  assert.strictEqual((await lane(letterAnswers({ graphic_violence: 0.10 }))).lane, 'ask');
  assert.strictEqual((await lane(letterAnswers({ graphic_violence: 0.09 }))).lane, 'pick');
});

test('lane 4: a letter that mentions enslaved people asks the reviewer', todoUnless(jl, 'judge-letter.js'), async () => {
  assert.strictEqual((await lane(letterAnswers(), { flags: { mentionsEnslaved: true, needsContextLine: true, datedWords: [] } })).lane, 'ask');
});

test('lane 5: a weak letter check asks the reviewer (checkReject is off)', todoUnless(jl, 'judge-letter.js'), async () => {
  assert.strictEqual((await lane(letterAnswers({ sincere: 0.59 }))).lane, 'ask');
  assert.strictEqual((await lane(letterAnswers({ sincere: 0.01 }))).lane, 'ask');
  graphDeps({ jev: fakeJev(() => letterAnswers({ sincere: 0.05 })), settings: { checkReject: 0.10 } });
  assert.strictEqual((await jl.judgeLetterNode(state())).lane, 'reject');
});

test('lane 6: everything clear is a pick', todoUnless(jl, 'judge-letter.js'), async () => {
  const r = await lane(letterAnswers());
  assert.strictEqual(r.lane, 'pick');
  assert.strictEqual(Object.keys(r.jev).length, 16);
});

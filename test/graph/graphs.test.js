// The two graphs end to end (states, nodes, routers, ask nodes, wiring). todo until they are typed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Command } = require('@langchain/langgraph');
const { core, todoUnless } = require('../helpers/core');
const { graphDeps, letterAnswers, letter, readReply } = require('../helpers/graph-deps');
const { fakeModel, fakeJev, jevAll } = require('../helpers/fakes');
const { makeCheckpointer } = require('../../lib/checkpointer');

const wg = core('lib/graph/writer-graph.js');
const lg = core('lib/graph/letter-graph.js');
const cfg = id => ({ configurable: { thread_id: id } });
const writer = { key: 'jane-doe', name: 'Jane Doe', died: 1850, letterIds: ['cand_1'], titles: ['Jane Doe to John Doe, 1820'] };
const report = { tool_calls: [{ name: 'report_research', id: 'w1', type: 'tool_call', args: { summary: 'A writer.', claims: [] } }] };

test('writer graph: a sure writer is saved without the reviewer', todoUnless(wg, 'writer-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([report]), jev: fakeJev(jevAll('fine', 0.95)) });
  const g = wg.buildWriterGraph(makeCheckpointer(':memory:'));
  const s = await g.invoke({ writer }, cfg('writer:jane-doe'));
  assert.strictEqual(s.__interrupt__, undefined);
  assert.strictEqual(s.ruling.by, 'agent');
  assert.strictEqual(d.out.readJsonl('writers.jsonl').length, 1);
});

test('writer graph: an unsure writer waits for the reviewer, then their ruling is saved', todoUnless(wg, 'writer-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([report]), jev: fakeJev(jevAll('complicated', 0.6)) });
  const g = wg.buildWriterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ writer }, cfg('writer:jane-doe'));
  assert.strictEqual(paused.__interrupt__[0].value.kind, 'writer');
  assert.strictEqual(paused.__interrupt__[0].value.card.name, 'Jane Doe');
  const done = await g.invoke(new Command({ resume: { ruling: 'fine', reason: 'a kind schoolteacher' } }), cfg('writer:jane-doe'));
  assert.deepStrictEqual([done.ruling.by, done.ruling.ruling, done.ruling.reason], ['human', 'fine', 'a kind schoolteacher']);
  assert.strictEqual(d.out.readJsonl('writers.jsonl').length, 1);
});

test('letter graph: a clean letter is a pick with no question', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers()) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const s = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.strictEqual(s.__interrupt__, undefined);
  assert.strictEqual(s.decision.lane, 'pick');
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 0);
});

test("letter graph: near a line, it asks the reviewer, and the reviewer's reject is theirs", todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers({ attack: 0.3 })) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  const card = paused.__interrupt__[0].value;
  assert.strictEqual(card.kind, 'letter');
  assert.strictEqual(card.card.rules.find(r => r.id === 'attack').pYes, 0.3);
  await g.invoke(new Command({ resume: { action: 'reject', reason: 'too sharp' } }), cfg('letter:cand_1'));
  assert.match(d.out.readLines('agent-marks.txt')[0], /^r  cand_1 .*reason: human: too sharp$/);
});

test('letter graph: a context line goes to the reviewer even on a pick', todoUnless(lg, 'letter-graph.js'), async () => {
  graphDeps({ model: fakeModel([readReply({ needsContextLine: true, datedWords: ['negro'] }), { content: 'A plain fact.' }]), jev: fakeJev(body => (body.questions.q_context ? { answers: { q_context: { noul: 0.9 } } } : letterAnswers())) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.strictEqual(paused.__interrupt__[0].value.card.contextLine.text, 'A plain fact.');
  const done = await g.invoke(new Command({ resume: { action: 'approve', contextLine: 'A plainer fact.' } }), cfg('letter:cand_1'));
  assert.strictEqual(done.decision.mark, 'a');
});

test('letter graph: a writer ruled out rejects without reading', todoUnless(lg, 'letter-graph.js'), async () => {
  const model = fakeModel([new Error('the model must not be called')]);
  graphDeps({ model });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const s = await g.invoke({ letter: letter(), writer: { ruling: 'out' } }, cfg('letter:cand_1'));
  assert.strictEqual(s.decision.lane, 'reject');
  assert.strictEqual(model.calls.length, 0);
});

test('letter graph: an unreadable letter is retried twice, then goes to the reviewer', todoUnless(lg, 'letter-graph.js'), async () => {
  const model = fakeModel([{ content: 'no tool call' }]);
  graphDeps({ model });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.strictEqual(model.calls.length, 3);
  assert.strictEqual(paused.__interrupt__[0].value.card.couldNotRead, true);
});

test('letter graph: a skip (trial) records no mark', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers({ attack: 0.3 })) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('t'));
  const done = await g.invoke(new Command({ resume: { action: 'skip' } }), cfg('t'));
  assert.deepStrictEqual([done.decision.lane, done.decision.mark], ['ask', null]);
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 0);
});

test('a paused thread survives a restart (SQLite)', todoUnless(lg, 'letter-graph.js'), async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-cp-')), 'checkpoints.sqlite');
  graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers({ attack: 0.3 })) });
  await lg.buildLetterGraph(makeCheckpointer(file)).invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  const again = lg.buildLetterGraph(makeCheckpointer(file));            // a new server, same file
  const done = await again.invoke(new Command({ resume: { action: 'hold' } }), cfg('letter:cand_1'));
  assert.strictEqual(done.decision.mark, 'h');
});

// Nov 3: settings moved after the full queue ran; a waiting letter is re-sorted from its saved answers (no re-read)
test('letter graph: a re-sort under new settings records the agent lane, with new reasons and no mark', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers({ not_a_letter: 0.12 })), settings: { outAskFor: { not_a_letter: 0.1 } } });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.match(paused.__interrupt__[0].value.card.reasons[0], /^not_a_letter 0\.12/);
  d.settings = require('../../lib/rules').loadSettings({ outAskFor: { not_a_letter: 0.2 } });
  const done = await g.invoke(new Command({ resume: { action: 'resort' } }), cfg('letter:cand_1'));
  assert.strictEqual(done.__interrupt__, undefined);
  assert.deepStrictEqual([done.decision.lane, done.decision.by, done.decision.human], ['pick', 'agent', null]);
  assert.deepStrictEqual(done.decision.reasons, []);
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 0);
});

test('letter graph: a re-sorted pick that needs a context line asks again, with only the context line left', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply({ needsContextLine: true, datedWords: ['thou'] }), { content: 'A plain fact.' }]),
    jev: fakeJev(body => (body.questions.q_context ? { answers: { q_context: { noul: 0.9 } } } : letterAnswers({ attack: 0.11 }))), settings: { outAskFor: { attack: 0.1 } } });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  d.settings = require('../../lib/rules').loadSettings({ outAskFor: { attack: 0.2 } });
  const again = await g.invoke(new Command({ resume: { action: 'resort' } }), cfg('letter:cand_1'));
  const card = again.__interrupt__[0].value.card;
  assert.deepStrictEqual([card.lane, card.reasons], ['pick', []]);
  assert.strictEqual(card.contextLine.text, 'A plain fact.');
  const done = await g.invoke(new Command({ resume: { action: 'approve' } }), cfg('letter:cand_1'));
  assert.deepStrictEqual([done.decision.lane, done.decision.by], ['approved', 'human']);
});

test('letter graph: a re-sort can carry fresh answers for a reworded question; they replace the saved ones', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply()]), jev: fakeJev(() => letterAnswers({ hard_scene: 0.85 })) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.match(paused.__interrupt__[0].value.card.reasons[0], /^hard_scene 0\.85/);
  const done = await g.invoke(new Command({ resume: { action: 'resort', jev: { q_hard_scene: { noul: 0.04 } } } }), cfg('letter:cand_1'));
  assert.deepStrictEqual([done.decision.lane, done.decision.jev.q_hard_scene.noul, done.decision.jev.q_sexual.noul], ['pick', 0.04, 0.02]);
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 0);
});

test('letter graph: old titles and coins need no context line, so a clean pick is recorded without the reviewer (Nov 3)', todoUnless(lg, 'letter-graph.js'), async () => {
  const d = graphDeps({ model: fakeModel([readReply({ needsContextLine: true, datedWords: ['ducats'] })]),
    jev: fakeJev(body => (body.questions.q_context_need ? { answers: { q_context_need: { noul: 0.04 } } } : letterAnswers())) });
  const g = lg.buildLetterGraph(makeCheckpointer(':memory:'));
  const s = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  assert.strictEqual(s.__interrupt__, undefined);
  assert.deepStrictEqual([s.decision.lane, s.decision.contextLine, s.decision.flags.needsContextLine], ['pick', null, false]);
  assert.strictEqual(d.out.readJsonl('context-lines.jsonl').length, 0);
});

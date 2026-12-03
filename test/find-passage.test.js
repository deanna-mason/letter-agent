// find_passage (Nov 3): a second look for flagged rules with no passage, so the reviewer can see where the problem is.
const test = require('node:test');
const assert = require('node:assert');
const { Command } = require('@langchain/langgraph');
const { graphDeps, letterAnswers, letter, readReply } = require('./helpers/graph-deps');
const { fakeModel, fakeJev } = require('./helpers/fakes');
const { findPassageNode } = require('../lib/nodes/find-passage');
const { passagesWanted } = require('../lib/judge-helpers');
const { routeLetter } = require('../lib/graph/routing');
const { buildLetterGraph } = require('../lib/graph/letter-graph');
const { makeCheckpointer } = require('../lib/checkpointer');
const { ModelDownError } = require('../lib/model-down');
const { loadSettings } = require('../lib/rules');

const cfg = id => ({ configurable: { thread_id: id } });
const passages = list => ({ tool_calls: [{ name: 'report_passages', id: 'p1', type: 'tool_call', args: { passages: list } }] });
const flagged = (over, evidence = {}) => ({ lane: 'ask', letter: letter(), jev: letterAnswers(over).answers, evidence });

test('passagesWanted: flagged out rules and warnings with no quote, only on the way to the reviewer, only once', () => {
  const s = loadSettings();
  assert.deepStrictEqual(passagesWanted(flagged({ put_down: 0.91, hard_scene: 0.5 }), s), ['put_down', 'hard_scene']);
  assert.deepStrictEqual(passagesWanted(flagged({ put_down: 0.91 }, { put_down: { quotes: ['the dog eating cake'] } }), s), []);
  assert.deepStrictEqual(passagesWanted({ ...flagged({ put_down: 0.91 }), lane: 'reject' }, s), []);
  assert.deepStrictEqual(passagesWanted({ ...flagged({ put_down: 0.91 }), passageLooked: true }, s), []);
  assert.deepStrictEqual(passagesWanted(flagged({ put_down: 0.05 }), s), []);   // under the ask line: not flagged
});

test('routeLetter: a flagged rule with no passage gets a second look first, then goes on', () => {
  graphDeps();
  assert.strictEqual(routeLetter(flagged({ put_down: 0.91 })), 'find_passage');
  assert.strictEqual(routeLetter({ ...flagged({ put_down: 0.91 }), passageLooked: true }), 'ask_letter');
  assert.strictEqual(routeLetter({ ...flagged({ put_down: 0.91 }), passageLooked: true, flags: { needsContextLine: true } }), 'write_context_line');
  assert.strictEqual(routeLetter({ ...flagged({ put_down: 0.91 }), lane: 'reject' }), 'record');
});

test('find_passage keeps only quotes really in the letter, and marks a rule with none as noPassage', async () => {
  graphDeps({ model: fakeModel([passages([
    { rule: 'put_down', quotes: ['We laughed at the dog eating cake', 'a line that is not in the letter'], note: 'a joke at the table' },
    { rule: 'hard_scene', quotes: [], note: 'nothing like that' },
    { rule: 'sexual', quotes: ['the bread rose today'] }   // not asked for: ignored
  ])]) });
  const r = await findPassageNode(flagged({ put_down: 0.91, hard_scene: 0.5 }));
  assert.strictEqual(r.passageLooked, true);
  assert.deepStrictEqual(r.evidence.put_down.quotes, ['We laughed at the dog eating cake']);
  assert.strictEqual(r.evidence.put_down.secondLook, true);
  assert.strictEqual(r.evidence.put_down.noPassage, false);
  assert.strictEqual(r.evidence.put_down.note, 'a joke at the table');
  assert.strictEqual(r.evidence.hard_scene.noPassage, true);
  assert.strictEqual(r.evidence.sexual, undefined);
});

test('find_passage that fails sends the letter on with the rules marked noPassage; the model server down throws', async () => {
  graphDeps({ model: fakeModel([new Error('no report from the model')]) });
  const r = await findPassageNode(flagged({ put_down: 0.91 }, { real_person: { quotes: ['the bread rose today'], against: [] } }));
  assert.strictEqual(r.evidence.put_down.noPassage, true);
  assert.deepStrictEqual(r.evidence.real_person.quotes, ['the bread rose today']);   // the first read's evidence is kept
  graphDeps({ model: fakeModel([new Error('connect ECONNREFUSED 127.0.0.1:4000')]) });
  await assert.rejects(findPassageNode(flagged({ put_down: 0.91 })), ModelDownError);
});

test('letter graph: the passage found on a second look is marked on the reviewer\'s card', async () => {
  graphDeps({
    model: fakeModel([readReply(), passages([{ rule: 'put_down', quotes: ['We laughed at the dog eating cake'], note: 'a joke' }])]),
    jev: fakeJev(() => letterAnswers({ put_down: 0.91 }))
  });
  const g = buildLetterGraph(makeCheckpointer(':memory:'));
  const paused = await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  const card = paused.__interrupt__[0].value.card;
  const rule = card.rules.find(r => r.id === 'put_down');
  assert.deepStrictEqual([rule.quote, rule.secondLook, rule.noPassage], ['We laughed at the dog eating cake', true, false]);
  assert.ok(card.highlights.some(h => h.ruleId === 'put_down' && h.quote === 'We laughed at the dog eating cake'));
  await g.invoke(new Command({ resume: { action: 'reject', reason: 'the joke' } }), cfg('letter:cand_1'));
});

test('review fix: record keeps second-look quotes apart, so a re-sort gives the same lane as the live graph', async () => {
  const { laneFromAnswers } = require('../lib/rejudge');
  const d = graphDeps({
    model: fakeModel([readReply(), passages([{ rule: 'put_down', quotes: ['We laughed at the dog eating cake'] }])]),
    jev: fakeJev(() => letterAnswers({ put_down: 0.91 }))   // over the reject line, but no first-read quote: asks
  });
  const g = buildLetterGraph(makeCheckpointer(':memory:'));
  await g.invoke({ letter: letter(), writer: { ruling: 'fine' } }, cfg('letter:cand_1'));
  await g.invoke(new Command({ resume: { action: 'skip' } }), cfg('letter:cand_1'));
  const saved = d.out.readJsonl('decisions.jsonl').at(-1);
  assert.strictEqual(saved.agentLane, 'ask');
  assert.deepStrictEqual(saved.quotes.put_down, []);
  assert.deepStrictEqual(saved.secondLookQuotes.put_down, ['We laughed at the dog eating cake']);
  assert.strictEqual(laneFromAnswers(saved, d.settings).lane, 'ask');
});

test('review fix: a hard-scene warning gets the passage found on a second look', async () => {
  graphDeps({ model: fakeModel([passages([{ rule: 'hard_scene', quotes: ['We laughed at the dog eating cake'] }])]) });
  const state = { ...flagged({ hard_scene: 0.5 }), warnings: [{ id: 'hard_scene', p: 0.5, quote: null, text: 'A serious topic' }] };
  const r = await findPassageNode(state);
  assert.strictEqual(r.warnings[0].quote, 'We laughed at the dog eating cake');
});

test('review fix: settings refuse a reject line under its ask line, or a check line over checkPublish', () => {
  assert.throws(() => loadSettings({ outRejectFor: { not_a_letter: 0.05 } }), /under its ask line/);
  assert.throws(() => loadSettings({ checkPublishFor: { easy_to_follow: 0.95 } }), /must not be over checkPublish/);
  assert.doesNotThrow(() => loadSettings());
});

const test = require('node:test');
const assert = require('node:assert');
const { Annotation, StateGraph, START, END, interrupt } = require('@langchain/langgraph');
const { makeCheckpointer } = require('../lib/checkpointer');
const { makeRegistry } = require('../lib/registry');
const { makeRuns, StaleError, BusyError } = require('../lib/runs');
const { graphDeps, letter } = require('./helpers/graph-deps');

// Small stand-in graphs with real LangGraph behavior, so the runner is tested without the real core.
// "ask" letters stop at an interrupt; everything else finishes with a decision.
const S = Annotation.Root({ letter: Annotation(), writer: Annotation(), human: Annotation(), decision: Annotation(), ruling: Annotation() });
function fakeLetterGraph(cp, calls) {
  const g = new StateGraph(S);
  g.addNode('decide', async s => { calls.push(s.letter.id); return {}; });
  g.addNode('ask', async () => ({ human: interrupt({ kind: 'letter', card: { id: 'x' } }) }));
  g.addNode('record', async s => ({ decision: { lane: s.human ? 'ask' : 'pick', mark: s.human?.action === 'reject' ? 'r' : null } }));
  g.addEdge(START, 'decide');
  g.addConditionalEdges('decide', s => (s.letter.id.endsWith('ask') ? 'ask' : 'record'), ['ask', 'record']);
  g.addEdge('ask', 'record');
  g.addEdge('record', END);
  return g.compile({ checkpointer: cp });
}
function fakeWriterGraph(cp) {
  const g = new StateGraph(S);
  g.addNode('save', async s => {
    const ruling = { key: s.writer.key, ruling: 'fine', by: 'agent' };
    require('../lib/deps').getDeps().out.append('writers.jsonl', ruling);
    return { ruling };
  });
  g.addEdge(START, 'save');
  g.addEdge('save', END);
  return g.compile({ checkpointer: cp });
}

function setup(letters, { rulings = true } = {}) {
  const d = graphDeps();
  if (rulings) for (const k of new Set(letters.map(l => l.author.key))) d.out.append('writers.jsonl', { key: k, ruling: 'fine', by: 'agent' });
  const cp = makeCheckpointer(':memory:');
  const calls = [];
  const registry = makeRegistry(':memory:');
  const graphs = { writerGraph: fakeWriterGraph(cp), letterGraph: fakeLetterGraph(cp, calls) };
  const runs = makeRuns({ ...graphs, registry, letters });
  return { runs, calls, d, registry, cp, graphs };
}

test('a letter run starts one thread per waiting letter and finishes', async () => {
  const letters = [letter({ id: 'cand_a' }), letter({ id: 'cand_b' }), letter({ id: 'cand_c', status: 'approved' })];
  const { runs, calls } = setup(letters);
  const { runId, done } = runs.startRun({ kind: 'letters' });
  await done;
  assert.deepStrictEqual(calls.sort(), ['cand_a', 'cand_b']);
  const p = runs.getRun(runId);
  assert.deepStrictEqual([p.total, p.done, p.waiting, p.error], [2, 2, 0, 0]);
  assert.deepStrictEqual(p.byLane, { pick: 2 });
});

test('starting the same batch twice starts no second thread', async () => {
  const letters = [letter({ id: 'cand_a' })];
  const { runs, calls } = setup(letters);
  await runs.startRun({ kind: 'letters' }).done;
  const second = runs.startRun({ kind: 'letters' });
  await second.done;
  assert.deepStrictEqual(calls, ['cand_a']);
  assert.strictEqual(runs.getRun(second.runId).total, 0);
});

test('a letter whose writer has no ruling waits for the writer', async () => {
  const { runs, calls } = setup([letter({ id: 'cand_a' })], { rulings: false });
  const { runId, done } = runs.startRun({ kind: 'letters' });
  await done;
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(runs.getRun(runId).waitingWriter, 1);
});

test('a writer run rules each writer once; excluded writers are ruled out without research', async () => {
  const letters = [letter({ id: 'cand_a' }), letter({ id: 'cand_b', author: { key: 'edmund-crale', name: 'Edmund Crale', died: 1859 } })];
  const { runs, d } = setup(letters, { rulings: false });
  d.excluded = ['Edmund Crale'];
  await runs.startRun({ kind: 'writers' }).done;
  const lines = d.out.readJsonl('writers.jsonl');
  assert.deepStrictEqual(lines.map(l => [l.key, l.ruling, l.by]).sort(), [['edmund-crale', 'out', 'rule'], ['jane-doe', 'fine', 'agent']]);
  await runs.startRun({ kind: 'writers' }).done;
  assert.strictEqual(d.out.readJsonl('writers.jsonl').length, 2);
});

test('a waiting thread is in the queue; resume answers it once', async () => {
  const { runs } = setup([letter({ id: 'cand_ask' })]);
  await runs.startRun({ kind: 'letters' }).done;
  const [w] = runs.queue();
  assert.strictEqual(w.threadId, 'letter:cand_ask');
  assert.strictEqual(w.interruptKind, 'letter');
  const r = await runs.resume(w.threadId, { interruptId: w.interruptId, answer: { action: 'reject' } });
  assert.strictEqual(r.status, 'done');
  await assert.rejects(runs.resume(w.threadId, { interruptId: w.interruptId, answer: { action: 'reject' } }), StaleError);
  assert.strictEqual(runs.queue().length, 0);
});

test('a resume with the wrong interrupt id is refused and nothing changes', async () => {
  const { runs } = setup([letter({ id: 'cand_ask' })]);
  await runs.startRun({ kind: 'letters' }).done;
  await assert.rejects(runs.resume('letter:cand_ask', { interruptId: 'old', answer: { action: 'reject' } }), StaleError);
  assert.strictEqual(runs.queue().length, 1);
});

test('two resumes at once: the second is refused while the first runs', async () => {
  const { runs } = setup([letter({ id: 'cand_ask' })]);
  await runs.startRun({ kind: 'letters' }).done;
  const [w] = runs.queue();
  const a = runs.resume(w.threadId, { interruptId: w.interruptId, answer: { action: 'hold' } });
  await assert.rejects(runs.resume(w.threadId, { interruptId: w.interruptId, answer: { action: 'hold' } }), e => e instanceof StaleError || e instanceof BusyError);
  await a;
});

test('trial mode answers every letter question with skip and uses its own thread ids', async () => {
  const letters = [letter({ id: 'cand_ask', status: 'rejected' }), letter({ id: 'cand_b', status: 'approved' })];
  const { runs } = setup(letters);
  const { runId, done } = runs.startRun({ kind: 'letters', mode: 'trial', trialId: 't1', ids: ['cand_ask', 'cand_b'] });
  await done;
  const p = runs.getRun(runId);
  assert.deepStrictEqual([p.done, p.waiting], [2, 0]);
  assert.strictEqual(runs.queue().length, 0);
  assert.ok(runs.threads({ runId }).every(t => t.threadId.startsWith('trial:t1:letter:')));
});

test('review fix: two overlapping batches run each thread once', async () => {
  const letters = ['a', 'b', 'c'].map(x => letter({ id: `cand_${x}` }));
  const { runs, calls } = setup(letters);
  const one = runs.startRun({ kind: 'letters' });
  const two = runs.startRun({ kind: 'letters' });
  await Promise.all([one.done, two.done]);
  assert.deepStrictEqual(calls.sort(), ['cand_a', 'cand_b', 'cand_c']);
  const a = runs.getRun(one.runId), b = runs.getRun(two.runId);
  assert.strictEqual(a.done + b.done, 3);
  assert.strictEqual(a.total + b.total, 3);
});

test('review fix: a thread cut off before its first checkpoint starts over on the next batch', async () => {
  const letters = [letter({ id: 'cand_a' })];
  const { runs, calls, registry } = setup(letters);
  registry.upsert({ threadId: 'letter:cand_a', kind: 'letter', refId: 'cand_a', status: 'running' });   // died before any checkpoint
  await runs.reconcile();
  await runs.startRun({ kind: 'letters' }).done;
  assert.deepStrictEqual(calls, ['cand_a']);
  assert.strictEqual(registry.get('letter:cand_a').status, 'done');
});

test('review fix: after a restart, a running thread that was waiting is waiting again, with its question', async () => {
  const { runs, registry } = setup([letter({ id: 'cand_ask' })]);
  await runs.startRun({ kind: 'letters' }).done;
  const { interruptId } = registry.get('letter:cand_ask');
  registry.upsert({ threadId: 'letter:cand_ask', status: 'running', interruptId: 'stale' });   // the server died mid-resume
  await runs.reconcile();
  const row = registry.get('letter:cand_ask');
  assert.deepStrictEqual([row.status, row.interruptId], ['waiting', interruptId]);
});

test('review fix: run progress survives a restart', async () => {
  const { runs, registry, cp, graphs } = setup([letter({ id: 'cand_a' })]);
  const { runId, done } = runs.startRun({ kind: 'letters' });
  await done;
  const again = makeRuns({ ...graphs, registry, letters: [] });
  assert.strictEqual(again.getRun(runId).done, 1);
});

test('review fix: resuming a thread the batch is still running is busy, not answered', async () => {
  const { runs, registry } = setup([letter({ id: 'cand_ask' })]);
  await runs.startRun({ kind: 'letters' }).done;
  const row = registry.get('letter:cand_ask');
  const first = runs.resume(row.threadId, { interruptId: row.interruptId, answer: { action: 'hold' } });
  await assert.rejects(runs.resume(row.threadId, { interruptId: row.interruptId, answer: { action: 'hold' } }), BusyError);
  await first;
});

test('review fix: the registry claims a waiting question atomically', () => {
  const r = makeRegistry(':memory:');
  r.upsert({ threadId: 't', status: 'waiting', interruptId: 'i1' });
  assert.strictEqual(r.claim('t', 'i1'), true);
  assert.strictEqual(r.claim('t', 'i1'), false);
});

test('review fix: a trial with no ids runs the marked letters; a wrong kind throws', async () => {
  const letters = [letter({ id: 'cand_w' }), letter({ id: 'cand_m', status: 'rejected' })];
  const { runs, calls } = setup(letters);
  await runs.startRun({ kind: 'letters', mode: 'trial', trialId: 't2' }).done;
  assert.deepStrictEqual(calls, ['cand_m']);
  assert.throws(() => runs.startRun({ kind: 'writer' }), /kind/);
});

test("slip threads: one question per letter, answers saved as the reviewer's reasons", async () => {
  const { makeSlipGraph } = require('../lib/slips');
  const letters = [letter({ id: 'cand_s', status: 'rejected' })];
  const d = graphDeps();
  const cp = makeCheckpointer(':memory:');
  const registry = makeRegistry(':memory:');
  const runs = makeRuns({ writerGraph: fakeWriterGraph(cp), letterGraph: fakeLetterGraph(cp, []), slipGraph: makeSlipGraph(cp), registry, letters });
  await runs.startSlips({ trialId: 't9', ids: ['cand_s'] }).done;
  const [q] = runs.queue();
  assert.deepStrictEqual([q.threadId, q.interruptKind], ['slip:t9:cand_s', 'slip']);
  await runs.resume(q.threadId, { interruptId: q.interruptId, answer: { verdict: 'breaks_rule', note: 'marriage' } });
  const saved = d.out.readJsonl('slip-judgments.jsonl');
  assert.deepStrictEqual([saved[0].id, saved[0].verdict, saved[0].note, saved[0].trialId], ['cand_s', 'breaks_rule', 'marriage', 't9']);
});

test('review fix: a pick judged before the hard-scene question runs again on the next batch, in a new thread', async () => {
  const letters = [letter({ id: 'cand_a' }), letter({ id: 'cand_b' })];
  const { runs, calls, d, registry } = setup(letters);
  await runs.startRun({ kind: 'letters' }).done;
  assert.deepStrictEqual(calls.sort(), ['cand_a', 'cand_b']);
  // cand_a's decision is from before the question; cand_b's has it
  d.out.append('decisions.jsonl', { threadId: 'letter:cand_a', id: 'cand_a', lane: 'pick', mark: null, by: 'agent', jev: { q_sincere: { noul: 0.9 } } });
  d.out.append('decisions.jsonl', { threadId: 'letter:cand_b', id: 'cand_b', lane: 'pick', mark: null, by: 'agent', jev: { q_hard_scene: { noul: 0.02 } } });
  calls.length = 0;
  await runs.startRun({ kind: 'letters' }).done;
  assert.deepStrictEqual(calls, ['cand_a']);
  assert.ok(registry.get(`letter:cand_a:r${d.rules.version}`));
  // and only once: the new thread is done now
  calls.length = 0;
  await runs.startRun({ kind: 'letters' }).done;
  assert.deepStrictEqual(calls, []);
});

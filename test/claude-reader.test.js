// The nodes on Claude. The earlier model server read only the first 48,000 characters of a long letter; Claude reads it whole,
// so a letter offensive only near its end is caught. And claude -p failing in the middle of a batch stops the
// batch the way a model-server outage did, with no decision written for the letters it could not read.
const test = require('node:test');
const assert = require('node:assert');
const { makeModel } = require('../lib/model');
const { readLetterNode } = require('../lib/nodes/read-letter');
const { findPassageNode } = require('../lib/nodes/find-passage');
const { buildLetterGraph } = require('../lib/graph/letter-graph');
const { makeCheckpointer } = require('../lib/checkpointer');
const { makeRegistry } = require('../lib/registry');
const { makeRuns } = require('../lib/runs');
const { fakeJev } = require('./helpers/fakes');
const { graphDeps, letterAnswers, letter } = require('./helpers/graph-deps');

const resultLine = result => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.01 });
const OFFENDING = 'I shall borrow your wife for the fair, since you will not miss her.';
// 9,000 words of ordinary prose, then the offending line (well past 6,000 words and past the old 48,000-character cut)
const longText = () => `Dear friend,\n${Array.from({ length: 9000 }, (_, i) => (i % 12 === 11 ? 'weather.' : 'afternoon')).join(' ')}\n${OFFENDING}\nYours ever.`;

// a fake claude -p that answers only from what it was sent: it quotes the offending line if the line reached it
function readingRun(reply) {
  const inputs = [];
  const run = async (command, argv, input) => {
    inputs.push(input);
    return { code: 0, stdout: resultLine(JSON.stringify(reply(input.includes(OFFENDING)))), stderr: '', timedOut: false };
  };
  run.inputs = inputs;
  return run;
}

test('read_letter: an offending line after 6,000 words reaches the reader and its quote is kept', async () => {
  const run = readingRun(saw => ({
    evidence: [{ rule: 'put_down', for: saw ? [OFFENDING] : [], against: [], note: saw ? 'a joke about his wife' : '' },
      { rule: 'sincere', for: ['Dear friend'], against: [], note: '' }],
    mentionsEnslaved: false, needsContextLine: false, datedWords: []
  }));
  graphDeps({ model: makeModel({ run }) });
  const l = letter({ text: longText() });
  assert.ok(l.text.split(/\s+/).length > 9000 && l.text.length > 48000);
  const r = await readLetterNode({ letter: l, tries: 0 });
  assert.strictEqual(r.readOk, true);
  assert.ok(run.inputs[0].includes(l.text), 'the whole letter is in the prompt');
  assert.deepStrictEqual(r.evidence.put_down.quotes, [OFFENDING]);
});

test('find_passage: the second look also reads the whole letter', async () => {
  const run = readingRun(saw => ({ passages: [{ rule: 'put_down', quotes: saw ? [OFFENDING] : [], note: 'his wife' }] }));
  graphDeps({ model: makeModel({ run }) });
  const l = letter({ text: longText() });
  const r = await findPassageNode({ lane: 'ask', letter: l, jev: letterAnswers({ put_down: 0.91 }).answers, evidence: {} });
  assert.ok(run.inputs[0].includes(l.text));
  assert.deepStrictEqual(r.evidence.put_down.quotes, [OFFENDING]);
  assert.strictEqual(r.evidence.put_down.noPassage, false);
});

// Review focus 3. The first letter is read and decided; then claude -p fails on every call. Three letters in a row
// fail, the batch stops, the rest never start, and only the first letter has a decision or a mark. Bad JSON is
// first taken as being about the letter (b and c wait for the reviewer); from the third letter on it is an outage.
const READ_OK = { evidence: [{ rule: 'real_person', for: ['the bread rose today'], against: [], note: '' }], mentionsEnslaved: false, needsContextLine: false, datedWords: [] };
for (const [what, failure, waiting = 0] of [
  ['exits non-zero', { code: 1, stdout: '', stderr: 'Error: rate limited' }],
  ['times out', { code: null, stdout: '', stderr: '', timedOut: true }],
  ['returns bad JSON', { code: 0, stdout: resultLine('Sorry, I am not able to do that.'), stderr: '' }, 2],
  ['prints no result line', { code: 0, stdout: '{"type":"system"', stderr: '' }]
]) {
  test(`claude -p ${what} mid-batch: the batch stops after three in a row, nothing half-written`, async () => {
    let calls = 0;
    const run = async () => {
      calls += 1;
      if (calls === 1) return { code: 0, stdout: resultLine(JSON.stringify(READ_OK)), stderr: '', timedOut: false };
      return { timedOut: false, ...failure };
    };
    const d = graphDeps({ model: makeModel({ run }), jev: fakeJev(() => letterAnswers()), settings: { llmConcurrency: 1 } });
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(x => letter({ id: `cand_${x}`, text: `${x}: the bread rose today.` }));
    d.out.append('writers.jsonl', { key: 'jane-doe', ruling: 'fine', by: 'agent' });
    const cp = makeCheckpointer(':memory:');
    const runs = makeRuns({ writerGraph: null, letterGraph: buildLetterGraph(cp), registry: makeRegistry(':memory:'), letters });
    const { runId, done } = runs.startRun({ kind: 'letters' });
    await done;
    const p = runs.getRun(runId);
    assert.deepStrictEqual([p.total, p.done, p.waiting, p.error], [7, 1, waiting, 3]);
    assert.match(p.stopped, /model server is down/);
    // nothing after the failure is decided (a letter whose own read came back garbled waits for the reviewer)
    const decided = d.out.readJsonl('decisions.jsonl').map(x => x.id);
    assert.deepStrictEqual(decided, ['cand_a']);
    assert.ok(!d.out.readLines('agent-marks.txt').some(x => /cand_[bcde]/.test(x)));
  });
}

// A letter Claude always refuses goes to the reviewer: its own retries never add up to "the model is down".
test('a letter Claude always refuses ends with the reviewer, not in error', async () => {
  const run = async () => ({ code: 0, stdout: resultLine('I cannot help with that.'), stderr: '', timedOut: false });
  const d = graphDeps({ model: makeModel({ run }), jev: fakeJev(() => letterAnswers()), settings: { llmConcurrency: 1 } });
  d.out.append('writers.jsonl', { key: 'jane-doe', ruling: 'fine', by: 'agent' });
  const registry = makeRegistry(':memory:');
  const runs = makeRuns({ writerGraph: null, letterGraph: buildLetterGraph(makeCheckpointer(':memory:')), registry, letters: [letter({ id: 'cand_x' })] });
  const { runId, done } = runs.startRun({ kind: 'letters' });
  await done;
  const p = runs.getRun(runId);
  assert.deepStrictEqual([p.error, p.waiting, p.stopped], [0, 1, undefined]);
});

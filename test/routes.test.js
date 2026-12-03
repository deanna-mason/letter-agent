const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../lib/app');
const { StaleError } = require('../lib/runs');
const { graphDeps, letter } = require('./helpers/graph-deps');

function fakeRuns() {
  const resumed = [];
  return {
    resumed,
    startRun: ({ kind }) => ({ runId: `run-${kind}`, done: Promise.resolve() }),
    getRun: id => (id === 'run-letters' ? { runId: id, total: 3, done: 1, waiting: 1, error: 0, byLane: { pick: 1 } } : null),
    queue: () => [{ threadId: 'letter:cand_1', kind: 'letter', refId: 'cand_1', interruptId: 'i1', interruptKind: 'letter', updatedAt: 't' }],
    getThread: async threadId => (threadId === 'letter:cand_1'
      ? { row: { threadId, kind: 'letter', status: 'waiting', traceRunId: null }, values: { lane: 'ask' }, interrupt: { id: 'i1', kind: 'letter', card: { id: 'cand_1', title: 'T' } } }
      : null),
    resume: async (threadId, { interruptId, answer }) => {
      if (interruptId !== 'i1' || resumed.length) throw new StaleError('Already answered.');
      resumed.push(answer);
      return { threadId, status: 'done', lane: 'ask' };
    }
  };
}

async function serve(parts) {
  const server = createApp(parts).listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://localhost:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { call, close: () => server.close() };
}

test('runs: start, progress, and a bad kind', async () => {
  graphDeps();
  const { call, close } = await serve({ runs: fakeRuns(), letters: [] });
  try {
    assert.deepStrictEqual(await call('POST', '/api/runs', { kind: 'letters', limit: 5 }), { status: 202, body: { runId: 'run-letters' } });
    assert.strictEqual((await call('GET', '/api/runs/run-letters')).body.total, 3);
    assert.strictEqual((await call('GET', '/api/runs/nope')).status, 404);
    assert.strictEqual((await call('POST', '/api/runs', { kind: 'everything' })).status, 400);
  } finally { close(); }
});

test('queue and one thread with its card', async () => {
  graphDeps();
  const { call, close } = await serve({ runs: fakeRuns(), letters: [] });
  try {
    const q = await call('GET', '/api/queue');
    assert.strictEqual(q.body[0].card.title, 'T');
    const t = await call('GET', '/api/threads/letter:cand_1');
    assert.strictEqual(t.body.interrupt.id, 'i1');
    assert.strictEqual(t.body.card.id, 'cand_1');
    assert.strictEqual((await call('GET', '/api/threads/letter:nope')).status, 404);
  } finally { close(); }
});

test("resume: the reviewer's answer goes through once; the second gets a 409", async () => {
  graphDeps();
  const runs = fakeRuns();
  const { call, close } = await serve({ runs, letters: [] });
  try {
    const first = await call('POST', '/api/threads/letter:cand_1/resume', { interruptId: 'i1', answer: { action: 'approve', reason: 'lovely' } });
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(runs.resumed[0], { action: 'approve', reason: 'lovely' });
    const second = await call('POST', '/api/threads/letter:cand_1/resume', { interruptId: 'i1', answer: { action: 'approve' } });
    assert.deepStrictEqual(second, { status: 409, body: { error: 'Already answered.' } });
  } finally { close(); }
});

test('resume: an answer that is not one of the choices is a 400', async () => {
  graphDeps();
  const { call, close } = await serve({ runs: fakeRuns(), letters: [] });
  try {
    assert.strictEqual((await call('POST', '/api/threads/letter:cand_1/resume', { interruptId: 'i1', answer: { action: 'publish' } })).status, 400);
    assert.strictEqual((await call('POST', '/api/threads/letter:cand_1/resume', { interruptId: 'i1', answer: { action: 'skip' } })).status, 400);
    assert.strictEqual((await call('POST', '/api/threads/writer:x/resume', { interruptId: 'i1', answer: { ruling: 'maybe' } })).status, 400);
    assert.strictEqual((await call('POST', '/api/threads/letter:cand_1/resume', { answer: { action: 'hold' } })).status, 400);
  } finally { close(); }
});

test('decided and bench read the output files; pick writes proposals', async () => {
  const d = graphDeps();
  const l = letter();
  d.out.append('decisions.jsonl', { id: l.id, lane: 'pick', mark: null, by: 'agent', jev: { q_hard_scene: { noul: 0.02 } } });
  const { call, close } = await serve({ runs: fakeRuns(), letters: [l] });
  try {
    assert.strictEqual((await call('GET', '/api/decided?lane=pick')).body.length, 1);
    assert.strictEqual((await call('GET', '/api/decided?lane=reject')).body.length, 0);
    const p = await call('POST', '/api/pick');
    assert.deepStrictEqual(p.body.picked, ['cand_1']);
    assert.deepStrictEqual((await call('GET', '/api/bench')).body.picked, ['cand_1']);
  } finally { close(); }
});

test('decided shows the proposed themes from themes.txt', async () => {
  const d = graphDeps();
  const l = letter();
  d.out.append('decisions.jsonl', { id: l.id, lane: 'pick', mark: null, by: 'agent', jev: { q_hard_scene: { noul: 0.02 } } });
  d.out.appendLine('themes.txt', 'cand_1 | themes: family, prison');
  const { call, close } = await serve({ runs: fakeRuns(), letters: [l] });
  try {
    assert.deepStrictEqual((await call('GET', '/api/decided')).body[0].themes, ['family', 'prison']);
  } finally { close(); }
});

test('without the graph builders, the API says so plainly', async () => {
  graphDeps();
  const { call, close } = await serve({ coreMissing: true, letters: [] });
  try {
    const r = await call('GET', '/api/queue');
    assert.deepStrictEqual(r, { status: 503, body: { error: "The graph builders in lib/graph/ are missing." } });
  } finally { close(); }
});

test('Claude and JEV failures read in plain words', () => {
  const { plainError } = require('../lib/app');
  const claude = "Can't use Claude (claude -p). Is it installed and logged in?";
  assert.strictEqual(plainError(new Error('claude -p could not start: spawn claude ENOENT')), claude);
  assert.strictEqual(plainError(new Error('claude -p exited with 1: Invalid API key')), claude);
  const limit = "Claude's usage limit is reached. Try again later.";
  assert.strictEqual(plainError(new Error('claude -p exited with 1: Claude AI usage limit reached|1762400000')), limit);
  assert.strictEqual(plainError(new Error('claude -p says is_error: Rate limit exceeded')), limit);
  assert.strictEqual(plainError(new Error('claude -p timed out after 300s')), "Claude (claude -p) is not answering. Try again in a while.");
  assert.strictEqual(plainError(new Error('JEV 503: down')), "Can't reach JEV.");
});

test('a slip answer is one of the four verdicts', async () => {
  graphDeps();
  const runs = fakeRuns();
  runs.resume = async (threadId, { answer }) => ({ threadId, status: 'done', answer });
  const { call, close } = await serve({ runs, letters: [] });
  try {
    assert.strictEqual((await call('POST', '/api/threads/slip:t1:cand_1/resume', { interruptId: 'i1', answer: { verdict: 'not_for_me' } })).status, 200);
    assert.strictEqual((await call('POST', '/api/threads/slip:t1:cand_1/resume', { interruptId: 'i1', answer: { verdict: 'meh' } })).status, 400);
  } finally { close(); }
});

test('re-sort the waiting queue: only letters whose lane moves off ask are resumed, with a resort answer', async () => {
  const { graphDeps, letterAnswers } = require('./helpers/graph-deps');
  graphDeps({ settings: { outAskFor: { not_a_letter: 0.2 } } });
  const { resortQueue } = require('../lib/resort-queue');
  const values = p => ({ lane: 'ask', jev: letterAnswers({ not_a_letter: p }).answers, flags: { needsContextLine: false }, evidence: {}, gate: { missing: [] } });
  const threads = { 'letter:a': values(0.12), 'letter:b': values(0.22), 'trial:x:letter:c': values(0.12) };
  const resumed = [];
  const runs = {
    queue: () => Object.keys(threads).map(threadId => ({ threadId, kind: 'letter', interruptId: `i-${threadId}` })),
    getThread: async id => ({ values: threads[id] }),
    resume: async (id, body) => resumed.push([id, body])
  };
  assert.deepStrictEqual(await resortQueue(runs, { dryRun: true }), { looked: 2, reasked: 0, wouldReask: 0, moved: { pick: 1 }, resumed: 0, errors: [], dryRun: true });
  assert.deepStrictEqual(resumed, []);
  await resortQueue(runs);
  assert.deepStrictEqual(resumed, [['letter:a', { interruptId: 'i-letter:a', answer: { action: 'resort' } }]]);
});

test('re-sort with reask: a reworded question is asked again, and every letter re-asked is resumed with the fresh answers', async () => {
  const { graphDeps, letterAnswers, letter } = require('./helpers/graph-deps');
  const { fakeJev } = require('./helpers/fakes');
  const asked = [];
  graphDeps({ jev: fakeJev(body => { asked.push(Object.keys(body.questions)); return { answers: { q_hard_scene: { noul: body.state.letter.title.includes('sick') ? 0.05 : 0.6 } } }; }) });
  const { resortQueue } = require('../lib/resort-queue');
  const values = (title, p) => ({ lane: 'ask', letter: letter({ title }), evidence: {}, writer: { ruling: 'fine' }, jev: letterAnswers({ hard_scene: p, language: 0.3 }).answers, flags: { needsContextLine: false }, gate: { missing: [] } });
  const threads = { 'letter:sick': values('my mother is sick', 0.85), 'letter:battle': values('a battle', 0.7), 'letter:quiet': values('the garden', 0.02) };
  const resumed = [];
  const runs = {
    queue: () => Object.keys(threads).map(threadId => ({ threadId, kind: 'letter', interruptId: `i-${threadId}` })),
    getThread: async id => ({ values: threads[id] }),
    resume: async (id, body) => resumed.push([id, body.answer])
  };
  const r = await resortQueue(runs, { reask: ['hard_scene'] });
  assert.deepStrictEqual([r.reasked, r.moved, r.resumed], [2, {}, 2]);   // language 0.30 still asks for all three
  assert.deepStrictEqual(asked, [['q_hard_scene'], ['q_hard_scene']]);
  assert.deepStrictEqual(resumed.map(([id, a]) => [id, a.jev.q_hard_scene.noul]), [['letter:sick', 0.05], ['letter:battle', 0.6]]);
});

test('re-sort with contextCheck: a pick waiting only on a context line is released when JEV finds no dated word for a group', async () => {
  const { graphDeps, letter } = require('./helpers/graph-deps');
  const { fakeJev } = require('./helpers/fakes');
  graphDeps({ jev: fakeJev(body => ({ answers: { q_context_need: { noul: body.state.datedWords.includes('Gentoo') ? 0.8 : 0.05 } } })) });
  const { resortQueue } = require('../lib/resort-queue');
  const v = words => ({ lane: 'pick', letter: letter(), jev: {}, flags: { needsContextLine: true, mentionsEnslaved: false, datedWords: words }, contextLine: { text: 'x', ok: true } });
  const threads = { 'letter:coins': v(['ducats']), 'letter:gentoo': v(['Gentoo']), 'letter:enslaved': { ...v([]), flags: { needsContextLine: true, mentionsEnslaved: true, datedWords: [] } } };
  const resumed = [];
  const runs = {
    queue: () => Object.keys(threads).map(threadId => ({ threadId, kind: 'letter', interruptId: `i-${threadId}` })),
    getThread: async id => ({ values: threads[id] }),
    resume: async (id, body) => resumed.push([id, body.answer])
  };
  const r = await resortQueue(runs, { contextCheck: true });
  assert.deepStrictEqual([r.contextChecked, r.contextReleased], [2, 1]);
  assert.deepStrictEqual(resumed, [['letter:coins', { action: 'resort', flags: { needsContextLine: false, mentionsEnslaved: false, datedWords: ['ducats'] } }]]);
});

test('re-sort with reask also re-asks picks waiting on a context line; one the reworded rule now fails is rejected', async () => {
  const { graphDeps, letterAnswers, letter } = require('./helpers/graph-deps');
  const { fakeJev } = require('./helpers/fakes');
  graphDeps({ jev: fakeJev(() => ({ answers: { q_contempt_people: { noul: 0.8 } } })) });
  const { resortQueue } = require('../lib/resort-queue');
  const pick = { lane: 'pick', letter: letter(), evidence: { contempt_people: { quotes: ['a blithe black'] } }, writer: { ruling: 'fine' },
    jev: letterAnswers({ contempt_people: 0.12 }).answers, flags: { needsContextLine: true }, gate: { missing: [] } };
  const quiet = { ...pick, jev: letterAnswers({ contempt_people: 0.01 }).answers };
  const threads = { 'letter:p': pick, 'letter:q': quiet };
  const resumed = [];
  const runs = { queue: () => Object.keys(threads).map(threadId => ({ threadId, kind: 'letter', interruptId: 'i' })), getThread: async id => ({ values: threads[id] }), resume: async (id, b) => resumed.push(id) };
  const r = await resortQueue(runs, { reask: ['contempt_people'], reaskMin: 0.05 });
  assert.deepStrictEqual([r.reasked, r.moved, resumed], [1, { reject: 1 }, ['letter:p']]);
  assert.deepStrictEqual(await resortQueue(runs), { looked: 0, reasked: 0, wouldReask: 0, moved: {}, resumed: 0, errors: [], dryRun: false });
});

test('re-sort with refresh: a letter that still asks but for other reasons now is resumed, so its card is rebuilt', async () => {
  const { graphDeps, letterAnswers } = require('./helpers/graph-deps');
  graphDeps({ settings: { outAskFor: { not_a_letter: 0.2 } } });
  const { resortQueue } = require('../lib/resort-queue');
  const v = { lane: 'ask', jev: letterAnswers({ language: 0.3, not_a_letter: 0.12 }).answers, flags: {}, evidence: {}, reasons: ['language 0.30', 'not_a_letter 0.12'] };
  const resumed = [];
  const runs = { queue: () => [{ threadId: 'letter:a', kind: 'letter', interruptId: 'i' }], getThread: async () => ({ values: v }), resume: async id => resumed.push(id) };
  await resortQueue(runs);
  assert.deepStrictEqual(resumed, []);
  await resortQueue(runs, { refresh: true });
  assert.deepStrictEqual(resumed, ['letter:a']);
});

test('GET /api/trials lists finished trials, newest first', async () => {
  const d = graphDeps();
  d.out.append('trials/tuning-a/meta.jsonl', { trialId: 'tuning-a', half: 'tuning', finishedAt: '2026-11-01T00:00:00Z' });
  d.out.append('trials/heldout-b/meta.jsonl', { trialId: 'heldout-b', half: 'heldout', rejudgedFrom: 'heldout-x', finishedAt: '2026-11-03T00:00:00Z' });
  d.out.append('trials/tuning-c/meta.jsonl', { trialId: 'tuning-c', half: 'tuning', finishedAt: null });
  const { call, close } = await serve({ runs: fakeRuns(), letters: [] });
  try {
    assert.deepStrictEqual((await call('GET', '/api/trials')).body.map(t => [t.trialId, t.rejudgedFrom]), [['heldout-b', 'heldout-x'], ['tuning-a', null]]);
  } finally { close(); }
});

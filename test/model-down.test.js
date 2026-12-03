// The model server down (Oct 30 writer run: the model server gave 500 "Connection error" from the first writer, and
// 134 writers were saved "fine" on JEV's guess from the name alone). Now nothing is decided while it's down.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Annotation, StateGraph, START, END } = require('@langchain/langgraph');
const { setDeps } = require('../lib/deps');
const { makeOutputs } = require('../lib/outputs');
const { loadRules, loadSettings } = require('../lib/rules');
const { fakeModel, fakeWikipedia, fakeJev } = require('./helpers/fakes');
const { ModelDownError, isModelDown } = require('../lib/model-down');
const { researchWriterNode } = require('../lib/nodes/research-writer');
const { readLetterNode } = require('../lib/nodes/read-letter');
const { writeContextLineNode } = require('../lib/nodes/write-context-line');
const { routeWriter } = require('../lib/graph/routing');
const { makeCheckpointer } = require('../lib/checkpointer');
const { makeRegistry } = require('../lib/registry');
const { makeRuns } = require('../lib/runs');
const { graphDeps, letter } = require('./helpers/graph-deps');

const SERVER_500 = "500 InternalServerError: Connection error.";
const writer = { key: 'jane-doe', name: 'Jane Doe', died: 1850, letterIds: ['cand_1'], titles: ['Jane Doe to John Doe, 1820'] };
const deps = model => setDeps({ model, wikipedia: fakeWikipedia({}), jev: fakeJev(() => ({})), rules: loadRules(), settings: loadSettings(),
  out: makeOutputs({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-')) }), now: () => '2026-10-30T00:00:00.000Z' });

test('isModelDown: server and connection failures yes, a bad reply no', () => {
  for (const m of [SERVER_500, 'connect ECONNREFUSED 127.0.0.1:4000', 'fetch failed', '401 status code (no body)', '503 Service Unavailable',
    'Request timed out.', '404 model not found', 'JEV 502: bad gateway']) assert.ok(isModelDown(new Error(m)), m);
  for (const m of ['no report from the model', 'the reader broke', 'no quote found in the letter', 'JEV 400: text over 500 chars']) assert.ok(!isModelDown(new Error(m)), m);
});

test('research_writer with the model server down throws instead of giving an empty note', async () => {
  deps(fakeModel([new Error(SERVER_500)]));
  await assert.rejects(researchWriterNode({ writer }), ModelDownError);
});

test('read_letter and write_context_line with the model server down throw', async () => {
  deps(fakeModel([new Error('connect ECONNREFUSED 127.0.0.1:4000')]));
  await assert.rejects(readLetterNode({ letter: letter(), tries: 0 }), ModelDownError);
  deps(fakeModel([new Error(SERVER_500)]));
  await assert.rejects(writeContextLineNode({ letter: letter(), flags: { mentionsEnslaved: true } }), ModelDownError);
});

test('routeWriter: a writer whose research failed goes to the reviewer even when JEV is sure', () => {
  graphDeps();
  assert.strictEqual(routeWriter({ note: { error: 'no report from the model' }, jev: { choice: 'fine', probabilities: { fine: 0.97 } } }), 'ask_writer');
  assert.strictEqual(routeWriter({ note: { summary: 'ok', claims: [] }, jev: { choice: 'fine', probabilities: { fine: 0.97 } } }), 'save_writer');
});

test('a batch stops at the model server going down; the next batch runs the rest', async () => {
  const d = graphDeps();
  d.settings.llmConcurrency = 1;
  let down = true;
  const ran = [];
  const S = Annotation.Root({ writer: Annotation(), ruling: Annotation() });
  const g = new StateGraph(S);
  g.addNode('save', async s => {
    if (down) throw new ModelDownError(SERVER_500);
    ran.push(s.writer.key);
    return { ruling: { key: s.writer.key, ruling: 'fine' } };
  });
  g.addEdge(START, 'save');
  g.addEdge('save', END);
  const cp = makeCheckpointer(':memory:');
  const names = ['Ann Lee', 'Ben Cole', 'Cal Moss', 'Dee Park', 'Eve Hart'];
  const letters = names.map((n, i) => letter({ id: `cand_${i}`, author: { key: n.toLowerCase().replace(' ', '-'), name: n, died: 1800 } }));
  const runs = makeRuns({ writerGraph: g.compile({ checkpointer: cp }), letterGraph: null, registry: makeRegistry(':memory:'), letters });

  const first = runs.startRun({ kind: 'writers' });
  await first.done;
  const p = runs.getRun(first.runId);
  assert.deepStrictEqual([p.total, p.error, p.done], [5, 3, 0]);   // three tried in a row, two never started
  assert.match(p.stopped, /model server is down/);

  down = false;
  const second = runs.startRun({ kind: 'writers' });
  await second.done;
  assert.deepStrictEqual(ran.sort(), ['ann-lee', 'ben-cole', 'cal-moss', 'dee-park', 'eve-hart']);
  assert.strictEqual(runs.getRun(second.runId).stopped, undefined);
});

test('one thread failing alone does not stop the batch', async () => {
  const d = graphDeps();
  d.settings.llmConcurrency = 1;
  const S = Annotation.Root({ writer: Annotation(), ruling: Annotation() });
  const g = new StateGraph(S);
  g.addNode('save', async s => {
    if (s.writer.key === 'ann-lee') throw new ModelDownError(SERVER_500);
    return { ruling: { key: s.writer.key, ruling: 'fine' } };
  });
  g.addEdge(START, 'save');
  g.addEdge('save', END);
  const names = ['Ann Lee', 'Ben Cole', 'Cal Moss'];
  const letters = names.map((n, i) => letter({ id: `cand_${i}`, author: { key: n.toLowerCase().replace(' ', '-'), name: n, died: 1800 } }));
  const runs = makeRuns({ writerGraph: g.compile({ checkpointer: makeCheckpointer(':memory:') }), letterGraph: null, registry: makeRegistry(':memory:'), letters });
  const { runId, done } = runs.startRun({ kind: 'writers' });
  await done;
  const p = runs.getRun(runId);
  assert.deepStrictEqual([p.error, p.done, p.stopped], [1, 2, undefined]);
});

// Wikipedia rate limits (the restarted Oct 30 run: 34 of 57 writers got "no report" after HTTP 429s)
const { wikipediaSummary } = require('../lib/tools/wikipedia');
const page = { ok: true, status: 200, json: async () => ({ title: 'Ada Lovelace', extract: 'x' }) };
const tooMany = { ok: false, status: 429, headers: { get: () => null } };
const noWait = { sleep: async () => {}, gap: 0 };

test('wikipediaSummary waits and tries again after a 429', async () => {
  const replies = [tooMany, page];
  const waits = [];
  const r = await wikipediaSummary({ title: 'Ada' }, { fetch: async () => replies.shift(), sleep: async ms => { waits.push(ms); }, gap: 0 });
  assert.strictEqual(r.found, true);
  assert.ok(waits.includes(2000));
});

test('wikipediaSummary still refused after its retries is unavailable, not "no article"', async () => {
  const r = await wikipediaSummary({ title: 'Ada' }, { fetch: async () => tooMany, ...noWait });
  assert.deepStrictEqual([r.found, r.unavailable], [false, true]);
  const missing = await wikipediaSummary({ title: 'Nobody' }, { fetch: async () => ({ ok: false, status: 404 }), ...noWait });
  assert.strictEqual(missing.unavailable, undefined);
});

test('research_writer with Wikipedia refusing every lookup throws instead of ruling on nothing', async () => {
  const model = fakeModel([{ tool_calls: [{ name: 'wikipedia_summary', args: { title: 'Jane Doe' }, id: '1', type: 'tool_call' }] }]);
  deps(model);
  setDeps({ ...require('../lib/deps').getDeps(), wikipedia: async ({ title }) => ({ found: false, unavailable: true, title, note: 'Wikipedia is not answering right now (HTTP 429).' }) });
  await assert.rejects(researchWriterNode({ writer }), e => e instanceof ModelDownError && /429/.test(e.message));
});

test('research_writer: the last round may only report', async () => {
  const model = fakeModel([{ tool_calls: [{ name: 'wikipedia_summary', args: { title: 'Nobody' }, id: '1', type: 'tool_call' }] }]);
  deps(model);
  const { note } = await researchWriterNode({ writer });
  assert.match(note.error, /no report/);   // the fake ignores tool_choice; a real model must report
  assert.deepStrictEqual(model.bindOptions.at(-1), { tool_choice: 'report_research' });
  assert.ok(model.bindOptions.slice(0, -1).every(o => !o.tool_choice));
});

test('wikipediaSummary: a 5xx is retried; Retry-After is used and capped; a bad page is not "unavailable"', async () => {
  const waits = [];
  const sleep = async ms => { waits.push(ms); };
  const replies = [{ ok: false, status: 503, headers: { get: () => '120' } }, page];
  assert.strictEqual((await wikipediaSummary({ title: 'Ada' }, { fetch: async () => replies.shift(), sleep, gap: 0 })).found, true);
  assert.ok(waits.includes(15000));   // 120 s asked, 15 s waited
  const bad = await wikipediaSummary({ title: 'Ada' }, { fetch: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }), ...noWait });
  assert.deepStrictEqual([bad.found, bad.unavailable], [false, undefined]);
});

test('wikipediaSummary: lookups go one at a time, and a failed fetch does not block the next', async () => {
  let open = 0, most = 0, n = 0;
  const fetch = async () => {
    open++; most = Math.max(most, open);
    await new Promise(r => setTimeout(r, 5));
    open--;
    if (n++ === 0) throw new Error('network down');
    return page;
  };
  const results = await Promise.all(['A', 'B', 'C'].map(title => wikipediaSummary({ title }, { fetch, ...noWait })));
  assert.strictEqual(most, 1);
  assert.deepStrictEqual(results.map(r => r.found), [false, true, true]);
});

test('research_writer: a page found plus a refused lookup still reports', async () => {
  const model = fakeModel([
    { tool_calls: [{ name: 'wikipedia_summary', args: { title: 'Jane Doe' }, id: '1', type: 'tool_call' }, { name: 'wikipedia_summary', args: { title: 'Busy' }, id: '2', type: 'tool_call' }] },
    { tool_calls: [{ name: 'report_research', args: { summary: 'A teacher.', claims: [] }, id: '3', type: 'tool_call' }] }
  ]);
  deps(model);
  setDeps({ ...require('../lib/deps').getDeps(), wikipedia: async ({ title }) => (title === 'Jane Doe'
    ? { found: true, title, url: 'https://en.wikipedia.org/wiki/Jane_Doe', extract: 'x' }
    : { found: false, unavailable: true, title, note: 'HTTP 429' }) });
  const { note } = await researchWriterNode({ writer });
  assert.strictEqual(note.summary, 'A teacher.');
});

test('research_writer: the last round offers only the report tool, after a "report now" message', async () => {
  const bound = [];
  const lookup = new (require('@langchain/core/messages').AIMessage)({ content: '', tool_calls: [{ name: 'wikipedia_summary', args: { title: 'X' }, id: '1', type: 'tool_call' }] });
  let lastMessages;
  const model = { bindTools: tools => { bound.push(tools.map(t => t.name)); return { invoke: async m => { lastMessages = [...m]; return lookup; } }; } };
  deps(model);
  await researchWriterNode({ writer });
  assert.deepStrictEqual(bound.at(-1), ['report_research']);
  assert.deepStrictEqual(bound[0], ['wikipedia_summary', 'report_research']);
  assert.match(lastMessages.at(-1).content, /report_research now/);
});

// From the reviewer's rulings (Oct 30): Madison failed on claims sent as a string; Francis of Assisi and
// San Martín got "no report" after the model answered in plain words.
test('research_writer: claims sent as a JSON string are read; a non-list is no claims', async () => {
  const lookup = { tool_calls: [{ name: 'wikipedia_summary', args: { title: 'Jane Doe' }, id: '1', type: 'tool_call' }] };
  const model = fakeModel([lookup, { tool_calls: [{ name: 'report_research', id: '2', type: 'tool_call',
    args: { summary: 'A teacher.', claims: JSON.stringify([{ text: 'She ran a school.', did: 'ran a school', source: 'Jane Doe' }]) } }] }]);
  deps(model);
  setDeps({ ...require('../lib/deps').getDeps(), wikipedia: fakeWikipedia({ 'Jane Doe': 'x' }) });
  const { note } = await researchWriterNode({ writer });
  assert.deepStrictEqual([note.error, note.claims.length], [undefined, 1]);

  deps(fakeModel([{ tool_calls: [{ name: 'report_research', id: '3', type: 'tool_call', args: { summary: 'x', claims: 'none found' } }] }]));
  const plain = await researchWriterNode({ writer });
  assert.deepStrictEqual([plain.note.error, plain.note.claims], [undefined, []]);
});

test('research_writer: a plain-words answer goes straight to the report round', async () => {
  const model = fakeModel([{ content: 'Jane Doe was a teacher.' },
    { tool_calls: [{ name: 'report_research', id: '1', type: 'tool_call', args: { summary: 'A teacher.', claims: [] } }] }]);
  deps(model);
  const { note } = await researchWriterNode({ writer });
  assert.strictEqual(note.summary, 'A teacher.');
  assert.deepStrictEqual(model.bindOptions, [{}, { tool_choice: 'report_research' }]);
});

// The reviewer's rule (Oct 30): a writer whose Wikipedia lookups keep failing gets two full batches, then comes to them.
test('Wikipedia failing for one writer: tried again next batch, then sent to the reviewer with a note', async () => {
  const d = graphDeps();
  d.settings.llmConcurrency = 1;
  d.settings.researchBatches = 2;
  const lookup = { tool_calls: [{ name: 'wikipedia_summary', args: { title: 'Ann Lee' }, id: '1', type: 'tool_call' }] };
  const report = { tool_calls: [{ name: 'report_research', args: { summary: '', claims: [] }, id: '2', type: 'tool_call' }] };
  d.model = fakeModel([lookup, report, lookup, report]);   // one lookup and a report in each batch
  d.wikipedia = async ({ title }) => ({ found: false, unavailable: true, title, note: 'Wikipedia is not answering right now (HTTP 429).' });
  const S = Annotation.Root({ writer: Annotation(), note: Annotation(), ruling: Annotation() });
  const g = new StateGraph(S);
  g.addNode('research', researchWriterNode);
  const saved = [];
  g.addNode('save', async s => { saved.push(s.note); return { ruling: { key: s.writer.key } }; });
  g.addEdge(START, 'research');
  g.addEdge('research', 'save');
  g.addEdge('save', END);
  const registry = makeRegistry(':memory:');
  const letters = [letter({ id: 'cand_0', author: { key: 'ann-lee', name: 'Ann Lee', died: 1800 } })];
  const runs = makeRuns({ writerGraph: g.compile({ checkpointer: makeCheckpointer(':memory:') }), letterGraph: null, registry, letters });

  await runs.startRun({ kind: 'writers' }).done;
  assert.deepStrictEqual([registry.get('writer:ann-lee').status, registry.get('writer:ann-lee').failedBatches], ['error', '1']);

  const second = runs.startRun({ kind: 'writers' });
  await second.done;
  assert.strictEqual(registry.get('writer:ann-lee').status, 'done');
  assert.match(saved[0].error, /Wikipedia wouldn't answer in 2 batches/);   // routeWriter sends this note to the reviewer
  assert.strictEqual(runs.getRun(second.runId).stopped, undefined);
});

test('research_writer: the report round is asked twice before "no report"', async () => {
  const lookup = { tool_calls: [{ name: 'wikipedia_summary', args: { title: 'X' }, id: '1', type: 'tool_call' }] };
  const report = { tool_calls: [{ name: 'report_research', args: { summary: 'Found.', claims: [] }, id: '2', type: 'tool_call' }] };
  const model = fakeModel([lookup, lookup, lookup, { content: 'She was a writer.' }, report]);
  deps(model);
  const { note } = await researchWriterNode({ writer });
  assert.strictEqual(note.summary, 'Found.');
});

test('writer aliases: "Charlotte" (to Walter Scott) is Charlotte Carpenter', () => {
  const { aliasMap, nameKey } = require('../lib/letters');
  assert.strictEqual(aliasMap().get(nameKey('Charlotte')), 'charlotte-carpenter');
});

test('research input says who the writer wrote to', () => {
  const { writersOf } = require('../lib/letters');
  const { researchInput } = require('../lib/prompts');
  const [w] = writersOf([letter({ id: 'cand_1', author: { key: 'charlotte-carpenter', name: 'Charlotte Carpenter', died: 1826 }, recipient: { key: 'walter-scott', name: 'Walter Scott' } })]);
  assert.match(researchInput(w), /They wrote to: Walter Scott/);
});

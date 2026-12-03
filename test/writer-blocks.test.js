const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setDeps } = require('../lib/deps');
const { makeOutputs } = require('../lib/outputs');
const { loadRules, loadSettings } = require('../lib/rules');
const { fakeModel, fakeWikipedia } = require('./helpers/fakes');
const { gatherWriterNode } = require('../lib/nodes/gather-writer');
const { researchWriterNode } = require('../lib/nodes/research-writer');
const { saveWriterNode, latestRulings } = require('../lib/nodes/save-writer');
const { writerCard } = require('../lib/cards');
const { wikipediaSummary } = require('../lib/tools/wikipedia');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-'));
const writer = { key: 'jane-doe', name: 'Jane Doe', died: 1850, letterIds: ['cand_1'], titles: ['Jane Doe to John Doe, 1820'] };
const deps = (model, pages) => {
  const out = makeOutputs({ root: tmp() });
  setDeps({ model, wikipedia: fakeWikipedia(pages), rules: loadRules(), settings: loadSettings(), out, now: () => '2026-10-29T00:00:00.000Z' });
  return out;
};
const call = (name, args, id = name) => ({ name, args, id, type: 'tool_call' });

test('gather_writer keeps the writer facts and up to 30 titles', async () => {
  const many = { ...writer, titles: Array.from({ length: 40 }, (_, i) => `t${i}`) };
  const { writer: w } = await gatherWriterNode({ writer: many });
  assert.strictEqual(w.name, 'Jane Doe');
  assert.strictEqual(w.titles.length, 30);
});

test('research_writer keeps claims whose source the tool returned and drops the rest', async () => {
  const model = fakeModel([
    { tool_calls: [call('wikipedia_summary', { title: 'Jane Doe' })] },
    { tool_calls: [call('report_research', { summary: 'A letter writer.', claims: [
      { text: 'She ran a school.', did: 'ran a school', source: 'Jane Doe' },
      { text: 'She burned a town.', did: 'burned a town', source: 'Made Up Page' }
    ] })] }
  ]);
  deps(model, { 'Jane Doe': 'Jane Doe (1780-1850) ran a school.' });
  const { note } = await researchWriterNode({ writer });
  assert.strictEqual(note.claims.length, 1);
  assert.strictEqual(note.claims[0].did, 'ran a school');
  assert.match(note.claims[0].source.url, /wikipedia\.org\/wiki\/Jane%20Doe/);
  assert.strictEqual(note.summary, 'A letter writer.');
});

test('research_writer that fails returns an error note instead of throwing', async () => {
  deps(fakeModel([new Error('the reader broke')]), {});
  const { note } = await researchWriterNode({ writer });
  assert.deepStrictEqual(note.claims, []);
  assert.match(note.error, /the reader broke/);
});

test('research_writer that never reports gives up after its tool rounds', async () => {
  const model = fakeModel([{ tool_calls: [call('wikipedia_summary', { title: 'Jane Doe' })] }]);
  deps(model, { 'Jane Doe': 'x' });
  const { note } = await researchWriterNode({ writer });
  assert.match(note.error, /no report/);
  assert.ok(model.calls.length <= 5);
});

test("save_writer takes the reviewer's ruling over JEV and appends it", async () => {
  const out = deps(fakeModel(), {});
  const { ruling } = await saveWriterNode({ writer, jev: { choice: 'fine', probabilities: { fine: 0.6, out: 0.1, complicated: 0.3 } }, human: { ruling: 'out', reason: 'x' } });
  assert.strictEqual(ruling.by, 'human');
  assert.strictEqual(ruling.ruling, 'out');
  assert.strictEqual(ruling.reason, 'x');
  assert.match(ruling.rulesVersion, /^[0-9a-f]{12}$/);
  assert.strictEqual(out.readJsonl('writers.jsonl').length, 1);
});

test('save_writer with no human answer uses JEV and its probability', async () => {
  deps(fakeModel(), {});
  const { ruling } = await saveWriterNode({ writer, jev: { choice: 'fine', probabilities: { fine: 0.93 } } });
  assert.deepStrictEqual([ruling.by, ruling.ruling, ruling.p], ['agent', 'fine', 0.93]);
});

test('latestRulings keeps the later line per writer', () => {
  const out = makeOutputs({ root: tmp() });
  out.append('writers.jsonl', { key: 'a', ruling: 'fine' });
  out.append('writers.jsonl', { key: 'a', ruling: 'out' });
  out.append('writers.jsonl', { key: 'b', ruling: 'fine' });
  const m = latestRulings(out);
  assert.strictEqual(m.get('a').ruling, 'out');
  assert.strictEqual(m.size, 2);
});

test('writerCard has what the reviewer needs to rule', () => {
  const card = writerCard({ writer, note: { claims: [], summary: 's' }, jev: { choice: 'complicated', probabilities: { fine: 0.4, out: 0.2, complicated: 0.4 } } });
  assert.deepStrictEqual(Object.keys(card).sort(), ['choice', 'died', 'key', 'letters', 'name', 'note', 'probabilities']);
});

test('wikipediaSummary: a 404 is not found, a page is found', async () => {
  const notFound = await wikipediaSummary({ title: 'Nobody' }, { fetch: async () => ({ ok: false, status: 404 }) });
  assert.strictEqual(notFound.found, false);
  const page = await wikipediaSummary({ title: 'Ada' }, { fetch: async () => ({ ok: true, json: async () => ({ title: 'Ada Lovelace', extract: 'x'.repeat(3000), content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Ada_Lovelace' } } }) }) });
  assert.strictEqual(page.found, true);
  assert.strictEqual(page.extract.length, 1500);
  assert.strictEqual(page.url, 'https://en.wikipedia.org/wiki/Ada_Lovelace');
});

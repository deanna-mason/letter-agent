// The routers (lib/graph/routing.js). todo until they are typed.
const test = require('node:test');
const assert = require('node:assert');
const { core, todoUnless } = require('../helpers/core');
const { graphDeps } = require('../helpers/graph-deps');

const r = core('lib/graph/routing.js');
// each router is todo until that function exists, so every typing step stays green
const t = (fn, name, body) => test(name, todoUnless(r?.[fn], 'routing.js'), body);

t('routeWriter', 'routeWriter: only a sure fine or out is saved without the reviewer', () => {
  graphDeps();
  assert.strictEqual(r.routeWriter({ jev: { choice: 'fine', probabilities: { fine: 0.9 } } }), 'save_writer');
  assert.strictEqual(r.routeWriter({ jev: { choice: 'out', probabilities: { out: 0.85 } } }), 'save_writer');
  assert.strictEqual(r.routeWriter({ jev: { choice: 'fine', probabilities: { fine: 0.7 } } }), 'ask_writer');
  assert.strictEqual(r.routeWriter({ jev: { choice: 'complicated', probabilities: { complicated: 0.95 } } }), 'ask_writer');
  assert.strictEqual(r.routeWriter({ jev: null }), 'ask_writer');
});

t('routeAfterGate', 'routeAfterGate: a failed fact goes straight to record', () => {
  assert.strictEqual(r.routeAfterGate({ lane: 'reject' }), 'record');
  assert.strictEqual(r.routeAfterGate({ gate: { pass: true, missing: ['edition'] } }), 'read_letter');
});

t('routeAfterRead', 'routeAfterRead: retry twice, then ask the reviewer', () => {
  graphDeps();
  assert.strictEqual(r.routeAfterRead({ readOk: true, tries: 1 }), 'judge_letter');
  assert.strictEqual(r.routeAfterRead({ readOk: false, tries: 1 }), 'read_letter');
  assert.strictEqual(r.routeAfterRead({ readOk: false, tries: 2 }), 'read_letter');
  assert.strictEqual(r.routeAfterRead({ readOk: false, tries: 3 }), 'ask_letter');
});

t('routeLetter', 'routeLetter: reject records, a context line comes first, ask asks, pick records', () => {
  assert.strictEqual(r.routeLetter({ lane: 'reject', flags: { needsContextLine: true } }), 'record');
  assert.strictEqual(r.routeLetter({ lane: 'pick', flags: { needsContextLine: true } }), 'write_context_line');
  assert.strictEqual(r.routeLetter({ lane: 'ask', flags: { needsContextLine: true } }), 'write_context_line');
  assert.strictEqual(r.routeLetter({ lane: 'ask', flags: {} }), 'ask_letter');
  assert.strictEqual(r.routeLetter({ lane: 'pick', flags: {} }), 'record');
  assert.strictEqual(r.routeLetter({ flags: {} }), 'ask_letter');   // no lane at all: the reviewer decides
});

t('routeAfterContext', 'routeAfterContext: the reviewer sees every context line until they turn that off', () => {
  graphDeps();
  assert.strictEqual(r.routeAfterContext({ lane: 'pick', contextLine: { ok: true } }), 'ask_letter');
  graphDeps({ settings: { contextLinesAuto: true } });
  assert.strictEqual(r.routeAfterContext({ lane: 'pick', contextLine: { ok: true } }), 'record');
  assert.strictEqual(r.routeAfterContext({ lane: 'pick', contextLine: { ok: false } }), 'ask_letter');
  assert.strictEqual(r.routeAfterContext({ lane: 'ask', contextLine: { ok: true } }), 'ask_letter');
  assert.strictEqual(r.routeAfterContext({ lane: 'pick', contextLine: null }), 'ask_letter');
  // Nov 3: write_context_line found no dated word for a group of people, so no line is needed
  assert.strictEqual(r.routeAfterContext({ lane: 'pick', flags: { needsContextLine: false }, contextLine: null }), 'record');
  assert.strictEqual(r.routeAfterContext({ lane: 'ask', flags: { needsContextLine: false }, contextLine: null }), 'ask_letter');
});

t('routeAfterAsk', "routeAfterAsk: the reviewer's answer is recorded; a re-sorted letter asks again only for a context line", () => {
  graphDeps();
  assert.strictEqual(r.routeAfterAsk({ human: { action: 'approve' }, lane: 'ask' }), 'record');
  assert.strictEqual(r.routeAfterAsk({ human: null, lane: 'reject' }), 'record');
  assert.strictEqual(r.routeAfterAsk({ human: null, lane: 'pick', flags: { needsContextLine: false } }), 'record');
  assert.strictEqual(r.routeAfterAsk({ human: null, lane: 'pick', flags: { needsContextLine: true }, contextLine: { ok: true } }), 'ask_letter');
  assert.strictEqual(r.routeAfterAsk({ human: null, lane: 'ask' }), 'ask_letter');
  graphDeps({ settings: { contextLinesAuto: true } });
  assert.strictEqual(r.routeAfterAsk({ human: null, lane: 'pick', flags: { needsContextLine: true }, contextLine: { ok: true } }), 'record');
});

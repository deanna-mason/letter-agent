const test = require('node:test');
const assert = require('node:assert');
const { latestDecisions } = require('../lib/build');
const { makeOutputs } = require('../lib/outputs');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('latestDecisions keeps the last live decision per letter', () => {
  const out = makeOutputs({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-')) });
  out.append('decisions.jsonl', { id: 'cand_1', lane: 'ask', mark: null });
  out.append('decisions.jsonl', { id: 'cand_2', lane: 'pick', mark: null });
  out.append('decisions.jsonl', { id: 'cand_1', lane: 'ask', mark: 'a', by: 'human' });
  const d = latestDecisions(out);
  assert.strictEqual(d.length, 2);
  assert.strictEqual(d.find(x => x.id === 'cand_1').mark, 'a');
});

test('coreReady reports whether both graph builders are there', () => {
  const { coreReady } = require('../lib/build');
  assert.strictEqual(typeof coreReady(), 'boolean');
});

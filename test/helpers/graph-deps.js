// Fake deps for graph tests: temp output files, the real rules and settings, fakes for model, JEV and Wikipedia.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setDeps } = require('../../lib/deps');
const { makeOutputs } = require('../../lib/outputs');
const { loadRules, loadSettings } = require('../../lib/rules');
const { fakeModel, fakeJev, fakeWikipedia } = require('./fakes');

function graphDeps({ model = fakeModel(), jev = fakeJev(() => ({})), settings = {}, excluded = [], excludedPairs = [] } = {}) {
  const out = makeOutputs({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-graph-')) });
  const deps = { model, jev, wikipedia: fakeWikipedia({}), rules: loadRules(), settings: loadSettings(settings), out, excluded, excludedPairs, now: () => '2026-10-29T00:00:00.000Z' };
  setDeps(deps);
  return deps;
}

// thirteen noul answers: every out rule and warning at `out`, every check at `check`, with overrides by rule id
function letterAnswers({ out = 0.02, check = 0.9, ...over } = {}) {
  const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('../../lib/rules');
  const answers = {};
  for (const id of [...OUT_RULE_IDS, ...WARN_IDS]) answers[`q_${id}`] = { noul: over[id] ?? out };
  for (const id of CHECK_IDS) answers[`q_${id}`] = { noul: over[id] ?? check };
  return { answers };
}

const TEXT = 'Dear brother,\nI am tired of the rain, and the bread rose today. We laughed at the dog eating cake.';
const letter = (over = {}) => ({
  id: 'cand_1', title: 'Jane Doe to John Doe, 1820', text: TEXT, date: '1820', year: 1820, themes: ['family'], era: '1800_1900',
  author: { key: 'jane-doe', name: 'Jane Doe', died: 1850 }, recipient: { key: 'john-doe', name: 'John Doe' },
  edition: { year: 1890, title: 'Letters' }, rightsNote: null, duplicateOf: null, status: 'waiting', ...over
});

// a read_letter reply with one verified quote and the given flags
const readReply = (flags = {}) => ({ tool_calls: [{ name: 'report_evidence', id: 'r1', type: 'tool_call', args: {
  evidence: [{ rule: 'real_person', for: ['the bread rose today'], against: [], note: 'baking' }],
  mentionsEnslaved: false, needsContextLine: false, datedWords: [], ...flags
} }] });

module.exports = { graphDeps, letterAnswers, letter, readReply, TEXT };

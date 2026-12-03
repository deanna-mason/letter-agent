// Everything the nodes talk to: the chat model (Claude), JEV, Wikipedia, the rules, the settings and the output files.
// Made on first use, so requiring a graph never connects to anything. Tests swap in fakes with setDeps.
function liveDeps() {
  const { makeModel } = require('./model');
  const { makeSend } = require('./jev');
  const { wikipediaSummary } = require('./tools/wikipedia');
  const { loadRules, loadSettings } = require('./rules');
  return {
    // Claude through claude -p (lib/model.js): one timeout for every call (LLM_TIMEOUT_SECS)
    model: makeModel(),
    jev: makeSend(),
    wikipedia: wikipediaSummary,
    rules: loadRules(),
    settings: loadSettings(),
    out: require('./outputs').makeOutputs(),
    // writers the reviewer excluded by hand (data/excluded-writers.json)
    excluded: loadExcluded(),
    // pairs of known lovers (rules/excluded-pairs.yaml): every letter between them is out
    excludedPairs: require('./rules').loadPairs(),
    now: () => new Date().toISOString()
  };
}

function loadExcluded() {
  const file = require('path').join(require('./config').DATA_DIR, 'excluded-writers.json');
  return require('fs').existsSync(file) ? JSON.parse(require('fs').readFileSync(file, 'utf8')).writers.map(w => w.name) : [];
}

let deps;
const getDeps = () => (deps ??= liveDeps());
// tests: setDeps({ model, jev, wikipedia, rules, settings, out, excluded, now }); setDeps() goes back to live
const setDeps = fakes => { deps = fakes; };

module.exports = { getDeps, setDeps };

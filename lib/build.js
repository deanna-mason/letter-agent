// Puts the live pieces together once: the checkpointer, both graphs, the registry and the runner.
const { makeCheckpointer } = require('./checkpointer');
const { makeRegistry } = require('./registry');
const { makeRuns } = require('./runs');
const { loadLetters } = require('./letters');
const { getDeps } = require('./deps');

// both graph files must export their builders
function coreReady() {
  const w = require('./graph/writer-graph');
  const l = require('./graph/letter-graph');
  return typeof w.buildWriterGraph === 'function' && typeof l.buildLetterGraph === 'function';
}

function buildLive({ letters = loadLetters() } = {}) {
  if (!coreReady()) throw new Error('The graph builders in lib/graph/ are missing.');
  const checkpointer = makeCheckpointer();
  const writerGraph = require('./graph/writer-graph').buildWriterGraph(checkpointer);
  const letterGraph = require('./graph/letter-graph').buildLetterGraph(checkpointer);
  const slipGraph = require('./slips').makeSlipGraph(checkpointer);
  const registry = makeRegistry();
  return { letters, writerGraph, letterGraph, slipGraph, registry, runs: makeRuns({ writerGraph, letterGraph, slipGraph, registry, letters }) };
}

// the last live decision per letter (a later line for the same letter wins: the reviewer's answer after an agent lane)
function latestDecisions(out = getDeps().out) {
  return [...new Map(out.readJsonl('decisions.jsonl').map(d => [d.id, d])).values()];
}

module.exports = { buildLive, coreReady, latestDecisions };

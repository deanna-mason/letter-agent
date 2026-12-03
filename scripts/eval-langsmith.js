// LangSmith evaluation over the reviewer's marked letters:
//   node --env-file=.env scripts/eval-langsmith.js [tuning|heldout] [limit]
// Makes (once) the dataset "marked-letters" (inputs { id }, outputs { herMark, testCase, half }), then runs
// the letter graph over it with nobody answering, and scores each letter with lib/evaluators.js.
// The experiment is named after the rules version, so each round of changes is its own row in LangSmith.
const { Client } = require('langsmith');
const { evaluate } = require('langsmith/evaluation');
const { MemorySaver, Command } = require('@langchain/langgraph');
const { loadLetters } = require('../lib/letters');
const { splitByRun } = require('../lib/trial');
const { evaluators } = require('../lib/evaluators');
const { latestRulings } = require('../lib/nodes/save-writer');
const { getDeps } = require('../lib/deps');

const DATASET = 'marked-letters';
const [half = 'tuning', limit] = process.argv.slice(2);

(async () => {
  const client = new Client();
  const letters = loadLetters();
  const byId = new Map(letters.map(l => [l.id, l]));
  const split = splitByRun(letters);

  if (!(await client.hasDataset({ datasetName: DATASET }))) {
    const ds = await client.createDataset(DATASET, { description: "The reviewer's marked letters: their mark, the named test cases, and which trial half each is in." });
    const rows = [...new Set([...split.tuning, ...split.heldout])].map(id => ({
      inputs: { id },
      outputs: { herMark: byId.get(id).status === 'approved' ? 'a' : 'r', testCase: byId.get(id).testCase, half: split.tuning.includes(id) ? (split.heldout.includes(id) ? 'both' : 'tuning') : 'heldout' }
    }));
    await client.createExamples({ datasetId: ds.id, inputs: rows.map(r => r.inputs), outputs: rows.map(r => r.outputs) });
    console.log(`dataset ${DATASET}: ${rows.length} letters`);
  }

  const { buildLetterGraph } = require('../lib/graph/letter-graph');
  const graph = buildLetterGraph(new MemorySaver());
  const rulings = latestRulings(getDeps().out);
  const tag = `eval-${Date.now().toString(36)}`;
  // trial thread ids, so record files these under data/out/trials/ and never as live marks
  async function target({ id }) {
    const config = { configurable: { thread_id: `trial:${tag}:letter:${id}` } };
    let state = await graph.invoke({ letter: byId.get(id), writer: rulings.get(byId.get(id).author.key) }, config);
    while (state.__interrupt__) state = await graph.invoke(new Command({ resume: { action: 'skip' } }), config);
    return { agentLane: state.decision?.agentLane ?? state.decision?.lane, reasons: state.decision?.reasons ?? [] };
  }

  const wanted = new Set(split[half]);
  const examples = [];
  for await (const ex of client.listExamples({ datasetName: DATASET })) if (wanted.has(ex.inputs.id)) examples.push(ex);
  const data = limit ? examples.slice(0, Number(limit)) : examples;
  const results = await evaluate(target, { data, evaluators, experimentPrefix: `rules-${getDeps().rules.version}-${half}`, maxConcurrency: getDeps().settings.llmConcurrency });
  console.log(`experiment: ${results.experimentName}`);
})().catch(e => { console.error(e.message); process.exitCode = 1; });

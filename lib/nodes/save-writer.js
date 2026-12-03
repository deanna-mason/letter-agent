// save_writer (code): the writer's ruling, the reviewer's over JEV's, appended to writers.jsonl (the last line per writer wins).
const { getDeps } = require('../deps');

async function saveWriterNode(state) {
  const { out, rules, now } = getDeps();
  const human = state.human;
  const choice = human ? human.ruling : state.jev?.choice;
  // only a real ruling is saved; anything else would let an unsure writer's letters run as fine
  if (!['fine', 'out'].includes(choice)) throw new Error(`"${choice}" is not a writer ruling (fine or out)`);
  const ruling = {
    key: state.writer.key,
    name: state.writer.name,
    ruling: choice,
    by: human ? 'human' : 'agent',
    reason: human?.reason || null,
    p: state.jev?.probabilities?.[choice] ?? null,
    probabilities: state.jev?.probabilities ?? null,
    rulesVersion: rules.version,
    at: now()
  };
  out.append('writers.jsonl', ruling);
  return { ruling };
}

const latestRulings = (out = getDeps().out) => new Map(out.readJsonl('writers.jsonl').map(r => [r.key, r]));

module.exports = { saveWriterNode, latestRulings };

// Re-ask JEV only some questions (Nov 3: the hard_scene wording changed to say illness is not a hard scene). The other
// questions' wording didn't change, so their saved answers still stand; only the named ones are asked again, with the
// same letter, evidence and writer ruling judge_letter gave JEV. Used for the trial halves (scripts/reask.js) and for
// the waiting queue (resort-queue.js).
const { getDeps } = require('./deps');
const { letterRequest, readAnswers } = require('./jev');

async function reaskAnswers({ letter, evidence, writer }, ids) {
  const { jev, rules } = getDeps();
  const full = letterRequest(letter, evidence, writer, rules);
  const request = { ...full, questions: Object.fromEntries(ids.map(id => [`q_${id}`, full.questions[`q_${id}`]])) };
  const answers = readAnswers(await jev(request), request);
  for (const [k, v] of Object.entries(answers)) if (!v) throw new Error(`JEV gave no usable answer for ${k}`);
  return answers;
}

// run fn over items, n at a time
async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; results[k] = await fn(items[k], k); }
  }));
  return results;
}

module.exports = { reaskAnswers, pool };

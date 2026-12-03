// Answer one waiting question from the terminal (before the UI, or to check the API by hand):
//   node --env-file=.env scripts/resume.js                    list what's waiting
//   node --env-file=.env scripts/resume.js <threadId> '<answer json>'
//   e.g. scripts/resume.js letter:cand_ab12 '{"action":"approve","reason":"lovely"}'
//        scripts/resume.js writer:john-adams '{"ruling":"fine"}'
const { buildLive } = require('../lib/build');

(async () => {
  const { runs } = buildLive();
  const [threadId, json] = process.argv.slice(2);
  if (!threadId) {
    for (const t of runs.queue()) console.log(`${t.threadId}  (${t.interruptKind})`);
    return;
  }
  const t = runs.queue().find(x => x.threadId === threadId);
  if (!t) throw new Error(`${threadId} isn't waiting on a question`);
  const row = await runs.resume(threadId, { interruptId: t.interruptId, answer: JSON.parse(json) });
  console.log(`${threadId}: ${row.status}${row.lane ? ` (${row.lane})` : ''}`);
})().catch(e => { console.error(e.message); process.exitCode = 1; });

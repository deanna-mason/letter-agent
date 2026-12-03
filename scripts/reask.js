// A rules wording change to a few questions, without a full re-read (Nov 3: hard_scene, "illness is not a hard scene").
//   node --env-file=.env scripts/reask.js <readTrialId> <fromTrialId> <rule ids, comma separated> [min p, default 0.10]
// readTrialId: the trial that read the letters (its checkpoints hold the evidence JEV saw); fromTrialId: the latest
// re-sort of it. Every decision scoring at least min on one of the rules is asked those questions again (JEV only, the
// same letter, evidence and writer ruling), the rest keep their answers, and the result is written as a new trial
// under the current rules version. Then re-sort it to log the row:
//   node --env-file=.env scripts/trial.js <half> --rejudge <new trial id> "note"
const { buildLive } = require('../lib/build');
const { getDeps } = require('../lib/deps');
const { reaskAnswers, pool } = require('../lib/reask');
const { pYes } = require('../lib/jev');

const [readTrialId, fromTrialId, idList, minArg] = process.argv.slice(2);
if (!readTrialId || !fromTrialId || !idList) throw new Error('usage: reask.js <readTrialId> <fromTrialId> <rule ids> [min]');
const ids = idList.split(',');
const min = minArg != null ? Number(minArg) : 0.10;

(async () => {
  const { out, rules, settings, now } = getDeps();
  const live = buildLive();
  const meta = out.readJsonl(`trials/${fromTrialId}/meta.jsonl`).at(-1);
  if (!meta) throw new Error(`no trial ${fromTrialId}`);
  const saved = [...new Map(out.readJsonl(`trials/${fromTrialId}/decisions.jsonl`).map(d => [d.id, d])).values()];
  const toId = `${meta.half}-${Date.now().toString(36)}`;
  const due = saved.filter(d => d.jev && ids.some(id => (pYes(d.jev[`q_${id}`]) ?? 0) >= min));
  console.log(`${toId}: asking ${ids.join(', ')} again for ${due.length} of ${saved.length} letters`);
  const fresh = new Map();
  const errors = [];
  let n = 0;
  await pool(due, settings.jevConcurrency || 4, async d => {
    try {
      const snap = await live.letterGraph.getState({ configurable: { thread_id: `trial:${readTrialId}:letter:${d.id}` } });
      if (!snap?.values?.evidence) throw new Error('no read in that trial');
      fresh.set(d.id, await reaskAnswers(snap.values, ids));
    } catch (e) { errors.push(`${d.id}: ${e.message}`); }
    process.stdout.write(`\r${++n} of ${due.length}`);
  });
  if (errors.length) { console.log(`\n${errors.length} failed, nothing written:\n${errors.slice(0, 10).join('\n')}`); process.exitCode = 1; return; }
  const moves = [];
  for (const d of saved) {
    const f = fresh.get(d.id);
    if (f) moves.push(...ids.map(id => [d.id, id, pYes(d.jev[`q_${id}`]), pYes(f[`q_${id}`])]));
    out.append(`trials/${toId}/decisions.jsonl`, { ...d, threadId: `trial:${toId}:letter:${d.id}`, jev: f ? { ...d.jev, ...f } : d.jev, rulesVersion: rules.version, reasked: f ? ids : undefined });
  }
  out.append(`trials/${toId}/meta.jsonl`, { ...meta, trialId: toId, runId: null, rejudgedFrom: fromTrialId, reasked: { ids, min, readTrialId }, rulesVersion: rules.version, startedAt: now(), finishedAt: now() });
  const dropped = moves.filter(([, , a, b]) => a >= settings.warnAsk && b < settings.warnAsk).length;
  console.log(`\nwritten. ${dropped} of ${moves.length} re-asked answers fell under warnAsk ${settings.warnAsk}. Next:\n  node --env-file=.env scripts/trial.js ${meta.half} --rejudge ${toId} "note"`);
  require('fs').writeFileSync(require('path').join(__dirname, '..', 'data', 'out', 'trials', toId, 'reasked.json'), JSON.stringify(moves));
})().catch(e => { console.error(e.message); process.exitCode = 1; });

// Re-sort the waiting queue (Nov 3): after a settings change, every live letter waiting on the reviewer is sorted
// again from its saved JEV answers (the same lane table as judge_letter; nothing is re-read). Only letters whose lane
// moves off "ask" are resumed, with the answer { action: 'resort' }; ask_letter then re-sorts it in the graph and
// routeAfterAsk records it (or asks again when only its context line is left for the reviewer). Trial threads and
// letters already waiting only on a context line are left alone.
// reask: question ids whose wording changed (Nov 3: hard_scene). Each waiting letter scoring at least reaskMin on one
// of them is asked those questions again (lib/reask.js) and always resumed with the fresh answers, so its card shows
// them even when it stays with the reviewer.
const { getDeps } = require('./deps');
const { laneFromAnswers } = require('./rejudge');
const { reaskAnswers, pool } = require('./reask');
const { pYes, contextNeedRequest, readAnswers } = require('./jev');

const firstReadQuotes = values => Object.fromEntries(Object.entries(values.evidence || {}).map(([id, e]) => [id, e.secondLook ? [] : e.quotes || []]));

// contextCheck (Nov 3): a pick waiting only on its context line is asked the contextNeed question (JEV); with no dated
// word for a group of people it is resumed with needsContextLine off, and routeAfterAsk records it.
async function releaseContextOnly(runs, rows, { dryRun }) {
  const { jev, rules, settings } = getDeps();
  const due = rows.filter(({ v }) => v.lane === 'pick' && v.flags?.needsContextLine && !v.flags.mentionsEnslaved && !v.human);
  const errors = [];
  let released = 0;
  if (dryRun) return { contextChecked: due.length, contextReleased: 0, errors };
  const results = await pool(due, settings.jevConcurrency || 4, async ({ v }) => {
    try {
      const req = contextNeedRequest(v.letter, v.flags, rules);
      return pYes(readAnswers(await jev(req), req).q_context_need);
    } catch (e) { errors.push(e.message); return null; }
  });
  for (const [i, { row, v }] of due.entries()) {
    if (results[i] == null || results[i] >= settings.contextNeed) continue;
    await runs.resume(row.threadId, { interruptId: row.interruptId, answer: { action: 'resort', flags: { ...v.flags, needsContextLine: false } } });
    released++;
  }
  return { contextChecked: due.length, contextReleased: released, errors };
}

// refresh: also resume a letter that still asks but whose reasons changed, so its card shows the current ones
async function resortQueue(runs, { dryRun = false, reask = [], reaskMin = 0.10, contextCheck = false, refresh = false } = {}) {
  const { settings } = getDeps();
  const waiting = [];
  const rows = [];
  for (const row of runs.queue()) {
    if (row.kind !== 'letter' || !row.threadId.startsWith('letter:')) continue;
    const t = await runs.getThread(row.threadId);
    const v = t?.values;
    if (v) rows.push({ row, v });
    // asks, and (when re-asking) picks waiting only on their context line: a reworded out rule can reject those too
    const waitingPick = v?.lane === 'pick' && v.flags?.needsContextLine && reask.length;
    if (!v || !(v.lane === 'ask' || waitingPick) || !v.jev || v.human) continue;
    waiting.push({ row, v, reasked: reask.some(id => (pYes(v.jev[`q_${id}`]) ?? 0) >= reaskMin) });
  }
  const errors = [];
  if (reask.length && !dryRun) {
    await pool(waiting.filter(w => w.reasked), settings.jevConcurrency || 4, async w => {
      try { w.fresh = await reaskAnswers(w.v, reask); } catch (e) { errors.push(`${w.row.threadId}: ${e.message}`); w.reasked = false; }
    });
  }
  const moved = {};
  let resumed = 0;
  for (const w of waiting) {
    const jev = { ...w.v.jev, ...(w.fresh || {}) };
    const { lane, reasons } = laneFromAnswers({ jev, flags: w.v.flags, quotes: firstReadQuotes(w.v) }, settings);
    const reasonsChanged = refresh && JSON.stringify(reasons) !== JSON.stringify(w.v.reasons || []);
    if (lane === w.v.lane && !w.fresh && !reasonsChanged) continue;
    const to = lane === 'pick' && w.v.gate?.missing?.length ? 'needs-facts' : lane;
    if (lane !== w.v.lane) moved[to] = (moved[to] || 0) + 1;
    if (dryRun) continue;
    await runs.resume(w.row.threadId, { interruptId: w.row.interruptId, answer: { action: 'resort', ...(w.fresh ? { jev: w.fresh } : {}) } });
    resumed++;
  }
  if (contextCheck) {
    const c = await releaseContextOnly(runs, rows, { dryRun });
    return { looked: waiting.length, reasked: waiting.filter(w => w.fresh).length, wouldReask: waiting.filter(w => w.reasked).length, moved, resumed, contextChecked: c.contextChecked, contextReleased: c.contextReleased, errors: [...errors, ...c.errors], dryRun };
  }
  return { looked: waiting.length, reasked: waiting.filter(w => w.fresh).length, wouldReask: waiting.filter(w => w.reasked).length, moved, resumed, errors, dryRun };
}

module.exports = { resortQueue };

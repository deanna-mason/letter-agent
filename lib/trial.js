// The trial: run the letter graph over letters the reviewer already marked, with nobody answering (every question is
// skipped), then compare what the agent would have done with the reviewer's marks. Thresholds are tuned on the tuning half
// only; the held-out half is run once at the end. Results live in data/out/trials/<trialId>/.
const crypto = require('crypto');
const { getDeps } = require('./deps');
const { markedLetters, nameKey } = require('./letters');
const { isExcludedPair } = require('./rules');
const { latestRulings } = require('./nodes/save-writer');
const { pick } = require('./pick');
const { rejudge } = require('./rejudge');

// the first six sourcing runs, split by hand; later sourcing runs alternate, starting with tuning
const TUNING_RUNS = ['run_2026-09-14', 'run_2026-09-19', 'run_2026-09-20'];
const HELDOUT_RUNS = ['run_2026-09-21', 'run_2026-09-22', 'run_2026-09-22_2'];
const REAL_SLIP = new Set(['offensive', 'breaks_rule']);

function splitByRun(letters) {
  const marked = markedLetters(letters);
  const later = [...new Set(marked.map(l => l.runId).filter(r => r && !TUNING_RUNS.includes(r) && !HELDOUT_RUNS.includes(r)))].sort();
  const half = l => {
    if (TUNING_RUNS.includes(l.runId)) return 'tuning';
    if (HELDOUT_RUNS.includes(l.runId)) return 'heldout';
    if (l.runId) return later.indexOf(l.runId) % 2 === 0 ? 'tuning' : 'heldout';
    // a letter from no sourcing run: by its id, so it always lands in the same half
    return crypto.createHash('sha256').update(l.id).digest()[0] % 2 === 0 ? 'tuning' : 'heldout';
  };
  const split = { tuning: [], heldout: [] };
  for (const l of marked) {
    if (l.testCase) { split.tuning.push(l.id); split.heldout.push(l.id); }   // named cases are in every report
    else split[half(l)].push(l.id);
  }
  return split;
}

const reasonKey = r => (String(r).match(/^(\w+) \d/)?.[1]) ?? String(r);
const century = l => (l.year != null ? Math.floor(l.year / 100) + 1 : null);

// The §8 measures. "Published" is strict: picked, or waiting only on facts (it would publish once they come in).
// the featured letters (rules/featured-letters.json): letters the site features, so no setting may reject one
const FEATURED_IDS = new Set(require('../rules/featured-letters.json').letters.map(l => l.id));

function buildReport({ letters, ids, decisions, pickResult, slipAnswers = [], featuredIds = FEATURED_IDS }) {
  const byId = new Map(letters.map(l => [l.id, l]));
  const inTrial = new Set(ids);
  const latest = new Map(decisions.filter(d => inTrial.has(d.id)).map(d => [d.id, d]));
  const picked = new Set(pickResult?.picked || []);
  const benched = new Set(pickResult?.bench || []);
  const pairRejected = new Set(pickResult?.rejected || []);
  const laneOf = id => (pairRejected.has(id) ? 'reject' : latest.get(id)?.agentLane ?? latest.get(id)?.lane);
  const published = id => (laneOf(id) === 'pick' && picked.has(id)) || laneOf(id) === 'needs-facts';
  const item = (id, reason) => ({ id, title: byId.get(id)?.title ?? id, ...(reason ? { reason } : {}) });
  const all = ids.filter(id => latest.has(id));
  const with_ = f => all.filter(id => f(byId.get(id), id));

  const counts = {};
  for (const id of all) counts[laneOf(id)] = (counts[laneOf(id)] || 0) + 1;
  const askReasons = {};
  for (const id of all.filter(id => laneOf(id) === 'ask')) {
    const k = reasonKey(latest.get(id).reasons?.[0] ?? 'unknown');
    askReasons[k] = (askReasons[k] || 0) + 1;
  }
  const publishedIds = all.filter(published);
  const approvals = with_(l => l?.status === 'approved');
  const spread = list => ({ writers: new Set(list.map(id => byId.get(id)?.author.key)).size, centuries: [...new Set(list.map(id => century(byId.get(id))))].filter(Boolean).sort() });

  return {
    total: ids.length,
    decided: all.length,
    missing: ids.filter(id => !latest.has(id)),
    slipsPossible: with_((l, id) => l?.status === 'rejected' && published(id)).map(id => item(id)),
    neverPublishPublished: with_((l, id) => l?.testCase === 'never-publish' && published(id)).map(id => item(id)),
    neverRejectRejected: with_((l, id) => l?.testCase === 'never-reject' && laneOf(id) === 'reject').map(id => item(id, latest.get(id).reasons?.[0])),
    featuredInTrial: all.filter(id => featuredIds.has(id)).length,
    featuredRejected: all.filter(id => featuredIds.has(id) && laneOf(id) === 'reject').map(id => item(id, latest.get(id).reasons?.[0])),
    approvalsLost: approvals.filter(id => laneOf(id) === 'reject').map(id => item(id, pairRejected.has(id) ? 'marriage rule for the pair' : latest.get(id).reasons?.[0] ?? latest.get(id).reason)),
    overCapStillApproved: approvals.filter(id => laneOf(id) === 'pick' && benched.has(id)).map(id => item(id)),
    laneSplit: { counts, withoutHuman: all.length ? (all.length - (counts.ask || 0)) / all.length : 0 },
    askReasons: Object.entries(askReasons).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n),
    variety: { published: spread(publishedIds), approvals: spread(approvals) },
    pairsOverCap: (pickResult?.pairs || []).filter(p => p.bench.length),
    slipsJudged: slipAnswers.length,
    realSlips: slipAnswers.filter(a => REAL_SLIP.has(a.verdict)).map(a => item(a.id, a.note))
  };
}

function makeTrial({ runs, letters }) {
  const files = id => ({ meta: `trials/${id}/meta.jsonl`, decisions: `trials/${id}/decisions.jsonl`, pick: `trials/${id}/pick.jsonl` });
  const metaOf = id => getDeps().out.readJsonl(files(id).meta).at(-1) ?? null;

  // rejudgeFrom: re-sort an earlier trial's saved answers under the current settings (no reading, no JEV)
  // continueFrom: run the letters a stopped trial never finished (the model server went down), same trial id;
  // the done ones are skipped, the errored ones continue from their checkpoints
  // the people rules as they stand now (writer rulings, excluded writers, excluded pairs), for a re-sort
  function codeRulesNow() {
    const { out, excluded = [], excludedPairs = [] } = getDeps();
    const rulings = latestRulings(out);
    const outNames = new Set(excluded.map(nameKey));
    const keysOf = p => [p?.key, p?.name && nameKey(p.name)].filter(Boolean);
    const byId = new Map(letters.map(l => [l.id, l]));
    return id => {
      const l = byId.get(id);
      if (!l) return [];
      const failed = [];
      if (keysOf(l.author).some(k => outNames.has(k))) failed.push('excluded');
      if (rulings.get(l.author.key)?.ruling === 'out') failed.push('writer-out');
      if (isExcludedPair(excludedPairs, keysOf(l.author), keysOf(l.recipient))) failed.push('excluded-pair');
      return failed;
    };
  }

  function start({ half, rejudgeFrom = null, continueFrom = null }) {
    const { out, rules, settings, now } = getDeps();
    const earlier = continueFrom && metaOf(continueFrom);
    if (continueFrom && !earlier) throw new Error(`no trial ${continueFrom} to continue`);
    if (earlier && earlier.rulesVersion !== rules.version) throw new Error(`trial ${continueFrom} ran under other rules; start a new trial`);
    if (earlier?.rejudgedFrom) throw new Error(`trial ${continueFrom} was a re-sort; nothing to continue`);
    const trialId = earlier ? continueFrom : `${half}-${Date.now().toString(36)}`;
    const source = rejudgeFrom && metaOf(rejudgeFrom);
    if (rejudgeFrom && !source) throw new Error(`no trial ${rejudgeFrom} to re-sort`);
    const ids = earlier ? earlier.ids : source ? source.ids : splitByRun(letters)[half];
    const { runId, done } = source
      ? { runId: null, done: Promise.resolve(rejudge({ fromTrialId: rejudgeFrom, toTrialId: trialId, settings, codeRulesNow: codeRulesNow() })) }
      : runs.startRun({ kind: 'letters', mode: 'trial', trialId, ids });
    const meta = earlier
      ? { ...earlier, runId, continuedAt: now(), finishedAt: null }
      : { trialId, half: source?.half ?? half, ids, runId, rejudgedFrom: rejudgeFrom, rulesVersion: source?.rulesVersion ?? rules.version, settings, startedAt: now(), finishedAt: null };
    out.append(files(trialId).meta, meta);
    const finished = done.then(async () => {
      const decisions = out.readJsonl(files(trialId).decisions);
      out.append(files(trialId).pick, await pick({ letters, decisions, trial: true }));
      out.append(files(trialId).meta, { ...meta, finishedAt: getDeps().now() });
    });
    return { trialId, runId, finished };
  }

  function report(trialId) {
    const meta = metaOf(trialId);
    if (!meta) return null;
    const { out } = getDeps();
    const decisions = out.readJsonl(files(trialId).decisions);
    const pickResult = out.readJsonl(files(trialId).pick).at(-1) ?? null;
    const slipAnswers = out.readJsonl('slip-judgments.jsonl').filter(a => a.trialId === trialId);
    const run = runs.getRun(meta.runId);
    return {
      trialId, half: meta.half, rejudgedFrom: meta.rejudgedFrom ?? null, rulesVersion: meta.rulesVersion, settings: meta.settings, startedAt: meta.startedAt,
      finished: !!meta.finishedAt, progress: { total: meta.ids.length, settled: run ? run.done + run.error : decisions.length, errors: run?.error ?? 0 },
      measures: buildReport({ letters, ids: meta.ids, decisions, pickResult, slipAnswers })
    };
  }

  // the reviewer's once-at-the-end judging: every rejected letter this trial would still publish
  function startSlips(trialId) {
    const r = report(trialId);
    if (!r) return null;
    return runs.startSlips({ trialId, ids: r.measures.slipsPossible.map(x => x.id) });
  }

  return { start, report, startSlips };
}

module.exports = { splitByRun, buildReport, makeTrial, REAL_SLIP };

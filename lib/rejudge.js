// Tuning without rereading: every trial decision keeps JEV's answers, the quotes and the flags, so a round
// that only moves a threshold re-sorts those saved answers through the same lane table, with no Claude or JEV calls.
// A change to the rules wording or the prompts still needs a fresh trial (new reads, new answers).
// The lane table here must match judge_letter's; test/rejudge.test.js checks the two agree.
// A re-sort never runs find_passage: the quotes it sees are the first read's (record keeps second-look quotes
// apart), and a letter that only starts asking under new settings has no second look on its card.
const { getDeps } = require('./deps');
const { outRisks, overReject, overAsk, weakestCheck, allAnswered, warningsFor, reasonFor } = require('./judge-helpers');

// quotes: a saved decision's quotes per rule ({ attack: ['…'] }), so reasons and warnings carry them as judge_letter's do
function laneFromAnswers({ jev, flags, quotes = {} }, settings, rules = getDeps().rules) {
  const evidence = Object.fromEntries(Object.entries(quotes || {}).map(([id, qs]) => [id, { quotes: qs || [] }]));
  const warnings = warningsFor(jev, evidence, settings, rules);
  const lane = (l, reasons) => ({ lane: l, reasons, warnings });
  if (!allAnswered(jev)) return lane('ask', ['JEV gave no usable answer']);
  const risks = outRisks(jev, evidence);
  const rejects = overReject(risks, settings);
  const asks = overAsk(risks, settings);
  const weakest = weakestCheck(jev, evidence, settings);
  if (rejects.length) return lane('reject', [reasonFor(rejects[0])]);
  if (asks.length) return lane('ask', asks.map(reasonFor));
  if (flags?.mentionsEnslaved) return lane('ask', ['mentions enslaved people']);
  if (warnings.length) return lane('ask', warnings.map(reasonFor));
  if (weakest.p < settings.checkReject) return lane('reject', [reasonFor(weakest)]);
  if (weakest.p < settings.checkPublish) return lane('ask', [reasonFor(weakest)]);
  return lane('pick', []);
}

// fromTrialId's decisions, re-sorted under `settings`, written as trial toTrialId.
// codeRulesNow (letter id -> the code rules it fails today): a writer ruled out, an excluded writer or an excluded
// pair added since the trial ran rejects the letter here too, as the gate would on a fresh run.
// Those are decisions, not reads, so no new reading is needed.
function rejudge({ fromTrialId, toTrialId, settings = getDeps().settings, codeRulesNow = null }) {
  const { out, now, rules } = getDeps();
  const saved = out.readJsonl(`trials/${fromTrialId}/decisions.jsonl`);
  // saved answers are only comparable under the rules they were given for (a wording change, or a new question)
  const other = saved.find(d => d.rulesVersion && d.rulesVersion !== rules.version);
  if (other) throw new Error(`trial ${fromTrialId} used rules ${other.rulesVersion}, not ${rules.version}: re-sorting needs a fresh trial`);
  const result = saved.map(d => {
    // a fact rule that failed, or a letter the reader couldn't read, stays where it was: no answers to re-sort
    const gateFailed = d.gate?.failed?.length;
    if (gateFailed || !d.jev) return { ...d, threadId: d.threadId.replace(`trial:${fromTrialId}:`, `trial:${toTrialId}:`), rejudgedFrom: fromTrialId };
    let { lane, reasons, warnings } = laneFromAnswers(d, settings, rules);
    const failsNow = codeRulesNow?.(d.id) ?? [];
    if (failsNow.length) { lane = 'reject'; reasons = failsNow.map(f => `code rule: ${f}`); }
    if (lane === 'pick' && d.gate?.missing?.length) lane = 'needs-facts';
    return { ...d, threadId: d.threadId.replace(`trial:${fromTrialId}:`, `trial:${toTrialId}:`), warnings, lane: lane === 'pick' || lane === 'needs-facts' ? lane : d.lane === 'ask' ? 'ask' : lane, agentLane: lane, reasons, settings, rejudgedFrom: fromTrialId, at: now() };
  });
  for (const d of result) out.append(`trials/${toTrialId}/decisions.jsonl`, d);
  return result;
}

module.exports = { laneFromAnswers, rejudge };

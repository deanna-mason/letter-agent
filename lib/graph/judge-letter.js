// judge_letter (JEV): sixteen yes/no questions in one request, then the lane from the thresholds.
// The order matters: anything that could be offensive is decided before the letter checks.
const { getDeps } = require('../deps');
const { letterRequest, readAnswers } = require('../jev');
const { outRisks, overReject, overAsk, weakestCheck, allAnswered, warningsFor, reasonFor } = require('../judge-helpers');

async function judgeLetterNode(state) {
  const { jev, rules, settings } = getDeps();

  let answers = null;
  let problem = 'an answer was missing';
  try {
    const request = letterRequest(state.letter, state.evidence, state.writer, rules);
    answers = readAnswers(await jev(request), request);
  } catch (error) {
    problem = error.message;
  }

  // shown on the card whatever the lane (a warning JEV did answer counts even when another answer is missing)
  const warnings = warningsFor(answers, state.evidence, settings, rules);

  // 1. no usable answer from JEV: the reviewer decides
  if (!allAnswered(answers)) {
    return { jev: answers, lane: 'ask', reasons: ['JEV gave no usable answer'], warnings, trace: [`judge_letter: no usable answer (${problem}) -> ask`] };
  }

  const risks = outRisks(answers, state.evidence);   // out rules, nearest the line first
  const rejects = overReject(risks, settings);   // a rule's own lines (settings.askOnly, settings.outAskFor)
  const asks = overAsk(risks, settings);
  const weakest = weakestCheck(answers, state.evidence, settings);   // a check's own line (settings.checkPublishFor)

  let lane = 'pick';
  let reasons = [];
  if (rejects.length) {
    // 2. clearly breaks a rule
    lane = 'reject';
    reasons = [reasonFor(rejects[0])];
  } else if (asks.length) {
    // 3. any chance of breaking a rule
    lane = 'ask';
    reasons = asks.map(reasonFor);
  } else if (state.flags?.mentionsEnslaved) {
    // 4. always to the reviewer
    lane = 'ask';
    reasons = ['mentions enslaved people'];
  } else if (warnings.length) {
    // 4b. a hard scene: no rule broken, but the reviewer decides, warned
    lane = 'ask';
    reasons = warnings.map(reasonFor);
  } else if (weakest.p < settings.checkReject) {
    // 5a. clearly fails a letter check (off until the reviewer turns it on)
    lane = 'reject';
    reasons = [reasonFor(weakest)];
  } else if (weakest.p < settings.checkPublish) {
    // 5b. a weak letter check
    lane = 'ask';
    reasons = [reasonFor(weakest)];
  }
  // 6. otherwise: pick

  return { jev: answers, lane, reasons, warnings, trace: [`judge_letter: ${lane}${reasons.length ? ` (${reasons[0]})` : ''}`] };
}

module.exports = { judgeLetterNode };

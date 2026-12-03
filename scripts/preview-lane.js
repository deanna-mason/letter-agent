// For the preview only: the lane and reasons judge_letter would give saved JEV answers (the re-sorter's table).
// The saved sample is from Oct 29, before the hard-scene question existed: an unasked warning counts as no warning
// here, and the card shows it as "–".
const { laneFromAnswers } = require('../lib/rejudge');
const { loadRules, loadSettings, WARN_IDS } = require('../lib/rules');

function judgeLane({ jev, flags }) {
  const filled = { ...jev };
  for (const id of WARN_IDS) if (jev && !(`q_${id}` in jev)) filled[`q_${id}`] = { noul: 0 };
  return laneFromAnswers({ jev: filled, flags }, loadSettings(), loadRules());
}

module.exports = { judgeLane };

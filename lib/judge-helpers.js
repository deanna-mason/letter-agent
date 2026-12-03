// Small readers of JEV's answers, for judge_letter: which out rule is nearest the line, which check is weakest,
// which warnings apply.
const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('./rules');
const { pYes } = require('./jev');

const item = (answers, evidence, id) => ({ id, p: pYes(answers?.[`q_${id}`]), quote: evidence?.[id]?.quotes?.[0] ?? null });

// every out rule with its probability of "yes, it breaks the rule", highest first
const outRisks = (answers, evidence) => OUT_RULE_IDS.map(id => item(answers, evidence, id)).sort((a, b) => b.p - a.p);

// a rule's own lines: a rule in settings.askOnly never rejects a letter by itself (at or over its ask line it goes
// to the reviewer), settings.outAskFor gives a rule its own ask line instead of outAsk, and settings.outRejectFor
// its own reject line instead of outReject (not_a_letter rejects at 0.25: JEV's scale runs low on it, Nov 2).
// With settings.rejectNeedsQuote, a rule the reader found no passage for can only ask, never reject: JEV alone
// can score a letter's topic (wasps eating caterpillars) rather than anything the letter says.
const askLine = (id, settings) => settings.outAskFor?.[id] ?? settings.outAsk;
const rejectLine = (id, settings) => settings.askOnly?.includes(id) ? Infinity : settings.outRejectFor?.[id] ?? settings.outReject;
// the out rules over their reject line, and over their ask line (highest first, as outRisks gives them)
const overReject = (risks, settings) => risks.filter(r => r.p >= rejectLine(r.id, settings) && (r.quote || !settings.rejectNeedsQuote));
const overAsk = (risks, settings) => risks.filter(r => r.p >= askLine(r.id, settings));

// the letter check with the lowest probability of "yes". settings.checkPublishFor gives a check its own publish line
// (easy_to_follow passes at 0.60, Nov 2: its scores didn't separate the reviewer's keeps from their rejects): a check
// at or over its own line counts as passing, so it can't be the weak one.
const passesOwnLine = (c, settings) => settings?.checkPublishFor?.[c.id] != null && c.p != null && c.p >= settings.checkPublishFor[c.id];
const weakestCheck = (answers, evidence, settings) => {
  const all = CHECK_IDS.map(id => item(answers, evidence, id));
  const weak = all.filter(c => !passesOwnLine(c, settings));
  return (weak.length ? weak : all.map(c => ({ ...c, p: 1 }))).sort((a, b) => a.p - b.p)[0];
};

const allAnswered = answers => !!answers && [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS].every(id => pYes(answers[`q_${id}`]) != null);

// the warnings at or over settings.warnAsk, each with its card text (rules.warn) and the reader's quote
const warningsFor = (answers, evidence, settings, rules) => WARN_IDS.map(id => item(answers, evidence, id))
  .filter(w => w.p != null && w.p >= settings.warnAsk)
  .map(w => ({ ...w, text: rules.warn.find(r => r.id === w.id).warning }));

// a decision judged before a warning question existed was never asked it: it can't be proposed until it runs again
const askedEveryWarning = d => WARN_IDS.every(id => !!d?.jev && `q_${id}` in d.jev);

// a live pick the agent made alone that was never asked every warning: the next letter batch runs it again
const stalePick = d => d?.lane === 'pick' && !d.mark && !d.human && !askedEveryWarning(d);

// the flagged rules a letter on its way to the reviewer has no passage for: out rules at or over their ask line, and
// warnings at or over warnAsk, with no quote from the reader. find_passage takes a second look for these.
const passagesWanted = (state, settings) => {
  if (state.lane !== 'ask' || state.passageLooked || !state.jev) return [];
  const ev = state.evidence || {};
  const noQuote = r => r.p != null && !r.quote;
  const outs = overAsk(outRisks(state.jev, ev), settings).filter(noQuote).map(r => r.id);
  const warns = WARN_IDS.map(id => item(state.jev, ev, id)).filter(w => w.p != null && w.p >= settings.warnAsk).filter(noQuote).map(w => w.id);
  return [...outs, ...warns];
};

const reasonFor = ({ id, p, quote }) => `${id} ${p.toFixed(2)}${quote ? `: "${quote}"` : ''}`;

module.exports = { outRisks, overReject, overAsk, passagesWanted, weakestCheck, allAnswered, warningsFor, askedEveryWarning, stalePick, reasonFor };

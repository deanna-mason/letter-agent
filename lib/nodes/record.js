// record (code): the letter's decision, appended once per thread. The reviewer's answer is final when they gave one.
// A reject gets an r line now; a pick gets its a line from the picking step (or waits as needs-facts).
const { getDeps } = require('../deps');
const { formatMarkLine } = require('../marks');
const { claudeModel, JEV_MODEL } = require('../config');

const HUMAN_MARK = { approve: 'a', reject: 'r', hold: 'h', skip: null };
// once the reviewer has answered, the lane is theirs (JEV's stays as agentLane, for the trial)
const HUMAN_LANE = { approve: 'approved', reject: 'reject', hold: 'held', skip: 'ask' };

async function recordNode(state, config) {
  const { out, rules, settings, now } = getDeps();
  const threadId = config?.configurable?.thread_id ?? state.letter.id;
  // a trial thread (trial:<id>:letter:<cand>) writes only to its trial folder: its letters are already marked
  const trialId = threadId.startsWith('trial:') ? threadId.split(':')[1] : null;
  const decisionsFile = trialId ? `trials/${trialId}/decisions.jsonl` : 'decisions.jsonl';
  // a graph run never records twice, but a re-run batch could reach here again: write nothing the second time
  if (out.readJsonl(decisionsFile).some(d => d.threadId === threadId)) return {};

  const human = state.human ?? null;
  // an answer that isn't one of the reviewer's must not be filed as anything: the thread errors and stays visible
  if (human && !Object.hasOwn(HUMAN_MARK, human.action)) throw new Error(`"${human.action}" is not an answer (approve, reject, hold or skip)`);
  const humanAnswer = human && human.action !== 'skip';
  let agentLane = state.lane ?? 'ask';
  if (agentLane === 'pick' && state.gate?.missing?.length) agentLane = 'needs-facts';
  const lane = human ? HUMAN_LANE[human.action] : agentLane;
  const mark = humanAnswer ? HUMAN_MARK[human.action] : (lane === 'reject' ? 'r' : null);
  const by = humanAnswer ? 'human' : 'agent';
  const reason = humanAnswer ? (human.reason || `${human.action} in review`) : (state.reasons || []).join('; ');

  const decision = {
    threadId, id: state.letter.id, lane, agentLane, mark, by, reason,
    reasons: state.reasons || [], human, gate: state.gate ?? null, jev: state.jev ?? null,
    // first-read quotes only: judge_letter decided the lane from these, so a re-sort must see the same ones.
    // find_passage's second-look quotes are kept apart (they explain the card; they never decided a lane).
    quotes: Object.fromEntries(Object.entries(state.evidence || {}).map(([k, v]) => [k, v.secondLook ? [] : v.quotes])),
    secondLookQuotes: Object.fromEntries(Object.entries(state.evidence || {}).filter(([, v]) => v.secondLook).map(([k, v]) => [k, v.quotes])),
    flags: state.flags ?? null, warnings: state.warnings ?? [], contextLine: state.contextLine ?? null,
    rulesVersion: rules.version, settings, models: { llm: claudeModel(), jev: JEV_MODEL }, at: now()
  };
  if (trialId) {
    out.append(decisionsFile, decision);
    return { decision };
  }
  // the mark goes first; if a crash lands between the two lines, the re-run sees the mark and doesn't repeat it
  const line = mark && formatMarkLine({ mark, letter: state.letter, by, reason });
  if (line && !out.readLines('agent-marks.txt').some(l => l.startsWith(`${mark}  ${state.letter.id} `))) out.appendLine('agent-marks.txt', line);
  out.append(decisionsFile, decision);
  if (state.contextLine || human?.contextLine) {
    out.append('context-lines.jsonl', { id: state.letter.id, draft: state.contextLine?.text ?? null, pYes: state.contextLine?.pYes ?? null,
      text: human?.contextLine ?? state.contextLine?.text, by: human?.contextLine ? 'human' : 'agent', approved: humanAnswer && human.action === 'approve', at: decision.at });
  }
  return { decision };
}

module.exports = { recordNode };

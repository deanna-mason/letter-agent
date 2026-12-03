// The reviewer's once-at-the-end judging (§8): for each letter the reviewer rejected that the agent would still publish,
// "Would you approve this today?" One small interrupt graph, one thread per letter (slip:<trialId>:<cand_id>).
// Only "offensive" and "breaks a rule" count as real slips; the reviewer's answers are saved as their reasons.
const { Annotation, StateGraph, START, END, interrupt } = require('@langchain/langgraph');
const { getDeps } = require('./deps');
const { letterCard } = require('./cards');

const SLIP_VERDICTS = ['offensive', 'breaks_rule', 'not_for_me', 'would_approve'];

const SlipState = Annotation.Root({ letter: Annotation(), trialId: Annotation(), answer: Annotation() });

async function askSlipNode(state) {
  const card = letterCard({ letter: state.letter, reasons: [], gate: {} });
  return { answer: interrupt({ kind: 'slip', card }) };
}

async function saveSlipNode(state) {
  const { out, now } = getDeps();
  if (!SLIP_VERDICTS.includes(state.answer?.verdict)) throw new Error(`"${state.answer?.verdict}" is not a slip verdict`);
  out.append('slip-judgments.jsonl', { id: state.letter.id, trialId: state.trialId, verdict: state.answer.verdict, note: state.answer.note || null, at: now() });
  return {};
}

function makeSlipGraph(checkpointer) {
  const g = new StateGraph(SlipState);
  g.addNode('ask_slip', askSlipNode);
  g.addNode('save_slip', saveSlipNode);
  g.addEdge(START, 'ask_slip');
  g.addEdge('ask_slip', 'save_slip');
  g.addEdge('save_slip', END);
  return g.compile({ checkpointer });
}

module.exports = { makeSlipGraph, SLIP_VERDICTS };

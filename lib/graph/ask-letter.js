// ask_letter (interrupt): shows the reviewer the letter card and waits for their mark.
// When the answer comes, LangGraph runs this node again from the top, and interrupt() returns the answer.
const { interrupt } = require('@langchain/langgraph');
const { getDeps } = require('../deps');
const { letterCard } = require('../cards');
const { laneFromAnswers } = require('../rejudge');

// the first read's quotes, as judge_letter saw them (find_passage's second look never decides a lane)
const firstReadQuotes = state => Object.fromEntries(Object.entries(state.evidence || {}).map(([id, e]) => [id, e.secondLook ? [] : e.quotes || []]));

async function askLetterNode(state) {
  const answer = interrupt({ kind: 'letter', card: letterCard(state) });

  // not the reviewer: the settings (or one question's wording) changed while the letter waited (Nov 3), so sort JEV's
  // answers again with judge_letter's lane table. Nothing is re-read; answer.jev carries fresh answers for any
  // question that was asked again (resort-queue.js), and the rest are the saved ones. routeAfterAsk sends it on.
  if (answer.action === 'resort') {
    const { settings } = getDeps();
    const jev = { ...state.jev, ...(answer.jev || {}) };
    // answer.flags: the context-line check found no dated word for a group of people (resort-queue.js contextCheck)
    const flags = answer.flags ?? state.flags;
    const { lane, reasons, warnings } = laneFromAnswers({ jev, flags, quotes: firstReadQuotes(state) }, settings);
    return { jev, flags, lane, reasons, warnings, human: null, trace: [`ask_letter: re-sorted -> ${lane}`] };
  }

  return {
    // action: approve | reject | hold | skip (skip = the trial, no person)
    human: { action: answer.action, reason: answer.reason || null, contextLine: answer.contextLine || null, at: getDeps().now() },
    trace: [`ask_letter: ${answer.action}`]
  };
}

module.exports = { askLetterNode };

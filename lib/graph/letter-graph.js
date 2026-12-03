// The letter graph: one thread per letter (letter:<cand_id>).
const { StateGraph, START, END } = require('@langchain/langgraph');
const { LetterState } = require('./letter-state');
const { gateFactsNode } = require('../nodes/gate-facts');
const { readLetterNode } = require('../nodes/read-letter');
const { judgeLetterNode } = require('./judge-letter');
const { findPassageNode } = require('../nodes/find-passage');
const { writeContextLineNode } = require('../nodes/write-context-line');
const { askLetterNode } = require('./ask-letter');
const { recordNode } = require('../nodes/record');
const { routeAfterGate, routeAfterRead, routeLetter, routeAfterContext, routeAfterAsk } = require('./routing');

function buildLetterGraph(checkpointer) {
  const workflow = new StateGraph(LetterState);

  workflow.addNode('gate_facts', gateFactsNode);
  workflow.addNode('read_letter', readLetterNode);
  workflow.addNode('judge_letter', judgeLetterNode);
  workflow.addNode('find_passage', findPassageNode);
  workflow.addNode('write_context_line', writeContextLineNode);
  workflow.addNode('ask_letter', askLetterNode);
  workflow.addNode('record', recordNode);

  workflow.addEdge(START, 'gate_facts');
  workflow.addConditionalEdges('gate_facts', routeAfterGate, ['record', 'read_letter']);
  workflow.addConditionalEdges('read_letter', routeAfterRead, ['judge_letter', 'read_letter', 'ask_letter']);
  workflow.addConditionalEdges('judge_letter', routeLetter, ['record', 'find_passage', 'write_context_line', 'ask_letter']);
  workflow.addConditionalEdges('find_passage', routeLetter, ['record', 'write_context_line', 'ask_letter']);
  workflow.addConditionalEdges('write_context_line', routeAfterContext, ['record', 'ask_letter']);
  workflow.addConditionalEdges('ask_letter', routeAfterAsk, ['record', 'ask_letter']);
  workflow.addEdge('record', END);

  return workflow.compile({ checkpointer });
}

module.exports = { buildLetterGraph };

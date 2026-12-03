// The writer graph: one thread per writer (writer:<author_key>).
const { StateGraph, START, END } = require('@langchain/langgraph');
const { WriterState } = require('./writer-state');
const { gatherWriterNode } = require('../nodes/gather-writer');
const { researchWriterNode } = require('../nodes/research-writer');
const { judgeWriterNode } = require('./judge-writer');
const { askWriterNode } = require('./ask-writer');
const { saveWriterNode } = require('../nodes/save-writer');
const { routeWriter } = require('./routing');

function buildWriterGraph(checkpointer) {
  const workflow = new StateGraph(WriterState);

  workflow.addNode('gather_writer', gatherWriterNode);
  workflow.addNode('research_writer', researchWriterNode);
  workflow.addNode('judge_writer', judgeWriterNode);
  workflow.addNode('ask_writer', askWriterNode);
  workflow.addNode('save_writer', saveWriterNode);

  workflow.addEdge(START, 'gather_writer');
  workflow.addEdge('gather_writer', 'research_writer');
  workflow.addEdge('research_writer', 'judge_writer');
  workflow.addConditionalEdges('judge_writer', routeWriter, ['save_writer', 'ask_writer']);
  workflow.addEdge('ask_writer', 'save_writer');
  workflow.addEdge('save_writer', END);

  return workflow.compile({ checkpointer });
}

module.exports = { buildWriterGraph };

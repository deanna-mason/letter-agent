// ask_writer (interrupt): shows the reviewer the writer card and waits for their ruling.
// When the answer comes, LangGraph runs this node again from the top, and interrupt() returns the answer.
const { interrupt } = require('@langchain/langgraph');
const { writerCard } = require('../cards');

async function askWriterNode(state) {
  const answer = interrupt({ kind: 'writer', card: writerCard(state) });

  return {
    human: { ruling: answer.ruling, reason: answer.reason || null },
    trace: [`ask_writer: the reviewer ruled ${answer.ruling}`]
  };
}

module.exports = { askWriterNode };

// The writer graph's state: what every writer node reads, and how each node's return value is merged in.
const { Annotation } = require('@langchain/langgraph');

const WriterState = Annotation.Root({
  writer: Annotation(),     // { key, name, died, letterIds, titles }
  note: Annotation(),       // research_writer's sourced note
  jev: Annotation(),        // judge_writer's answer: { choice, probabilities, confidence } or null
  human: Annotation(),      // the reviewer's answer from ask_writer: { ruling, reason }
  ruling: Annotation(),     // what save_writer wrote
  trace: Annotation({
    default: () => [],
    reducer: (a, b) => a.concat(b)
  })
});

module.exports = { WriterState };

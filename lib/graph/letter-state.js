// The letter graph's state: what every letter node reads, and how each node's return value is merged in.
const { Annotation } = require('@langchain/langgraph');

const LetterState = Annotation.Root({
  letter: Annotation(),       // the letter from data/letters.json
  writer: Annotation(),       // its writer's ruling (the runner puts it in)
  gate: Annotation(),         // gate_facts: { pass, failed, missing }
  evidence: Annotation(),     // read_letter: quotes for and against, per rule
  flags: Annotation(),        // read_letter: { mentionsEnslaved, needsContextLine, datedWords }
  readOk: Annotation(),
  jev: Annotation(),          // judge_letter: JEV's answers, one per rule, check and warning
  passageLooked: Annotation(), // find_passage: true once the second look for missing passages is done
  lane: Annotation(),         // 'reject' | 'ask' | 'pick'
  // replaced, not added to: one node decides them (gate_facts or judge_letter), and a re-sort swaps them (Nov 3)
  reasons: Annotation({
    default: () => [],
    reducer: (a, b) => b
  }),
  warnings: Annotation(),     // judge_letter: hard-scene warnings for the card: [{ id, p, quote, text }]
  contextLine: Annotation(),  // write_context_line: { text, pYes, ok } or null
  human: Annotation(),        // the reviewer's answer from ask_letter: { action, reason, contextLine, at }
  decision: Annotation(),     // what record wrote
  tries: Annotation({
    default: () => 0,
    reducer: (a, b) => b
  }),
  trace: Annotation({
    default: () => [],
    reducer: (a, b) => a.concat(b)
  })
});

module.exports = { LetterState };

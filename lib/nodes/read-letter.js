// read_letter (Claude): for each rule and check, the strongest quotes for and against, plus the flags.
// The whole letter is read (the earlier model server read only the first 48,000 characters, so a letter offensive only near its end
// could pass). Code keeps only quotes that are really in the letter. readOk is false on a failed call, a bad report,
// or a report with no verifiable quote at all; routeAfterRead then retries or sends the letter to the reviewer.
const { SystemMessage, HumanMessage } = require('@langchain/core/messages');
const { tool } = require('@langchain/core/tools');
const { z } = require('zod');
const { getDeps } = require('../deps');
const { verifyQuote } = require('../quotes');
const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('../rules');
const prompts = require('../prompts');
const { ModelDownError, isModelDown } = require('../model-down');

// a code backstop for the reader: any of these words means the letter goes to the reviewer with a context line
const ENSLAVED = /\b(enslav\w*|slaves?|slavery|slave-?holders?|negro(es)?)\b/i;

const schema = z.object({
  evidence: z.array(z.object({
    rule: z.enum([...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS]),
    for: z.array(z.string()).default([]),
    against: z.array(z.string()).default([]),
    note: z.string().default('')
  })),
  mentionsEnslaved: z.boolean(),
  needsContextLine: z.boolean(),
  datedWords: z.array(z.string()).default([])
});

const reportTool = tool(async () => 'ok', { name: 'report_evidence', description: 'Report the quotes and flags for this letter. Call once.', schema });

async function readLetterNode(state) {
  const { model, rules } = getDeps();
  const tries = (state.tries ?? 0) + 1;
  const { letter } = state;
  const fail = why => ({ readOk: false, tries, trace: [`read_letter: try ${tries} failed (${why})`] });
  try {
    const reply = await model.bindTools([reportTool], { tool_choice: 'report_evidence' })
      .invoke([new SystemMessage(prompts.read(rules)), new HumanMessage(prompts.readInput(letter))]);
    const call = (reply.tool_calls || []).find(c => c.name === 'report_evidence');
    if (!call) return fail('no report');
    const parsed = schema.safeParse(call.args);
    if (!parsed.success) return fail('bad report');
    const keep = qs => qs.filter(q => verifyQuote(q, letter.text));
    const evidence = {};
    let verified = 0;
    for (const e of parsed.data.evidence) {
      const quotes = keep(e.for);
      const against = keep(e.against);
      verified += quotes.length + against.length;
      evidence[e.rule] = { quotes, against, note: e.note };
    }
    if (!verified) return fail('no quote found in the letter');
    const { needsContextLine, datedWords } = parsed.data;
    const mentionsEnslaved = parsed.data.mentionsEnslaved || ENSLAVED.test(letter.text);
    return { evidence, flags: { mentionsEnslaved, needsContextLine: needsContextLine || mentionsEnslaved, datedWords }, readOk: true, tries, trace: [`read_letter: ${verified} verified quotes`] };
  } catch (e) {
    if (isModelDown(e)) throw new ModelDownError(e.message);   // nothing decided; the next batch tries again
    return fail(e.message);
  }
}

module.exports = { readLetterNode };

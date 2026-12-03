// find_passage (Claude, whole letter): a second look, only for a letter on its way to the reviewer. JEV flagged a rule (or a warning)
// that the first read found no passage for, so the card would have nothing to mark. Once, a joke about a friend's wife scored
// 0.91 on put_down, and the only marks on the card were about his dogs. The reviewer could read past the problem.
// One call covers every such rule. Quotes are kept only if they are really in the letter, as read_letter does.
// A rule still without a passage is marked noPassage, so the card says "read closely" instead of showing nothing.
// The model server down: throws ModelDownError (the next batch tries again). Any other failure: the letter goes on
// to the reviewer unchanged, with the rules marked noPassage.
const { SystemMessage, HumanMessage } = require('@langchain/core/messages');
const { tool } = require('@langchain/core/tools');
const { z } = require('zod');
const { getDeps } = require('../deps');
const { verifyQuote } = require('../quotes');
const { OUT_RULE_IDS, WARN_IDS } = require('../rules');
const prompts = require('../prompts');
const { ModelDownError, isModelDown } = require('../model-down');
const { passagesWanted } = require('../judge-helpers');

const schema = z.object({
  passages: z.array(z.object({
    rule: z.enum([...OUT_RULE_IDS, ...WARN_IDS]),
    quotes: z.array(z.string()).default([]),
    note: z.string().default('')
  }))
});

const reportTool = tool(async () => 'ok', { name: 'report_passages', description: 'Report the passages for each flagged rule. Call once.', schema });

async function findPassageNode(state) {
  const { model, rules, settings } = getDeps();
  const { letter } = state;
  const ids = passagesWanted(state, settings);
  const byId = Object.fromEntries([...rules.out, ...rules.warn].map(r => [r.id, r]));
  const evidence = { ...(state.evidence || {}) };
  // whatever happens, each wanted rule ends up with its second look recorded
  const settle = (found = {}, notes = {}) => {
    for (const id of ids) {
      const quotes = found[id] || [];
      evidence[id] = { quotes: [], against: [], ...evidence[id], quotes, secondLook: true, noPassage: quotes.length === 0, ...(notes[id] ? { note: notes[id] } : {}) };
    }
    const n = ids.filter(id => found[id]?.length).length;
    // a hard-scene warning built before the second look gets its passage too (the banner above the letter shows it)
    const warnings = (state.warnings || []).map(w => (!w.quote && found[w.id]?.length ? { ...w, quote: found[w.id][0] } : w));
    return { evidence, warnings, passageLooked: true, trace: [`find_passage: found a passage for ${n} of ${ids.length} (${ids.join(', ')})`] };
  };
  try {
    const reply = await model.bindTools([reportTool], { tool_choice: 'report_passages' })
      .invoke([new SystemMessage(prompts.findPassage(rules, ids.map(id => byId[id]))), new HumanMessage(prompts.readInput(letter))]);
    const call = (reply.tool_calls || []).find(c => c.name === 'report_passages');
    const parsed = call && schema.safeParse(call.args);
    if (!parsed?.success) return { ...settle(), trace: ['find_passage: no usable report; the card says to read closely'] };
    const found = {};
    const notes = {};
    for (const p of parsed.data.passages) {
      if (!ids.includes(p.rule)) continue;
      found[p.rule] = [...(found[p.rule] || []), ...p.quotes.filter(q => verifyQuote(q, letter.text))];
      if (p.note) notes[p.rule] = p.note;
    }
    return settle(found, notes);
  } catch (e) {
    if (isModelDown(e)) throw new ModelDownError(e.message);
    return { ...settle(), trace: [`find_passage: failed (${e.message}); the card says to read closely`] };
  }
}

module.exports = { findPassageNode };

// write_context_line (JEV + LLM + JEV): JEV says whether a line is needed; the LLM drafts one line; JEV checks it states facts only.
// ok means JEV's yes is at least settings.contextPass. Model server or JEV down: throws ModelDownError (the next
// batch tries again). Any other failure gives null, and the letter goes to the reviewer.
const { SystemMessage, HumanMessage } = require('@langchain/core/messages');
const { getDeps } = require('../deps');
const { contextRequest, contextNeedRequest, readAnswers, pYes } = require('../jev');
const prompts = require('../prompts');
const { ModelDownError, isModelDown } = require('../model-down');

// Nov 3: a line is only for a dated word for a group of people (or a mention of enslaved people). The reader flags
// any unfamiliar word, so JEV is asked first; under settings.contextNeed, no line is needed and none is drafted.
// JEV giving no answer counts as needed (the reviewer sees the line).
async function lineNeeded(state, jev, rules, settings) {
  if (state.flags?.mentionsEnslaved) return { needed: true };
  const req = contextNeedRequest(state.letter, state.flags, rules);
  const p = pYes(readAnswers(await jev(req), req).q_context_need);
  return { needed: p == null || p >= settings.contextNeed, p };
}

async function writeContextLineNode(state) {
  const { model, jev, rules, settings } = getDeps();
  try {
    const need = await lineNeeded(state, jev, rules, settings);
    if (!need.needed) {
      return { flags: { ...state.flags, needsContextLine: false }, contextLine: null, trace: [`write_context_line: no line needed (group word ${need.p.toFixed(2)})`] };
    }
    const reply = await model.invoke([new SystemMessage(prompts.contextLine(rules)), new HumanMessage(prompts.contextInput(state.letter, state.flags))]);
    const text = String(reply.content || '').trim().replace(/^["']|["']$/g, '');
    if (!text) return { contextLine: null, trace: ['write_context_line: empty draft'] };
    const req = contextRequest(text, state.letter, rules);
    const p = pYes(readAnswers(await jev(req), req).q_context);
    const contextLine = { text, pYes: p, ok: p != null && p >= settings.contextPass };
    return { contextLine, trace: [`write_context_line: drafted (${p == null ? 'JEV gave no answer' : `facts only ${p.toFixed(2)}`})`] };
  } catch (e) {
    if (isModelDown(e)) throw new ModelDownError(e.message);
    return { contextLine: null, trace: [`write_context_line: failed (${e.message})`] };
  }
}

module.exports = { writeContextLineNode };

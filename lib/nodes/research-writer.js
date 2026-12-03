// research_writer (Claude + wikipedia_summary): a short factual note on the writer's conduct, every claim sourced.
// Code drops any claim whose source the tool didn't actually return. Model server down: throws ModelDownError
// (nothing is ruled; the next batch tries again). Any other failure gives an empty note with the error, and
// routeWriter sends a writer with a failed note to the reviewer whatever JEV says.
const { SystemMessage, HumanMessage, ToolMessage } = require('@langchain/core/messages');
const { tool } = require('@langchain/core/tools');
const { z } = require('zod');
const { getDeps } = require('../deps');
const { makeWikipediaTool } = require('../tools/wikipedia');
const prompts = require('../prompts');
const { ModelDownError, WikipediaDownError, isModelDown } = require('../model-down');

const MAX_ROUNDS = 4;   // up to 3 lookups, then the report (the last round may only report)
const REPORT_TRIES = 2; // the report round, asked again once if the model answers in plain words

// the model sometimes sends the claims list as a JSON string; anything else that isn't a list is no claims
const asList = v => {
  if (Array.isArray(v)) return v;
  try { const parsed = JSON.parse(v); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};

const reportTool = tool(async () => 'ok', {
  name: 'report_research',
  description: 'Report the research note. Call once, at the end.',
  schema: z.object({
    summary: z.string(),
    claims: z.array(z.object({ text: z.string(), did: z.string(), source: z.string().describe('the Wikipedia title the tool returned') }))
  })
});

async function researchWriterNode(state, config) {
  const { model, wikipedia, rules, settings } = getDeps();
  const wikiTool = makeWikipediaTool(wikipedia);
  const pages = new Map();   // title -> url, for every page the tool really returned
  let unavailable = null;    // a lookup Wikipedia refused (rate limit, outage), not a page that doesn't exist
  // nothing found because Wikipedia wasn't answering: rule nothing and try again next batch, until this is the
  // settings.researchBatches-th batch it failed in; then the note says so and the reviewer decides
  const failedBefore = config?.configurable?.failedBatches ?? 0;
  const lastChance = failedBefore + 1 >= (settings?.researchBatches ?? 2);
  const wikipediaGaveUp = () => !pages.size && unavailable;
  const checkWikipedia = () => { if (wikipediaGaveUp() && !lastChance) throw new WikipediaDownError(`Wikipedia unavailable: ${unavailable}`); };
  const gaveUpNote = () => ({ summary: '', claims: [], error: `Wikipedia wouldn't answer in ${failedBefore + 1} batches (${unavailable})` });
  const messages = [new SystemMessage(prompts.research(rules)), new HumanMessage(prompts.researchInput(state.writer))];
  try {
    const bound = model.bindTools([wikiTool, reportTool]);
    // the last round has only the report tool
    const mustReport = model.bindTools([reportTool], { tool_choice: 'report_research' });
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const last = round === MAX_ROUNDS - 1;
      if (last) messages.push(new HumanMessage('No more lookups. Call report_research now with what you found.'));
      let reply = await (last ? mustReport : bound).invoke(messages);
      for (let again = 1; last && again < REPORT_TRIES && !(reply.tool_calls || []).length; again++) reply = await mustReport.invoke(messages);
      messages.push(reply);
      const calls = reply.tool_calls || [];
      const report = calls.find(c => c.name === 'report_research');
      if (report) {
        checkWikipedia();
        if (wikipediaGaveUp()) return { note: gaveUpNote(), trace: ['research_writer: Wikipedia gave up'] };
        const summary = String(report.args?.summary ?? '');
        const claims = asList(report.args?.claims);
        const kept = claims.filter(c => pages.has(c?.source)).map(c => ({ text: c.text, did: c.did, source: { title: c.source, url: pages.get(c.source) } }));
        return { note: { summary, claims: kept, dropped: claims.length - kept.length }, trace: [`research_writer: ${kept.length} sourced claims`] };
      }
      if (last) break;
      // answered in plain words instead of a tool: go straight to the report round
      if (!calls.length) { round = MAX_ROUNDS - 2; continue; }
      for (const c of calls) {
        const found = c.name === 'wikipedia_summary' ? await wikipedia({ title: c.args?.title }) : { found: false, note: `unknown tool ${c.name}` };
        if (found.found) pages.set(found.title, found.url);
        if (found.unavailable) unavailable = found.note;
        messages.push(new ToolMessage({ tool_call_id: c.id, content: JSON.stringify(found) }));
      }
    }
    checkWikipedia();
    if (wikipediaGaveUp()) return { note: gaveUpNote(), trace: ['research_writer: Wikipedia gave up'] };
    return { note: { summary: '', claims: [], error: 'no report from the model' }, trace: ['research_writer: no report'] };
  } catch (e) {
    if (e instanceof WikipediaDownError) throw e;
    if (isModelDown(e)) throw new ModelDownError(e.message);
    return { note: { summary: '', claims: [], error: e.message }, trace: [`research_writer: failed (${e.message})`] };
  }
}

module.exports = { researchWriterNode };

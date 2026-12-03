// wikipedia_summary: the one tool research_writer can call. Ported from hello-agent's check_era_fact:
// the REST summary endpoint, with a User-Agent (Wikipedia answers 403 without one).
// Wikipedia rate-limits bursts (HTTP 429: the Oct 30 writer run lost most lookups to it), so lookups go one at a
// time with a short gap, and a 429 or 5xx waits and tries again. Still refused: { unavailable: true }, which
// research_writer treats like the model server being down (nothing ruled; the next batch tries again).
const { tool } = require('@langchain/core/tools');
const { z } = require('zod');

const EXTRACT_CHARS = 1500;
const GAP_MS = 300;            // between lookups
const RETRY_WAITS_MS = [2000, 6000];
const MAX_WAIT_MS = 15000;     // a longer Retry-After is capped
const sleepFor = ms => new Promise(r => setTimeout(r, ms));

// one lookup at a time, GAP_MS apart, across every writer running at once
let queue = Promise.resolve();
const inTurn = (fn, gap, sleep) => {
  const run = queue.then(fn);
  queue = run.catch(() => {}).then(() => sleep(gap));
  return run;
};

const busy = status => status === 429 || status >= 500;

async function wikipediaSummary({ title }, { fetch = globalThis.fetch, sleep = sleepFor, gap = GAP_MS } = {}) {
  const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}?redirect=true`;
  const get = () => inTurn(() => fetch(url, { headers: { 'User-Agent': 'LetterApprovalAgent/1 (portfolio project; https://github.com/deanna-mason/letter-agent)', Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }), gap, sleep);
  try {
    let res = await get();
    for (const wait of RETRY_WAITS_MS) {
      if (!busy(res.status)) break;
      const after = Number(res.headers?.get?.('retry-after')) * 1000;
      await sleep(Math.min(after > 0 ? after : wait, MAX_WAIT_MS));
      res = await get();
    }
    if (busy(res.status)) return { found: false, unavailable: true, title, note: `Wikipedia is not answering right now (HTTP ${res.status}).` };
    if (!res.ok) return { found: false, title, note: `Wikipedia has no summary for "${title}" (HTTP ${res.status}).` };
    // a page that answers but won't parse is a problem with that page, not Wikipedia being down
    const data = await res.json().catch(() => null);
    if (!data) return { found: false, title, note: `Wikipedia's summary for "${title}" could not be read.` };
    return {
      found: true,
      title: data.title || title,
      url: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
      extract: String(data.extract || '').slice(0, EXTRACT_CHARS)
    };
  } catch (e) {
    return { found: false, unavailable: true, title, note: `Lookup failed: ${e.message}` };
  }
}

// lookup: the function behind the tool (getDeps().wikipedia, so tests can fake it)
const makeWikipediaTool = lookup => tool(async ({ title }) => JSON.stringify(await lookup({ title })), {
  name: 'wikipedia_summary',
  description: "Get the opening summary of a person's English Wikipedia article. Use the person's best-known name, e.g. 'Napoleon' or 'Abigail Adams'.",
  schema: z.object({ title: z.string().describe('The Wikipedia article title to look up') })
});

module.exports = { wikipediaSummary, makeWikipediaTool };

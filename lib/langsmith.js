// Links from a thread to its LangSmith trace. Tracing itself is switched on by LANGSMITH_TRACING in .env;
// LangGraph and the traced JEV sender report to the project in LANGSMITH_PROJECT.
let client;
const getClient = () => {
  if (!process.env.LANGSMITH_API_KEY) return null;
  const { Client } = require('langsmith');
  return (client ??= new Client());
};

// null when tracing is off, the run isn't there yet, or LangSmith can't be reached
async function traceUrl(runId) {
  const c = runId && getClient();
  if (!c) return null;
  // getRunUrl({ runId }) first: the newer runs.getURL takes the id itself, and passing it an object made every link null (Nov 4)
  try { return c.getRunUrl ? await c.getRunUrl({ runId }) : await c.runs.getURL(runId); } catch { return null; }
}

module.exports = { traceUrl, getClient };

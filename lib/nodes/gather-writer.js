// gather_writer (code): the writer's facts, the titles of their letters and who they wrote to, as the research and
// JEV see them.
const MAX_TITLES = 30;
const MAX_RECIPIENTS = 10;

async function gatherWriterNode(state) {
  const w = state.writer;
  return { writer: { key: w.key, name: w.name, died: w.died ?? null, letterIds: w.letterIds || [], titles: (w.titles || []).slice(0, MAX_TITLES), recipients: (w.recipients || []).slice(0, MAX_RECIPIENTS) } };
}

module.exports = { gatherWriterNode };

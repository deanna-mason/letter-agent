// One place for model names and limits, so switching models is one line.
// Keys live in .env (TYPESAFE_API_KEY, LANGSMITH_API_KEY); never commit them. The reader runs the Claude Code CLI
// (`claude -p`) as a logged-in user, so it needs no key here.
const secs = v => (Number(v) > 0 ? Number(v) * 1000 : null);
module.exports = {
  // the reader, find_passage, context-line drafts and writer research (lib/model.js)
  CLAUDE_COMMAND: process.env.LLM_COMMAND || 'claude',
  // LLM_MODEL overrides the default model
  CLAUDE_MODEL: 'claude-sonnet-5',
  claudeModel: () => process.env.LLM_MODEL || module.exports.CLAUDE_MODEL,
  // a stalled call gives up after this (LLM_TIMEOUT_SECS) and counts as the model being down
  CLAUDE_TIMEOUT_MS: secs(process.env.LLM_TIMEOUT_SECS) ?? 300000,
  // Jev (TypeSafe AI's typed-decision model) makes every judgment
  JEV_URL: 'https://api.typesafe.ai/v1/systemone',
  JEV_MODEL: 'jev-latest',
  JEV_TIMEOUT_MS: 20000,
  DATA_DIR: process.env.DATA_DIR || require('path').join(__dirname, '..', 'data')
};

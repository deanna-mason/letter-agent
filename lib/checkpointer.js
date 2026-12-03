// The one checkpointer both graphs share. SQLite instead of an in-memory MemorySaver, so a thread
// waiting on the reviewer survives a server restart.
const path = require('path');
const fs = require('fs');
const { SqliteSaver } = require('@langchain/langgraph-checkpoint-sqlite');
const { DATA_DIR } = require('./config');

function makeCheckpointer(file = path.join(DATA_DIR, 'checkpoints.sqlite')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  return SqliteSaver.fromConnString(file);
}

module.exports = { makeCheckpointer };

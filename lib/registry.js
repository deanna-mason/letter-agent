// Every thread the runner started, in a small table beside the checkpoints: which letter or writer, which run,
// and whether it is running, waiting on the reviewer, done or failed. The checkpointer keeps the graph state;
// this table is how the queue and the progress bar find threads without opening each one.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { DATA_DIR } = require('./config');

// failedBatches: batches in which this writer's research failed because Wikipedia wouldn't answer
const COLUMNS = ['threadId', 'kind', 'refId', 'runId', 'status', 'lane', 'interruptId', 'interruptKind', 'traceRunId', 'error', 'failedBatches', 'updatedAt'];

function makeRegistry(file = path.join(DATA_DIR, 'checkpoints.sqlite')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('busy_timeout = 5000');   // the server and scripts/resume.js may share the file
  db.exec(`CREATE TABLE IF NOT EXISTS threads (${COLUMNS.map(c => `${c} TEXT`).join(', ')}, PRIMARY KEY (threadId))`);
  // a table made before a column existed gets it
  const have = new Set(db.prepare('PRAGMA table_info(threads)').all().map(c => c.name));
  for (const c of COLUMNS) if (!have.has(c)) db.exec(`ALTER TABLE threads ADD COLUMN ${c} TEXT`);
  // run progress outlives the server
  db.exec('CREATE TABLE IF NOT EXISTS runs (runId TEXT PRIMARY KEY, meta TEXT)');
  const putRun = db.prepare('INSERT INTO runs (runId, meta) VALUES (?, ?) ON CONFLICT(runId) DO UPDATE SET meta = excluded.meta');
  const getRun = db.prepare('SELECT meta FROM runs WHERE runId = ?');
  // one answer per question, even across processes: only the first claim of a waiting question succeeds
  const claim = db.prepare(`UPDATE threads SET status = 'running', updatedAt = ? WHERE threadId = ? AND status = 'waiting' AND interruptId = ?`);
  const put = db.prepare(`INSERT INTO threads (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(c => `@${c}`).join(', ')})
    ON CONFLICT(threadId) DO UPDATE SET ${COLUMNS.slice(1).map(c => `${c} = @${c}`).join(', ')}`);
  const get = db.prepare('SELECT * FROM threads WHERE threadId = ?');

  return {
    get: threadId => get.get(threadId) || null,
    claim: (threadId, interruptId) => claim.run(new Date().toISOString(), threadId, interruptId).changes === 1,
    saveRun: meta => putRun.run(meta.runId, JSON.stringify(meta)),
    getRun: runId => { const r = getRun.get(runId); return r ? JSON.parse(r.meta) : null; },
    // a partial row merges into what's there
    upsert(row) {
      const merged = { ...Object.fromEntries(COLUMNS.map(c => [c, null])), ...(get.get(row.threadId) || {}), ...row, updatedAt: new Date().toISOString() };
      put.run(merged);
      return merged;
    },
    list({ status, kind, runId } = {}) {
      const where = [];
      const args = {};
      if (status) { where.push('status = @status'); args.status = status; }
      if (kind) { where.push('kind = @kind'); args.kind = kind; }
      if (runId) { where.push('runId = @runId'); args.runId = runId; }
      return db.prepare(`SELECT * FROM threads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updatedAt`).all(args);
    }
  };
}

module.exports = { makeRegistry };

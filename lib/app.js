// The API and the static UI. Stateless JSON endpoints; the UI polls while a run is going.
const path = require('path');
const express = require('express');
const { getDeps } = require('./deps');
const { StaleError, BusyError } = require('./runs');
const { latestDecisions } = require('./build');
const { pick } = require('./pick');
const { traceUrl } = require('./langsmith');
const { SLIP_VERDICTS } = require('./slips');

const LETTER_ACTIONS = ['approve', 'reject', 'hold'];   // skip is the trial's, not a person's
const WRITER_RULINGS = ['fine', 'out'];

function plainError(e) {
  const m = String(e?.message || e);
  // lib/model.js starts every failure of the reader with "claude -p"
  if (/^claude -p/.test(m) && /usage limit|rate limit/i.test(m)) return "Claude's usage limit is reached. Try again later.";
  if (/^claude -p (could not start|exited)/.test(m)) return "Can't use Claude (claude -p). Is it installed and logged in?";
  if (/^claude -p/.test(m)) return "Claude (claude -p) is not answering. Try again in a while.";
  if (/^JEV|TYPESAFE|typesafe/i.test(m)) return "Can't reach JEV.";
  return m;
}

// parts: { runs, letters, trial } for tests; by default the live pieces (or coreMissing when the graph builders are missing)
function liveParts() {
  const { buildLive, coreReady } = require('./build');
  if (!coreReady()) return { coreMissing: true, letters: [] };
  const live = buildLive();
  // rows left "running" by a stop or crash: put them back where their checkpoints say they are
  live.runs.reconcile().catch(e => console.error('reconcile:', e.message));
  const { makeTrial } = require('./trial');
  return { ...live, trial: makeTrial({ runs: live.runs, letters: live.letters }) };
}

function validAnswer(kind, answer) {
  if (!answer || typeof answer !== 'object') return false;
  if (kind === 'writer') return WRITER_RULINGS.includes(answer.ruling);
  if (kind === 'slip') return SLIP_VERDICTS.includes(answer.verdict);
  return LETTER_ACTIONS.includes(answer.action);
}

function createApp(parts = liveParts()) {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const api = express.Router();
  // without the graph builders there is nothing to run
  api.use((req, res, next) => (parts.coreMissing ? res.status(503).json({ error: "The graph builders in lib/graph/ are missing." }) : next()));
  const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => {
    if (e instanceof StaleError || e instanceof BusyError) return res.status(409).json({ error: e.message });
    console.error(e);
    res.status(500).json({ error: plainError(e) });
  });
  const { runs } = parts;

  api.post('/runs', wrap((req, res) => {
    const { kind, limit, ids } = req.body || {};
    if (!['writers', 'letters'].includes(kind)) return res.status(400).json({ error: 'kind must be "writers" or "letters".' });
    const { runId } = runs.startRun({ kind, limit: limit ? Number(limit) : undefined, ids: Array.isArray(ids) ? ids : undefined });
    res.status(202).json({ runId });
  }));

  api.get('/runs/:id', wrap((req, res) => {
    const run = runs.getRun(req.params.id);
    return run ? res.json(run) : res.status(404).json({ error: 'No such run.' });
  }));

  // everything waiting on the reviewer, oldest first, each with its card
  api.get('/queue', wrap(async (req, res) => {
    const rows = runs.queue();
    const items = await Promise.all(rows.map(async row => {
      const t = await runs.getThread(row.threadId);
      return { ...row, card: t?.interrupt?.card ?? null };
    }));
    res.json(items);
  }));

  // after a settings change: sort the waiting letters again from their saved answers ({ dryRun: true } only counts;
  // reask: ['hard_scene'] asks JEV a reworded question again first)
  api.post('/queue/resort', wrap(async (req, res) => {
    const { dryRun = false, reask = [], reaskMin, contextCheck = false, refresh = false } = req.body || {};
    const { WARN_IDS, OUT_RULE_IDS, CHECK_IDS } = require('./rules');
    const known = [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS];
    if (!Array.isArray(reask) || reask.some(id => !known.includes(id))) return res.status(400).json({ error: 'reask must be a list of rule ids.' });
    res.json(await require('./resort-queue').resortQueue(runs, { dryRun: !!dryRun, reask, contextCheck: !!contextCheck, refresh: !!refresh, ...(reaskMin != null ? { reaskMin: Number(reaskMin) } : {}) }));
  }));

  api.get('/threads/:threadId', wrap(async (req, res) => {
    const t = await runs.getThread(req.params.threadId);
    if (!t) return res.status(404).json({ error: 'No such thread.' });
    res.json({ thread: t.row, state: t.values, interrupt: t.interrupt, card: t.interrupt?.card ?? null, traceUrl: await traceUrl(t.row.traceRunId) });
  }));

  api.post('/threads/:threadId/resume', wrap(async (req, res) => {
    const { threadId } = req.params;
    const { interruptId, answer } = req.body || {};
    const kind = threadId.startsWith('writer:') ? 'writer' : threadId.startsWith('slip:') ? 'slip' : 'letter';
    if (!interruptId) return res.status(400).json({ error: 'interruptId is required: it says which question this answers.' });
    if (!validAnswer(kind, answer)) {
      const want = { writer: 'answer.ruling must be "fine" or "out".', slip: `answer.verdict must be one of ${SLIP_VERDICTS.join(', ')}.`, letter: 'answer.action must be "approve", "reject" or "hold".' };
      return res.status(400).json({ error: want[kind] });
    }
    const clean = kind === 'writer'
      ? { ruling: answer.ruling, ...(answer.reason ? { reason: String(answer.reason) } : {}) }
      : kind === 'slip' ? { verdict: answer.verdict, ...(answer.note ? { note: String(answer.note) } : {}) }
      : { action: answer.action, ...(answer.reason ? { reason: String(answer.reason) } : {}), ...(answer.contextLine ? { contextLine: String(answer.contextLine) } : {}) };
    res.json(await runs.resume(threadId, { interruptId, answer: clean }));
  }));

  const titleOf = id => parts.letters.find(l => l.id === id)?.title ?? id;

  api.get('/settings', wrap((req, res) => res.json(getDeps().settings)));

  api.get('/decided', wrap((req, res) => {
    const { out } = getDeps();
    // proposed themes from themes.txt (the last line per letter wins)
    const themes = new Map(out.readLines('themes.txt').map(line => line.match(/^(cand_[0-9a-f]+) \| themes: (.+)$/)).filter(Boolean).map(m => [m[1], m[2].split(', ')]));
    const all = latestDecisions(out).map(d => ({ id: d.id, title: titleOf(d.id), lane: d.lane, mark: d.mark, by: d.by, reason: d.reason, at: d.at, threadId: d.threadId, themes: themes.get(d.id) ?? null }));
    res.json(req.query.lane ? all.filter(d => d.lane === req.query.lane) : all);
  }));

  api.get('/bench', wrap((req, res) => {
    const snap = getDeps().out.readJsonl('bench.jsonl').at(-1) ?? { picked: [], bench: [] };
    res.json({ ...snap, benchLetters: snap.bench.map(id => ({ id, title: titleOf(id) })) });
  }));

  api.post('/pick', wrap(async (req, res) => res.json(await pick({ letters: parts.letters, decisions: latestDecisions(getDeps().out), write: true }))));

  // finished trials, newest first, so the Trial tab can open an earlier report
  api.get('/trials', wrap((req, res) => {
    const { out } = getDeps();
    const dir = require('path').join(out.root, 'trials');
    const fs = require('fs');
    const ids = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const metas = ids.map(id => out.readJsonl(`trials/${id}/meta.jsonl`).at(-1)).filter(m => m?.finishedAt);
    res.json(metas.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))
      .map(m => ({ trialId: m.trialId, half: m.half, rejudgedFrom: m.rejudgedFrom ?? null, finishedAt: m.finishedAt })));
  }));

  api.post('/trial', wrap(async (req, res) => {
    if (!parts.trial) return res.status(501).json({ error: 'The trial runner is not set up.' });
    const half = req.body?.half;
    if (!['tuning', 'heldout'].includes(half)) return res.status(400).json({ error: 'half must be "tuning" or "heldout".' });
    const { trialId, runId } = parts.trial.start({ half });
    res.status(202).json({ trialId, runId });
  }));

  api.get('/trial/:id', wrap(async (req, res) => {
    if (!parts.trial) return res.status(501).json({ error: 'The trial runner is not set up.' });
    const r = await parts.trial.report(req.params.id);
    return r ? res.json(r) : res.status(404).json({ error: 'No such trial.' });
  }));

  // the reviewer's once-at-the-end judging of every rejected letter this trial would still publish
  api.post('/trial/:id/slips', wrap((req, res) => {
    if (!parts.trial) return res.status(501).json({ error: 'The trial runner is not set up.' });
    const started = parts.trial.startSlips(req.params.id);
    return started ? res.status(202).json({ runId: started.runId }) : res.status(404).json({ error: 'No such trial.' });
  }));

  app.use('/api', api);
  return app;
}

module.exports = { createApp, plainError };

// Running the graphs for the API. Each writer and each letter is its own LangGraph thread; the registry
// tracks them. A run is a batch: writers first (a letter starts only once its writer is ruled), then letters.
//   startRun({ kind, limit, ids, mode, trialId }) -> { runId, done }   done settles when the batch has finished
//   resume(threadId, { interruptId, answer })                           the reviewer's answer to one waiting question
//   reconcile()                                                         after a restart: fix rows left "running"
// Trial mode answers every letter question with { action: 'skip' } (no person) and uses trial:<id>:letter:<cand> threads.
const { randomUUID } = require('crypto');
const { Command } = require('@langchain/langgraph');
const { getDeps } = require('./deps');
const { writersOf, nameKey, markedLetters } = require('./letters');
const { latestRulings } = require('./nodes/save-writer');
const { stalePick } = require('./judge-helpers');
const { isModelDown, DOWN_IN_A_ROW, WikipediaDownError } = require('./model-down');

class StaleError extends Error {}   // that question was already answered, or never asked
class BusyError extends Error {}    // the thread is running right now

// up to n at a time, in order; stops taking new items once stopped() is true, and returns the ones never started
async function pool(items, n, fn, stopped = () => false) {
  let next = 0;
  const worker = async () => { while (next < items.length && !stopped()) { const i = next++; await fn(items[i]); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return items.slice(next);
}

const firstInterrupt = state => state?.__interrupt__?.[0] ?? null;
const configFor = threadId => ({ configurable: { thread_id: threadId } });

function makeRuns({ writerGraph, letterGraph, slipGraph, registry, letters }) {
  const runs = new Map();
  // threads this process is running or has queued: the guard against two batches (or a batch and a resume) at once
  const active = new Set();
  const graphFor = kind => ({ writer: writerGraph, slip: slipGraph }[kind] ?? letterGraph);

  async function invoke(kind, threadId, input, extra = {}) {
    const traceRunId = randomUUID();
    const { rules } = getDeps();
    const state = await graphFor(kind).invoke(input, {
      configurable: { thread_id: threadId, ...extra },
      runId: traceRunId,
      runName: threadId,
      metadata: { thread_id: threadId, kind, rulesVersion: rules.version }
    });
    return { state, traceRunId };
  }

  // after an invoke: waiting on the reviewer, or done (and its lane)
  function settle(threadId, { state, traceRunId }) {
    const i = firstInterrupt(state);
    if (i) return registry.upsert({ threadId, status: 'waiting', interruptId: i.id, interruptKind: i.value?.kind ?? null, traceRunId, error: null });
    return registry.upsert({ threadId, status: 'done', interruptId: null, interruptKind: null, lane: state?.decision?.lane ?? state?.ruling?.ruling ?? null, traceRunId, error: null });
  }

  // one thread from start to its first stop. A thread with a checkpoint (cut off by a restart or an error)
  // continues from it; one with no checkpoint yet starts from its input.
  async function runThread({ kind, refId, threadId, runId, input, mode }, onModel = () => {}) {
    const failedBatches = Number(registry.get(threadId)?.failedBatches) || 0;
    registry.upsert({ threadId, kind, refId, runId, status: 'running', error: null });
    try {
      const snap = await graphFor(kind).getState(configFor(threadId));
      const started = Object.keys(snap?.values || {}).length > 0;
      let result = await invoke(kind, threadId, started ? null : input, { failedBatches });
      // the trial has no person: every letter question is answered skip
      while (mode === 'trial' && firstInterrupt(result.state)) {
        if (kind !== 'letter') throw new Error('a writer question in a trial: rule every writer before the trial');
        result = await invoke(kind, threadId, new Command({ resume: { action: 'skip' } }));
      }
      settle(threadId, result);
      onModel(null);
    } catch (e) {
      // Wikipedia refusing this writer's lookups counts toward settings.researchBatches (then the reviewer decides);
      // the model (Claude) being down is everyone's problem and doesn't count. Either one, three in a row, stops the batch, so
      // a whole outage doesn't use up every writer's tries.
      const wikipedia = e instanceof WikipediaDownError;
      registry.upsert({ threadId, status: 'error', error: e.message, ...(wikipedia ? { failedBatches: String(failedBatches + 1) } : {}) });
      if (isModelDown(e)) onModel(e);
    } finally {
      active.delete(threadId);
    }
  }

  // done and waiting threads are never started again; neither is one already running or queued here
  const taken = threadId => active.has(threadId) || ['done', 'waiting'].includes(registry.get(threadId)?.status);

  function writerJobs({ ids, limit }, runId) {
    const { out, excluded = [], rules, now } = getDeps();
    const rulings = latestRulings(out);
    const excludedKeys = new Set(excluded.map(nameKey));
    const isExcluded = w => excludedKeys.has(w.key) || excludedKeys.has(nameKey(w.name));
    let writers = writersOf(letters).filter(w => !rulings.has(w.key) && !taken(`writer:${w.key}`));
    if (ids) writers = writers.filter(w => ids.includes(w.key));
    // the reviewer's excluded-writers list is already a ruling: no research, no JEV
    for (const w of writers.filter(isExcluded)) {
      out.append('writers.jsonl', { key: w.key, name: w.name, ruling: 'out', by: 'rule', reason: 'on the excluded-writers list', p: null, rulesVersion: rules.version, at: now() });
    }
    writers = writers.filter(w => !isExcluded(w));
    if (limit) writers = writers.slice(0, limit);
    return { jobs: writers.map(w => ({ kind: 'writer', refId: w.key, threadId: `writer:${w.key}`, runId, input: { writer: w } })), waitingWriter: 0 };
  }

  function letterJobs({ ids, limit, mode, trialId }, runId) {
    const rulings = latestRulings(getDeps().out);
    // live: waiting letters only (only they get proposals); trial: the reviewer's marked letters unless ids say otherwise
    let chosen = ids ? letters.filter(l => ids.includes(l.id)) : (mode === 'trial' ? markedLetters(letters) : letters);
    if (mode !== 'trial') chosen = chosen.filter(l => l.status === 'waiting');
    // live: a pick judged before a warning question runs again in a new thread (record writes once per thread)
    const { out, rules } = getDeps();
    const stale = mode === 'trial' ? new Set() : new Set([...new Map(out.readJsonl('decisions.jsonl').map(d => [d.id, d])).values()].filter(stalePick).map(d => d.id));
    const threadOf = l => (mode === 'trial' ? `trial:${trialId}:letter:${l.id}` : stale.has(l.id) ? `letter:${l.id}:r${rules.version}` : `letter:${l.id}`);
    const ready = chosen.filter(l => rulings.has(l.author.key));
    let todo = ready.filter(l => !taken(threadOf(l)));
    if (limit) todo = todo.slice(0, limit);
    return {
      jobs: todo.map(l => ({ kind: 'letter', refId: l.id, threadId: threadOf(l), runId, mode, input: { letter: l, writer: rulings.get(l.author.key) } })),
      waitingWriter: chosen.length - ready.length
    };
  }

  function startRun({ kind, limit, ids, mode = 'live', trialId } = {}) {
    if (!['writers', 'letters'].includes(kind)) throw new Error(`run kind must be "writers" or "letters", not "${kind}"`);
    if (mode === 'trial' && !trialId) throw new Error('a trial run needs a trialId');
    const runId = randomUUID();
    const { jobs, waitingWriter } = kind === 'writers' ? writerJobs({ ids, limit }, runId) : letterJobs({ ids, limit, mode, trialId }, runId);
    return launch({ runId, kind, mode, trialId: trialId ?? null, waitingWriter }, jobs);
  }

  // the reviewer's slip judging after a trial: one waiting question per letter
  function startSlips({ trialId, ids }) {
    if (!slipGraph) throw new Error('no slip graph');
    const runId = randomUUID();
    const jobs = letters.filter(l => ids.includes(l.id) && !taken(`slip:${trialId}:${l.id}`))
      .map(l => ({ kind: 'slip', refId: l.id, threadId: `slip:${trialId}:${l.id}`, runId, input: { letter: l, trialId } }));
    return launch({ runId, kind: 'slips', mode: 'live', trialId, waitingWriter: 0 }, jobs);
  }

  function launch(base, jobs) {
    const { runId } = base;
    for (const j of jobs) active.add(j.threadId);   // claimed now, so an overlapping batch leaves them alone
    const meta = { ...base, total: jobs.length, startedAt: new Date().toISOString(), finishedAt: null };
    runs.set(runId, meta);
    registry.saveRun(meta);
    // the model server down (DOWN_IN_A_ROW failures in a row): stop the batch; the threads never started are left
    // for the next batch
    let downInARow = 0;
    const onModel = e => {
      downInARow = e ? downInARow + 1 : 0;
      if (e && downInARow >= DOWN_IN_A_ROW) meta.stopped ??= `Stopped: the model server is down (${e.message.slice(0, 120)})`;
    };
    const done = pool(jobs, getDeps().settings.llmConcurrency || 1, job => runThread(job, onModel), () => meta.stopped)
      .then(left => {
        for (const j of left) active.delete(j.threadId);
        meta.finishedAt = new Date().toISOString();
        registry.saveRun(meta);
      });
    return { runId, done };
  }

  function getRun(runId) {
    const meta = runs.get(runId) ?? registry.getRun(runId);
    if (!meta) return null;
    const rows = registry.list({ runId });
    const count = s => rows.filter(r => r.status === s).length;
    const byLane = {};
    for (const r of rows) if (r.status === 'done' && r.lane) byLane[r.lane] = (byLane[r.lane] || 0) + 1;
    return { ...meta, done: count('done'), waiting: count('waiting'), running: count('running'), error: count('error'), byLane };
  }

  async function resume(threadId, { interruptId, answer }) {
    if (active.has(threadId)) throw new BusyError('This one is still working.');
    const row = registry.get(threadId);
    if (!row || !registry.claim(threadId, interruptId)) throw new StaleError('Already answered.');
    active.add(threadId);
    try {
      return settle(threadId, await invoke(row.kind, threadId, new Command({ resume: answer })));
    } catch (e) {
      // the answer didn't go through: the question is still the reviewer's to answer
      registry.upsert({ threadId, status: 'waiting', error: e.message });
      throw e;
    } finally {
      active.delete(threadId);
    }
  }

  // After a restart, rows still marked running were cut off. The checkpoint says where each one really is.
  async function reconcile() {
    for (const row of registry.list({ status: 'running' })) {
      if (active.has(row.threadId)) continue;
      const snap = await graphFor(row.kind).getState(configFor(row.threadId));
      const pending = snap?.tasks?.flatMap(t => t.interrupts || [])[0];
      if (pending) registry.upsert({ threadId: row.threadId, status: 'waiting', interruptId: pending.id, interruptKind: pending.value?.kind ?? null });
      else if (Object.keys(snap?.values || {}).length && !snap.next?.length) {
        registry.upsert({ threadId: row.threadId, status: 'done', lane: snap.values.decision?.lane ?? snap.values.ruling?.ruling ?? null });
      } else registry.upsert({ threadId: row.threadId, status: 'error', error: 'cut off by a restart; the next batch continues it' });
    }
  }

  // a thread's state and the question it is waiting on, for the API
  async function getThread(threadId) {
    const row = registry.get(threadId);
    if (!row) return null;
    const snap = await graphFor(row.kind).getState(configFor(threadId));
    const pending = snap.tasks?.flatMap(t => t.interrupts || [])[0] ?? null;
    return { row, values: snap.values, interrupt: pending ? { id: pending.id, ...pending.value } : null };
  }

  return {
    startRun, startSlips, getRun, resume, getThread, reconcile,
    queue: () => registry.list({ status: 'waiting' }),
    threads: filter => registry.list(filter)
  };
}

module.exports = { makeRuns, StaleError, BusyError, pool };

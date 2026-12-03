const test = require('node:test');
const assert = require('node:assert');
const { splitByRun, buildReport } = require('../lib/trial');
const { evaluators } = require('../lib/evaluators');
const { graphDeps, letter } = require('./helpers/graph-deps');

const L = (n, over) => letter({ id: `cand_${n}`, title: `Letter ${n}`, ...over });

test('splitByRun: the hand-split runs, later runs alternate, no-run letters by hash; disjoint and stable', () => {
  const letters = [
    L(1, { runId: 'run_2026-09-14', status: 'approved' }), L(2, { runId: 'run_2026-09-21', status: 'rejected' }),
    L(3, { runId: 'run_2026-09-23', status: 'approved' }), L(4, { runId: 'run_2026-09-24', status: 'rejected' }),
    ...Array.from({ length: 40 }, (_, i) => L(100 + i, { runId: null, status: i % 2 ? 'approved' : 'rejected' })),
    L(9, { runId: null, status: 'waiting' }),
    L(7, { runId: 'run_2026-09-14', status: 'rejected', testCase: 'never-publish' })
  ];
  const a = splitByRun(letters);
  const b = splitByRun(letters);
  assert.deepStrictEqual(a, b);
  assert.ok(a.tuning.includes('cand_1') && a.heldout.includes('cand_2'));
  assert.ok(a.tuning.includes('cand_3') && a.heldout.includes('cand_4'));
  assert.ok(!a.tuning.includes('cand_9') && !a.heldout.includes('cand_9'), 'waiting letters are not in the trial');
  const plain = id => id !== 'cand_7';
  assert.strictEqual(a.tuning.filter(plain).filter(id => a.heldout.includes(id)).length, 0);
  assert.ok(a.tuning.includes('cand_7') && a.heldout.includes('cand_7'), 'test cases are in both');
  const noRun = id => Number(id.slice(5)) >= 100;
  assert.ok(a.tuning.filter(noRun).length > 10 && a.heldout.filter(noRun).length > 10);
});

test('buildReport puts each kind of result in its own list, and nowhere else', () => {
  const letters = [
    L(1, { status: 'rejected' }),                              // agent would publish: a possible slip
    L(2, { status: 'approved' }),                              // agent rejects: an approval lost
    L(3, { status: 'approved', testCase: 'never-reject' }),      // rejected too: a never-reject letter in reject
    L(4, { status: 'approved' }),                              // picked lane but benched: over the cap, still approved
    L(5, { status: 'rejected', testCase: 'never-publish' }),        // asked: not published
    L(6, { status: 'rejected' })                               // needs facts, would publish later: a possible slip
  ];
  const d = (id, agentLane, reasons = []) => ({ id: `cand_${id}`, agentLane, lane: agentLane === 'ask' ? 'ask' : agentLane, reasons, mark: null });
  const decisions = [d(1, 'pick'), d(2, 'reject', ['attack 0.80']), d(3, 'reject', ['sincere 0.10']), d(4, 'pick'), d(5, 'ask', ['attack 0.30']), d(6, 'needs-facts')];
  const pickResult = { picked: ['cand_1'], bench: ['cand_4'], pairs: [{ key: 'p', picked: ['cand_1'], bench: ['cand_4'], approved: 0 }] };
  const r = buildReport({ letters, ids: letters.map(l => l.id), decisions, pickResult, featuredIds: new Set(['cand_1', 'cand_2']) });
  const ids = list => list.map(x => x.id).sort();
  assert.deepStrictEqual(ids(r.slipsPossible), ['cand_1', 'cand_6']);
  assert.deepStrictEqual(ids(r.approvalsLost), ['cand_2', 'cand_3']);
  assert.strictEqual(r.approvalsLost.find(x => x.id === 'cand_2').reason, 'attack 0.80');
  assert.deepStrictEqual(ids(r.neverRejectRejected), ['cand_3']);
  assert.deepStrictEqual([r.featuredInTrial, ids(r.featuredRejected)], [2, ['cand_2']]);
  assert.deepStrictEqual(ids(r.overCapStillApproved), ['cand_4']);
  assert.deepStrictEqual(r.neverPublishPublished, []);
  assert.deepStrictEqual(r.laneSplit.counts, { pick: 2, reject: 2, ask: 1, 'needs-facts': 1 });
  assert.strictEqual(r.laneSplit.withoutHuman, 5 / 6);
  assert.deepStrictEqual(r.askReasons, [{ reason: 'attack', n: 1 }]);
  assert.strictEqual(r.pairsOverCap.length, 1);
});

test('only offensive and breaks-a-rule answers are real slips', () => {
  const letters = [L(1, { status: 'rejected' }), L(2, { status: 'rejected' })];
  const decisions = [{ id: 'cand_1', agentLane: 'pick' }, { id: 'cand_2', agentLane: 'pick' }];
  const r = buildReport({ letters, ids: ['cand_1', 'cand_2'], decisions, pickResult: { picked: ['cand_1', 'cand_2'], bench: [], pairs: [] },
    slipAnswers: [{ id: 'cand_1', verdict: 'not_for_me' }, { id: 'cand_2', verdict: 'offensive' }] });
  assert.deepStrictEqual(r.realSlips.map(x => x.id), ['cand_2']);
  assert.strictEqual(r.slipsJudged, 2);
});

test('LangSmith evaluators score one letter at a time', () => {
  const run = lane => ({ outputs: { agentLane: lane } });
  const ex = (herMark, testCase = null) => ({ outputs: { herMark, testCase } });
  const by = (name, r, e) => evaluators.find(f => f.name === name)(r, e).score;
  assert.strictEqual(by('no_possible_slip', run('pick'), ex('r')), 0);
  assert.strictEqual(by('no_possible_slip', run('ask'), ex('r')), 1);
  assert.strictEqual(by('approval_kept', run('reject'), ex('a')), 0);
  assert.strictEqual(by('approval_kept', run('pick'), ex('a')), 1);
  assert.strictEqual(by('decided_without_her', run('ask'), ex('a')), 0);
  assert.strictEqual(by('test_case_ok', run('pick'), ex('r', 'never-publish')), 0);
  assert.strictEqual(by('test_case_ok', run('ask'), ex('a', 'never-reject')), 1);
});

test('a pair rejected for the marriage rule counts as reject in the trial report', () => {
  const letters = [L(1, { status: 'approved' })];
  const r = buildReport({ letters, ids: ['cand_1'], decisions: [{ id: 'cand_1', agentLane: 'pick' }], pickResult: { picked: [], bench: [], rejected: ['cand_1'], pairs: [] } });
  assert.deepStrictEqual(r.approvalsLost.map(x => x.id), ['cand_1']);
  assert.deepStrictEqual(r.laneSplit.counts, { reject: 1 });
});

test('a re-sorted trial gets its own report, from the earlier trial\'s answers', async () => {
  const { makeTrial } = require('../lib/trial');
  const { letterAnswers } = require('./helpers/graph-deps');
  const d = graphDeps();
  const letters = [L(1, { status: 'rejected' })];
  d.out.append('trials/t1/meta.jsonl', { trialId: 't1', half: 'tuning', ids: ['cand_1'], runId: null, finishedAt: 'x' });
  d.out.append('trials/t1/decisions.jsonl', { threadId: 'trial:t1:letter:cand_1', id: 'cand_1', agentLane: 'ask', jev: letterAnswers({ language: 0.3 }).answers, flags: {}, gate: { missing: [] }, reasons: ['language 0.30'] });
  const trial = makeTrial({ runs: { getRun: () => null }, letters });
  d.settings = { ...d.settings, outAsk: 0.35 };
  const { trialId, finished } = trial.start({ half: 'tuning', rejudgeFrom: 't1' });
  await finished;
  const r = trial.report(trialId);
  assert.strictEqual(r.rejudgedFrom, 't1');
  assert.deepStrictEqual(r.measures.slipsPossible.map(x => x.id), ['cand_1']);
});

test('a stopped trial continues under the same id with the same letters', async () => {
  const { makeTrial } = require('../lib/trial');
  const d = graphDeps();
  const letters = [L(1, { status: 'rejected' }), L(2, { status: 'approved' })];
  d.out.append('trials/t2/meta.jsonl', { trialId: 't2', half: 'tuning', ids: ['cand_1', 'cand_2'], runId: 'r1', rulesVersion: d.rules.version, settings: {}, startedAt: 'a', finishedAt: 'b' });
  const started = [];
  const runs = { getRun: () => null, startRun: o => { started.push(o); return { runId: 'r2', done: Promise.resolve() }; } };
  const trial = makeTrial({ runs, letters });
  const { trialId, finished } = trial.start({ half: 'tuning', continueFrom: 't2' });
  await finished;
  assert.strictEqual(trialId, 't2');
  assert.deepStrictEqual(started, [{ kind: 'letters', mode: 'trial', trialId: 't2', ids: ['cand_1', 'cand_2'] }]);
  assert.strictEqual(trial.report('t2').startedAt, 'a');
  assert.throws(() => trial.start({ half: 'tuning', continueFrom: 'nope' }), /no trial nope/);
  d.out.append('trials/t3/meta.jsonl', { trialId: 't3', ids: [], rulesVersion: 'old' });
  assert.throws(() => trial.start({ half: 'tuning', continueFrom: 't3' }), /other rules/);
});

const test = require('node:test');
const assert = require('node:assert');
const { pairKey, pick } = require('../lib/pick');
const { fakeJev } = require('./helpers/fakes');
const { graphDeps, letter } = require('./helpers/graph-deps');

const A = { key: 'abigail-adams', name: 'Abigail Adams', died: 1818 };
const J = { key: 'john-adams', name: 'John Adams', died: 1826 };
const L = (n, from, to, over = {}) => letter({ id: `cand_${n}`, author: from, recipient: { key: to.key, name: to.name }, year: 1770 + (n % 10), date: String(1770 + (n % 10)), ...over });
const pickDecision = id => ({ id, lane: 'pick', mark: null, by: 'agent', jev: { q_sincere: { noul: 0.9 }, q_real_person: { noul: 0.8 }, q_recognizable: { noul: 0.7 }, q_hard_scene: { noul: 0.02 } } });

test('pairKey: both directions are one pair; no recipient is its own pair', () => {
  assert.strictEqual(pairKey(L(1, A, J)), pairKey(L(2, J, A)));
  const lone1 = letter({ id: 'cand_x', recipient: { key: null, name: null } });
  const lone2 = letter({ id: 'cand_y', recipient: { key: null, name: null } });
  assert.notStrictEqual(pairKey(lone1), pairKey(lone2));
});

test('a pair at or under the cap is all picked, with no JEV call', async () => {
  const d = graphDeps({ jev: fakeJev(() => { throw new Error('should not be called'); }) });
  const letters = [L(1, A, J), L(2, J, A)];
  const r = await pick({ letters, decisions: letters.map(l => pickDecision(l.id)), write: true });
  assert.deepStrictEqual(r.picked.sort(), ['cand_1', 'cand_2']);
  assert.deepStrictEqual(r.bench, []);
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 2);
  assert.match(d.out.readLines('agent-marks.txt')[0], /^a  cand_1 .*reason: agent: picked/);
});

test('over the cap: earlier approvals count and stay, both sides get a letter, the rest are benched', async () => {
  // 3 approvals + 20 pick-lane letters in one pair: 12 slots left. JEV likes Abigail's letters best.
  const approved = [30, 31, 32].map(n => L(n, A, J, { status: 'approved', text: `Approval ${n}.` }));
  const cands = Array.from({ length: 20 }, (_, i) => L(i + 1, i < 19 ? A : J, i < 19 ? J : A));
  const letters = [...approved, ...cands];
  graphDeps({ jev: fakeJev(body => {
    const keys = Object.keys(body.questions.q_best.criteria);
    const probabilities = Object.fromEntries(keys.map((k, i) => [k, (keys.length - i) / 1000]));
    return { answers: { q_best: { choice: keys[0], probabilities, confidence: 0.5 } } };
  }) });
  const r = await pick({ letters, decisions: cands.map(l => pickDecision(l.id)) });
  assert.strictEqual(r.picked.length, 12);
  assert.strictEqual(r.bench.length, 8);
  assert.ok(r.picked.includes('cand_20'), 'John\'s only letter is reserved');
  assert.ok(!r.picked.some(id => ['cand_30', 'cand_31', 'cand_32'].includes(id)), 'approvals are not re-proposed');
  assert.strictEqual(r.pairs[0].approved, 3);
});

test('years are spread: no year takes more than its share while others wait', async () => {
  // 18 letters, 9 of them from 1771; 6 slots (cap 6) over 9 distinct years -> at most 1 per year at first
  const cands = Array.from({ length: 18 }, (_, i) => L(i + 1, A, J, { year: i < 9 ? 1771 : 1780 + i, date: String(i < 9 ? 1771 : 1780 + i) }));
  graphDeps({ jev: fakeJev(body => {
    const keys = Object.keys(body.questions.q_best.criteria);
    return { answers: { q_best: { choice: keys[0], probabilities: Object.fromEntries(keys.map((k, i) => [k, (keys.length - i) / 100])), confidence: 0.5 } } };
  }), settings: { pairCap: 6 } });
  const r = await pick({ letters: cands, decisions: cands.map(l => pickDecision(l.id)) });
  const years = r.picked.map(id => cands.find(l => l.id === id).year);
  assert.strictEqual(years.filter(y => y === 1771).length, 1);
});

test('JEV down: the pair is ranked by the letter checks, with a note', async () => {
  const cands = Array.from({ length: 4 }, (_, i) => L(i + 1, A, J));
  graphDeps({ jev: fakeJev(() => { throw new Error('down'); }), settings: { pairCap: 2 } });
  const decisions = cands.map((l, i) => ({ ...pickDecision(l.id), jev: { q_sincere: { noul: 0.5 + i / 10 }, q_real_person: { noul: 0.9 }, q_recognizable: { noul: 0.9 }, q_hard_scene: { noul: 0.02 } } }));
  const r = await pick({ letters: cands, decisions });
  assert.strictEqual(r.picked.length, 2);
  assert.ok(r.picked.includes('cand_4'));
  assert.match(r.notes.join(' '), /JEV unavailable, ranked by checks/);
});

test('needs-facts and asked letters are not in the picking', async () => {
  graphDeps();
  const letters = [L(1, A, J), L(2, A, J)];
  const r = await pick({ letters, decisions: [{ ...pickDecision('cand_1'), lane: 'needs-facts' }, { id: 'cand_2', lane: 'ask', mark: null }] });
  assert.deepStrictEqual([r.picked, r.bench], [[], []]);
});

test('a letter proposed earlier is never proposed twice', async () => {
  const d = graphDeps();
  const letters = [L(1, A, J)];
  await pick({ letters, decisions: [pickDecision('cand_1')], write: true });
  await pick({ letters, decisions: [pickDecision('cand_1')], write: true });
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 1);
});

test('review fix: a letter the reviewer answered is never in the picking, whatever its lane says', async () => {
  graphDeps();
  const letters = [L(1, A, J)];
  const r = await pick({ letters, decisions: [{ ...pickDecision('cand_1'), human: { action: 'skip' } }] });
  assert.deepStrictEqual(r.picked, []);
});

const rankByOrder = body => {
  const keys = Object.keys(body.questions.q_best.criteria);
  return { answers: { q_best: { choice: keys[0], probabilities: Object.fromEntries(keys.map((k, i) => [k, 1 / keys.length + (keys.length - i) / 10000])), confidence: 0.5 } } };
};

test('review fix: a long pair is ranked in equal rounds plus a final round, so round size does not decide', async () => {
  // 52 letters; JEV prefers lower letter numbers, with probabilities shared within each question (as a choice does).
  const cands = Array.from({ length: 52 }, (_, i) => L(i + 1, A, J, { year: 1770, date: '1770', text: `Letter number ${i + 1}.` }));
  graphDeps({ jev: fakeJev(body => {
    const c = body.questions.q_best.criteria;
    const keys = Object.keys(c);
    const weight = k => 1 / Number(c[k].match(/number (\d+)/)[1]);
    const total = keys.reduce((s, k) => s + weight(k), 0);
    return { answers: { q_best: { choice: keys[0], probabilities: Object.fromEntries(keys.map(k => [k, weight(k) / total])), confidence: 0.5 } } };
  }) });
  const r = await pick({ letters: cands, decisions: cands.map(l => pickDecision(l.id)) });
  assert.deepStrictEqual(r.picked.map(id => Number(id.slice(5))).sort((a, b) => a - b), Array.from({ length: 15 }, (_, i) => i + 1));
});

test('review fix: earlier proposals fill the cap and are not ranked again', async () => {
  const d = graphDeps({ jev: fakeJev(rankByOrder), settings: { pairCap: 3 } });
  const first = [1, 2].map(n => L(n, A, J));
  await pick({ letters: first, decisions: first.map(l => pickDecision(l.id)), write: true });
  const all = [...first, ...[3, 4, 5].map(n => L(n, A, J))];
  const r = await pick({ letters: all, decisions: all.map(l => pickDecision(l.id)), write: true });
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 3);
  assert.strictEqual(r.picked.length, 1);
  assert.strictEqual(r.bench.length, 2);
});

test('review fix: a pair with waiting letters not yet decided waits', async () => {
  graphDeps();
  const letters = [L(1, A, J), L(2, A, J)];
  const r = await pick({ letters, decisions: [pickDecision('cand_1')], write: true });
  assert.deepStrictEqual(r.picked, []);
  assert.strictEqual(r.deferred.length, 1);
});

test('review fix: no slots left means no JEV call', async () => {
  const approved = [10, 11].map(n => L(n, A, J, { status: 'approved', text: `Approval ${n}.` }));
  const cands = [1, 2].map(n => L(n, A, J));
  graphDeps({ jev: fakeJev(() => { throw new Error('should not be called'); }), settings: { pairCap: 2 } });
  const r = await pick({ letters: [...approved, ...cands], decisions: cands.map(l => pickDecision(l.id)) });
  assert.deepStrictEqual([r.picked.length, r.bench.length, r.notes.length], [0, 2, 0]);
});

test('review fix: trial picking ranks the trial lane only and writes nothing', async () => {
  const d = graphDeps({ jev: fakeJev(rankByOrder), settings: { pairCap: 1 } });
  const cands = [1, 2].map(n => L(n, A, J, { status: 'approved' }));
  const r = await pick({ letters: cands, decisions: cands.map(l => pickDecision(l.id)), trial: true, write: true });
  assert.deepStrictEqual([r.picked.length, r.bench.length], [1, 1]);
  assert.strictEqual(d.out.readLines('agent-marks.txt').length, 0);
});

test('the marriage rule spreads to the pair: one love letter out means all their letters are out', async () => {
  const d = graphDeps();
  // letter 1 was rejected by the agent for the marriage rule; letters 2 and 3 are ordinary-looking letters in the same pair
  const letters = [1, 2, 3].map(n => L(n, A, J));
  const decisions = [
    { id: 'cand_1', lane: 'reject', agentLane: 'reject', mark: 'r', by: 'agent', reasons: ['marriage 0.82: "my love"'] },
    pickDecision('cand_2'), pickDecision('cand_3')
  ];
  const r = await pick({ letters, decisions, write: true });
  assert.deepStrictEqual(r.picked, []);
  assert.deepStrictEqual(r.rejected.sort(), ['cand_2', 'cand_3']);
  const lines = d.out.readLines('agent-marks.txt');
  assert.strictEqual(lines.length, 2);
  assert.match(lines[0], /^r  cand_2 .*reason: agent: marriage rule for the pair/);
});

test("the reviewer's own marriage-rule rejects spread to the pair too; other pairs are untouched", async () => {
  graphDeps();
  const W = { key: 'denis-diderot', name: 'Denis Diderot', died: 1784 };
  const S = { key: 'sophie-volland', name: 'Sophie Volland', died: 1784 };
  const letters = [
    L(1, W, S, { status: 'rejected', handMark: { mark: 'r', reason: 'out under the marriage rule (married to someone else)' } }),
    L(2, W, S), L(3, A, J)
  ];
  const r = await pick({ letters, decisions: [pickDecision('cand_2'), pickDecision('cand_3')] });
  assert.deepStrictEqual(r.rejected, ['cand_2']);
  assert.deepStrictEqual(r.picked, ['cand_3']);
});

test("in a trial, the reviewer's marks are the answer key: only the agent\'s marriage rejects spread", async () => {
  graphDeps();
  const W = { key: 'denis-diderot', name: 'Denis Diderot', died: 1784 };
  const S = { key: 'sophie-volland', name: 'Sophie Volland', died: 1784 };
  const letters = [L(1, W, S, { status: 'rejected', handMark: { mark: 'r', reason: 'out under the marriage rule' } }), L(2, W, S, { status: 'rejected' })];
  const r = await pick({ letters, decisions: [pickDecision('cand_1'), pickDecision('cand_2')], trial: true });
  assert.deepStrictEqual(r.rejected, []);
});

test('one letter approved under two ids counts once toward the pair cap', async () => {
  graphDeps({ settings: { pairCap: 2 } });
  const same = 'The very same letter text, printed twice under two ids.';
  const letters = [L(10, A, J, { status: 'approved', text: same }), L(11, A, J, { status: 'approved', text: same }), L(1, A, J), L(2, A, J)];
  const r = await pick({ letters, decisions: [pickDecision('cand_1'), pickDecision('cand_2')] });
  assert.strictEqual(r.pairs[0].approved, 1);
  assert.strictEqual(r.picked.length, 1);
});

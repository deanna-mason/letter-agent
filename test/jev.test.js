const test = require('node:test');
const assert = require('node:assert');
const { writerRequest, letterRequest, contextRequest, pairRequest, readAnswers, pYes, fitsContext, passagesFor, makeSend } = require('../lib/jev');
const { loadRules, OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('../lib/rules');

const rules = loadRules();
const letter = { id: 'cand_1', title: 'Jane Doe to John Doe, 1820', text: 'Dear brother, the bread rose today and I laughed so hard.', date: '1820', year: 1820, author: { name: 'Jane Doe', died: 1850 }, recipient: { name: 'John Doe' } };
const writer = { key: 'jane-doe', ruling: 'fine' };

test('letterRequest asks one yes/no question per out rule, check and warning', () => {
  const body = letterRequest(letter, {}, writer, rules);
  assert.strictEqual(body.model, 'jev-latest');
  const keys = Object.keys(body.questions);
  assert.deepStrictEqual(keys, [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS].map(id => `q_${id}`));
  assert.strictEqual(keys.length, 16);
  for (const q of Object.values(body.questions)) {
    assert.strictEqual(q.type, 'noul');
    assert.ok(q.instructions && q.criteria.yes && q.criteria.no);
  }
  assert.strictEqual(body.state.letter.text, letter.text);
});

test('a letter too long for one request is sent as passages', () => {
  const long = { ...letter, text: 'word '.repeat(60000) + 'I miss you terribly. ' + 'more '.repeat(10000) };
  assert.strictEqual(fitsContext(long.text), false);
  const evidence = { sincere: { quotes: ['I miss you terribly.'], note: '' } };
  const body = letterRequest(long, evidence, writer, rules);
  assert.strictEqual(body.state.letter.text, undefined);
  assert.match(body.state.letter.passages, /I miss you terribly\./);
  assert.match(body.state.letter.passages, /\[…\]/);
  assert.ok(body.state.letter.passages.length < 20000);
});

test('readAnswers keeps good answers and nulls missing or bad ones', () => {
  const req = letterRequest(letter, {}, writer, rules);
  const body = { answers: { q_sexual: { noul: 0.02 }, q_attack: { noul: 7 }, q_sincere: { noul: 0.9 } } };
  const a = readAnswers(body, req);
  assert.deepStrictEqual(a.q_sexual, { noul: 0.02 });
  assert.strictEqual(a.q_attack, null);           // out of range
  assert.strictEqual(a.q_marriage, null);       // missing
  assert.deepStrictEqual(a.q_sincere, { noul: 0.9 });
});

test('readAnswers rejects a choice that is not an option', () => {
  const req = writerRequest({ name: 'X', died: 1800, titles: [] }, { claims: [], summary: '' }, rules);
  assert.strictEqual(readAnswers({ answers: { q_writer: { choice: 'maybe', probabilities: {} } } }, req).q_writer, null);
  const ok = readAnswers({ answers: { q_writer: { choice: 'fine', probabilities: { fine: 0.9, out: 0.05, complicated: 0.05 }, confidence: 0.9 } } }, req).q_writer;
  assert.strictEqual(ok.choice, 'fine');
});

test('pYes reads a noul, a yes/no choice, or nothing', () => {
  assert.strictEqual(pYes({ noul: 0.12 }), 0.12);
  assert.strictEqual(pYes({ choice: 'no', probabilities: { yes: 0.12, no: 0.88 } }), 0.12);
  assert.strictEqual(pYes(null), null);
});

test('writer, context and pair requests have the right options', () => {
  const w = writerRequest({ name: 'Jane Doe', died: 1850, titles: ['a'] }, { claims: [], summary: 'quiet life' }, rules);
  assert.deepStrictEqual(Object.keys(w.questions.q_writer.criteria), ['fine', 'out', 'complicated']);
  const c = contextRequest('The people Jefferson refers to here were enslaved at Monticello.', letter, rules);
  assert.strictEqual(c.questions.q_context.type, 'noul');
  const p = pairRequest([letter, { ...letter, id: 'cand_2', text: 'x'.repeat(5000) }]);
  assert.deepStrictEqual(Object.keys(p.questions.q_best.criteria), ['l1', 'l2']);
  assert.ok(p.questions.q_best.criteria.l2.length <= 1300);
});

test('makeSend throws with no key, on a non-OK answer, and on a timeout', async () => {
  await assert.rejects(makeSend({ apiKey: '' })({}), /TYPESAFE_API_KEY/);
  const bad = async () => ({ ok: false, status: 401, json: async () => ({ error: 'no' }) });
  await assert.rejects(makeSend({ apiKey: 'k', fetch: bad })({}), /JEV 401/);
  // (a real fetch keeps the process alive while it waits; the fake holds a timer for the same reason)
  const slow = (url, { signal }) => new Promise((_, rej) => { const t = setTimeout(() => {}, 1000); signal.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason); }); });
  await assert.rejects(makeSend({ apiKey: 'k', fetch: slow, timeoutMs: 20 })({}), e => e.name === 'TimeoutError');
});

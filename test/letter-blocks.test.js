const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setDeps } = require('../lib/deps');
const { makeOutputs } = require('../lib/outputs');
const { loadRules, loadSettings, loadPairs } = require('../lib/rules');
const { fakeModel, fakeJev } = require('./helpers/fakes');
const { normalize, verifyQuote } = require('../lib/quotes');
const { gateFactsNode } = require('../lib/nodes/gate-facts');
const { readLetterNode } = require('../lib/nodes/read-letter');
const { writeContextLineNode } = require('../lib/nodes/write-context-line');
const { recordNode } = require('../lib/nodes/record');
const { formatMarkLine } = require('../lib/marks');
const { letterCard } = require('../lib/cards');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-'));
const deps = ({ model = fakeModel(), jev = fakeJev(() => ({})), excluded = ['Ann Smith', 'Edmund Crale'] } = {}) => {
  const out = makeOutputs({ root: tmp() });
  setDeps({ model, jev, rules: loadRules(), settings: loadSettings(), out, now: () => '2026-10-29T00:00:00.000Z', excluded, excludedPairs: loadPairs() });
  return out;
};
const TEXT = 'Dear brother,\nI am tired of the rain, and the bread rose today. We laughed at the dog eating cake.';
const letter = (over = {}) => ({
  id: 'cand_1', title: 'Jane Doe to John Doe, 1820', text: TEXT, date: '1820', year: 1820, themes: ['family'], era: '1800_1900',
  author: { key: 'jane-doe', name: 'Jane Doe', died: 1850 }, recipient: { key: 'john-doe', name: 'John Doe' },
  edition: { year: 1890, title: 'Letters' }, rightsNote: null, duplicateOf: null, status: 'waiting', ...over
});
const fine = { ruling: 'fine', by: 'agent' };
const config = id => ({ configurable: { thread_id: id } });

test('verifyQuote: spacing, line breaks, curly quotes and split hyphens still match; a changed word does not', () => {
  assert.strictEqual(verifyQuote('“I am  tired”', 'He said "I am\ntired of it"'), true);
  assert.strictEqual(verifyQuote('the bread rose tomorrow', 'and the bread rose to-\nmorrow'), true);
  assert.strictEqual(verifyQuote('I am sleepy of the rain', TEXT), false);
  assert.strictEqual(verifyQuote('the bread', TEXT), false);       // too short to prove anything
  assert.strictEqual(normalize('A — B'), normalize('a - b'));
});

test('gate_facts: known failing facts reject', async () => {
  deps();
  const cases = [
    [letter({ author: { key: 'x', name: 'X', died: 1902 } }), 'public-domain'],
    [letter({ edition: { year: 1935, title: 'T' } }), 'edition'],
    [letter({ author: { key: 'ann-smith', name: 'Ann Smith', died: 1797 } }), 'excluded'],
    [letter({ author: { key: 'edmund-crale', name: 'Mr. Edmund Crale', died: 1821 } }), 'excluded'],
    [letter({ duplicateOf: 'cand_2' }), 'duplicate']
  ];
  for (const [l, rule] of cases) {
    const r = await gateFactsNode({ letter: l, writer: fine });
    assert.strictEqual(r.lane, 'reject', rule);
    assert.ok(r.gate.failed.includes(rule), `${rule}: ${r.gate.failed}`);
  }
  const out = await gateFactsNode({ letter: letter(), writer: { ruling: 'out' } });
  assert.deepStrictEqual([out.lane, out.gate.failed], ['reject', ['writer-out']]);
});

test('gate_facts: a letter between an excluded pair is out, either direction, by key or by name', async () => {
  deps();
  const fine = { ruling: 'fine' };
  const nelson = letter({ author: { key: 'horatio-nelson', name: 'Horatio Nelson', died: 1805 }, recipient: { key: 'emma-hamilton', name: 'Emma Hamilton' } });
  assert.deepStrictEqual((await gateFactsNode({ letter: nelson, writer: fine })).gate.failed, ['excluded-pair']);
  const teresa = letter({ author: { key: null, name: 'Teresa Guiccioli', died: 1873 }, recipient: { key: 'lord-byron', name: 'Lord Byron' } });
  assert.deepStrictEqual((await gateFactsNode({ letter: teresa, writer: fine })).gate.failed, ['excluded-pair']);
  const toBrother = letter({ author: { key: 'horatio-nelson', name: 'Horatio Nelson', died: 1805 }, recipient: { key: 'william-nelson', name: 'William Nelson' } });
  assert.deepStrictEqual((await gateFactsNode({ letter: toBrother, writer: fine })).gate.failed, []);
});

test('gate_facts: an open-license note passes the edition rule', async () => {
  deps();
  const r = await gateFactsNode({ letter: letter({ edition: { year: 1990, title: 'T' }, rightsNote: 'open-license (CC BY-SA)' }), writer: fine });
  assert.strictEqual(r.gate.pass, true);
});

test('gate_facts: unknown facts are missing, not a reject; an early date settles the death year', async () => {
  deps();
  const r = await gateFactsNode({ letter: letter({ author: { key: 'x', name: 'X', died: null }, edition: null, year: 1850 }), writer: fine });
  assert.strictEqual(r.lane, undefined);
  assert.deepStrictEqual(r.gate.missing.sort(), ['death-year', 'edition']);
  const early = await gateFactsNode({ letter: letter({ author: { key: 'x', name: 'X', died: null }, year: 1750 }), writer: fine });
  assert.deepStrictEqual(early.gate.missing, []);
  assert.strictEqual(early.gate.pass, true);
});

test('gate_facts throws when the writer has no ruling yet', async () => {
  deps();
  await assert.rejects(gateFactsNode({ letter: letter() }), /no writer ruling/);
});

test('read_letter keeps verified quotes, flags, and counts tries', async () => {
  const model = fakeModel([{ tool_calls: [{ name: 'report_evidence', id: '1', type: 'tool_call', args: {
    evidence: [
      { rule: 'real_person', for: ['the bread rose today'], against: [], note: 'baking' },
      { rule: 'attack', for: ['he was a fool and a brute'], against: ['We laughed at the dog eating cake'], note: 'amused' }
    ],
    mentionsEnslaved: false, needsContextLine: false, datedWords: []
  } }] }]);
  deps({ model });
  const r = await readLetterNode({ letter: letter(), tries: 0 });
  assert.strictEqual(r.readOk, true);
  assert.strictEqual(r.tries, 1);
  assert.deepStrictEqual(r.evidence.real_person.quotes, ['the bread rose today']);
  assert.deepStrictEqual(r.evidence.attack.quotes, []);                       // not in the letter: dropped
  assert.deepStrictEqual(r.evidence.attack.against, ['We laughed at the dog eating cake']);
  assert.deepStrictEqual(r.flags, { mentionsEnslaved: false, needsContextLine: false, datedWords: [] });
});

test('read_letter with no verifiable quote is not ok', async () => {
  const model = fakeModel([{ tool_calls: [{ name: 'report_evidence', id: '1', type: 'tool_call', args: { evidence: [{ rule: 'sincere', for: ['words that are not there'], against: [], note: '' }], mentionsEnslaved: false, needsContextLine: false, datedWords: [] } }] }]);
  deps({ model });
  const r = await readLetterNode({ letter: letter(), tries: 1 });
  assert.deepStrictEqual([r.readOk, r.tries], [false, 2]);
});

test('read_letter that throws or gives no report is not ok and does not throw', async () => {
  deps({ model: fakeModel([new Error('the reader broke')]) });
  assert.strictEqual((await readLetterNode({ letter: letter(), tries: 0 })).readOk, false);
  deps({ model: fakeModel([{ content: 'I think it is fine.' }]) });
  assert.strictEqual((await readLetterNode({ letter: letter(), tries: 0 })).readOk, false);
});

test('write_context_line: the LLM drafts, JEV checks, a low score is not ok, a failure is null', async () => {
  deps({ model: fakeModel([{ content: 'The people named here were enslaved at Monticello.' }]), jev: fakeJev(() => ({ answers: { q_context: { noul: 0.9 } } })) });
  const ok = await writeContextLineNode({ letter: letter(), flags: { datedWords: [], mentionsEnslaved: true } });
  assert.deepStrictEqual([ok.contextLine.text, ok.contextLine.pYes, ok.contextLine.ok], ['The people named here were enslaved at Monticello.', 0.9, true]);
  deps({ model: fakeModel([{ content: 'Sadly, these poor people were enslaved.' }]), jev: fakeJev(() => ({ answers: { q_context: { noul: 0.2 } } })) });
  assert.strictEqual((await writeContextLineNode({ letter: letter(), flags: {} })).contextLine.ok, false);
  deps({ model: fakeModel([new Error('down')]) });
  assert.strictEqual((await writeContextLineNode({ letter: letter(), flags: {} })).contextLine, null);
});

test('write_context_line: no dated word for a group of people (JEV) means no line is needed, and nothing is drafted (Nov 3)', async () => {
  const model = fakeModel([new Error('the model must not be called')]);
  deps({ model, jev: fakeJev(body => ({ answers: { q_context_need: { noul: 0.05 } } })) });
  const r = await writeContextLineNode({ letter: letter(), flags: { datedWords: ['ducats', 'your Honour'], mentionsEnslaved: false, needsContextLine: true } });
  assert.deepStrictEqual([r.contextLine, r.flags.needsContextLine, r.flags.datedWords], [null, false, ['ducats', 'your Honour']]);
  assert.strictEqual(model.calls.length, 0);
  // a mention of enslaved people always gets a line: JEV isn't asked whether one is needed
  const jev = fakeJev(() => ({ answers: { q_context: { noul: 0.9 } } }));
  deps({ model: fakeModel([{ content: 'A plain fact.' }]), jev });
  const e = await writeContextLineNode({ letter: letter(), flags: { datedWords: [], mentionsEnslaved: true, needsContextLine: true } });
  assert.strictEqual(e.contextLine.text, 'A plain fact.');
  assert.deepStrictEqual(jev.calls.map(c => Object.keys(c.questions)), [['q_context']]);
});

test('record: an agent reject writes an r line; twice for one thread writes once', async () => {
  const out = deps();
  const s = { letter: letter(), lane: 'reject', reasons: ['attack 0.91: "he was a brute"'], gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {} };
  await recordNode(s, config('letter:cand_1'));
  await recordNode(s, config('letter:cand_1'));
  assert.strictEqual(out.readJsonl('decisions.jsonl').length, 1);
  const lines = out.readLines('agent-marks.txt');
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^r  cand_1 \| Jane Doe to John Doe, 1820 \| theme:family\/era:1800_1900 \| reason: agent: attack 0\.91/);
  const d = out.readJsonl('decisions.jsonl')[0];
  assert.match(d.rulesVersion, /^[0-9a-f]{12}$/);
  assert.strictEqual(d.settings.pairCap, 15);
  assert.ok(d.models.llm && d.models.jev);
});

test("record: the reviewer's answers are theirs; skip writes no mark; a pick waits for the picking step", async () => {
  const out = deps();
  const base = { letter: letter(), gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {}, reasons: [] };
  await recordNode({ ...base, lane: 'ask', human: { action: 'reject', reason: 'not for me' } }, config('a'));
  await recordNode({ ...base, letter: letter({ id: 'cand_2' }), lane: 'ask', human: { action: 'skip' } }, config('b'));
  await recordNode({ ...base, letter: letter({ id: 'cand_3' }), lane: 'pick' }, config('c'));
  const lines = out.readLines('agent-marks.txt');
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /reason: human: not for me$/);
  const d = out.readJsonl('decisions.jsonl');
  assert.deepStrictEqual(d.map(x => [x.lane, x.mark, x.by]), [['reject', 'r', 'human'], ['ask', null, 'agent'], ['pick', null, 'agent']]);
});

test('record: a pick with missing facts is needs-facts, not a pick', async () => {
  const out = deps();
  await recordNode({ letter: letter(), lane: 'pick', gate: { pass: true, failed: [], missing: ['edition'] }, jev: {}, evidence: {}, reasons: [] }, config('a'));
  assert.strictEqual(out.readJsonl('decisions.jsonl')[0].lane, 'needs-facts');
});

test("record: a context line goes to context-lines.jsonl, with the reviewer's edit", async () => {
  const out = deps();
  await recordNode({ letter: letter(), lane: 'ask', gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {}, reasons: [],
    contextLine: { text: 'draft', pYes: 0.8, ok: true }, human: { action: 'approve', contextLine: 'their version' } }, config('a'));
  const c = out.readJsonl('context-lines.jsonl')[0];
  assert.deepStrictEqual([c.draft, c.text, c.by], ['draft', 'their version', 'human']);
});

test('formatMarkLine matches the review tool line format, with or without themes', () => {
  assert.strictEqual(formatMarkLine({ mark: 'a', letter: letter(), by: 'agent', reason: 'picked 1 of 3' }),
    'a  cand_1 | Jane Doe to John Doe, 1820 | theme:family/era:1800_1900 | reason: agent: picked 1 of 3');
  assert.strictEqual(formatMarkLine({ mark: 'r', letter: letter({ themes: [], era: null }), by: 'human', reason: 'x' }),
    'r  cand_1 | Jane Doe to John Doe, 1820 | reason: human: x');
});

test('letterCard lists each rule with its probability and quote, and the missing facts', () => {
  const card = letterCard({ letter: letter(), writer: fine, lane: 'ask', reasons: ['r'], gate: { missing: ['edition'] },
    evidence: { attack: { quotes: ['We laughed at the dog eating cake'], against: [], note: '' } },
    jev: { q_attack: { noul: 0.2 }, q_sincere: { noul: 0.9 } } });
  const attack = card.rules.find(r => r.id === 'attack');
  assert.deepStrictEqual([attack.pYes, attack.quote], [0.2, 'We laughed at the dog eating cake']);
  assert.deepStrictEqual(card.highlights, [{ quote: 'We laughed at the dog eating cake', ruleId: 'attack' }]);
  assert.deepStrictEqual(card.factsMissing, ['edition']);
  assert.strictEqual(card.rules.length, 16);
});

test('record: a trial thread writes to its trial folder, never to agent-marks.txt', async () => {
  const out = deps();
  await recordNode({ letter: letter(), lane: 'reject', reasons: ['x'], gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {} }, config('trial:t1:letter:cand_1'));
  assert.strictEqual(out.readLines('agent-marks.txt').length, 0);
  assert.strictEqual(out.readJsonl('decisions.jsonl').length, 0);
  assert.strictEqual(out.readJsonl('trials/t1/decisions.jsonl')[0].mark, 'r');
});

test('review fix: after the reviewer was asked, the lane is theirs; a skip is ask; a bad answer throws', async () => {
  const out = deps();
  const base = { letter: letter(), gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {}, reasons: [], lane: 'pick', contextLine: { text: 'x', pYes: 0.9, ok: true } };
  await recordNode({ ...base, human: { action: 'skip' } }, config('a'));
  await recordNode({ ...base, letter: letter({ id: 'cand_2' }), human: { action: 'approve' } }, config('b'));
  await recordNode({ ...base, letter: letter({ id: 'cand_3' }), human: { action: 'hold' } }, config('c'));
  const d = out.readJsonl('decisions.jsonl');
  assert.deepStrictEqual(d.map(x => [x.lane, x.agentLane, x.mark]), [['ask', 'pick', null], ['approved', 'pick', 'a'], ['held', 'pick', 'h']]);
  await assert.rejects(recordNode({ ...base, letter: letter({ id: 'cand_4' }), human: { action: 'Approve' } }, config('d')), /not an answer/);
  await assert.rejects(recordNode({ ...base, letter: letter({ id: 'cand_5' }), human: {} }, config('e')), /not an answer/);
});

test('review fix: a crash between the mark line and the decision line does not write the mark twice', async () => {
  const out = deps();
  const s = { letter: letter(), lane: 'reject', reasons: ['x'], gate: { pass: true, failed: [], missing: [] }, jev: {}, evidence: {} };
  out.appendLine('agent-marks.txt', 'r  cand_1 | Jane Doe to John Doe, 1820 | reason: agent: x');   // the mark made it, the decision didn't
  await recordNode(s, config('letter:cand_1'));
  assert.strictEqual(out.readLines('agent-marks.txt').length, 1);
  assert.strictEqual(out.readJsonl('decisions.jsonl').length, 1);
});

test('review fix: gate_facts and save_writer refuse a ruling that is not fine or out', async () => {
  deps();
  await assert.rejects(gateFactsNode({ letter: letter(), writer: { ruling: 'complicated' } }), /ruling/);
  const { saveWriterNode } = require('../lib/nodes/save-writer');
  await assert.rejects(saveWriterNode({ writer: { key: 'k', name: 'K' }, jev: { choice: 'complicated', probabilities: {} }, human: { ruling: 'maybe' } }), /ruling/);
  await assert.rejects(saveWriterNode({ writer: { key: 'k', name: 'K' }, jev: { choice: 'complicated', probabilities: {} } }), /ruling/);
});

test('review fix: code backs up the reader on mentions of enslaved people', async () => {
  const model = fakeModel([{ tool_calls: [{ name: 'report_evidence', id: '1', type: 'tool_call', args: {
    evidence: [{ rule: 'real_person', for: ['the bread rose today'], against: [], note: '' }], mentionsEnslaved: false, needsContextLine: false, datedWords: [] } }] }]);
  deps({ model });
  const r = await readLetterNode({ letter: letter({ text: TEXT + ' Our slaves were sent to the field.' }), tries: 0 });
  assert.deepStrictEqual([r.flags.mentionsEnslaved, r.flags.needsContextLine], [true, true]);
});

test('review fix: quotes match whole words only, and forgive kept hyphens and dash spacing', () => {
  assert.strictEqual(verifyQuote('he was not kind', 'he was not kindly to me'), false);
  assert.strictEqual(verifyQuote('art is long indeed', 'my heart is long indeed'), false);
  assert.strictEqual(verifyQuote('see you to-morrow then', 'I will see you to-\nmorrow then'), true);
  assert.strictEqual(verifyQuote('a well-known man here', 'a well-\nknown man here'), true);
  assert.strictEqual(verifyQuote('he came — and went away', 'he came—and went away'), true);
});

test('letterCard gives each rule every quote for and against, and the reader\'s note', () => {
  const card = letterCard({ letter: letter(), writer: fine, lane: 'ask', reasons: [], gate: {},
    evidence: { attack: { quotes: ['a b c d', 'e f g h'], against: ['i j k l'], note: 'amused, not contemptuous' } }, jev: { q_attack: { noul: 0.3 } } });
  const attack = card.rules.find(r => r.id === 'attack');
  assert.deepStrictEqual([attack.quotes, attack.againstQuotes, attack.note], [['a b c d', 'e f g h'], ['i j k l'], 'amused, not contemptuous']);
  assert.strictEqual(card.rules.find(r => r.id === 'sexual').read, false);
  assert.strictEqual(attack.read, true);
});

test('the read prompt asks for a note on every rule, saying what bears on it', () => {
  const { read } = require('../lib/prompts');
  assert.match(read(loadRules()), /one sentence/i);
});

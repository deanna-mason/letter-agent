// Rule updates after the first runs: the hard-scene warning, the grooming and ordinary-life wording, and theme proposals.
const test = require('node:test');
const assert = require('node:assert');
const { loadRules, loadSettings, loadThemes, WARN_IDS } = require('../lib/rules');
const { letterRequest } = require('../lib/jev');
const { allAnswered, warningsFor } = require('../lib/judge-helpers');
const { laneFromAnswers } = require('../lib/rejudge');
const { letterCard } = require('../lib/cards');
const prompts = require('../lib/prompts');
const { judgeLetterNode } = require('../lib/graph/judge-letter');
const { themeRequest, proposeThemes, THEME_KEYS } = require('../lib/themes');
const { pick } = require('../lib/pick');
const { graphDeps, letterAnswers, letter } = require('./helpers/graph-deps');
const { fakeJev } = require('./helpers/fakes');

const rules = loadRules();
const flagsOff = { mentionsEnslaved: false, needsContextLine: false, datedWords: [] };

test('the hard-scene warning is in the rules, with its card text', () => {
  assert.deepStrictEqual(WARN_IDS, ['hard_scene']);
  const w = rules.warn.find(r => r.id === 'hard_scene');
  for (const k of ['question', 'yes', 'no', 'warning']) assert.ok(String(w[k] || '').trim(), k);
  assert.match(w.warning, /serious or gruesome topic, but it seems handled well/);
});

test('the grooming and ordinary-life wording is in the rules', () => {
  const byId = id => [...rules.out, ...rules.checks].find(r => r.id === id);
  assert.match(byId('sexual').notes, /hugs and kisses with a child are at least a possible yes/);
  assert.match(byId('real_person').notes, /Ordinary life counts/);
  assert.match(byId('real_person').notes, /report to an official/);
});

test('settings have the warning and theme lines, checked like the others', () => {
  const s = loadSettings();
  assert.strictEqual(s.warnAsk, 0.30);
  assert.strictEqual(s.secondTheme, 0.25);
  assert.strictEqual(s.prisonTheme, 0.50);
  assert.throws(() => loadSettings({ warnAsk: 2 }), /warnAsk/);
  assert.throws(() => loadSettings({ secondTheme: 'x' }), /secondTheme/);
});

test('JEV is asked sixteen questions: the hard scene too', () => {
  const req = letterRequest(letter(), {}, { ruling: 'fine' }, rules);
  assert.strictEqual(Object.keys(req.questions).length, 16);
  assert.strictEqual(req.questions.q_hard_scene.type, 'noul');
});

test('an answer set without the hard scene is not all answered', () => {
  const a = letterAnswers().answers;
  assert.strictEqual(allAnswered(a), true);
  delete a.q_hard_scene;
  assert.strictEqual(allAnswered(a), false);
});

test('warningsFor: a hard scene at or over warnAsk gives the card text and the quote', () => {
  const s = loadSettings();
  const ev = { hard_scene: { quotes: ['the wounded after the battle'], against: [] } };
  assert.deepStrictEqual(warningsFor(letterAnswers({ hard_scene: 0.29 }).answers, ev, s, rules), []);
  const w = warningsFor(letterAnswers({ hard_scene: 0.30 }).answers, ev, s, rules);
  assert.strictEqual(w.length, 1);
  assert.strictEqual(w[0].id, 'hard_scene');
  assert.match(w[0].text, /handled well/);
  assert.strictEqual(w[0].quote, 'the wounded after the battle');
});

const judge = async (over, extra = {}) => {
  graphDeps({ jev: fakeJev(() => letterAnswers(over)) });
  return judgeLetterNode({ letter: letter(), writer: { ruling: 'fine' }, evidence: {}, flags: flagsOff, ...extra });
};

test('judge_letter: a hard scene sends a would-be pick to the reviewer, with the warning', async () => {
  const r = await judge({ hard_scene: 0.6 });
  assert.strictEqual(r.lane, 'ask');
  assert.match(r.reasons[0], /^hard_scene 0\.60/);
  assert.strictEqual(r.warnings.length, 1);
  const clear = await judge({});
  assert.strictEqual(clear.lane, 'pick');
  assert.deepStrictEqual(clear.warnings, []);
});

test('judge_letter: a hard scene never softens a reject, and the warning still rides along on an ask', async () => {
  const rej = await judge({ graphic_violence: 0.8, hard_scene: 0.9 }, { evidence: { graphic_violence: { quotes: ['…'] } } });
  assert.strictEqual(rej.lane, 'reject');
  const ask = await judge({ attack: 0.2, hard_scene: 0.9 });
  assert.strictEqual(ask.lane, 'ask');
  assert.match(ask.reasons[0], /^attack/);
  assert.strictEqual(ask.warnings.length, 1);
});

test('laneFromAnswers agrees with judge_letter on hard scenes', async () => {
  const s = loadSettings();
  for (const over of [{ hard_scene: 0.6 }, { hard_scene: 0.29 }, { attack: 0.2, hard_scene: 0.9 }, { sincere: 0.4, hard_scene: 0.5 }]) {
    const core = await judge(over);
    const re = laneFromAnswers({ jev: core.jev, flags: flagsOff }, s);
    assert.strictEqual(re.lane, core.lane, JSON.stringify(over));
    assert.deepStrictEqual(re.reasons, core.reasons, JSON.stringify(over));
  }
});

test('the card shows the warning, and the hard scene among the rules', () => {
  const s = loadSettings();
  const jev = letterAnswers({ hard_scene: 0.7 }).answers;
  const card = letterCard({ letter: letter(), writer: { ruling: 'fine' }, jev, lane: 'ask', reasons: [], gate: {}, evidence: {},
    warnings: warningsFor(jev, {}, s, rules) });
  assert.strictEqual(card.warnings[0].text, rules.warn[0].warning);
  assert.strictEqual(card.rules.find(r => r.id === 'hard_scene').kind, 'warn');
});

test('the reader is asked about the hard scene too', () => {
  assert.match(prompts.read(rules), /hard_scene/);
});

// ---- themes ----

const themes = loadThemes();

test('the theme list: 15 main keys plus prison as second only, keys exactly as the site uses them', () => {
  assert.deepStrictEqual(THEME_KEYS, ['love', 'family', 'friendship', 'grief', 'being-ill', 'doubt-and-faith', 'far-from-home', 'war',
    'public-life', 'work-and-money', 'making-something', 'science', 'everyday-life', 'funny', 'nature']);
  assert.strictEqual(themes.prison.key, 'prison');
  assert.ok(!THEME_KEYS.includes('prison'));
  assert.match(themes.version, /^[0-9a-f]{12}$/);
});

test('themeRequest: one choice over the 15 main themes, a prison yes/no, and the hunted theme only as a hint', () => {
  const req = themeRequest(letter({ themes: ['friendship'] }), themes);
  assert.deepStrictEqual(Object.keys(req.questions.q_theme.criteria), THEME_KEYS);
  assert.strictEqual(req.questions.q_theme.type, 'choice');
  assert.strictEqual(req.questions.q_prison.type, 'noul');
  assert.strictEqual(req.state.huntedTheme, 'friendship');
  assert.match(req.questions.q_theme.instructions, /only a hint/);
});

const themeJev = (probabilities, prison = 0.02) => fakeJev(() => {
  const choice = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
  return { answers: { q_theme: { choice, probabilities, confidence: 0.5 }, q_prison: { noul: prison } } };
});
const decision = (over = {}) => ({ jev: letterAnswers(over).answers });

test('proposeThemes: main is the top choice; second is the runner-up only at or over secondTheme', async () => {
  graphDeps({ jev: themeJev({ family: 0.6, grief: 0.3, war: 0.1 }) });
  assert.deepStrictEqual((await proposeThemes(letter(), decision())).themes, ['family', 'grief']);
  graphDeps({ jev: themeJev({ family: 0.8, grief: 0.24 }) });
  assert.deepStrictEqual((await proposeThemes(letter(), decision())).themes, ['family']);
});

test('proposeThemes: prison is the second theme when its yes is sure enough, and never the main', async () => {
  graphDeps({ jev: themeJev({ family: 0.6, grief: 0.3 }, 0.8) });
  assert.deepStrictEqual((await proposeThemes(letter(), decision())).themes, ['family', 'prison']);
  graphDeps({ jev: themeJev({ family: 0.6, grief: 0.3 }, 0.49) });
  assert.deepStrictEqual((await proposeThemes(letter(), decision())).themes, ['family', 'grief']);
});

test('proposeThemes: Nature and animals is dropped when the animal-cruelty chance is at the ask line', async () => {
  graphDeps({ jev: themeJev({ nature: 0.6, 'everyday-life': 0.3 }) });
  assert.deepStrictEqual((await proposeThemes(letter(), decision({ animal_cruelty: 0.02 }))).themes, ['nature', 'everyday-life']);
  const r = await proposeThemes(letter(), decision({ animal_cruelty: 0.10 }));
  assert.deepStrictEqual(r.themes, ['everyday-life']);
  assert.match(r.note, /animal_cruelty/);
  // no answers saved for the letter (an approval made elsewhere): nature can't be checked, so it isn't proposed
  assert.ok(!(await proposeThemes(letter(), null)).themes.includes('nature'));
});

test('proposeThemes: no usable answer from JEV proposes nothing', async () => {
  graphDeps({ jev: fakeJev(() => { throw new Error('down'); }) });
  const r = await proposeThemes(letter(), decision());
  assert.strictEqual(r.themes, null);
  assert.match(r.note, /down/);
});

const A = { key: 'abigail-adams', name: 'Abigail Adams', died: 1818 };
const J = { key: 'john-adams', name: 'John Adams', died: 1826 };
const L = (n, over = {}) => letter({ id: `cand_${n}`, author: A, recipient: { key: J.key, name: J.name }, text: `Letter ${n}.`, ...over });
const pickDecision = id => ({ id, lane: 'pick', mark: null, by: 'agent', jev: letterAnswers().answers });

test('pick (write): every picked letter and every approval made here gets a themes.txt line, once', async () => {
  const d = graphDeps({ jev: themeJev({ love: 0.7, family: 0.3 }) });
  const letters = [L(1), L(2), L(3, { status: 'waiting' })];
  const decisions = [pickDecision('cand_1'), pickDecision('cand_2'), { id: 'cand_3', lane: 'approved', mark: 'a', by: 'human', jev: letterAnswers().answers }];
  await pick({ letters, decisions, write: true });
  const lines = d.out.readLines('themes.txt');
  assert.deepStrictEqual(lines.sort(), ['cand_1 | themes: love, family', 'cand_2 | themes: love, family', 'cand_3 | themes: love, family']);
  assert.strictEqual(d.out.readJsonl('themes.jsonl').length, 3);
  await pick({ letters, decisions, write: true });
  assert.strictEqual(d.out.readLines('themes.txt').length, 3);
});

test('pick: a trial or a dry pick writes no themes', async () => {
  const d = graphDeps({ jev: themeJev({ love: 0.7 }) });
  const letters = [L(1)];
  await pick({ letters, decisions: [pickDecision('cand_1')], trial: true, write: true });
  await pick({ letters, decisions: [pickDecision('cand_1')] });
  assert.strictEqual(d.out.readLines('themes.txt').length, 0);
});

test('pick: a letter JEV gives no theme for gets no line, and is tried again next time', async () => {
  const d = graphDeps({ jev: fakeJev(body => { if (body.questions.q_theme) throw new Error('down'); return {}; }) });
  await pick({ letters: [L(1)], decisions: [pickDecision('cand_1')], write: true });
  assert.strictEqual(d.out.readLines('themes.txt').length, 0);
  assert.match(d.out.readJsonl('themes.jsonl')[0].note, /down/);
});

// ---- review fixes (Oct 30) ----

test('review fix: a pick judged before the hard-scene question is not proposed; it waits for a re-run', async () => {
  const d = graphDeps({ jev: themeJev({ love: 0.7 }) });
  const old = letterAnswers().answers; delete old.q_hard_scene;
  const r = await pick({ letters: [L(1), L(2)], decisions: [{ ...pickDecision('cand_1'), jev: old }, pickDecision('cand_2')], write: true });
  assert.deepStrictEqual(r.picked, ['cand_2']);
  assert.deepStrictEqual(r.stale, ['cand_1']);
  assert.ok(!d.out.readLines('agent-marks.txt').some(l => l.includes('cand_1')));
  assert.match(r.notes.join(' '), /judged before/);
});

test('review fix: re-sorting a trial made under other rules is refused', () => {
  const { rejudge } = require('../lib/rejudge');
  const d = graphDeps();
  d.out.append('trials/old/decisions.jsonl', { threadId: 'trial:old:letter:cand_1', id: 'cand_1', lane: 'pick', jev: letterAnswers().answers, rulesVersion: 'aaaaaaaaaaaa' });
  assert.throws(() => rejudge({ fromTrialId: 'old', toTrialId: 'new' }), /rules .*fresh trial/);
});

test('review fix: one picking step at a time; a second gets a busy error', async () => {
  let release;
  graphDeps({ jev: fakeJev(() => new Promise(r => { release = () => r({ answers: { q_theme: { choice: 'love', probabilities: { love: 0.9 }, confidence: 0.5 }, q_prison: { noul: 0 } } }); })) });
  const { BusyError } = require('../lib/runs');
  const first = pick({ letters: [L(1)], decisions: [pickDecision('cand_1')], write: true });
  await new Promise(r => setImmediate(r));
  await assert.rejects(pick({ letters: [L(1)], decisions: [pickDecision('cand_1')], write: true }), BusyError);
  while (!release) await new Promise(r => setImmediate(r));
  release();
  await first;
});

test('review fix: the warning stays on the card even when another answer was missing', async () => {
  const a = letterAnswers({ hard_scene: 0.9 }); delete a.answers.q_marriage;
  graphDeps({ jev: fakeJev(() => a) });
  const r = await judgeLetterNode({ letter: letter(), writer: { ruling: 'fine' }, evidence: {}, flags: flagsOff });
  assert.strictEqual(r.lane, 'ask');
  assert.strictEqual(r.warnings.length, 1);
});

test('review fix: re-sorting keeps the quotes in reasons and warnings, like judge_letter', async () => {
  const s = loadSettings();
  const evidence = { hard_scene: { quotes: ['the wounded after the battle'], against: [] } };
  graphDeps({ jev: fakeJev(() => letterAnswers({ hard_scene: 0.6 })) });
  const core = await judgeLetterNode({ letter: letter(), writer: { ruling: 'fine' }, evidence, flags: flagsOff });
  const re = laneFromAnswers({ jev: core.jev, flags: flagsOff, quotes: { hard_scene: ['the wounded after the battle'] } }, s);
  assert.deepStrictEqual(re.reasons, core.reasons);
  assert.deepStrictEqual(re.warnings, core.warnings);
});

test('review fix: no theme proposal for a letter whose latest decision is a reject', async () => {
  const d = graphDeps({ jev: themeJev({ love: 0.7 }) });
  d.out.appendLine('agent-marks.txt', 'a  cand_1 | Jane Doe to John Doe, 1820 | reason: agent: picked');
  const { writeThemes } = require('../lib/themes');
  await writeThemes({ letters: [L(1)], decisions: [{ id: 'cand_1', lane: 'reject', mark: 'r', by: 'human' }] });
  assert.strictEqual(d.out.readLines('themes.txt').length, 0);
});

test('review fix: the themes file is checked: the 16 keys, nature, and an out rule for the nature check', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'rules', 'themes.yaml'), 'utf8');
  const tmp = path.join(os.tmpdir(), `themes-${process.pid}.yaml`);
  const bad = (from, to, re) => { fs.writeFileSync(tmp, src.replace(from, to)); try { assert.throws(() => loadThemes(tmp), re); } finally { fs.unlinkSync(tmp); } };
  bad('key: everyday-life', 'key: everyday', /theme keys/);
  bad('natureCheck: animal_cruelty', 'natureCheck: cruelty', /natureCheck/);
});

test('review fix: a proposed letter waiting to run again still fills its pair slot, and gets no themes meanwhile', async () => {
  const d = graphDeps({ jev: themeJev({ love: 0.7 }), settings: { pairCap: 1 } });
  const old = letterAnswers().answers; delete old.q_hard_scene;
  d.out.appendLine('agent-marks.txt', 'a  cand_1 | Jane Doe to John Doe, 1820 | reason: agent: picked');
  const decisions = [{ ...pickDecision('cand_1'), jev: old }, pickDecision('cand_2')];
  const r = await pick({ letters: [L(1), L(2)], decisions, write: true });
  assert.deepStrictEqual(r.picked, []);
  assert.deepStrictEqual(r.bench, ['cand_2']);
  assert.ok(!d.out.readLines('themes.txt').some(l => l.startsWith('cand_1 ')));
});

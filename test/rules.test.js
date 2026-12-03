const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadRules, loadSettings, OUT_RULE_IDS, CHECK_IDS } = require('../lib/rules');

const rules = loadRules();
const byId = id => [...rules.out, ...rules.checks].find(r => r.id === id);

test('every out rule and check is there, with a question and both answers', () => {
  assert.deepStrictEqual(OUT_RULE_IDS, ['sexual', 'romance_bodies', 'graphic_violence', 'animal_cruelty', 'attack', 'put_down', 'language', 'contempt_people', 'enslaved_contempt', 'marriage', 'not_a_letter']);
  assert.deepStrictEqual(CHECK_IDS, ['sincere', 'real_person', 'recognizable', 'easy_to_follow']);
  for (const id of [...OUT_RULE_IDS, ...CHECK_IDS]) {
    const r = byId(id);
    assert.ok(r, id);
    for (const k of ['question', 'yes', 'no']) assert.ok(String(r[k] || '').trim(), `${id}.${k}`);
  }
});

test("the reviewer's carve-outs are in the wording", () => {
  assert.match(byId('romance_bodies').no, /kiss/);
  assert.match(byId('attack').notes, /asinus/);
  assert.match(byId('put_down').notes, /wife being shared/);
  assert.match(byId('put_down').notes, /fat man/);
  assert.match(byId('language').notes, /donkey/);
  assert.match(byId('sincere').notes, /pious/);
  assert.match(byId('easy_to_follow').notes, /old custom/);
  assert.match(rules.writer.instructions, /standards of their own time/);
  assert.strictEqual(rules.codeRules.datedBeforeMeansDead, 1800);
});

test('the version is a hash of the file and changes with one byte', () => {
  assert.match(rules.version, /^[0-9a-f]{12}$/);
  const tmp = path.join(os.tmpdir(), `rules-${process.pid}.yaml`);
  fs.writeFileSync(tmp, fs.readFileSync(path.join(__dirname, '..', 'rules', 'letters-rules.yaml'), 'utf8') + ' ');
  try { assert.notStrictEqual(loadRules(tmp).version, rules.version); } finally { fs.unlinkSync(tmp); }
});

test('settings start where the spec says', () => {
  const s = loadSettings();
  assert.strictEqual(s.pairCap, 15);
  assert.strictEqual(s.outAsk, 0.10);
  assert.strictEqual(s.contextLinesAuto, false);
});

test('review fix: a missing or broken threshold throws instead of failing open', () => {
  assert.throws(() => loadSettings({ outAsk: undefined }), /outAsk/);
  assert.throws(() => loadSettings({ outReject: 1.5 }), /outReject/);
  assert.throws(() => loadSettings({ checkPublish: 'x' }), /checkPublish/);
  assert.throws(() => loadSettings({ outAskFor: { contempt_people: 2 } }), /outAskFor.contempt_people/);
  assert.throws(() => loadSettings({ outAskFor: { rudeness: 0.2 } }), /not an out rule/);
  assert.throws(() => loadSettings({ askOnly: ['rudeness'] }), /not an out rule/);
  assert.throws(() => loadSettings({ outRejectFor: { rudeness: 0.5 } }), /not an out rule/);
  assert.throws(() => loadSettings({ outRejectFor: { not_a_letter: -1 } }), /outRejectFor.not_a_letter/);
});

test('the marriage rule counts separated as married, is about love letters, and covers known lovers', () => {
  const m = rules.out.find(r => r.id === 'marriage');
  assert.match(m.notes, /separated/);
  assert.match(m.notes, /doctor/);
  assert.match(m.question, /known to have been lovers/);
});

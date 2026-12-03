const test = require('node:test');
const assert = require('node:assert');
const { outRisks, weakestCheck, allAnswered, reasonFor } = require('../lib/judge-helpers');
const { makeCheckpointer } = require('../lib/checkpointer');

const answers = {
  q_sexual: { noul: 0.01 }, q_romance_bodies: { noul: 0.02 }, q_graphic_violence: { noul: 0.01 }, q_animal_cruelty: { noul: 0.01 },
  q_attack: { noul: 0.35 }, q_put_down: { noul: 0.02 }, q_language: { noul: 0.01 }, q_contempt_people: { noul: 0.05 }, q_enslaved_contempt: { noul: 0.01 }, q_marriage: { noul: 0.12 }, q_not_a_letter: { noul: 0.03 },
  q_sincere: { noul: 0.9 }, q_real_person: { noul: 0.55 }, q_recognizable: { noul: 0.8 }, q_easy_to_follow: { noul: 0.9 }, q_hard_scene: { noul: 0.02 }
};
const evidence = { attack: { quotes: ['he is a fool'], against: [] } };

test('outRisks lists every out rule, highest first, with its quote', () => {
  const r = outRisks(answers, evidence);
  assert.strictEqual(r.length, 11);
  assert.deepStrictEqual(r[0], { id: 'attack', p: 0.35, quote: 'he is a fool' });
  assert.strictEqual(r[1].id, 'marriage');
  assert.strictEqual(r[1].quote, null);
});

test('weakestCheck is the lowest letter check', () => {
  assert.deepStrictEqual(weakestCheck(answers, evidence), { id: 'real_person', p: 0.55, quote: null });
});

test('allAnswered is false when any of the sixteen is missing', () => {
  assert.strictEqual(allAnswered(answers), true);
  assert.strictEqual(allAnswered({ ...answers, q_marriage: null }), false);
  assert.strictEqual(allAnswered(null), false);
});

test('reasonFor reads like a reason', () => {
  assert.strictEqual(reasonFor({ id: 'attack', p: 0.35, quote: 'he is a fool' }), 'attack 0.35: "he is a fool"');
  assert.strictEqual(reasonFor({ id: 'real_person', p: 0.55, quote: null }), 'real_person 0.55');
});

test('makeCheckpointer gives an SQLite saver', () => {
  const cp = makeCheckpointer(':memory:');
  assert.strictEqual(typeof cp.getTuple, 'function');
});

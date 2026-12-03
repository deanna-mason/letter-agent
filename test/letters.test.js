const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { importExport, writersOf, nameKey } = require('../lib/letters');

const DIR = path.join(__dirname, 'fixtures', 'export-small');
const letters = importExport(DIR, { testCasesFile: path.join(DIR, 'test-cases.json') });
const byId = id => letters.find(l => l.id === id);

test('every letter comes in with every field', () => {
  assert.strictEqual(letters.length, 7);
  for (const l of letters) {
    for (const k of ['id', 'text', 'wordCount', 'title', 'author', 'recipient', 'date', 'year', 'themes', 'era', 'runId', 'edition', 'duplicateOf', 'status', 'handMark', 'testCase', 'sourceKind']) {
      assert.ok(k in l, `${l.id} is missing ${k}`);
    }
  }
  assert.strictEqual(byId('cand_aaaa000000000001').text, 'Dear brother, the bread rose today and I laughed.');
});

test('a hand line in a run marks.txt wins over the row status', () => {
  const l = byId('cand_aaaa000000000006');
  assert.strictEqual(l.status, 'rejected');
  assert.deepStrictEqual(l.handMark, { mark: 'r', reason: 'boring' });
});

test('an untouched line is not a mark, and the run and themes come from it', () => {
  const l = byId('cand_aaaa000000000001');
  assert.strictEqual(l.status, 'waiting');
  assert.strictEqual(l.handMark, null);
  assert.strictEqual(l.runId, 'run_2026-09-20');
  assert.deepStrictEqual(l.themes, ['family']);
  assert.strictEqual(l.era, '1800_1900');
});

test('facts: edition year from the fact or the edition string, death year, letter year', () => {
  assert.deepStrictEqual(byId('cand_aaaa000000000001').edition, { year: 1890, title: 'Letters of Jane Doe' });
  assert.deepStrictEqual(byId('cand_aaaa000000000002').edition, { year: 1901, title: 'Doe Family Papers, 1901' });
  assert.strictEqual(byId('cand_aaaa000000000003').edition, null);
  assert.strictEqual(byId('cand_aaaa000000000001').year, 1820);
  assert.strictEqual(byId('cand_aaaa000000000006').year, 1823);
  assert.strictEqual(byId('cand_aaaa000000000004').year, null);
  assert.strictEqual(byId('cand_aaaa000000000004').author.died, null);
});

test('only strong duplicate links count', () => {
  assert.strictEqual(byId('cand_aaaa000000000004').duplicateOf, 'cand_aaaa000000000001');
  assert.strictEqual(byId('cand_aaaa000000000005').duplicateOf, null);
});

test('a writer with no key gets one from the name; recipients get name keys', () => {
  assert.strictEqual(byId('cand_aaaa000000000004').author.key, 'ann-smith');
  assert.strictEqual(byId('cand_aaaa000000000001').recipient.key, 'john-doe');
  assert.strictEqual(byId('cand_aaaa000000000004').recipient.key, null);
  assert.strictEqual(nameKey('Mrs. Abigail Adams (his wife)'), 'abigail-adams');
  assert.strictEqual(nameKey('Dr. Alexander Blagonravov'), 'alexander-blagonravov');
});

test('test cases are tagged by id', () => {
  assert.strictEqual(byId('cand_aaaa000000000003').testCase, 'never-publish');
  assert.strictEqual(byId('cand_aaaa000000000002').testCase, 'never-reject');
  assert.strictEqual(byId('cand_aaaa000000000001').testCase, null);
});

test('writersOf groups by author key and lists titles', () => {
  const w = writersOf(letters);
  const jane = w.find(x => x.key === 'jane-doe');
  assert.deepStrictEqual(jane.letterIds.sort(), ['cand_aaaa000000000001', 'cand_aaaa000000000005', 'cand_aaaa000000000006']);
  assert.strictEqual(jane.died, 1850);
  assert.ok(jane.titles.includes('Jane Doe to John Doe (her brother), March 3, 1820'));
  assert.strictEqual(w.length, 3);  // jane-doe, john-doe, ann-smith
});

test('a marked letter only in the candidates tree comes in too', () => {
  const l = byId('cand_bbbb000000000001');
  assert.strictEqual(l.text, 'Sister, the spring is here.');
  assert.strictEqual(l.status, 'approved');
  assert.strictEqual(l.sourceKind, 'candidate-tree');
  assert.deepStrictEqual(l.edition, { year: 1902, title: 'Doe Papers, 1902' });
  assert.strictEqual(l.author.key, 'john-doe');
});

test('a row with no author key takes the key its name has elsewhere; a known death year fills the writer', () => {
  const fixed = importExport(DIR, { testCasesFile: path.join(DIR, 'test-cases.json'), extraFacts: [
    { letter_id: 'cccc000000000001', review_status: 'ingested', source_kind: 'corpus', author_key: null, author_name_as_found: 'J. Doe', author_death_year: null, recipient: null, date_as_found: null, word_count: 1, edition_fact: null, source_edition: null, near_duplicate_of: null, near_duplicate_kind: null, page: null, what_happens: null },
    { letter_id: 'cccc000000000002', review_status: 'ingested', source_kind: 'corpus', author_key: 'jd-key', author_name_as_found: 'J. Doe', author_death_year: 1870, recipient: null, date_as_found: null, word_count: 1, edition_fact: null, source_edition: null, near_duplicate_of: null, near_duplicate_kind: null, page: null, what_happens: null }
  ] });
  const l = fixed.find(x => x.id === 'cand_cccc000000000001');
  assert.strictEqual(l.author.key, 'jd-key');
  assert.strictEqual(l.author.died, 1870);
});

test('writer aliases fold spellings of one writer onto one key', () => {
  const { aliasMap } = require('../lib/letters');
  const m = aliasMap();
  assert.strictEqual(m.get(nameKey('B. Franklin')), 'benjamin-franklin');
  assert.strictEqual(m.get(nameKey('BONAPARTE')), 'napoleon-bonaparte');
  assert.strictEqual(m.get(nameKey('Lady Mary Wortley Montagu')), 'mary-wortley-montagu');
});

test('recipient names fold through the writer aliases too', () => {
  const l = importExport(DIR, { testCasesFile: path.join(DIR, 'test-cases.json'), extraFacts: [
    { letter_id: 'dddd000000000001', review_status: 'ingested', source_kind: 'corpus', author_key: 'deborah-franklin', author_name_as_found: 'Deborah Franklin', author_death_year: 1774, recipient: 'B. Franklin', date_as_found: '1770', word_count: 1, edition_fact: null, source_edition: null, near_duplicate_of: null, near_duplicate_kind: null, page: null, what_happens: null }
  ] }).find(x => x.id === 'cand_dddd000000000001');
  assert.strictEqual(l.recipient.key, 'benjamin-franklin');
});

test('review fix: a recipient takes a writer key by name, and a full name in brackets wins', () => {
  const row = (id, key, name, recipient) => ({ letter_id: id, review_status: 'ingested', source_kind: 'corpus', author_key: key, author_name_as_found: name, author_death_year: 1790, recipient, date_as_found: '1770', word_count: 1, edition_fact: null, source_edition: null, near_duplicate_of: null, near_duplicate_kind: null, page: null, what_happens: null });
  const all = importExport(DIR, { testCasesFile: path.join(DIR, 'test-cases.json'), extraFacts: [
    row('eeee000000000001', 'erasmus-of-rotterdam', 'Erasmus of Rotterdam', 'Thomas More'),
    row('eeee000000000002', 'thomas-more', 'Thomas More', 'Erasmus of Rotterdam'),
    row('eeee000000000003', 'benjamin-franklin', 'Benjamin Franklin', 'Mrs. D. Franklin (Deborah Franklin)'),
    row('eeee000000000004', 'john-doe', 'John Doe', 'Jane Doe (his sister)')
  ] });
  const by = id => all.find(x => x.id === `cand_${id}`);
  assert.strictEqual(by('eeee000000000002').recipient.key, 'erasmus-of-rotterdam');
  assert.strictEqual(by('eeee000000000003').recipient.key, 'deborah-franklin');
  assert.strictEqual(by('eeee000000000004').recipient.key, 'jane-doe');   // "his sister" is not a name
});

test('"(the Younger)" keeps a son apart from his father', () => {
  assert.notStrictEqual(nameKey('M. Cicero (the Younger)'), nameKey('M.Cicero'));
  assert.strictEqual(nameKey('M. Cicero (the Younger)'), 'm-cicero-the-younger');
  assert.strictEqual(nameKey('Mrs. Abigail Adams (his wife)'), 'abigail-adams');
});

test('a later copy of an earlier marked letter is a duplicate of it', () => {
  const { twinsFrom } = require('../lib/letters');
  const tsv = 'run\tmark\tcandidate_id\ttitle\tlater_twin_in_tables\nrun_b\tr\tcand_ffff000000000001\tServius Sulpicius to Cicero\tffff000000000002\nrun_x\ta\tcand_1\tT\t\n';
  assert.deepStrictEqual([...twinsFrom(tsv)], [['cand_ffff000000000002', 'cand_ffff000000000001']]);
});

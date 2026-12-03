// The sample export in examples/ (real public-domain letters) imports cleanly, so `npm run import:sample` keeps working.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { importExport, writersOf } = require('../lib/letters');

test('the sample export imports: 8 letters, 6 waiting, 2 approved, every one with text and public-domain facts', () => {
  const letters = importExport(path.join(__dirname, '..', 'examples', 'sample-export'));
  assert.strictEqual(letters.length, 8);
  const n = s => letters.filter(l => l.status === s).length;
  assert.deepStrictEqual([n('waiting'), n('approved'), n('rejected')], [6, 2, 0]);
  assert.strictEqual(writersOf(letters).length, 7);
  for (const l of letters) {
    assert.ok(l.text.length > 100, l.id);
    assert.ok(l.author.died < 1900 && l.edition.year < 1931, l.id);
  }
});

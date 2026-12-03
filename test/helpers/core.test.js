const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { core, ROOT } = require('./core');

test('core() is null for a header-only file', () => {
  const rel = 'test/fixtures/tmp-header-only.js';
  fs.writeFileSync(path.join(ROOT, rel), '// nothing yet\n');
  try { assert.strictEqual(core(rel), null); } finally { fs.unlinkSync(path.join(ROOT, rel)); }
});

test('core() returns the module once it exports something', () => {
  const rel = 'test/fixtures/tmp-exports.js';
  fs.writeFileSync(path.join(ROOT, rel), 'module.exports = { x: 1 };\n');
  try { assert.deepStrictEqual(core(rel), { x: 1 }); } finally { fs.unlinkSync(path.join(ROOT, rel)); }
});

test('core() is null for a file that does not exist', () => {
  assert.strictEqual(core('lib/graph/nope.js'), null);
});

// The UI's quote finder (public/find-quote.js): a verified quote must highlight even across hard line breaks.
const test = require('node:test');
const assert = require('node:assert');
const { findQuote } = require('../../public/find-quote');

const text = 'My most excellent Friend--I have so sincere a regard for\n   you, that I own it would flatter me';

test('a quote that crosses a line break and indentation is found', () => {
  const m = findQuote(text, 'I have so sincere a regard for you');
  assert.ok(m);
  assert.strictEqual(text.slice(m.start, m.end), 'I have so sincere a regard for\n   you');
});

test('punctuation and quote marks between words do not stop it; a changed word does', () => {
  assert.ok(findQuote(text, 'Friend - I have so sincere'));
  assert.strictEqual(findQuote(text, 'I have so sincere a respect for you'), null);
});

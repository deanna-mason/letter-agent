// gate_facts (code): the written rules that facts decide, no reading. A fact that is known and fails rejects.
// A fact that is unknown is listed as missing: the letter is still read and judged, but it can't be picked
// until a facts run fills it (record turns such a pick into needs-facts).
const { getDeps } = require('../deps');
const { nameKey } = require('../letters');
const { isExcludedPair } = require('../rules');

// the keys a person may go by in the letters: their key and their name's key
const keysOf = p => [p?.key, p?.name && nameKey(p.name)].filter(Boolean);

async function gateFactsNode(state) {
  const { letter, writer } = state;
  if (!writer) throw new Error(`no writer ruling for ${letter.author.key}: the runner starts a letter only after its writer is ruled`);
  if (!['fine', 'out'].includes(writer.ruling)) throw new Error(`writer ruling "${writer.ruling}" for ${letter.author.key} is not fine or out`);
  const { rules, excluded = [], excludedPairs = [] } = getDeps();
  const c = rules.codeRules;
  const failed = [];
  const missing = [];

  const out = new Set(excluded.map(nameKey));
  if (out.has(letter.author.key) || out.has(nameKey(letter.author.name))) failed.push('excluded');
  if (writer.ruling === 'out') failed.push('writer-out');
  if (letter.duplicateOf) failed.push('duplicate');
  if (isExcludedPair(excludedPairs, keysOf(letter.author), keysOf(letter.recipient))) failed.push('excluded-pair');

  // the writer died before 1900: known, or proven by a letter dated before datedBeforeMeansDead (the rule)
  if (letter.author.died != null) { if (letter.author.died >= c.diedBefore) failed.push('public-domain'); }
  else if (!(letter.year != null && letter.year < c.datedBeforeMeansDead)) missing.push('death-year');

  // the printing copied is from before 1931, unless the letter is already held under an open license
  const openLicense = String(letter.rightsNote || '').includes(c.openLicenseNote);
  if (!openLicense) {
    if (letter.edition?.year != null) { if (letter.edition.year >= c.editionBefore) failed.push('edition'); }
    else missing.push('edition');
  }

  const gate = { pass: failed.length === 0, failed, missing };
  const trace = [`gate_facts: ${failed.length ? `fails ${failed.join(', ')}` : 'passes'}${missing.length ? `; missing ${missing.join(', ')}` : ''}`];
  return failed.length ? { gate, lane: 'reject', reasons: failed.map(f => `code rule: ${f}`), trace } : { gate, trace };
}

module.exports = { gateFactsNode };

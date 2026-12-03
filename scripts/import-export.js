// Builds data/letters.json from an export folder. Reads only.
//   node scripts/import-export.js                          reads data/raw/
//   node scripts/import-export.js examples/sample-export   the invented sample letters in this repo
//
// The export folder holds:
//   letters-facts.json  one row per letter: letter_id, review_status (ingested / approved / rejected), author_key,
//                       author_name_as_found, author_death_year, recipient, date_as_found, word_count,
//                       source_edition or edition_fact { year, title }, near_duplicate_of / near_duplicate_kind,
//                       page { rights_status }, what_happens (a one-line summary)
//   letters-text.json   [{ letter_id, raw_text }]: the text of each letter
//   corpus-marks.txt    the reviewer's marks, one line per letter ("a  cand_<id> | title | reason: …")
//   run-marks/<run>.txt optional: marks made per sourcing run (the run name is used to split trials)
//   candidates/         optional: records of marked letters that are not in letters-facts.json
//   twins.tsv           optional: earlier marked letters and their later copies
// data/excluded-writers.json, if present, lists writers the reviewer excluded by hand.
const fs = require('fs');
const path = require('path');
const { importExport, writersOf, LETTERS_FILE } = require('../lib/letters');
const { DATA_DIR } = require('../lib/config');

const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(DATA_DIR, 'raw');
const letters = importExport(dir);
fs.mkdirSync(path.dirname(LETTERS_FILE()), { recursive: true });
fs.writeFileSync(LETTERS_FILE(), JSON.stringify(letters));

const count = f => letters.filter(f).length;
console.log(`${letters.length} letters from ${dir} -> ${LETTERS_FILE()}`);
for (const s of ['waiting', 'approved', 'rejected', 'held']) console.log(`  ${s}: ${count(l => l.status === s)}`);
console.log(`  writers: ${writersOf(letters).length}`);
console.log(`  no text: ${count(l => !l.text)}, no death year: ${count(l => l.author.died == null)}, no edition: ${count(l => !l.edition)}`);
const cases = letters.filter(l => l.testCase).map(l => `${l.testCase}: ${l.title.slice(0, 60)} (${l.status})`);
if (cases.length) console.log(`  named test cases (${cases.length}):\n    ${cases.join('\n    ')}`);

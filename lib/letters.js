// The letters, as the agent sees them: one shape built from a read-only export of the letter collection.
// The export folder's files are described at the top of scripts/import-export.js.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

// the duplicate check's own rule: only these kinds call two rows the same letter ("band" does not)
const STRONG_DUPLICATE = new Set(['contained', 'contains', 'near']);
const TITLES = /^(mr|mrs|ms|miss|dr|sir|lady|lord|madame|madam|monsieur|mademoiselle|master|rev|reverend|the|his|her|my)\.?\s+/i;
const STATUS = { ingested: 'waiting', approved: 'approved', rejected: 'rejected' };
const MARK_STATUS = { a: 'approved', r: 'rejected', h: 'held' };

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// "Mrs. Abigail Adams (his wife)" -> "abigail-adams"; an unnamed recipient -> null
function nameKey(name) {
  if (!name) return null;
  // a bracket is dropped ("(his wife)"), unless it says which of two people this is ("(the Younger)")
  let s = String(name).replace(/\(([^)]*)\)/g, (m, inner) => (/\b(younger|elder|junior|senior|jr|sr)\b/i.test(inner) ? ` ${inner} ` : ' ')).replace(/["“”]/g, ' ').trim();
  if (/^(an? )?(unnamed|unknown)\b/i.test(s)) return null;
  while (TITLES.test(s)) s = s.replace(TITLES, '');
  const key = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return key || null;
}

// the first plausible year in a date as printed: "March 3, 1820", "1443 / Sept. 28"; none in "Wretyn at Norwyche"
function yearOf(date) {
  const m = String(date || '').match(/\b(1[0-9]{3}|[1-9][0-9]{2})\b/);
  return m ? Number(m[1]) : null;
}

// the edition: the facts run's verified year first, else the last year in the edition string
function editionOf(row) {
  if (row.edition_fact?.year) return { year: row.edition_fact.year, title: row.edition_fact.title || row.source_edition || null };
  const years = String(row.source_edition || '').match(/\b1[4-9][0-9]{2}\b/g);
  return years ? { year: Number(years.at(-1)), title: row.source_edition } : null;
}

// marks.txt lines: "r  cand_… | title | theme:x/era:y | reason: …"; an untouched line (leading spaces) is no mark
function parseMarks(text, runId = null) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^([arh]?)\s*(cand_[0-9a-f]+)\s*\|(.*)$/);
    if (!m) continue;
    const rest = m[3];
    const reason = (rest.match(/reason:\s*(.*?)\s*(\| entry:|$)/) || [])[1] || '';
    const tags = rest.match(/theme:([^/|\s]+)\/era:([^|\s]+)/);
    out.set(m[2], { mark: m[1] || null, reason, runId, themes: tags ? [tags[1]] : null, era: tags ? tags[2] : null });
  }
  return out;
}

function readMarks(dir) {
  const all = new Map();
  const add = map => { for (const [id, m] of map) all.set(id, { ...all.get(id), ...m, runId: m.runId ?? all.get(id)?.runId ?? null }); };
  const corpus = path.join(dir, 'corpus-marks.txt');
  if (fs.existsSync(corpus)) add(parseMarks(fs.readFileSync(corpus, 'utf8')));
  const runs = path.join(dir, 'run-marks');
  if (fs.existsSync(runs)) {
    for (const f of fs.readdirSync(runs).sort()) add(parseMarks(fs.readFileSync(path.join(runs, f), 'utf8'), f.replace(/\.txt$/, '')));
  }
  return all;
}

// An optional list of earlier marked letters and their later copies (twins.tsv): a later copy of one of them,
// from another edition, is a duplicate of the marked one (duplicates are refused).
function twinsFrom(tsv) {
  const twins = new Map();
  for (const line of String(tsv).split('\n').slice(1)) {
    const [, , id, , twin] = line.split('\t');
    if (id && twin && twin.trim()) twins.set(`cand_${twin.trim()}`, id);
  }
  return twins;
}

function testCasesFrom(file) {
  const tc = readJson(file);
  const map = new Map();
  for (const kind of ['never-publish', 'never-reject']) for (const id of tc[kind] || []) map.set(id, kind);
  return map;
}

// A marked candidate that is only in the candidates folder (not in the main export): its record, as an export row
function treeRow(c) {
  return {
    letter_id: c.candidate_id.replace(/^cand_/, ''), review_status: 'ingested', source_kind: 'candidate-tree',
    author_key: c.author_key, author_name_as_found: c.author_name_as_found, author_death_year: c.author_death_year,
    recipient: c.recipient, date_as_found: c.date_as_found, word_count: c.word_count,
    edition_fact: null, source_edition: c.source_edition, near_duplicate_of: null, near_duplicate_kind: null,
    page: null, what_happens: c.what_happens ?? null
  };
}

function readTree(dir) {
  const d = path.join(dir, 'candidates');
  if (!fs.existsSync(d)) return { rows: [], texts: new Map() };
  const cands = fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => readJson(path.join(d, f)));
  return { rows: cands.map(treeRow), texts: new Map(cands.map(c => [c.candidate_id.replace(/^cand_/, ''), c.raw_text || ''])) };
}

// Writer facts are per writer: a row with no author key takes the key its name has on another row,
// and a death year known on any of a writer's rows fills the others.
const ALIASES_FILE = path.join(__dirname, '..', 'rules', 'writer-aliases.json');
function aliasMap(file = ALIASES_FILE) {
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  for (const [key, names] of Object.entries(readJson(file))) if (Array.isArray(names)) for (const n of names) map.set(nameKey(n), key);
  return map;
}

function fillWriters(letters, aliases = aliasMap()) {
  const keyByName = new Map(aliases);
  for (const l of letters) if (l.author.rowKey && !keyByName.has(nameKey(l.author.name))) keyByName.set(nameKey(l.author.name), l.author.rowKey);
  for (const l of letters) l.author.key = l.author.rowKey || keyByName.get(nameKey(l.author.name)) || nameKey(l.author.name);
  const died = new Map();
  for (const l of letters) if (l.author.died != null) died.set(l.author.key, l.author.died);
  for (const l of letters) { l.author.died ??= died.get(l.author.key) ?? null; delete l.author.rowKey; }
  // a recipient spelled like a known writer ("B. Franklin") gets that writer's key, so pairs match both ways
  for (const l of letters) if (l.recipient.key) l.recipient.key = aliases.get(l.recipient.key) ?? keyByName.get(l.recipient.key) ?? l.recipient.key;
  return letters;
}

// dir holds letters-facts.json (facts per letter), letters-text.json (the text per letter), the marks files
// and candidates/ (records of marked letters the main export doesn't have). extraFacts is for tests.
function importExport(dir, { testCasesFile = path.join(__dirname, '..', 'rules', 'test-cases.json'), extraFacts = [] } = {}) {
  const tree = readTree(dir);
  const exported = readJson(path.join(dir, 'letters-facts.json'));
  const inTables = new Set(exported.map(r => r.letter_id));
  const facts = [...exported, ...extraFacts, ...tree.rows.filter(r => !inTables.has(r.letter_id))];
  const texts = new Map([...tree.texts, ...readJson(path.join(dir, 'letters-text.json')).map(t => [t.letter_id, t.raw_text ?? ''])]);
  const marks = readMarks(dir);
  const cases = testCasesFrom(testCasesFile);
  const twinsFile = path.join(dir, 'twins.tsv');
  const twins = fs.existsSync(twinsFile) ? twinsFrom(fs.readFileSync(twinsFile, 'utf8')) : new Map();

  return fillWriters(facts.map(row => {
    const id = `cand_${row.letter_id}`;
    const m = marks.get(id);
    const handMark = m?.mark ? { mark: m.mark, reason: m.reason } : null;
    const authorName = row.author_name_as_found || row.author_key || 'Unknown writer';
    const recipientName = row.recipient || null;
    // "Mrs. D. Franklin (Deborah Franklin)": a full name in brackets is the better key; "(his sister)" is not a name
    const bracketed = String(recipientName || '').match(/\(([^)]+)\)/)?.[1]?.trim();
    const recipientKeyName = bracketed && /^\p{Lu}[\p{L}.'-]+(\s+\p{Lu}[\p{L}.'-]+)+$/u.test(bracketed) ? bracketed : recipientName;
    const title = [authorName, recipientName && `to ${recipientName}`].filter(Boolean).join(' ') + (row.date_as_found ? `, ${row.date_as_found}` : '');
    return {
      id,
      text: texts.get(row.letter_id) ?? '',
      wordCount: row.word_count ?? null,
      title,
      author: { rowKey: row.author_key || null, name: authorName, died: row.author_death_year ?? null },
      recipient: { key: nameKey(recipientKeyName), name: recipientName },
      date: row.date_as_found ?? null,
      year: yearOf(row.date_as_found),
      themes: m?.themes ?? [],
      era: m?.era ?? null,
      runId: m?.runId ?? null,
      edition: editionOf(row),
      rightsNote: row.page?.rights_status ?? null,
      duplicateOf: twins.get(id) ?? (row.near_duplicate_of && STRONG_DUPLICATE.has(row.near_duplicate_kind) ? `cand_${row.near_duplicate_of}` : null),
      status: handMark ? MARK_STATUS[handMark.mark] : (STATUS[row.review_status] ?? row.review_status),
      handMark,
      sourceKind: row.source_kind,
      summary: row.what_happens ?? null,
      testCase: cases.get(id) ?? null
    };
  }));
}

// one row per writer, for the writer graph
function writersOf(letters) {
  const by = new Map();
  for (const l of letters) {
    const w = by.get(l.author.key) || { key: l.author.key, name: l.author.name, died: l.author.died, letterIds: [], titles: [], recipients: [] };
    w.died ??= l.author.died;
    w.letterIds.push(l.id);
    w.titles.push(l.title);
    if (l.recipient?.name && !w.recipients.includes(l.recipient.name)) w.recipients.push(l.recipient.name);
    by.set(l.author.key, w);
  }
  return [...by.values()];
}

const LETTERS_FILE = () => path.join(DATA_DIR, 'letters.json');
let cache = null;
const loadLetters = (file = LETTERS_FILE()) => (cache && cache.file === file ? cache.letters : (cache = { file, letters: readJson(file) }).letters);
const waitingLetters = letters => letters.filter(l => l.status === 'waiting');
const markedLetters = letters => letters.filter(l => l.status === 'approved' || l.status === 'rejected');

module.exports = { importExport, writersOf, aliasMap, twinsFrom, nameKey, yearOf, parseMarks, loadLetters, waitingLetters, markedLetters, LETTERS_FILE };

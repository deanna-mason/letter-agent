// The reviewer's rules (rules/letters-rules.yaml) and the settings (rules/settings.json), read from plain files
// that other tools can read too. version = the first 12 hex of the rules file's sha256.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const YAML = require('yaml');

const RULES_FILE = path.join(__dirname, '..', 'rules', 'letters-rules.yaml');
const SETTINGS_FILE = path.join(__dirname, '..', 'rules', 'settings.json');
const THEMES_FILE = path.join(__dirname, '..', 'rules', 'themes.yaml');
const PAIRS_FILE = path.join(__dirname, '..', 'rules', 'excluded-pairs.yaml');
const OUT_RULE_IDS = ['sexual', 'romance_bodies', 'graphic_violence', 'animal_cruelty', 'attack', 'put_down', 'language', 'contempt_people', 'enslaved_contempt', 'marriage', 'not_a_letter'];
const CHECK_IDS = ['sincere', 'real_person', 'recognizable', 'easy_to_follow'];
// warnings: a yes breaks no rule, but the letter goes to the reviewer with the rule's warning on its card
const WARN_IDS = ['hard_scene'];
// the site's theme keys (its URLs use them), in index order; prison is second only and kept apart
const THEME_KEYS = ['love', 'family', 'friendship', 'grief', 'being-ill', 'doubt-and-faith', 'far-from-home', 'war',
  'public-life', 'work-and-money', 'making-something', 'science', 'everyday-life', 'funny', 'nature'];
const hashOf = bytes => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 12);

function loadRules(file = RULES_FILE) {
  const bytes = fs.readFileSync(file);
  const rules = YAML.parse(bytes.toString('utf8'));
  const ids = [...rules.out, ...rules.checks, ...(rules.warn || [])].map(r => r.id);
  const missing = [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS].filter(id => !ids.includes(id));
  if (missing.length) throw new Error(`rules file is missing ${missing.join(', ')}`);
  for (const w of rules.warn) if (!String(w.warning || '').trim()) throw new Error(`warning ${w.id} has no card text`);
  return { ...rules, version: hashOf(bytes) };
}

// The excluded pairs (rules/excluded-pairs.yaml): known lovers while one was married; every letter between them is out.
function loadPairs(file = PAIRS_FILE) {
  const { pairs = [] } = YAML.parse(fs.readFileSync(file, 'utf8')) || {};
  for (const p of pairs) if (!p.a?.length || !p.b?.length) throw new Error('each excluded pair needs keys on both sides (a and b)');
  return pairs;
}

// is this letter between an excluded pair, in either direction? keys: the writer's and the recipient's
const isExcludedPair = (pairs, from, to) => pairs.some(p =>
  (from.some(k => p.a.includes(k)) && to.some(k => p.b.includes(k))) || (from.some(k => p.b.includes(k)) && to.some(k => p.a.includes(k))));

// The site's themes (rules/themes.yaml): 15 main themes, and prison as a second theme only.
function loadThemes(file = THEMES_FILE) {
  const bytes = fs.readFileSync(file);
  const t = YAML.parse(bytes.toString('utf8'));
  const keys = t.themes.map(x => x.key);
  if (keys.join() !== THEME_KEYS.join()) throw new Error(`theme keys must be exactly ${THEME_KEYS.join(', ')} (the site's URLs use them)`);
  if (t.prison?.key !== 'prison') throw new Error('prison is the second-only theme');
  if (!OUT_RULE_IDS.includes(t.natureCheck)) throw new Error(`natureCheck must be an out rule (got ${t.natureCheck})`);
  return { ...t, version: hashOf(bytes) };
}

// overrides: a trial can try other thresholds without editing the file
// A threshold that isn't a number in [0, 1] would make every comparison false and let letters fall through
// to pick, so a broken setting stops the run instead.
const THRESHOLDS = ['outAsk', 'outReject', 'checkPublish', 'checkReject', 'writerSure', 'contextPass', 'contextNeed', 'warnAsk', 'secondTheme', 'prisonTheme'];
const loadSettings = (overrides = {}, file = SETTINGS_FILE) => {
  const { note, ...s } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const settings = { ...s, ...overrides };
  for (const k of THRESHOLDS) {
    const v = settings[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`setting ${k} must be a number from 0 to 1 (got ${JSON.stringify(v)})`);
  }
  for (const key of ['outAskFor', 'outRejectFor']) for (const [id, v] of Object.entries(settings[key] ?? {})) {
    if (!OUT_RULE_IDS.includes(id)) throw new Error(`setting ${key}: ${id} is not an out rule`);
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`setting ${key}.${id} must be a number from 0 to 1 (got ${JSON.stringify(v)})`);
  }
  for (const [id, v] of Object.entries(settings.checkPublishFor ?? {})) {
    if (!CHECK_IDS.includes(id)) throw new Error(`setting checkPublishFor: ${id} is not a letter check`);
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new Error(`setting checkPublishFor.${id} must be a number from 0 to 1 (got ${JSON.stringify(v)})`);
  }
  // a reject line under its ask line would let a letter between the two (with no quote) neither reject nor ask
  for (const id of OUT_RULE_IDS) {
    const ask = settings.outAskFor?.[id] ?? settings.outAsk;
    const reject = settings.askOnly?.includes(id) ? Infinity : settings.outRejectFor?.[id] ?? settings.outReject;
    if (reject < ask) throw new Error(`setting: ${id} rejects at ${reject}, under its ask line ${ask}`);
  }
  // judge_letter compares the weakest check with checkPublish, so a check's own line can only be lower
  for (const [id, v] of Object.entries(settings.checkPublishFor ?? {})) {
    if (v > settings.checkPublish) throw new Error(`setting checkPublishFor.${id} (${v}) must not be over checkPublish (${settings.checkPublish})`);
  }
  for (const id of settings.askOnly ?? []) if (!OUT_RULE_IDS.includes(id)) throw new Error(`setting askOnly: ${id} is not an out rule`);
  if (!(Number.isInteger(settings.pairCap) && settings.pairCap >= 0)) throw new Error('setting pairCap must be a whole number');
  return settings;
};

module.exports = { loadRules, loadSettings, loadThemes, loadPairs, isExcludedPair, OUT_RULE_IDS, CHECK_IDS, WARN_IDS, THEME_KEYS, RULES_FILE };

// Theme proposals (JEV): one main theme and an optional second for each letter the agent picks or the reviewer
// approves here. The reviewer confirms them with the approvals; these are proposals, like the mark lines.
//   main: JEV's top choice of the 15 main themes (rules/themes.yaml)
//   second: "prison" when JEV's yes on it is at least settings.prisonTheme; otherwise the runner-up when its
//           probability is at least settings.secondTheme; otherwise none
//   Nature and animals is never proposed for a letter whose animal_cruelty chance is at settings.outAsk or over,
//   or whose answers aren't saved (then it can't be checked); the next theme takes its place.
const { getDeps } = require('./deps');
const { loadThemes } = require('./rules');
const { readAnswers, pYes } = require('./jev');
const { JEV_MODEL } = require('./config');
const { stalePick } = require('./judge-helpers');

const THEMES = loadThemes();
const { THEME_KEYS } = require('./rules');
const LETTER_CHARS = 12000;

function themeRequest(letter, themes = THEMES) {
  const criteria = Object.fromEntries(themes.themes.map(t => [t.key, `${t.label}: ${t.what} Not: ${t.not}`]));
  const p = themes.prison;
  return {
    model: JEV_MODEL,
    state: {
      letter: { title: letter.title, writer: letter.author.name, recipient: letter.recipient.name, date: letter.date, text: String(letter.text).slice(0, LETTER_CHARS) },
      huntedTheme: letter.themes?.[0] ?? null
    },
    questions: {
      q_theme: { type: 'choice', instructions: themes.instructions, criteria },
      q_prison: { type: 'noul', instructions: p.question, criteria: { yes: p.yes, no: p.no } }
    }
  };
}

// letter: the letter; decision: its latest decision (for the animal-cruelty answer), or null.
// -> { themes: [main, second?] | null, probabilities, prison, note }
async function proposeThemes(letter, decision, themes = THEMES) {
  const { jev, settings } = getDeps();
  let answers;
  try {
    const req = themeRequest(letter, themes);
    answers = readAnswers(await jev(req), req);
  } catch (error) {
    return { themes: null, note: `JEV failed (${error.message})` };
  }
  if (!answers.q_theme) return { themes: null, note: 'JEV gave no usable theme' };
  const probabilities = answers.q_theme.probabilities;
  const prison = pYes(answers.q_prison);
  const cruelty = pYes(decision?.jev?.[`q_${themes.natureCheck}`]);
  const natureOk = cruelty != null && cruelty < settings.outAsk;
  const note = natureOk ? null : `nature left out: ${themes.natureCheck} ${cruelty == null ? 'not answered' : cruelty.toFixed(2)}`;

  // JEV's choice first, then the rest by probability; nature only when the cruelty check passed
  const ranked = [answers.q_theme.choice, ...THEME_KEYS.filter(k => k !== answers.q_theme.choice).sort((a, b) => (probabilities[b] ?? 0) - (probabilities[a] ?? 0))]
    .filter(k => THEME_KEYS.includes(k) && (k !== 'nature' || natureOk));
  const [main, runnerUp] = ranked;
  let second = null;
  // prison wins the second slot when it's sure enough (the proposal says: unless another is clearly more useful;
  // the reviewer confirms every theme, so that call is theirs)
  if (prison != null && prison >= settings.prisonTheme) second = themes.prison.key;
  else if (runnerUp && (probabilities[runnerUp] ?? 0) >= settings.secondTheme) second = runnerUp;
  const usedNature = answers.q_theme.choice === 'nature' || (probabilities.nature ?? 0) >= settings.secondTheme;
  return { themes: second ? [main, second] : [main], probabilities, prison, note: usedNature ? note : null };
}

// "cand_<id> | themes: main, second": one line per letter for the site's publish step
const formatThemeLine = (id, themes) => `${id} | themes: ${themes.join(', ')}`;

// After a picking step that wrote: a themes.txt line for every letter with an a line (the agent's picks and the
// reviewer's approvals here) or a human approval, unless it has one already. A failed proposal writes no line
// (it is tried again next time); every try goes to themes.jsonl with JEV's numbers.
async function writeThemes({ letters, decisions }) {
  const { out, settings, now } = getDeps();
  const byId = new Map(letters.map(l => [l.id, l]));
  const latest = new Map(decisions.map(d => [d.id, d]));
  const done = new Set(out.readLines('themes.txt').map(line => line.split(' |')[0]));
  const approved = new Set([
    ...out.readLines('agent-marks.txt').map(line => line.match(/^a\s+(cand_[0-9a-f]+)/)?.[1]),
    ...decisions.filter(d => d.by === 'human' && d.mark === 'a').map(d => d.id)
  ]);
  // no themes for a letter the reviewer rejected after it was proposed, or one waiting to run again (stale)
  const todo = [...approved].filter(id => id && byId.has(id) && !done.has(id) && latest.get(id)?.mark !== 'r' && !stalePick(latest.get(id)));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const id = todo[next++];
      const p = await proposeThemes(byId.get(id), latest.get(id) ?? null);
      if (p.themes) out.appendLine('themes.txt', formatThemeLine(id, p.themes));
      out.append('themes.jsonl', { id, ...p, themesVersion: THEMES.version, at: now() });
    }
  };
  await Promise.all(Array.from({ length: Math.min(settings.jevConcurrency || 1, todo.length) }, worker));
  return todo.length;
}

module.exports = { themeRequest, proposeThemes, writeThemes, formatThemeLine, THEME_KEYS, THEMES };

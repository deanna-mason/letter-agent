// JEV (TypeSafe's decision model) makes every judgment. Request shape and the sender come from my Month of Meals project.
// Yes/no rules use JEV's native Noul type ("is this statement true?"): one 0-1 probability, which is exactly
// what the thresholds compare (docs.typesafe.ai/primitives, checked 2026-10-29). Noul has no separate confidence.
// The writer ruling and the pair ranking are Choice questions (choice, probabilities, confidence).
// JEV takes text or JSON as state; images aren't needed here.
const { traceable } = require('langsmith/traceable');
const { JEV_URL, JEV_MODEL, JEV_TIMEOUT_MS } = require('./config');
const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('./rules');

// JEV's limit is 64k tokens a request; this leaves room for the questions and the evidence
const TOKEN_LIMIT = 56000;
const EDGE = 2000;        // characters kept from each end of a long letter
const AROUND = 600;       // characters kept on each side of a verified quote
const OPTION_CHARS = 1200;

const fitsContext = text => Math.ceil(String(text || '').length / 4) <= TOKEN_LIMIT;

// A letter too long for one request: its opening, each verified quote with what's around it, and its ending.
function passagesFor(letter, evidence = {}) {
  const text = letter.text;
  const spans = [[0, EDGE], [Math.max(0, text.length - EDGE), text.length]];
  for (const { quotes = [] } of Object.values(evidence)) {
    for (const q of quotes) {
      const at = text.indexOf(q);
      if (at >= 0) spans.push([Math.max(0, at - AROUND), Math.min(text.length, at + q.length + AROUND)]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const s of spans) {
    const last = merged.at(-1);
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  return merged.map(([a, b]) => text.slice(a, b)).join('\n[…]\n');
}

const noul = (rule, extra = '') => ({
  type: 'noul',
  instructions: [rule.question, rule.notes, extra].filter(Boolean).join(' '),
  criteria: { yes: rule.yes, no: rule.no }
});

function letterState(letter, evidence, writer, rules) {
  const body = fitsContext(letter.text) ? { text: letter.text } : { passages: passagesFor(letter, evidence) };
  return {
    standard: rules.standard,
    letter: { title: letter.title, writer: letter.author.name, writerDied: letter.author.died, recipient: letter.recipient.name, date: letter.date, ...body },
    writerRuling: writer?.ruling ?? null,
    // the reader's quotes for and against each rule, verified to be in the letter
    evidence
  };
}

// one request, sixteen yes/no questions: the out rules, the letter checks, then the warnings
function letterRequest(letter, evidence, writer, rules) {
  const byId = Object.fromEntries([...rules.out, ...rules.checks, ...rules.warn].map(r => [r.id, r]));
  const questions = {};
  for (const id of [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS]) questions[`q_${id}`] = noul(byId[id]);
  return { model: JEV_MODEL, state: letterState(letter, evidence, writer, rules), questions };
}

function writerRequest(writer, note, rules) {
  return {
    model: JEV_MODEL,
    state: { writer: { name: writer.name, died: writer.died, letters: (writer.titles || []).slice(0, 20) }, research: note },
    questions: { q_writer: { type: 'choice', instructions: `${rules.writer.question} ${rules.writer.instructions}`, criteria: rules.writer.options } }
  };
}

function contextRequest(line, letter, rules) {
  const c = rules.contextLine;
  return {
    model: JEV_MODEL,
    state: { contextLine: line, letter: { title: letter.title, excerpt: String(letter.text).slice(0, 4000) } },
    questions: { q_context: noul(c, c.instructions) }
  };
}

// does the letter need a context line at all (rules.contextNeed, Nov 3): only a dated word for a group of people
function contextNeedRequest(letter, flags, rules) {
  const c = rules.contextNeed;
  return {
    model: JEV_MODEL,
    state: { datedWords: flags?.datedWords || [], letter: { title: letter.title, excerpt: String(letter.text).slice(0, 4000) } },
    questions: { q_context_need: noul(c, c.instructions) }
  };
}

// a pair's letters side by side; each option is its date and opening
function pairRequest(letters) {
  const criteria = {};
  letters.forEach((l, i) => { criteria[`l${i + 1}`] = `${l.date || 'undated'}: ${String(l.text).slice(0, OPTION_CHARS)}`; });
  return {
    model: JEV_MODEL,
    state: { conversation: letters[0] ? `${letters[0].author.name} and ${letters[0].recipient.name}` : '' },
    questions: { q_best: { type: 'choice', instructions: 'Which of these is the best letter from this conversation for a site that publishes great historical letters: sincere, personal, and something a reader today would recognize?', criteria } }
  };
}

// The answers to a request, checked against what was asked. A missing or malformed answer is null,
// so the caller can send the letter to a person instead of guessing.
function readAnswers(body, request) {
  const out = {};
  for (const [key, q] of Object.entries(request.questions)) {
    const a = body?.answers?.[key];
    if (q.type === 'noul') {
      const p = Number(a?.noul);
      out[key] = a && Number.isFinite(p) && p >= 0 && p <= 1 ? { noul: p } : null;
    } else {
      out[key] = a && Object.hasOwn(q.criteria, a.choice) ? { choice: a.choice, probabilities: a.probabilities || {}, confidence: a.confidence ?? null } : null;
    }
  }
  return out;
}

// the probability of "yes" from either kind of answer
function pYes(answer) {
  if (!answer) return null;
  if (typeof answer.noul === 'number') return answer.noul;
  const p = Number(answer.probabilities?.yes);
  return Number.isFinite(p) ? p : null;
}

// The live sender: one POST with the key from .env and a timeout. Throws on any failure.
// Traced, so every JEV call shows up inside its thread's LangSmith trace.
function makeSend({ apiKey = process.env.TYPESAFE_API_KEY, url = JEV_URL, timeoutMs = JEV_TIMEOUT_MS, fetch = globalThis.fetch } = {}) {
  const send = async body => {
    if (!apiKey) throw new Error('no TYPESAFE_API_KEY in .env');
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`JEV ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
    return data;
  };
  return traceable(send, { name: 'jev', run_type: 'tool' });
}

module.exports = { letterRequest, writerRequest, contextRequest, pairRequest, readAnswers, pYes, fitsContext, passagesFor, makeSend, TOKEN_LIMIT, contextNeedRequest };

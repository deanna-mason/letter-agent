// The UI over sample cards, with no graphs, Claude or JEV: node scripts/ui-preview.js, then http://localhost:4007
// Answers are accepted and dropped. Useful for working on the look and the keys.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../lib/app');
const { setDeps } = require('../lib/deps');
const { makeOutputs } = require('../lib/outputs');
const { loadRules, loadSettings } = require('../lib/rules');
const { letterCard, writerCard } = require('../lib/cards');
const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('../lib/rules');

setDeps({ rules: loadRules(), settings: loadSettings(), out: makeOutputs({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'letter-agent-preview-')) }), now: () => new Date().toISOString() });

// The opening of a public-domain letter from the Countess of Huntingdon, 1747 (Gutenberg #77517, examples/preview/huntingdon-1747.json).
// Jev's scores are from one live trial run on this letter, except marriage: 0.13 is illustrative, set over the ask
// line so the preview shows a card waiting on the reviewer (in that run Jev gave marriage 0.03 and it did not ask).
// The reader's notes below are written as examples of what it reports.
const letter = require('../examples/preview/huntingdon-1747.json').letter;
const live = { sexual: 0.01, romance_bodies: 0.02, graphic_violence: 0.02, animal_cruelty: 0.01, attack: 0.02, put_down: 0.02, language: 0.03, contempt_people: 0.04, enslaved_contempt: 0.02, not_a_letter: 0.06, sincere: 0.90, real_person: 0.98, recognizable: 0.95, easy_to_follow: 0.88, hard_scene: 0.04 };
const jev = {};
for (const id of [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS]) jev[`q_${id}`] = { noul: live[id] ?? 0.02 };
jev.q_marriage = { noul: 0.13 };   // illustrative
const evidence = {
  sincere: { quotes: ['I have so sincere a regard for you'], against: [], note: 'warm and plain about her feelings, in the pious manner of her time' },
  real_person: { quotes: ['my weak body, make my writing often to be attended with difficulty'], against: [], note: 'her illness and a busy house keep her from writing' },
  recognizable: { quotes: ['it would flatter me to have you think it long since you heard from me'], against: [], note: 'hoping a friend missed her letters' },
  marriage: { quotes: [], against: [], note: 'a letter of Christian friendship to her minister, who is married. No romance.' },
  contempt_people: { quotes: [], against: [], note: 'nothing said about any people or group' }
};
// Optional: output saved from a live run (data/preview/writer.json and letter.json, not in the repo) shows up too.
const saved = name => { try { return require(`../data/preview/${name}.json`); } catch { return null; } };
const { judgeLane } = require('./preview-lane');
const realWriter = saved('writer');
const realLetter = saved('letter');
// A real public-domain letter the agent picked on its own in a live run (examples/preview/stevenson-1868.json):
// Jev's real answers and the reader's real quotes.
const stevenson = require('../examples/preview/stevenson-1868.json');
// A real ask card (examples/preview/white-1771.json): Gilbert White on the keys owls and cuckoos sing in. Jev's answers,
// the reader's quotes and notes, the lane and the reason are copied unchanged from the card a live run left waiting. It comes first.
const white = require('../examples/preview/white-1771.json');
const cards = {
  'letter:cand_white1771': { kind: 'letter', card: letterCard({ letter: white.letter, writer: { ruling: 'fine', by: 'agent' }, jev: white.jev, evidence: white.evidence, lane: white.lane, reasons: white.reasons, gate: { missing: white.factsMissing }, flags: white.flags }) },
  'letter:cand_stevenson1868': { kind: 'letter', card: letterCard({ letter: stevenson.letter, writer: { ruling: 'fine', by: 'agent' }, jev: stevenson.jev, evidence: stevenson.evidence, lane: 'pick', reasons: [], gate: { missing: [] }, flags: stevenson.flags }) },
  // an ask card: Jev's marriage score is over the ask line, so this one waits for the reviewer
  'letter:cand_preview1': { kind: 'letter', card: letterCard({ letter, writer: { ruling: 'fine', by: 'agent' }, jev, evidence, lane: 'ask', reasons: ['marriage 0.13'], gate: { missing: [] }, flags: {} }) }
};
if (realWriter) cards[`writer:${realWriter.writer.key}`] = { kind: 'writer', card: writerCard(realWriter) };
if (realLetter) {
  const { lane, reasons } = judgeLane(realLetter);
  cards[`letter:${realLetter.letter.id}`] = { kind: 'letter', card: letterCard({ ...realLetter, writer: { ruling: 'fine', by: 'human' }, lane, reasons, gate: { missing: [] } }) };
}
let answered = new Set();
const queue = () => Object.entries(cards).filter(([id]) => !answered.has(id)).map(([threadId, c], i) => ({ threadId, kind: c.kind, refId: threadId, interruptId: `i-${threadId}`, interruptKind: c.kind, updatedAt: String(i) }));
const runs = {
  queue,
  startRun: () => ({ runId: 'preview', done: Promise.resolve() }),
  getRun: () => ({ runId: 'preview', kind: 'letters', total: 25, done: 17, waiting: 3, error: 0, waitingWriter: 0, byLane: { pick: 9, reject: 5, 'needs-facts': 3 }, finishedAt: null }),
  getThread: async threadId => (cards[threadId] ? { row: { threadId, kind: cards[threadId].kind, traceRunId: null }, values: {}, interrupt: { id: `i-${threadId}`, ...cards[threadId] } } : null),
  resume: async threadId => { answered.add(threadId); return { threadId, status: 'done' }; }
};
const PORT = process.env.PORT || 4007;
const app = createApp({ runs, letters: [white.letter, stevenson.letter, letter] });
// the banner: these cards are samples, so nobody mistakes them for the agent's real output
app.get('/api/notice', (req, res) => res.json({ text: "Preview: sample cards. Answers aren't saved. The White and Stevenson cards are real output from live runs. The Huntingdon card's marriage score and reader notes are illustrative." }));
app.listen(PORT, () => console.log(`UI preview at http://localhost:${PORT}`));

// What a person sees when the graph asks: the interrupt payloads for ask_writer and ask_letter.

const writerCard = s => ({
  key: s.writer.key,
  name: s.writer.name,
  died: s.writer.died ?? null,
  letters: s.writer.titles || [],
  note: s.note || null,
  choice: s.jev?.choice ?? null,
  probabilities: s.jev?.probabilities ?? null
});

const { OUT_RULE_IDS, CHECK_IDS, WARN_IDS } = require('./rules');
const { pYes } = require('./jev');

const letterCard = s => {
  const ev = s.evidence || {};
  // per rule: JEV's probability, and what the reader found (JEV itself gives no reasons)
  const rules = [...OUT_RULE_IDS, ...CHECK_IDS, ...WARN_IDS].map(id => ({
    id, kind: OUT_RULE_IDS.includes(id) ? 'out' : WARN_IDS.includes(id) ? 'warn' : 'check', pYes: pYes(s.jev?.[`q_${id}`]),
    read: !!ev[id], quotes: ev[id]?.quotes ?? [], againstQuotes: ev[id]?.against ?? [], note: ev[id]?.note || null,
    quote: ev[id]?.quotes?.[0] ?? null, against: ev[id]?.against?.[0] ?? null,
    // find_passage: found on a second look, or still no passage (the card says to read closely)
    secondLook: !!ev[id]?.secondLook, noPassage: !!ev[id]?.noPassage
  }));
  const highlights = Object.entries(ev).flatMap(([ruleId, e]) => (e.quotes || []).map(quote => ({ quote, ruleId })));
  return {
    id: s.letter.id, title: s.letter.title, writer: s.letter.author.name, recipient: s.letter.recipient.name, date: s.letter.date, text: s.letter.text,
    highlights, rules, warnings: s.warnings || [], writerRuling: s.writer ?? null, contextLine: s.contextLine ?? null, flags: s.flags ?? null,
    lane: s.lane ?? null, reasons: s.reasons || [], factsMissing: s.gate?.missing || [],
    couldNotRead: s.readOk === false
  };
};

module.exports = { writerCard, letterCard };

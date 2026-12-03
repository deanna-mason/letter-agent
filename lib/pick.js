// The picking step (code + JEV): letters in the pick lane are ranked within their correspondent pair, not rejected.
// Up to settings.pairCap per pair. The reviewer's approvals and the agent's earlier proposals fill slots first and are never
// benched or ranked again. Over the cap, JEV compares the pair's letters side by side; code then keeps one from
// each side when both wrote, spreads the years, and breaks near-ties toward centuries the site has fewer of.
// The rest is the bench ("later", not "never"). A live pair waits while any of its waiting letters is undecided.
// A pair with a marriage-rule reject is out whole (the rule: a known affair means none of their letters).
const { getDeps } = require('./deps');
const { pairRequest, readAnswers, pYes } = require('./jev');
const { formatMarkLine } = require('./marks');
const { CHECK_IDS } = require('./rules');
const { writeThemes } = require('./themes');
const { BusyError } = require('./runs');
const { askedEveryWarning } = require('./judge-helpers');

// one writing picking step at a time: two at once would read the same files and write the same lines twice
let writing = false;

const TIE = 0.02;
const MAX_OPTIONS = 40;   // the most letters JEV compares in one question

// both directions are one pair; a letter with no named recipient is a pair of its own
function pairKey(l) {
  const to = l.recipient?.key;
  return to ? [l.author.key, to].sort().join('|') : `solo:${l.id}`;
}

const century = l => (l.year != null ? Math.floor(l.year / 100) : null);
const checkScore = d => CHECK_IDS.reduce((sum, id) => sum + (pYes(d?.jev?.[`q_${id}`]) ?? 0), 0) / CHECK_IDS.length;

async function askJev(letters, jev) {
  const req = pairRequest(letters);
  const a = readAnswers(await jev(req), req).q_best;
  if (!a) throw new Error('no usable answer');
  return new Map(letters.map((l, n) => [l.id, Number(a.probabilities?.[`l${n + 1}`]) || 0]));
}

// JEV's score for each letter. A long pair is split into equal rounds; the best of each round meet in a final
// round, so every finalist is scored in the same question. Non-finalists rank below every finalist.
async function rankWithJev(cands, jev) {
  if (cands.length <= MAX_OPTIONS) return askJev(cands, jev);
  const rounds = Math.ceil(cands.length / MAX_OPTIONS);
  const size = Math.ceil(cands.length / rounds);
  const perRound = Math.floor(MAX_OPTIONS / rounds);
  const scores = new Map();
  const finalists = [];
  for (let i = 0; i < cands.length; i += size) {
    const round = cands.slice(i, i + size);
    const s = await askJev(round, jev);
    // scaled by round size, so a letter from a small round doesn't look better just for having fewer rivals
    for (const l of round) scores.set(l.id, (s.get(l.id) * round.length) / cands.length - 1);
    finalists.push(...[...round].sort((a, b) => s.get(b.id) - s.get(a.id)).slice(0, perRound));
  }
  const final = await askJev(finalists, jev);
  for (const l of finalists) scores.set(l.id, final.get(l.id));
  return scores;
}

// picks `slots` of the ranked letters: the best of each side first, then by rank with a per-year share
function choose(ranked, slots, filled) {
  if (slots <= 0) return [];
  const picked = [];
  const sides = [...new Set(ranked.map(r => r.letter.author.key))];
  const filledSides = new Set(filled.map(l => l.author.key));
  if (sides.length > 1 || filledSides.size) {
    // a side with no letter among the filled slots gets its best letter first
    for (const side of sides.filter(s => !filledSides.has(s))) if (picked.length < slots) picked.push(ranked.find(r => r.letter.author.key === side));
  }
  const years = new Set([...ranked.map(r => r.letter.year), ...filled.map(l => l.year)]);
  const share = Math.ceil((slots + filled.length) / years.size);
  const inYear = y => picked.filter(p => p.letter.year === y).length + filled.filter(a => a.year === y).length;
  for (const r of ranked) {
    if (picked.length >= slots) break;
    if (!picked.includes(r) && inYear(r.letter.year) < share) picked.push(r);
  }
  // the share ran out before the slots did: fill by rank
  for (const r of ranked) { if (picked.length >= slots) break; if (!picked.includes(r)) picked.push(r); }
  return picked;
}

// The marriage rule reaches the whole pair: once one letter between two people is out under it (the reviewer's mark or
// the agent's reject), every letter between them is out, love letter or not.
const MARRIAGE = /marriage/i;
function marriagePairs(letters, latest, { trial = false } = {}) {
  const keys = new Set();
  for (const l of letters) {
    const d = latest.get(l.id);
    const agentSaid = d && (d.lane === 'reject' || d.agentLane === 'reject') && MARRIAGE.test((d.reasons || [])[0] || '');
    // in a trial the reviewer's marks are the answer key, so only the agent's rejects count
    const humanSaid = !trial && ((l.status === 'rejected' && MARRIAGE.test(l.handMark?.reason || '')) || (d?.by === 'human' && d.mark === 'r' && MARRIAGE.test(d.reason || '')));
    if (agentSaid || humanSaid) keys.add(pairKey(l));
  }
  return keys;
}

const proposedIn = out => new Set(out.readLines('agent-marks.txt').map(line => line.match(/^a\s+(cand_[0-9a-f]+)/)?.[1]).filter(Boolean));

// letters: all letters; decisions: the latest decision per letter. write: append a lines and a bench snapshot.
// trial: rank the trial's pick lane as if nothing were approved yet, and write nothing.
async function pick(opts) {
  if (!opts.write || opts.trial) return pickOnce(opts);
  if (writing) throw new BusyError('A picking step is already running.');
  writing = true;
  try { return await pickOnce(opts); } finally { writing = false; }
}

async function pickOnce({ letters, decisions, write = false, trial = false }) {
  const { jev, settings, out, now } = getDeps();
  const byId = new Map(letters.map(l => [l.id, l]));
  const latest = new Map(decisions.map(d => [d.id, d]));
  const proposed = trial ? new Set() : proposedIn(out);
  // one letter approved under two ids (two editions) is one approval
  const seenText = new Set();
  const approvals = (trial ? [] : letters.filter(l => l.status === 'approved' || (latest.get(l.id)?.by === 'human' && latest.get(l.id)?.mark === 'a')))
    .filter(l => { const k = String(l.text).replace(/\s+/g, ' ').trim().slice(0, 400); if (seenText.has(k)) return false; seenText.add(k); return true; });
  // only letters the agent decided alone: once the reviewer has answered (even skip), their answer is the decision
  const pickLane = decisions.filter(d => d.lane === 'pick' && !d.mark && !d.human && byId.has(d.id) && (trial || byId.get(d.id).status === 'waiting'));
  const stale = pickLane.filter(d => !askedEveryWarning(d)).map(d => d.id);
  const inLane = pickLane.filter(d => askedEveryWarning(d)).map(d => byId.get(d.id));
  const filledBy = new Map();
  // a proposed letter fills its slot even while it waits to run again (stale)
  for (const l of [...approvals, ...pickLane.map(d => byId.get(d.id)).filter(l => proposed.has(l.id))]) filledBy.set(pairKey(l), [...(filledBy.get(pairKey(l)) || []), l]);

  // centuries the approved set has fewer of win near-ties
  const perCentury = new Map();
  for (const l of approvals) perCentury.set(century(l), (perCentury.get(century(l)) || 0) + 1);

  // live: a pair waits while one of its waiting letters has no decision yet, so the first batch doesn't take the slots
  const undecided = new Set(trial ? [] : letters.filter(l => l.status === 'waiting' && !latest.has(l.id)).map(pairKey));

  const groups = new Map();
  for (const l of inLane.filter(l => !proposed.has(l.id))) groups.set(pairKey(l), [...(groups.get(pairKey(l)) || []), l]);

  const marriageOut = marriagePairs(letters, latest, { trial });
  const notes = stale.length ? [`${stale.length} judged before the hard-scene question: the next letter batch runs them again`] : [];
  const pairs = [];
  const deferred = [];
  const rejected = [];
  const picked = [];
  const bench = [];
  for (const [key, cands] of groups) {
    if (marriageOut.has(key)) { rejected.push(...cands.map(l => l.id)); continue; }
    if (undecided.has(key)) { deferred.push(key); continue; }
    const filled = filledBy.get(key) || [];
    const slots = Math.max(0, settings.pairCap - filled.length);
    let chosen;
    if (cands.length <= slots) {
      chosen = cands.map((letter, i) => ({ letter, p: null, rank: i + 1 }));
    } else if (slots === 0) {
      chosen = [];
    } else {
      let scores;
      try { scores = await rankWithJev(cands, jev); } catch {
        notes.push(`${key}: JEV unavailable, ranked by checks`);
        scores = new Map(cands.map(l => [l.id, checkScore(latest.get(l.id))]));
      }
      const ranked = cands.map(letter => ({ letter, p: scores.get(letter.id) ?? 0 }))
        .sort((a, b) => (Math.abs(a.p - b.p) < TIE ? (perCentury.get(century(a.letter)) || 0) - (perCentury.get(century(b.letter)) || 0) : 0) || b.p - a.p);
      ranked.forEach((r, i) => { r.rank = i + 1; });
      chosen = choose(ranked, slots, filled);
    }
    const ids = new Set(chosen.map(c => c.letter.id));
    const pairPicked = cands.filter(l => ids.has(l.id));
    const pairBench = cands.filter(l => !ids.has(l.id));
    picked.push(...pairPicked.map(l => l.id));
    bench.push(...pairBench.map(l => l.id));
    pairs.push({ key, approved: filled.length, picked: pairPicked.map(l => l.id), bench: pairBench.map(l => l.id),
      ranks: Object.fromEntries(chosen.map(c => [c.letter.id, c.rank])) });
  }

  if (write && !trial) {
    for (const pair of pairs) {
      const n = pair.picked.length + pair.bench.length;
      for (const id of pair.picked) {
        const reason = pair.bench.length ? `picked ${pair.ranks[id]} of ${n} for ${pair.key} (cap ${settings.pairCap})` : `picked (${n} in the pick lane for ${pair.key}, cap ${settings.pairCap})`;
        out.appendLine('agent-marks.txt', formatMarkLine({ mark: 'a', letter: byId.get(id), by: 'agent', reason }));
      }
    }
    for (const id of rejected) out.appendLine('agent-marks.txt', formatMarkLine({ mark: 'r', letter: byId.get(id), by: 'agent', reason: `marriage rule for the pair (${pairKey(byId.get(id))}): another letter between them is out under it` }));
    out.append('bench.jsonl', { at: now(), pairCap: settings.pairCap, picked, bench, rejected, deferred, stale, notes });
    await writeThemes({ letters, decisions });
  }
  return { picked, bench, rejected, pairs, deferred, stale, notes };
}

module.exports = { pick, pairKey };

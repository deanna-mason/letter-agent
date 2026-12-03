// The letter desk: the queue of questions the agent is waiting on, the letter and writer cards, runs and the trial.
// Plain browser JavaScript over the JSON API. Keys: a approve, r reject, h hold, Enter save and next, Esc back.

const $ = sel => document.querySelector(sel);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : String(kid));
  return n;
};

const RULE_NAMES = {
  sexual: 'Sexual', romance_bodies: 'Romance, bodies', graphic_violence: 'Graphic violence', animal_cruelty: 'Animal cruelty',
  attack: 'Vicious attack', put_down: 'Puts down a sex or looks', language: 'Past PG language', contempt_people: 'Contempt, slurs', enslaved_contempt: 'Enslaved people', marriage: 'Marriage rule',
  not_a_letter: 'Not a letter', hard_scene: 'Hard scene', dated: 'Dated word (needs a context line)', sincere: 'Sincere', real_person: 'A real person', recognizable: 'Recognizable', easy_to_follow: 'Easy to follow'
};
const LETTER_KEYS = { a: 'approve', r: 'reject', h: 'hold' };
const WRITER_KEYS = { f: 'fine', o: 'out' };
const SLIP_KEYS = { 1: 'offensive', 2: 'breaks_rule', 3: 'not_for_me', 4: 'would_approve' };
const SLIP_LABELS = { offensive: 'Offensive', breaks_rule: 'Breaks a rule', not_for_me: 'Not for me', would_approve: 'Would approve now' };

const ui = { view: 'waiting', items: [], selected: null, thread: null, choice: null, settings: null, runId: null, trialId: null };

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  return data;
}

function notice(text) {
  const n = $('#notice');
  n.hidden = !text;
  n.textContent = text || '';
}

// ---- the list on the left ----------------------------------------------------

const whyOf = item => {
  const c = item.card || {};
  if (item.interruptKind === 'writer') return 'Unsure about this writer';
  if (item.interruptKind === 'slip') return 'Would you approve this today?';
  if (c.couldNotRead) return "The agent couldn't read this one";
  if (c.contextLine && !(c.reasons || []).length) return 'Check the context line';
  return plainReason((c.reasons || [])[0] || 'Unsure');
};
// "contempt_people 0.13: \"quote\"" -> "Contempt, slurs: 0.13 \"quote\"" (the reason as the agent wrote it, in the rules' words)
const plainReason = r => String(r).replace(/^(\w+) (\d\.\d+)/, (m, id, p) => (RULE_NAMES[id] ? `${RULE_NAMES[id]}: ${p}` : m)).replace(/^code rule: /, 'Rule: ');
const titleOf = item => item.card?.title || item.card?.name || item.title || item.refId || item.threadId;

function renderList() {
  const list = $('#list');
  list.replaceChildren();
  if (!ui.items.length) {
    const empty = { waiting: 'Nothing is waiting on you. Start a batch in Run.', decided: 'No letters decided yet.', bench: 'The bench is empty. Run the picking step in Run.' }[ui.view];
    list.append(el('p', { class: 'none' }, empty || ''));
    return;
  }
  ui.items.forEach((item, i) => {
    list.append(el('button', { class: 'item', 'aria-selected': String(ui.selected === i), onclick: () => select(i) },
      el('span', { class: 'who' }, titleOf(item)),
      el('span', { class: 'why' }, ui.view === 'waiting' ? whyOf(item) : item.why || '')));
  });
}

async function loadCounts() {
  try {
    const [q, d, b] = await Promise.all([api('GET', '/queue'), api('GET', '/decided'), api('GET', '/bench')]);
    $('#n-waiting').textContent = q.length;
    $('#n-decided').textContent = d.length;
    $('#n-bench').textContent = b.bench.length;
    return { q, d, b };
  } catch (e) {
    notice(e.message);
    return null;
  }
}

async function show(view) {
  ui.view = view;
  ui.selected = null;
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
  const data = await loadCounts();
  if (!data) return;
  if (view === 'waiting') ui.items = data.q;
  if (view === 'decided') ui.items = data.d.slice().reverse().map(d => ({ ...d, why: `${d.lane}${d.mark ? `, marked ${d.mark} by ${d.by}` : ''}${d.reason ? `: ${d.reason}` : ''}${d.themes ? ` · proposed themes: ${d.themes.join(', ')}` : ''}` }));
  if (view === 'bench') ui.items = data.b.benchLetters.map(l => ({ ...l, why: 'On the bench (later, not never)' }));
  if (view === 'run' || view === 'trial') ui.items = [];
  renderList();
  if (view === 'run') return renderRun();
  if (view === 'trial') return renderTrial();
  // #2 in the address opens the second item (handy for screenshots and links)
  if (ui.items.length && view === 'waiting') return select(Math.min(Number(location.hash.slice(1)) || 0, ui.items.length - 1));
  $('#card').replaceChildren(el('p', { class: 'empty' }, view === 'waiting' ? 'Nothing is waiting on you.' : 'Pick a letter on the left.'));
}

async function select(i) {
  ui.selected = i;
  ui.choice = null;
  renderList();
  const item = ui.items[i];
  if (!item?.threadId) return renderPlain(item);
  try {
    ui.thread = await api('GET', `/threads/${encodeURIComponent(item.threadId)}`);
    renderThread();
  } catch (e) {
    notice(e.message);
  }
}

// ---- cards -----------------------------------------------------------------

// the letter with the agent's quotes marked: amber for a possible out rule, green for a letter check
function letterBody(card) {
  // the source indents every line; shown flush, the way a letter reads
  const text = (card.text || '').replace(/\n[ \t]+/g, '\n');
  const marks = [];
  for (const h of card.highlights || []) {
    const m = findQuote(text, h.quote);   // the letter keeps its printed line breaks; the quote doesn't
    if (m) marks.push({ at: m.start, end: m.end, kind: card.rules.find(r => r.id === h.ruleId)?.kind || 'check', rule: h.ruleId });
  }
  for (const w of card.flags?.datedWords || []) {
    const m = findQuote(text, w);
    if (m) marks.push({ at: m.start, end: m.end, kind: 'out', rule: 'dated' });
  }
  marks.sort((a, b) => a.at - b.at);
  const out = el('div', { class: 'letter' });
  let pos = 0;
  for (const m of marks) {
    if (m.at < pos) continue;
    out.append(text.slice(pos, m.at), el('mark', { class: m.kind, title: RULE_NAMES[m.rule] }, text.slice(m.at, m.end)));
    pos = m.end;
  }
  out.append(text.slice(pos));
  return out;
}

// a rule's own lines (Nov 2-3 settings): askOnly never rejects, outAskFor / outRejectFor / checkPublishFor move a line
function linesFor(rule) {
  const s = ui.settings || {};
  if (rule.kind === 'out') return {
    ask: s.outAskFor?.[rule.id] ?? s.outAsk,
    reject: s.askOnly?.includes(rule.id) ? null : s.outRejectFor?.[rule.id] ?? s.outReject
  };
  if (rule.kind === 'warn') return { ask: s.warnAsk };
  return { publish: s.checkPublishFor?.[rule.id] ?? s.checkPublish };
}

function meter(rule) {
  const s = ui.settings || {};
  const p = rule.pYes;
  const l = linesFor(rule);
  const ticks = rule.kind === 'out' ? [l.ask, l.reject] : rule.kind === 'warn' ? [l.ask] : [l.publish];
  return el('div', { class: `rule ${rule.kind}-kind` },
    el('span', { class: 'name' }, RULE_NAMES[rule.id] || rule.id),
    el('span', { class: 'meter', role: 'img', 'aria-label': `${RULE_NAMES[rule.id]}: ${p == null ? 'no answer' : Math.round(p * 100) + '%'}` },
      el('span', { class: 'fill', style: `width:${Math.round((p ?? 0) * 100)}%` }),
      ...ticks.filter(t => t != null).map(t => el('span', { class: 'tick', style: `left:${t * 100}%` }))),
    el('span', { class: 'p' }, p == null ? '–' : p.toFixed(2)));
}

function markbar(kind) {
  const options = kind === 'writer' ? [['fine', 'Fine', 'f'], ['out', 'Out', 'o']]
    : kind === 'slip' ? Object.entries(SLIP_LABELS).map(([k, label], i) => [k, label, String(i + 1)])
    : [['approve', 'Approve', 'a'], ['reject', 'Reject', 'r'], ['hold', 'Hold', 'h']];
  const bar = el('div', { class: 'markbar' },
    ...options.map(([value, label, key]) => el('button', { class: 'choice', 'aria-pressed': String(ui.choice === value), 'data-value': value, onclick: () => choose(value) }, `${label} (${key})`)),
    el('input', { class: 'reason', id: 'reason', placeholder: 'Reason (optional)', 'aria-label': 'Reason' }),
    el('button', { class: 'save', id: 'save', disabled: !ui.choice, onclick: save }, 'Save and next'));
  const help = { writer: 'f fine, o out', slip: '1 to 4 to choose', letter: 'a approve, r reject, h hold' }[kind];
  bar.append(el('p', { class: 'keys' }, `Keys: ${help}, Enter save and next, Esc back`));
  return bar;
}

function choose(value) {
  ui.choice = value;
  document.querySelectorAll('.markbar .choice').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.value === value)));
  $('#save').disabled = false;
}

function renderThread() {
  const t = ui.thread;
  const kind = t.interrupt?.kind || (t.thread.kind === 'writer' ? 'writer' : 'letter');
  const card = t.card || (kind === 'letter' && t.state?.letter ? { ...t.state, title: t.state.letter.title, text: t.state.letter.text, rules: [], highlights: [] } : null);
  const box = $('#card');
  box.replaceChildren();
  if (!card) return box.append(el('p', { class: 'empty' }, 'This one has no card.'));
  if (kind === 'writer') renderWriter(box, card);
  else renderLetter(box, card, kind);
  if (t.traceUrl) box.append(el('p', { class: 'facts' }, el('a', { href: t.traceUrl, target: '_blank', rel: 'noopener' }, 'Open the trace in LangSmith')));
  if (t.interrupt) box.append(markbar(kind));
}

function renderLetter(box, c, kind) {
  box.append(el('h2', {}, c.title), el('p', { class: 'meta' }, c.writerRuling ? `Writer ruled ${c.writerRuling.ruling}${c.writerRuling.by === 'human' ? ' by you' : ' by the agent'}` : ''));
  // each reason that names a rule gets what the reader found; the rest are plain lines
  const why = [];
  for (const r of c.reasons || []) {
    const id = String(r).match(/^(\w+) \d/)?.[1];
    const rule = id && (c.rules || []).find(x => x.id === id);
    why.push(rule ? explainRule(rule) : plainReason(r));
  }
  if (c.couldNotRead) why.unshift("The agent couldn't read this one (no quotes it could find in the letter).");
  if (c.factsMissing?.length) why.push(`Facts still missing: ${c.factsMissing.join(', ')}. An approval waits for the facts run.`);
  if (c.flags?.mentionsEnslaved && !why.some(w => typeof w === 'string' && /enslaved/i.test(w))) why.push('Mentions enslaved people: these always come to you.');
  if (c.flags?.datedWords?.length) why.push(`Dated words, marked in the letter: ${c.flags.datedWords.map(w => `“${w}”`).join(', ')}.`);
  if (c.contextLine) why.push('It needs a context line. Check or edit it below before approving.');
  else if (c.flags?.needsContextLine) why.push("It needs a context line, and the agent couldn't write one. Write it below.");
  if (kind === 'slip') why.unshift('You once rejected this letter, and the agent would publish it. Would you approve it today?');
  // a hard scene: the warning comes first, before the letter is read
  for (const w of c.warnings || []) box.append(el('div', { class: 'warning', role: 'note' }, el('strong', {}, 'Warning'), ` ${w.text}`,
    w.quote ? el('q', {}, w.quote) : null));
  if (why.length) box.append(el('div', { class: 'why-asked' }, el('strong', {}, 'Why you are seeing this'), el('ul', {}, why.map(w => el('li', {}, w)))));
  box.append(letterBody(c));
  if (c.contextLine || c.flags?.needsContextLine) {
    box.append(el('div', { class: 'context' },
      el('label', { for: 'context-line' }, 'Context line (shown under the letter)'),
      el('textarea', { id: 'context-line' }, c.contextLine?.text || ''),
      c.contextLine?.pYes != null ? el('p', { class: 'facts' }, `JEV: facts only, ${c.contextLine.pYes.toFixed(2)}`) : null));
  }
  const rules = c.rules || [];
  if (rules.length) {
    const flagged = r => r.kind === 'out' && r.pYes != null && r.pYes >= (linesFor(r).ask ?? 1);
    const ruleBlock = kindName => rules.filter(r => r.kind === kindName).flatMap(r => [meter(r),
      r.quote ? el('p', { class: 'rule-quote' }, `“${r.quote}”`) : null,
      flagged(r) && r.note && !r.quote ? el('p', { class: 'rule-quote' }, r.note) : null]);
    box.append(el('div', { class: 'side' },
      el('div', {}, el('h3', {}, 'Out rules (chance it breaks the rule)'), ruleBlock('out')),
      el('div', {}, el('h3', {}, 'Letter checks (chance it passes)'), ruleBlock('check'),
        el('h3', {}, 'Warnings (chance of a hard scene)'), ruleBlock('warn'),
        el('p', { class: 'facts' }, `Tick marks are your lines. An out rule asks at ${ui.settings?.outAsk} and rejects at ${ui.settings?.outReject}. A check under ${ui.settings?.checkPublish} asks. A warning at ${ui.settings?.warnAsk} asks. A rule with its own line shows it on its own meter.`))));
  }
}

// One flagged rule, explained: JEV's number against the threshold lines, then what the reader saw for and against.
// JEV answers with a probability only, so the words here are the reader's.
function explainRule(rule) {
  const l = linesFor(rule);
  const line = rule.kind === 'out'
    ? (l.reject != null && rule.pYes >= l.reject
      ? `at or over its reject line (${l.reject})${(!rule.quotes.length || rule.secondLook) && ui.settings?.rejectNeedsQuote ? ', but with no passage from the first read it only asks' : ''}`
      : `over its ask line (${l.ask})${l.reject == null ? '. This rule never rejects on its own; you decide' : ''}`)
    : rule.kind === 'warn' ? `at or over your warning line (${l.ask}). No rule is broken; you decide`
    : `under its publish line (${l.publish})`;
  const quotes = (label, list) => (list.length ? el('p', { class: 'evidence' }, el('span', { class: 'label' }, label), ...list.map(q => el('q', {}, q))) : null);
  return el('div', { class: 'explain' },
    el('strong', {}, `${RULE_NAMES[rule.id] || rule.id}: ${rule.pYes.toFixed(2)}`), ` ${line}.`,
    rule.note ? el('p', { class: 'evidence' }, el('span', { class: 'label' }, 'The reader saw'), rule.note) : null,
    quotes(`${rule.kind === 'out' ? 'Passages that could break it' : rule.kind === 'warn' ? 'The scene' : 'Passages that support it'}${rule.secondLook ? ' (found on a second look)' : ''}`, rule.quotes),
    quotes(rule.kind === 'out' ? 'Passages against' : 'Passages against it', rule.againstQuotes),
    rule.noPassage
      ? el('p', { class: 'evidence no-passage', role: 'note' }, el('strong', {}, 'Read closely. '), 'No passage was found for this, even on a second look, so nothing is marked in the letter. JEV may be reacting to a hint, a joke or the letter as a whole.')
      : rule.kind === 'out' && !rule.quotes.length
      ? el('p', { class: 'evidence muted' }, 'The reader found no passage that breaks this rule. JEV gives a chance but no reasons, so this comes from the letter as a whole, not from any one line.')
      : null);
}

function renderWriter(box, c) {
  const note = c.note || {};
  box.append(el('h2', {}, c.name), el('p', { class: 'meta' }, c.died ? `Died ${c.died}` : 'Death year not known'));
  const p = c.probabilities || {};
  const sure = ui.settings?.writerSure;
  const lean = c.choice === 'complicated' ? 'JEV calls this writer complicated'
    : `JEV leans ${c.choice} at ${p[c.choice]?.toFixed(2)}, under your ${sure} line for ruling a writer without you`;
  box.append(el('div', { class: 'why-asked' }, el('strong', {}, 'Why you are seeing this'),
    el('ul', {}, el('li', {}, `${lean}.`),
      el('li', {}, ['fine', 'out', 'complicated'].map(k => `${k} ${p[k] != null ? p[k].toFixed(2) : '–'}`).join(', ')),
      el('li', {}, 'JEV gives chances, not reasons. What it weighed is the research below: each claim names what the person did and the page it came from.'))));
  if (note.summary) box.append(el('p', { class: 'letter' }, note.summary));
  if (note.error) box.append(el('p', { class: 'facts' }, `Research failed: ${note.error}`));
  box.append(el('h3', {}, 'What the research found'),
    (note.claims || []).length
      ? el('ul', { class: 'claims' }, note.claims.map(cl => el('li', {}, cl.text, ' ', el('a', { href: cl.source.url, target: '_blank', rel: 'noopener' }, cl.source.title))))
      : el('p', { class: 'facts' }, 'No sourced claims about their conduct.'),
    el('h3', {}, 'Their letters'), el('ul', { class: 'claims' }, (c.letters || []).slice(0, 12).map(t => el('li', {}, t))));
}

function renderPlain(item) {
  $('#card').replaceChildren(el('h2', {}, titleOf(item)), el('p', { class: 'meta' }, item.why || ''));
}

async function save() {
  const t = ui.thread;
  if (!t?.interrupt || !ui.choice) return;
  const kind = t.interrupt.kind;
  const reason = $('#reason')?.value.trim() || undefined;
  const answer = kind === 'writer' ? { ruling: ui.choice, reason }
    : kind === 'slip' ? { verdict: ui.choice, note: reason }
    : { action: ui.choice, reason, contextLine: $('#context-line')?.value.trim() || undefined };
  $('#save').disabled = true;
  try {
    await api('POST', `/threads/${encodeURIComponent(t.thread.threadId)}/resume`, { interruptId: t.interrupt.id, answer });
    notice('');
    const next = ui.selected;
    await show('waiting');
    if (ui.items.length) select(Math.min(next ?? 0, ui.items.length - 1));
  } catch (e) {
    notice(e.status === 409 ? 'That one was already answered. Showing the next.' : e.message);
    if (e.status === 409) show('waiting');
    else $('#save').disabled = false;
  }
}

// ---- run and trial -----------------------------------------------------------

let poll = null;
const stopPoll = () => { clearInterval(poll); poll = null; };

function renderRun() {
  const box = $('#card');
  const kind = el('select', { id: 'run-kind' }, el('option', { value: 'writers' }, 'Writers'), el('option', { value: 'letters' }, 'Letters'));
  const limit = el('input', { id: 'run-limit', type: 'number', min: '1', placeholder: 'all' });
  const status = el('div', { id: 'run-status' });
  box.replaceChildren(el('div', { class: 'panel' },
    el('h2', {}, 'Run a batch'),
    el('p', { class: 'meta' }, 'Writers first: a letter starts only once its writer is ruled. Questions show up under Waiting on you as they come.'),
    el('form', { onsubmit: async e => { e.preventDefault(); await startRun(kind.value, limit.value); } },
      el('label', {}, 'What', kind), el('label', {}, 'How many', limit), el('button', { class: 'go' }, 'Start batch')),
    status,
    el('h3', {}, 'Picking step'),
    el('p', { class: 'meta' }, 'Picks the best letters per correspondent pair (up to the cap) and benches the rest.'),
    el('button', { class: 'go', onclick: runPick }, 'Run the picking step'),
    el('p', { id: 'pick-status', class: 'facts' })));
  if (ui.runId) watchRun();
}

async function startRun(kind, limit) {
  try {
    const { runId } = await api('POST', '/runs', { kind, limit: limit ? Number(limit) : undefined });
    ui.runId = runId;
    watchRun();
  } catch (e) { notice(e.message); }
}

function watchRun() {
  stopPoll();
  const tick = async () => {
    try {
      const r = await api('GET', `/runs/${ui.runId}`);
      const box = $('#run-status');
      if (!box) return stopPoll();
      const settled = r.done + r.waiting + r.error;
      box.replaceChildren(
        el('p', {}, `${r.kind}: ${settled} of ${r.total} settled. ${r.waiting} waiting on you, ${r.error} failed${r.waitingWriter ? `, ${r.waitingWriter} letters wait for their writer` : ''}.`),
        el('div', { class: 'progress' }, el('div', { style: `width:${r.total ? Math.round(settled / r.total * 100) : 100}%` })),
        el('p', { class: 'facts' }, Object.entries(r.byLane).map(([k, v]) => `${k} ${v}`).join(', ')),
        r.stopped ? el('p', { class: 'warning' }, `${r.stopped}. Start the batch again once it's back; it picks up where it stopped.`) : '');
      loadCounts();
      if (r.finishedAt) stopPoll();
    } catch (e) { notice(e.message); stopPoll(); }
  };
  tick();
  poll = setInterval(tick, 2000);
}

async function runPick(e) {
  const button = e?.currentTarget;
  if (button) button.disabled = true;
  $('#pick-status').textContent = 'Picking, then proposing themes. This can take a few minutes the first time.';
  try {
    const r = await api('POST', '/pick');
    $('#pick-status').textContent = `${r.picked.length} picked, ${r.bench.length} on the bench${r.notes.length ? `. ${r.notes.join(' ')}` : '.'}`;
    loadCounts();
  } catch (err) { notice(err.message); $('#pick-status').textContent = ''; } finally { if (button) button.disabled = false; }
}

function renderTrial() {
  const box = $('#card');
  const half = el('select', { id: 'trial-half' }, el('option', { value: 'tuning' }, 'Tuning half'), el('option', { value: 'heldout' }, 'Held-out half'));
  box.replaceChildren(el('div', { class: 'panel' },
    el('h2', {}, 'Trial on your past marks'),
    el('p', { class: 'meta' }, 'Runs the letter graph over letters you already marked, with nobody answering, and compares the result with your marks.'),
    el('form', { onsubmit: async e => { e.preventDefault(); await startTrial(half.value); } }, el('label', {}, 'Which half', half), el('button', { class: 'go' }, 'Start trial')),
    el('form', { id: 'past-trials', hidden: true, onsubmit: e => { e.preventDefault(); ui.trialId = $('#past-trial').value; watchTrial(); } }),
    el('div', { id: 'trial-report' })));
  if (ui.trialId) watchTrial();
  // earlier trials, newest first: open one to see its report again
  api('GET', '/trials').then(list => {
    const form = $('#past-trials');
    if (!form || !list.length) return;
    const pick = el('select', { id: 'past-trial' }, ...list.slice(0, 30).map(t => el('option', { value: t.trialId }, `${t.trialId} (${t.half}${t.rejudgedFrom ? ', re-sorted' : ''})`)));
    form.replaceChildren(el('label', {}, 'Or open an earlier trial', pick), el('button', { class: 'go' }, 'Open report'));
    form.hidden = false;
  }).catch(() => {});
}

async function startTrial(half) {
  try {
    const r = await api('POST', '/trial', { half });
    ui.trialId = r.trialId;
    watchTrial();
  } catch (e) { notice(e.message); }
}

const yesNo = (n, good = 0) => el('span', { class: n <= good ? 'ok' : 'bad' }, String(n));

function watchTrial() {
  stopPoll();
  const tick = async () => {
    try {
      const r = await api('GET', `/trial/${ui.trialId}`);
      const box = $('#trial-report');
      if (!box) return stopPoll();
      const m = r.measures || {};
      const row = (label, value) => el('tr', {}, el('th', {}, label), el('td', { class: 'n' }, value));
      box.replaceChildren(
        el('p', {}, `${r.half} half: ${r.progress?.settled ?? 0} of ${r.progress?.total ?? 0} letters${r.finished ? ', finished.' : '…'}`),
        el('table', { class: 'report' }, el('tbody', {},
          row('Possible slips (rejects in the published lane)', yesNo(m.slipsPossible?.length ?? 0)),
          row('Never-publish letters in the published lane', yesNo(m.neverPublishPublished?.length ?? 0)),
          row('Never-reject letters in reject', yesNo(m.neverRejectRejected?.length ?? 0)),
          row('Featured letters in reject', yesNo(m.featuredRejected?.length ?? 0)),
          row('Approvals lost (approvals the agent rejects)', String(m.approvalsLost?.length ?? 0)),
          row('Over the cap, still approved', String(m.overCapStillApproved?.length ?? 0)),
          row('Decided without the reviewer', m.laneSplit ? `${Math.round(m.laneSplit.withoutHuman * 100)}%` : '–'))),
        m.approvalsLost?.length ? el('details', {}, el('summary', {}, 'Approvals lost, by reason'), el('ul', { class: 'claims' }, m.approvalsLost.map(a => el('li', {}, `${a.title}: ${a.reason}`)))) : null,
        m.slipsPossible?.length ? el('details', {}, el('summary', {}, 'Possible slips'), el('ul', { class: 'claims' }, m.slipsPossible.map(a => el('li', {}, a.title)))) : null,
        r.finished && m.slipsPossible?.length ? el('p', {}, el('button', { class: 'go', onclick: () => judgeSlips(r.trialId) }, `Judge these ${m.slipsPossible.length} letters`),
          ` ${m.slipsJudged} judged, ${m.realSlips.length} real slips so far.`) : null);
      if (r.finished) stopPoll();
    } catch (e) { notice(e.message); stopPoll(); }
  };
  tick();
  poll = setInterval(tick, 3000);
}

async function judgeSlips(trialId) {
  try {
    await api('POST', `/trial/${trialId}/slips`);
    notice('The letters are under Waiting on you.');
    setTimeout(() => show('waiting'), 1500);
  } catch (e) { notice(e.message); }
}

// ---- keys --------------------------------------------------------------------

document.addEventListener('keydown', e => {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
  if (e.key === 'Escape') { e.target.blur?.(); if (!typing) { ui.selected = null; renderList(); $('#card').replaceChildren(el('p', { class: 'empty' }, 'Pick a letter on the left.')); } return; }
  if (e.key === 'Enter' && (!typing || e.target.id === 'reason')) { if (ui.choice) { e.preventDefault(); save(); } return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || !ui.thread?.interrupt) return;
  const kind = ui.thread.interrupt.kind;
  const map = kind === 'writer' ? WRITER_KEYS : kind === 'slip' ? SLIP_KEYS : LETTER_KEYS;
  if (map[e.key]) { e.preventDefault(); choose(map[e.key]); }
});

document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => { stopPoll(); show(b.dataset.view); }));

(async () => {
  try { ui.settings = await api('GET', '/settings'); } catch (e) { notice(e.message); }
  try { const n = await api('GET', '/notice'); notice(n.text); } catch { /* only the preview has one */ }
  show('waiting');
})();

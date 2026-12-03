// The routers: each reads the state and returns the name of the next node.
const { getDeps } = require('../deps');
const { passagesWanted } = require('../judge-helpers');

// after judge_writer: only a sure "fine" or "out" is saved without the reviewer
function routeWriter(state) {
  const { settings } = getDeps();
  const choice = state.jev?.choice;
  const p = state.jev?.probabilities?.[choice] ?? 0;
  // research failed: JEV only had the name and titles, so the reviewer decides
  if (state.note?.error) {
    return 'ask_writer';
  }
  if ((choice === 'fine' || choice === 'out') && p >= settings.writerSure) {
    return 'save_writer';
  }
  return 'ask_writer';
}

// after gate_facts: a fact rule that fails goes straight to record
function routeAfterGate(state) {
  if (state.lane === 'reject') {
    return 'record';
  }
  return 'read_letter';
}

// after read_letter: retry a bad read (the retry counter), then give it to the reviewer
function routeAfterRead(state) {
  const { settings } = getDeps();
  if (state.readOk) {
    return 'judge_letter';
  }
  if (state.tries <= settings.readTries) {
    return 'read_letter';
  }
  return 'ask_letter';
}

// after judge_letter (and after find_passage): the lane decides, but a context line is written first; anything
// unexpected goes to the reviewer. A letter for the reviewer that was flagged with no passage to show gets a second
// look first (find_passage), once, so the card can mark where the problem is.
function routeLetter(state) {
  const { settings } = getDeps();
  if (state.lane === 'reject') {
    return 'record';
  }
  if (passagesWanted(state, settings).length) {
    return 'find_passage';
  }
  if (state.flags?.needsContextLine) {
    return 'write_context_line';
  }
  if (state.lane === 'pick') {
    return 'record';
  }
  return 'ask_letter';
}

// after write_context_line: the reviewer sees every context line until they switch them to automatic, unless no line
// was needed after all
function routeAfterContext(state) {
  const { settings } = getDeps();
  // no dated word for a group of people, so no line was needed (Nov 3): a pick is done, anything else asks
  if (state.flags && !state.flags.needsContextLine) {
    return state.lane === 'pick' ? 'record' : 'ask_letter';
  }
  if (settings.contextLinesAuto && state.lane === 'pick' && state.contextLine?.ok) {
    return 'record';
  }
  return 'ask_letter';
}

// after ask_letter: the reviewer's answer is recorded. A letter re-sorted under new settings (no answer from the
// reviewer) is recorded too, unless it is now a pick whose context line the reviewer still has to see: then it asks
// again, and the card shows only the context line.
function routeAfterAsk(state) {
  const { settings } = getDeps();
  if (state.human) {
    return 'record';
  }
  if (state.lane === 'ask') {
    return 'ask_letter';
  }
  if (state.lane === 'pick' && state.flags?.needsContextLine && !(settings.contextLinesAuto && state.contextLine?.ok)) {
    return 'ask_letter';
  }
  return 'record';
}

module.exports = { routeWriter, routeAfterGate, routeAfterRead, routeLetter, routeAfterContext, routeAfterAsk };

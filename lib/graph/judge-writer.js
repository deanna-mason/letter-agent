// judge_writer (JEV): one choice question for this writer: fine / out / complicated.
const { getDeps } = require('../deps');
const { writerRequest, readAnswers } = require('../jev');

async function judgeWriterNode(state) {
  const { jev, rules } = getDeps();
  try {
    const request = writerRequest(state.writer, state.note, rules);
    const answers = readAnswers(await jev(request), request);
    return {
      jev: answers.q_writer,
      trace: [`judge_writer: ${answers.q_writer?.choice ?? 'no usable answer'}`]
    };
  } catch (error) {
    // JEV down: no answer, so routeWriter sends the writer to the reviewer
    return { jev: null, trace: [`judge_writer: JEV failed (${error.message})`] };
  }
}

module.exports = { judgeWriterNode };

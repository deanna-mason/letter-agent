// Fakes for getDeps(): a chat model that replays answers, JEV from a function, Wikipedia from a map.
const { AIMessage } = require('@langchain/core/messages');

// responses: AIMessage fields ({ content, tool_calls }) or Errors to throw, used in order; the last one repeats.
// bindOptions: the bindTools options each call was made with ({} when none)
function fakeModel(responses = []) {
  const calls = [];
  const bindOptions = [];
  const model = {
    calls,
    bindOptions,
    bindTools: (tools, options = {}) => ({ invoke: messages => { bindOptions.push(options); return model.invoke(messages); } }),
    async invoke(messages) {
      calls.push(messages);
      const r = responses[Math.min(calls.length - 1, responses.length - 1)];
      if (r instanceof Error) throw r;
      return new AIMessage({ content: r?.content ?? '', tool_calls: r?.tool_calls ?? [] });
    }
  };
  return model;
}

// handler(body) -> a JEV response body, or throws
function fakeJev(handler) {
  const calls = [];
  const send = async body => { calls.push(body); return handler(body); };
  send.calls = calls;
  return send;
}

// pages: { [title]: extract }; anything else is not found
function fakeWikipedia(pages = {}) {
  return async ({ title }) => (title in pages
    ? { found: true, title, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`, extract: pages[title] }
    : { found: false, title, note: 'not found' });
}

// a JEV body answering every question with the same choice and probability
const jevAll = (choice, p, other) => body => ({
  answers: Object.fromEntries(Object.entries(body.questions).map(([k, q]) => {
    const keys = Object.keys(q.criteria);
    const c = keys.includes(choice) ? choice : keys[0];
    const probabilities = Object.fromEntries(keys.map(x => [x, x === c ? p : (1 - p) / (keys.length - 1)]));
    return [k, { choice: c, probabilities, confidence: p }];
  }))
});

module.exports = { fakeModel, fakeJev, fakeWikipedia, jevAll };

// The model can't be used right now: claude -p failed, timed out or gave a garbled reply (lib/model.js throws this
// itself), or JEV is down.
// Then nothing is decided: the node throws ModelDownError, the thread ends as an error, the batch stops, and the
// next batch tries those writers and letters again. Any other failure (a report of the wrong shape, no quote found
// in the letter) still goes to the reviewer as before.
class ModelDownError extends Error {}
// Wikipedia refused every lookup for one writer: that writer waits for the next batch (settings.researchBatches
// failed batches, then it goes to the reviewer); the batch goes on
class WikipediaDownError extends ModelDownError {}

// status codes count only at the start of the message ("500 litellm…", "JEV 503: …"), not inside a quoted body
const DOWN = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|fetch failed|socket hang up|Connection error|InternalServerError|ServiceUnavailable|Unauthorized|timed out|TimeoutError|^(JEV )?(401|404|50[0234])\b/i;
const isModelDown = e => e instanceof ModelDownError || DOWN.test(String(e?.message ?? e));

// One request can fail with a 500 on its own; a batch stops only after this many model-down failures in a row
// (any thread that gets through resets the count). A thread that keeps failing alone stays an error.
const DOWN_IN_A_ROW = 3;

module.exports = { ModelDownError, WikipediaDownError, isModelDown, DOWN_IN_A_ROW };

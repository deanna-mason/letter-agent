// A mark line in the review tool's marks.txt format: "a  cand_… | title | theme:x/era:y | reason: agent: …".
// These go to data/out/agent-marks.txt only, as proposals. The agent never writes the real marks file.
function formatMarkLine({ mark, letter, by, reason }) {
  const parts = [`${mark}  ${letter.id}`, letter.title];
  if (letter.themes?.length && letter.era) parts.push(`theme:${letter.themes[0]}/era:${letter.era}`);
  parts.push(`reason: ${by}: ${String(reason || '').replace(/\s+/g, ' ').trim()}`);
  return parts.join(' | ');
}

module.exports = { formatMarkLine };

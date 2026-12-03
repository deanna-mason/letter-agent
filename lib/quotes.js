// Is a quote really in the letter? Only differences of print are forgiven: curly vs straight quotes, dashes and
// the spacing around them, a word split by a hyphen at a line end, punctuation, spacing and line breaks.
// Matching is by whole words, so a changed word never matches ("not kind" is not in "not kindly").
const MIN_WORDS = 3;

function normalize(s) {
  return String(s || '')
    .normalize('NFKC')
    .replace(/­/g, '')                     // soft hyphens
    .replace(/[‐-―−]/g, '-')      // every dash is a hyphen
    .replace(/\s*-\s*/g, '')                     // "to-\nmorrow", "to-morrow", "came — and" all close up
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')           // other punctuation and quote marks don't decide a quote
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function verifyQuote(quote, text) {
  const q = normalize(quote);
  if (q.split(' ').filter(Boolean).length < MIN_WORDS) return false;
  return ` ${normalize(text)} `.includes(` ${q} `);
}

module.exports = { normalize, verifyQuote, MIN_WORDS };

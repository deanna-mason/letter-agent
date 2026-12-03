// Where a quote sits in the letter as printed. Quotes are verified with spacing, line breaks and punctuation
// forgiven, so the highlight is found the same way: the quote's words in order, anything but letters between them.
(function (root) {
  function findQuote(text, quote) {
    const words = String(quote || '').match(/[\p{L}\p{N}]+/gu);
    if (!words || !words.length) return null;
    const escaped = words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'iu');
    const m = re.exec(text);
    return m ? { start: m.index, end: m.index + m[0].length } : null;
  }
  if (typeof module !== 'undefined') module.exports = { findQuote };
  else root.findQuote = findQuote;
})(this);

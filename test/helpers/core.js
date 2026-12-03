// Loads a graph core module. If a file exports nothing, its tests show as todo instead of failing.
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function core(relPath) {
  try {
    const mod = require(path.join(ROOT, relPath));
    return mod && Object.keys(mod).length ? mod : null;
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND' && e.message.includes(relPath.replace(/\.js$/, ''))) return null;
    throw e;   // a typo in a core file should show, not hide as todo
  }
}

// test(name, todoUnless(mod, 'routing.js'), fn)
const todoUnless = (mod, file) => (mod ? {} : { todo: `type lib/graph/${file}` });

module.exports = { core, todoUnless, ROOT };

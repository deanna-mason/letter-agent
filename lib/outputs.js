// The agent's output files, all append-only under data/out/ (gitignored). Nothing here rewrites a line.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

function makeOutputs({ root = path.join(DATA_DIR, 'out') } = {}) {
  fs.mkdirSync(root, { recursive: true });
  // a file may sit in a subfolder (trials/<id>/decisions.jsonl); the folder is made on first write
  const at = file => path.join(root, file);
  const ready = file => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); return at(file); };
  const readLines = file => (fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8').split('\n').filter(Boolean) : []);
  return {
    root,
    appendLine: (file, line) => fs.appendFileSync(ready(file), line.replace(/\n/g, ' ') + '\n'),
    append: (file, obj) => fs.appendFileSync(ready(file), JSON.stringify(obj) + '\n'),
    readLines,
    readJsonl: file => readLines(file).map(l => JSON.parse(l))
  };
}

module.exports = { makeOutputs };

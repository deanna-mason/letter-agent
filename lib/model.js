// The chat model: Claude through the Claude Code CLI (`claude -p`), run as the logged-in user. It replaced an earlier
// OpenAI-compatible model server. One print-mode turn per call: no session, no
// tools, no settings, JSON out. The prompt goes on stdin (a long letter runs to tens of thousands of characters); the
// system message goes in --system-prompt.
//
// The nodes keep the reply shape they had from the earlier model server ({ content, tool_calls }). claude -p has no tool calling of its
// own here, so bindTools asks for one JSON object and turns it into a tool call: with one tool (or tool_choice) the
// object is that tool's arguments; with several it is { "tool": name, "args": {...} }.
//
// A call that can't be used is tried once more (the earlier client did the same), then counts as the model being down
// (ModelDownError): the command missing, a non-zero exit, a timeout, is_error in the result, or no result line.
// Then nothing is decided for that letter or writer, and three in a row stop the batch (lib/runs.js), as a model-server
// outage did. A reply that is not JSON when a report is due is about that one letter (a refusal, a cut-off reply):
// it comes back as no tool call, and the node retries and then sends the letter to the reviewer. Such replies for
// three different letters in a row mean Claude itself is not working, and that is the model being down too.
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { AIMessage } = require('@langchain/core/messages');
const { z } = require('zod');
const { CLAUDE_COMMAND, CLAUDE_TIMEOUT_MS, claudeModel } = require('./config');
const { ModelDownError } = require('./model-down');

const KILL_GRACE_MS = 5000;
const TRIES = 2;                 // a failed call is tried once more
const GARBLED_IN_A_ROW = 3;      // different letters whose replies were not JSON, in a row, before the model counts as down
// claude -p bills an API key instead of the subscription when one is set, so the child never sees one
const DROP_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP_ENV.includes(k)));

function claudeArgv({ model, system }) {
  return [
    '-p',
    '--model', model,
    '--setting-sources', '',
    '--permission-mode', 'dontAsk',
    '--no-session-persistence',
    '--output-format', 'json',
    '--strict-mcp-config',
    '--tools', '',
    '--allowedTools', '',
    '--disallowedTools', 'WebFetch', 'WebSearch',
    ...(system ? ['--system-prompt', system] : [])
  ];
}

// run(command, argv, input, { timeoutMs }) => { code, stdout, stderr, timedOut }; rejects only when it can't start.
// It runs in the temp folder, so no CLAUDE.md from this repo is picked up.
function spawnRun(command, argv, input, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { stdio: ['pipe', 'pipe', 'pipe'], cwd: os.tmpdir(), env: childEnv() });
    // decoded as a stream, so a character split between two chunks stays whole (a garbled quote would be dropped)
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killer = null;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.stdin.on('error', () => {});   // the child closing stdin early shows up as its exit, not here
    child.on('error', e => { clearTimeout(timer); clearTimeout(killer); reject(e); });
    child.on('close', code => { clearTimeout(timer); clearTimeout(killer); resolve({ code, stdout, stderr, timedOut }); });
    child.stdin.end(input);
  });
}

const textOf = content => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(p => (typeof p === 'string' ? p : p?.text ?? '')).join('') : String(content ?? ''));
const typeOf = m => (typeof m._getType === 'function' ? m._getType() : m.type);
const short = s => String(s).replace(/\s+/g, ' ').trim().slice(0, 200);

// the result object from claude -p's stdout: the whole output, or the last line that is one
function resultOf(stdout) {
  const pick = v => (Array.isArray(v) ? v.find(x => x?.type === 'result') : v?.type === 'result' ? v : null);
  const tryParse = s => { try { return pick(JSON.parse(s)); } catch { return null; } };
  const whole = tryParse(stdout.trim());
  if (whole) return whole;
  for (const line of stdout.split('\n').reverse()) {
    const r = line.trim() && tryParse(line.trim());
    if (r) return r;
  }
  return null;
}

// the object from its first brace to the brace that closes it (braces inside strings don't count)
function firstObject(s) {
  const start = s.indexOf('{');
  if (start < 0) return '';
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return '';
}

// the JSON object in a reply (a ```json fence or a sentence around it is allowed); null if there is none
function jsonIn(text) {
  const s = String(text).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  for (const t of [s, firstObject(s)]) {
    try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch { /* next */ }
  }
  return null;
}

const schemaOf = t => {
  try { return JSON.stringify(z.toJSONSchema(t.schema)); } catch { return '{}'; }
};

function toolInstructions(tools, choice) {
  const only = choice ? tools.filter(t => t.name === choice) : tools;
  if (only.length === 1) {
    const t = only[0];
    return `Answer by calling ${t.name} (${t.description}). Reply with one JSON object and nothing else: the arguments for ${t.name}, matching this JSON schema:\n${schemaOf(t)}`;
  }
  return `Answer by calling exactly one of these tools. Reply with one JSON object and nothing else: {"tool": "<tool name>", "args": {<its arguments>}}.\n`
    + only.map(t => `- ${t.name}: ${t.description}\n  arguments schema: ${schemaOf(t)}`).join('\n');
}

// the conversation so far as one prompt (a tool round is written out, since claude -p has no tool messages here)
function render(messages) {
  const system = [];
  const parts = [];
  for (const m of messages) {
    const type = typeOf(m);
    const text = textOf(m.content);
    if (type === 'system') system.push(text);
    else if (type === 'human') parts.push(text);
    else if (type === 'ai') {
      if (text.trim()) parts.push(`(Your earlier reply: ${text})`);
      for (const c of m.tool_calls || []) parts.push(`(You called ${c.name} with ${JSON.stringify(c.args)}.)`);
    } else if (type === 'tool') parts.push(`(The tool answered: ${text})`);
    else parts.push(text);
  }
  return { system: system.join('\n\n'), body: parts.join('\n\n') };
}

let callIds = 0;

function makeModel({ command = CLAUDE_COMMAND, model, timeoutMs = CLAUDE_TIMEOUT_MS, run = spawnRun } = {}) {
  const modelName = model || claudeModel();
  const down = why => new ModelDownError(`claude -p ${why}`);
  // the letters (by their text, the same for a letter's read, retries and second look) whose replies were not JSON
  // since the last good reply, across every call this model makes
  const garbled = new Set();

  async function once(argv, input) {
    let r;
    try {
      r = await run(command, argv, input, { timeoutMs });
    } catch (e) {
      throw Object.assign(down(`could not start: ${e.message}`), { final: true });
    }
    // a timeout is not tried again: it has already waited the whole time limit
    if (r.timedOut) throw Object.assign(down(`timed out after ${Math.round(timeoutMs / 1000)}s`), { timedOut: true });
    const result = resultOf(r.stdout || '');
    if (r.code !== 0) throw down(`exited with ${r.code}: ${short(r.stderr || result?.result || r.stdout)}`);
    if (!result) throw down(`gave no result line: ${short(r.stdout)}`);
    if (result.is_error) throw down(`says is_error: ${short(result.result ?? result.subtype)}`);
    return String(result.result ?? '');
  }

  async function call(messages, tools = null, choice = null) {
    const { system, body } = render(messages);
    const input = tools ? `${body}\n\n${toolInstructions(tools, choice)}` : body;
    const argv = claudeArgv({ model: modelName, system });
    for (let t = 1; ; t++) {
      try {
        return await once(argv, input);
      } catch (e) {
        if (e.final || e.timedOut || t >= TRIES) throw e;
      }
    }
  }

  const invoke = async messages => new AIMessage({ content: await call(messages), tool_calls: [] });

  function bindTools(tools, { tool_choice: choice } = {}) {
    const offered = choice ? tools.filter(t => t.name === choice) : tools;
    const names = new Set(offered.map(t => t.name));
    return {
      async invoke(messages) {
        const text = await call(messages, tools, choice);
        const letterKey = crypto.createHash('sha256').update(render(messages).body).digest('hex');
        const v = jsonIn(text);
        // plain words: no tool call, and the node decides what follows (a retry, the reviewer, or research_writer's
        // report round); garbled reports for three different letters in a row are the model being down
        if (!v) {
          // (not cleared here: every further letter is down too, until a good reply, so the batch stops)
          if (offered.length === 1 && garbled.add(letterKey).size >= GARBLED_IN_A_ROW) throw down(`gave replies that are not JSON for ${garbled.size} letters in a row: ${short(text)}`);
          return new AIMessage({ content: text, tool_calls: [] });
        }
        garbled.clear();
        let name;
        let args;
        if (offered.length === 1 && !(typeof v.tool === 'string' && v.args && typeof v.args === 'object')) [name, args] = [offered[0].name, v];
        else [name, args] = [v.tool, v.args ?? {}];
        const tool_calls = names.has(name) ? [{ name, args, id: `claude_${++callIds}`, type: 'tool_call' }] : [];
        return new AIMessage({ content: tool_calls.length ? '' : text, tool_calls });
      }
    };
  }

  return { invoke, bindTools, model: modelName };
}

module.exports = { makeModel, claudeArgv, spawnRun };

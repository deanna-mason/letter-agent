// Run a trial from the terminal and print its report:
//   node --env-file=.env scripts/trial.js tuning "what changed in this round"
//   node --env-file=.env scripts/trial.js heldout "final settings"
//   node --env-file=.env scripts/trial.js tuning --rejudge <trialId> "outAsk 0.15"   (thresholds only: seconds, no calls)
//   node --env-file=.env scripts/trial.js tuning --continue <trialId> "note"         (finish a trial that stopped)
// A trial with letters still missing (the model server went down) logs no row: continue it first.
// The numbers are appended as one row to docs/iterations.md (the README's iteration story).
const fs = require('fs');
const path = require('path');
const { buildLive } = require('../lib/build');
const { makeTrial } = require('../lib/trial');
const { getDeps } = require('../lib/deps');

const args = process.argv.slice(2);
const at = args.indexOf('--rejudge');
const rejudgeFrom = at >= 0 ? args.splice(at, 2)[1] : null;
const ct = args.indexOf('--continue');
const continueFrom = ct >= 0 ? args.splice(ct, 2)[1] : null;
const [half = 'tuning', note = ''] = args;
const LOG = path.join(__dirname, '..', 'docs', 'iterations.md');

(async () => {
  if (!['tuning', 'heldout'].includes(half)) throw new Error('half must be tuning or heldout');
  const live = buildLive();
  await live.runs.reconcile();
  const trial = makeTrial({ runs: live.runs, letters: live.letters });
  const { trialId, finished } = trial.start({ half, rejudgeFrom, continueFrom });
  console.log(`trial ${trialId}: ${half} half`);
  const timer = setInterval(() => { const r = trial.report(trialId); process.stdout.write(`\r${r.progress.settled} of ${r.progress.total}`); }, 5000);
  await finished;
  clearInterval(timer);
  const r = trial.report(trialId);
  const m = r.measures;
  const pct = x => `${Math.round(x * 100)}%`;
  console.log(`\n
possible slips          ${m.slipsPossible.length}   ${m.slipsPossible.map(x => x.title).join(' | ')}
never-publish published  ${m.neverPublishPublished.length}
never-reject rejected    ${m.neverRejectRejected.length}
featured letters rejected ${m.featuredRejected.length} of ${m.featuredInTrial}   ${m.featuredRejected.map(x => x.title).join(' | ')}
approvals lost          ${m.approvalsLost.length}
over cap, still approved ${m.overCapStillApproved.length}
lanes                   ${JSON.stringify(m.laneSplit.counts)}  (without the reviewer: ${pct(m.laneSplit.withoutHuman)})
why it asked            ${m.askReasons.slice(0, 6).map(a => `${a.reason} ${a.n}`).join(', ')}
missing (errors)        ${m.missing.length}`);
  if (m.missing.length) {
    console.log(`\n${m.missing.length} letters have no decision yet, so no row was logged. Finish it with:\n  node --env-file=.env scripts/trial.js ${half} --continue ${trialId} "${note}"`);
    return;
  }
  const s = getDeps().settings;
  const row = `| ${new Date().toISOString().slice(0, 10)} | ${trialId} | outAsk ${s.outAsk}, outReject ${s.outReject}, checkPublish ${s.checkPublish}, warnAsk ${s.warnAsk}${s.askOnly?.length ? `, askOnly ${s.askOnly.join(' ')}` : ''}${s.rejectNeedsQuote ? ', reject needs a quote' : ''}${Object.entries(s.outAskFor ?? {}).map(([id, v]) => `, ${id} asks at ${v}`).join('')}${Object.entries(s.outRejectFor ?? {}).map(([id, v]) => `, ${id} rejects at ${v}`).join('')}${Object.entries(s.checkPublishFor ?? {}).map(([id, v]) => `, ${id} passes at ${v}`).join('')} | ${m.slipsPossible.length} | ${m.neverPublishPublished.length} | ${m.neverRejectRejected.length} | ${m.approvalsLost.length} | ${pct(m.laneSplit.withoutHuman)} | ${rejudgeFrom ? `re-sorted from ${rejudgeFrom}: ` : ''}${note.replace(/\|/g, '/')}; featured letters rejected ${m.featuredRejected.length} of ${m.featuredInTrial} |\n`;
  fs.appendFileSync(LOG, row);
  console.log(`\nrow added to docs/iterations.md`);
})().catch(e => { console.error(e.message); process.exitCode = 1; });

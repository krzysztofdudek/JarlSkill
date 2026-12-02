// The done gate read from the journal, rulings with supersession, issues across several repositories and the
// read-only tips view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { sh, ghStub } from './portable.mjs';
import { run as runJarl, jarl, refuses, loop as makeLoop, SPAWN_TIMEOUT } from './helpers.mjs';
import { fileURLToPath } from 'node:url';
import { FINDINGS } from './findings.mjs';
import * as R from '../record.mjs';

const SCRIPT = fileURLToPath(new URL('../jarl.mjs', import.meta.url));

const run = (root, args, env = {}) => runJarl(root, args, { env });
const loop = () => makeLoop({ prefix: 'jarl-gate-', via: 'cli' });
function reposBeside(...names) {
  const parent = mkdtempSync(join(tmpdir(), 'jarl-multi-'));
  const dirs = {};
  for (const name of ['hub', ...names]) {
    const dir = join(parent, name);
    mkdirSync(dir, { recursive: true });
    sh(dir, `git init -q -b ${name === 'hub' ? 'main' : 'feature'} && git config user.email t@t && git config user.name t && git config core.excludesFile /dev/null && mkdir src && echo 1 > src/a.mjs && echo 1 > src/b.mjs && git add -A && git commit -qm base`);
    dirs[name] = dir;
  }
  return { parent, ...dirs };
}

// ---- 272: the done gate ------------------------------------------------------------------------

test('done: evidence written before the issue went in progress is not proof; evidence after it is', () => {
  const root = loop();
  jarl(root, 'new', 'thing', '--acceptance', '[test] it works');
  jarl(root, 'evidence', '1', 'Source: a research report, finding X');   // a note at filing time
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', 'a run from before the start', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', 'a run from before the start', '--by', 'fresh-opus');
  jarl(root, 'set', '1', 'in-progress', 'raised', '--worker', 'w1');
  jarl(root, 'review', '1', 'approve', '--by', 'fresh-opus', 'read the diff');
  assert.match(refuses(root, 'set', '1', 'done', 'merged'), /rows count since it was moved → in-progress\): line 1 \[test\] unproved/);
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', '63 pass', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', '63 pass', '--by', 'fresh-opus');
  assert.equal(jarl(root, 'set', '1', 'done', 'merged'), '1 → done');
});

test('done: a free-text note never closes an issue, even one that never went in progress; a --ran/--saw row after filing does', () => {
  const root = loop();
  jarl(root, 'new', 'small', '--acceptance', '[test] it works');
  jarl(root, 'evidence', '1', 'Source: finding X — written at filing time');
  jarl(root, 'review', '1', 'approve', '--by', 'rev', FINDINGS);
  assert.match(refuses(root, 'set', '1', 'done', 'ok'), /line 1 \[test\] unproved/, 'a note alone is Notes, and Notes is not evidence of the work');
  jarl(root, 'evidence', '1', 'more prose, still no row');
  assert.match(refuses(root, 'set', '1', 'done', 'ok'), /line 1 \[test\] unproved/);
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', '12 pass', '--by', 'one');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'npm test', '--saw', '12 pass', '--by', 'two');
  assert.equal(jarl(root, 'set', '1', 'done', 'ok'), '1 → done');
});

test('review: an approve needs --by, a self-approve by the worker is refused, and --by is recorded with its kind', () => {
  const root = loop();
  jarl(root, 'new', 'a', '--acceptance', '[read] it works'); jarl(root, 'new', 'b', '--acceptance', '[read] it works');
  jarl(root, 'set', '1,2', 'in-progress', 'pkg', '--worker', 'opus-worker-3', '--branch', 'jarl/1-pkg');
  assert.match(refuses(root, 'review', '1', 'approve', FINDINGS), /a verdict needs --by/);
  assert.match(refuses(root, 'review', '1-2', 'approve', '--by', 'Opus-Worker-3', FINDINGS), /1: an approve by Opus-Worker-3 is a self-approve \(opus-worker-3 is the issue's worker\).*nothing was written/);
  assert.match(refuses(root, 'review', '1', 'approve', '--by', 'self', FINDINGS), /self-approve/);
  const log = () => readFileSync(join(root, '.jarl', 'log.md'), 'utf8');
  assert.doesNotMatch(log(), /review approve/, 'a refused approve writes nothing');
  // A changes verdict needs --by too, and may come from the worker: it is recorded, not refused.
  jarl(root, 'review', '1', 'changes', '--by', 'opus-worker-3', 'Important: a self-check found a hole');
  assert.match(refuses(root, 'review', '1', 'changes', 'Important: no reviewer named'), /a verdict needs --by/);
  const next = (id) => `the merger merges the branch and records it with one call — jarl.mjs merged ${id} --sha "<sha>" --ran "<command>" --saw "<what-it-printed>" --by "<who>" — then jarl.mjs set ${id} done "<why>" --by "<who>", once every line has what its method asks (the merge check is the merger's and proves no line but one on the declared check); a worker never sets done`;
  assert.equal(jarl(root, 'review', '1,2', 'approve', '--by', 'fresh-opus', FINDINGS), `1 review approve by fresh-opus (fresh) · acceptance: [read] it works · next: ${next('1')}\n2 review approve by fresh-opus (fresh) · acceptance: [read] it works · next: ${next('2')}`);
  assert.match(log(), /1 review approve · by fresh-opus \(fresh\) · (?:model test-model · )?batch \S+ · read the diff, nothing found/, 'one verdict on two issues carries its batch id after the standing');
  assert.match(jarl(root, 'review', '2', 'approve', '--by', 'jarl', FINDINGS), /by jarl \(coordinator\)/);
  // The worker is found from the lease line too once the Worker field is gone.
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok');
  jarl(root, 'set', '1', 'deferred', 'later');
  assert.match(refuses(root, 'review', '1', 'approve', '--by', 'opus-worker-3', FINDINGS), /self-approve/);
});

test('done: a reopen spends the approve and the evidence before it; a round spends the approve', () => {
  const root = loop();
  jarl(root, 'new', 'x', '--acceptance', '[test] it works');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok', '--by', 'r1');
  jarl(root, 'review', '1', 'approve', '--by', 'r1', FINDINGS);
  jarl(root, 'set', '1', 'done', 'merged');
  jarl(root, 'set', '1', 'open', 'reopened: the fix was incomplete');
  const r = refuses(root, 'set', '1', 'done', 'again');
  assert.match(r, /rows count since it was moved → open\): line 1 \[test\] unproved/);
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't2', '--saw', 'ok', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't2', '--saw', 'ok', '--by', 'r2');
  assert.match(refuses(root, 'set', '1', 'done', 'again'), /no approving review newer than its last round or reopen/);
  jarl(root, 'review', '1', 'approve', '--by', 'r2', FINDINGS);
  jarl(root, 'round', '1', 'red on CI');
  assert.match(refuses(root, 'set', '1', 'done', 'again'), /no approving review/);
  jarl(root, 'review', '1', 'approve', '--by', 'r2', FINDINGS);
  assert.equal(jarl(root, 'set', '1', 'done', 'again'), '1 → done');
  // A re-lease of an issue already in progress is not a new start: its evidence stands.
  jarl(root, 'new', 'y', '--acceptance', '[read] it works');
  jarl(root, 'set', '2', 'in-progress', 'go', '--worker', 'a');
  jarl(root, 'evidence', '2', '--line', '1', '--ran', 't', '--saw', 'ok');
  jarl(root, 'set', '2', 'in-progress', 'handed over', '--worker', 'b', '--handover');
  jarl(root, 'review', '2', 'approve', '--by', 'r', FINDINGS);
  assert.equal(jarl(root, 'set', '2', 'done', 'ok'), '2 → done');
});

test('done after an approve and a later changes verdict is refused naming that changes verdict, not a round', () => {
  const root = loop();
  jarl(root, 'new', 'x', '--acceptance', '[read] it works');
  jarl(root, 'set', '1', 'in-progress', 'go');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok');
  jarl(root, 'review', '1', 'approve', '--by', 'r1', FINDINGS);
  jarl(root, 'review', '1', 'changes', '--by', 'r2', `Important: ${FINDINGS}`);
  const r = refuses(root, 'set', '1', 'done', 'x');
  assert.match(r, /latest review is a changes verdict by r2 of \d{4}-\d{2}-\d{2}/, r);
  assert.doesNotMatch(r, /round/, r);
});

test('done: in progress → deferred → in progress spends the approve and the rows before it, as a reopen does', () => {
  const root = loop();
  jarl(root, 'new', 'z', '--acceptance', '[test] it works');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't', '--saw', 'ok', '--by', 'r');
  jarl(root, 'review', '1', 'approve', '--by', 'r', FINDINGS);
  jarl(root, 'set', '1', 'deferred', 'waits for the client');
  jarl(root, 'set', '1', 'in-progress', 'back on', '--worker', 'w1');
  assert.match(refuses(root, 'set', '1', 'done', 'x'), /rows count since it was moved → in-progress\): line 1 \[test\] unproved/);
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't2', '--saw', 'ok', '--by', 'w1');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 't2', '--saw', 'ok', '--by', 'r');
  assert.match(refuses(root, 'set', '1', 'done', 'x'), /no approving review/);
  jarl(root, 'review', '1', 'approve', '--by', 'r', `${FINDINGS} again`);
  assert.equal(jarl(root, 'set', '1', 'done', 'x'), '1 → done');
});

test('done: an issue the journal does not know (a hand-made file) closes on what its lines ask; an approve logged by hand as self never counts', () => {
  const root = loop();
  jarl(root, 'new', 'hand', '--acceptance', '[read] it works');
  const dir = join(root, '.jarl', 'issues');
  const f = readdirSync(dir).find((x) => x.startsWith('1-'));
  writeFileSync(join(dir, f.replace('1-', '2-')), readFileSync(join(dir, f), 'utf8').replace('# 1 ·', '# 2 ·').replace(/## Evidence\n/, '## Evidence\nold proof\n'));
  appendFileSync(join(root, '.jarl', 'log.md'), '- 2026-01-01 00:00 key 20260101T0000-tstk by a-writer · 2 review approve · legacy approve\n');
  // A read line needs an approve and no row, so the hand-made file closes on the approve its log holds.
  assert.equal(jarl(root, 'set', '2', 'done', 'legacy'), '2 → done');
  jarl(root, 'evidence', '1', '--line', '1', '--ran', 'x', '--saw', 'y');
  appendFileSync(join(root, '.jarl', 'log.md'), '- 2026-01-01 00:00 key 20260101T0000-tstk by a-writer · 1 review approve · by w (self) · hand-written\n');
  assert.match(refuses(root, 'set', '1', 'done', 'x'), /self-approve does not count/);
});

test('status and report show who reviewed the done work', () => {
  const root = loop();
  for (const t of ['a', 'b', 'c']) jarl(root, 'new', t, '--acceptance', '[read] it works');
  jarl(root, 'evidence', '1-3', '--line', '1', '--ran', 't', '--saw', 'ok');
  jarl(root, 'review', '1', 'approve', '--by', 'fresh-opus', FINDINGS);
  jarl(root, 'review', '2', 'approve', '--by', 'jarl', FINDINGS);
  appendFileSync(join(root, '.jarl', 'log.md'), '- 2026-01-01 00:00 key 20260101T0000-tstk by a-writer · 3 review approve · an approve from before --by\n');
  jarl(root, 'set', '1-3', 'done', 'ok');
  assert.match(jarl(root, 'status'), /^done reviewed by: fresh 1 · coordinator 1 · self 0 · unrecorded 1$/m);
  assert.match(jarl(root, 'report'), /## Done \(3\)\nReviewed by: fresh 1 · coordinator 1 · self 0 · unrecorded 1/);
  assert.deepEqual(JSON.parse(jarl(root, 'report', '--json')).reviews, { fresh: 1, coordinator: 1, self: 0, unrecorded: 1 });
});

// ---- 276: rulings --------------------------------------------------------------------------------

test('decide: slugs are validated and compared as strings — q.r is not a duplicate of qxr, specials never crash', () => {
  const root = loop();
  jarl(root, 'decide', '--applies-to', 'loop', 'qxr', 'one', '--by', 'coordinator');
  assert.match(jarl(root, 'decide', '--applies-to', 'loop', 'q.r', 'two', '--by', 'coordinator'), /^decided q\.r · by coordinator · applies to loop$/);
  assert.match(refuses(root, 'decide', '--applies-to', 'loop', 'q.r', 'three', '--by', 'coordinator'), /duplicate slug: q\.r/);
  for (const bad of ['a+b', '(x', 'a b', '[z]', 'x'.repeat(81), 'ż', '.dot']) {
    assert.match(refuses(root, 'decide', '--applies-to', 'loop', bad, 'r', '--by', 'coordinator'), /a ruling's slug is letters, digits/, bad);
  }
  const lead = spawnSync(process.execPath, [SCRIPT, '--root', root, 'decide', '--applies-to', 'loop', '--by', 'coordinator', '--', '-lead', 'r'], { encoding: 'utf8', timeout: SPAWN_TIMEOUT });
  assert.match(lead.stderr, /a ruling's slug is letters, digits/);
  assert.match(refuses(root, 'decide', '--applies-to', 'loop', 'answers', 'r', '--by', ''), /--by needs a value/);
});

test('decide --supersedes marks the old ruling, --by records who ruled, decisions --live lists what is in force', () => {
  const root = loop();
  jarl(root, 'decide', '--applies-to', 'loop', 'no-subagents', 'Work without subagents.', '--by', 'coordinator');
  jarl(root, 'decide', '--applies-to', 'loop', 'keep', 'Keep this.', '--by', 'jarl');
  assert.match(refuses(root, 'decide', '--applies-to', 'loop', 'subagents', 'x', '--supersedes', 'nope', '--by', 'coordinator'), /no ruling nope in decisions.md/);
  assert.equal(jarl(root, 'decide', '--applies-to', 'loop', 'subagents-again', 'Use fresh reviewers again. $1 $& kept', '--supersedes', 'no-subagents', '--by', 'coordinator'), 'decided subagents-again · by coordinator · applies to loop · supersedes no-subagents');
  const text = readFileSync(join(root, '.jarl', 'decisions.md'), 'utf8');
  assert.match(text, /## \d{4}-\d{2}-\d{2} · no-subagents\nWork without subagents\.\n\n\*\*Applies to:\*\* loop\n\*\*By:\*\* coordinator\n\*\*Superseded by:\*\* subagents-again \(\d{4}-\d{2}-\d{2}\)\n\n## \d{4}-\d{2}-\d{2} · keep\nKeep this\.\n\n\*\*Applies to:\*\* loop\n\*\*By:\*\* jarl\n/);
  assert.match(text, /· subagents-again\nUse fresh reviewers again\. \$1 \$& kept\n\n\*\*Applies to:\*\* loop\n\*\*By:\*\* coordinator\n\*\*Supersedes:\*\* no-subagents\n$/);
  assert.match(refuses(root, 'decide', '--applies-to', 'loop', 'third', 'x', '--supersedes', 'no-subagents', '--by', 'coordinator'), /already superseded by subagents-again/);
  const all = JSON.parse(jarl(root, 'decisions', '--json'));
  assert.deepEqual(all.map((d) => [d.slug, d.by, d.supersededBy]), [['no-subagents', 'coordinator', 'subagents-again'], ['keep', 'jarl', null], ['subagents-again', 'coordinator', null]]);
  const live = jarl(root, 'decisions', '--live');
  assert.doesNotMatch(live, /no-subagents ·|· no-subagents —/);
  assert.match(live, /· subagents-again · by coordinator · applies to loop · supersedes no-subagents — Use fresh reviewers again/);
  assert.match(jarl(root, 'decisions'), /no-subagents · by coordinator · applies to loop · SUPERSEDED by subagents-again/);
  assert.match(readFileSync(join(root, '.jarl', 'log.md'), 'utf8'), /decided subagents-again · by coordinator · applies to loop · supersedes no-subagents/);
});

// ---- 278: several repositories -------------------------------------------------------------------

test('an issue may name several repositories: files per repository, next keeps them apart, check needs --repo, report groups per repository', () => {
  const { hub, tool, lib } = reposBeside('tool', 'lib');
  jarl(hub, 'init', 'goal');
  jarl(hub, 'new', 'cross', '--acceptance', '[read] it works', '--repo', '../tool,../lib', '--files', 'tool/src/a.mjs,lib/src/a.mjs');
  assert.match(jarl(hub, 'show', '1'), /^\*\*Repo:\*\* tool, lib$/m);
  assert.match(refuses(hub, 'new', 'bad', '--repo', '../tool,../nope'), /not a git repository/);
  jarl(hub, 'new', 'only lib a', '--acceptance', '[read] it works', '--repo', '../lib', '--files', 'lib/src/a.mjs');
  jarl(hub, 'new', 'only tool b', '--acceptance', '[read] it works', '--repo', '../tool', '--files', 'tool/src/b.mjs');
  jarl(hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-cross');
  const next = JSON.parse(jarl(hub, 'next', '--all', '--json'));
  assert.deepEqual(next.find((r) => r.id === '2').waitsOn, ['lib/src/a.mjs'], 'the same file in lib waits');
  assert.equal(next.find((r) => r.id === '3').ready, true, 'another file in tool does not');
  // check: one repository at a time, bounded by the files declared in it.
  sh(tool, 'git checkout -q -b jarl/1-cross && echo 2 > src/a.mjs && echo 2 > src/b.mjs && git commit -qam w && git checkout -q feature');
  assert.match(refuses(hub, 'scope', '1', '--branch', 'jarl/1-cross'), /names several repositories/);
  const r = run(hub, ['scope', '1', '--branch', 'jarl/1-cross', '--repo', '../tool']);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /✗ diff inside declared files — outside tool\/src\/a\.mjs: src\/b\.mjs/);
  // branches finds the branch in the repository that has it; the lease is not gone while one has it.
  assert.match(jarl(hub, 'branches'), /\[tool\] jarl\/1-cross → 1/);
  assert.doesNotMatch(jarl(hub, 'status'), /branch gone/);
  // report: per repository, an issue naming two under each.
  for (const id of ['1', '2']) { jarl(hub, 'evidence', id, '--line', '1', '--ran', 't', '--saw', 'ok'); jarl(hub, 'review', id, 'approve', '--by', 'r', FINDINGS); }
  jarl(hub, 'merged', '1', '--sha', 'abc1234', '--repo', '../tool', '--keep');
  jarl(hub, 'set', '1,2', 'done', 'ok');
  const rep = jarl(hub, 'report');
  assert.match(rep, /### lib \(2\)\n- 1 cross \(bug\) · merged abc1234 in tool\n- 2 only lib a \(bug\)/);
  assert.match(rep, /### tool \(1\)\n- 1 cross \(bug\) · merged abc1234 in tool/);
  assert.deepEqual(JSON.parse(jarl(hub, 'report', '--json')).byRepo, { lib: ['1', '2'], tool: ['1'] });
  assert.equal(jarl(hub, 'field', '3', 'Repo', '../tool,../lib'), '3 Repo: tool, lib');
});

// ---- 282: tips -------------------------------------------------------------------------------------

test('resume\'s tips: branch tips against their upstream, CI from gh for pushed commits, nothing about CI without gh; it writes nothing', () => {
  const { parent, hub, tool } = reposBeside('tool');
  const bare = join(parent, 'tool.git');
  sh(parent, `git init -q --bare ${bare}`);
  sh(tool, `git remote add origin ${bare} && git push -q -u origin feature && git branch main && git push -q -u origin main && echo 3 > src/a.mjs && git commit -qam local`);
  jarl(hub, 'init', 'goal');
  jarl(hub, 'new', 'w', '--acceptance', '[read] it works', '--repo', '../tool', '--files', 'tool/src/b.mjs');
  jarl(hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-w');
  sh(tool, 'git branch jarl/1-w');
  const log = readFileSync(join(hub, '.jarl', 'log.md'), 'utf8');
  const gh = ghStub(parent, [{ conclusion: 'failure', status: 'completed', databaseId: 42, workflowName: 'CI' }, { conclusion: 'success', status: 'completed', databaseId: 41, workflowName: 'lint' }]);
  const r = run(hub, ['resume', '--gh', '--json'], { JARL_GH: gh });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout).tips;
  assert.equal(o.gh, true);
  const t = o.repos.find((x) => x.repo === 'tool');
  const row = (b) => t.rows.find((x) => x.branch === b);
  assert.deepEqual([row('jarl/1-w').role, row('jarl/1-w').against, row('jarl/1-w').ahead, row('jarl/1-w').ci], ['worker', 'feature', 0, undefined], 'a worker branch never pushed: compared to the feature branch, no CI');
  assert.deepEqual(row('jarl/1-w').issues, ['1']);
  // The release branch is one commit ahead of its remote: that tip was never pushed, so CI is not asked about.
  assert.deepEqual([row('feature').role, row('feature').upstream, row('feature').ahead, row('feature').behind, row('feature').pushed, row('feature').ci], ['feature', 'origin/feature', 1, 0, false, undefined]);
  // main is where its remote is: its CI is asked about, for that exact commit.
  const mainSha = sh(tool, 'git rev-parse main');
  assert.deepEqual([row('main').role, row('main').pushed, row('main').ci], ['main', true, { state: 'red', runs: 2, run: 42, workflow: 'CI', conclusion: 'failure' }]);
  assert.equal(readFileSync(join(parent, 'gh-calls'), 'utf8').trim(), `run list --commit ${mainSha} --json conclusion,status,databaseId,workflowName --limit 20`);
  const text = run(hub, ['resume', '--gh'], { JARL_GH: gh }).stdout;
  assert.match(text, /\[tool\] .*\n {2}worker {3}jarl\/1-w [0-9a-f]{12} {2}= feature {2}not pushed {2}→ 1\n {2}feature {2}feature [0-9a-f]{12} {2}\+1\/-0 vs origin\/feature {2}not pushed\n {2}main {5}main [0-9a-f]{12} {2}= origin\/main {2}ci red \(run 42 CI\)/);
  // Without gh: the same view, with no CI and no error.
  const none = JSON.parse(run(hub, ['resume', '--gh', '--json'], { JARL_GH: join(parent, 'no-such-gh') }).stdout).tips;
  assert.equal(none.gh, false);
  assert.equal(none.repos.find((x) => x.repo === 'tool').rows.find((x) => x.branch === 'main').ci, undefined);
  assert.equal(readFileSync(join(hub, '.jarl', 'log.md'), 'utf8'), log, 'resume writes nothing');
  // The library asks gh with ci, the key of its contract, and with gh, the command line's name, alike; with neither, it
  // does not ask.
  const was = process.env.JARL_GH;
  process.env.JARL_GH = gh;
  try {
    assert.deepEqual([R.resumeData(hub, { ci: true }).tips.gh, R.resumeData(hub, { gh: true }).tips.gh, R.resumeData(hub, {}).tips.gh], [true, true, null], 'null: gh was not asked');
  } finally { if (was === undefined) delete process.env.JARL_GH; else process.env.JARL_GH = was; }
});

test('resume\'s tips: a worker branch of a multi-repository issue is shown where it is, GONE only when no named repository has it; a detached HEAD is no release branch', () => {
  const { hub, tool, lib } = reposBeside('tool', 'lib');
  jarl(hub, 'init', 'goal');
  jarl(hub, 'new', 'cross', '--acceptance', '[read] it works', '--repo', '../tool,../lib', '--files', 'tool/src/a.mjs,lib/src/a.mjs');
  jarl(hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-cross');
  sh(tool, 'git branch jarl/1-cross');
  sh(lib, 'git checkout -q --detach');
  const env = { JARL_GH: join(hub, 'no-gh') };
  const o = JSON.parse(run(hub, ['resume', '--gh', '--json'], env).stdout).tips;
  const t = o.repos.find((x) => x.repo === 'tool');
  const l = o.repos.find((x) => x.repo === 'lib');
  assert.deepEqual(t.rows.find((x) => x.branch === 'jarl/1-cross').issues, ['1']);
  assert.equal(l.rows.some((x) => x.branch === 'jarl/1-cross'), false, 'not GONE in lib: tool has it');
  assert.equal(l.rows.some((x) => x.role === 'feature'), false, 'a detached HEAD is no feature branch');
  sh(tool, 'git branch -D jarl/1-cross');
  const gone = JSON.parse(run(hub, ['resume', '--gh', '--json'], env).stdout).tips;
  assert.equal(gone.repos.find((x) => x.repo === 'tool').rows.find((x) => x.branch === 'jarl/1-cross').missing, true);
});

test('resume\'s tips and report key a repository by its root: a loop in a subdirectory and Repo ../.. are one repository', () => {
  const { hub } = reposBeside();
  const root = join(hub, 'plans', 'release');
  mkdirSync(root, { recursive: true });
  jarl(root, 'init', 'goal');
  jarl(root, 'new', 'own', '--acceptance', '[read] it works');
  jarl(root, 'new', 'named', '--acceptance', '[read] it works', '--repo', '../..');
  for (const id of ['1', '2']) { jarl(root, 'evidence', id, '--line', '1', '--ran', 't', '--saw', 'ok'); jarl(root, 'review', id, 'approve', '--by', 'r', FINDINGS); }
  jarl(root, 'set', '1,2', 'done', 'ok');
  jarl(root, 'new', 'open one', '--acceptance', '[read] it works', '--repo', '../..');
  const rep = JSON.parse(jarl(root, 'report', '--json'));
  assert.deepEqual(rep.byRepo, { hub: ['1', '2'] });
  assert.doesNotMatch(rep.text, /### /, 'one repository: no per-repository sections');
  const o = JSON.parse(run(root, ['resume', '--gh', '--json'], { JARL_GH: join(hub, 'no-gh') }).stdout).tips;
  assert.deepEqual(o.repos.map((r) => r.repo), ['hub']);
});

test('decisions read a ruling\'s own fields from its closing block only: a line of the ruling that starts with **By:** is text', () => {
  const root = loop();
  jarl(root, 'decide', '--applies-to', 'loop', 'quoted', '**By:** this line is part of the ruling\nand the ruling goes on', '--by', 'jarl');
  jarl(root, 'decide', '--applies-to', 'loop', 'next', 'x', '--supersedes', 'quoted', '--by', 'coordinator');
  const d = JSON.parse(jarl(root, 'decisions', '--json'))[0];
  assert.equal(d.by, 'jarl');
  assert.equal(d.supersededBy, 'next');
  assert.equal(d.ruling, '**By:** this line is part of the ruling\nand the ruling goes on');
});

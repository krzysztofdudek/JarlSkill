// resume: the state a session picks the loop up from, assembled live; handoff writes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, cpSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { sh, ghStub } from './portable.mjs';
import { fileURLToPath } from 'node:url';
import { FINDINGS } from './findings.mjs';
import { run as runJarl, jarl } from './helpers.mjs';

const SCRIPT = fileURLToPath(new URL('../jarl.mjs', import.meta.url));

const run = (root, args, env = {}) => runJarl(root, args, { env });
// Every file under .jarl/ with its contents: a read-only command leaves this exactly as it was.
function snapshot(root) {
  const out = {};
  const walk = (dir, rel) => { for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p, `${rel}${f}/`); else out[`${rel}${f}`] = readFileSync(p, 'utf8'); } };
  walk(join(root, '.jarl'), '');
  return out;
}

// A hub holding a committed loop and a tool repository beside it with a remote, so every section has something in it.
function world() {
  const parent = mkdtempSync(join(tmpdir(), 'jarl-resume-'));
  const hub = join(parent, 'hub');
  const tool = join(parent, 'tool');
  for (const [dir, branch] of [[hub, 'main'], [tool, 'release']]) {
    mkdirSync(dir);
    sh(dir, `git init -q -b ${branch} && git config user.email t@t && git config user.name t && git config core.excludesFile /dev/null && mkdir src && echo 1 > src/a.mjs && echo 1 > src/b.mjs && echo 1 > src/c.mjs && git add -A && git commit -qm base`);
  }
  sh(parent, 'git init -q --bare tool.git');
  sh(tool, `git remote add origin ${join(parent, 'tool.git')} && git push -q -u origin release && git branch main && git push -q -u origin main`);
  jarl(hub, 'init', 'ship the export command', '--committed');
  sh(hub, 'git add -A && git commit -qm loop');
  return { parent, hub, tool };
}

test('resume assembles every section live from the loop and the repositories its issues name, and writes nothing', () => {
  const { parent, hub, tool } = world();
  // Rulings: one in force, one superseded (left out).
  jarl(hub, 'decide', '--applies-to', 'loop', 'old-way', 'do it the old way', '--by', 'coordinator');
  jarl(hub, 'decide', '--applies-to', 'loop', 'new-way', 'do it the new way\nwith a second line', '--supersedes', 'old-way', '--by', 'coordinator');
  // In flight with a lease, in the tool repository, with a worker branch one commit ahead.
  jarl(hub, 'new', 'in flight one', '--repo', '../tool', '--files', 'tool/src/a.mjs', '--acceptance', '[read] works');
  jarl(hub, 'set', '1', 'in-progress', 'raised', '--branch', 'jarl/1-one', '--worker', 'w1');
  sh(tool, 'git checkout -q -b jarl/1-one && echo 2 > src/a.mjs && git commit -qam one && git checkout -q release');
  // Waiting on After, ready ones, a question, a ratify item.
  jarl(hub, 'new', 'waits for one', '--acceptance', '[read] it works', '--after', '1');
  jarl(hub, 'new', 'ready two', '--prio', '1', '--acceptance', '[read] x');
  jarl(hub, 'new', 'ready three');
  jarl(hub, 'ask', 'which flag name?', '--issue', '3');
  jarl(hub, 'ask', 'kept the old default under the mandate', '--kind', 'ratify', '--issue', '1');
  // An approved branch waiting for the merger.
  jarl(hub, 'new', 'queued five', '--acceptance', '[read] it works', '--repo', '../tool', '--files', 'tool/src/b.mjs');
  jarl(hub, 'set', '5', 'in-progress', 'raised', '--branch', 'jarl/5-five', '--worker', 'w5');
  sh(tool, 'git checkout -q -b jarl/5-five && echo 2 > src/b.mjs && git commit -qam five && git checkout -q release');
  jarl(hub, 'review', '5', 'approve', '--by', 'rev', FINDINGS);
  // Merged with CI pending, and one with CI red.
  jarl(hub, 'new', 'merged six', '--repo', '../tool');
  jarl(hub, 'merged', '6', '--sha', sh(tool, 'git rev-parse --short release'), '--ci', 'pending', '--repo', '../tool');
  jarl(hub, 'new', 'merged seven', '--repo', '../tool');
  jarl(hub, 'merged', '7', '--sha', sh(tool, 'git rev-parse --short release'), '--ci', 'red', '--repo', '../tool');

  const before = snapshot(hub);
  const r = run(hub, ['resume'], { JARL_GH: ghStub(parent) });
  assert.equal(r.status, 0, r.stderr);
  const t = r.stdout;
  assert.match(t, /^# Resume · ship the export command\nopened \S+ \S+ · last activity \S+ \S+\nopen 4 · in flight 2 · waiting 1 · done 0 · dropped 0 · deferred 0 · questions 1 · to ratify 1 · merged, CI pending 1 · CI red 1\n/);
  assert.match(t, /\n1 ruling\(s\) in force: jarl\.mjs decisions --live; resume reads as the jarl, resume --as <who> as whoever asks\n\n## Rules for the jarl \(4\)\n- new-way · loop · by coordinator — do it the new way\n  with a second line\n- jarl:coordinator-escalates · role coordinator · references\/jarl\.md — /);
  assert.doesNotMatch(t, /old-way ·/, 'a superseded ruling is not in force');
  assert.match(t, /## In flight \(2\)\n- 1 in flight one · branch jarl\/1-one · worker w1 · model test-model · since \S+ \S+\n {2}→ at work: no row is owed for read lines[^\n]*\n- 5 queued five · branch jarl\/5-five · worker w5 · model test-model · since \S+ \S+\n {2}→ approved and queued[^\n]*\n/);
  assert.match(t, /## Waiting — After not settled \(1\)\n- 2 waits for one \(after 1\)\n/);
  assert.match(t, /## Questions to the owner \(1\)\n- a-1 \(stuck\) issue 3 · which flag name\?\n/);
  assert.match(t, /## To ratify \(1\)\n- a-2 \(issue 1\) · kept the old default under the mandate\n/);
  assert.match(t, /## Held — files in flight \(1\)\n- 3  P1  ready two \(open question a-1\)\n/, 'an open stuck question holds its issue back');
  assert.match(t, /## Next ready \(3 of 3\)\n- 4  P2  ready three  \(no acceptance yet\)\n- 6  P2  merged six  \(no acceptance yet\)\n- 7  P2  merged seven  \(no acceptance yet\)\n/);
  assert.match(t, /## Merge queue\n\[tool\] into release\n  1\. jarl\/5-five → 5  \+1  approved \S+ \S+ by rev  batch 1\n/);
  assert.match(t, /## Merged, CI pending or red \(2\)\n- 6 [0-9a-f]+ in tool · CI pending\n- 7 [0-9a-f]+ in tool · CI red\n/);
  assert.match(t, /## Tips \(CI not asked — --gh asks gh\)\n/);
  assert.match(t, /^\[tool\] .*\n {2}worker {3}jarl\/1-one [0-9a-f]{12} {2}\+1\/-0 vs release {2}not pushed {2}→ 1\n {2}worker {3}jarl\/5-five [0-9a-f]{12} {2}\+1\/-0 vs release {2}not pushed {2}→ 5\n {2}feature {2}release [0-9a-f]{12} {2}= origin\/release\n {2}main {5}main [0-9a-f]{12} {2}= origin\/main$/m);
  assert.match(t, /## Loop files not committed \(\d+\) — commit \.jarl\/\n- \.jarl\/asks\.md\n/);
  assert.match(t, /## Last 15 log line\(s\)\n(- \S+ \S+(?: key \S+)? by [^·]+ · .*\n){14}- \S+ \S+(?: key \S+)? by [^·]+ · 7 merged /);
  assert.equal(existsSync(join(parent, 'gh-calls')), false, 'no --gh: gh is never run');
  assert.deepEqual(snapshot(hub), before, 'resume writes nothing: no log line, no lock, no file');

  // --log and --ready narrow the two long sections; --gh asks gh for the pushed tips only.
  const narrow = run(hub, ['resume', '--log', '2', '--ready', '1', '--gh'], { JARL_GH: ghStub(parent) }).stdout;
  assert.match(narrow, /## Next ready \(1 of 3\)\n- 4  P2  ready three  \(no acceptance yet\)\n\n/);
  assert.match(narrow, /## Last 2 log line\(s\)\n- \S+ \S+(?: key \S+)? by [^·]+ · filed 7 · merged seven\n- \S+ \S+(?: key \S+)? by [^·]+ · 7 merged \S+ in tool · CI red$/);
  assert.match(narrow, /## Tips\n/);
  assert.match(narrow, / {2}feature {2}release [0-9a-f]{12} {2}= origin\/release {2}ci green \(run 7 CI\)/);
  assert.equal(readFileSync(join(parent, 'gh-calls'), 'utf8').trim().split('\n').length, 2, 'gh asked about the two pushed tips, release and main');
  assert.match(run(hub, ['resume', '--log', 'x']).stderr, /--log takes a whole number/);

  // JSON: the same sections as data.
  const o = JSON.parse(run(hub, ['resume', '--json'], { JARL_GH: ghStub(parent) }).stdout);
  assert.deepEqual(Object.keys(o), ['goal', 'opened', 'lastActivity', 'archived', 'status', 'rulings', 'unsettled', 'rules', 'inFlight', 'waiting', 'questions', 'escalations', 'proposed', 'ratify', 'held', 'kept', 'next', 'readyTotal', 'queue', 'merged', 'tips', 'uncommitted', 'log', 'legacyHandoff']);
  assert.deepEqual(o.inFlight[0], { id: '1', title: 'in flight one', branch: 'jarl/1-one', worker: 'w1', model: 'test-model', since: o.inFlight[0].since, stale: [], mark: 'no-rows', next: 'at work: no row is owed for read lines, and a fresh examiner is raised when it reports' });
  assert.deepEqual(o.merged.map((m) => [m.id, m.ci]), [['6', 'pending'], ['7', 'red']]);
  assert.equal(o.tips.ci, false);
  assert.equal(o.legacyHandoff, null);

  // The sections sum to the counts line. An issue in progress that waits on After is under Waiting, not In flight;
  // an open one whose file is taken by work in flight is Held, naming who holds it. In text and in JSON.
  jarl(hub, 'new', 'eight', '--acceptance', '[read] it works');
  jarl(hub, 'field', '5', 'After', '8');
  jarl(hub, 'new', 'held nine', '--acceptance', '[read] it works', '--repo', '../tool', '--files', 'tool/src/a.mjs');
  const w = jarl(hub, 'resume');
  const st = JSON.parse(jarl(hub, 'status', '--json'));
  assert.deepEqual([st.ready, st.inFlight, st.waiting], [6, 1, 2]);
  assert.match(w, /\nopen 6 · in flight 1 · waiting 2 · /);
  assert.match(w, /## In flight \(1\)\n- 1 in flight one · branch jarl\/1-one · worker w1 · model test-model · since \S+ \S+\n {2}→ at work: no row is owed for read lines[^\n]*\n\n/);
  assert.match(w, /## Waiting — After not settled \(2\)\n- 2 waits for one \(after 1\)\n- 5 queued five \(after 8\) · in progress · branch jarl\/5-five · worker w5 · model test-model · since \S+ \S+\n/);
  assert.match(w, /## Held — files in flight \(2\)\n- 3  P1  ready two \(open question a-1\)\n- 9  P2  held nine \(tool\/src\/a\.mjs held by 1\)\n/);
  assert.match(w, /## Next ready \(4 of 4\)\n/);
  const wo = JSON.parse(jarl(hub, 'resume', '--json'));
  assert.deepEqual([wo.inFlight.length, wo.waiting.length, wo.held.length + wo.readyTotal], [wo.status.inFlight, wo.status.waiting, wo.status.ready]);
  assert.deepEqual(wo.waiting.map((x) => [x.id, x.status]), [['2', 'open'], ['5', 'in-progress']]);
  assert.deepEqual(wo.held, [{ id: '3', title: 'ready two', priority: '1', files: [], heldBy: [], questions: ['1'] }, { id: '9', title: 'held nine', priority: '2', files: ['tool/src/a.mjs'], heldBy: ['1'] }]);

  // A lease that went wrong is flagged in place, in flight or waiting.
  sh(tool, 'git branch -D jarl/1-one jarl/5-five');
  const gone = jarl(hub, 'resume');
  assert.match(gone, /- 1 in flight one · branch jarl\/1-one · worker w1 · model test-model · since \S+ \S+ · STALE: branch gone: jarl\/1-one\n/);
  assert.match(gone, /- 5 queued five \(after 8\) · in progress · branch jarl\/5-five · worker w5 · model test-model · since \S+ \S+ · STALE: branch gone: jarl\/5-five\n/);

  // --log 0 leaves the log out.
  assert.doesNotMatch(jarl(hub, 'resume', '--log', '0'), /log line|empty log/);
  assert.equal(JSON.parse(jarl(hub, 'resume', '--log', '0', '--json')).log, null);
});

test('resume in a git repository with no worker branches: Tips shows the feature branch and main, nothing else', () => {
  const { hub } = world();
  jarl(hub, 'new', 'one', '--acceptance', '[read] it works');
  const t = jarl(hub, 'resume');
  assert.match(t, /## Tips \(CI not asked — --gh asks gh\)\n\[hub\] \S+\n {2}feature {2}main [0-9a-f]{12} {2}\(no upstream\) {2}not pushed\n\n## /);
  assert.doesNotMatch(t, /^ {2}worker /m);
});

test('an answered question is listed by its answer and then its question in decisions, and resume counts it among the rulings in force', () => {
  const { hub } = world();
  jarl(hub, 'ask', 'Should the fixes ship in 6.1.1?');
  jarl(hub, 'answer', 'a-1', 'Yes, blocking right away', '--by', 'owner');
  jarl(hub, 'ask', 'Which way for the flag?', '--option', 'Keep: the flag stays', '--option', 'Drop: the flag goes');
  jarl(hub, 'answer', 'a-2', '--option', 'Keep', '--by', 'owner');
  jarl(hub, 'ask', 'Which order for the rest?');
  jarl(hub, 'answer', 'a-3', 'The owner chose the blocking option for every fix of the field report. '.repeat(3), '--by', 'owner');
  assert.match(jarl(hub, 'resume'), /\n3 ruling\(s\) in force: jarl\.mjs decisions --live;/);
  const d = jarl(hub, 'decisions', '--live');
  assert.match(d, / · ask-1 · by owner — \*\*Answer:\*\* Yes, blocking right away · \*\*Question:\*\* Should the fixes ship in 6\.1\.1\?$/m);
  assert.match(d, / · ask-2 · by owner — \*\*Chose:\*\* Keep · \*\*Question:\*\* Which way for the flag\?$/m);
  assert.match(d, / · ask-3 · by owner — \*\*Answer:\*\* The owner chose the blocking option[^\n]* · \*\*Question:\*\* Which order for the rest\?$/m);
});

test('commands run in one process read git afresh each time: a branch made between two of them is seen', async () => {
  const { dispatch } = await import(new URL('../jarl.mjs', import.meta.url).href);
  const { hub, tool } = world();
  jarl(hub, 'new', 'one', '--acceptance', '[read] it works', '--repo', '../tool');
  jarl(hub, 'set', '1', 'in-progress', 'raised', '--branch', 'jarl/1-one', '--worker', 'w1');
  const lease = () => dispatch(hub, 'resume', [], {}).out.inFlight[0].stale;
  assert.deepEqual(lease(), ['branch gone: jarl/1-one']);
  sh(tool, 'git branch jarl/1-one');
  assert.deepEqual(lease(), [], 'the branch made after the first call is seen by the second');
  const tips = () => dispatch(hub, 'resume', [], { gh: true }).out.tips.repos.find((r) => r.repo === 'tool').rows.map((x) => x.branch);
  assert.deepEqual(tips(), ['jarl/1-one', 'release', 'main']);
  // A repository that was not one yet, then is: the refusal is not remembered.
  const later = join(hub, '..', 'later');
  mkdirSync(later);
  assert.throws(() => dispatch(hub, 'scope', ['1'], { branch: 'x', repo: '../later' }), /not a git repository/);
  sh(later, 'git init -q -b main && git config user.email t@t && git config user.name t && echo 1 > f && git add -A && git commit -qm base');
  assert.doesNotThrow(() => dispatch(hub, 'branches', [], { repo: '../later' }));
});

test('handoff takes its flags, writes nothing, says so and exits 0; handoff read is resume plus the handoff file as history', () => {
  const { hub } = world();
  jarl(hub, 'new', 'one', '--acceptance', '[read] it works');
  const before = snapshot(hub);
  const r = run(hub, ['handoff', 'write', '--summary', 'the plan', '--next', 'raise one']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^handoff writes nothing\. The state a session resumes from is assembled live — run resume\./);
  assert.deepEqual(snapshot(hub), before, 'no handoff.md, no log line');
  assert.equal(existsSync(join(hub, '.jarl', 'handoff.md')), false);
  assert.deepEqual(JSON.parse(jarl(hub, 'handoff', 'write', '--json')), { retired: true, wrote: null, note: r.stdout });
  // With no file kept, read is resume itself.
  const resumed = jarl(hub, 'resume');
  assert.equal(jarl(hub, 'handoff', 'read'), resumed);
  assert.equal(jarl(hub, 'handoff'), resumed, 'a bare handoff reads');
  assert.match(run(hub, ['handoff', 'rewrite']).stderr, /handoff takes read or write/);
  // status carries no handoff age in its text.
  writeFileSync(join(hub, '.jarl', 'handoff.md'), '# Handoff\n\n**At:** 2026-01-01 00:00 · **Head:** main@abc1234\n\n## Summary\nthe old plan\n\n## Next\n- raise one\n');
  assert.doesNotMatch(jarl(hub, 'status'), /handoff/);
  const h = jarl(hub, 'handoff', 'read');
  assert.ok(h.startsWith(jarl(hub, 'resume')), 'read starts with exactly what resume prints');
  assert.match(h, /\n\n## Earlier handoff — history, written 2026-01-01 00:00, \d+d ago; not the current state\n\*\*At:\*\* 2026-01-01 00:00 · \*\*Head:\*\* main@abc1234\n\n### Summary\nthe old plan\n\n### Next\n- raise one$/);
  const js = JSON.parse(jarl(hub, 'handoff', 'read', '--json'));
  assert.match(js.history, /the old plan/);
  assert.equal(js.legacyHandoff.at, '2026-01-01 00:00');
});

// A loop of `count` issues in the shape of a real one (a share done, open, in flight), all naming the tool repository,
// with a log of seven lines per issue. Returns the hub, the number in flight and the tool repository.
function bigLoop(count) {
  const { hub, tool } = world();
  const dir = join(hub, '.jarl', 'issues');
  const statuses = ['done', 'done', 'done', 'open', 'in-progress'];
  let inFlight = 0;
  for (let n = 1; n <= count; n += 1) {
    const id = String(n);
    const status = statuses[n % statuses.length];
    if (status === 'in-progress') inFlight += 1;
    const lease = status === 'in-progress' ? `**Branch:** jarl/${id}-x\n**Worker:** w\n**Since:** 2026-09-27 06:00\n` : '';
    const merged = status === 'done' ? `**Merged:** abc1234 in ../tool\n**CI:** green\n` : '';
    writeFileSync(join(dir, `${id}-issue-${id}.md`), `# ${id} · issue ${id}\n\n**Status:** ${status}\n**Kind:** bug\n**Priority:** 2\n**Tier:** standard\n**Tags:** \n**Files:** tool/src/f${id}.mjs\n**Repo:** ../tool\n${lease}${merged}**Found by:** jarl\n**Where:**\n\n## What\n\n\n## Why\n\n\n## Acceptance\n- works\n\n## Evidence\n\n`);
  }
  const lines = [];
  for (let n = 0; n < count * 7; n += 1) lines.push(`- 2026-09-27 06:00 key 20260101T0000-tstk by a-writer · ${String((n % count) + 1).padStart(3, '0')} evidence · note ${n}`);
  writeFileSync(join(hub, '.jarl', 'log.md'), `# Log\n\n${lines.join('\n')}\n`);
  sh(tool, 'for n in 5 010 015; do git branch jarl/$n-x; done');
  return { hub, tool, inFlight };
}

// What resume costs on a large loop is judged against measurements of the same run, never against a fixed number of
// seconds or the speed of a machine's git: the git processes it starts are counted (the same on a quiet machine and a
// busy one, and the count is the whole of its git cost), and its time is set against its own time on a loop a quarter
// the size and against a calibration of bare git starts and a plain read of the loop's files, which runs none of Jarl's
// code (load slows all of them). A git process per issue, a pass over every issue for each issue, or a slowdown of code
// that other commands share too, fails; a busy machine does not.
test('resume stays fast on a loop of hundreds of issues naming another repository and a long log', async () => {
  const { dispatch } = await import(new URL('../jarl.mjs', import.meta.url).href);
  const large = bigLoop(425);
  const small = bigLoop(106);
  const r = run(large.hub, ['resume']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /## In flight \(85\)/);
  assert.match(r.stdout, /## Last 15 log line\(s\)/);

  // git processes: GIT_TRACE adds one line for each git process that runs, in this process and its children.
  const trace = join(large.hub, '..', 'git-trace');
  const processes = (hub) => {
    writeFileSync(trace, '');
    process.env.GIT_TRACE = trace;
    try { dispatch(hub, 'resume', [], {}); } finally { delete process.env.GIT_TRACE; }
    return readFileSync(trace, 'utf8').split('\n').filter((l) => /\btrace: (built-in|exec): /.test(l)).length;
  };
  // Resume starts one git process for each issue in flight and a fixed few besides, so the large loop may start that
  // many more than the small one, and three spare.
  const fewer = processes(small.hub);
  const used = processes(large.hub);
  const allowed = large.inFlight - small.inFlight + 3;
  assert.ok(used - fewer <= allowed, `resume started ${used} git processes on the large loop and ${fewer} on the small one; ${large.inFlight - small.inFlight} more issues in flight allow ${allowed} more`);

  // time, against clocks measured in this run from work that does not run Jarl's code, so code that resume and every other
  // command share cannot slow the clock with it: the calibration is what resume has to do at the least, with plain node and
  // bare git: one git process for each that resume started, and a read and a pattern scan of every issue file and of the
  // log of the large loop. The calibration, resume on the large loop and resume on a loop a quarter the size are timed in
  // turn, five rounds, and the least of each kept, so a busy machine slows all of them together. Resume measures a little
  // over one calibration, and three are allowed; linear growth is four times the work for four times the issues (resume
  // measures under three times) and a pass over every issue for each issue is sixteen times, and seven are allowed.
  const issuesDir = join(large.hub, '.jarl', 'issues');
  const calibrate = () => {
    for (let k = 0; k < used; k += 1) execFileSync('git', ['--version'], { stdio: 'ignore', timeout: 120_000 });
    let seen = 0;
    for (const f of readdirSync(issuesDir)) seen += (readFileSync(join(issuesDir, f), 'utf8').match(/^\*\*[A-Za-z -]+:\*\*/gm) || []).length;
    seen += (readFileSync(join(large.hub, '.jarl', 'log.md'), 'utf8').match(/^- \d{4}-\d\d-\d\d \d\d:\d\d · \d+ \w+/gm) || []).length;
    return seen;
  };
  const timesInTurn = (rounds, fns) => {
    const least = fns.map(() => Infinity);
    for (let i = 0; i < rounds; i += 1) {
      fns.forEach((fn, k) => {
        const t0 = process.hrtime.bigint();
        fn();
        least[k] = Math.min(least[k], Number(process.hrtime.bigint() - t0) / 1e6);
      });
    }
    return least;
  };
  const [reference, base, grown] = timesInTurn(5, [
    calibrate,
    () => dispatch(small.hub, 'resume', [], {}),
    () => dispatch(large.hub, 'resume', [], {}),
  ]);
  assert.ok(grown < base * 7, `resume took ${grown.toFixed(0)} ms on the large loop and ${base.toFixed(0)} ms on one a quarter its size: ${(grown / base).toFixed(1)}x for 4x the issues`);
  assert.ok(grown < reference * 3, `resume took ${grown.toFixed(0)} ms on the large loop; ${used} bare git processes and a plain read of its files take ${reference.toFixed(0)} ms: ${(grown / reference).toFixed(1)}x`);
});

// The live loop of the family release, when this checkout sits beside it: resume and handoff read on a copy, with
// its old handoff.md shown as history. The loop is named by JARL_LIVE_LOOP (the directory that holds its .jarl) and by
// nothing else: unset, or pointing at a loop without a handoff.md, the test is skipped and says so.
const LIVE = process.env.JARL_LIVE_LOOP || '';
test('a copy of a live loop from before resume: resume reads it, handoff read shows its handoff.md as history', { skip: !(LIVE && existsSync(join(LIVE, '.jarl', 'handoff.md'))) && 'JARL_LIVE_LOOP is unset, or names no loop with a .jarl/handoff.md' }, () => {
  const copy = mkdtempSync(join(tmpdir(), 'jarl-live-'));
  cpSync(join(LIVE, '.jarl'), join(copy, '.jarl'), { recursive: true });
  const before = snapshot(copy);
  const r = run(copy, ['resume'], { JARL_GH: join(copy, 'no-gh') });
  assert.equal(r.status, 0, r.stderr);
  for (const h of ['ruling(s) in force: jarl.mjs decisions --live', '## Rules for the jarl', '## In flight', '## Questions to the owner', '## Next ready', '## Merge queue', '## Last 15 log line(s)']) assert.ok(r.stdout.includes(h), h);
  assert.match(r.stdout, /the loop holds a handoff file at \.jarl\/handoff\.md/);
  const h = run(copy, ['handoff', 'read'], { JARL_GH: join(copy, 'no-gh') }).stdout;
  assert.match(h, /\n## Earlier handoff — history, written \S+ \S+, \S+ ago; not the current state\n\*\*At:\*\* /);
  assert.match(h, /\n### Summary\n/);
  assert.deepEqual(snapshot(copy), before, 'nothing written to the copy');
});

// A committed test names no path outside the repository: the tests sit four levels under its root, so five or more
// climbs leave it. A loop a test needs from outside comes in through an environment variable.
test('no committed test names a path outside the repository', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const out = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    readFileSync(join(dir, f), 'utf8').split('\n').forEach((line, i) => { if (/(\.\.\/){5}/.test(line)) out.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(out, []);
});

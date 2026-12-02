// A repository an issue names is a name or a path. The record holds the name (the directory git clone gives the repository)
// and the declaration in .jarl/repos.md, never a machine's path; the machine holds where the checkout is, and Jarl checks
// the root commits of a declared repository against it on demand. Each case builds throwaway git repositories under the
// OS temporary directory with an explicit identity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, renameSync, symlinkSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import * as R from '../record.mjs';
import { run, jarl, refuses, refusesBare, SCRIPT, SPAWN_TIMEOUT } from './helpers.mjs';
import { fileThreeDigits } from './helpers.mjs';

const L = await import('../jarl-lib.mjs');

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', timeout: SPAWN_TIMEOUT });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
// The long real path (never a shortened Windows name), the form the library resolves names to.
const tmp = (prefix) => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
// One slash form, for paths that git prints with forward slashes.
// A path stored in a Repo field is written with slashes; a worktree is shown as the platform names it, as `join` wrote it here.
const slash = (p) => p.replace(/\\/g, '/');
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// A repository at `dir` on `branch` with one commit per entry of `commits` (a file name and its content).
function repoAt(dir, { branch = 'main', commits = [['a.txt', 'a\n']] } = {}) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  for (const [file, content] of commits) {
    writeFileSync(join(dir, file), content);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', `add ${file}`);
  }
  return dir;
}
// A directory holding the loop's repository `hub` (with a loop opened in it) and a repository beside it for each name.
function world(...names) {
  const parent = tmp('jarl-repos-');
  const hub = repoAt(join(parent, 'hub'));
  jarl(hub, 'init', 'goal');
  const repos = Object.fromEntries(names.map((n) => [n, repoAt(join(parent, n), { commits: [[`${n}.txt`, `${n}\n`], ['b.txt', 'b\n']] })]));
  const file = (id) => { const dir = join(hub, '.jarl', 'issues'); return join(dir, readdirSync(dir).find((f) => Number(f.slice(0, f.indexOf('-'))) === Number(id))); };
  return { parent, hub, ...repos, issue: (id) => readFileSync(file(id), 'utf8'), log: () => readFileSync(join(hub, '.jarl', 'log.md'), 'utf8'), decl: () => readFileSync(join(hub, '.jarl', 'repos.md'), 'utf8') };
}
// A command line run starts from empty caches; a call into the library does not, so a test that moves checkouts between
// two questions empties them itself.
const identity = (root, name) => { L.resetCaches(); return L.repoIdentity(root, name); };
const roots = (dir) => git(dir, 'rev-list', '--max-parents=0', 'HEAD').split('\n').sort();
const neu = (hub, title, ...rest) => run(hub, ['new', title, '--acceptance', '[read] it works', '--tier', 'light', ...rest]);

// ---- naming ------------------------------------------------------------------------------------------

test('two sibling repositories get names and a third that is not a sibling keeps its path, with a note saying why', () => {
  const w = world('tool', 'lib');
  const away = repoAt(join(tmp('jarl-away-'), 'tool'));
  const first = neu(w.hub, 'a', '--repo', '../tool');
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stderr, /stored as the path/, 'a name needs no note');
  assert.match(w.issue(1), /^\*\*Repo:\*\* tool$/m);
  assert.equal(neu(w.hub, 'b', '--repo', '../lib').status, 0);
  const third = neu(w.hub, 'c', '--repo', away);
  assert.equal(third.status, 0, third.stderr);
  assert.match(third.stderr, /note: .* is stored as the path .*: another repository stands at .*tool, where its name would resolve, so this one keeps its path/);
  assert.match(w.issue(3), new RegExp(`^\\*\\*Repo:\\*\\* ${escaped(slash(away))}$`, 'm'));
  // Declared once, with every root commit, the origin as found and the base, and no path.
  const lines = w.decl().split('\n').filter((l) => l.startsWith('- **'));
  assert.deepEqual(lines, [
    `- **tool** · roots ${roots(w.tool).join(', ')} · origin none · base main`,
    `- **lib** · roots ${roots(w.lib).join(', ')} · origin none · base main`,
  ]);
  assert.doesNotMatch(w.decl(), new RegExp(escaped(w.parent)));
  assert.match(w.log(), /repo tool declared · roots [0-9a-f]{40} · origin none · base main/);
  assert.equal(neu(w.hub, 'again', '--repo', 'tool').status, 0);
  assert.equal(w.decl().split('\n').filter((l) => l.startsWith('- **')).length, 2, 'a repository is declared once');
  assert.equal((w.log().match(/repo tool declared/g) || []).length, 1);
});

test('an issue with no Repo is read in the root of the loop, and a loop that names no repository writes no declaration', () => {
  const w = world('tool');
  // Filed with three digits and no key (fileThreeDigits).
  fileThreeDigits(w.hub, 'plain');
  assert.doesNotMatch(w.issue(1), /\*\*Repo:\*\*/);
  assert.equal(existsSync(join(w.hub, '.jarl', 'repos.md')), false);
  assert.equal(existsSync(join(w.hub, '.jarl', 'profile.json')), false);
  assert.deepEqual(R.statusData(w.hub, { by: 'repo' }).by.groups, { hub: { open: 1, 'in-progress': 0, done: 0, dropped: 0, deferred: 0 } });
  assert.deepEqual(L.whereOf(w.hub, L.findIssue(w.hub, '1')), { repos: [], worktrees: [] });
});

test('repo changes the Repo field and the base with a log line each, and a change to nothing writes nothing', () => {
  const w = world('tool', 'lib');
  neu(w.hub, 'a', '--repo', 'tool');
  assert.equal(jarl(w.hub, 'field', '1', 'Repo', 'lib'), '1 Repo: lib');
  assert.match(w.log(), /1 field Repo · lib · was tool · by test-writer$/m);
  assert.equal(jarl(w.hub, 'field', '1', 'Repo', 'lib'), '1 Repo: lib');
  assert.equal((w.log().match(/1 field Repo · /g) || []).length, 1);
  assert.equal(jarl(w.hub, 'field', '1', 'Repo', '--clear'), '1 Repo: (cleared)');
  assert.match(w.log(), /1 field Repo · \(cleared\) · was lib · by test-writer$/m);
  assert.equal(jarl(w.hub, 'base', 'tool', 'release/9'), 'tool base: release/9 (was main)');
  assert.match(w.decl(), /^- \*\*tool\*\* · roots [0-9a-f]{40} · origin none · base release\/9$/m);
  assert.match(w.log(), /repo tool base · was main · now release\/9/);
  assert.equal(jarl(w.hub, 'base', 'tool', 'release/9'), 'tool base: release/9 (unchanged)');
  assert.equal((w.log().match(/repo tool base/g) || []).length, 1);
  assert.match(refuses(w.hub, 'base', 'ghost', 'x'), /ghost is not declared in this loop/);
  assert.match(refuses(w.hub, 'base', 'tool', 'a b'), /is not a branch name git accepts/);
  assert.match(refuses(w.hub, 'base', 'tool', 'a · b'), /one branch name on one line/);
});

test('a name is a plain token: letters, digits, dash, underscore and dot inside', () => {
  const w = world('my.repo-2_x');
  assert.equal(neu(w.hub, 'dotted', '--repo', 'my.repo-2_x').status, 0);
  assert.match(w.issue(1), /^\*\*Repo:\*\* my\.repo-2_x$/m);
  for (const bad of ['bad name', 'a;b', 'x$y', 'a"b']) assert.match(refuses(w.hub, 'new', 'x', '--tier', 'light', '--repo', bad), /neither a path .* nor a repository name/, bad);
  assert.equal(L.repoValueKind(w.hub, 'tool'), 'name');
  assert.equal(L.repoValueKind(w.hub, './tool'), 'path');
  assert.equal(L.repoValueKind(w.hub, '../tool'), 'path');
  assert.equal(L.repoValueKind(w.hub, '/abs/tool'), 'path');
  assert.equal(L.repoValueKind(w.hub, 'C:/work/tool'), 'path');
  assert.equal(L.repoValueKind(w.hub, 'C:\\work\\tool'), 'path');
});

test('--repo takes a name, a checkout, a worktree of it or a file inside it, all reduced to the main checkout', () => {
  const w = world('tool');
  const wt = join(tmp('jarl-wt-'), 'tool-wt');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'side', wt);
  neu(w.hub, 'a');
  for (const given of ['tool', '../tool', w.tool, wt, join(wt, 'tool.txt'), join(w.tool, 'tool.txt')]) {
    const r = run(w.hub, ['field', '1', 'Repo', given]);
    assert.equal(r.status, 0, `${given}: ${r.stderr}`);
    assert.match(w.issue(1), /^\*\*Repo:\*\* tool$/m, given);
  }
  assert.match(refuses(w.hub, 'field', '1', 'Repo', join(tmp('jarl-none-'), 'nothing')), /not a git repository/);
});

test('a repository stored as a path is noted when the loop first stores it, and not again on the next filing', () => {
  const w = world();
  repoAt(join(w.hub, 'inner'));
  const first = neu(w.hub, 'a', '--repo', './inner');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /note: .* is stored as the path \.\/inner/);
  const second = neu(w.hub, 'b', '--repo', './inner');
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stderr, /stored as the path/, 'the same repository is noted once per loop');
  assert.match(w.issue(2), /^\*\*Repo:\*\* \.\/inner$/m);
});

test('the note on a repository stored as a path is said again when the reason it is stored as a path changes', () => {
  const w = world();
  repoAt(join(w.hub, 'inner'));
  const first = neu(w.hub, 'a', '--repo', './inner');
  assert.match(first.stderr, /note: .* is stored as the path \.\/inner: the checkout is not at .*, where a name would resolve/);
  repoAt(join(w.parent, 'inner'), { commits: [['other.txt', 'other\n']] });
  const second = neu(w.hub, 'b', '--repo', './inner');
  assert.match(second.stderr, /note: .* is stored as the path \.\/inner: another repository stands at .*, where its name would resolve, so this one keeps its path/, 'a new reason is said');
  const third = neu(w.hub, 'c', '--repo', './inner');
  assert.doesNotMatch(third.stderr, /stored as the path/, 'the same reason is said once');
  const viaField = run(w.hub, ['field', '3', 'Repo', './inner']);
  assert.doesNotMatch(viaField.stderr, /stored as the path/);
});

test('a free note that holds the words of the line which remembers the path note does not stand for it', () => {
  const w = world();
  repoAt(join(w.hub, 'inner'));
  jarl(w.hub, 'log', 'x · repo path ./inner noted · elsewhere');
  const first = neu(w.hub, 'a', '--repo', './inner');
  assert.match(first.stderr, /note: .* is stored as the path \.\/inner/, 'the note is still said');
  assert.match(w.log(), /\n- \S+ \S+ by test-writer · repo path \.\/inner noted · elsewhere\n/, 'and the line the filing wrote stands');
});

test('whether the note was said is read from the log: no issue file is read for a repository given on a call', () => {
  const w = world();
  repoAt(join(w.hub, 'inner'));
  neu(w.hub, 'a', '--repo', './inner');
  const dir = join(w.hub, '.jarl', 'issues');
  for (const f of readdirSync(dir)) writeFileSync(join(dir, f), 'not an issue\n');
  L.resetCaches();
  assert.equal(L.repoFromInput(w.hub, './inner').note, null, 'said once, from the log alone');
  const fresh = world();
  repoAt(join(fresh.hub, 'inner'));
  L.resetCaches();
  assert.match(L.repoFromInput(fresh.hub, './inner').note, /is stored as the path \.\/inner/);
});

test('two repositories that share a directory name stay apart: the second keeps its path', () => {
  const w = world('tool');
  const away = repoAt(join(tmp('jarl-away-'), 'tool'), { commits: [['other.txt', 'other\n']] });
  neu(w.hub, 'in sibling', '--repo', 'tool', '--files', 'tool/x.mjs');
  const r = neu(w.hub, 'in away', '--repo', away, '--files', 'tool/x.mjs');
  assert.match(r.stderr, /note: .* is stored as the path/);
  assert.match(r.stderr, new RegExp(`another repository stands at ${escaped(w.tool)}, where its name would resolve, so this one keeps its path`));
  assert.doesNotMatch(r.stderr, /put it, or a symlink to it, there/, 'it never advises putting a checkout where another stands');
  assert.match(w.issue(2), new RegExp(`^\\*\\*Repo:\\*\\* ${escaped(slash(away))}$`, 'm'));
  const next = JSON.parse(jarl(w.hub, 'next', '--all', '--json'));
  assert.equal(next.find((x) => x.id === '2').ready, true, 'the same file name in two repositories of one directory name does not hold');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x');
  const after = JSON.parse(jarl(w.hub, 'next', '--all', '--json'));
  assert.equal(after.find((x) => x.id === '2').ready, true);
});

// ---- the first name -------------------------------------------------------------------------------

test('a path-only loop reads the same after a lease that checks a worktree and stores none', () => {
  const w = world();
  const sub = repoAt(join(w.hub, 'sub'));
  fileThreeDigits(w.hub, 'one', { repo: './sub' });
  const wt = join(tmp('jarl-wt-'), 'sub-wt');
  git(sub, 'worktree', 'add', '-q', '-b', 'jarl/1-one', wt);
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-one', '--worker', 'w1', '--worktree', wt);
});

// ---- resolution --------------------------------------------------------------------------------------

test('a symlink beside the checkout of the loop resolves a name', () => {
  const w = world();
  const real = repoAt(join(tmp('jarl-real-'), 'checkout-of-tool'));
  symlinkSync(real, join(w.parent, 'tool'), 'dir');
  const r = neu(w.hub, 'linked', '--repo', 'tool');
  assert.equal(r.status, 0, r.stderr);
  assert.match(w.issue(1), /^\*\*Repo:\*\* tool$/m);
  assert.equal(L.repoOf(w.hub, 'tool'), join(w.parent, 'tool'));
  assert.match(jarl(w.hub, 'show', '1'), new RegExp(`^repository tool is at ${escaped(join(w.parent, 'tool'))}$`, 'm'));
  assert.deepEqual(JSON.parse(jarl(w.hub, 'branches', '--repo', 'tool', '--json')), []);
});

test('a name that does not resolve is shown with its fix, refused by the commands that act on it, and marked by the views', () => {
  const w = world('tool');
  neu(w.hub, 'named', '--repo', 'tool');
  renameSync(w.tool, join(w.parent, 'tool-moved'));
  const fix = `put its checkout, or a symlink to it, at ${join(w.parent, 'tool')}`;
  assert.match(jarl(w.hub, 'show', '1'), new RegExp(`^the repository tool is not on this machine — ${escaped(fix)}$`, 'm'));
  const where = JSON.parse(jarl(w.hub, 'show', '1', '--json')).where;
  assert.deepEqual(where.repos.map((r) => [r.value, r.name, r.state]), [['tool', 'tool', 'missing']]);
  assert.match(where.repos[0].fix, new RegExp(escaped(fix)));
  assert.match(jarl(w.hub, 'status', '--group', 'repo'), new RegExp(`^ {2}tool {2}the repository tool is not on this machine — ${escaped(fix)}$`, 'm'));
  for (const args of [['scope', '1', '--branch', 'x'], ['merged', '1', '--sha', 'abcd', '--repo', 'tool'], ['branches', '--repo', 'tool']]) {
    assert.match(refuses(w.hub, ...args), new RegExp(escaped(fix)), args.join(' '));
  }
  for (const args of [['new', 'x', '--tier', 'light', '--repo', 'tool'], ['field', '1', 'Repo', 'tool']]) {
    const r = run(w.hub, args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(escaped(fix)), args.join(' '));
  }
  for (const view of [['branches'], ['resume'], ['status'], ['next', '--all'], ['report']]) assert.equal(run(w.hub, view).status, 0, view.join(' '));
});

test('field Repo and new --repo record a name whose checkout is not on this machine, and the commands that act on its code say it is missing', () => {
  const w = world();
  neu(w.hub, 'shared between machines');
  const fix = `put its checkout, or a symlink to it, at ${join(w.parent, 'BoardMate')}`;
  const set = run(w.hub, ['field', '1', 'Repo', 'BoardMate']);
  assert.equal(set.status, 0, set.stderr);
  assert.match(w.issue(1), /^\*\*Repo:\*\* BoardMate$/m);
  assert.match(set.stderr, new RegExp(`the repository BoardMate is not on this machine — ${escaped(fix)}`));
  assert.ok(!existsSync(join(w.hub, '.jarl', 'repos.md')) || !/BoardMate/.test(w.decl()), 'a name with no checkout here is not declared');
  const filed = neu(w.hub, 'another', '--repo', 'BoardMate');
  assert.equal(filed.status, 0, filed.stderr);
  assert.match(w.issue(2), /^\*\*Repo:\*\* BoardMate$/m);
  const verify = run(w.hub, ['verify']);
  assert.equal(verify.status, 2);
  assert.match(verify.stdout, new RegExp(`BoardMate[^\n]*not on this machine — ${escaped(fix)}`));
  mkdirSync(join(w.parent, 'wt'));
  for (const args of [['scope', '1', '--branch', 'x'], ['merged', '1', '--sha', 'abcd'], ['set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worktree', join(w.parent, 'wt')]]) {
    assert.match(refuses(w.hub, ...args), new RegExp(escaped(fix)), args.join(' '));
  }
});

test('retract <name> declaration takes back a repository no unfinished issue names, and verify is clean after it; while one names it, it is refused naming that issue', () => {
  const w = world('Old');
  neu(w.hub, 'kept on it', '--repo', 'Old');
  neu(w.hub, 'given up', '--repo', 'Old');
  assert.match(w.decl(), /^- \*\*Old\*\* · /m);
  renameSync(w.Old, join(w.parent, 'New'));
  assert.equal(run(w.hub, ['verify']).status, 2);
  const refused = refuses(w.hub, 'retract', 'Old', 'declaration', 'renamed to New', '--by', 'jarl');
  assert.match(refused, /issue 1/);
  assert.match(w.decl(), /^- \*\*Old\*\* · /m, 'a refused call writes nothing');
  jarl(w.hub, 'field', '1', 'Repo', '--clear');
  jarl(w.hub, 'set', '2', 'dropped', 'the repository was renamed');
  const done = run(w.hub, ['retract', 'Old', 'declaration', 'renamed to New', '--by', 'jarl']);
  assert.equal(done.status, 0, done.stderr);
  assert.doesNotMatch(w.decl(), /Old/);
  assert.match(w.log(), /^- .* · repo Old declaration retracted · renamed to New · was roots [0-9a-f]+/m);
  const verify = run(w.hub, ['verify']);
  assert.equal(verify.status, 0, verify.stdout);
  assert.match(refuses(w.hub, 'retract', 'Old', 'declaration', 'again', '--by', 'jarl'), /Old is not declared in this loop/);
});

test('retract <name> declaration names its writer: without --by it is refused, by the command line and the tool, its form naming declaration, and nothing is written', async () => {
  const w = world('Old');
  neu(w.hub, 'given up', '--repo', 'Old');
  jarl(w.hub, 'field', '1', 'Repo', '--clear');
  const decl = w.decl();
  const log = w.log();
  const said = refusesBare(w.hub, 'retract', 'Old', 'declaration', 'renamed to New');
  assert.match(said, /a retraction needs --by <who>/);
  assert.equal(said.trim().split('\n').at(-1), 'jarl.mjs retract "<name>" declaration "<why>" --by "<who>"');
  const mcp = await import('../jarl-mcp.mjs');
  const r = mcp.callTool('jarl_retract', { id: 'Old', entry: 'declaration', text: 'renamed to New', root: w.hub });
  assert.equal(r.isError, true);
  assert.equal(w.decl(), decl);
  assert.equal(w.log(), log);
  assert.match(refusesBare(w.hub, 'retract', 'Old', 'declaration', '--by', 'jarl'), /^jarl\.mjs retract "<name>" declaration "<why>" --by "<who>"$/m);
});

test('a name recorded on a machine without its checkout is undeclared where the checkout is, and verify there names the write that declares it', () => {
  const w = world();
  neu(w.hub, 'shared between machines');
  assert.equal(run(w.hub, ['field', '1', 'Repo', 'BoardMate']).status, 0);
  repoAt(join(w.parent, 'BoardMate'));
  const before = run(w.hub, ['verify']);
  assert.equal(before.status, 2);
  const line = before.stdout.split('\n').find((l) => /BoardMate/.test(l) && /no declaration/.test(l));
  assert.ok(line, before.stdout);
  const form = /(jarl\.mjs field 1 Repo BoardMate --by "<who>")$/.exec(line);
  assert.ok(form, `the finding ends with the write that declares it: ${line}`);
  const declared = run(w.hub, ['field', '1', 'Repo', 'BoardMate', '--by', 'jarl'], { bare: true });
  assert.equal(declared.status, 0, declared.stderr);
  assert.match(w.decl(), /^- \*\*BoardMate\*\* · roots /m);
  const after = run(w.hub, ['verify']);
  assert.equal(after.status, 0, after.stdout);
});

test('merged on a repository whose name was recorded without its checkout keeps its branch, names the write that declares it and then merged again, which removes the branch', () => {
  const w = world();
  neu(w.hub, 'shared between machines');
  assert.equal(run(w.hub, ['field', '1', 'Repo', 'BoardMate']).status, 0);
  const board = repoAt(join(w.parent, 'BoardMate'));
  git(board, 'branch', 'jarl/1-x');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  const sha = git(board, 'rev-parse', '--short', 'HEAD');
  const out = jarl(w.hub, 'merged', '1', '--sha', sha);
  const kept = out.split('\n').find((l) => /^kept jarl\/1-x/.test(l.trim())) ?? out;
  assert.match(kept, /kept jarl\/1-x — the checkout under the name BoardMate is not verified as that repository \(undeclared\), so nothing is deleted in it; [^\n]*jarl\.mjs field 1 Repo BoardMate --by "<who>"/);
  const again = new RegExp(`after it, merged on 1 again removes the branch and the worktree: jarl\\.mjs merged 1 --sha ${sha} --by "<who>"$`);
  assert.match(kept, again);
  assert.equal(branchesOf(board).includes('jarl/1-x'), true);
  jarl(w.hub, 'field', '1', 'Repo', 'BoardMate', '--by', 'jarl');
  jarl(w.hub, 'merged', '1', '--sha', sha);
  assert.equal(branchesOf(board).includes('jarl/1-x'), false);
});

test('a loop opened in a linked worktree resolves its siblings beside the main checkout', () => {
  const parent = tmp('jarl-linked-');
  const hub = repoAt(join(parent, 'hub'));
  const tool = repoAt(join(parent, 'tool'));
  jarl(hub, 'init', 'goal', '--committed');
  jarl(hub, 'new', 'named', '--acceptance', '[read] it works', '--tier', 'light', '--repo', 'tool');
  git(hub, 'add', '-A');
  git(hub, 'commit', '-qm', 'loop');
  const elsewhere = tmp('jarl-elsewhere-');
  const wt = join(elsewhere, 'hub-wt');
  git(hub, 'worktree', 'add', '-q', '-b', 'side', wt);
  assert.equal(L.mainCheckoutOf(wt).main, hub);
  assert.equal(existsSync(join(elsewhere, 'tool')), false);
  assert.match(jarl(wt, 'show', '1'), new RegExp(`^repository tool is at ${escaped(tool)}$`, 'm'));
  assert.equal(L.repoOf(wt, 'tool'), tool);
});

test('worktrees whose paths hold a line break are read whole: a linked worktree knows its main checkout, and new there is refused', { skip: process.platform === 'win32' && 'a directory name cannot hold a line break on Windows' }, () => {
  for (const [main, linked] of [['hub\nmain', 'hub-worktree'], ['hub', 'hub\nworktree'], ['hub\nmain', 'hub\n\nworktree']]) {
    const parent = tmp('jarl-linked-break-');
    const hub = repoAt(join(parent, main));
    jarl(hub, 'init', 'goal', '--committed');
    jarl(hub, 'new', 'first', '--acceptance', '[read] it works', '--tier', 'light');
    git(hub, 'add', '-A');
    git(hub, 'commit', '-qm', 'loop');
    const wt = join(parent, linked);
    git(hub, 'worktree', 'add', '-q', '-b', 'side', wt);
    const said = JSON.stringify([main, linked]);
    const before = readdirSync(join(wt, '.jarl', 'issues'));
    const r = run(wt, ['new', 'from the worktree', '--acceptance', '[read] it works', '--tier', 'light']);
    assert.notEqual(r.status, 0, `${said}: ${r.stdout}`);
    assert.match(r.stderr, /is a linked worktree of [^]*, which holds this loop/, said);
    assert.deepEqual(readdirSync(join(wt, '.jarl', 'issues')), before, `${said}: nothing was filed`);
    const found = L.mainCheckoutOf(wt);
    assert.deepEqual([found.main, found.linked, found.copies], [hub, true, [hub, wt]], said);
  }
});

// A superproject with the loop and a repository as submodules: git's directory for a submodule is inside the superproject's
// .git, and its working tree is where the submodule is checked out.
function submoduleWorld() {
  const parent = tmp('jarl-sub-');
  const sources = { hub: repoAt(join(parent, 'src-hub')), tool: repoAt(join(parent, 'src-tool'), { commits: [['tool.txt', 'tool\n']] }) };
  const sup = repoAt(join(parent, 'super'));
  for (const n of ['hub', 'tool']) git(sup, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sources[n], n);
  git(sup, 'commit', '-qm', 'submodules');
  return { sup, hub: join(sup, 'hub'), tool: join(sup, 'tool') };
}

test('a loop kept in a submodule finds a sibling submodule by name beside its working tree, not inside the superproject\'s git directory', () => {
  const w = submoduleWorld();
  jarl(w.hub, 'init', 'goal');
  const r = run(w.hub, ['new', 'a', '--acceptance', '[read] it works', '--tier', 'light', '--repo', '../tool']);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /stored as the path/);
  assert.match(readFileSync(join(w.hub, '.jarl', 'issues', readdirSync(join(w.hub, '.jarl', 'issues'))[0]), 'utf8'), /^\*\*Repo:\*\* tool$/m);
  assert.equal(L.mainCheckoutOf(w.hub).main, w.hub);
  assert.equal(L.repoOf(w.hub, 'tool'), w.tool);
  assert.match(jarl(w.hub, 'show', '1'), new RegExp(`^repository tool is at ${escaped(w.tool)}$`, 'm'));
  assert.deepEqual(JSON.parse(jarl(w.hub, 'branches', '--repo', 'tool', '--json')), []);
  assert.equal(run(w.hub, ['scope', '1', '--branch', 'main']).stderr.includes('.git/modules'), false);
  assert.equal(L.repoIdentity(w.hub, 'tool').state, 'verified');
});

test('a linked worktree of a submodule loop resolves its siblings beside the submodule\'s working tree', () => {
  const w = submoduleWorld();
  jarl(w.hub, 'init', 'goal', '--committed');
  jarl(w.hub, 'new', 'a', '--acceptance', '[read] it works', '--tier', 'light', '--repo', 'tool');
  git(w.hub, 'add', '-A');
  git(w.hub, 'commit', '-qm', 'loop');
  const wt = join(tmp('jarl-elsewhere-'), 'hub-wt');
  git(w.hub, 'worktree', 'add', '-q', '-b', 'side', wt);
  assert.equal(L.mainCheckoutOf(wt).main, w.hub);
  assert.equal(L.mainCheckoutOf(wt).linked, true);
  assert.match(jarl(wt, 'show', '1'), new RegExp(`^repository tool is at ${escaped(w.tool)}$`, 'm'));
  // A linked worktree of the sibling submodule is reduced to the submodule's own working tree.
  const toolWt = join(tmp('jarl-elsewhere-'), 'tool-wt');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'side', toolWt);
  assert.equal(L.repoFromInput(w.hub, toolWt).main, w.tool);
  assert.equal(L.repoFromInput(w.hub, toolWt).name, 'tool');
});

test('a bare repository under a name is refused as a bare repository', () => {
  const w = world();
  const bare = join(w.parent, 'tool');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare');
  assert.match(refuses(w.hub, 'new', 'x', '--tier', 'light', '--repo', 'tool'), /tool is a bare repository: it has no working tree to act on/);
  R.newIssue(w.hub, 'a', { acceptance: '[read] it works' });
  assert.match(refuses(w.hub, 'field', '1', 'Repo', '../tool'), /is a bare repository: it has no working tree to act on/);
  const file = join(w.hub, '.jarl', 'issues', readdirSync(join(w.hub, '.jarl', 'issues'))[0]);
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^(\*\*Files:\*\*.*)$/m, '$1\n**Repo:** ../tool'));
  assert.match(refuses(w.hub, 'scope', '1', '--branch', 'main'), /is a bare repository: it has no working tree to act on/);
  assert.doesNotMatch(refuses(w.hub, 'scope', '1', '--branch', 'main'), /at null/);
});

test('a loop outside git looks for a name beside its own directory', () => {
  const parent = tmp('jarl-plain-');
  const root = join(parent, 'loop');
  mkdirSync(root);
  const tool = repoAt(join(parent, 'tool'));
  jarl(root, 'init', 'goal');
  jarl(root, 'new', 'named', '--acceptance', '[read] it works', '--tier', 'light', '--repo', 'tool');
  assert.match(readFileSync(join(root, '.jarl', 'issues', readdirSync(join(root, '.jarl', 'issues'))[0]), 'utf8'), /^\*\*Repo:\*\* tool$/m);
  assert.equal(L.repoOf(root, 'tool'), tool);
});

// ---- identity ----------------------------------------------------------------------------------------

test('the root commits of a declared repository decide whether the checkout under its name is that repository', () => {
  const w = world('tool');
  neu(w.hub, 'named', '--repo', 'tool');
  const same = identity(w.hub, 'tool');
  assert.equal(same.state, 'verified');
  assert.deepEqual(same.found, roots(w.tool));
  assert.deepEqual(same.notes, []);
  // Another repository stands under the name.
  renameSync(w.tool, join(w.parent, 'tool-real'));
  repoAt(join(w.parent, 'tool'), { commits: [['other.txt', 'a different repository\n']] });
  const other = identity(w.hub, 'tool');
  assert.equal(other.state, 'mismatch');
  assert.match(other.fix, /is another repository than tool .* put the checkout of tool, or a symlink to it, there/);
  assert.notDeepEqual(other.found, other.roots);
  // The real one back under the name verifies again.
  renameSync(join(w.parent, 'tool'), join(w.parent, 'tool-impostor'));
  renameSync(join(w.parent, 'tool-real'), join(w.parent, 'tool'));
  assert.equal(identity(w.hub, 'tool').state, 'verified');
  // Nothing there, and nothing declared.
  renameSync(join(w.parent, 'tool'), join(w.parent, 'tool-gone'));
  const missing = identity(w.hub, 'tool');
  assert.equal(missing.state, 'missing');
  assert.match(missing.fix, /put its checkout, or a symlink to it, at /);
  assert.equal(identity(w.hub, 'never-declared').state, 'undeclared');
});

test('a checkout that holds any declared root commit is the repository, and every root commit is kept', () => {
  const w = world('tool');
  const first = roots(w.tool)[0];
  git(w.tool, 'checkout', '-q', '--orphan', 'second-root');
  writeFileSync(join(w.tool, 'second.txt'), 'second\n');
  git(w.tool, 'add', '-A');
  git(w.tool, 'commit', '-qm', 'a second root');
  git(w.tool, 'checkout', '-q', 'main');
  git(w.tool, 'merge', '-q', '--allow-unrelated-histories', '-m', 'join', 'second-root');
  neu(w.hub, 'named', '--repo', 'tool');
  const declared = L.declaredRepos(w.hub).get('tool');
  assert.equal(declared.roots.length, 2);
  assert.deepEqual(declared.roots, [...declared.roots].sort());
  assert.ok(declared.roots.includes(first));
  // A clone of the repository as it was before the second root was joined holds one of the two.
  renameSync(w.tool, join(w.parent, 'tool-full'));
  const partial = join(w.parent, 'tool');
  git(w.parent, 'clone', '-q', '--branch', 'second-root', join(w.parent, 'tool-full'), partial);
  assert.deepEqual(identity(w.hub, 'tool').found, declared.roots.filter((r) => r !== first));
  assert.equal(identity(w.hub, 'tool').state, 'verified');
});

test('a different origin is a note and never a finding, and an origin is recorded without credentials', () => {
  const w = world('tool');
  git(w.tool, 'remote', 'add', 'origin', 'https://user:secret@github.com/acme/tool.git');
  neu(w.hub, 'named', '--repo', 'tool');
  assert.match(w.decl(), /^- \*\*tool\*\* · roots [0-9a-f]{40} · origin github\.com\/acme\/tool · base main$/m);
  assert.doesNotMatch(w.decl() + w.log(), /secret|user:/);
  assert.deepEqual(identity(w.hub, 'tool').notes, []);
  git(w.tool, 'remote', 'set-url', 'origin', 'git@github.com:acme/tool.git');
  assert.deepEqual(identity(w.hub, 'tool').notes, [], 'ssh against https is the same origin');
  git(w.tool, 'remote', 'set-url', 'origin', 'git@github.com:fork/tool.git');
  const fork = identity(w.hub, 'tool');
  assert.equal(fork.state, 'verified');
  assert.deepEqual(fork.notes, ['its origin is github.com/fork/tool, the declaration holds github.com/acme/tool (a fork or a renamed repository)']);
});

test('a shallow checkout reads unverified, and a declaration made from one holds no root commits', () => {
  const w = world('tool');
  neu(w.hub, 'named', '--repo', 'tool');
  renameSync(w.tool, join(w.parent, 'tool-full'));
  git(w.parent, 'clone', '-q', '--depth', '1', `file://${join(w.parent, 'tool-full')}`, join(w.parent, 'tool'));
  assert.equal(git(join(w.parent, 'tool'), 'rev-parse', '--is-shallow-repository'), 'true');
  const shallow = identity(w.hub, 'tool');
  assert.equal(shallow.state, 'unverified');
  assert.equal(shallow.found, null);
  assert.deepEqual(shallow.notes, ['a shallow checkout cannot show its root commits']);
  // Declared from a shallow checkout: roots unknown, and a full checkout then reads unverified too.
  const fresh = world();
  const full = repoAt(join(tmp('jarl-full-'), 'deep'), { commits: [['a.txt', 'a\n'], ['b.txt', 'b\n']] });
  git(fresh.parent, 'clone', '-q', '--depth', '1', `file://${full}`, join(fresh.parent, 'deep'));
  neu(fresh.hub, 'named', '--repo', 'deep');
  assert.match(fresh.decl(), /^- \*\*deep\*\* · roots unknown · origin none · base main$/m);
  assert.equal(L.declaredRepos(fresh.hub).get('deep').roots, null);
  assert.equal(identity(fresh.hub, 'deep').state, 'unverified');
});

test('no command other than the identity check reads the root commits: a wrong checkout under the name does not stop the commands that act', () => {
  const w = world('tool');
  neu(w.hub, 'named', '--repo', 'tool');
  renameSync(w.tool, join(w.parent, 'tool-real'));
  repoAt(join(w.parent, 'tool'), { branch: 'feature', commits: [['other.txt', 'another repository\n']] });
  assert.equal(identity(w.hub, 'tool').state, 'mismatch');
  for (const args of [['branches', '--repo', 'tool'], ['field', '1', 'Repo', 'tool'], ['new', 'again', '--tier', 'light', '--repo', 'tool'], ['status', '--group', 'repo']]) {
    const r = run(w.hub, args);
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
    assert.doesNotMatch(r.stdout + r.stderr, /root commit/, args.join(' '));
  }
});

test('origin and root spellings: credentials and schemes are dropped, local paths are no origin', () => {
  assert.equal(L.originSpelling('https://github.com/a/b.git'), 'github.com/a/b');
  assert.equal(L.originSpelling('https://user:pw@github.com:8443/a/b'), 'github.com/a/b');
  assert.equal(L.originSpelling('ssh://git@host.example/a/b.git/'), 'host.example/a/b');
  assert.equal(L.originSpelling('git@host.example:a/b.git'), 'host.example/a/b');
  assert.equal(L.originSpelling('/srv/git/b.git'), null);
  assert.equal(L.originSpelling('../b'), null);
  assert.equal(L.originSpelling('file:///srv/git/b.git'), null);
  assert.equal(L.originSpelling('C:\\work\\b'), null);
  assert.equal(L.originSpelling(''), null);
  assert.equal(L.originSpelling(null), null);
});

// ---- the worktree of a lease -----------------------------------------------------------------------------

test('a new lease stores no worktree, and set --worktree checks the path and stores nothing', () => {
  const w = world('tool');
  const wt = join(tmp('jarl-wt-'), 'tool-wt');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'jarl/1-a', wt);
  neu(w.hub, 'a', '--repo', 'tool');
  const r = run(w.hub, ['set', '1', 'in-progress', 'go', '--branch', 'jarl/1-a', '--worker', 'w1', '--worktree', wt]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /note: 1 --worktree was checked and is not recorded/);
  assert.doesNotMatch(w.issue(1), /\*\*Worktree:\*\*/);
  assert.match(w.log(), /1 → in-progress · go · branch jarl\/1-a · model test-model · worker w1\n/);
  assert.doesNotMatch(w.log(), /worktree/);
  assert.equal(JSON.parse(jarl(w.hub, 'show', '1', '--json')).where.worktrees[0].path, wt);
  assert.match(jarl(w.hub, 'show', '1'), new RegExp(`^worktree of tool on jarl/1-a: ${escaped(wt)}$`, 'm'));
});

test('set --worktree through the command line refuses a wrong path and writes nothing, while the record library accepts and stores nothing', () => {
  const w = world('tool');
  const parent = tmp('jarl-wt-');
  const good = join(parent, 'good');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'jarl/1-a', good);
  const wrongBranch = join(parent, 'wrong-branch');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'jarl/9-other', wrongBranch);
  const plain = join(parent, 'plain');
  mkdirSync(plain);
  neu(w.hub, 'a', '--repo', 'tool');
  const before = readFileSync(join(w.hub, '.jarl', 'log.md'), 'utf8');
  const lease = ['set', '1', 'in-progress', 'go', '--branch', 'jarl/1-a', '--worker', 'w1', '--worktree'];
  assert.match(refuses(w.hub, ...lease, plain), /--worktree .*plain'? is not a worktree of tool/, 'quoted where the path holds a backslash');
  assert.match(refuses(w.hub, ...lease, wrongBranch), /--worktree .*wrong-branch'? has jarl\/9-other checked out, not jarl\/1-a, the branch of the lease/);
  assert.match(refuses(w.hub, ...lease, w.tool), /has main checked out, not jarl\/1-a/);
  assert.equal(readFileSync(join(w.hub, '.jarl', 'log.md'), 'utf8'), before, 'a refused call writes nothing');
  assert.match(w.issue(1), /^\*\*Status:\*\* open$/m);
  // A path that does not exist is not checked; the right worktree passes.
  assert.equal(run(w.hub, [...lease, join(parent, 'not-yet')]).status, 0);
  assert.equal(run(w.hub, [...lease, good]).status, 0);
  // The record library, which composers call, accepts the key and stores nothing, with no refusal.
  R.setStatus(w.hub, '1', 'open', 'back', {});
  const out = R.setStatus(w.hub, '1', 'in-progress', 'again', { branch: 'jarl/1-a', worker: 'w2', worktree: plain });
  assert.equal(out.status, 'in-progress');
  assert.equal(out.worktree, undefined);
  assert.doesNotMatch(w.issue(1), /\*\*Worktree:\*\*/);
  assert.doesNotMatch(w.log(), /worktree/);
});

test('the worktree of a lease is found by its branch in every state git can report, including one it lists as prunable', () => {
  const w = world('tool');
  const parent = tmp('jarl-wt-');
  neu(w.hub, 'a', '--repo', 'tool');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-a', '--worker', 'w1');
  const stateOf = () => JSON.parse(jarl(w.hub, 'show', '1', '--json')).where.worktrees[0];
  assert.equal(stateOf().state, 'none');
  assert.match(jarl(w.hub, 'show', '1'), /^no worktree of tool holds jarl\/1-a$/m);
  const wt = join(parent, 'wt');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'jarl/1-a', wt);
  assert.deepEqual([stateOf().state, stateOf().path], ['here', wt]);
  // Its directory goes while the directory around it stays: git lists it as prunable, and it is gone.
  renameSync(wt, join(parent, 'wt-away'));
  assert.equal(stateOf().state, 'gone');
  assert.match(jarl(w.hub, 'show', '1'), new RegExp(`^worktree of tool on jarl/1-a: ${escaped(wt)} \\(gone\\)$`, 'm'));
  // The directory around it goes too: git lists it, and this machine cannot see it.
  const deep = join(parent, 'deep');
  const inner = join(deep, 'wt2');
  git(w.tool, 'worktree', 'prune');
  git(w.tool, 'worktree', 'add', '-q', '-f', inner, 'jarl/1-a');
  renameSync(deep, join(parent, 'deep-away'));
  assert.equal(stateOf().state, 'invisible');
  assert.match(jarl(w.hub, 'show', '1'), /\(listed by git, not visible from here\)$/m);
  // Locked with a reason, and out of sight: elsewhere.
  renameSync(join(parent, 'deep-away'), deep);
  git(w.tool, 'worktree', 'lock', '--reason', 'a container', inner);
  renameSync(deep, join(parent, 'deep-away'));
  const elsewhere = stateOf();
  assert.deepEqual([elsewhere.state, elsewhere.reason], ['elsewhere', 'a container']);
  assert.match(jarl(w.hub, 'show', '1'), /\(elsewhere: a container\)$/m);
});

test('a lease that holds a Worktree field keeps it and is read as it was written, until it ends', () => {
  const w = world('tool');
  const parent = tmp('jarl-wt-');
  const wt = join(parent, 'wt');
  git(w.tool, 'worktree', 'add', '-q', '-b', 'jarl/1-a', wt);
  neu(w.hub, 'a', '--repo', 'tool');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-a', '--worker', 'w1');
  const file = join(w.hub, '.jarl', 'issues', readdirSync(join(w.hub, '.jarl', 'issues'))[0]);
  writeFileSync(file, w.issue(1).replace(/^(\*\*Since:\*\* .*)$/m, `$1\n**Worktree:** ${wt}`));
  assert.doesNotMatch(jarl(w.hub, 'show', '1'), /^worktree of /m, 'a stored worktree is the header\'s own line');
  jarl(w.hub, 'set', '1', 'in-progress', 'again', '--model', 'm2');
  assert.match(w.issue(1), new RegExp(`^\\*\\*Worktree:\\*\\* ${escaped(wt)}$`, 'm'), 'a lease move that names no worktree keeps the field');
  renameSync(wt, join(parent, 'wt-away'));
  assert.match(jarl(w.hub, 'status'), new RegExp(`stale 1 · worktree gone: ${escaped(wt)}`));
  jarl(w.hub, 'set', '1', 'open', 'back');
  assert.doesNotMatch(w.issue(1), /\*\*Worktree:\*\*/, 'leaving in-progress removes it');
});

// ---- the views -------------------------------------------------------------------------------------

test('status --group repo prints where each repository is, its base and whether its checkout is on it, on stdout only, and writes nothing', () => {
  const w = world('tool', 'lib');
  neu(w.hub, 'a', '--repo', 'tool');
  neu(w.hub, 'b', '--repo', 'lib');
  neu(w.hub, 'c');
  git(w.lib, 'checkout', '-q', '-b', 'topic');
  const snapshot = () => ['log.md', 'repos.md'].map((f) => readFileSync(join(w.hub, '.jarl', f), 'utf8')).concat(readdirSync(join(w.hub, '.jarl', 'issues')).map((f) => readFileSync(join(w.hub, '.jarl', 'issues', f), 'utf8')));
  const before = snapshot();
  const r = run(w.hub, ['status', '--group', 'repo']);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^where each repository is on this machine:$/m);
  assert.match(r.stdout, new RegExp(`^ {2}tool {2}${escaped(w.tool)} · base main · on main$`, 'm'));
  assert.match(r.stdout, new RegExp(`^ {2}lib {2}${escaped(w.lib)} · base main · WARNING: its checkout is on topic, not on its base$`, 'm'));
  assert.match(r.stdout, new RegExp(`^ {2}hub {2}${escaped(w.hub)} · on main$`, 'm'));
  const json = JSON.parse(jarl(w.hub, 'status', '--group', 'repo', '--json')).by.where;
  assert.deepEqual(json.lib, { name: 'lib', path: w.lib, state: 'here', base: 'main', current: 'topic', onBase: false });
  assert.equal(json.tool.onBase, true);
  assert.equal(json.hub.base, null);
  assert.deepEqual(snapshot(), before, 'nothing resolved is written');
  assert.doesNotMatch(jarl(w.hub, 'status'), /where each repository/, 'only --by repo prints it');
});

test('show prints where a repository written as a name is, on stdout only, and writes nothing', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  const before = w.log() + w.issue(1) + w.decl();
  const r = run(w.hub, ['show', '1']);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, new RegExp(`^repository tool is at ${escaped(w.tool)}$`, 'm'));
  assert.deepEqual(JSON.parse(run(w.hub, ['show', '1', '--json']).stdout).where, { repos: [{ value: 'tool', name: 'tool', path: w.tool, state: 'here' }], worktrees: [] });
  assert.equal(w.log() + w.issue(1) + w.decl(), before);
  // A repository written as a path says nothing more than its value.
  repoAt(join(w.hub, 'sub'));
  neu(w.hub, 'p', '--repo', './sub');
  assert.doesNotMatch(jarl(w.hub, 'show', '2'), /^repository /m);
});

test('merged names the repository the way the Repo field does, and the merge line follows it', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  const sha = git(w.tool, 'rev-parse', '--short', 'HEAD');
  const r = run(w.hub, ['merged', '1', '--sha', sha, '--ci', 'none', '--keep', '--repo', join(w.tool, 'tool.txt')]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(w.issue(1), new RegExp(`^\\*\\*Merged:\\*\\* ${sha} in tool$`, 'm'));
  assert.match(w.log(), new RegExp(`1 merged ${sha} in tool · CI none`));
  assert.equal(L.mergedOf(L.findIssue(w.hub, '1')).repo, 'tool');
  assert.equal(L.repoOf(w.hub, L.mergedOf(L.findIssue(w.hub, '1')).repo), w.tool);
});

test('import --repo declares nothing on a dry run, and once when it files', () => {
  const w = world('tool');
  const dir = tmp('report-2026-10-01-');
  writeFileSync(join(dir, 'findings.json'), JSON.stringify([{ id: 'f-1', kind: 'defect', priority: 'high', title: 'a defect', where: 'x:1', evidence: 'e', proposal: 'p', effort: 'S' }]));
  const file = join(dir, 'findings.json');
  jarl(w.hub, 'import', file, '--source', 'core/research/2026-10-01-x', '--repo', 'tool', '--dry-run');
  assert.equal(existsSync(join(w.hub, '.jarl', 'repos.md')), false);
  assert.equal(existsSync(join(w.hub, '.jarl', 'profile.json')), false);
  jarl(w.hub, 'import', file, '--source', 'core/research/2026-10-01-x', '--repo', '../tool');
  assert.match(w.issue(1), /^\*\*Repo:\*\* tool$/m);
  assert.equal(w.decl().split('\n').filter((l) => l.startsWith('- **')).length, 1);
});

test('the files and the leases of a loop are never given a machine\'s path by a name', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', '../tool', '--files', 'tool/src/a.mjs');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-a', '--worker', 'w1');
  const everything = [w.log(), w.decl(), w.issue(1)].join('\n');
  assert.doesNotMatch(everything, new RegExp(escaped(w.parent)));
  assert.doesNotMatch(everything, new RegExp(escaped(dirname(w.parent))));
});

// ---- a bare-word path keeps pointing where it pointed ------------------------------------------------------------------

// api, its merge is recorded with that word, and a different repository named api stands beside the loop. A branch of the
// same name is in both, so a reader that picks the wrong one deletes the wrong branch.
function nestedWorld() {
  const w = world('lib');
  const api = repoAt(join(w.hub, 'api'), { commits: [['api.txt', 'api\n']] });
  git(api, 'checkout', '-q', '-b', 'jarl/1-x');
  writeFileSync(join(api, 'w.txt'), 'w\n');
  git(api, 'add', '-A');
  git(api, 'commit', '-qm', 'work');
  git(api, 'checkout', '-q', 'main');
  git(api, 'merge', '-q', '--no-ff', '-m', 'merge', 'jarl/1-x');
  const sha = git(api, 'rev-parse', '--short', 'HEAD');
  const sibling = repoAt(join(w.parent, 'api'), { commits: [['sibling.txt', 'sibling\n']] });
  git(sibling, 'branch', 'jarl/1-x');
  fileThreeDigits(w.hub, 'nested work');
  const first = join(w.hub, '.jarl', 'issues', readdirSync(join(w.hub, '.jarl', 'issues')).find((f) => f.startsWith('001-')));
  writeFileSync(first, readFileSync(first, 'utf8').replace(/^(\*\*Files:\*\*.*)$/m, '$1\n**Repo:** api'));
  R.setStatus(w.hub, '001', 'in-progress', '', { branch: 'jarl/1-x', worker: 'w1' });
  fileThreeDigits(w.hub, 'second');
  R.setStatus(w.hub, '002', 'in-progress', '', { branch: 'jarl/2-y', worker: 'w2' });
  R.addEvidence(w.hub, '002', undefined, { line: 1, ran: 't', saw: 'ok' });
  R.review(w.hub, '002', 'approve', 'read the diff, nothing found here', { by: 'rev' });
  R.recordMerged(w.hub, '001', { sha, ci: 'green', repo: 'api' });
  assert.match(w.issue(1), new RegExp(`^\\*\\*Merged:\\*\\* ${sha} in api$`, 'm'));
  return { ...w, api, sibling, sha };
}
const branchesOf = (dir) => git(dir, 'branch', '--list', '--format=%(refname:short)').split('\n');

test('every command that acts on a name that does not resolve refuses it with the fix, merged with and without --repo among them, and the views mark it', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  for (const emptyDirectoryThere of [false, true]) {
    renameSync(w.tool, `${w.tool}-moved`);
    if (emptyDirectoryThere) mkdirSync(w.tool);
    const fix = `put its checkout, or a symlink to it, at ${join(w.parent, 'tool')}`;
    const before = w.log() + w.issue(1);
    for (const args of [['merged', '1', '--sha', 'abcd1234', '--ci', 'green'], ['merged', '1', '--sha', 'abcd1234', '--repo', 'tool'], ['scope', '1', '--branch', 'jarl/1-x'], ['branches', '--repo', 'tool'], ['resume', '--repo', 'tool']]) {
      assert.match(refuses(w.hub, ...args), new RegExp(escaped(fix)), args.join(' '));
    }
    assert.equal(w.log() + w.issue(1), before, 'a refused call writes nothing');
    for (const view of [['branches'], ['status', '--group', 'repo'], ['show', '1']]) assert.equal(run(w.hub, view).status, 0, view.join(' '));
    assert.match(jarl(w.hub, 'status', '--group', 'repo'), /the repository tool is not on this machine/);
    if (emptyDirectoryThere) renameSync(w.tool, `${w.tool}-empty`);
    renameSync(`${w.tool}-moved`, w.tool);
  }
});

test('the merge cleanup deletes only in a checkout whose root commits were compared and found equal', () => {
  // Verified: the branch goes.
  let w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  git(w.tool, 'branch', 'jarl/1-x');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  assert.match(jarl(w.hub, 'merged', '1', '--sha', git(w.tool, 'rev-parse', '--short', 'HEAD')), /removed the branch jarl\/1-x/);
  assert.equal(branchesOf(w.tool).includes('jarl/1-x'), false);
  // A shallow clone of a different repository under the name: unverified, so nothing is deleted.
  w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  renameSync(w.tool, join(w.parent, 'tool-real'));
  const full = repoAt(join(tmp('jarl-full-'), 'other'), { commits: [['o.txt', 'one\n'], ['p.txt', 'two\n']] });
  git(w.parent, 'clone', '-q', '--depth', '1', `file://${full}`, join(w.parent, 'tool'));
  git(w.tool, 'branch', 'jarl/1-x');
  const out = jarl(w.hub, 'merged', '1', '--sha', git(w.tool, 'rev-parse', '--short', 'HEAD'));
  assert.match(out, /kept jarl\/1-x — the checkout under the name tool is not verified as that repository \(unverified: a shallow checkout cannot show its root commits\), so nothing is deleted in it/);
  assert.equal(branchesOf(w.tool).includes('jarl/1-x'), true);
  // A shallow clone of the right repository is unverified too, and keeps everything.
  w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  renameSync(w.tool, join(w.parent, 'tool-real'));
  git(w.parent, 'clone', '-q', '--depth', '1', `file://${join(w.parent, 'tool-real')}`, join(w.parent, 'tool'));
  git(w.tool, 'branch', 'jarl/1-x');
  assert.match(jarl(w.hub, 'merged', '1', '--sha', git(w.tool, 'rev-parse', '--short', 'HEAD')), /kept jarl\/1-x — .*not verified/);
  assert.equal(branchesOf(w.tool).includes('jarl/1-x'), true);
});

test('merged refuses to act when the checkout under a name holds none of the declared root commits, and deletes no branch', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  git(w.tool, 'branch', 'jarl/1-x');
  jarl(w.hub, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-x', '--worker', 'w1');
  const sha = git(w.tool, 'rev-parse', '--short', 'HEAD');
  renameSync(w.tool, join(w.parent, 'tool-real'));
  const other = repoAt(join(w.parent, 'tool'), { commits: [['other.txt', 'another repository\n']] });
  git(other, 'branch', 'jarl/1-x');
  const before = w.log() + w.issue(1);
  assert.match(refuses(w.hub, 'merged', '1', '--sha', sha, '--ci', 'green'), /is another repository than tool/);
  assert.match(refuses(w.hub, 'merged', '1', '--sha', sha, '--ci', 'green', '--repo', 'tool'), /is another repository than tool/);
  assert.equal(w.log() + w.issue(1), before, 'nothing was written');
  assert.equal(branchesOf(other).includes('jarl/1-x'), true);
});

// ---- a value that names no repository is refused ----------------------------------------------------------------

test('a path that does not exist, and a value with a line break or the log\'s separator, are refused naming the value, and store nothing', () => {
  const w = world('tool');
  neu(w.hub, 'a');
  for (const [given, pattern] of [
    ['../alpha', /--repo "\.\.\/alpha"/],
    ['./subx', /--repo "\.\/subx"/],
    ['./tool\n./x', /--repo '.*\\n.*' is on more than one line/],
    ['tool · x', /--repo "tool · x" is on more than one line or holds the log's separator/],
  ]) {
    for (const args of [['field', '1', 'Repo', given], ['new', 'b', '--tier', 'light', '--repo', given]]) {
      const said = refuses(w.hub, ...args);
      assert.match(said, pattern, JSON.stringify(given));
      assert.match(said, /not a git repository|more than one line/);
    }
  }
  assert.doesNotMatch(w.issue(1), /\*\*Repo:\*\*/);
  assert.equal(existsSync(join(w.hub, '.jarl', 'repos.md')), false);
  assert.equal(JSON.parse(jarl(w.hub, 'list', '--all', '--json')).length, 1, 'no issue was filed');
});

// ---- declarations -----------------------------------------------------------------------------------------------

test('the declaration file opens with its fixed text', () => {
  const w = world('tool');
  neu(w.hub, 'a', '--repo', 'tool');
  const text = readFileSync(join(w.hub, '.jarl', 'repos.md'), 'utf8');
  assert.ok(text.startsWith('# Repositories\n\nEach line declares a repository that an issue names by name: its root commits, its origin as found, its base branch, and no path. Jarl writes this file and nothing else does. A name stands for the checkout beside the main checkout of the loop.\n\n- **tool** · '));
  assert.equal(text, `${L.REPOS_HEADER}- **tool** · roots ${roots(w.tool).join(', ')} · origin none · base main\n`);
});

test('a checkout with no branch is declared with no base, and says so', () => {
  const w = world('tool');
  git(w.tool, 'checkout', '-q', '--detach');
  const r = neu(w.hub, 'a', '--repo', 'tool');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /note: tool has no branch checked out, so it is declared with no base — name one with jarl\.mjs base tool "<branch>"/);
  assert.match(w.decl(), /^- \*\*tool\*\* · roots [0-9a-f]{40} · origin none · base none$/m);
  assert.equal(L.declaredRepos(w.hub).get('tool').base, null);
  assert.equal(jarl(w.hub, 'base', 'tool', 'main'), 'tool base: main (was none)');
});

test('a name written in another case is the one declared name when the disk ignores case', (t) => {
  const w = world('tool');
  if (!existsSync(join(w.parent, 'TOOL'))) { t.skip('this disk tells TOOL from tool'); return; }
  neu(w.hub, 'a', '--repo', 'tool');
  const r = neu(w.hub, 'b', '--repo', 'TOOL');
  assert.equal(r.status, 0, r.stderr);
  assert.match(w.issue(2), /^\*\*Repo:\*\* tool$/m);
  assert.equal(w.decl().split('\n').filter((l) => l.startsWith('- **')).length, 1);
});

test('a loop outside any repository is told apart without starting git, and a loop inside one still asks it', { skip: process.platform === 'win32' && 'a stand-in named git needs a shebang, and Windows runs none' }, () => {
  const top = mkdtempSync(join(tmpdir(), 'jarl-no-repo-'));
  // Only meaningful when no repository holds the temporary directory: a working tree above it would rightly be asked.
  if (spawnSync('git', ['rev-parse', '--git-dir'], { cwd: top, encoding: 'utf8', timeout: SPAWN_TIMEOUT }).status === 0) return;
  const bin = join(top, 'bin');
  mkdirSync(bin);
  const log = join(top, 'git-calls');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nPATH='${process.env.PATH}'\nexec git "$@"\n`, { mode: 0o755 });
  const asked = (dir, cmd) => { writeFileSync(log, ''); const r = spawnSync(process.execPath, [SCRIPT, ...cmd, '--root', dir], { encoding: 'utf8', timeout: SPAWN_TIMEOUT, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }); assert.equal(r.status, 0, r.stderr); return readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('rev-parse')); };
  const outside = join(top, 'plain');
  mkdirSync(outside);
  jarl(outside, 'init', 'a goal');
  jarl(outside, 'new', 'one', '--acceptance', '[read] it works');
  assert.deepEqual(asked(outside, ['brief', '1', '--role', 'reviewer']), [], 'no process was started to ask');
  assert.deepEqual(asked(outside, ['resume']), [], 'nor by a view that reads the checkout');
  const repo = join(top, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  jarl(repo, 'init', 'a goal');
  jarl(repo, 'new', 'one', '--acceptance', '[read] it works');
  assert.ok(asked(repo, ['brief', '1', '--role', 'reviewer']).length >= 1, 'inside a repository git is asked');
});

test('a --repo given as a link into a repository is told from a directory outside any: the link is followed before looking for one', () => {
  const w = world();
  const repo = repoAt(join(tmp('jarl-real-'), 'checkout'));
  mkdirSync(join(repo, 'sub'));
  const link = join(w.parent, 'link-into-sub');
  symlinkSync(join(repo, 'sub'), link, 'junction');   // a junction on Windows: no privilege needed
  const r = neu(w.hub, 'linked', '--repo', link);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /not a git repository/);
});

test('a directory named .git that holds no repository is no repository: git is not started to find that out', { skip: process.platform === 'win32' && 'a stand-in named git needs a shebang, and Windows runs none' }, () => {
  const top = mkdtempSync(join(tmpdir(), 'jarl-empty-git-'));
  if (spawnSync('git', ['rev-parse', '--git-dir'], { cwd: top, encoding: 'utf8', timeout: SPAWN_TIMEOUT }).status === 0) return;   // a working tree above the temporary directory would rightly be asked
  const bin = join(top, 'bin');
  mkdirSync(bin);
  const log = join(top, 'git-calls');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nPATH='${process.env.PATH}'\nexec git "$@"\n`, { mode: 0o755 });
  const root = join(top, 'checkout');
  mkdirSync(join(root, '.git'), { recursive: true });
  jarl(root, 'init', 'a goal');
  jarl(root, 'new', 'one', '--acceptance', '[read] it works');
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [SCRIPT, 'brief', '1', '--role', 'reviewer', '--root', root], { encoding: 'utf8', timeout: SPAWN_TIMEOUT, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('rev-parse')), []);
});

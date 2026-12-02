// The texts an installed agent reads say what the code does: the command the skill names exists where the install puts
// it, the command reference lists the commands and flags of the command table and nothing else, the record's file list
// is the list of paths the tool writes, discovery finds a loop where the texts say it does, and the MCP tools are
// described as they behave. Each test runs the real tool or reads the real table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SCRIPT, SKILL_DIR, SPAWN_TIMEOUT, gitRepo, jarl, loop, refuses, run, skillFiles, skillLines, skillText } from './helpers.mjs';
import { LEFT_THE_FAMILY } from './left-the-family.mjs';

const J = await import('../jarl.mjs');
const { COMMAND_FLAGS, INTERNAL_COMMANDS, MUTATING, USAGE } = J;
const mcp = await import('../jarl-mcp.mjs');
const { RECORD_API } = await import('../record.mjs');
const { renderSplit } = await import('../lib/gate.mjs');

const PLUGIN = resolve(SKILL_DIR, '..', '..');
const readRoot = (path) => readFileSync(join(PLUGIN, path), 'utf8');
const publicCommands = Object.keys(COMMAND_FLAGS).filter((c) => !INTERNAL_COMMANDS.includes(c));
const node = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: SPAWN_TIMEOUT, ...opts });

// ---- the literal command and the install -------------------------------------------------------------------------

test('SKILL.md names the script by the directory it was read from, and the plugin directory it names exists', () => {
  const skill = skillText('SKILL.md');
  assert.ok(skill.includes('node "<skill dir>/scripts/jarl.mjs" <command>'));
  const plugin = /`\$\{CLAUDE_PLUGIN_ROOT\}\/(skills\/jarl)`/.exec(skill);
  assert.ok(plugin, 'SKILL.md says where <skill dir> is in a plugin install');
  assert.ok(existsSync(join(PLUGIN, plugin[1], 'SKILL.md')), 'the plugin directory holds the skill');
  assert.ok(existsSync(join(PLUGIN, plugin[1], 'scripts', 'jarl.mjs')), 'the plugin directory holds the script');
  for (const text of [...skillFiles().map(skillText), readRoot('README.md'), readRoot('CLAUDE.md')]) {
    assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT:-/, 'no form that falls back to a directory under the plugin root');
    assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT\}?\/scripts\//, 'no scripts/ directly under the plugin root');
  }
});

test('the README copies the whole skills/jarl/ directory for a drop-in, never the single SKILL.md', () => {
  const readme = readRoot('README.md');
  assert.doesNotMatch(readme, /\.(?:agents|cursor|claude)\/skills\/jarl\/SKILL\.md/);
  for (const target of ['~/.agents/skills/jarl/', '.agents/skills/jarl/', '~/.cursor/skills/jarl/', '.cursor/skills/jarl/']) {
    assert.ok(readme.includes(`\`${target}\``), `the README names ${target}`);
  }
  assert.equal(readme.match(/copy the whole `skills\/jarl\/` directory/gi).length, 2, 'Codex and Cursor both copy the whole directory');
});

test('a drop-in copy of skills/jarl/ runs its own command and starts its own MCP server', () => {
  const home = mkdtempSync(join(tmpdir(), 'jarl-dropin-'));
  const copy = join(home, '.agents', 'skills', 'jarl');
  mkdirSync(join(home, '.agents', 'skills'), { recursive: true });
  cpSync(SKILL_DIR, copy, { recursive: true });
  assert.deepEqual(readdirSync(join(copy, 'references')).sort(), readdirSync(join(SKILL_DIR, 'references')).sort(), 'the references travel with the copy');
  const script = join(copy, 'scripts', 'jarl.mjs');
  assert.match(node([script, '--help']).stdout, /^usage: jarl\.mjs "<a-jarl-command>"/);
  const { dir } = gitRepo({ prefix: 'jarl-dropin-repo-' });
  assert.equal(node([script, 'init', 'a goal', '--by', 'jarl', '--root', dir]).status, 0);
  assert.match(node([script, 'status', '--root', dir]).stdout, /^goal: a goal/);
  const server = node([join(copy, 'scripts', 'jarl-mcp.mjs')], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n` });
  assert.match(server.stdout, /"instructions"/);
});

// ---- the command reference and the help text agree with the command table ---------------------------------------

// The commands the reference's table names, with every flag its synopses write: one backtick span of the first column
// is one synopsis, and a span starts with the command.
function referenceFlags() {
  const md = skillText('references/commands.md');
  const table = md.slice(md.indexOf('## The commands'), md.indexOf('## The command line'));
  const out = {};
  for (const row of table.split('\n').filter((l) => l.startsWith('| `'))) {
    const first = row.slice(2).split(/(?<!\\)\|/)[0];
    for (const [, span] of first.matchAll(/`([^`]+)`/g)) {
      const name = /^[a-z]+/.exec(span)?.[0];
      assert.ok(name, `a synopsis starts with its command: ${span}`);
      out[name] ??= new Set();
      for (const [, flag] of span.matchAll(/--([a-z][a-z-]*)/g)) out[name].add(flag);
    }
  }
  return out;
}

test('commands.md names every command of the table with every flag it takes, and nothing the table lacks', () => {
  const documented = referenceFlags();
  assert.deepEqual(Object.keys(documented).sort(), [...publicCommands].sort(), 'the commands of the reference and of the table');
  for (const command of publicCommands) {
    assert.deepEqual([...documented[command]].sort(), Object.keys(COMMAND_FLAGS[command]).sort(), `the flags of ${command}`);
  }
});

test('the help text writes every flag of a command in that command\'s synopsis, and no other', () => {
  const blocks = mcp.usageBlocks(USAGE);
  for (const command of publicCommands) {
    const written = new Set([...blocks[command].synopsis.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]));
    assert.deepEqual([...written].sort(), Object.keys(COMMAND_FLAGS[command]).sort(), `the synopsis of ${command}`);
  }
});

test('the brief help and the commands reference say the same of a finding the issue file has no entry for', () => {
  const help = mcp.usageBlocks(USAGE).brief.description;
  const md = skillText('references/commands.md');
  const row = md.split('\n').find((l) => l.startsWith('| `brief <id>'));
  assert.ok(row, 'the reference has the brief row');
  for (const [name, text] of [['help', help], ['reference', row]]) {
    assert.match(text, /log's line holds/, `${name} says the finding shows as the log's line holds it`);
    assert.match(text, /first line and a count of the lines left out/, `${name} says what is shown of a text of several lines`);
  }
  assert.match(help, /a finding the issue file has no entry for: it shows as the log's line holds it/, 'the help names the finding whose file entry is gone');
  assert.match(row, /where the issue's Reviews section holds that verdict's entry, else as the log's line holds them/, 'the reference names the same case');
  assert.doesNotMatch(help, /every part whole\./, 'the help does not claim every part is whole without the exception');
});

test('the repositories reference ties a takeover to the goal\'s limit, not to a fixed number of rounds', () => {
  const md = skillText('references/repositories.md');
  assert.doesNotMatch(md, /takeover after three rounds/i);
  assert.match(md, /A takeover, after as many red rounds as the goal's limit allows \(three unless it says otherwise\), is a handover too\./);
});

test('ask without --kind says, on stderr, that it filed the question as stuck, the default kind', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-ask-note-' });
  jarl(dir, 'init', 'g');
  const r = run(dir, ['ask', 'which way?', '--by', 'jarl']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /asked as stuck, the default kind/);
  assert.match(USAGE, /of kind stuck unless --kind says otherwise/);
  assert.doesNotMatch(run(dir, ['ask', 'another', '--kind', 'stop', '--by', 'jarl']).stderr, /default kind/);
});

test('ask takes --kind as an option that defaults to stuck, as the reference writes it', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-ask-' });
  jarl(dir, 'init', 'g');
  assert.match(jarl(dir, 'ask', 'which way?'), /^asked a-1$/);
  assert.match(jarl(dir, 'status', '--json'), /"questions": 1/);
  const asks = readFileSync(join(dir, '.jarl', 'asks.md'), 'utf8');
  assert.match(asks, /stuck/);
  assert.match(skillText('references/commands.md'), /\| `ask "<text>" \[--kind stop\\\|stuck\\\|lower\\\|charter\\\|ratify\\\|escalation\\\|rule\]/);
});

test('close --force closes with issues still open, as the reference says, and refuses without it', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-close-' });
  jarl(dir, 'init', 'g');
  jarl(dir, 'new', 'still open', '--acceptance', '[read] it works');
  assert.match(refuses(dir, 'close'), /still open or in progress.*close --force removes it with them\)\njarl\.mjs ask "<question-for-the-owner>" --by test-writer\n$/);
  assert.match(jarl(dir, 'close', '--force'), /^removed /);
  assert.equal(existsSync(join(dir, '.jarl')), false);
});

// ---- branches reads every repository the loop names, and next prints the ready issues ----------------------------

test('branches without --repo reads the loop\'s repository, every repository an unfinished issue names and every one where a not dropped issue records a Branch; --repo narrows it to one', () => {
  const main = gitRepo({ prefix: 'jarl-docs-br-' });
  const open = gitRepo({ prefix: 'jarl-docs-br-open-' });
  const kept = gitRepo({ prefix: 'jarl-docs-br-kept-' });
  const dropped = gitRepo({ prefix: 'jarl-docs-br-dropped-' });
  for (const [repo, branch] of [[open, 'jarl/1-a'], [kept, 'jarl/2-b'], [dropped, 'jarl/3-c']]) {
    repo.g('checkout', '-q', '-b', branch);
    writeFileSync(join(repo.dir, 'b.txt'), 'b\n');
    repo.g('add', '-A'); repo.g('commit', '-qm', 'work');
    repo.g('checkout', '-q', 'feature');
  }
  jarl(main.dir, 'init', 'g');
  for (const [title, repo] of [['one', open], ['two', kept], ['three', dropped]]) jarl(main.dir, 'new', title, '--acceptance', '[read] it works', '--repo', repo.dir);
  jarl(main.dir, 'set', '2', 'in-progress', 'go', '--branch', 'jarl/2-b', '--worker', 'w');
  jarl(main.dir, 'set', '2', 'deferred', 'later');
  jarl(main.dir, 'set', '3', 'in-progress', 'go', '--branch', 'jarl/3-c', '--worker', 'w');
  jarl(main.dir, 'set', '3', 'dropped', 'not needed');
  const all = jarl(main.dir, 'branches');
  assert.match(all, /jarl\/1-a/, 'a repository an open issue names');
  assert.match(all, /jarl\/2-b/, 'a repository where a deferred issue records a Branch');
  assert.doesNotMatch(all, /jarl\/3-c/, 'a repository only a dropped issue records a Branch in is not read');
  const one = jarl(main.dir, 'branches', '--repo', kept.dir);
  assert.match(one, /jarl\/2-b/);
  assert.doesNotMatch(one, /jarl\/1-a/, '--repo reads that one repository alone');
});

test('next prints the issues ready to start and the groups only with --all, as the texts say', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-next-' });
  jarl(dir, 'init', 'g');
  jarl(dir, 'new', 'ready one', '--acceptance', '[read] it works', '--files', 'a.mjs');
  jarl(dir, 'new', 'waits', '--acceptance', '[read] it works', '--files', 'b.mjs', '--after', '1');
  const ready = jarl(dir, 'next');
  assert.match(ready, /ready one/);
  assert.doesNotMatch(ready, /waits/);
  assert.match(jarl(dir, 'next', '--all'), /waits/);
  assert.match(skillText('references/commands.md'), /`next \[--limit n\] \[--all\] \[--slice <coordinator>\]` \| only the open issues ready to start/);
  assert.match(mcp.buildTools().find((t) => t.name === 'jarl_next').description, /ready to start/);
});

// ---- who counts as self ------------------------------------------------------------------------------------------

test('self is --by self, anyone who held the issue\'s lease across takeovers, and the workers of other issues on the same Branch', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-self-' });
  jarl(dir, 'init', 'g');
  jarl(dir, 'new', 'one', '--acceptance', '[read] it works', '--files', 'a.txt');
  jarl(dir, 'new', 'two', '--acceptance', '[read] it works', '--files', 'b.txt');
  jarl(dir, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-shared', '--worker', 'w1');
  jarl(dir, 'set', '2', 'in-progress', 'go', '--branch', 'jarl/1-shared', '--worker', 'w2');
  jarl(dir, 'set', '1', 'open', 'takeover');
  jarl(dir, 'set', '1', 'in-progress', 'again', '--branch', 'jarl/1-shared', '--worker', 'w3');
  const findings = 'read the diff and found nothing wrong';
  for (const by of ['self', 'w1', 'w2', 'w3']) assert.match(refuses(dir, 'review', '1', 'approve', '--by', by, findings), /self-approve/, by);
  assert.match(jarl(dir, 'review', '1', 'approve', '--by', 'stranger', findings), /\(fresh\)/);
  const reference = skillText('references/commands.md');
  assert.match(reference, /`self` \(`--by self`, or anyone who has held this issue's lease/);
  assert.match(USAGE, /self for "self" or anyone who has held the issue's lease/);
});

// ---- discovery ---------------------------------------------------------------------------------------------------

test('a loop is found at the root of a checkout and never in a subdirectory, which root, --root or JARL_ROOT reach', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-find-' });
  const sub = join(dir, 'releases', 'x');
  mkdirSync(sub, { recursive: true });
  jarl(sub, 'init', 'a loop in a subdirectory');
  const status = (cwd, args = [], env = {}) => spawnSync(process.execPath, [SCRIPT, 'status', ...args], { cwd, encoding: 'utf8', timeout: SPAWN_TIMEOUT, env: { ...process.env, ...env } });
  assert.doesNotMatch(status(sub).stdout, /^goal:/, 'not found from inside the subdirectory that holds it');
  assert.doesNotMatch(status(dir).stdout, /^goal:/, 'not found from the checkout root above it');
  assert.match(status(dir, ['--root', sub]).stdout, /^goal: a loop in a subdirectory/);
  assert.match(status(dir, [], { JARL_ROOT: sub }).stdout, /^goal: a loop in a subdirectory/, 'the command line reads JARL_ROOT');
  assert.match(mcp.callTool('jarl_status', {}, { JARL_ROOT: sub }, dir).content[0].text, /^goal: a loop in a subdirectory/, 'a tool call reaches it through the server\'s JARL_ROOT');
  assert.doesNotMatch(mcp.callTool('jarl_status', {}, {}, sub).content[0].text, /^goal:/, 'a tool call finds nothing from inside the subdirectory');
  jarl(dir, 'init', 'a loop at the root');
  mkdirSync(join(dir, 'deep', 'er'), { recursive: true });
  assert.match(status(join(dir, 'deep', 'er')).stdout, /^goal: a loop at the root/, 'found from below the checkout root');
  const worktree = join(mkdtempSync(join(tmpdir(), 'jarl-docs-wt-')), 'wt');
  spawnSync('git', ['-C', dir, 'worktree', 'add', '-q', '-b', 'side', worktree], { encoding: 'utf8', timeout: SPAWN_TIMEOUT });
  assert.match(status(worktree).stdout, /^goal: a loop at the root/, 'found from a worktree that holds none, at the root of its main checkout');
  for (const text of [skillText('SKILL.md'), skillText('references/commands.md'), readRoot('README.md')]) assert.match(text, /never (?:looks )?in a subdirectory/);
});

// ---- the record's files ------------------------------------------------------------------------------------------

const NUMBER_WORDS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16 };

test('record.md lists every path the tool writes in .jarl/, in the count it states, and names what it only reads', () => {
  const md = skillText('references/record.md');
  const section = md.slice(md.indexOf('## The files of the loop'), md.indexOf('## The log is the record'));
  const count = /writes (\w+) paths/.exec(section);
  assert.ok(count && NUMBER_WORDS[count[1]], 'the section states how many paths the tool writes');
  const listed = section.split('\n').filter((l) => l.startsWith('| `.jarl/')).flatMap((row) => [...row.split('|')[1].matchAll(/`\.jarl\/([^`]+)`/g)].map((m) => m[1]));
  assert.equal(listed.length, NUMBER_WORDS[count[1]], `the table lists ${listed.length} paths`);
  assert.equal(new Set(listed).size, listed.length, 'no path twice');
  const prose = section.split('\n').filter((l) => !l.startsWith('|')).join('\n');
  assert.match(prose, /reads two things it never writes/);
  assert.ok(prose.includes('`.jarl/templates/`') && prose.includes('`handoff.md`'));
  // The names on disk after a committed loop with a profile, a named repository, a question, a ruling and an archive,
  // and after a permanent one.
  const found = new Set();
  const note = (dir) => { for (const entry of readdirSync(join(dir, '.jarl'))) found.add(entry); };
  const repo = gitRepo({ prefix: 'jarl-docs-files-' });
  const sibling = gitRepo({ prefix: 'jarl-docs-files-sibling-' });
  const profile = join(mkdtempSync(join(tmpdir(), 'jarl-docs-profile-')), 'profile.json');
  writeFileSync(profile, JSON.stringify({ 'jarl-profile': 1, statuses: { open: ['dispatchable'], 'in-progress': ['lease'], done: ['settles-dependents', 'terminal', 'closes-record'], dropped: ['settles-dependents', 'terminal', 'needs-reason'] } }));
  jarl(repo.dir, 'init', 'g', '--committed', '--profile', profile);
  jarl(repo.dir, 'new', 'one', '--acceptance', '[read] it works', '--repo', basename(sibling.dir));
  jarl(repo.dir, 'ask', 'which way?');
  jarl(repo.dir, 'decide', '--applies-to', 'loop', 'a-ruling', 'a ruling', '--by', 'coordinator');
  note(repo.dir);
  jarl(repo.dir, 'set', '1', 'dropped', 'not needed');
  jarl(repo.dir, 'archive', 'one');
  note(repo.dir);
  const permanent = gitRepo({ prefix: 'jarl-docs-files-permanent-' });
  jarl(permanent.dir, 'init', 'g', '--permanent');
  note(permanent.dir);
  const names = new Set(listed.map((p) => p.split('/')[0]));
  for (const entry of found) assert.ok(names.has(entry) || /^\..*\.tmp$/.test(entry), `${entry} is written by the tool and listed in record.md`);
  for (const entry of names) if (!['.lock', '.lock.break'].includes(entry)) assert.ok(found.has(entry), `${entry} is listed and a loop of the tool holds it`);
});

// ---- the README --------------------------------------------------------------------------------------------------

test('the README says who verifies: the fresh reviewer and the merger, and no more than the record gives', () => {
  const readme = readRoot('README.md');
  assert.match(readme, /a fresh reviewer reads the diff and checks that the new test was red before the change/);
  assert.match(readme, /the merger merges into the feature branch with a commit that names the issue and runs the check on the result/);
  assert.match(readme, /nothing is closed without an approve, from a fresh reviewer when the issue carries code/);
  assert.doesNotMatch(readme, /nothing is closed without an approve and a fresh reviewer/);
  assert.match(readme, /The tool refuses an approve by a self \(the issue's worker, anyone who has held its lease, or a worker of another issue on the same branch\)/);
  assert.match(skillText('references/commands.md'), /refuses an approve by a self: the issue's worker, anyone who has held its lease, and the workers of any other issue on the same Branch/);
  for (const false_ of [/reproduced itself/i, /reproducing the acceptance/i, /runs the test suite itself/i, /blocks (?:code|a merge)/i, /Nobody writes a handoff/]) {
    assert.doesNotMatch(readme.replace(/never blocks code from landing/g, ''), false_);
  }
  assert.match(readme, /say who reviewed the done work: fresh, /);
  assert.doesNotMatch(readme, /(?:four|five) (?:kinds of )?markdown files?/i, 'no count of the record\'s files the record contradicts');
});

test('the README names the branch the merger merges into, who reads JARL_ROOT, the gate that needs an approve and the labels of the review split', () => {
  const readme = readRoot('README.md');
  assert.doesNotMatch(readme, /merges into the branch/, 'the merger merges into the feature branch, not into the approved branch');
  assert.match(readme, /the server's `JARL_ROOT`/);
  assert.match(readme, /`--root` or an exported `JARL_ROOT` on the command line/, 'the command line reads JARL_ROOT');
  assert.match(readme, /a profile whose done gate asks no approve closes on recorded evidence and a merge in the base, which it must require/);
  assert.match(readme, /a profile can also require attached files before a kind of issue closes/);
  const parts = renderSplit({ fresh: 1, waived: 1, coordinator: 1, self: 1, relayed: 1, bot: 1, retracted: 1, unrecorded: 1, botVerdicts: 1, relayedVerdicts: 1 }).split(' · ');
  const counted = parts.filter((part) => part.startsWith('of every verdict recorded'));
  const labels = parts.filter((part) => !counted.includes(part)).map((part) => part.replace(/ \d+$/, ''));
  assert.equal(labels.length, 8, 'the split prints eight labels');
  assert.equal(counted.length, 1, 'the split ends in one line counting the verdicts of relayed and bot');
  const line = readme.split('\n').find((l) => l.includes('say who reviewed the done work'));
  assert.ok(line, 'the README has the sentence about who reviewed the done work');
  const list = line.slice(line.indexOf('say who reviewed the done work:')).replace(/\([^)]*\)/g, '');
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(list, new RegExp(`(?:: |, |, and | and )${escaped}\\b`), `the README lists the review label "${label}" the code prints`);
  }
  for (const kind of ['relayed', 'bot']) {
    assert.match(counted[0], new RegExp(`\\b${kind} 1`), `the count line of the split names ${kind}`);
    assert.match(list, new RegExp(`how many of every verdict recorded[^.;]*\\b${kind}\\b`), `the README says the count line counts the ${kind} verdicts`);
  }
  assert.match(line, /unless the done gate's `clears` setting names who clears an issue instead \(fresh, the owner, a named bot, or several reviewers who must approve together\)/, 'the README says in a clause what the clears setting does, and the sentence about what clears an issue gives way to it');
  assert.match(line, /waived by the owner \([^)]*waives the review[^)]*\)/, 'the README says in a clause what the waiver is');
  assert.match(line, /retracted when an approve was taken back and none stands/);
  const limits = readme.split(/^## /m).find((s) => s.startsWith('What it does not do'));
  assert.ok(limits, 'the README has its limits section');
  assert.doesNotMatch(limits, /finds a loop/, 'where the loop is found is not a limit of Jarl');
  assert.match(readme, /never in a subdirectory/);
});

test('the README\'s opening says what closes an issue as the done gate does, and its record contract line names the contract the library holds', () => {
  const readme = readRoot('README.md');
  assert.doesNotMatch(readme, /closes nothing without proof of its lines and a fresh reviewer/, 'an approval of a fresh reviewer is needed for code, not for every issue');
  const opening = readme.split('\n').filter((l) => l.includes('closes nothing without proof of its lines'));
  assert.equal(opening.length, 1, 'the opening line says it; the picture carries the headline');
  for (const l of opening) assert.match(l, /closes nothing without proof of its lines and an approval, from a fresh reviewer when the issue carries code, unless the loop's done gate asks no approve and a merge is enough, or the owner waives the review\./);
  assert.match(skillText('references/profile.md'), /The owner may close chosen issues without a review/, 'the waiver the opening names is described in the profile reference');
  const contract = readme.split('\n').find((l) => l.includes('record.mjs'));
  assert.ok(contract, 'the README names the record library');
  assert.equal(/under the contract `(jarl-record\/\d+)`/.exec(contract)?.[1], RECORD_API, 'the line names the contract the library holds as the current one');
  assert.deepEqual([...new Set(contract.match(/jarl-record\/\d+/g))], [RECORD_API], 'the line names exactly the one contract the library holds');
});

const linesNaming = (text, names) => text.split('\n').filter((line) => names.some((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(line)));

test('the changelog\'s preamble, its Unreleased section and its newest released section name no tool that left the family; the sections below keep their history', () => {
  const sections = readRoot('CHANGELOG.md').split(/^## \[/m);
  const released = sections.findIndex((s, n) => n > 0 && !s.startsWith('Unreleased]'));
  assert.ok(released > 0, 'the changelog holds a released section');
  const current = sections.slice(0, released + 1).join('## [');
  assert.deepEqual(linesNaming(current, LEFT_THE_FAMILY), []);
  assert.ok(linesNaming(sections.slice(released + 1).join('## ['), LEFT_THE_FAMILY).length > 0, 'a section below keeps the history it was released with');
});

test('the list of tools that left the family catches each name on it, as a whole word and in any case, and only those', () => {
  const text = 'Jarl works alone.\nHorde was a tool.\nfrobnicator is gone too.\nThe frobnicators stay out of it.';
  assert.deepEqual(linesNaming(text, ['Horde']), ['Horde was a tool.']);
  assert.deepEqual(linesNaming(text, ['Horde', 'Frobnicator']), ['Horde was a tool.', 'frobnicator is gone too.'], 'a second name on the list is caught');
  assert.deepEqual(linesNaming(text, []), []);
  assert.ok(LEFT_THE_FAMILY.includes('Horde'));
});

test('CLAUDE.md names the record contract that RECORD_API holds, and no other', () => {
  const named = [...readRoot('CLAUDE.md').matchAll(/jarl-record\/\d+/g)].map((m) => m[0]);
  assert.ok(named.length > 0, 'CLAUDE.md names the contract');
  assert.deepEqual([...new Set(named)], [RECORD_API]);
});

test('the manifests describe a loop whose evidence and fresh review decide what closes', () => {
  for (const path of ['plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json']) {
    const { description } = JSON.parse(readRoot(path));
    assert.match(description, /evidence and a fresh review decide what closes, and a branch loop leaves no trace on main/, path);
  }
  for (const path of ['.claude-plugin/marketplace.json', '.github/plugin/marketplace.json']) {
    assert.match(readRoot(path), /evidence and a fresh review decide what closes/, path);
  }
});

// ---- the skill ---------------------------------------------------------------------------------------------------

test('the first screen of SKILL.md starts a cold agent: resume an existing loop after asking once, or init', () => {
  const lines = skillText('SKILL.md').split('\n');
  const first = lines.findIndex((l) => l === '## First moves');
  const roles = lines.findIndex((l) => l === '## The roles');
  assert.ok(first > 0 && first < 20 && first < roles, 'First moves comes before the roles');
  const text = lines.slice(first, roles).join('\n');
  assert.match(text, /already holds a loop/);
  assert.match(text, /ask the owner once/);
  assert.match(text, /`archive "<slug>"`, then `init "<goal>"`/);
  assert.match(text, /`resume`/);
  assert.match(text, /No loop yet\.\*\* Run `init "<goal>"`/);
});

test('every command SKILL.md and the references show is given only the flags that command takes', () => {
  const bad = [];
  for (const file of skillFiles()) {
    for (const m of skillText(file).matchAll(/`([a-z]+)((?: [^`\n]*)?)`/g)) {
      const flags = COMMAND_FLAGS[m[1]];
      if (!flags || INTERNAL_COMMANDS.includes(m[1])) continue;
      for (const [, flag] of m[2].matchAll(/(?:^| )--([a-z][a-z-]*)/g)) if (!Object.hasOwn(flags, flag) && !['json', 'help', 'root'].includes(flag)) bad.push(`${file}: ${m[1]} ${m[2].slice(0, 70)} (--${flag})`);
    }
  }
  assert.deepEqual(bad, []);
});

test('models.md never puts the reviewer that clears an issue below the worker it reviews', () => {
  const models = skillText('references/models.md');
  assert.match(models, /Workers start on the tier the issue's `Tier:` names, and a takeover offers a tier up, another model or a changed approach\. The reviewer whose approve clears the issue is never of the worker's own model and never ranked below the worker's model, every model that has held the issue's lease, and not the issue's tier/);
  assert.match(models, /never ranked below the worker's model \(every model that has held the issue's lease, whatever the issue's tier\)/);
  assert.doesNotMatch(models, /runs on that tier or above/);
  assert.match(models, /Readers and the merger run on the standard tier/);
  assert.doesNotMatch(models, /Workers, readers, reviewers and the merger run on the standard tier/);
});

// ---- the MCP server ----------------------------------------------------------------------------------------------

// Every file under .jarl/ with its bytes: what a read-only tool must leave as it found it.
function snapshot(dir) {
  const out = {};
  const walk = (p) => {
    for (const entry of readdirSync(p)) {
      const full = join(p, entry);
      if (statSync(full).isDirectory()) walk(full); else out[full] = readFileSync(full, 'utf8');
    }
  };
  walk(join(dir, '.jarl'));
  return out;
}

test('every tool is described as it behaves: Read-only tools write nothing and WRITES tools are the writers', () => {
  const tools = mcp.buildTools().filter((t) => t.name !== 'jarl_help');
  for (const tool of tools) {
    const command = tool.name.slice('jarl_'.length);
    const writes = MUTATING.has(command);
    assert.ok(tool.description.startsWith(writes ? 'WRITES the loop. ' : 'Read-only. '), `${tool.name}: ${tool.description}`);
  }
  const { dir } = gitRepo({ prefix: 'jarl-docs-tools-' });
  jarl(dir, 'init', 'g');
  jarl(dir, 'new', 'one', '--files', 'a.txt', '--acceptance', '[read] it works');
  jarl(dir, 'ask', 'which way?');
  jarl(dir, 'decide', '--applies-to', 'loop', 'a-ruling', 'a ruling', '--by', 'coordinator');
  const before = snapshot(dir);
  const inputs = { show: { id: '1' }, changelog: { ids: '1' }, scope: { branch: 'feature' } };
  for (const tool of tools.filter((t) => t.description.startsWith('Read-only.'))) {
    const command = tool.name.slice('jarl_'.length);
    mcp.callTool(tool.name, { ...(inputs[command] ?? {}), root: dir });
    assert.deepEqual(snapshot(dir), before, `${tool.name} wrote into the loop`);
  }
});

test('jarl_help prints the whole usage, the command line prints a short list and one command\'s usage, and the server instructions name the tool that boots a session', () => {
  assert.equal(mcp.callTool('jarl_help').content[0].text, USAGE);
  const { dir } = gitRepo({ prefix: 'jarl-docs-help-' });
  const short = run(dir, ['--help']).stdout;
  assert.equal(short.trim(), J.shortUsage().trim());
  assert.ok(short.length < USAGE.length / 8, `the short help prints ${short.length} characters of the ${USAGE.length} the usage holds`);
  assert.match(run(dir, ['--help']).stdout, /<command> --help/);
  assert.match(run(dir, ['set', '--help']).stdout, /^usage: jarl\.mjs set <ids>/);
  assert.match(run(dir, ['set', '--help']).stdout, /the log line in the same move/);
  const reply = mcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.match(reply.result.instructions, /jarl_resume/);
  assert.ok(mcp.buildTools().some((t) => t.name === 'jarl_resume'));
});

test('a tool call does what its description says: jarl_ask without a kind files a stuck question, jarl_close with force closes', () => {
  const root = loop({ prefix: 'jarl-docs-call-', via: 'cli' });
  const asked = mcp.callTool('jarl_ask', { by: 'test-writer', text: 'which way?', root });
  assert.equal(asked.isError, false);
  assert.match(readFileSync(join(root, '.jarl', 'asks.md'), 'utf8'), /stuck/);
  mcp.callTool('jarl_new', { kind: 'bug', by: 'test-writer', title: 'open', root });
  assert.equal(mcp.callTool('jarl_close', { by: 'test-writer', root }).isError, true, 'close refuses while an issue is open');
  assert.equal(mcp.callTool('jarl_close', { by: 'test-writer', force: true, root }).isError, false);
});

// ---- the rules as the tool applies them ---------------------------------------------------------------------------

test('a reviewer is held to the worker\'s model, not to the issue\'s tier, and an issue with no code closes on the jarl\'s approve', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-rules-' });
  jarl(dir, 'init', 'g');
  jarl(dir, 'goal', '--set', 'Model (standard): m-std');
  jarl(dir, 'goal', '--set', 'Model (strong): m-strong');
  jarl(dir, 'new', 'code', '--acceptance', '[read] it works', '--tier', 'standard', '--files', 'a.txt');
  jarl(dir, 'set', '1', 'in-progress', 'go', '--branch', 'jarl/1-code', '--worker', 'w', '--model', 'm-strong');
  const note = run(dir, ['review', '1', 'approve', '--by', 'rev', '--model', 'm-std', 'read the diff and found nothing wrong']);
  assert.equal(note.status, 0);
  assert.match(note.stderr, /m-std ranks below the worker's model \(m-strong\)/);
  jarl(dir, 'new', 'a ruling', '--acceptance', '[read] it works');
  jarl(dir, 'review', '2', 'approve', '--by', 'jarl', 'the ruling reads right and matches the goal');
  jarl(dir, 'evidence', '2', '--line', '1', '--ran', 'read the ruling', '--saw', 'it matches the goal');
  assert.match(jarl(dir, 'set', '2', 'done', 'settled'), /2 → done/);
});

// ---- the root every role passes -----------------------------------------------------------------------------------

test('no brief and no rule names the main checkout as the root a call passes: the loop root is the directory that holds .jarl/', () => {
  // Any text that puts "main checkout" within 80 characters of "root", on either side, outside the pinned blocks.
  const near = (text) => /\broot\b[\s\S]{0,80}main checkout|main checkout[\s\S]{0,80}\broot\b/i.test(text);
  assert.ok(near('pass the main checkout\'s path as root'), 'the check catches a phrasing no fixed pattern names');
  assert.ok(near('root: "<main checkout>"') && !near('the loop root, the directory that holds .jarl/'));
  // The sentences that define the loop root or describe discovery, which name the main checkout on purpose.
  const defines = (text) => /loop root|never looks in a subdirectory|holds no loop of its own|names the main checkout as the root to pass/.test(text);
  const found = skillLines().filter(({ text }) => near(text) && !defines(text)).map(({ file, n, text }) => `${file}:${n}: ${text.slice(0, 80)}`);
  assert.deepEqual(found, []);
  assert.match(skillText('SKILL.md'), /carries the absolute path of the loop root as `root`/);
  // The pinned block says the main checkout; Jarl's own sentence right after it says what the root is (the block itself is held byte-identical by the vendoring test).
  const rules = skillText('references/family-rules.md');
  const sentence = 'In Jarl the root a call passes is the loop root, the directory that holds `.jarl/` (the main checkout only when the loop lives at its root).';
  assert.ok(rules.indexOf(sentence) > rules.indexOf('<!-- RUNES:worker-worktree:END -->'), 'the sentence follows the block');
  assert.ok(rules.indexOf(sentence) < rules.indexOf('In Jarl the coordinator is the jarl'));
  for (const line of USAGE.split('\n')) assert.doesNotMatch(line, /<main checkout>/);
});

test('a loop kept in a subdirectory is reached through the loop root and not through the main checkout', () => {
  const { dir } = gitRepo({ prefix: 'jarl-docs-subroot-' });
  const sub = join(dir, 'releases', 'x');
  mkdirSync(sub, { recursive: true });
  jarl(sub, 'init', 'kept in a subdirectory');
  jarl(sub, 'new', 'one', '--acceptance', '[read] it works');
  assert.match(jarl(sub, 'status'), /open 1/);
  assert.match(jarl(dir, 'status'), /open 0/, 'the main checkout reads an empty loop');
});

// ---- scope is the command's name ---------------------------------------------------------------------------------

test('the help and the tool descriptions name scope as the command that measures a branch, never check', () => {
  const text = [USAGE, ...mcp.buildTools().map((t) => t.description)].join('\n');
  assert.doesNotMatch(text, /\bcheck (?:matches|on it|takes|reads|refuses)|\bon `?check`?\b|\bjarl(?:\.mjs)? check\b/);
  const byName = Object.fromEntries(mcp.buildTools().map((t) => [t.name, t.description]));
  assert.match(byName.jarl_scope, /scope of a worker branch/);
  assert.equal(byName.jarl_check, undefined, 'no tool answers to check');
  assert.match(USAGE, /\bscope matches the path after the name/);
  assert.match(USAGE, /\bscope on it takes --repo/);
});

// ---- the documented rows -----------------------------------------------------------------------------------------

const rowOf = (command) => {
  const md = skillText('references/commands.md');
  const table = md.slice(md.indexOf('## The commands'), md.indexOf('## The command line'));
  return table.split('\n').find((l) => l.startsWith(`| \`${command} `) || l.startsWith(`| \`${command}\``));
};

test('the rows of branches and close say what the code reads and does', () => {
  const branches = rowOf('branches');
  assert.match(branches, /with no `--repo`, in the loop's own repository, in every repository an open or in-progress issue names, and in every repository where an issue that is not dropped records a \*\*Branch:\*\*/);
  assert.doesNotMatch(branches, /Read in `--repo`, else in the loop's own repository/);
  assert.match(branches, /with it, in that one repository/);
  const close = rowOf('close');
  assert.match(close, /`--force`, which closes anyway, with issues still open or in progress/);
  assert.match(close, /and with deferred ones/);
});

test('every flag a description of the command table names is a flag some command takes, and the id-list commands agree with the help text', () => {
  const known = new Set([...Object.values(COMMAND_FLAGS).flatMap((f) => Object.keys(f)), 'json', 'help', 'root']);
  const md = skillText('references/commands.md');
  const table = md.slice(md.indexOf('## The commands'), md.indexOf('## The command line'));
  for (const row of table.split('\n').filter((l) => l.startsWith('| `'))) {
    const cells = row.slice(2).split(/(?<!\\)\|/);
    for (const [, flag] of cells.slice(1).join('|').matchAll(/`--([a-z][a-z-]*)(?:[ `])/g)) assert.ok(known.has(flag), `--${flag} in ${row.slice(0, 40)}`);
  }
  const listOf = (text) => new Set([...text.matchAll(/`([a-z]+)`/g)].map((m) => m[1]));
  const doc = /`<ids>` on ([^\n]*?) is one id or several/.exec(md)[1];
  const help = /<ids> \(([^)]*)\)/.exec(USAGE)[1].split(', ');
  assert.deepEqual([...listOf(doc)].sort(), [...help].sort());
  assert.doesNotMatch(md, /\bevidence 0\d/, 'an example writes a plain number');
});

test('the plugin root SKILL.md names for each host is the one that host\'s manifest uses', () => {
  const skill = skillText('SKILL.md');
  const cursor = JSON.parse(readRoot('.cursor-plugin/plugin.json')).mcpServers.jarl.args.join(' ');
  const portable = JSON.parse(readRoot('mcp.json')).mcpServers.jarl.args.join(' ');
  assert.ok(cursor.includes('${CURSOR_PLUGIN_ROOT}/skills/jarl/'));
  assert.ok(portable.includes('${PLUGIN_ROOT}/skills/jarl/'));
  assert.ok(skill.includes('`${PLUGIN_ROOT}` for Copilot and `${CURSOR_PLUGIN_ROOT}` for Cursor'));
});

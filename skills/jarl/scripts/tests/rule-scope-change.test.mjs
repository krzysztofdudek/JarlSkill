// A ruling in force is given a scope, or a new one, by decide <slug> --applies-to with no text: the slug and the text stay,
// the Applies to line of its closing block is rewritten, the log keeps the old scope, the new one and who changed it, and
// every view reads the new scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jarl, refuses, run, loop as makeLoop } from './helpers.mjs';
import { mergeDecisionsTexts } from '../jarl-lib.mjs';

const loop = () => makeLoop({ prefix: 'jarl-scope-change-', via: 'cli', dotGit: false });
const json = (root, ...args) => JSON.parse(jarl(root, ...args, '--json'));
const decisionsFile = (root) => (existsSync(join(root, '.jarl', 'decisions.md')) ? readFileSync(join(root, '.jarl', 'decisions.md'), 'utf8') : '# Decisions\n');
const logLines = (root) => readFileSync(join(root, '.jarl', 'log.md'), 'utf8').split('\n').filter((l) => l.includes('scope of '));
const slugs = (o) => o.rules.map((r) => r.slug);

function ownersRuling() {
  const root = loop();
  jarl(root, 'new', 'the work', '--acceptance', '[read] it works');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1', '--branch', 'jarl/1-work');
  // A ruling of the owner's written before every ruling took a scope: it has none.
  writeFileSync(join(root, '.jarl', 'decisions.md'), `${decisionsFile(root)}\n## 2026-11-01 · suite-first\nRun the whole suite before a report.\n\nThe owner's words: "najpierw cały zestaw"\n\n**By:** owner\n`);
  return root;
}

test('a scope set on a ruling in force keeps its slug and text, and resume --as and next --as read the new scope', () => {
  const root = ownersRuling();
  const before = decisionsFile(root);
  assert.ok(!slugs(json(root, 'next', '--as', 'w1')).includes('suite-first'), 'a ruling with no scope reaches no one');
  const out = jarl(root, 'decide', 'suite-first', '--applies-to', 'role worker', '--by', 'jarl');
  assert.match(out, /^scope of suite-first set by jarl: applies to role worker \(was no scope\)/);
  const after = decisionsFile(root);
  assert.equal(after, before.replace('\n**By:** owner', '\n**Applies to:** role worker\n**By:** owner'), 'one line is added, as the first of the closing block, and nothing else moves');
  const [d] = json(root, 'decisions');
  assert.equal(d.slug, 'suite-first');
  assert.equal(d.ruling, 'Run the whole suite before a report.\n\nThe owner\'s words: "najpierw cały zestaw"');
  assert.equal(d.appliesTo, 'role worker');
  assert.ok(slugs(json(root, 'next', '--as', 'w1')).includes('suite-first'));
  assert.match(jarl(root, 'resume', '--as', 'w1'), /\n- suite-first · role worker · by owner — Run the whole suite before a report\.\n/);

  jarl(root, 'decide', 'suite-first', '--applies-to', 'tag ui or role reviewer', '--until', '2999-01-01', '--by', 'jarl');
  assert.equal(decisionsFile(root), before.replace('\n**By:** owner', '\n**Applies to:** tag ui or role reviewer · until 2999-01-01\n**By:** owner'), 'the scope line is rewritten in place');
  assert.ok(!slugs(json(root, 'next', '--as', 'w1')).includes('suite-first'), 'the new scope no longer reaches the worker');
  assert.doesNotMatch(jarl(root, 'resume', '--as', 'w1'), /\n- suite-first · /);
  assert.match(jarl(root, 'decisions'), /suite-first · by owner · applies to tag ui or role reviewer · until 2999-01-01 — Run the whole suite/);
});

test('the change writes one log line with the old scope, the new one and who changed it', () => {
  const root = ownersRuling();
  jarl(root, 'decide', 'suite-first', '--applies-to', 'role worker', '--by', 'jarl');
  assert.equal(logLines(root).length, 1);
  assert.match(logLines(root)[0], /scope of suite-first · applies to role worker · was no scope · by jarl$/);
  jarl(root, 'decide', 'suite-first', '--applies-to', 'loop', '--by', 'odin');
  assert.equal(logLines(root).length, 2);
  assert.match(logLines(root)[1], /scope of suite-first · applies to loop · was role worker · by odin$/);
});

test('a scope change is refused, writing nothing, for a ruling that is not in force, for the scope it has, and with the flags of a new ruling', () => {
  const root = ownersRuling();
  jarl(root, 'decide', 'scoped', 'Reviewers read the diff.', '--applies-to', 'role reviewer', '--by', 'jarl');
  jarl(root, 'decide', 'scoped-2', 'Reviewers read the diff twice.', '--applies-to', 'role reviewer', '--supersedes', 'scoped', '--by', 'jarl');
  const before = decisionsFile(root);
  assert.match(refuses(root, 'decide', 'nothing-here', '--applies-to', 'loop', '--by', 'jarl'), /no ruling nothing-here in decisions\.md to give a scope/);
  assert.match(refuses(root, 'decide', 'scoped', '--applies-to', 'loop', '--by', 'jarl'), /scoped is superseded by scoped-2: give the scope to the ruling in force/);
  assert.match(refuses(root, 'decide', 'scoped-2', '--applies-to', 'role reviewer', '--by', 'jarl'), /scoped-2 already applies to role reviewer/);
  assert.match(refuses(root, 'decide', 'suite-first', '--applies-to', 'loop', '--settles', '1', '--by', 'jarl'), /--settles goes with a new ruling/);
  assert.match(refuses(root, 'decide', 'suite-first', 'Run it.', '--applies-to', 'loop', '--by', 'jarl'), /duplicate slug: suite-first[^\n]*to give it a scope, leave the text out: jarl\.mjs decide suite-first --applies-to "<selectors>" --by "<who>"/);
  assert.equal(decisionsFile(root), before, 'nothing was written');
  assert.equal(logLines(root).length, 0);
});

test('a one-off decision that reads as an instruction is told the call that gives it a scope, keeping its slug', () => {
  const root = loop();
  const r = run(root, ['decide', 'no-scope', 'Never push on a Friday.', '--applies-to', 'history', '--by', 'jarl']);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /to make it a rule for agents, give it a scope, which keeps its slug and text: jarl\.mjs decide no-scope --applies-to "<selectors>" --by "<who>"/);
});

const RULING = (meta) => `# Decisions\n\n## 2026-12-01 · a\nThe ruling.\n\n${meta.join('\n')}\n`;
test('a merge takes a scope changed on one side with a field added on the other, and stops on two different new scopes', () => {
  const base = RULING(['**Applies to:** role worker', '**By:** jarl']);
  const ours = RULING(['**Applies to:** tag ui', '**By:** jarl']);
  const theirs = RULING(['**Applies to:** role worker', '**By:** jarl', '**Superseded by:** b (2026-12-02)']);
  const merged = mergeDecisionsTexts(base, ours, theirs);
  assert.ok(merged.ok, merged.conflicts?.join('; '));
  assert.match(merged.text, /The ruling\.\n\n\*\*Applies to:\*\* tag ui\n\*\*By:\*\* jarl\n\*\*Superseded by:\*\* b \(2026-12-02\)\n/);
  const other = RULING(['**Applies to:** tag api', '**By:** jarl', '**Superseded by:** b (2026-12-02)']);
  const both = mergeDecisionsTexts(base, ours, other);
  assert.ok(!both.ok);
  assert.match(both.conflicts.join('\n'), /a: both sides wrote \*\*Applies to:\*\* with different values/);
});

// A light issue whose every test, check and compare line has its worker's rows closes on them: no reviewer's approve is
// asked of it. A standard or strong issue still needs a fresh approve, and so does a light one that holds a read line.
import './tmp-cleanup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';
import { BUILTIN_STATUSES } from '../jarl-lib.mjs';

const LINES = ['[test] the export writes csv', '[check] the lint is clean · by: npm run lint'];
const proved = (root, tier, lines = LINES) => {
  const root2 = root ?? makeLoop({ prefix: 'jarl-light-', via: 'cli' });
  const { id } = JSON.parse(jarl(root2, 'new', `export on ${tier}`, '--tier', tier, ...lines.flatMap((l) => ['--acceptance', l]), '--json'));
  jarl(root2, 'set', id, 'in-progress', 'go', '--worker', 'w1');
  jarl(root2, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1', '--by', 'w1');
  jarl(root2, 'evidence', id, '--ran', 'npm run lint', '--saw', 'clean', '--line', '2', '--by', 'w1');
  return { root: root2, id };
};

test('a light issue whose test and check lines have its worker\'s rows goes done with no review', () => {
  const { root, id } = proved(null, 'light');
  assert.match(jarl(root, 'next', '--as', 'jarl'), new RegExp(`^- ${id} export on light: proved by its rows, a light issue that owes no review; close it \\(worker w1\\) — jarl\\.mjs set ${id} done`, 'm'), 'next offers the close, not a reviewer');
  assert.equal(run(root, ['set', id, 'done', 'proved by its rows']).status, 0);
  assert.equal(JSON.parse(jarl(root, 'show', id, '--json')).status, 'done');
});

test('a standard or strong issue with the same rows, a reviewer\'s row besides, is still refused by done without a fresh approve', () => {
  for (const tier of ['standard', 'strong']) {
    const { root, id } = proved(null, tier);
    jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
    assert.match(refuses(root, 'set', id, 'done'), new RegExp(`^${id} has no approving review newer than its last round`), tier);
    jarl(root, 'review', id, 'approve', '--by', 'rev1', 'read the diff, nothing found');
    assert.equal(run(root, ['set', id, 'done']).status, 0, tier);
  }
});

test('a light issue still waits for a reviewer where a read line asks for judgement, or a changes verdict stands', () => {
  const { root, id } = proved(null, 'light', [...LINES, '[read] the file reads well']);
  jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
  assert.match(refuses(root, 'set', id, 'done'), new RegExp(`^${id} has no approving review newer than its last round`));
  const other = proved(root, 'light').id;
  jarl(root, 'review', other, 'changes', '--by', 'rev1', 'Important: the csv drops the header row');
  assert.match(refuses(root, 'set', other, 'done'), new RegExp(`^${other}'s latest review is a changes verdict by rev1`));
});

test('a red round spends a light issue\'s rows, as it spends an approve: the worker proves the work again', () => {
  const { root, id } = proved(null, 'light');
  jarl(root, 'round', id, 'the merge went red on the csv');
  assert.match(refuses(root, 'set', id, 'done'), /line 1 \[test\] unproved: a counted row naming it by the holder of the lease/);
  jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 4', '--line', '1,2', '--by', 'w1');
  assert.equal(run(root, ['set', id, 'done', 'proved again']).status, 0);
});

test('the close without review reads the tier and the lines at the first lease too: lowering the tier or taking a read line out after the lease does not open it', () => {
  const lowered = proved(null, 'standard');
  jarl(lowered.root, 'field', lowered.id, 'Tier', 'light', '--by', 'w1');
  assert.doesNotMatch(jarl(lowered.root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(lowered.root, 'set', lowered.id, 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
  jarl(lowered.root, 'evidence', lowered.id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
  assert.match(refuses(lowered.root, 'set', lowered.id, 'done'), new RegExp(`^${lowered.id} has no approving review newer than its last round`));
  const read = proved(null, 'light', [...LINES, '[read] the file reads well']);
  jarl(read.root, 'field', read.id, 'Acceptance', LINES.join('\n'), '--by', 'w1');
  assert.doesNotMatch(jarl(read.root, 'next', '--as', 'jarl'), /owes no review/);
  jarl(read.root, 'evidence', read.id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
  assert.match(refuses(read.root, 'set', read.id, 'done'), new RegExp(`^${read.id} has no approving review newer than its last round`));
});

test('a light issue with a read line keeps the whole review: the reviewer\'s own row on its test lines, and its rows through a red round', () => {
  const { root, id } = proved(null, 'light', [...LINES, '[read] the file reads well']);
  jarl(root, 'review', id, 'approve', '--by', 'rev1', 'read the diff, the file reads well');
  assert.match(refuses(root, 'set', id, 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
  jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
  jarl(root, 'round', id, 'the merge went red on the csv');
  jarl(root, 'review', id, 'approve', '--by', 'rev1', 'read the diff again, the file reads well');
  assert.equal(run(root, ['set', id, 'done', 'reviewed']).status, 0, 'the rows from before the round still count');
});

test('a loop whose done gate declares its own clears keeps it on a light issue', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jarl-light-profile-')), 'profile.json');
  writeFileSync(file, JSON.stringify({ 'jarl-profile': 1, statuses: BUILTIN_STATUSES, initial: 'open', 'done-gate': { clears: [['fresh', 'bot:coderabbit']] } }));
  const root = makeLoop({ prefix: 'jarl-light-clears-', via: 'cli', initFlags: ['--profile', file] });
  const { id } = proved(root, 'light');
  jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1,2', '--by', 'rev1');
  jarl(root, 'review', id, 'approve', '--by', 'rev1', 'read the diff, nothing found');
  assert.match(refuses(root, 'set', id, 'done'), new RegExp(`^${id} holds no approve that clears it under this loop's done gate`));
  jarl(root, 'review', id, 'approve', '--by', 'coderabbit', 'read the diff, nothing found');
  assert.equal(run(root, ['set', id, 'done', 'cleared']).status, 0);
});

test('a raise during the lease holds: a tier or a read line the issue held at any point since its first lease keeps the review', () => {
  const tier = proved(null, 'light');
  jarl(tier.root, 'field', tier.id, 'Tier', 'standard', '--by', 'jarl');
  jarl(tier.root, 'field', tier.id, 'Tier', 'light', '--by', 'w1');
  assert.doesNotMatch(jarl(tier.root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(tier.root, 'set', tier.id, 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
  const read = proved(null, 'light');
  jarl(read.root, 'field', read.id, 'Acceptance', '[read] the file reads well', '--add', '--by', 'jarl');
  jarl(read.root, 'field', read.id, 'Acceptance', LINES.join('\n'), '--by', 'w1');
  assert.doesNotMatch(jarl(read.root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(read.root, 'set', read.id, 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
});

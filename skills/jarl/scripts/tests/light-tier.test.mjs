// A light issue whose every test, check and compare line has its worker's rows closes on them: no reviewer's approve is
// asked of it. A standard or strong issue still needs a fresh approve, and so does a light one that holds a read line.
import './tmp-cleanup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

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

// A line split out of a leased standard or strong issue keeps its review in the issue it moves to: a sub-issue closes on
// its rows only when every issue above it in the tree was light from its first lease on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

const splitOff = (parentTier) => {
  const root = makeLoop({ prefix: 'jarl-split-light-', via: 'cli' });
  jarl(root, 'new', 'the export', '--tier', parentTier, '--kind', 'gap', '--acceptance', '[test] the export writes csv', '--acceptance', '[test] the header row is kept');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'new', 'the header row', '--tier', 'light', '--kind', 'gap', '--by', 'w1');
  jarl(root, 'split', '1', '--line', '1=1', '--line', '2=2', '--by', 'w1');
  jarl(root, 'set', '2', 'in-progress', 'go', '--worker', 'w2');
  jarl(root, 'evidence', '2', '--ran', 'npm test', '--saw', 'pass 1', '--line', '1', '--by', 'w2');
  return root;
};

test('a light issue that takes a line by split from a leased standard issue keeps the review', () => {
  const root = splitOff('standard');
  assert.doesNotMatch(jarl(root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(root, 'set', '2', 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
  jarl(root, 'evidence', '2', '--ran', 'npm test', '--saw', 'pass 1', '--line', '1', '--by', 'rev1');
  assert.match(refuses(root, 'set', '2', 'done'), /^2 has no approving review newer than its last round/);
});

test('a light issue split out of a light parent still closes on its rows', () => {
  const root = splitOff('light');
  assert.equal(run(root, ['set', '2', 'done', 'proved by its rows']).status, 0);
});

test('a split issue keeps the review whatever its Parent becomes: cleared before its lease, cleared after it, or pointed at a light issue', () => {
  const unproved = /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/;
  const before = makeLoop({ prefix: 'jarl-split-light-', via: 'cli' });
  jarl(before, 'new', 'the export', '--tier', 'standard', '--kind', 'gap', '--acceptance', '[test] the export writes csv', '--acceptance', '[test] the header row is kept');
  jarl(before, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(before, 'new', 'the header row', '--tier', 'light', '--kind', 'gap', '--by', 'w1');
  jarl(before, 'split', '1', '--line', '1=1', '--line', '2=2', '--by', 'w1');
  jarl(before, 'field', '2', 'Parent', '--clear', '--by', 'w1');
  jarl(before, 'set', '2', 'in-progress', 'go', '--worker', 'w2');
  jarl(before, 'evidence', '2', '--ran', 'npm test', '--saw', 'pass 1', '--line', '1', '--by', 'w2');
  assert.match(refuses(before, 'set', '2', 'done'), unproved, 'cleared before the lease');
  const after = splitOff('standard');
  jarl(after, 'field', '2', 'Parent', '--clear', '--by', 'w2');
  assert.match(refuses(after, 'set', '2', 'done'), unproved, 'cleared after the lease');
  const moved = splitOff('standard');
  jarl(moved, 'new', 'a light home', '--tier', 'light', '--kind', 'gap', '--acceptance', '[test] it holds', '--by', 'w2');
  jarl(moved, 'field', '2', 'Parent', '3', '--by', 'w2');
  assert.doesNotMatch(jarl(moved, 'next', '--as', 'jarl'), /2 the header row: proved by its rows/);
  assert.match(refuses(moved, 'set', '2', 'done'), unproved, 'pointed at a light issue');
});

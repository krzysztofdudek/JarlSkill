// A loop whose done gate names a reviewer rule (other-model, model-rank) keeps it on a light issue, as it keeps its own
// clears: such an issue is reviewed as a standard one is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jarl, loop as makeLoop, refuses } from './helpers.mjs';
import { BUILTIN_STATUSES } from '../jarl-lib.mjs';

const LINES = ['[test] the export writes csv', '[check] the lint is clean · by: npm run lint'];
const proved = (root) => {
  const { id } = JSON.parse(jarl(root, 'new', 'export on light', '--tier', 'light', ...LINES.flatMap((l) => ['--acceptance', l]), '--json'));
  jarl(root, 'set', id, 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'evidence', id, '--ran', 'npm test', '--saw', 'pass 3', '--line', '1', '--by', 'w1');
  jarl(root, 'evidence', id, '--ran', 'npm run lint', '--saw', 'clean', '--line', '2', '--by', 'w1');
  return { id };
};

test('a loop whose done gate names a reviewer rule keeps it on a light issue: under other-model it does not close on the worker\'s row', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jarl-light-profile-')), 'profile.json');
  writeFileSync(file, JSON.stringify({ 'jarl-profile': 1, statuses: BUILTIN_STATUSES, initial: 'open', 'done-gate': { reviewer: 'other-model' } }));
  const root = makeLoop({ prefix: 'jarl-light-rule-', via: 'cli', initFlags: ['--profile', file] });
  const { id } = proved(root);
  assert.doesNotMatch(jarl(root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(root, 'set', id, 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
});

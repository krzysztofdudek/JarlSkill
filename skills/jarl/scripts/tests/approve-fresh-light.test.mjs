// A done gate that writes "approve": "fresh" keeps the fresh approve on a light issue, as a loop's own clears and reviewer
// rule do: such an issue is reviewed as a standard one is. A loop that writes nothing gets the close without review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jarl, loop as makeLoop, refuses } from './helpers.mjs';
import { BUILTIN_STATUSES } from '../jarl-lib.mjs';

test('a light issue under a done gate that writes "approve": "fresh" does not close on its worker\'s row', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jarl-light-fresh-')), 'profile.json');
  writeFileSync(file, JSON.stringify({ 'jarl-profile': 1, statuses: BUILTIN_STATUSES, initial: 'open', 'done-gate': { approve: 'fresh' } }));
  const root = makeLoop({ prefix: 'jarl-light-fresh-', via: 'cli', initFlags: ['--profile', file] });
  jarl(root, 'new', 'export on light', '--tier', 'light', '--kind', 'gap', '--acceptance', '[test] the export writes csv');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'evidence', '1', '--ran', 'npm test', '--saw', 'pass 3', '--line', '1', '--by', 'w1');
  assert.doesNotMatch(jarl(root, 'next', '--as', 'jarl'), /owes no review/);
  assert.match(refuses(root, 'set', '1', 'done'), /line 1 \[test\] unproved: a counted row naming it by a name that has not held the lease/);
});

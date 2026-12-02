// The owner ticks a line whose material the loop cannot see: a file on his own computer, one removed after he took it, or
// something named in words. His tick is his word that he has it; any other name is still refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

const owned = (material) => {
  const root = makeLoop({ prefix: 'jarl-tick-outside-', via: 'cli' });
  jarl(root, 'new', 'the boards for dad', '--tier', 'standard', '--acceptance', `[owner] the ZIP is ready for dad · material: ${material} · check: it opens and holds every board`);
  return root;
};

test('tick --by owner accepts a line whose material is a path outside the loop root, or a free text', () => {
  for (const material of ['~/ClientBox/Boards and schematics.zip', '/nowhere/on/this/machine/boards.zip', 'the ZIP he downloaded to his Mac']) {
    const root = owned(material);
    const said = jarl(root, 'tick', '1', '1', '--by', 'owner');
    assert.match(said, /^1 /, material);
    assert.match(jarl(root, 'show', '1'), /owner's sign-off: acceptance line 1 ticked by owner/, material);
  }
});

test('tick still refuses a name other than the owner\'s, whatever the material', () => {
  for (const material of ['~/ClientBox/Boards and schematics.zip', 'the ZIP he downloaded to his Mac']) {
    const root = owned(material);
    assert.match(refuses(root, 'tick', '1', '1', '--by', 'jarl'), /^only the owner ticks an owner line \(got "jarl"\)/, material);
  }
});

test('tick --by owner is refused while the work the line reviews has no proof, and nothing is written', () => {
  const root = makeLoop({ prefix: 'jarl-tick-unproved-', via: 'cli' });
  jarl(root, 'new', 'the boards for dad', '--tier', 'standard', '--acceptance', '[test] the ZIP holds every board', '--acceptance', '[owner] the ZIP is ready for dad · material: the ZIP he downloaded to his Mac · check: it opens');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  const log = () => readFileSync(join(root, '.jarl', 'log.md'), 'utf8');
  const before = log();
  assert.match(refuses(root, 'tick', '1', '2', '--by', 'owner'), /^the material of acceptance line 2 of 1 is not there yet: no proof of the work is recorded after it was started or last sent back — the owner ticks the line once he has reviewed it; nothing was written\n/);
  assert.equal(log(), before, 'nothing was written');
  jarl(root, 'evidence', '1', '--ran', 'npm test', '--saw', 'pass 1', '--line', '1', '--by', 'w1');
  assert.equal(run(root, ['tick', '1', '2', '--by', 'owner']).status, 0, 'once the work has its proof, he ticks');
});

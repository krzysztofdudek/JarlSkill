// goal --paragraph replaces the goal's paragraph, the text every resume and brief opens with, and keeps everything else
// goal.md holds; a log line holds the first line of the paragraph it replaced and who replaced it. A goal given as an
// argument is refused with that form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loop as makeLoop, jarl, refuses, refusesBare, run } from './helpers.mjs';

const loop = () => makeLoop({ prefix: 'jarl-goal-paragraph-', goal: 'Ship the old thing\nin two steps', via: 'cli', dotGit: false });
const goalFile = (root) => readFileSync(join(root, '.jarl', 'goal.md'), 'utf8');
const log = (root) => readFileSync(join(root, '.jarl', 'log.md'), 'utf8');

test('goal --paragraph replaces the paragraph, keeps every machine line and logs the old first line and who changed it', () => {
  const root = loop();
  jarl(root, 'goal', '--set', 'Check: npm test');
  jarl(root, 'goal', '--set', 'Model (standard): some-model');
  const before = goalFile(root);
  const r = run(root, ['goal', '--paragraph', 'Ship the new thing', '--by', 'owner']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^goal paragraph changed: Ship the new thing \(was Ship the old thing\)$/);
  const after = goalFile(root);
  assert.equal(after, before.replace('Ship the old thing\nin two steps', 'Ship the new thing'));
  assert.match(after, /^Check: npm test$/m);
  assert.match(after, /^Model \(standard\): some-model$/m);
  assert.match(after, /^Format: 4$/m);
  assert.match(log(root), /^- .*\bowner\b.* · goal paragraph changed · Ship the new thing · was Ship the old thing/m);
});

test('the same paragraph again writes nothing, and a paragraph that would break the goal is refused', () => {
  const root = loop();
  jarl(root, 'goal', '--paragraph', 'One line', '--by', 'owner');
  const lines = log(root).split('\n').length;
  assert.match(jarl(root, 'goal', '--paragraph', 'One line', '--by', 'owner'), /^goal paragraph unchanged: One line$/);
  assert.equal(log(root).split('\n').length, lines);
  assert.match(refuses(root, 'goal', '--paragraph', 'one\n\ntwo', '--by', 'owner'), /one paragraph/);
  assert.match(refuses(root, 'goal', '--paragraph', 'Check: npm test', '--by', 'owner'), /machine line/);
  assert.match(refuses(root, 'goal', '--paragraph', '## Heading', '--by', 'owner'), /heading/);
  assert.match(refuses(root, 'goal', '--paragraph', 'x', '--set', 'Check: npm test', '--by', 'owner'), /one part at a time/);
  assert.match(refusesBare(root, 'goal', '--paragraph', 'x'), /--by/);
});

test('a goal given as an argument is refused with the --paragraph form on its ready line', () => {
  const root = loop();
  const said = refuses(root, 'goal', 'Nowy cel', '--by', 'jarl');
  assert.match(said, /--paragraph/);
  assert.match(said.trim().split('\n').at(-1), /^jarl\.mjs goal --paragraph "<goal-paragraph>" --by "<who>"$/);
});

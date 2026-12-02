// A check judged by eye is proved by the file it was judged on: evidence --file <path> --line <n> records a row with the
// file's hash that names the check line. A free note proves no line, and a test line takes no file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

const lined = () => {
  const root = makeLoop({ prefix: 'jarl-line-file-', via: 'cli' });
  jarl(root, 'new', 'the window layout', '--tier', 'standard', '--acceptance', '[check] the window shows two columns side by side', '--acceptance', '[test] the layout keeps its width');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  mkdirSync(join(root, 'shots'));
  writeFileSync(join(root, 'shots', 'layout.png'), 'a picture of two columns');
  for (const by of ['w1', 'rev1']) jarl(root, 'evidence', '1', '--ran', 'npm test', '--saw', 'pass 1', '--line', '2', '--by', by);
  return root;
};
const states = (root) => [...jarl(root, 'show', '1').matchAll(/^line \d \[\w+\] (\w+)/gm)].map((m) => m[1]);

test('a check line is proved by a row that attaches the file it was judged on and names the line', () => {
  const root = lined();
  for (const by of ['w1', 'rev1']) assert.match(jarl(root, 'evidence', '1', '--file', 'shots/layout.png', '--line', '1', '--by', by), /^1 evidence row recorded for acceptance line 1$/);
  assert.match(jarl(root, 'show', '1'), /\*\*ran \(line 1\):\*\* attach shots\/layout\.png sha256:[0-9a-f]{64} size:24 · \*\*saw:\*\* shots\/layout\.png: 24 bytes/);
  assert.deepEqual(states(root), ['proved', 'proved']);
  jarl(root, 'review', '1', 'approve', '--by', 'rev1', 'read the screenshot, two columns side by side');
  assert.equal(run(root, ['set', '1', 'done', 'proved']).status, 0);
});

test('a free note proves no line, a file that is not there or a test line is refused, and a hand-written row of that shape is refused', () => {
  const root = lined();
  jarl(root, 'evidence', '1', 'opened the screenshot, two columns', '--by', 'w1');
  assert.deepEqual(states(root), ['unproved', 'proved'], 'a note proves nothing');
  assert.match(refuses(root, 'evidence', '1', '--file', 'shots/gone.png', '--line', '1', '--by', 'w1'), /no such file: shots\/gone\.png/);
  assert.match(refuses(root, 'evidence', '1', '--file', 'shots/layout.png', '--line', '2', '--by', 'w1'), /line 2 of 1 is a \[test\] line: a file proves a \[check\] line alone/);
  assert.match(refuses(root, 'evidence', '1', '--ran', `attach shots/layout.png sha256:${'a'.repeat(64)} size:24`, '--saw', 'ok', '--line', '1', '--by', 'w1'), /a row shaped as an attachment is written only by --file/);
});

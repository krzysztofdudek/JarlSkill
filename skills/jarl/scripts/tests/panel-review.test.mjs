// A read line can name the reviewers whose live approves must all stand, "· reviewers: a, b, c": done refuses naming who is
// missing, and next --as shows the issue as waiting for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

const PANEL = '[read] each reviewer scores the design at least 9.5 · reviewers: prawnik, opiekun, ekonom';
const panel = () => {
  const root = makeLoop({ prefix: 'jarl-panel-', via: 'cli' });
  jarl(root, 'new', 'the design of the law', '--tier', 'standard', '--acceptance', PANEL);
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  return root;
};
const approve = (root, by) => jarl(root, 'review', '1', 'approve', '--by', by, 'read the design, it scores 9.6');

test('an issue that names three reviewers is refused by done while one of them has no live approve, and the refusal names the missing one', () => {
  const root = panel();
  approve(root, 'prawnik');
  approve(root, 'opiekun');
  const said = refuses(root, 'set', '1', 'done');
  assert.match(said, /^1 waits for the approves of the reviewers its line 1 names: ekonom has none that stands/);
  assert.doesNotMatch(said.split('\n')[0], /prawnik|opiekun/);
});

test('the same issue closes once all three approve after its last round', () => {
  const root = panel();
  approve(root, 'prawnik');
  jarl(root, 'review', '1', 'changes', '--by', 'opiekun', 'Important: the second chapter contradicts the first');
  jarl(root, 'round', '1', 'the chapters contradict each other');
  approve(root, 'ekonom');
  assert.match(refuses(root, 'set', '1', 'done'), /^1 waits for the approves of the reviewers its line 1 names: prawnik, opiekun have none that stands/, 'an approve from before the round is spent');
  approve(root, 'prawnik');
  approve(root, 'opiekun');
  assert.equal(run(root, ['set', '1', 'done', 'the panel approved']).status, 0);
});

test('next --as jarl lists the issue as waiting for the named reviewers', () => {
  const root = panel();
  approve(root, 'prawnik');
  const row = JSON.parse(jarl(root, 'next', '--as', 'jarl', '--json')).rows.find((r) => r.id === '1');
  assert.equal(row.what, 'review');
  assert.deepEqual(row.waitingFor, ['opiekun', 'ekonom']);
  assert.match(jarl(root, 'next', '--as', 'jarl'), /^- 1 the design of the law: waits for the approves of opiekun, ekonom, the reviewers its lines name; raise them/m);
});

test('status names the reviewers an issue waits for when its read line names a panel and only some of them have approved', () => {
  const root = panel();
  approve(root, 'prawnik');
  approve(root, 'opiekun');
  const row = JSON.parse(jarl(root, 'status', '--json')).inFlightRows.find((r) => r.id === '1');
  assert.match(row.next, /^waits for the approves of ekonom, the reviewers its lines name/);
  assert.match(jarl(root, 'status'), /waits for the approves of ekonom, the reviewers its lines name/);
});

test('after a round, status says the issue is back with the worker, as next does, not that the panel is to be raised', () => {
  const root = makeLoop({ prefix: 'jarl-panel-', via: 'cli' });
  jarl(root, 'new', 'the design of the law', '--tier', 'standard', '--acceptance', '[test] the draft builds', '--acceptance', PANEL);
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  jarl(root, 'evidence', '1', '--ran', 'npm test', '--saw', 'pass 1', '--line', '1', '--by', 'w1');
  approve(root, 'prawnik');
  jarl(root, 'review', '1', 'changes', '--by', 'opiekun', 'Important: the second chapter contradicts the first');
  jarl(root, 'round', '1', 'the chapters contradict each other');
  assert.match(jarl(root, 'next', '--as', 'jarl'), /sent back by a round/);
  const row = JSON.parse(jarl(root, 'status', '--json')).inFlightRows.find((r) => r.id === '1');
  assert.match(row.next, /^sent back by a round/);
});

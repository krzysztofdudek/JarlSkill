// Every new ruling takes a scope: decide without --applies-to is refused, and the refusal lists the scopes. history is the
// scope of a one-off decision: kept in the record, binding nothing later, and not in force. A loop that holds rulings from
// before, with no scope, still works, and status and resume say how many of them there are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jarl, refuses, run, loop as makeLoop } from './helpers.mjs';

const loop = () => makeLoop({ prefix: 'jarl-every-scoped-', via: 'cli', dotGit: false });
const json = (root, ...args) => JSON.parse(jarl(root, ...args, '--json'));
const decisionsPath = (root) => join(root, '.jarl', 'decisions.md');

test('decide without --applies-to is refused, and the refusal lists the scopes, history among them', () => {
  const root = loop();
  const said = refuses(root, 'decide', 'pick-a', 'We take library a.', '--by', 'jarl');
  assert.match(said, /^every ruling takes a scope with --applies-to: history \(a one-off decision that binds nothing later\), loop, or selectors joined by "and"/);
  assert.match(said, /\njarl\.mjs decide "<slug>" "<a-ruling>" --by "<who>" --applies-to "<selectors>"\n$/);
  assert.equal(json(root, 'decisions').length, 0, 'nothing was written');
});

test('a ruling with --applies-to history is kept in the record and is not counted as in force by decisions --live, resume or next', () => {
  const root = loop();
  jarl(root, 'new', 'the work', '--acceptance', '[read] it works');
  jarl(root, 'set', '1', 'dropped', 'not needed');
  jarl(root, 'decide', 'picked-a', 'We took library a for the export.', '--applies-to', 'history', '--settles', '1', '--by', 'jarl');
  jarl(root, 'decide', 'standing', 'Reports name their branch.', '--applies-to', 'loop', '--by', 'jarl');
  assert.match(readFileSync(decisionsPath(root), 'utf8'), /We took library a for the export\.\n\n\*\*Applies to:\*\* history\n/);
  assert.match(jarl(root, 'decisions'), /picked-a · by jarl · applies to history — We took library a/);
  assert.doesNotMatch(jarl(root, 'decisions'), /picked-a[^\n]*ENDED/, 'a one-off decision has not ended: it never bound anything');
  assert.deepEqual(json(root, 'decisions', '--live').map((d) => d.slug), ['standing']);
  assert.deepEqual(json(root, 'resume').rulings.map((d) => d.slug), ['standing']);
  assert.match(jarl(root, 'resume'), /\n1 ruling\(s\) in force: /);
  for (const as of ['jarl', 'owner', 'w1']) {
    const next = json(root, 'next', '--as', as);
    assert.ok(!next.rules.some((r) => r.slug === 'picked-a'), as);
    assert.equal(next.rows.some((r) => r.ruling === 'picked-a'), as === 'jarl', `${as}: the work a one-off decision settles is the jarl's to file again, and no one else's`);
  }
  assert.deepEqual(json(root, 'decisions', '--as', 'worker').map((d) => d.slug), ['standing']);
  assert.match(refuses(root, 'decide', 'pick-b', 'Take b.', '--applies-to', 'loop', '--under', 'picked-a', '--by', 'jarl'), /--under "picked-a" is not a ruling in force/);
  assert.match(refuses(root, 'decide', 'x', 'text', '--applies-to', 'history and role worker', '--by', 'jarl'), /history takes no other selector/);
});

test('a one-off decision that reads as an instruction is told the call that makes it a rule, keeping its slug', () => {
  const root = loop();
  const r = run(root, ['decide', 'no-push', 'Never push on a Friday.', '--applies-to', 'history', '--by', 'jarl']);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /note: no-push reads as an instruction and its scope is history, so no brief or view hands it to anyone[^\n]*jarl\.mjs decide no-push --applies-to "<selectors>" --by "<who>"/);
  assert.equal(run(root, ['decide', 'took-a', 'We took library a.', '--applies-to', 'history', '--by', 'jarl']).stderr, '');
});

test('a loop that holds old rulings with no scope still works, and status and resume say how many there are', () => {
  const root = loop();
  jarl(root, 'decide', 'scoped', 'Reports name their branch.', '--applies-to', 'loop', '--by', 'jarl');
  writeFileSync(decisionsPath(root), `${readFileSync(decisionsPath(root), 'utf8')}\n## 2026-01-02 · old-one\nWe keep the old flag.\n\n**By:** jarl\n\n## 2026-01-03 · old-two\nThe export stays in CSV.\n\n**By:** jarl\n`);
  assert.deepEqual(json(root, 'decisions', '--live').map((d) => d.slug), ['scoped', 'old-one', 'old-two']);
  const line = /2 ruling\(s\) in force have no scope and reach no one: give each a scope with jarl\.mjs decide "<slug>" --applies-to "<selectors>" --by "<who>"/;
  assert.match(jarl(root, 'status'), line);
  assert.match(jarl(root, 'resume'), line);
  assert.equal(json(root, 'status').unscopedRulings, 2);
  jarl(root, 'decide', 'old-one', '--applies-to', 'history', '--by', 'jarl');
  assert.match(jarl(root, 'status'), /\n1 ruling\(s\) in force have no scope/);
  jarl(root, 'decide', 'old-two', '--applies-to', 'loop', '--by', 'jarl');
  assert.doesNotMatch(jarl(root, 'status'), /have no scope/);
  assert.equal(json(root, 'status').unscopedRulings, undefined);
});

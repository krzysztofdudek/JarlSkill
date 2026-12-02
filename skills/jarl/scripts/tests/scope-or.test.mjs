// A scope of selector groups joined by "or", each group selectors joined by "and", "and" binding tighter: a rule written
// once reaches every reader that one of its groups holds for, and the views print the scope as the ruling holds it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jarl, refuses, loop as makeLoop } from './helpers.mjs';
import { parseScope, readLoop, ruleMatches } from '../jarl-lib.mjs';

const loop = () => makeLoop({ prefix: 'jarl-scope-or-', via: 'cli', dotGit: false });
const json = (root, ...args) => JSON.parse(jarl(root, ...args, '--json'));
const slugs = (o) => o.rules.map((r) => r.slug);

function threeWorkers() {
  const root = loop();
  for (const tag of ['a', 'b', 'c']) {
    jarl(root, 'new', `work ${tag}`, '--acceptance', '[read] it works', '--tags', tag);
  }
  ['1', '2', '3'].forEach((id, k) => jarl(root, 'set', id, 'in-progress', 'go', '--worker', `w-${'abc'[k]}`, '--branch', `jarl/${id}-work`));
  return root;
}

test('a rule with "tag a or tag b" reaches a worker of an issue tagged a and one tagged b, and not one tagged c', () => {
  const root = threeWorkers();
  const out = jarl(root, 'decide', 'either-part', 'Both parts run the shared suite.', '--applies-to', 'tag a or tag b', '--by', 'coordinator');
  assert.match(out, /decided either-part · by coordinator · applies to tag a or tag b/);
  assert.match(readFileSync(join(root, '.jarl', 'decisions.md'), 'utf8'), /\n\*\*Applies to:\*\* tag a or tag b\n/);
  assert.ok(slugs(json(root, 'next', '--as', 'w-a')).includes('either-part'));
  assert.ok(slugs(json(root, 'next', '--as', 'w-b')).includes('either-part'));
  assert.ok(!slugs(json(root, 'next', '--as', 'w-c')).includes('either-part'));
  assert.match(jarl(root, 'brief', '1'), /- either-part · tag a or tag b · by coordinator — Both parts run the shared suite\./);
  assert.doesNotMatch(jarl(root, 'brief', '3'), /either-part/);
});

test('decisions and resume print the scope as written, with its "or"', () => {
  const root = threeWorkers();
  jarl(root, 'decide', 'either-part', 'Both parts run the shared suite.', '--applies-to', 'Tag a OR role reviewer and tag b', '--by', 'coordinator');
  assert.match(jarl(root, 'decisions'), /either-part · by coordinator · applies to tag a or role reviewer and tag b — Both parts/);
  assert.equal(json(root, 'decisions')[0].appliesTo, 'tag a or role reviewer and tag b');
  assert.match(jarl(root, 'resume', '--as', 'jarl'), /\n- either-part · tag a or role reviewer and tag b · by coordinator — Both parts run the shared suite\./);
});

test('"and" binds tighter than "or"; loop stays alone, and a group that does not parse is refused with the shape', () => {
  const root = threeWorkers();
  const read = readLoop(join(root, '.jarl'));
  const reader = (role, id) => ({ roles: new Set([role]), slice: null, moments: new Set(['start']), issues: [read.byId.get(id)] });
  const holds = (scope, r) => ruleMatches(root, { groups: parseScope(scope) }, r);
  const scope = 'role worker and tag a or tag c';
  assert.ok(holds(scope, reader('worker', '1')));
  assert.ok(!holds(scope, reader('reviewer', '1')), 'role worker binds to tag a alone');
  assert.ok(holds(scope, reader('reviewer', '3')));
  assert.ok(!holds(scope, reader('worker', '2')));
  assert.match(refuses(root, 'decide', 'x', 'text', '--applies-to', 'loop or tag a', '--by', 'coordinator'), /loop takes no other selector/);
  assert.match(refuses(root, 'decide', 'x', 'text', '--applies-to', 'tag a or colour blue', '--by', 'coordinator'), /"colour blue" is not a selector of --applies-to: history \(a one-off decision that binds nothing later\), loop, or selectors joined by "and", groups of them joined by "or"/);
  assert.match(refuses(root, 'decide', 'x', 'text', '--applies-to', 'tag a or issue 9', '--by', 'coordinator'), /no such issue: 9/);
});

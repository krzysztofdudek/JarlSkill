// Plain resume, the director's boot, reads as the jarl: it prints the rules of role jarl and the rules of the issues in
// play that the jarl holds, the same rules next --as jarl prints, and SKILL.md's first moves say so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jarl, skillText, loop as makeLoop } from './helpers.mjs';

const loop = () => makeLoop({ prefix: 'jarl-resume-jarl-', via: 'cli', dotGit: false });
const json = (root, ...args) => JSON.parse(jarl(root, ...args, '--json'));

test('in a loop with a rule of role jarl and a rule of a tag an open issue carries, the director\'s boot prints both', () => {
  const root = loop();
  jarl(root, 'new', 'design the page', '--acceptance', '[read] it reads well', '--tags', 'design');
  jarl(root, 'decide', 'state-true', 'Keep the state file true after every move.', '--applies-to', 'role jarl', '--by', 'owner', '--quote', 'stan ma być prawdziwy');
  jarl(root, 'decide', 'design-cycle', 'A design issue is shown to the owner before it is built.', '--applies-to', 'tag design', '--by', 'jarl');
  jarl(root, 'decide', 'for-workers', 'Workers run the suite.', '--applies-to', 'role worker', '--by', 'jarl');
  const text = jarl(root, 'resume');
  assert.match(text, /\n## Rules for the jarl \(\d+\)\n/);
  assert.match(text, /\n- state-true · role jarl · by owner — Keep the state file true after every move\.\n/);
  assert.match(text, /\n- design-cycle · tag design · by jarl — A design issue is shown to the owner before it is built\.\n/);
  assert.doesNotMatch(text, /Workers run the suite/);
  assert.deepEqual(json(root, 'resume').rules.map((r) => r.slug), json(root, 'next', '--as', 'jarl').rules.map((r) => r.slug), 'the boot reads as next --as jarl does');
});

test('SKILL.md\'s first moves name the call that shows the director its rules', () => {
  const skill = skillText('SKILL.md');
  const moves = skill.slice(skill.indexOf('## First moves'), skill.indexOf('## The roles'));
  assert.match(moves, /`resume`[^\n]*the jarl's rules/);
});

test('plain resume and next --as jarl leave the coordinator\'s escalation rule out for the jarl, and resume --as a coordinator still prints it', () => {
  const root = loop();
  jarl(root, 'new', 'open work', '--acceptance', '[read] it works');
  jarl(root, 'goal', '--set', 'Coordinators: Ada');
  const own = json(root, 'next', '--as', 'jarl').rules.map((r) => r.slug);
  assert.ok(own.includes('jarl:coordinator-scope-holds'), 'the jarl is the coordinator of the issues in no slice');
  assert.ok(!own.includes('jarl:coordinator-escalates'));
  assert.ok(!json(root, 'resume').rules.some((r) => r.slug === 'jarl:coordinator-escalates'));
  assert.doesNotMatch(jarl(root, 'resume'), /jarl:coordinator-escalates/);
  assert.match(jarl(root, 'resume', '--as', 'Ada'), /\n- jarl:coordinator-escalates · role coordinator · references\/jarl\.md — /);
});

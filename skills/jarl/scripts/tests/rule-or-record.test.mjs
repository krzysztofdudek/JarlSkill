// A ruling meant for agents reaches nobody when its scope is history: decide says so when such a ruling reads as an
// instruction, and a rule is delivered as the instruction alone, with none of the lines that record how it came to be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { jarl, run, loop as makeLoop } from './helpers.mjs';
import { readLoop, rulesFor } from '../jarl-lib.mjs';
import { ruleLines } from '../lib/rules.mjs';

const fresh = () => makeLoop({ prefix: 'jarl-rule-record-', via: 'cli', dotGit: false });

test('decide says when a one-off decision reads as an instruction, and names the call that makes it a rule', () => {
  const root = fresh();
  for (const [n, text] of ['Never push to main.', 'Workers must run the tests before they report.', 'Run the linter before every commit.', 'Always name the branch in a report.', "Don't edit the vendored copy."].entries()) {
    const r = run(root, ['decide', '--applies-to', 'history', `i-${n}`, text, '--by', 'jarl']);
    assert.equal(r.status, 0);
    assert.match(r.stderr, /note: i-\d+ reads as an instruction and its scope is history, so no brief or view hands it to anyone/, text);
    assert.match(r.stderr, /jarl\.mjs decide i-\d+ --applies-to "<selectors>" --by "<who>"/, text);
  }
});

// Rulings of a real loop, written as one-off decisions. The first five are instructions to agents; the rest record what was found, chosen
// or read, and hold the words that oblige or forbid only as part of what they describe.
const INSTRUCTIONS = [
  'The owner, 2026-10-02: "Just so you know, you do not make any fixes until I tell you" (translated from Polish). Findings from the bug hunt go into this loop as issues; none is fixed until the owner says which.',
  'The owner, 2026-10-04: "Only close out the open work and do not open new tasks. I will let you know when you can" (translated from Polish). We finish the six packages in progress.',
  'Krzysztof, 2026-11-03 (translated from Polish, a swear word made neutral): "Stop, not Fable, never." No agent of the family\'s work runs on the Fable model.',
  'Hard work goes to Opus 5.5 at high; its reviews and every takeover go to Fable 5.2 at high. Packages already running keep their worker.',
  'New work avoids Fable 5.2 for cost: hard work goes to Sonnet 5.5 at high, its reviews and every takeover to Opus 5.5 at xhigh.',
];
const RECORDS = [
  'Issue 340\'s line 2 is read as: a file above the size limit is never decoded to text for a rule; a rule that reads only its path is not affected.',
  'On 2026-11-09 the jarl read the backlog against the release branches and put a list of seven corrections to the owner. 142 and 143 adopt Runes 1.1.0, because 1.0.1 was never published.',
  'Issue 566\'s line 1 is proved red before against the extractors the work changed, not against the walker, which already walks in linear time; those inputs stay as pins that must stay green.',
  'The release moves to Friday, because the review ran long and the backlog was never read.',
  'Krzysztof, 2026-10-29 (translated from Polish): "The deadline is Friday." The loop records it and goes on.',
];

test('the note is for rulings that tell agents what to do, and not for those that describe what was found or chosen', () => {
  const root = fresh();
  for (const [n, text] of INSTRUCTIONS.entries()) assert.match(run(root, ['decide', '--applies-to', 'history', `real-i-${n}`, text, '--by', 'jarl']).stderr, /reads as an instruction/, text);
  for (const [n, text] of RECORDS.entries()) assert.doesNotMatch(run(root, ['decide', '--applies-to', 'history', `real-r-${n}`, text, '--by', 'jarl']).stderr, /reads as an instruction/, text);
});

test('decide stays quiet about a rule and about a one-off decision that records a choice', () => {
  const root = fresh();
  const scoped = run(root, ['decide', 'scoped', 'Never push to main.', '--applies-to', 'role worker', '--by', 'jarl']);
  assert.doesNotMatch(scoped.stderr, /reads as an instruction/);
  for (const [n, text] of ['The owner chose option b on Tuesday.', 'The release moves to Friday.', 'Issue 4 is dropped because it is a duplicate of 2.'].entries()) {
    const r = run(root, ['decide', '--applies-to', 'history', `record-${n}`, text, '--by', 'jarl']);
    assert.doesNotMatch(r.stderr, /reads as an instruction/, text);
  }
});

test('a rule is delivered as its instruction alone: the ruling it was made under and the owner\'s words stay in the record', () => {
  const root = fresh();
  jarl(root, 'decide', '--applies-to', 'loop', 'mandate', 'A standing mandate.', '--by', 'jarl');
  jarl(root, 'decide', 'under-rule', 'Run the tests.', '--applies-to', 'role worker', '--by', 'jarl', '--under', 'mandate');
  jarl(root, 'decide', 'owner-rule', 'Keep reports short.', '--applies-to', 'role worker', '--by', 'owner', '--quote', 'Yes, keep them short.');
  const read = readLoop(join(root, '.jarl'));
  const reader = { roles: new Set(['worker']), slice: null, moments: new Set(['start']), issues: [] };
  const rules = rulesFor(root, read, reader, '2026-11-12');
  const text = (slug) => ruleLines(rules.find((r) => r.slug === slug)).join('\n');
  assert.equal(text('under-rule').split(' — ')[1], 'Run the tests.');
  assert.match(text('under-rule'), /^- under-rule · role worker · by jarl · under mandate — Run the tests\.$/);
  assert.match(text('owner-rule'), /^- owner-rule · role worker · by owner — Keep reports short\.$/);
  assert.doesNotMatch(text('under-rule') + text('owner-rule'), /Made under|owner's words/);
  assert.match(jarl(root, 'decisions'), /owner-rule · by owner · applies to role worker — Keep reports short\. · the owner's words: "Yes, keep them short\."/, 'the record keeps them');
});

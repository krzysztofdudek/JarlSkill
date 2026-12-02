// An approve files each finding that blocks nothing as a new issue whose Source points back to the reviewed issue, so a
// remark costs no round: the approved issue goes done while those stay open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jarl, loop as makeLoop, refuses, run } from './helpers.mjs';

const json = (root, ...args) => JSON.parse(jarl(root, ...args, '--json'));
const approved = () => {
  const root = makeLoop({ prefix: 'jarl-follow-up-', via: 'cli' });
  jarl(root, 'new', 'export to csv', '--tier', 'standard', '--acceptance', '[test] the export writes csv');
  jarl(root, 'set', '1', 'in-progress', 'go', '--worker', 'w1');
  for (const by of ['w1', 'rev1']) jarl(root, 'evidence', '1', '--ran', 'npm test', '--saw', 'pass 3', '--line', '1', '--by', by);
  return root;
};

test('an approve files each --follow-up finding as a new issue whose Source points back to the reviewed issue', () => {
  const root = approved();
  const said = json(root, 'review', '1', 'approve', '--by', 'rev1', 'read the diff, the export is right', '--kind', 'gap',
    '--follow-up', 'Minor: the test could check the header row too', '--follow-up', 'Minor: the csv writer repeats the quoting rule');
  assert.deepEqual(said.followUps, ['2', '3']);
  for (const [id, text] of [['2', 'Minor: the test could check the header row too'], ['3', 'Minor: the csv writer repeats the quoting rule']]) {
    const issue = json(root, 'show', id);
    assert.equal(issue.title, text);
    assert.equal(issue.status, 'open');
    assert.match(issue.fields.source, /^review-of-1#\S+$/, 'Source points back to issue 1');
    assert.equal(issue.fields['found by'], 'rev1');
  }
  assert.notEqual(json(root, 'show', '2').fields.source, json(root, 'show', '3').fields.source, 'each finding has a Source of its own');
  assert.match(jarl(root, 'show', '1'), /follow-up, filed as 2: Minor: the test could check the header row too/);
});

test('the approved issue goes done while its follow-ups stay open, and a changes verdict takes no --follow-up', () => {
  const root = approved();
  assert.match(refuses(root, 'review', '1', 'approve', '--by', 'rev1', 'read the diff, the export is right', '--follow-up', 'Minor: the test could check the header row too'), /^a follow-up finding is filed with the kind of the work, --kind/);
  jarl(root, 'review', '1', 'approve', '--by', 'rev1', 'read the diff, the export is right', '--kind', 'gap', '--follow-up', 'Minor: the test could check the header row too');
  assert.equal(run(root, ['set', '1', 'done', 'approved']).status, 0);
  assert.equal(json(root, 'show', '1').status, 'done');
  assert.equal(json(root, 'show', '2').status, 'open');
  const root2 = approved();
  assert.match(refuses(root2, 'review', '1', 'changes', '--by', 'rev1', 'Important: the header row is lost', '--follow-up', 'Minor: a nit'), /--follow-up goes with approve/);
  assert.equal(json(root2, 'list').length, 1, 'nothing was filed');
});

test('the reviewer\'s brief shows --follow-up with --kind, and a review written in that form is accepted', () => {
  const root = approved();
  const brief = jarl(root, 'brief', '1', '--role', 'reviewer');
  const form = /`(--kind <kind> --follow-up "<follow-up-finding>")`/.exec(brief.split('## The verdict')[1] ?? '');
  assert.ok(form, 'the verdict section shows --follow-up with --kind');
  assert.equal(run(root, ['review', '1', 'approve', '--by', 'rev1', 'read the diff, the export is right', '--kind', 'gap', '--follow-up', 'Minor: the test could check the header row too']).status, 0, 'the form, filled, is accepted');
});

// A finding filed by review --outside or by import names its kind, as new does: without one it is refused with the kinds
// of the loop, unless the loop's profile declares a default kind, which it then records. Neither records a bug unasked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as R from '../record.mjs';
import * as J from '../jarl.mjs';
import { gitRepo, jarl, loop as makeLoop, refusesBare, run } from './helpers.mjs';
import { snapshot } from './import-kit.mjs';

const KINDS = /bug, gap, cleanup, docs, test, research, process(?!, promise)/;
const issues = (root) => readdirSync(join(root, '.jarl', 'issues')).filter((f) => f.endsWith('.md'));
const lastLine = (said) => said.trim().split('\n').at(-1);

function leased(initFlags = []) {
  const root = makeLoop({ prefix: 'jarl-filed-kind-', via: 'cli', dotGit: false, initFlags });
  jarl(root, 'new', 'the csv export', '--acceptance', '[read] the export writes csv', '--repo', gitRepo({ prefix: 'jarl-filed-kind-tool-' }).dir);
  jarl(root, 'set', '1', 'in-progress', 'start', '--worker', 'w1');
  return root;
}
const ownProfile = () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jarl-filed-kind-profile-')), 'p.json');
  writeFileSync(file, JSON.stringify({ 'jarl-profile': 1, name: 'own', statuses: J.BUILTIN_STATUSES, fields: { Kind: { enum: ['feature', 'fix'], default: 'fix' } } }));
  return file;
};
const findings = (list) => {
  const file = join(mkdtempSync(join(tmpdir(), 'jarl-filed-kind-findings-')), 'findings.json');
  writeFileSync(file, JSON.stringify(list));
  return file;
};
const review = (root, ...more) => ['review', '1', 'approve', 'read the diff and the test, the export writes csv', '--by', 'rev-a', '--model', 'm', '--outside', 'Important: the json export drops the header row', ...more];

test('review --outside without --kind is refused with the kinds of the loop and writes nothing; with --kind the finding is filed under it', () => {
  const root = leased();
  const before = snapshot(root);
  const said = refusesBare(root, ...review(root));
  assert.match(said, /--kind/);
  assert.match(said, KINDS);
  assert.match(lastLine(said), /--kind "<kind>"/);
  assert.deepEqual(snapshot(root), before);
  const filed = run(root, review(root, '--kind', 'gap'), { bare: true });
  assert.equal(filed.status, 0, filed.stderr);
  assert.equal(R.findIssue(root, '2').kind, 'gap');
});

test('review --kind names the kind of a work item only, and goes with --outside', () => {
  const root = leased();
  assert.match(refusesBare(root, ...review(root, '--kind', 'wait')), /a finding is work, never a promise or a wait/);
  assert.match(refusesBare(root, ...review(root, '--kind', 'nonsense')), KINDS);
  const alone = refusesBare(root, 'review', '1', 'approve', 'read the diff and the test, the export writes csv', '--by', 'rev-a', '--model', 'm', '--kind', 'gap');
  assert.match(alone, /--kind names the kind of the issues --outside files/);
  assert.deepEqual(issues(root).length, 1);
});

test('import of a finding with no kind is refused with the kinds of the loop and writes nothing; --kind or a mapped kind files it', () => {
  const root = makeLoop({ prefix: 'jarl-filed-kind-import-', via: 'cli', dotGit: false });
  const file = findings([{ id: 'finding-1', title: 'Mapped', claim: 'One.', kind: 'risk' }, { id: 'finding-2', title: 'Unnamed', claim: 'Two.' }]);
  const before = snapshot(root);
  const said = refusesBare(root, 'import', file, '--source', 'ext/kinds', '--by', 'jarl');
  assert.match(said, /finding-2/);
  assert.doesNotMatch(said, /finding-1/);
  assert.match(said, KINDS);
  assert.match(lastLine(said), /--kind "<kind>"/);
  assert.deepEqual(snapshot(root), before);
  const mapped = run(root, ['import', findings([{ id: 'finding-3', title: 'Mapped', claim: 'Three.', kind: 'risk' }]), '--source', 'ext/kinds', '--by', 'jarl'], { bare: true });
  assert.equal(mapped.status, 0, mapped.stderr);
  assert.equal(R.findIssue(root, '1').kind, 'gap');
  const given = run(root, ['import', file, '--source', 'ext/kinds', '--kind', 'research', '--by', 'jarl'], { bare: true });
  assert.equal(given.status, 0, given.stderr);
  assert.deepEqual([R.findIssue(root, '2').kind, R.findIssue(root, '3').kind], ['research', 'research']);
});

test('import of more than ten findings with no kind is refused with their count and ten of their ids, then the kinds and the form with --kind', () => {
  const root = makeLoop({ prefix: 'jarl-filed-kind-many-', via: 'cli', dotGit: false });
  const file = findings(Array.from({ length: 25 }, (_, n) => ({ id: `finding-${n + 1}`, title: `Unnamed ${n + 1}`, claim: 'One.' })));
  const said = refusesBare(root, 'import', file, '--source', 'ext/kinds', '--by', 'jarl');
  const reason = said.trim().split('\n')[0];
  assert.match(reason, /^25 findings hold no kind of this loop/);
  for (let n = 1; n <= 10; n++) assert.match(reason, new RegExp(`\\bfinding-${n}\\b`));
  for (let n = 11; n <= 25; n++) assert.doesNotMatch(reason, new RegExp(`\\bfinding-${n}\\b`));
  assert.match(reason, /15 more/);
  assert.match(reason, KINDS);
  assert.match(lastLine(said), /--kind "<kind>"/);
  assert.equal(issues(root).length, 0);
});

test('a profile that declares a default kind files an outside finding and an unnamed finding under it', () => {
  const root = leased(['--profile', ownProfile()]);
  const filed = run(root, review(root), { bare: true });
  assert.equal(filed.status, 0, filed.stderr);
  assert.equal(R.findIssue(root, '2').kind, 'fix');
  const imported = run(root, ['import', findings([{ id: 'finding-1', title: 'Unnamed', claim: 'One.' }]), '--source', 'ext/kinds', '--by', 'jarl'], { bare: true });
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(R.findIssue(root, '3').kind, 'fix');
});

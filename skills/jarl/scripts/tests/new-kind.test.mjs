// An issue filed at the command line or through the tools names its kind: new without --kind is refused with the kinds
// of the loop, unless the loop's profile declares a default kind. The library's newIssue keeps the profile's default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as R from '../record.mjs';
import * as mcp from '../jarl-mcp.mjs';
import * as J from '../jarl.mjs';
import { loop as makeLoop, jarl, refusesBare, run } from './helpers.mjs';

const loop = () => makeLoop({ prefix: 'jarl-new-kind-', via: 'cli', dotGit: false });
const issues = (root) => readdirSync(join(root, '.jarl', 'issues')).filter((f) => f.endsWith('.md'));

test('new without --kind is refused with the kinds of the loop, and nothing is filed', () => {
  const root = loop();
  const said = refusesBare(root, 'new', 'a prototype', '--by', 'jarl');
  assert.match(said, /--kind/);
  assert.match(said, /bug, gap, cleanup, docs, test, research, process, promise, wait/);
  assert.match(said.trim().split('\n').at(-1), /^jarl\.mjs new "<title>" --by "<who>" --kind "<kind>"$/);
  assert.deepEqual(issues(root), []);
  assert.match(jarl(root, 'new', 'a prototype', '--kind', 'research'), /^filed 1/);
});

test('the tool refuses a filing with no kind the same way', () => {
  const root = loop();
  const r = mcp.callTool('jarl_new', { by: 'jarl', title: 'a prototype', root });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /--kind|kind/);
  assert.deepEqual(issues(root), []);
});

test('a profile that declares a default kind files under it when none is given, and the library keeps the profile default', () => {
  const root = makeLoop({ prefix: 'jarl-new-kind-profile-', via: 'library', dotGit: false });
  const profile = join(root, 'p.json');
  writeFileSync(profile, JSON.stringify({ 'jarl-profile': 1, name: 'own', statuses: J.BUILTIN_STATUSES, fields: { Kind: { enum: ['feature', 'fix'], default: 'fix' } } }));
  const own = makeLoop({ prefix: 'jarl-new-kind-own-', via: 'cli', dotGit: false, initFlags: ['--profile', profile] });
  const filed = run(own, ['new', 'a change', '--by', 'jarl'], { bare: true });
  assert.equal(filed.status, 0, filed.stderr);
  assert.equal(R.findIssue(own, '1').kind, 'fix');
  const lib = R.newIssue(root, 'from a composer', { acceptance: '[read] it works' });
  assert.equal(R.findIssue(root, lib.id).kind, 'bug');
});

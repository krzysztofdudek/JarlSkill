// The record contract: record.mjs is the one surface another tool may vendor, so its exports are held here exactly —
// every name, whether it is a value or a function, and each function's parameters as written (a parameter with a
// default is optional, marked ?). Adding, removing, renaming or re-shaping an export fails this test. There is one
// contract, the current one: a change to it changes its table and its fingerprint together.
import './tmp-cleanup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FINDINGS } from './findings.mjs';

const R = await import('../record.mjs');
const CLI = await import('../jarl.mjs');

const CONTRACT = 'jarl-record/4';
const CONTRACTS = {
  [CONTRACT]: {
    RECORD_API: 'value',
    resolveRoot: '(root, from)',
    jarlDir: '(root)',
    hasLiveLoop: '(root)',
    initLoop: '(root, goal, opts?)',
    loadIssues: '(root)',
    findIssue: '(root, id)',
    decisions: '(root, opts?)',
    loadAsks: '(root)',
    parseIssue: '(text, file)',
    renderIssue: '(spec)',
    mergedOf: '(issue)',
    evidenceRows: '(issue)',
    PROFILE_VERSION: 'value',
    STATUS_FLAGS: 'value',
    DEFAULT_PROFILE: 'value',
    validateProfile: '(json, where)',
    readProfileFile: '(file)',
    loadProfile: '(root)',
    describeProfile: '(profile)',
    withLock: '(root, fn)',
    writeAtomic: '(path, text)',
    newIssue: '(root, title, opts?)',
    setStatus: '(root, ids, status, why, opts?)',
    setField: '(root, ids, field, value, opts?)',
    setBody: '(root, id, opts?)',
    setTags: '(root, ids, ops, opts?)',
    setPriority: '(root, ids, priority, opts?)',
    setFiles: '(root, id, files, opts?)',
    setRepo: '(root, id, path, opts?)',
    setAfter: '(root, id, ids, opts?)',
    setSource: '(root, id, refs, opts?)',
    addEvidence: '(root, ids, text, opts?)',
    review: '(root, ids, verdict, findings, opts?)',
    recordMerged: '(root, ids, opts?)',
    addRound: '(root, id, what, opts?)',
    decide: '(root, slug, ruling, opts?)',
    ask: '(root, question, opts?)',
    answer: '(root, id, text, opts?)',
    appendLog: '(root, event, opts?)',
    statusData: '(root, opts?)',
    resumeData: '(root, opts?)',
    briefData: '(root, id, opts?)',
  },
};

// The table's fingerprint: changing the table means changing this too.
const FROZEN = { [CONTRACT]: 'f65daf1b8c380e43a2b9cf2caca493039cfccb63b37c24dc2c47036db35ee6d6' };

// A function's parameters as written in its source: `opts = {}` reads as opts?.
function paramsOf(fn) {
  const src = fn.toString();
  const open = src.indexOf('(');
  let depth = 0;
  let close = open;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    if (src[i] === ')') { depth -= 1; if (depth === 0) { close = i; break; } }
  }
  const inner = src.slice(open + 1, close).trim();
  if (!inner) return '()';
  return `(${inner.split(',').map((p) => p.trim()).map((p) => (p.includes('=') ? `${p.split('=')[0].trim()}?` : p)).join(', ')})`;
}
// A module's signature: each export by name, 'value' or its parameters.
function signatureOf(mod) {
  return Object.fromEntries(Object.keys(mod).sort().map((k) => [k, typeof mod[k] === 'function' ? paramsOf(mod[k]) : 'value']));
}
const sorted = (t) => Object.fromEntries(Object.keys(t).sort().map((k) => [k, t[k]]));
const fingerprint = (t) => createHash('sha256').update(JSON.stringify(sorted(t))).digest('hex');

test('record.mjs declares its contract version, and its exports are exactly that version\'s table', () => {
  assert.equal(R.RECORD_API, CONTRACT);
  assert.ok(CONTRACTS[R.RECORD_API], `no table for ${R.RECORD_API} — write one in this test`);
  assert.deepEqual(signatureOf(R), sorted(CONTRACTS[R.RECORD_API]), `record.mjs does not match ${R.RECORD_API}: a changed export needs a new contract version`);
});

test('record.mjs keeps one contract and no table of an earlier one', () => {
  assert.equal(R.RECORD_APIS, undefined);
  assert.deepEqual(Object.keys(CONTRACTS), [CONTRACT]);
});

test('a published contract table is frozen: its fingerprint never changes', () => {
  for (const [version, table] of Object.entries(CONTRACTS)) {
    assert.ok(FROZEN[version], `${version} has no frozen fingerprint`);
    assert.equal(fingerprint(table), FROZEN[version], `the table of ${version} was edited in place — publish a new version instead`);
  }
});

test('the contract check fails on an added, a removed or a re-shaped export', () => {
  const table = sorted(CONTRACTS[R.RECORD_API]);
  const same = { ...R };
  assert.deepEqual(signatureOf(same), table);
  assert.notDeepEqual(signatureOf({ ...R, extra() {} }), table, 'an added export');
  const less = { ...R };
  delete less.setStatus;
  assert.notDeepEqual(signatureOf(less), table, 'a removed export');
  assert.notDeepEqual(signatureOf({ ...R, setStatus(root, ids, status) { return [root, ids, status]; } }), table, 'a changed signature');
  assert.equal(paramsOf(function f(a, b = 1, { c } = {}) { return [a, b, c]; }), '(a, b?, { c }?)');
});

test('record.mjs names every export by hand and stands only on jarl-lib.mjs, which stands only on the modules of lib/ and they on Node built-ins', () => {
  const here = (f) => readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), 'utf8');
  const record = here('record.mjs');
  const lib = here('jarl-lib.mjs');
  const modules = readdirSync(fileURLToPath(new URL('../lib/', import.meta.url))).filter((f) => f.endsWith('.mjs')).sort();
  assert.doesNotMatch(record, /^export \*/m, 'record.mjs enumerates its exports; no export *');
  // Every specifier the module loads: static imports (one line or many), side-effect imports, export … from, and
  // import() — a dynamic import whose argument is not a string literal is refused outright, since it cannot be checked.
  const imports = (text) => {
    assert.doesNotMatch(text, /\bimport\s*\(\s*[^'"\s]/, 'a dynamic import of a computed specifier');
    return [...text.matchAll(/\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] || m[2] || m[3]);
  };
  assert.deepEqual(imports("import {\n  a,\n  b,\n} from './x.mjs';\nimport './y.mjs';\nexport { c } from './z.mjs';\nconst d = await import('./w.mjs');"), ['./x.mjs', './y.mjs', './z.mjs', './w.mjs']);
  assert.throws(() => imports('const m = await import(name);'), /computed specifier/);
  assert.deepEqual(imports(record).filter((s) => !s.startsWith('node:')), ['./jarl-lib.mjs']);
  assert.deepEqual(imports(lib).filter((s) => !(s.startsWith('./lib/') && modules.includes(s.slice('./lib/'.length)))), []);
  for (const m of modules) assert.deepEqual(imports(here(`lib/${m}`)).filter((s) => !s.startsWith('node:') && !(s.startsWith('./') && modules.includes(s.slice(2)))), [], `lib/${m}`);
  // What a vendored copy carries is record.mjs, jarl-lib.mjs and lib/: the files record.mjs reaches, and no other.
  const reached = new Set();
  const walk = (f) => {
    if (reached.has(f)) return;
    reached.add(f);
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : '';
    for (const s of imports(here(f))) if (s.startsWith('./')) walk(`${dir}${s.slice(2)}`);
  };
  walk('record.mjs');
  assert.deepEqual([...reached].filter((f) => f !== 'record.mjs' && f !== 'jarl-lib.mjs' && !f.startsWith('lib/')), []);
});

test('the record through record.mjs: a loop opened, an issue carried to done and merged, rulings, a question, the views', () => {
  const root = mkdtempSync(join(tmpdir(), 'jarl-record-'));
  try {
    assert.equal(R.resolveRoot('x', root), join(root, 'x'));
    assert.equal(R.hasLiveLoop(root), false);
    R.initLoop(root, 'the goal', { committed: true });
    assert.equal(R.hasLiveLoop(root), true);
    assert.equal(R.newIssue(root, 'first', { acceptance: '[read] it works' }).id, '001');
    R.newIssue(root, 'second', { acceptance: '[read] it works', after: '1' });
    assert.throws(() => R.setStatus(root, '1', 'done'), /no approving review/);
    const lease = R.setStatus(root, '1', 'in-progress', undefined, { worker: 'w1' });
    assert.equal(lease.worker, 'w1');
    R.addEvidence(root, '1', undefined, { line: 1, ran: 'npm test', saw: 'ok' });
    R.review(root, '1', 'approve', FINDINGS, { by: 'reviewer' });
    assert.equal(R.setStatus(root, '1', 'done').status, 'done');
    R.recordMerged(root, '1', { sha: 'abc1234', ci: 'green' });
    assert.deepEqual(R.mergedOf(R.findIssue(root, '1')), { sha: 'abc1234', repo: null, ci: 'green' });
    assert.deepEqual(R.evidenceRows(R.findIssue(root, '1')).map(({ ran, saw }) => ({ ran, saw })), [{ ran: 'npm test', saw: 'ok' }]);
    // A retracted row is struck through and is no longer an evidence row; the library call is the CLI's (opts { retract, by }).
    R.addEvidence(root, '1', undefined, { line: 1, ran: 'wrong check', saw: 'wrong result' });
    assert.equal(R.evidenceRows(R.findIssue(root, '1')).length, 2);
    assert.equal(R.addEvidence(root, '1', 'it ran in the wrong place', { retract: '2', by: 'reviewer' }).retracted, 2);
    assert.deepEqual(R.evidenceRows(R.findIssue(root, '1')).map(({ ran, saw }) => ({ ran, saw })), [{ ran: 'npm test', saw: 'ok' }]);
    assert.equal(R.addRound(root, '2', 'failed once').round, 1);
    R.decide(root, 'one', 'first ruling', { 'applies-to': 'loop' });
    R.decide(root, 'two', 'second ruling', { 'applies-to': 'loop', supersedes: 'one', settles: '2' });
    assert.deepEqual(R.decisions(root, { live: true }).map((d) => d.slug), ['two']);
    assert.equal(R.ask(root, 'which?', { issue: '2' }).id, '001');
    assert.equal(R.answer(root, 'a-001', 'this').issue, '002');
    assert.equal(R.loadAsks(root)[0].state, 'answered');
    assert.deepEqual(R.appendLog(root, 'an event'), { logged: 'an event' });
    assert.throws(() => R.appendLog(root, ''), /log requires/);
    R.setTags(root, '1,2', ['+x']);
    R.setPriority(root, '2', '1');
    R.setFiles(root, '2', 'a.mjs');
    R.setBody(root, '2', { what: 'the what' });
    assert.equal(R.findIssue(root, '2').sections.what.trim(), 'the what');
    const status = R.statusData(root);
    assert.equal(status.done, 1);
    assert.equal(status.goal, 'the goal');
    const resume = R.resumeData(root, { log: 3 });
    assert.equal(resume.goal, 'the goal');
    assert.equal(resume.log.length, 3);
    // an issue round-trips through render and parse
    const text = R.renderIssue({ id: '009', title: 'T', kind: 'gap', priority: '2', tier: 'standard', tags: [], files: [], foundBy: 'me' });
    assert.equal(R.parseIssue(text, 'x.md').title, 'T');
    // the lock is left free after each call
    assert.equal(existsSync(join(R.jarlDir(root), '.lock')), false);
    assert.equal(R.withLock(root, () => existsSync(join(R.jarlDir(root), '.lock'))), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the profile through record.mjs: a declared field is written by setField, never mistaken for a status', () => {
  const root = mkdtempSync(join(tmpdir(), 'jarl-record-profile-'));
  try {
    const file = join(root, 'profile.json');
    writeFileSync(file, JSON.stringify({ 'jarl-profile': R.PROFILE_VERSION, name: 'p', statuses: { open: ['dispatchable'], doing: ['holds-claim'], done: ['settles-dependents', 'terminal', 'closes-record'] }, fields: { Area: { enum: ['a', 'b'] } } }));
    assert.equal(R.readProfileFile(file).profile.name, 'p');
    assert.throws(() => R.validateProfile({ 'jarl-profile': 1 }), /not a valid profile/);
    R.initLoop(root, 'g', { profile: file });
    assert.equal(R.describeProfile(R.loadProfile(root)).name, 'p');
    assert.deepEqual(R.describeProfile(R.DEFAULT_PROFILE).statuses.map((s) => s.name), ['open', 'in-progress', 'done', 'dropped', 'deferred']);
    R.newIssue(root, 't', { acceptance: '[read] it works' });
    assert.deepEqual(R.setField(root, '1', 'Area', 'b'), { id: '001', field: 'Area', value: 'b' });
    assert.throws(() => R.setField(root, '1', 'Area', 'z'), /Area must be one of/);
    assert.throws(() => R.setStatus(root, '1', 'area', 'b'), /is a field this loop's profile declares, not a status/);
    assert.throws(() => R.setField(root, '1', 'doing', 'x'), /not a field this loop's profile declares/);
    assert.equal(R.setStatus(root, '1', 'doing', undefined, { worker: 'w1' }).status, 'doing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('set says who asked: the command line and the MCP tools pass caller cli, a library call defaults to record', () => {
  const root = mkdtempSync(join(tmpdir(), 'jarl-record-caller-'));
  try {
    const file = join(root, 'profile.json');
    writeFileSync(file, JSON.stringify({ 'jarl-profile': R.PROFILE_VERSION, name: 'p', statuses: { open: ['dispatchable'], doing: { flags: ['holds-claim'], 'set-by': 'record' }, done: ['settles-dependents', 'terminal', 'closes-record'] } }));
    R.initLoop(root, 'g', { profile: file });
    R.newIssue(root, 't', { acceptance: '[read] it works' });
    const moves = () => readFileSync(join(root, '.jarl', 'log.md'), 'utf8').split('\n').filter((l) => l.includes('001 → doing')).length;
    assert.throws(() => CLI.dispatch(root, 'set', ['1', 'doing'], { by: 'jarl' }), /set by the record only/, 'the command line asks as cli');
    assert.equal(moves(), 0, 'a refused move leaves no log line');
    R.setStatus(root, '1', 'doing', undefined, { worker: 'w1' });
    assert.equal(moves(), 1, 'a library call asks as record, and its move is in the log');
    R.setStatus(root, '1', 'open');
    assert.throws(() => R.setStatus(root, '1', 'doing', undefined, { caller: 'cli' }), /set by the record only/, 'a library call may ask as cli');
    assert.equal(moves(), 1);
    assert.throws(() => R.setStatus(root, '1', 'open', undefined, { caller: 'someone' }), /caller must be one of: cli, record/);
    // the command line cannot pass a caller of its own: --caller is not a flag of set
    assert.throws(() => CLI.parseArgs(['set', '1', 'open', '--caller', 'record']), /unknown flag --caller/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the shared values record.mjs hands out are frozen, and a profile carries the fields the contract names', () => {
  assert.ok(Object.isFrozen(R.STATUS_FLAGS));
  assert.deepEqual([...R.STATUS_FLAGS], ['dispatchable', 'holds-claim', 'settles-dependents', 'terminal', 'closes-record', 'needs-reason']);
  assert.ok(Object.isFrozen(R.DEFAULT_PROFILE));
  for (const k of ['statuses', 'kinds', 'tiers', 'fields', 'sections']) assert.ok(Object.isFrozen(R.DEFAULT_PROFILE[k]), k);
  assert.throws(() => { 'use strict'; R.STATUS_FLAGS.push('x'); }, TypeError);
  for (const k of ['name', 'declared', 'initial', 'statuses', 'kinds', 'kindDefault', 'tiers', 'tierDefault', 'fields', 'sections', 'acceptance']) assert.ok(Object.hasOwn(R.DEFAULT_PROFILE, k), k);
  for (const k of ['is', 'with', 'flagsOf', 'active', 'unfinished', 'field']) assert.equal(typeof R.DEFAULT_PROFILE[k], 'function', k);
});

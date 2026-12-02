// Rounds, branches and checks.

import { lstatSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { LIVENESS_MINUTES, ROUNDS_BEFORE_TAKEOVER, fieldText, hole, need, noSeparators } from './base.mjs';
import { needNoOwnersWords } from './owner.mjs';
import { git, gitBytes } from './git.mjs';
import { canonical, jarlDir, nowMs, portablePath } from './where.mjs';
import { branchIssueId, idKey, idsNamed } from './ids.mjs';
import { ATTACH_MAX_BYTES, DEFAULT_PROFILE, loadProfile } from './profile.mjs';
import { appendLog, goalLines, oneLine, parseStamp, readGoal } from './journal.mjs';
import { journalById, leaseOfMove, withoutWorktree } from './log.mjs';
import { findIssue, loadIssues, mergedOf } from './issues.mjs';
import { readLoop } from './loop.mjs';
import { baseOf, fetchedRefs, fileAt, isGitRepo, issuePlaces, issueRepoPaths, issueRepos, refsIn, repoFromInput, repoLabel, listedWorktrees, repoOf, reposNamed, worktreeState, worktreesOf } from './repositories.mjs';
import { awaitsMerge, ceilingTier } from './models.mjs';

// ---- rounds, branches, checks ------------------------------------------------------------------

export function roundsOf(root, id) {
  return (journalById(root).get(id) || []).filter((e) => e.type === 'round').length;
}

// The findings a round line records after its number and its standing, in the order of the rounds.
const FINDINGS_MAX = 10000;
function findingsOfRounds(entries) {
  return entries.filter((e) => e.type === 'round').map((e) => /^\S+ round \d+ \((?:count|takeover) \d+ of \d+\) · findings (\d+) · /.exec(e.text)).map((m) => (m ? Number(m[1]) : null));
}

// What to change for the fresh worker, from the tier the issue carries: a tier up while one exists, and from the top
// tier a different model or a changed approach. Every step is a choice, so a loop that bars a model can take another.
// The tiers and their order are the loop's profile's; a Tier the profile does not have has no tier above it, so the step
// is another model or approach. After the first takeover the tier was already offered, so later advice leaves it out: the
// issue's Tier stays as filed, and a model other than the ones that held the issue is the step. `held` is every model
// the issue's leases recorded, in the order they first held it.
// Where the profile names a ceiling (`ceiling`, its tier's place among the tiers and the model), no tier above it is offered.
function takeoverAdvice(tiers, tier, held, n, takeovers, ceiling = null) {
  const model = held.length ? held.join(', ') : 'the one that failed';
  const unknown = held.length ? '' : ' (its lease did not record one)';
  const at = tiers.findIndex((t) => t.toLowerCase() === String(tier).toLowerCase());
  const capped = ceiling !== null && at !== -1 && at >= ceiling.at && (at + 1 < tiers.length || at > ceiling.at);
  const above = at === -1 || capped ? undefined : tiers[at + 1];
  const top = tiers[tiers.length - 1];
  const tried = held.length > 1 ? `it has failed ${times(n)} on the models that held it` : `the same model at the same tier has failed this ${times(n)}`;
  const lead = 'For whoever raises the fresh worker: ';
  if (takeovers > 1) return `${lead}put it on a model that has not held this issue (${held.length ? `it was held on ${model}` : 'its leases recorded no model'}), or change the approach — it has failed ${times(n)} since the last takeover, and an earlier takeover has not settled it.`;
  if (at === -1) return `${lead}${tier} is not a tier of this loop's profile (${tiers.join(', ')}), so put it on a model other than ${model}${unknown}, or change the approach — ${tried}.`;
  if (above) return `${lead}raise it one tier up from ${tier} (to ${above}), or put it on a model other than ${model}${unknown}, or change the approach — ${tried}.`;
  if (capped) return `${lead}the profile's ceiling (${ceiling.ceiling}) allows no tier above ${tiers[ceiling.at]}, so put it on a model other than ${model}${unknown} that the profile allows, or change the approach — ${tried}.`;
  return `${lead}${tier} is the top tier (${top}), so put it on a model other than ${model}${unknown}, or change the approach — ${tried}.`;
}

// Where an issue stands in the count to its next takeover, before the round being recorded. The limit is read from the
// goal each time, as it reads now: its `Takeover (<kind>): <rounds>` line for the kind, else its bare `Takeover: <rounds>`
// line, else three. The count is of the red rounds after the last takeover, or from the first round. Each round line
// cmdRound writes carries its standing (`(count <k> of <limit>)`, or `(takeover <k> of <limit>)` on the round that took
// over). A round line without one was written by a writer that knows no limit and printed the takeover block at every
// round from the third (ROUNDS_BEFORE_TAKEOVER) on, so such a line is read as the takeover it printed, and the count after
// it agrees with that block. So a changed limit takes effect at the next round, whether goal --set or a hand edit changed
// it: a limit lowered to the count or below gives the takeover at the next round, and a raised one waits for the count to
// reach it. Returns { limit, since (the rounds after the last takeover), takeovers (the takeovers so far) }.
function takeoverStanding(root, issue, entries) {
  const lines = goalLines(readGoal(jarlDir(root))).takeovers;
  const limit = lines.kinds[String(issue.kind).toLowerCase()] ?? lines.bare ?? ROUNDS_BEFORE_TAKEOVER;
  let since = 0;
  let takeovers = 0;
  let rounds = 0;
  let last = null;
  for (const e of entries) {
    if (e.type !== 'round') continue;
    rounds += 1;
    const tookOver = e.standing ? e.standing.takeover : (e.number ?? rounds) >= ROUNDS_BEFORE_TAKEOVER;
    if (tookOver) { takeovers += 1; since = 0; last = e.n; } else since += 1;
  }
  return { limit, since, takeovers, last };
}

// A takeover is due for an issue from the round that reached the limit until a lease is handed over after it: the round
// reads the takeover it printed, and the handover is the takeover done (its reason is the worker's business, as a
// takeover's brief is for any handover). `events` are the issue's events.
export function takeoverDue(root, issue, events) {
  const { last } = takeoverStanding(root, issue, events);
  if (last === null) return false;
  return !events.some((e) => e.type === 'move' && e.handover && e.n > last);
}

// A reason that names a takeover: takeover, take over, taken over, take-over, taking over, in any case.
const TAKEOVER_REASON = /\btak(?:e|es|en|ing)[- ]?overs?\b/i;
// Whether the issue was taken over, read from its moves alone: a move into a status that holds the claim, naming a worker
// other than the one the lease before it named, with a reason that names a takeover. A round's count or its standing is
// never one: the block a round prints is advice, and the takeover is the lease that changes hands on it, which an issue
// with no round line can have too. `events` are the issue's events.
function takenOver(profile, events) {
  let leased = false;
  let worker = null;
  for (const e of events) {
    if (e.type !== 'move' || !profile.is(e.to, 'holds-claim')) continue;
    const next = e.lease ? e.lease.worker : null;
    if (leased && next && next !== worker && TAKEOVER_REASON.test(leaseOfMove(e.text, e.written ?? e.id, e.to).reason)) return true;
    leased = true;
    if (next) worker = next;
  }
  return false;
}

const times = (k) => `${k} time${k === 1 ? '' : 's'}`;

export function cmdRound(root, rawId, what, dry = false, opts = {}) {
  needNoOwnersWords('the round', what);
  need(what, 'round requires "<text>", what failed', () => ({ arg: 1, value: '<what-failed>' }));
  need(opts['finding-count'] === undefined || opts.findings === undefined, '--findings and --finding-count are one count of findings: give --finding-count', () => ({ drop: '--findings' }));
  const found = opts['finding-count'] ?? opts.findings;
  need(found === undefined || (/^\d+$/.test(String(found)) && Number(found) <= FINDINGS_MAX), `--finding-count must be a whole number up to ${FINDINGS_MAX} (got "${found}")`, () => ({ flag: '--finding-count', value: hole('<count>') }));
  const issue = findIssue(root, rawId);
  need(issue, `no such issue: ${rawId}`, () => ({ replace: rawId, value: '<id>' }));
  if (dry) return { id: issue.id };
  const n = roundsOf(root, issue.id) + 1;
  // A takeover starts a new count: the next one comes after as many rounds of the new worker as the goal's limit says
  // at each of those rounds. Each round line carries its standing, and the count reads it.
  const standing = takeoverStanding(root, issue, journalById(root).get(issue.id) || []);
  const { limit } = standing;
  const since = standing.since + 1;
  const takeover = since >= limit;
  const takeovers = standing.takeovers + (takeover ? 1 : 0);
  // The standing is in brackets before the first separator, where a writer that records none writes nothing, so neither
  // the text nor a line of such a writer can pose as one; text that opens like a findings count is set behind an empty
  // count, so it is never read as one.
  const typed = found === undefined ? (/^findings \d+ · /.test(what) ? 'findings - · ' : '') : `findings ${Number(found)} · `;
  appendLog(root, `${issue.id} round ${n} (${takeover ? 'takeover' : 'count'} ${since} of ${limit}) · ${typed}${what}`);
  const entries = journalById(root).get(issue.id) || [];
  // One place per round, in the order of the rounds, so the n-th number is the n-th round's.
  const findings = findingsOfRounds(entries);
  const gaps = findings.includes(null) ? ' (a dash: the round recorded no count)' : '';
  const trend = findings.some((x) => x !== null) ? `Findings per round: ${findings.map((x) => (x === null ? '-' : x)).join(', ')}${gaps}.\n\n` : '';
  // A move line names the lease's worktree, a place on the machine that wrote it, and the block is read on another one.
  const log = entries.filter((e) => e.type !== 'filed').map((e) => `- ${e.at} · ${e.type === 'move' ? withoutWorktree(e.text, e.written ?? e.id, e.to) : e.text}`).join('\n');
  const held = [...new Set([...entries.filter((e) => e.type === 'move' && e.model).map((e) => e.model), ...(fieldText(issue.fields.model) ? [fieldText(issue.fields.model)] : [])])];
  const advice = takeoverAdvice(loadProfile(root).tiers, issue.tier, held, since, takeovers, takeover ? ceilingTier(root) : null);
  const block = takeover ? `## Takeover\n\n${advice}\n\n${trend}A prior worker attempted issue ${issue.id} ${times(since)} (${n} round${n === 1 ? "" : "s"} in all); the issue is yours now. Its rounds so far:\n\n\`\`\`\n${log}\n\`\`\`\n` : null;
  return { id: issue.id, round: n, since, limit, takeover, block, ...(found === undefined ? {} : { findings: Number(found) }) };
}

const ASSERT_RE = /\b(expect\(|assert\.|assert\(|assert |t\.(Error|Fatal|Errorf|Fatalf)\(|Assert\.|should\.|\.toBe|\.toEqual)/g;

function countAsserts(root, ref, files) {
  let n = 0;
  for (const f of files) {
    const text = git(root, ['show', `${ref}:${f}`]);
    if (text === null) continue;
    n += (text.match(ASSERT_RE) || []).length;
  }
  return n;
}

function isTestFile(f) { return /(^|\/)(test|tests|spec|__tests__)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$|Tests?\.[a-z]+$/.test(f); }

// The most notes a check prints; the rest are counted, so a branch of thousands of lines cannot flood the output.
export const NOTE_LIMIT = 20;
// A line that starts a conflict marker as git writes one: seven < or > followed by a space or nothing, or seven = alone.
const markerStart = (text) => (/^(<{7}|>{7})(?: |$)/.test(text) || /^={7}$/.test(text));
// The notes on what the diff of `range` adds: each added line that starts a conflict marker, each added file over
// ATTACH_MAX_BYTES (the largest file Jarl accepts as an attachment, so the one size the record already calls too big),
// and, where `held` (the ids of the loop) is given, each added line that names an issue. Only added lines and added files
// count, a removed line or a file that grew never does. Each note is { kind, file, line, text, … } for a line, and
// { kind: 'large-file', file, bytes } for a file.
export function addedContentNotes(repo, range, { held = null } = {}) {
  // The prefixes are git's defaults whatever the repository's or the machine's settings (diff.noprefix, diff.srcPrefix, diff.dstPrefix,
  // diff.mnemonicPrefix): the header of each file is read as b/<path>.
  const diff = git(repo, ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0', range]) || '';
  const notes = [];
  let file = null;
  let line = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (oldLeft > 0 && text.startsWith('-')) oldLeft -= 1;
      else if (newLeft > 0 && text.startsWith('+')) {
        const added = noSeparators(oneLine(text.slice(1)));
        if (markerStart(text.slice(1).replace(/\s+$/, ''))) notes.push({ kind: 'conflict-marker', file, line, text: added });
        const ids = held ? idsNamed(added, held, { introducedOnly: true }) : [];
        if (ids.length) notes.push({ kind: 'issue-number', file, line, ids, text: added });
        newLeft -= 1;
        line += 1;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) { oldLeft = Number(hunk[1] ?? 1); line = Number(hunk[2]); newLeft = Number(hunk[3] ?? 1); }
    else if (text.startsWith('+++ ')) file = headerPath(text.slice(4));
  }
  notes.push(...largeFileNotes(repo, range));
  return notes;
}
// The file a "+++ " header of a diff names after the change, or null for /dev/null. git writes a path that holds a space
// with a tab after it, and a path that holds a double quote, a backslash, a control character or a byte over 0x7f (that
// last under core.quotePath, its default) in double quotes, C-style: those bytes as \" \\ \t \n and the like, or as octal.
const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
function headerPath(header) {
  let path = header.replace(/\t$/, '');
  if (path.length > 1 && path.startsWith('"') && path.endsWith('"')) {
    const bytes = [];
    for (const [, octal, escaped, plain] of path.slice(1, -1).matchAll(/\\([0-7]{1,3})|\\(.)|([^\\]+)/gsu)) {
      if (octal !== undefined) bytes.push(Number.parseInt(octal, 8));
      else if (escaped !== undefined) bytes.push(...(Object.hasOwn(C_ESCAPES, escaped) ? [C_ESCAPES[escaped]] : Buffer.from(escaped, 'utf8')));
      else bytes.push(...Buffer.from(plain, 'utf8'));
    }
    path = Buffer.from(bytes).toString('utf8');
  }
  return path.startsWith('b/') ? path.slice(2) : null;
}
// The files the diff of `range` adds that are over ATTACH_MAX_BYTES, as { kind: 'large-file', file, bytes }, read from the
// blobs the diff names in one batch call.
function largeFileNotes(repo, range) {
  const raw = git(repo, ['diff', '--raw', '--diff-filter=A', '--no-renames', '-z', range]);
  if (!raw) return [];
  const parts = raw.split('\0').filter(Boolean);
  const added = [];
  for (let k = 0; k + 1 < parts.length; k += 2) {
    const fields = parts[k].split(' ');
    if (fields.length >= 5 && /^[0-9a-f]+$/.test(fields[3]) && !/^0+$/.test(fields[3])) added.push({ file: parts[k + 1], blob: fields[3] });
  }
  if (!added.length) return [];
  const sizes = gitBytes(repo, ['cat-file', '--batch-check=%(objectsize) %(objecttype)'], `${added.map((a) => a.blob).join('\n')}\n`);
  if (sizes === null) return [];
  const rows = sizes.toString('utf8').split('\n').filter(Boolean);
  return added.flatMap((a, k) => {
    const [bytes, type] = (rows[k] || '').split(' ');
    return type === 'blob' && Number(bytes) > ATTACH_MAX_BYTES ? [{ kind: 'large-file', file: a.file, bytes: Number(bytes) }] : [];
  });
}
// What one note says, on one line.
export function addedNoteText(n) {
  if (n.kind === 'conflict-marker') return `${n.file}:${n.line} starts a conflict marker · ${n.text}`;
  if (n.kind === 'large-file') return `${n.file} is an added file of ${n.bytes} bytes, over the ${ATTACH_MAX_BYTES} bytes (64 MiB) Jarl accepts as an attachment`;
  return `${n.file}:${n.line} names issue ${n.ids.join(', ')} · ${n.text}`;
}
// The lines a check prints for its notes: each note on one line, then how many were left out past the limit.
export function renderCheckNotes(out) {
  const lines = out.notes.map((n) => `note ${addedNoteText(n)}`);
  if (out.notesOmitted) lines.push(`… and ${out.notesOmitted} more notes not shown`);
  return lines.join('\n');
}

// scope <id> --branch <b> bounds the diff by that issue's Files; scope --branch <b> with no id bounds it by the
// union of Files over every issue that records Branch <b> (in progress or done) — a package on one shared
// branch passes in one call instead of failing each issue for the files of the others.
// The commits a branch carries beyond the base, or null when git does not know the branch or the base.
function commitsBeyond(repo, base, branch) {
  const n = git(repo, ['rev-list', '--count', `${base}..${branch}`]);
  return n === null ? null : Number(n);
}
// The refusal of a branch no issue records. When the branch carries commits, it says how many and what to file.
function unrecordedBranch(root, flags) {
  const repo = flags.repo !== undefined ? repoFromInput(root, flags.repo).main : root;
  const base = flags.base || baseOf(root, repo);
  const carried = commitsBeyond(repo, base, flags.branch);
  if (carried) return `no issue records branch ${flags.branch}: it carries ${carried} commit(s) beyond ${base} and no issue holds it (work without an issue) — file the issue, then set it in-progress --branch ${flags.branch}`;
  return `no issue records branch ${flags.branch} — name one (scope <id> --branch ${flags.branch}), or record the package: set <ids> in-progress --branch ${flags.branch}`;
}

export function cmdCheck(root, rawId, flags) {
  need(flags.branch, 'scope requires --branch <worker-branch>', () => ({ flag: '--branch', value: '<worker-branch>' }));
  let pkg;
  if (rawId === undefined) {
    const profile = loadProfile(root);
    pkg = loadIssues(root).filter((i) => i.fields.branch === flags.branch && (profile.is(i.status, 'holds-claim') || profile.is(i.status, 'closes-record')));
    if (!pkg.length) need(false, unrecordedBranch(root, flags), () => [{ first: ['jarl.mjs', 'new', '<what-the-branch-does>', '--kind', hole('<kind>'), '--tier', hole('<tier>')] }, { first: ['jarl.mjs', 'set', '<the-id-new-prints>', 'in-progress', '<why>', '--branch', flags.branch] }, { retry: true }]);
    if (flags.repo === undefined) {
      const repos = new Map();
      for (const i of pkg) for (const r of issuePlaces(root, i)) repos.set(r, [...(repos.get(r) || []), i.id]);
      need(repos.size === 1, `the issues on ${flags.branch} name different repositories (${[...repos.values()].map((ids) => ids.join(', ')).join('; ')}) — check them one by one, or pass --repo`, () => ({ arg: 0, value: hole('<id>') }));
    }
  } else {
    const issue = findIssue(root, rawId);
    need(issue, `no such issue: ${rawId}`, () => ({ replace: rawId, value: '<id>' }));
    pkg = [issue];
    need(flags.repo !== undefined || reposNamed(issue).length <= 1, `${issue.id} names several repositories (${reposNamed(issue).join(', ')}) — check one at a time with --repo <path>`, () => ({ flag: '--repo', value: hole('<name-or-path>') }));
  }
  const issue = pkg[0];
  const repo = flags.repo !== undefined ? repoFromInput(root, flags.repo).main : repoOf(root, reposNamed(issue)[0]);
  const realRepo = canonical(repo);
  const where = repo === root ? '' : ` in ${repo}`;
  const base = flags.base || baseOf(root, repo);
  const tip = git(repo, ['rev-parse', '--verify', flags.branch]);
  need(tip, `no such branch: ${flags.branch}${where}`, () => ({ flag: '--branch', value: '<worker-branch>' }));
  const mergeBase = git(repo, ['merge-base', base, flags.branch]);
  need(mergeBase, `no merge base between ${base} and ${flags.branch}${where}`, () => ({ flag: '--base', value: '<base-branch>' }));
  const commits = (git(repo, ['rev-list', '--count', `${mergeBase}..${flags.branch}`]) || '0');
  const changed = (git(repo, ['diff', '--name-only', `${mergeBase}..${flags.branch}`]) || '').split('\n').filter(Boolean);
  // A change proves itself with a test and announces itself in the changelog, so neither is ever
  // "outside" the issue: the scope check is about source, not about the two files every issue touches.
  const alwaysInScope = (f) => isTestFile(f) || /(^|\/)CHANGELOG\.md$/i.test(f);
  // A declared file is read from the top of the repository, the base the in-place gate reads too. Scope only bounds the
  // diff, so it is lenient on top of that: a file declared relative to a subdirectory (a plugin's own skill body) also
  // matches a diff path that ends in it at a "/" boundary; the gate compares the path whole.
  const pathMatches = (f, d) => {
    const dd = d.replace(/\/+$/, '');
    return f === dd || f.startsWith(`${dd}/`) || f.endsWith(`/${dd}`);
  };
  // The diff's paths are inside the repository read, so a file the issue declares with its
  // repository's name first is matched by the path after that name.
  // `--repo` on the command reads the paths as the issue's own Repo field would.
  // An issue that names several repositories bounds the diff by the files it declares in the one read here.
  const listsRepo = (i) => Boolean(i.fields.repo) && issuePlaces(root, i).includes(realRepo);
  const named = (i) => (flags.repo !== undefined && !listsRepo(i) ? { ...i, fields: { ...i.fields, repo: portablePath(repo) } } : i);
  const here = pkg.flatMap((i) => i.files.map((d) => ({ d, at: fileAt(root, named(i), d) }))).filter((x) => canonical(x.at.repo) === realRepo);
  const declaredFiles = [...new Set(here.map((x) => x.d))];
  const declared = here.map((x) => x.at.path);
  const outside = declaredFiles.length ? changed.filter((f) => !alwaysInScope(f) && !declared.some((d) => pathMatches(f, d))) : [];
  const noFiles = pkg.length > 1 ? pkg.filter((i) => !here.some((x) => i.files.includes(x.d))).map((i) => i.id) : [];
  const testsBase = (git(repo, ['ls-tree', '-r', '--name-only', mergeBase]) || '').split('\n').filter(isTestFile);
  const testsTip = (git(repo, ['ls-tree', '-r', '--name-only', flags.branch]) || '').split('\n').filter(isTestFile);
  const removedTests = testsBase.filter((f) => !testsTip.includes(f));
  const touchedTests = changed.filter(isTestFile);
  const assertsBase = countAsserts(repo, mergeBase, [...new Set([...touchedTests, ...removedTests])]);
  const assertsTip = countAsserts(repo, flags.branch, touchedTests);
  const items = [
    { name: 'commits beyond base', ok: Number(commits) > 0, note: `${commits} commit(s) on ${flags.branch} beyond ${mergeBase.slice(0, 7)}` },
    { name: 'diff inside declared files', ok: outside.length === 0, note: (declaredFiles.length ? (outside.length ? `outside ${declaredFiles.join(', ')}: ${outside.join(', ')}` : `${changed.length} file(s), all inside`) : `no files declared on the ${pkg.length > 1 ? 'issues' : 'issue'} — nothing to bound the diff by`) + (noFiles.length ? ` (${noFiles.join(', ')} declare${noFiles.length === 1 ? 's' : ''} no files)` : '') },
    { name: 'test files', ok: removedTests.length === 0, note: removedTests.length ? `removed: ${removedTests.join(', ')}` : `${testsTip.length} on the branch, ${touchedTests.length} touched, none removed` },
    { name: 'assertions in touched tests', ok: assertsTip >= assertsBase, note: `${assertsBase} → ${assertsTip}` },
  ];
  const notes = addedContentNotes(repo, `${base}...${flags.branch}`, { held: new Set(loadIssues(root).map((i) => i.id)) });
  return { id: rawId === undefined ? null : issue.id, ids: pkg.map((i) => i.id), branch: flags.branch, repo, base, mergeBase, changed, items, notes: notes.slice(0, NOTE_LIMIT), notesOmitted: Math.max(0, notes.length - NOTE_LIMIT), ok: items.every((i) => i.ok) };
}

// Every jarl/* branch, plus every branch some worktree has checked out that is not the base: a
// worker that never renamed its branch still did the work, and a listing that hides it would
// hide a report. Such a branch is marked unnamed so the merger renames it before merging.
// With --repo, all of it is read in that repository, for a loop whose workers change another one.
// Worker branches in one repository, or — with no --repo — in the loop's own repository and in every repository
// an open or in-progress issue names, each row carrying the repository's name. The boot reads this to see a worker
// branch with commits as a report, and in a loop whose issues point at other repositories that is where they are.
export function cmdBranches(root, flags) {
  const minutes = livenessOf(goalLines(readGoal(jarlDir(root))), flags).minutes;
  const issues = loadIssues(root);
  const repos = flags.repo !== undefined ? [repoFromInput(root, flags.repo).main] : loopRepos(root, issues);
  // The leases that hold a live approve and wait for their merge are not idle for that wait (see leaseState).
  const loop = readLoop(jarlDir(root));
  const approved = new Set(loop.issues.filter((i) => loop.profile.is(i.status, 'holds-claim') && awaitsMerge(loop, i)).map((i) => i.id));
  return repos.flatMap((repo) => branchesIn(root, repo, flags, issues, minutes, approved));
}

const DONE_BRANCH = { delete: '  DONE → delete', dirty: '  DONE (worktree dirty)', unknown: '  DONE (worktree state unknown)', unverified: '  DONE (merged by record, branch not in base) — verify' };
function renderBranchWorktree(b) {
  if (!b.worktree) return '(no worktree)';
  const state = b.worktreeGone ? ' (gone)'
    : b.worktreeState === 'elsewhere' ? ` (elsewhere${b.worktreeReason ? `: ${b.worktreeReason}` : ''})`
    : b.worktreeState === 'invisible' ? ' (not visible from here)'
    : b.dirty ? ` (${b.dirty} uncommitted)` : ' (clean)';
  return `${b.worktree}${state}`;
}
// branches: one line per branch, in a repository other than the loop's own prefixed with its name.
export function renderBranches(rows, root) {
  if (!rows.length) return '(no worker branches)';
  return rows.map((b) => [
    b.repo !== repoLabel(root) ? `[${b.repo}] ` : '', b.branch, b.issues.length ? ` → ${b.issues.join(', ')}` : '', '  ',
    b.missing ? 'GONE' : `+${b.ahead ?? '?'}  ${renderBranchWorktree(b)}`,
    b.unnamed ? '  UNNAMED — rename to jarl/NNN-slug before merging' : '', b.unticketed ? '  NO ISSUE' : '', b.handedOver ? `  HANDED OVER: ${b.handedOver.map((id, n) => `${id} to ${b.handedTo[n]}`).join(', ')}` : '', DONE_BRANCH[b.done] || '', b.stale.length ? `  STALE: ${b.stale.join('; ')}` : '',
  ].join('')).join('\n');
}

// The liveness threshold of a call, as { minutes, from }: --stale-hours for that call alone (from is stale-hours), else
// the goal's Liveness line (goal), else LIVENESS_MINUTES (default). `goal` is what goalLines reads.
function livenessOf(goal, flags = {}) {
  if (flags['stale-hours'] !== undefined) {
    const h = Number(flags['stale-hours']);
    need(Number.isFinite(h) && h > 0, `--stale-hours takes a positive number of hours (got "${flags['stale-hours']}")`, () => ({ flag: '--stale-hours', value: '<hours>' }));
    return { minutes: h * 60, from: 'stale-hours' };
  }
  return goal.liveness !== null ? { minutes: goal.liveness, from: 'goal' } : { minutes: LIVENESS_MINUTES, from: 'default' };
}
// The threshold as the views print it: whole hours as hours, anything else in minutes.
const thresholdText = (minutes) => (minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}h` : `${Math.round(minutes * 10) / 10}m`);

// The loop's own repository, every repository an open or in-progress issue names, and every one an issue
// records a Branch in (a done package's branch waits there to be deleted).
function loopRepos(root, issues) {
  const seen = new Map([[canonical(root), root]]);
  const profile = loadProfile(root);
  for (const issue of issues) {
    const unfinished = profile.unfinished(issue.status);
    if (!unfinished && !(issue.fields.branch && issue.status !== 'dropped')) continue;
    for (const repo of issueRepoPaths(root, issue)) {   // a Repo path that does not resolve is not the boot's to refuse
      const real = canonical(repo);
      if (!seen.has(real)) seen.set(real, repo);
    }
  }
  return [...seen.values()];
}

// The issues a branch carries in one repository: those that record it as their Branch, and — for an issue
// that records no Branch — the one whose number the branch's jarl/NNN-* name carries.
function issuesOnBranch(root, issues, realRepo, name) {
  const numbered = branchIssueId(name);
  return issues.filter((i) => issueRepos(root, i).includes(realRepo) && (i.fields.branch ? i.fields.branch === name : idKey(i.id) === idKey(numbered)));
}

export function ago(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

// The newest modification time of anything in a worktree, as milliseconds, or null when it holds nothing. A worker that
// builds, tests or waits on a long run changes files and commits nothing, so this is the one sign of it. The .git entry is
// left out, since git itself touches it, and so is `skip`, the loop's own directory, which every write to the loop changes
// whoever holds the lease; a node_modules directory is not entered (its own time counts), and at most WORK_SCAN_LIMIT
// entries are read, so a vast tree costs a bounded read.
const WORK_SCAN_LIMIT = 50_000;
export function newestChangeIn(dir, skip = null) {
  let newest = null;
  let seen = 0;
  const note = (path) => { try { const t = lstatSync(path).mtimeMs; if (newest === null || t > newest) newest = t; } catch { /* gone while reading */ } };
  const stack = [dir];
  while (stack.length && seen < WORK_SCAN_LIMIT) {
    const d = stack.pop();
    note(d);
    let entries = [];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === '.git') continue;
      seen += 1;
      const p = join(d, e.name);
      if (skip !== null && e.name === basename(skip) && canonical(p) === skip) continue;
      if (e.isDirectory() && e.name !== 'node_modules') stack.push(p);
      else note(p);
    }
  }
  return newest;
}
// How long a lease has gone without a sign of work, read from the record, from git and from its worktree, never from a
// network: the newest of its issue's log lines since the lease began (its rows among them, and the move that took the
// lease), the newest commit of its branch in each git repository the issue names, in this clone's own branches and in the
// refs it fetched from each remote, and the newest change to a file in the lease's worktree where it is on this machine.
// Returns { id, minutes, ageMs, idle, since, lastLog, lastRow, lastCommit, lastWork, branch, read }: ageMs from the newest
// of them all (null when nothing is dated), idle when it is past `minutes`; lastLog and lastRow as { at, ageMs },
// lastCommit as { ageMs, ref, clone }, lastWork as { ageMs, path }, each null when there is none; read, one entry per
// clone read, as { clone, refs } with the refs of the branch it holds. `events` are the issue's events, read from the log
// when not given.
export function leaseLiveness(root, issue, minutes = LIVENESS_MINUTES, { events, now = nowMs() } = {}) {
  const profile = loadProfile(root);
  const f = issue.fields;
  const all = events ?? (journalById(root).get(issue.id) || []);
  const start = all.filter((e) => e.type === 'move' && profile.is(e.to, 'holds-claim') && !profile.is(e.from, 'holds-claim')).pop();
  const lease = start ? all.filter((e) => e.n >= start.n) : all;
  const newest = (list) => list.reduce((best, e) => { const t = parseStamp(e.at); return t !== null && (best === null || t >= best.t) ? { t, at: e.at } : best; }, null);
  const log = newest(lease);
  const row = newest(lease.filter((e) => e.type === 'row'));
  const branch = fieldText(f.branch) || null;
  const read = [];
  let commit = null;
  if (branch) {
    for (const repo of issueRepoPaths(root, issue).filter(isGitRepo)) {
      const clone = canonical(repo);
      const own = refsIn(repo).get(branch);
      const tips = [...(own ? [{ ref: branch, committedMs: own.committedMs }] : []), ...fetchedRefs(repo, branch)];
      read.push({ clone, refs: tips.map((t) => t.ref) });
      for (const t of tips) if (t.committedMs && (!commit || t.committedMs > commit.t)) commit = { t: t.committedMs, ref: t.ref, clone };
    }
  }
  let work = null;
  if (branch || fieldText(f.worktree)) {
    for (const repo of issueRepoPaths(root, issue).filter(isGitRepo)) {
      const place = worktreeState(repo, branch, fieldText(f.worktree) || undefined, listedWorktrees(repo));
      const t = place.state === 'here' ? newestChangeIn(place.path, canonical(jarlDir(root))) : null;
      if (t !== null && (!work || t > work.t)) work = { t, path: place.path };
    }
  }
  const sinceMs = parseStamp(f.since);
  const times = [log?.t, commit?.t, work?.t, sinceMs].filter((t) => t !== null && t !== undefined);
  const ageMs = times.length ? now - Math.max(...times) : null;
  return {
    id: issue.id, minutes, ageMs, idle: ageMs !== null && ageMs > minutes * 60_000, since: fieldText(f.since) || null,
    lastLog: log ? { at: log.at, ageMs: now - log.t } : null, lastRow: row ? { at: row.at, ageMs: now - row.t } : null,
    lastCommit: commit ? { ageMs: now - commit.t, ref: commit.ref, clone: commit.clone } : null, lastWork: work ? { ageMs: now - work.t, path: work.path } : null, branch, read,
  };
}
// The ages of a lease in words: the last log line, the last row and the last commit, then the clones and refs read.
function livenessText(lv) {
  const age = (x) => (x ? `${ago(x.ageMs)} ago` : 'none');
  const commit = !lv.branch ? 'no branch, so no commit read'
    : !lv.read.length ? `branch ${lv.branch} not read: no git repository of the issue here`
      : `${lv.lastCommit ? `last commit ${ago(lv.lastCommit.ageMs)} ago on ${lv.lastCommit.ref}` : `no commit of ${lv.branch} found`}; ${lv.read.map((r) => `read in the clone ${r.clone}: ${r.refs.length ? `${r.refs.join(', ')}${r.refs.some((x) => x !== lv.branch) ? '' : ', no fetched ref'}` : `no ref of ${lv.branch}`}`).join('; ')}`;
  return `last log line ${age(lv.lastLog)}, last row ${age(lv.lastRow)}, ${commit}${lv.lastWork ? `, last change in the worktree ${age(lv.lastWork)}` : ''}`;
}
// A lease idle past its threshold, in words: how long, the threshold, and the ages it was read from.
function idleText(lv) { return `idle ${ago(lv.ageMs)} (threshold ${thresholdText(lv.minutes)}): ${livenessText(lv)}`; }

// What looks wrong with an in-progress issue's lease — shown, never acted on (no expiry, no takeover): its recorded
// worktree is gone, its recorded branch is gone, or it is idle past `minutes` (see leaseLiveness). Returns { problems,
// liveness }; liveness is null for an issue whose status holds no lease. An issue that records no lease fields is idle
// by its log lines alone.
export function leaseState(root, issue, minutes = LIVENESS_MINUTES, opts = {}) {
  if (!loadProfile(root).is(issue.status, 'holds-claim')) return { problems: [], liveness: null };
  const f = issue.fields;
  const out = [];
  // Outside a git repository there is no branch to find, gone or not. An issue naming several repositories
  // keeps its branch while any of them has it.
  const repos = f.branch || f.worktree ? issueRepoPaths(root, issue).filter(isGitRepo) : [];
  // The worktree is asked of git, by the lease's branch (and the stored path of a lease that has one): only 'gone' is a problem.
  if (f.branch || f.worktree) {
    const states = (repos.length ? repos : [null]).map((r) => worktreeState(r, f.branch, f.worktree));
    const seen = states.find((s) => s.state !== 'gone' && s.state !== 'none');
    const gone = states.find((s) => s.state === 'gone');
    if (!seen && gone) out.push(`worktree gone: ${gone.path}`);
  }
  // A branch another clone pushed and this clone fetched is not gone: the ages read the same refs.
  if (f.branch && repos.length && !repos.some((r) => refsIn(r).has(f.branch) || fetchedRefs(r, f.branch).length)) out.push(`branch gone: ${f.branch}`);
  const measured = leaseLiveness(root, issue, minutes, opts);
  // A lease whose work is approved and waits for its merge (opts.approved) has nothing left for its worker, so the wait is
  // not the worker's and the lease is not idle for it: the merger's list shows it.
  const liveness = opts.approved ? { ...measured, idle: false } : measured;
  if (liveness.idle) out.push(idleText(liveness));
  return { problems: out, liveness };
}
export function leaseProblems(root, issue, minutes = LIVENESS_MINUTES, opts = {}) { return leaseState(root, issue, minutes, opts).problems; }

// Whether a branch whose issues are all settled (done or dropped, at least one done) can go. 'delete': its tip
// is in the base — an ancestor of it, or of every merge sha its done issues record (a squash or a merge made
// elsewhere) — and its worktree holds nothing uncommitted. 'dirty': it would be, but its worktree has
// uncommitted files. 'unverified': its issues record merges but the branch has commits none of them contain
// (work after the merge, or a squash). A branch matched only by its jarl/NNN- number, with no Branch field
// behind it, is judged by ancestry alone: a number is too weak to trust a recorded merge for. Null otherwise.
function doneMark(repo, base, name, on, dirty, profile = DEFAULT_PROFILE, unknown = false) {
  const closed = (i) => profile.is(i.status, 'closes-record');
  // Given up: finished, settling what waits on it, without closing the record (built-in: dropped). A status that is
  // finished but settles nothing (deferred) is work that waits, and keeps its branch.
  const givenUp = (i) => profile.is(i.status, 'terminal') && profile.is(i.status, 'settles-dependents') && !closed(i);
  const settled = on.length > 0 && on.every((i) => closed(i) || givenUp(i)) && on.some(closed);
  if (!settled) return null;
  const inBase = git(repo, ['merge-base', '--is-ancestor', name, base]) !== null;
  let byRecord = false;
  if (!inBase) {
    const recorded = on.every((i) => i.fields.branch === name);
    const done = on.filter(closed);
    if (!recorded || !done.every((i) => mergedOf(i))) return null;
    byRecord = done.every((i) => git(repo, ['merge-base', '--is-ancestor', name, mergedOf(i).sha]) !== null);
    if (!byRecord) return 'unverified';
  }
  // A worktree git lists but this machine cannot inspect has an unknown number of uncommitted changes: never 'delete'.
  return dirty ? 'dirty' : unknown ? 'unknown' : 'delete';
}

// The branches an issue's leases left by a handover: the branch the lease named when a later move handed it over to
// another branch. Such a branch was left on purpose, so the views name it as handed over, never as a branch no
// issue holds.
function handedOverBranches(profile, events) {
  const out = new Map();
  let current = null;
  for (const e of events) {
    if (e.type !== 'move' || !profile.is(e.to, 'holds-claim')) continue;
    const branch = leaseOfMove(e.text, e.written ?? e.id, e.to).branch || null;
    if (e.handover && current && branch && branch !== current) out.set(current, branch);
    if (branch) current = branch;
  }
  return out;
}
// The issues of one repository whose lease left `name` by a handover, each with the branch it went to.
function handedOverFrom(root, issues, realRepo, name, byId) {
  const profile = loadProfile(root);
  return issues.filter((i) => i.fields.branch !== name && issueRepos(root, i).includes(realRepo))
    .map((i) => ({ id: i.id, to: handedOverBranches(profile, byId.get(i.id) || []).get(name) }))
    .filter((h) => h.to);
}

function branchesIn(root, repo, flags, issues, minutes = LIVENESS_MINUTES, approved = new Set()) {
  const base = flags.base || baseOf(root, repo);
  const real = canonical(repo);
  const named = (git(repo, ['branch', '--list', 'jarl/*', '--format=%(refname:short)']) || '').split('\n').filter(Boolean);
  const worktrees = (worktreesOf(repo) || []).filter((w) => w.branch);
  const mainPath = git(repo, ['rev-parse', '--show-toplevel']);
  // A branch some issue records as its Branch is listed whatever its name: a package's shared branch.
  const leased = [...new Set(issues.filter((i) => i.fields.branch && i.status !== 'dropped' && issueRepos(root, i).includes(real)).map((i) => i.fields.branch))];
  const exists = (b) => git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) !== null;
  const recorded = leased.filter((b) => !named.includes(b) && b !== base && exists(b));
  const extra = worktrees.filter((w) => w.branch !== base && !named.includes(w.branch) && !recorded.includes(w.branch) && w.path !== mainPath).map((w) => w.branch);
  // The journal is read once, and only when a branch no issue holds asks whether a handover left it.
  let byId = null;
  const journal = () => (byId ??= journalById(root));
  const rows = [...named, ...recorded, ...extra].map((name) => {
    const mb = git(repo, ['merge-base', base, name]);
    const ahead = mb ? Number(git(repo, ['rev-list', '--count', `${mb}..${name}`]) || 0) : null;
    const on = issuesOnBranch(root, issues, real, name);
    // The worktree is asked of git by the branch (and the stored path of a lease that has one), through the one lookup.
    const ws = worktreeState(repo, name, on.map((i) => i.fields.worktree).find(Boolean));
    const wtGone = ws.state === 'gone';
    const status = ws.state === 'here' ? git(ws.path, ['status', '--porcelain']) : null;
    const dirty = status === null ? null : status.split('\n').filter(Boolean).length;
    // Uncommitted changes that cannot be counted: a worktree git lists but this machine cannot see, or one that would not answer.
    const unknown = ws.state === 'elsewhere' || ws.state === 'invisible' || (ws.state === 'here' && dirty === null);
    const stale = on.flatMap((i) => leaseProblems(root, i, minutes, { approved: approved.has(i.id) }).map((p) => `${i.id} ${p}`));
    // Done → delete: every issue it carries is done or dropped (at least one done), and its work is in the
    // base — the branch is an ancestor of it, or every done issue records its merge.
    const done = doneMark(repo, base, name, on, dirty, loadProfile(root), unknown);
    const handed = on.length === 0 ? handedOverFrom(root, issues, real, name, journal()) : [];
    // A branch that carries commits, no issue holds (no Branch, no lease) and that is neither the base nor a release branch.
    const unticketed = on.length === 0 && !handed.length && (ahead ?? 0) > 0 && name !== base && !/^release\//.test(name);
    return { repo: repoLabel(repo), branch: name, ahead, unticketed, ...(handed.length ? { handedOver: handed.map((h) => h.id), handedTo: handed.map((h) => h.to) } : {}), worktree: ws.path, worktreeState: ws.state, ...(ws.reason ? { worktreeReason: ws.reason } : {}), ...(wtGone ? { worktreeGone: true } : {}), dirty, unnamed: !name.startsWith('jarl/') && !leased.includes(name), issues: on.map((i) => i.id), stale, done, deletable: done === 'delete' };
  });
  // An in-progress issue whose recorded branch is not in the repository any more: a lease with nothing under it.
  const gone = leased.filter((b) => !exists(b)).map((name) => {
    const on = issuesOnBranch(root, issues, real, name);
    const stale = on.flatMap((i) => leaseProblems(root, i, minutes, { approved: approved.has(i.id) }).map((p) => `${i.id} ${p}`));
    return { repo: repoLabel(repo), branch: name, ahead: null, unticketed: false, worktree: null, dirty: null, unnamed: false, issues: on.map((i) => i.id), stale, done: null, deletable: false, missing: true };
  }).filter((r) => r.stale.length);
  return [...rows, ...gone];
}

// Used by the other modules of the library, and not part of what jarl-lib.mjs exports.
export { issuesOnBranch, livenessOf, loopRepos, takenOver, thresholdText };

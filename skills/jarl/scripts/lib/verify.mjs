// Verify: the record read strictly, with nothing written.

import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fieldText, hole, jarlLine, need, printCommand } from './base.mjs';
import { git } from './git.mjs';
import { canonical, jarlDir } from './where.mjs';
import { readText } from './files.mjs';
import { ISSUE_FILE_RE, cmpId, idKey } from './ids.mjs';
import { loadProfile } from './profile.mjs';
import { ASKS_FILE, DECISIONS_FILE, GOAL_FILE, LOG_FILE, goalLineOf, goalLines, loadDecisions, readGoal } from './journal.mjs';
import { loopEvents } from './log.mjs';
import { parentCycle, parseIssue, sharedNumberText, sharedNumbers } from './issues.mjs';
import { REPOS_DECLARED_IN, declaredNames, issueRepos, repoIdentity, repoValueKind, reposNamed, worktreesOf } from './repositories.mjs';
import { headerReadNotes, recordDisagreements } from './disagreements.mjs';
import { readLoop, unorderedNamings, unorderedText } from './loop.mjs';
import { leaseConflictForm, leaseConflictOf, leaseConflictText } from './gate.mjs';
import { attachmentFindings } from './attachments.mjs';
import { modelLines, unknownModels } from './models.mjs';
import { hasLiveLoop } from './shared.mjs';
import { issuesNaming, loadAsks, unsettledRulings, unsettledText } from './questions.mjs';

// ---- verify: the record read strictly, with nothing written ----------------------------------------------------
//
// verify runs the readers of the record in their strict mode (see loopEvents, goalLines, parseIssue, loadAsks and
// loadDecisions, and validateProfile, which lists every problem it finds) and reports what each one did not place. It
// adds no grammar of its own: a line is placed by the reader that owns it, and what verify adds is what the readers do
// not see — a retraction that points at nothing, the header that disagrees with the log,
// the repositories the issues name, the worktrees the leases hold, the open issues that cite a superseded ruling and, as
// notes, the rulings in force whose settled issues are not closed. It
// takes no lock and no network and writes nothing; its exit status is the caller's (2 when it found something).

// The checks in the order they print, with the part of the loop each one reads.
const VERIFY_CHECKS = [
  ['profile', 'profile.json'], ['log', LOG_FILE], ['asks', ASKS_FILE], ['decisions', DECISIONS_FILE], ['goal', GOAL_FILE],
  ['issues', 'issues/'], ['headers', 'issue headers'], ['repositories', REPOS_DECLARED_IN],
  ['leases', 'worktree leases'], ['superseded', 'open issues citing a superseded ruling'], ['attachments', 'recorded attachment files'],
];
export const VERIFY_SHOWN = 20;
// Free text from the record as a finding shows it: one line, with control characters escaped, at most 120 characters.
function shownText(text) {
  const s = JSON.stringify(String(text)).slice(1, -1);
  return s.length > 120 ? `${s.slice(0, 119)}…` : s;
}
// How a record file a merge left conflicted is taken back: with git, one side whole, never by hand. The commands are the ones
// its state allows: a merge still in progress, a merge committed with the markers in it, any other commit, or no commit.
function conflictWay(root, file, id) {
  const path = `.jarl/issues/${file}`;
  const cmd = (...words) => printCommand(['git', '-C', root, ...words], { globals: [] });
  const quoted = `; if the lines only quote a conflict, write the text again with ${jarlLine('field', id ?? hole('<id>'), hole('<section-or-field>'), hole('<text>'))}, which escapes each marker line`;
  if (git(root, ['ls-files', '-u', '--', path])) return `; take one side whole, never by hand: ${cmd('checkout', '--ours', '--', path)} or ${cmd('checkout', '--theirs', '--', path)}, then ${cmd('add', '--', path)}, and read this again${quoted}`;
  const [sha, ...parents] = (git(root, ['log', '-1', '--format=%H %P', '--', path]) || '').trim().split(' ').filter(Boolean);
  if (sha && parents.length === 2) return `; take one side of that merge whole, never by hand: ${cmd('checkout', `${sha}^1`, '--', path)} or ${cmd('checkout', `${sha}^2`, '--', path)}, commit it, and read this again${quoted}`;
  if (sha) return `; take the file from the last commit before the markers, never by hand: ${cmd('log', '--oneline', '--', path)} names the commits, ${cmd('checkout', hole('<sha>'), '--', path)} takes one; commit it, and read this again${quoted}`;
  return `; no commit holds this file, so git cannot take a side of it: restore it from the copy it came from${quoted}`;
}
// The lines of a profile error: the problems list validateProfile throws, or the message itself.
function profileProblems(message) {
  const items = String(message).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  return items.length ? items : [String(message)];
}
// Every finding of the loop in `root`, as the checks print them, and the notes; a profile that does not parse ends the
// reading, because every other reader goes through the profile.
export function cmdVerify(root) {
  need(hasLiveLoop(root), `verify reads a loop: there is no .jarl/ with a goal here — open one with ${jarlLine('init', '<goal>')}, or name the loop with --root`, () => (['jarl.mjs', 'init', '<goal>']));
  const found = [];
  const notes = [];
  // n is the line of the file the finding is about, where it has one: a check's findings print in file order.
  const add = (check, where, what, n) => found.push({ check, where, what, n });
  const dir = jarlDir(root);
  let profile;
  try { profile = loadProfile(root); } catch (e) {
    for (const reason of profileProblems(e.message)) add('profile', 'profile.json', reason);
    return verifyResult(found, notes, 'the profile does not parse, and the other readers go through it');
  }
  // The models the profile names are the ones the goal's Model lines place, as profile checks them.
  for (const reason of unknownModels(profile, modelLines(root))) add('profile', 'profile.json', reason);
  const logSkips = [];
  const events = loopEvents(dir, profile, logSkips);
  for (const s of logSkips) add('log', `${LOG_FILE} line ${s.n}`, `"${shownText(s.text)}" — ${s.reason}`, s.n);
  const asksSkips = [];
  loadAsks(root, asksSkips);
  for (const s of asksSkips) add('asks', `${ASKS_FILE} line ${s.n}`, `"${shownText(s.text)}" — ${s.reason}`, s.n);
  const decisionSkips = [];
  const rulings = loadDecisions(root, decisionSkips);
  for (const s of decisionSkips) add('decisions', `${DECISIONS_FILE} line ${s.n}`, `"${shownText(s.text)}" — ${s.reason}`, s.n);
  const goalSkips = [];
  const goalText = readGoal(dir);
  goalLines(goalText, goalSkips);
  // A Takeover line for a kind the profile does not declare never applies to an issue.
  (goalText ?? '').split('\n').forEach((text, i) => {
    const line = goalLineOf(text);
    if (!line || line.key !== 'takeover' || line.qualifier === null || goalSkips.some((s) => s.n === i + 1)) return;
    if (!profile.kinds.some((k) => k.toLowerCase() === line.qualifier.toLowerCase())) goalSkips.push({ n: i + 1, text, reason: `the profile declares no kind ${line.qualifier}, so the line applies to no issue: its kinds are ${profile.kinds.join(', ')}` });
  });
  // The Merger line names the jarl or a coordinator the Coordinators line lists: anyone else raises no merger in the record.
  const lines = goalLines(goalText);
  if (lines.merger !== null && lines.merger.toLowerCase() !== 'jarl' && !lines.coordinators.some((c) => c.toLowerCase() === lines.merger.toLowerCase())) {
    const n = (goalText ?? '').split('\n').findIndex((t) => goalLineOf(t)?.key === 'merger' && goalLineOf(t)?.qualifier === null);
    goalSkips.push({ n: n + 1, text: (goalText ?? '').split('\n')[n], reason: `${lines.merger} is neither the jarl nor a coordinator of the Coordinators line, so no holder of the loop raises its merger` });
  }
  // A slice's own merger names a slice of the Coordinators line: another line names no slice, and no work reaches it.
  for (const [, m] of Object.entries(lines.mergers)) {
    if (lines.coordinators.some((c) => c.toLowerCase() === m.slice.toLowerCase())) continue;
    const n = (goalText ?? '').split('\n').findIndex((t) => goalLineOf(t)?.key === 'merger' && goalLineOf(t)?.qualifier?.toLowerCase() === m.slice.toLowerCase());
    goalSkips.push({ n: n + 1, text: (goalText ?? '').split('\n')[n], reason: `${m.slice} is no slice of the Coordinators line, so no work reaches its merger` });
  }
  for (const s of goalSkips) add('goal', `${GOAL_FILE} line ${s.n}`, `"${shownText(s.text)}" — ${s.reason}`, s.n);
  for (const f of issueFilesOf(dir)) {
    const issueSkips = [];
    const parsed = parseIssue(readText(join(dir, 'issues', f)), join(dir, 'issues', f), issueSkips);
    const way = issueSkips.some((s) => s.conflict) ? conflictWay(root, f, parsed.id) : '';
    for (const s of issueSkips) add('issues', `issues/${shownText(f)} line ${s.n}`, `"${shownText(s.text)}" — ${s.reason}${s.conflict ? way : ''}`);
  }
  for (const f of existsSync(join(dir, 'issues')) ? readdirSync(join(dir, 'issues')) : []) {
    if (!ISSUE_FILE_RE.test(f)) add('issues', `issues/${shownText(f)}`, 'a file the loop does not read as an issue: an issue file is its number, a dash and its title, ending in .md');
  }
  const loop = readLoop(dir);
  // A number two files carry: the files, then what it means and what the coordinator does (headers says nothing of their fields).
  for (const s of sharedNumbers(loop.issues)) add('issues', `issue ${s.id}`, sharedNumberText(s, loop.issues));
  const known = new Set(loop.issues.filter((i) => i.id !== null).map((i) => idKey(i.id)));
  for (const i of loop.issues) {
    if (i.id === null) continue;
    for (const a of i.after) if (!known.has(idKey(a))) add('issues', `issue ${i.id}`, `waits on issue ${a} in its After field, which the loop does not hold`);
  }
  // The tree as written: a Parent names another issue the loop holds, the parents above an issue never come back to it,
  // and nothing unfinished sits under a finished issue (each refused at the write, and found here after a hand edit).
  for (const i of loop.issues) {
    if (i.id === null || i.parent === null) continue;
    const finished = i.tree.ancestors.find((a) => profile.is(a.status, 'terminal'));
    if (idKey(i.parent) === idKey(i.id)) add('issues', `issue ${i.id}`, 'names itself in its Parent field');
    else if (!i.tree.parent) add('issues', `issue ${i.id}`, `names ${i.parent} in its Parent field, which the loop does not hold`);
    else if (parentCycle(i)) add('issues', `issue ${i.id}`, `its parents come back to it (${[i, ...i.tree.ancestors, i].map((a) => a.id).join(' → ')}), so none of them is ever offered`);
    else if (finished && profile.unfinished(i.status)) add('issues', `issue ${i.id}`, `is ${i.status} under ${finished.id}, which is ${finished.status}: reopen ${finished.id}, or finish ${i.id}`);
  }
  // Two copies that each leased one issue: the log holds both leases, and only a handover says which stands.
  for (const i of loop.issues) {
    if (i.id === null || i.shared) continue;
    const c = leaseConflictOf(loop, i);
    if (c) add('leases', `issue ${i.id}`, `${leaseConflictText(c)} — ${leaseConflictForm(profile, i.id)}`);
  }
  retractionChecks(events, add);
  // A shared number is the issues check's finding. A number the log files more than once, now one file's, is read from
  // its header: a one-line note, while a contradiction inside that header is a finding, printed whole as the tool wrote it.
  for (const d of recordDisagreements(loop)) if (d.field !== 'number') add('headers', '', d.field === 'header' ? d.line : shownText(d.line));
  for (const n of headerReadNotes(loop)) notes.push({ where: `issue ${n.id}`, what: n.line });
  repositoryChecks(root, loop, add, notes, profile);
  for (const n of unorderedNamings(loop.issues, profile)) notes.push({ where: `issue ${n.id}`, what: unorderedText(n) });
  for (const i of loop.issues) {
    const lease = fieldText(i.fields.worktree);
    if (i.id === null || !lease || !profile.is(i.status, 'holds-claim')) continue;
    const path = canonical(resolve(root, lease));
    const repos = issueRepos(root, i);
    // A lease is compared with the repositories its issue resolves to; one that resolves to none is a repository that is
    // not on this machine, which the repositories check says, and a worktree that is gone is the status's to say.
    if (!existsSync(path) || repos.length === 0) continue;
    const listed = repos.flatMap((r) => (worktreesOf(r) || []).filter((w) => w.path).map((w) => canonical(w.path)));
    if (!listed.includes(path)) add('leases', `issue ${i.id}`, `its worktree ${shownText(lease)} is not a worktree of a repository the issue names (its Repo field, or the loop's own repository)`);
  }
  const supersededBy = new Map(rulings.filter((d) => d.supersededBy).map((d) => [d.slug, d.supersededBy]));
  for (const [slug, by] of supersededBy) {
    for (const i of issuesNaming(root, slug)) {
      if (carriedOver(loop, events, i, by)) notes.push({ where: `issue ${i.id}`, what: `cites the ruling ${slug}, which ${by} superseded before the conversion: its words are left as they were written` });
      else add('superseded', `issue ${i.id}`, `cites the ruling ${slug} in What, Why or Acceptance, and ${by} supersedes it`);
    }
  }
  // A ruling in force whose settled issues are not all closed is work not yet carried out: said, never a finding.
  for (const u of unsettledRulings(loop)) notes.push({ where: `ruling ${u.slug}`, what: `${unsettledText(u)}, which ${u.issues.length === 1 ? 'is' : 'are'} neither done nor dropped` });
  for (const f of attachmentFindings(root, loop)) add('attachments', `issue ${f.id}`, f.what);
  return verifyResult(found, notes, null, profile.doneGate['requires-slots'] !== undefined || found.some((f) => f.check === 'attachments'));
}
// Whether an issue's citation of a ruling superseded by `by` was carried over by a conversion: the ruling was superseded and
// the issue's text last written before the converted line, so the record keeps its words and nothing asks for them changed.
function carriedOver(loop, events, issue, by) {
  const convertedAt = events.findLast((e) => e.type === 'converted')?.n ?? -1;
  if (convertedAt < 0) return false;
  const superseded = events.findLast((e) => e.id === null && e.text.startsWith(`decided ${by} ·`))?.n ?? -1;
  const written = (loop.eventsById.get(issue.id) || []).filter((e) => e.type === 'filed' || (e.type === 'body' && ['what', 'why', 'acceptance'].some((p) => e.part.includes(p)))).pop()?.n ?? -1;
  return superseded < convertedAt && written < convertedAt;
}

// The issue files of a loop, in the order the loop reads them.
function issueFilesOf(dir) {
  const d = join(dir, 'issues');
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => ISSUE_FILE_RE.test(f)).sort((a, b) => cmpId(ISSUE_FILE_RE.exec(a)[1], ISSUE_FILE_RE.exec(b)[1]) || (a < b ? -1 : a > b ? 1 : 0));
}
// The retraction lines: a row number that the log's rows of the issue do not reach, and an approve that was not given by
// the reviewer the line names, or a "changes" verdict it names, or none at all.
function retractionChecks(events, add) {
  const rows = new Map();
  const verdicts = new Map();
  for (const e of events) {
    if (e.id === null) continue;
    const where = `${LOG_FILE} line ${e.n + 1}`;
    if (e.type === 'row') rows.set(e.id, (rows.get(e.id) || 0) + 1);
    if (e.type === 'verdict') verdicts.set(e.id, [...(verdicts.get(e.id) || []), e]);
    if (e.type === 'retract-row') {
      const have = rows.get(e.id) || 0;
      if (e.row > have) add('log', where, `"${shownText(e.text)}" — row ${e.row} of issue ${e.id} is not one of the ${have} evidence rows the log holds for it`, e.n + 1);
    }
    if (e.type === 'retract-review') {
      const before = verdicts.get(e.id) || [];
      if (!e.target) { add('log', where, `"${shownText(e.text)}" — the line names no approve, so it takes away none`, e.n + 1); continue; }
      const same = before.filter((v) => v.by === e.target.by);
      if (same.some((v) => v.verdict === 'approve')) continue;
      const named = e.target.by === null ? 'with no reviewer recorded' : `by ${e.target.by}`;
      if (same.some((v) => v.verdict === 'changes')) add('log', where, `"${shownText(e.text)}" — it takes away the approve ${named}, which the log holds as a "changes" verdict: only an approve is retracted`, e.n + 1);
      else add('log', where, `"${shownText(e.text)}" — the log holds no approve ${named} before it, so it points at no entry`, e.n + 1);
    }
  }
}
// The repositories the issues name by name, and the declared ones: each one's identity against the checkout on this
// machine. A Repo that holds a path is not a name and is not checked here.
function repositoryChecks(root, loop, add, notes, profile) {
  const named = new Map();
  const live = new Map();
  for (const i of loop.issues) {
    for (const v of reposNamed(i)) {
      if (repoValueKind(root, v) !== 'name') continue;
      named.set(v, [...(named.get(v) || []), i.id]);
      if (profile.unfinished(i.status) && !live.has(v)) live.set(v, i);
    }
  }
  for (const name of new Set([...named.keys(), ...declaredNames(root)])) {
    const id = repoIdentity(root, name);
    const cited = named.get(name) ? ` (named by issue ${named.get(name).join(', ')})` : '';
    // A name only finished issues hold needs no declaration: no command acts on their code, and retract takes it back.
    if (id.state === 'undeclared' && !live.has(name)) continue;
    // A name recorded where its checkout was not is declared by writing the Repo again where the checkout is.
    const declare = () => { const i = live.get(name); return `the checkout is here, and writing the Repo of ${i.id} again declares it: ${jarlLine('field', i.id, 'Repo', fieldText(i.fields.repo), '--by', hole('<who>'))}`; };
    if (id.state === 'undeclared') add('repositories', name, `is named${cited} but has no declaration in ${REPOS_DECLARED_IN}; ${id.fix ?? declare()}`);
    else if (id.state === 'missing') add('repositories', name, `is declared and does not resolve on this machine — ${id.fix}`);
    else if (id.state === 'mismatch') add('repositories', name, id.fix);
    else if (id.state === 'unverified') add('repositories', name, `cannot be verified: ${id.notes.join('; ')}`);
    else for (const n of id.notes) notes.push({ where: name, what: n });
  }
}
// The attachments check prints only for a loop whose profile declares slots, or that holds a finding of it.
function verifyResult(found, notes, unread = null, attachments = false) {
  const checks = VERIFY_CHECKS.filter(([name]) => name !== 'attachments' || attachments).map(([name, label]) => ({
    name,
    label,
    read: unread === null || name === 'profile',
    // Findings with a line print in file order, the ones without after them, in the order they were found.
    findings: found.filter((f) => f.check === name)
      .map((f, k) => ({ ...f, k }))
      .sort((a, b) => (a.n === undefined) - (b.n === undefined) || (a.n ?? 0) - (b.n ?? 0) || a.k - b.k)
      .map(({ where, what }) => ({ where, what })),
  }));
  return { ok: found.length === 0, findings: found.length, checks, notes, unread };
}
// verify as the command line prints it: each check with its count, its first findings and a count of the rest, then the notes.
export function renderVerify(o) {
  const lines = [o.ok ? 'verify: clean — every line of the record is placed, and nothing disagrees' : `verify: ${o.findings} finding${o.findings === 1 ? '' : 's'}`];
  for (const c of o.checks) {
    if (!c.read) { lines.push(`${c.label}: not read (${o.unread})`); continue; }
    lines.push(c.findings.length ? `${c.label}: ${c.findings.length}` : `${c.label}: clean`);
    for (const f of c.findings.slice(0, VERIFY_SHOWN)) lines.push(`  ${f.where ? `${f.where}: ` : ''}${f.what}`);
    if (c.findings.length > VERIFY_SHOWN) lines.push(`  … and ${c.findings.length - VERIFY_SHOWN} more`);
  }
  const shownNotes = o.notes.slice(0, VERIFY_SHOWN);
  for (const n of shownNotes) lines.push(`note: ${n.where ? `${n.where}: ` : ''}${n.what}`);
  if (o.notes.length > VERIFY_SHOWN) lines.push(`note: … and ${o.notes.length - VERIFY_SHOWN} more`);
  return lines.join('\n');
}

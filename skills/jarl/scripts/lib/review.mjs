// The review command.

import { Refusal, echoWord, fieldText, hole, jarlLine, need, refuse } from './base.mjs';
import { OWNER, needNoOwnersWords } from './owner.mjs';
import { jarlDir, stamp } from './where.mjs';
import { readText, writeAtomic } from './files.mjs';
import { isBulk, newIssueKey } from './ids.mjs';
import { appendLog, appendLogLines, firstLine } from './journal.mjs';
import { bodyText, parseIssue, reviewEntries, setSection, unattributedRefusal } from './issues.mjs';
import { tipLinesOf } from './repositories.mjs';
import { loadProfile, reviewerRule } from './profile.mjs';
import { carriesCode, gateOf, panelOf, unclearedText } from './gate.mjs';
import { readLoop } from './loop.mjs';
import { reviewerKind } from './slices.mjs';
import { SEVERITIES, limitNote, loggedFinding, modelLines, modelRefusalOf, modelReviewForm, modelValue, reviewModelNotes, spellingNote } from './models.mjs';
import { issuesFor, nothingWritten, oneOrMany, refiled } from './shared.mjs';
import { cmdNew } from './new.mjs';
import { nextIssueNumbers } from './numbers.mjs';
import { REVIEW_MIN_WORDS, needSaid, retractedBy, struck } from './evidence.mjs';
import { closeForm, ownerLineWait } from './owner-lines.mjs';
import { lineRowForm, lineStates, lineStateText, unprovedMechanical } from './lines.mjs';

// ---- commands: review ---------------------------------------------------------------------------------

function retractReview(root, rawIds, reason, flags) {
  need(!isBulk(rawIds), 'retract names one issue', () => ({ arg: 0, value: hole('<id>') }));
  const by = retractedBy(flags, 'a retraction');
  needSaid(reason, 'a retraction');
  const [issue] = issuesFor(root, rawIds);
  const loop = readLoop(jarlDir(root));
  const { coordinators } = loop;
  const g = gateOf(loop, issue.id);
  const text = readText(issue.file);
  const table = reviewEntries(parseIssue(text, issue.file).sections.reviews);
  let target = null;
  for (let k = table.entries.length - 1; k >= 0; k -= 1) { const e = table.entries[k]; if (e.verdict === 'approve' && !e.retracted) { target = e; break; } }
  need(g.lastApprove || target, `${issue.id} has no approve to retract — a retraction takes away the newest approve (review), never a "changes" verdict; a row or a note is retracted by its number`, () => ({ arg: 1, value: '<n-or-note-n>' }));
  const who = g.lastApprove || target;
  const kind = reviewerKind(by, g.workers, coordinators, loop.bots);
  const lines = table.lines.slice();
  if (target) lines[target.start] = `${struck(lines[target.start])}~~`;
  const named = `${who.by ? `by ${who.by}${who.kind ? ` (${who.kind})` : ''}` : 'with no reviewer recorded'}${(who.at || who.day) ? ` of ${(who.at || who.day).slice(0, 10)}` : ''}`;
  const entry = `- **retract** · by ${by} (${kind}) · ${stamp().slice(0, 10)}\n  retracts the approve ${named}\n${bodyText(reason).split('\n').map((l) => (l ? `  ${l}` : '')).join('\n')}`;
  const current = lines.join('\n').trim();
  writeAtomic(issue.file, setSection(text, 'Reviews', current ? `${current}\n${entry}` : entry));
  appendLog(root, `${issue.id} review retract · by ${by} (${kind}) · retracts the approve ${named} · ${firstLine(reason, "the issue's Reviews section")}`);
  return { id: issue.id, verdict: 'retract', by, kind, retracted: named, severities: [], acceptance: (issue.sections.acceptance || '').trim() };
}
export function cmdReview(root, rawIds, verdict, findings, flags = {}) {
  needNoOwnersWords('the review', findings, flags);
  need(verdict === 'approve' || verdict === 'changes' || verdict === 'retract', `review takes approve or changes (got "${verdict}")`, () => [...(rawIds === undefined ? [{ arg: 0, value: '<ids>' }] : []), { arg: 1, value: hole('<verdict>') }, ...(findings === undefined ? [{ arg: 2, value: '<what-was-read-and-found>' }] : []), ...(flags.by === undefined ? [{ flag: '--by', value: '<reviewer>' }] : [])]);
  // A retraction takes an approve back and files nothing: a finding outside the issue, or a field for one, goes with a verdict.
  need(verdict !== 'retract' || (flags.outside === undefined && flags.field === undefined && flags['follow-up'] === undefined), 'a retraction files no finding outside the issue: a finding outside the issue goes with a verdict, review <ids> <verdict> --outside', () => [{ drop: '--outside' }, { drop: '--field' }, { drop: '--follow-up' }]);
  if (verdict === 'retract') return retractReview(root, rawIds, findings, flags);
  need(findings, `review requires "<text>" — what was read and what was found, even when nothing`, () => ({ arg: 2, value: '<what-was-read-and-found>' }));
  const words = String(findings).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  need(words >= REVIEW_MIN_WORDS, `the findings of a review need at least ${REVIEW_MIN_WORDS} words — what was read and what was found, even when nothing (got ${words} word${words === 1 ? '' : 's'}: "${String(findings).trim().slice(0, 40)}")`, () => ({ arg: 2, value: hole('<what-was-read-and-found>') }));
  need(flags.by === undefined || fieldText(flags.by), '--by needs a value — the reviewer\'s name', () => ({ flag: '--by', value: '<reviewer>' }));
  need(flags.by !== undefined, `a verdict needs --by <reviewer> — who read the diff: a fresh reviewer's name, or jarl when the loop's director reviewed it`, () => ({ flag: '--by', value: '<reviewer>' }));
  // A verdict says what model gave it. A bot and the owner are not models, so their verdicts name none.
  need(flags.caller !== 'cli' || flags.model !== undefined || flags.bot === true || fieldText(flags.by).toLowerCase() === OWNER, `a verdict names the model of its reviewer with --model`, () => ({ flag: '--model', value: hole('<model-id>') }));
  const issues = issuesFor(root, rawIds);
  if (verdict === 'approve') for (const issue of issues) { const refusal = unattributedRefusal(issue, 'approved'); need(!refusal, issues.length > 1 ? nothingWritten(refusal) : refusal, refiled); }
  const severities = SEVERITIES.filter((s) => findings.includes(s));
  const outside = outsideFindings(flags.outside);
  // A finding of the issue that blocks nothing goes with an approve, filed as an issue of its own: a round is for work that
  // misses its acceptance.
  const followUps = outsideFindings(flags['follow-up'], FOLLOW_UP);
  need(verdict === 'approve' || !followUps.length, '--follow-up goes with approve: it files a finding that blocks nothing as a new issue, and a finding that blocks the acceptance is a changes verdict and a round', () => [{ drop: '--follow-up' }, { arg: 1, value: hole('<verdict>') }]);
  need(flags.field === undefined || outside.length || followUps.length, '--field names a field of the issues --outside files, and the call gives no --outside', () => ({ drop: '--field' }));
  need(flags.kind === undefined || outside.length || followUps.length, '--kind names the kind of the issues --outside files, and the call gives no --outside', () => ({ drop: '--kind' }));
  if (outside.length || followUps.length) needOutsideKind(loadProfile(root), flags, outside.length ? OUTSIDE : FOLLOW_UP);
  // The model the call named stays in every form it is refused with.
  const withModel = flags.model !== undefined ? [{ flag: '--model', value: hole('<model-id>') }] : [];
  if (verdict === 'changes') {
    // The verdict judges the issue: a finding outside it is filed and never sends the work back, so a changes verdict needs
    // a Critical or Important finding of its own, not only one given with --outside.
    const weighty = (text) => SEVERITIES.some((s) => s !== 'Minor' && text.includes(s));
    need(!outside.some((o) => weighty(o.text)) || weighty(findings), `"changes" sends the work back for a finding of the issue, and its only Critical or Important findings are outside the issue (--outside): each is filed as a new issue and never turns the verdict to changes — the verdict is the one the issue's own findings give`, () => [{ arg: 1, value: hole('<verdict>') }, { flag: '--by', value: hole('<reviewer>') }, ...withModel]);
    need(severities.length > 0, `"changes" needs at least one finding ranked ${SEVERITIES.join('/')} — name the severity, not just the problem (got ${JSON.stringify(findings)})`, () => ({ arg: 2, value: hole('<findings-with-a-severity>') }));
    need(severities.some((s) => s !== 'Minor'), `"changes" needs a Critical or Important finding — Minor alone goes to evidence on an approve, it never bounces a branch`, () => ({ arg: 1, value: '<verdict>' }));
  }
  const by = flags.by !== undefined ? fieldText(flags.by) : null;
  const model = flags.model !== undefined ? modelValue(flags.model) : undefined;
  const artifact = flags.artifact !== undefined ? artifactValue(flags.artifact) : undefined;
  need(flags.relayed === undefined || flags.relayed === true, '--relayed takes no value', () => ({ rename: '--relayed', to: hole('<no-flag-here>') }));
  const relayed = flags.relayed === true;
  need(flags.bot === undefined || flags.bot === true, '--bot takes no value', () => ({ rename: '--bot', to: hole('<no-flag-here>') }));
  // The whole loop, not just the issues under review: a sibling elsewhere on the same Branch still counts for self.
  const loop = by ? readLoop(jarlDir(root)) : null;
  const kinds = issues.map((issue) => {
    if (!by) return null;
    // Self is everyone who has ever held this issue's lease — its own worker across every takeover, and the
    // worker of any other issue sharing its Branch (a package) — not only its current Worker field.
    const self = [...gateOf(loop, issue.id).workers];
    const kind = reviewerKind(by, self, loop.coordinators, loop.bots);
    const who = self.length === 1 ? `${self[0]} is the issue's worker` : self.length > 1 ? `${self.join(', ')} have all held ${issue.id}'s lease` : '';
    need(verdict !== 'approve' || kind !== 'self', `${issue.id}: an approve by ${by} is a self-approve${who ? ` (${who})` : ''} and does not count as review — a fresh reviewer, or the jarl, reads the diff${issues.length > 1 ? ' — nothing was written' : ''}`, () => ({ flag: '--by', value: hole('<a-fresh-reviewer>') }));
    // --bot records the verdict as a bot's: never the verdict of the loop's director, nor of anyone who held the lease.
    need(flags.bot !== true || kind !== 'coordinator', `${by} reviews as the loop's director (coordinator), and --bot records a bot's verdict — a bot is named by its own name${issues.length > 1 ? ' — nothing was written' : ''}`, () => ({ flag: '--by', value: hole('<reviewer>') }));
    return flags.bot === true && kind === 'fresh' ? 'bot' : kind;
  });
  // Every finding outside the issue passes every check of a filing before anything is written, so a review refused for one
  // of them writes nothing at all; then each is filed, as a new issue, and the verdict's entry names the issue it became
  // under the findings of the issue itself. They are filed in the order given, each taking the next number, so each is
  // checked with the number it would take.
  const filings = [...outside, ...followUps.map((o) => ({ ...o, followUp: true }))];
  const numbers = filings.length ? nextIssueNumbers(root, filings.length) : [];
  filings.forEach((o, k) => fileOutside(root, issues, by, o, flags, withModel, true, numbers[k]));
  // One verdict given on several issues is one review: each of its lines carries the same batch id.
  const batch = issues.length > 1 ? newIssueKey(stamp()) : null;
  const filed = outside.map((o) => fileOutside(root, issues, by, o, flags, withModel, false));
  const followed = followUps.map((o) => fileOutside(root, issues, by, { ...o, followUp: true }, flags, withModel, false));
  const named = [...filed.map((f) => `outside the issue, filed as ${f.id}: ${f.first}`), ...followed.map((f) => `follow-up, filed as ${f.id}: ${f.first}`)];
  const recorded = named.length ? `${String(findings).trim()}\n${named.join('\n')}` : findings;
  // The whole findings go under the issue's ## Reviews (before Evidence, which stays last); the log keeps the verdict
  // line the gate reads, the first line of the findings and a pointer.
  const day = stamp().slice(0, 10);
  for (const [n, issue] of issues.entries()) {
    const text = readText(issue.file);
    const current = (parseIssue(text, issue.file).sections.reviews || '').trim();
    const entry = `- **${verdict}** · ${by ? `by ${by} (${kinds[n]}) · ` : ''}${day}${model !== undefined ? ` · model ${model}` : ''}${relayed ? ' · relayed' : ''}${batch ? ` · batch ${batch}` : ''}${artifact !== undefined ? ` · artifact ${artifact}` : ''}\n${bodyText(recorded).split('\n').map((l) => (l ? `  ${l}` : '')).join('\n')}`;
    writeAtomic(issue.file, setSection(text, 'Reviews', current ? `${current}\n${entry}` : entry));
  }
  // The model, the relay mark, the batch and the artifact come after the kind: a reader that parses only the name and the
  // kind ignores what follows.
  const marks = `${model !== undefined ? `model ${model} · ` : ''}${relayed ? 'relayed · ' : ''}${batch ? `batch ${batch} · ` : ''}${artifact !== undefined ? `artifact ${artifact} · ` : ''}`;
  // Each verdict line is followed by the tip of the issue's branch: the code the verdict was given on.
  const tips = tipLinesOf(root, issues);
  appendLogLines(root, issues.flatMap((issue, n) => [`${issue.id} review ${verdict} · ${by ? `by ${by} (${kinds[n]}) · ` : ''}${marks}${loggedFinding(firstLine(recorded, "the issue's Reviews section"))}`, ...tips(issue)]));
  // Recorded, never refused: a coordinator's approve on a code issue is a fact of the record, but it does not clear
  // the issue for done or the merge queue — the output says so at once. On the command line, in a loop that declares
  // its models, the model notes join it (see reviewModelNotes).
  const lines = flags.caller === 'cli' ? modelLines(root) : null;
  const rule = loop ? reviewerRule(loop.profile) : 'agent';
  const noteOf = (issue, n) => {
    const said = [
      verdict === 'approve' && kinds[n] === 'coordinator' && carriesCode(issue) ? `${issue.id} carries code and ${by} is a coordinator — the fresh-review rule: this approve is recorded but does not clear it for done or the merge queue; a fresh reviewer's approve does` : null,
      flags.caller === 'cli' && verdict === 'approve' ? unprovedNote(loop, issue) : null,
      flags.caller === 'cli' && verdict === 'approve' && kinds[n] !== 'self' && gateOf(loop, issue.id).standingChanges ? `${issue.id}'s changes verdict stands until a round or a new commit, so this approve does not clear it yet: ${jarlLine('round', issue.id, '<what-failed>')}` : null,
      ...(lines && (lines.declared || rule !== 'agent') ? reviewModelNotes(loop, issue, verdict, model, lines, loop.eventsById.get(issue.id) || [], rule) : []),
      flags.caller === 'cli' && model !== undefined ? spellingNote(loop, model) : null,
      flags.caller === 'cli' && n === 0 ? limitNote(root, model) : null,
    ].filter(Boolean);
    return said.length ? { note: said.join('; ') } : {};
  };
  // The verdict comes back with the acceptance it was given against, so a reviewer (and the merger reading
  // the output) sees what the approve claims is met — or that there was nothing to meet.
  // Under a reviewer rule that judges the model, whether done refuses the approve just written for it is read from the loop
  // as it stands now, by the reading done itself uses, so the step the reply names is one that works.
  // The same holds for a bot's approve and for a loop that defines its approved issue: whether the approves clear the issue
  // is read from the loop as it stands now.
  const judged = rule !== 'agent' || kinds.includes('bot') || Boolean(loop && loop.profile.doneGate.clears) || issues.some((i) => panelOf(i).length);
  const written = flags.caller === 'cli' && verdict === 'approve' && judged ? readLoop(jarlDir(root)) : null;
  const writtenOf = (issue) => (written && written.byId.has(issue.id) ? written.byId.get(issue.id) : null);
  const modelOf = (issue) => ({ rule, refused: Boolean(writtenOf(issue) && modelRefusalOf(root, written, writtenOf(issue))) });
  const awaitingOf = (issue) => (writtenOf(issue) ? gateOf(written, issue.id).awaiting : []);
  const unclearedOf = (issue) => {
    const now = writtenOf(issue);
    const g = now ? gateOf(written, now.id) : null;
    const text = g ? unclearedText(written, now, g) : null;
    return text ? { text, cause: g.uncleared.cause } : null;
  };
  return oneOrMany(rawIds, issues.map((issue, n) => ({ id: issue.id, verdict, ...(by ? { by, kind: kinds[n] } : {}), ...(model !== undefined ? { model } : {}), ...(relayed ? { relayed } : {}), ...(batch ? { batch } : {}), ...(artifact !== undefined ? { artifact } : {}), severities, ...(filed.length ? { filed: filed.map((f) => f.id) } : {}), ...(followed.length ? { followUps: followed.map((f) => f.id) } : {}), acceptance: (issue.sections.acceptance || '').trim(), ...(flags.caller === 'cli' ? { next: nextAfterVerdict(issue, verdict, kinds[n], loop && verdict === 'approve' ? ownerLineWait(root, loop, issue) : null, modelOf(issue), unclearedOf(issue), closeForm(loop ? loop.profile : loadProfile(root), issue.id), awaitingOf(issue)) } : {}), ...noteOf(issue, n) })));
}

// An --artifact value: the render or file a verdict judged, stored as given, trimmed of the plain spaces around it. The
// record is public and read on other machines and platforms, so a value is accepted only when it is a plain relative path
// inside the repository the work is in, and everything else is refused: one allowlist, which the help and the reviewer
// reference state in the same words, so no spelling of a place on one machine has to be foreseen to be refused.
// - The plain characters are letters and digits with their marks, spaces, . _ - + @ # , = ( ) [ ] and the separators / and
//   \. A colon is not one, wherever it stands: it parts a scheme, a host and its port, a drive and a stream, and a name
//   that holds one is not portable to Windows. A ~ is not one either: it is a home, or a short name of Windows (PROGRA~1).
// - A $ stands only between two letters or digits, and a % neither first in a segment nor before two hex digits: inside a
//   name (price$total.png, 50%.png) each is the name's own, while a variable, a command or an arithmetic of a shell that
//   stands for a place opens a segment ($HOME, $(pwd), %TEMP%, %~dp0), and %2F is the encoded byte of an address.
// - A letter, digit or mark outside ASCII is plain when it is not default-ignorable (invisible) and its NFKC form is
//   letters, digits and marks alone: a full-width slash or dot is no letter, and the NFKC forms of ⒈ and ŀ hold a dot.
//   The value reads the same after NFC, so a reader that normalizes it sees the same value (NFC turns U+0387 into the
//   separator).
// - No segment is empty or ends with a dot or a space, so neither . nor .. is one, save the ./ the value may open with: a
//   .. after a link leaves the repository whatever stands before it, and Windows drops a trailing dot or space, so two
//   values would name one file. No segment is a device name of Windows, the value never opens with a dash, which a tool
//   reads as an option, and it holds at most ARTIFACT_MOST characters, so its log line stays a line.
export const ARTIFACT_MOST = 260;
const PLAIN_ASCII = /^[A-Za-z0-9 ._+@#,=()[\]-]$/;
const ASCII_ALNUM = /^[A-Za-z0-9]$/;
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
const MARK = /^\p{M}$/u;
const NFKC_PLAIN = /^[\p{L}\p{N}\p{M}]+$/u;
const INVISIBLE = /^\p{Default_Ignorable_Code_Point}$/u;
const HEX_PAIR = /^[0-9A-Fa-f]{2}/;
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])$/i;
// What one character of a value is: a separator, a letter or digit, a mark, other plain punctuation, $ or %, or null
// for a character that is never plain.
function artifactChar(c) {
  if (c === '/' || c === '\\') return 'separator';
  if (c === '$' || c === '%') return c;
  if (c.codePointAt(0) < 0x80) return PLAIN_ASCII.test(c) ? (ASCII_ALNUM.test(c) ? 'alnum' : 'punctuation') : null;
  if (INVISIBLE.test(c) || !NFKC_PLAIN.test(c.normalize('NFKC'))) return null;
  return LETTER_OR_DIGIT.test(c) ? 'alnum' : MARK.test(c) ? 'mark' : null;
}
// The first character of a value out of the rule, as { at, why }, or null.
const CHAR_WHY = { ':': 'a colon parts a scheme, a host and its port, a drive or a stream', '~': 'a ~ is a home or a short name of Windows', '·': "it is the separator of the record's lines" };
function unplainChar(chars) {
  const kinds = chars.map(artifactChar);
  for (const [i, kind] of kinds.entries()) {
    const before = i > 0 ? kinds[i - 1] : null;
    const after = i + 1 < kinds.length ? kinds[i + 1] : null;
    if (kind === null) return { at: i, why: CHAR_WHY[chars[i]] || 'it is not one of the plain characters' };
    if (kind === 'mark' && before !== 'alnum' && before !== 'mark') return { at: i, why: 'a mark stands only after a letter or digit' };
    if (kind === '$' && (before !== 'alnum' || after !== 'alnum')) return { at: i, why: 'a $ stands only between two letters or digits' };
    if (kind === '%' && (before === null || before === 'separator' || HEX_PAIR.test(chars.slice(i + 1, i + 3).join('')))) return { at: i, why: 'a % stands neither first in a segment nor before two hex digits' };
  }
  return null;
}
// The first segment of a value out of the rule, as { why }, or null: the first segment may be the . of an opening ./. A
// value of one segment is named whole by the refusal, which the command line echoes quoted, so the segment is not echoed
// again inside it.
function unplainSegment(segments) {
  const named = (s) => (segments.length > 1 ? `the segment ${echoWord(s)}` : 'one segment');
  for (const [k, s] of segments.entries()) {
    if (k === 0 && s === '.' && segments.length > 1) continue;
    if (s === '') return { why: k === 0 ? 'opens with a separator, a root on one machine' : k === segments.length - 1 ? 'ends with a separator and names no file' : 'holds an empty segment' };
    if (s === '..') return { why: 'climbs with ..' };
    if (/[. ]$/.test(s)) return { why: `holds ${named(s)}, which ends with a dot or a space` };
    if (DEVICE.test(s.split('.')[0].replace(/ +$/, ''))) return { why: `holds ${named(s)}, a device name of Windows` };
  }
  return null;
}
export function artifactValue(raw) {
  const p = typeof raw === 'string' ? raw.replace(/^ +| +$/g, '') : '';
  const form = () => ({ flag: '--artifact', value: hole('<path>') });
  const rule = '--artifact is a relative path inside the repository the work is in, in plain characters (the help of review names them)';
  need(p !== '', '--artifact needs a value — the path of the render or file the verdict judged, inside the repository the work is in', form);
  const chars = [...p];
  need(chars.length <= ARTIFACT_MOST, `${rule}, and the value holds ${chars.length} characters, more than ${ARTIFACT_MOST}`, form);
  need(p.normalize('NFC') === p, `${rule}, and the value changes under Unicode normalization (NFC): write it composed`, form);
  const bad = unplainChar(chars);
  need(!bad, bad ? `${rule}, and the value holds ${codePoint(chars[bad.at])} at character ${bad.at + 1}: ${bad.why}` : '', form);
  need(!p.startsWith('-'), `${rule}, and "${p}" opens with a dash, which a tool reads as an option`, form);
  const segment = unplainSegment(p.split(/[\\/]/));
  need(!segment, segment ? `${rule}, and "${p}" ${segment.why}` : '', form);
  return p;
}
// A character as a refusal names it: its code point, and the character itself when it is printable ASCII.
const codePoint = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}${/^[\x21-\x7e]$/.test(c) ? ` (${c})` : ''}`;



// What an approve says of the lines done still asks for: the mechanical lines whose rows or landing are not there. Null
// where every such line is proved.
function unprovedNote(loop, issue) {
  const left = unprovedMechanical(lineStates(loop, issue, gateOf(loop, issue.id)));
  return left.length ? `${issue.id}: done asks of each line what its method asks, and ${left.map(lineStateText).join('; ')}: ${lineRowForm(issue.id)}` : null;
}


// The findings a review files as new issues, each a text with words in it, as written: outside the issue (--outside,
// repeatable), or of the issue and blocking nothing (--follow-up, repeatable, with FOLLOW_UP).
const OUTSIDE = { what: 'a finding outside the issue', placeholder: '<finding-outside-the-issue>' };
const FOLLOW_UP = { what: 'a follow-up finding', placeholder: '<follow-up-finding>' };
function outsideFindings(raw, kind = OUTSIDE) {
  const given = raw === undefined ? [] : [].concat(raw);
  for (const v of given) {
    const said = (String(v ?? '').match(/[\p{L}\p{N}]/gu) || []).length;
    need(typeof v === 'string' && said >= 2, `${kind.what} needs words — what was found and where (got "${String(v ?? '').trim().slice(0, 20)}")`, () => ({ replace: String(v ?? ''), value: hole(kind.placeholder) }));
  }
  return given.map((v) => ({ given: v, text: bodyText(v).trim() }));
}
// The most of a finding's first line a title keeps; the finding is the issue's What, whole.
const OUTSIDE_TITLE_CHARS = 100;
// The kind of the issues --outside files is a kind of the work of the loop, as new names it: never a promise or a wait, and
// at the command line given with --kind unless the profile declares a default kind.
function needOutsideKind(profile, flags, kind = OUTSIDE) {
  const work = profile.kinds.filter((k) => !profile.keptKind(k));
  const fix = () => ({ flag: '--kind', value: hole('<kind>') });
  need(flags.kind !== undefined || flags.caller !== 'cli' || profile.kindDeclared, `${kind.what} is filed with the kind of the work, --kind, one of: ${work.join(', ')} — nothing was written`, fix);
  need(!profile.keptKind(flags.kind), `--kind ${flags.kind}: a finding is work, never a promise or a wait — file one of those with ${jarlLine('new', '<title>', '--kind', flags.kind)}`, fix);
  need(flags.kind === undefined || work.includes(flags.kind), `--kind must be one of: ${work.join(', ')} (got "${flags.kind}")`, fix);
}

// The fixes of a filing's refusal that are also fixes of the review: a field of the profile (--field) and the loop's root.
const REVIEW_TAKES = new Set(['--field', '--kind', '--root']);
// One finding outside the reviewed issues, filed as a new issue (Found by the reviewer, Where the review of the reviewed
// issues, ruling outside-finding-found-by-reviewer-where-names-the-review): its title the finding's first line, its What
// the finding, the fields the review's --field gives (a field the profile defaults takes its default), and the Repo the
// reviewed issues hold. A follow-up (o.followUp) also carries a Source that points back to each reviewed issue,
// review-of-<id>#<key>, the key new to this filing. Dry, it runs every check of the filing with the number it would
// take (`number`) and writes nothing; a refusal names the finding, and ends with the form of the review: the filing's own
// fix where review takes it, else the finding's place.
function fileOutside(root, issues, by, o, flags, withModel, dry, number) {
  const first = o.text.split('\n')[0].trim();
  const title = first.length > OUTSIDE_TITLE_CHARS ? `${first.slice(0, OUTSIDE_TITLE_CHARS - 1)}…` : first;
  const source = o.followUp ? { source: issues.map((i) => `review-of-${i.id}#${newIssueKey(stamp())}`).join(',') } : {};
  const opts = { ...(flags.kind !== undefined ? { kind: flags.kind } : {}), what: o.text, 'found-by': by, where: `the review of ${issues.map((i) => i.id).join(', ')}`, ...source, ...(flags.field !== undefined ? { field: flags.field } : {}) };
  const from = { dry, repoOf: issues.map((i) => i.file), ...(dry ? { number } : {}) };
  if (!dry) return { id: cmdNew(root, title, opts, from).id, first };
  try { cmdNew(root, title, opts, from); } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    const fixes = [].concat(e.ready);
    const kept = fixes.every((f) => f && typeof f === 'object' && REVIEW_TAKES.has(f.flag));
    const shown = first.length > 60 ? `${first.slice(0, 59)}…` : first;
    const kind = o.followUp ? FOLLOW_UP : OUTSIDE;
    // A field's tag pair in the finding: the filing's reason names a flag of new, which review does not take.
    const tag = /holds an opening and a closing (\w+) tag in angle brackets/.exec(e.reason);
    const why = tag ? `it holds an opening and a closing ${tag[1]} tag in angle brackets, which the text of an issue never holds: write the finding without the tag pair, or put the tags in backticks` : e.reason;
    // A reason that names a view ends with that view and the call's own form, as import does.
    const view = fixes.find((f) => f && typeof f === 'object' && f.first);
    refuse(`${o.followUp ? 'the follow-up finding' : 'the finding outside the issue'} "${shown}" cannot be filed: ${why}${/nothing was written/.test(why) ? '' : ' — nothing was written'}`, view ? [{ first: view.first }, { retry: true }] : [...(kept ? fixes : [{ replace: String(o.given), value: hole(kind.placeholder) }]), { flag: '--by', value: hole('<reviewer>') }, ...withModel]);
  }
  return null;
}

// The one step a verdict leaves, named in its reply so nobody has to know the flow: an approve is followed by the merge
// (the merger lands it and records it with one call) and then done, which a worker never sets; changes are followed by a
// round, which sends the work back to a worker raised again. A coordinator's approve on code does not clear it: a fresh
// reviewer's approve is the next step. `wait` is what done also waits for: the owner's tick of a line only he ticks.
// `model` is the loop's reviewer rule and whether done refuses this approve for its model: under a rule that judges the
// model, the fresh reviewer's approve is given with --model, and an approve the rule refuses is followed by the review
// form that carries the model, before any step that depends on done accepting it.
// `uncleared` is why the approves the issue holds now do not clear it, other than the fresh-review rule: a bot the done
// gate does not name, or the loop's own definition of an approved issue; an approve that clears it is then next.
// `close` is the close the done gate takes (closeForm): the profile's closing status. `awaiting` are the reviewers the issue's
// read lines name that hold no live approve yet: theirs come first.
function nextAfterVerdict(issue, verdict, kind, wait = null, model = { rule: 'agent', refused: false }, uncleared, close, awaiting = []) {
  if (verdict === 'changes') return `the jarl records the round — ${jarlLine('round', issue.id, '<text>', '--by', 'jarl')} — and a worker is raised again to fix it`;
  if (awaiting.length) return `the approves of ${awaiting.join(', ')}, the reviewers its lines name, are next — ${jarlLine('review', issue.id, '<verdict>', '--by', '<reviewer>', '--model', '<model-id>', '<text>')}`;
  if (uncleared) return `${uncleared.text} — an approve that clears it is next — ${jarlLine('review', issue.id, '<verdict>', '--by', uncleared.cause === 'bot' ? '<a-fresh-reviewer>' : '<reviewer>', '--model', '<model-id>', '<text>')}`;
  if (carriesCode(issue) && kind === 'coordinator') return `a fresh reviewer's approve is next — ${model.rule === 'agent' ? jarlLine('review', issue.id, '<verdict>', '--by', '<a-fresh-reviewer>', '--model', '<model-id>', '<text>') : modelReviewForm(issue.id)} — then the merger lands it`;
  const after = carriesCode(issue)
    ? `the merger merges the branch and records it with one call — ${jarlLine('merged', issue.id, '--sha', '<sha>', '--ran', '<command>', '--saw', '<what-it-printed>')} — then ${wait ? `${wait}, then ` : ''}${close}, once every line has what its method asks (the merge check is the merger's and proves no line but one on the declared check); a worker never sets done`
    : `${wait ? `${wait}, then ` : ''}${close} once every line has what its method asks; a worker never sets done`;
  if (model.refused) return `done refuses this approve for its model (done-gate "reviewer": "${model.rule}"), so an approve that names a model the rule accepts is next — ${modelReviewForm(issue.id)} — then ${after}`;
  return after;
}

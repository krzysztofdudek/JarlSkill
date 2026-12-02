// Questions to the owner, their answers and the rulings, the handoff, and the ratification batch the owner
// admits when the loop closes.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ASK_KINDS, HANDOFF_STALE_MS, afterView, fieldText, freeInline, hole, jarlLine, need, noSeparators, oneBreak, splitList } from './base.mjs';
import { jarlDir, today } from './where.mjs';
import { appendAtomic, readText, writeAtomic } from './files.mjs';
import { askNumber, idKey, issueForms, newNumber, writtenId } from './ids.mjs';
import { loadProfile } from './profile.mjs';
import { ASKS_FILE, DECISIONS_FILE, STAMP_SRC, answeredLines, appendDecision, appendLog, appendLogLines, asksAt, asksPath, firstLine, goalLines, loadDecisions, markDecision, parseStamp, readGoal, setAppliesTo, supersedesList, WITHDRAWN } from './journal.mjs';
import { OWNER, carryingOwnersWords, needNoOwnersWords, quoteShown, rulingAuthor } from './owner.mjs';
import { findIssue, freeBlock, loadIssues, noteText, parseIssue, placeEvidence, setSection } from './issues.mjs';
import { tipLinesOf } from './repositories.mjs';
import { readLoop } from './loop.mjs';
import { sliceNamed } from './slices.mjs';
import { issuesFor } from './shared.mjs';
import { SCOPE_SHAPE, appliesToLine, isHistory, loopRules, needKnownRepos, needRuleRole, parseScope, parseUntil, ruleReachesRole, underText, withUnder } from './rules.mjs';

// ---- questions to the owner and the handoff -------------------------------------------------

export function loadAsks(root, skipped) { return asksAt(jarlDir(root), skipped); }
// Who answers an escalation when the answer names nobody: the jarl, who holds it. Only the library takes such a call; the
// command line refuses an answer without --by.
const JARL = 'jarl';

export function cmdAsk(root, question, flags) {
  need(question, 'ask requires "<text>"', { arg: 0, value: '<text>' });
  needNoOwnersWords('the question', question, flags);
  const kind = String(flags.kind || 'stuck');
  need(ASK_KINDS.includes(kind), `--kind must be one of: ${ASK_KINDS.join(', ')} (got "${kind}") — stop (halt everything), stuck (this issue only), lower (weaken something protected, needs a target), charter (the goal itself), ratify (a choice already made under a mandate, awaiting the owner's word; blocks nothing), escalation (a coordinator's question to the jarl, naming its --slice or --issue), rule (a rule proposed with --applies-to, for the jarl to accept, or the owner with --to owner)`, () => ({ flag: '--kind', value: hole('<ask-kind>') }));
  if (flags.issue !== undefined) need(findIssue(root, flags.issue), `no such issue: ${flags.issue}`, () => ({ flag: '--issue', value: '<id>' }));
  // An escalation goes up from a coordinator to the jarl, who holds it; it names the slice or the issue it is about, so it
  // stays in that slice's view. --slice names a slice of the loop, and only an escalation takes it.
  need(kind !== 'escalation' || flags.issue !== undefined || flags.slice !== undefined, 'an escalation names what it is about, its slice or its issue or both', () => ({ flag: '--slice', value: '<coordinator>' }));
  need(kind === 'escalation' || flags.slice === undefined, `--slice goes with kind escalation only — a question of kind "${kind}" is the owner's, about the loop or one issue`, () => ({ flag: '--kind', value: '<ask-kind>' }));
  const slice = flags.slice === undefined ? null : sliceNamed(goalLines(readGoal(jarlDir(root))).coordinators, loadIssues(root), flags.slice);
  // A rule is proposed with whom it applies to, and the one who accepts it holds it: the jarl, or the owner where the rule
  // is his. It names no issue, for it holds none back: a rule about one issue says so in its scope (issue <id>).
  need(kind === 'rule' || (flags['applies-to'] === undefined && flags.until === undefined && flags.to === undefined), `--applies-to, --until and --to go with kind rule — a question of kind "${kind}" proposes no rule`, () => ({ flag: '--kind', value: '<ask-kind>' }));
  need(kind !== 'rule' || flags.ruling !== undefined || flags['applies-to'] !== undefined, 'a rule is proposed with whom it applies to', () => ({ flag: '--applies-to', value: '<selectors>' }));
  need(kind !== 'rule' || flags.issue === undefined, 'a proposed rule holds no issue back: name the issue in its scope instead, --applies-to "issue <id>"', () => ({ rename: '--issue', to: '<no-flag-here>' }));
  need(flags.to === undefined || ['owner', 'jarl'].includes(String(flags.to)), `--to names who accepts the rule: jarl (the default) or owner (got "${flags.to}")`, () => ({ flag: '--to', value: hole('<jarl-or-owner>') }));
  const appliesTo = kind === 'rule' && flags['applies-to'] !== undefined ? scopeOf(root, flags) : null;
  const to = kind === 'rule' ? String(flags.to ?? (flags.ruling !== undefined ? OWNER : JARL)) : null;
  need(kind !== 'lower' || flags.target, '--target is required for kind lower — nothing to weaken without naming it', () => ({ flag: '--target', value: '<what-would-get-weaker>' }));
  need(kind === 'lower' || !flags.target, `--target has no meaning for kind "${kind}" — only lower names something to weaken`, () => ({ flag: '--kind', value: '<ask-kind>' }));
  const asks = loadAsks(root);
  const id = newNumber(asks.reduce((m, a) => Math.max(m, Number(a.id)), 0) + 1, flags.width);
  // The issue is written as its file writes it, so a question about 007 names it 007.
  const issueWritten = flags.issue ? writtenId(flags.issue, issueForms(jarlDir(root))) : null;
  const path = asksPath(jarlDir(root));
  const target = kind === 'lower' ? ` · target ${flags.target}` : '';
  // flags.ruling is not a flag of the command line: the close's ratification batch passes it, and so may a library
  // caller filing its own batch (record.mjs ask). It names an area ruling in force that no item has asked about yet, or, on
  // a promotion, a rule of the loop that none has offered yet: an area ruling only once the owner has rejected it.
  if (flags.ruling !== undefined) {
    need(kind === 'ratify' || kind === 'rule', `a question naming a ruling is that ruling's ratification item — kind ratify — or its promotion — kind rule (got "${kind}")`, () => ({ flag: '--kind', value: '<ask-kind>' }));
    const d = loadDecisions(root).find((x) => x.slug === String(flags.ruling));
    need(d && (kind === 'rule' ? d.appliesTo : d.area), kind === 'rule' ? `no rule with a scope ${flags.ruling} in ${DECISIONS_FILE} to offer for promotion` : `no area ruling ${flags.ruling} in ${DECISIONS_FILE} to put to ratification`, () => afterView(['jarl.mjs', 'decisions', '--live']));
    need(kind !== 'rule' || flags.to === undefined || String(flags.to) === OWNER, `a rule of the loop offered for promotion is the owner's to place: it goes to the owner (got "${flags.to}")`, () => ({ flag: '--to', value: 'owner' }));
    need(kind !== 'rule' || !d.area || d.ratified || d.rejected, `${flags.ruling} goes on through its ratification: an area ruling is offered for promotion only once the owner has rejected it`, () => afterView(['jarl.mjs', 'decisions']));
    need(!d.supersededBy && !d.ratified && !(d.rejected && kind === 'ratify'), `${flags.ruling} is ${d.supersededBy ? `superseded by ${d.supersededBy}` : d.ratified ? 'already ratified' : 'already rejected'} — nothing to ratify`, () => afterView(['jarl.mjs', 'decisions']));
    const rule = kind === 'rule' && !d.supersededBy ? loopRules(readLoop(jarlDir(root)), today()).find((r) => r.slug === d.slug) : null;
    const notInForce = !rule ? null : rule.unread ? `has a scope that does not read (${rule.unread.split('\n')[0]})` : /^ended /.test(rule.ended || '') ? rule.ended : rule.ended ? `is ${rule.ended}` : null;
    need(!notInForce, `${flags.ruling} ${notInForce}: only a rule in force is offered for promotion`, () => afterView(['jarl.mjs', 'decisions', '--live']));
    need(!loadAsks(root).some((x) => x.ruling === d.slug && x.kind === kind), `${flags.ruling} has been ${kind === 'rule' ? 'offered for promotion' : 'put to ratification'} already`, () => afterView(['jarl.mjs', 'status']));
  }
  const ruling = (kind === 'ratify' || kind === 'rule') && flags.ruling ? ` · ruling ${flags.ruling}` : '';
  const proposed = kind === 'rule' ? ` · to ${to}${appliesTo ? ` · applies to ${appliesTo}` : ''}` : '';
  const asked = oneBreak(question).trim().split('\n');
  const options = askOptions(flags.option, kind, flags.ruling !== undefined);
  const optionLines = options.map((o) => `- **a-${id}** option · ${o.label} · ${o.effect}\n`).join('');
  appendAtomic(path, '# Questions to the owner\n\n',`- **a-${id}** (open) · ${kind}${target}${issueWritten !== null ? ` · issue ${issueWritten}` : ''}${slice !== null ? ` · slice ${slice}` : ''}${ruling}${proposed} · ${asked[0]}\n${asked.slice(1).map((l) => `  ${l}\n`).join('')}${optionLines}`);
  appendLog(root, `asked a-${id} (${kind}) · ${firstLine(asked.join('\n'), ASKS_FILE)}`);
  return { id, question: asked.join('\n'), kind, ...(slice !== null ? { slice } : {}), ...(to ? { to } : {}), ...(appliesTo ? { appliesTo } : {}), ...(options.length ? { options } : {}) };
}

// The options of a question, from `--option "<label>: <effect>"` (repeatable): at least two, each with its own label and
// effect, the labels distinct whatever their case. A ratify item and a proposed rule are answered yes or reject and take none
// (only a rule offered for promotion carries its options). Label and
// effect pass noSeparators, the one escape for free text beside a field.
function askOptions(raw, kind, offered) {
  const given = raw === undefined ? [] : [].concat(raw);
  if (!given.length) return [];
  need(kind !== 'ratify', 'a ratify item is answered yes or reject (tak or nie), so it takes no --option', () => ({ flag: '--kind', value: hole('<ask-kind>') }));
  need(kind !== 'rule' || offered, 'a proposed rule is answered yes or reject, so it takes no --option', () => ({ drop: '--option' }));
  const options = given.map((text) => {
    need(!oneBreak(text).includes('\n'), `--option takes one line: a label or an effect with a line break is refused (got "${String(text).trim()}")`, () => ({ replace: String(text), value: hole('<label:effect>') }));
    const m = /^([^:]*?):\s*(.*)$/s.exec(String(text).trim());
    need(m, `--option takes "<label:effect>", with a colon between the label and the effect (got "${text}")`, () => ({ replace: String(text), value: hole('<label:effect>') }));
    const label = noSeparators(m[1]);
    const effect = noSeparators(m[2]);
    need(label && effect, `--option needs a label and an effect: "<label:effect>" (got "${text}")`, () => ({ replace: String(text), value: hole('<label:effect>') }));
    return { label, effect };
  });
  need(options.length >= 2, 'a question with options has at least two options: a choice between one is not a choice', () => ({ flag: '--option', value: hole('<another-label:effect>'), add: true }));
  const labels = options.map((o) => o.label.toLowerCase());
  const twice = labels.find((l, i) => labels.indexOf(l) !== i);
  need(!twice, `the labels of a question's options are distinct (got ${JSON.stringify(twice)} twice)`, () => ({ flag: '--option', value: hole('<another-label:effect>'), add: true }));
  return options;
}

// The one word that answers a ratification: the first word of the answer, without case or trailing punctuation.
// "no" is not among them: it is English no and colloquial Polish yes ("no tak", "no"), so it decides nothing alone —
// the word after it decides ("no tak" ratifies, "no nie" rejects), and a bare "no" is refused with a request for
// tak or nie rather than read as a rejection the owner may not have meant.
export const RATIFY_WORDS = ['yes', 'ok', 'ratify', 'ratified', 'accept', 'accepted', 'approve', 'approved', 'tak'];
export const REJECT_WORDS = ['reject', 'rejected', 'nie'];
export const AMBIGUOUS_WORDS = ['no'];
function ratifyVerdict(answer) {
  const words = String(answer).trim().split(/\s+/).map((w) => w.toLowerCase().replace(/[.,;:!?]+$/, ''));
  const verdict = (w) => (RATIFY_WORDS.includes(w) ? 'ratified' : REJECT_WORDS.includes(w) ? 'rejected' : null);
  return AMBIGUOUS_WORDS.includes(words[0]) ? verdict(words[1] || '') : verdict(words[0]);
}
// Where an answer that ratifies or accepts lacks its first word: a placeholder for the whole answer, its first word the
// verdict, which is the answerer's to give and never Jarl's; the reason quotes the words given.
const verdictHole = () => hole('<yes-or-reject-first>');
const answerGiven = (answer) => ` (got ${JSON.stringify(String(answer ?? ''))})`;
function ratifyRefusal(id, ruling, answer) {
  const first = String(answer).trim().split(/\s+/)[0].toLowerCase().replace(/[.,;:!?]+$/, '');
  const item = ruling ? `a-${id} ratifies ruling ${ruling}` : `a-${id} is a ratify item`;
  if (AMBIGUOUS_WORDS.includes(first)) return `${item}: "${first}" is English no and colloquial Polish yes, so it decides nothing — answer tak or nie (yes or reject)`;
  return `${item}: the answer starts with one word — ${RATIFY_WORDS.join(', ')} to ratify it, ${REJECT_WORDS.join(', ')} to reject it`;
}
// A ratify item is the owner's to ratify or reject: an answer by anyone else is refused, the form asking for his --by.
function needOwnersAnswer(ask, by) {
  need(ask.kind !== 'ratify' || by === null || by === OWNER, `a-${ask.id} is a ratify item: it is the owner's to ratify or reject, and only his answer is recorded, --by owner (got "${by}")`, () => ({ flag: '--by', value: hole('<the-owner-himself>') }));
}

// What an answer is checked against before anything is written: the question, the answer text (or the chosen option's label),
// and for a ratify item the verdict its words give. A refusal throws; a check with nothing to refuse returns the verdict
// and the ruling the item asks about.
// Where a refused answer names a question that is not open: a placeholder for the open ones (the call's first argument),
// which question was meant being the caller's; with none open, the question asked first.
const OPEN_SHOWN = 10;
function openQuestion(root, not) {
  const open = loadAsks(root).filter((a) => a.state === 'open' && idKey(a.id) !== idKey(not ?? '')).map((a) => `a-${a.id}`);
  if (!open.length) return [{ first: ['jarl.mjs', 'ask', '<question>'] }, { arg: 0, value: '<the-id-ask-prints>' }];
  return { arg: 0, value: hole('<question>') };
}
function answerChecks(root, ask, answer, chosen) {
  const id = ask.id;
  need(ask.state === 'open', `a-${id} is already answered`, () => openQuestion(root, id));
  need(!(chosen !== null && answer), `answer takes --option <option> or the answer, not both — a-${id}`, () => ({ rename: '--option', to: '<no-flag-here>' }));
  need(answer || chosen !== null, `answer requires "<text>" or --option <option>`, () => ({ arg: 1, value: '<text>' }));
  const options = ask.options || [];
  let option = null;
  if (chosen !== null) {
    need(options.length, `a-${id} offered no options, so it is answered in words, with no --option`, () => [{ drop: '--option' }, { arg: 1, value: hole('<text>') }]);
    option = options.find((o) => o.label === noSeparators(chosen)) || null;
    need(option, `"${chosen}" is none of the options of a-${id}: ${options.map((o) => o.label).join(', ')}`, () => ({ replace: chosen, value: hole('<option>') }));
  }
  // A ratify item's answer says one word first: yes or reject (tak or nie), whether it asks about an area ruling of the
  // batch or about a choice its text describes; so does a proposed rule, which the answer accepts or rejects. A rule
  // offered for promotion is answered with one of its options.
  const ratifyItem = ask.kind === 'ratify';
  const ratifying = Boolean(ask.ruling) && ask.kind !== 'rule';
  const proposal = ask.kind === 'rule' && !ask.ruling;
  const rulings = ratifying ? loadDecisions(root) : [];
  const ruling = ratifying ? rulings.find((d) => d.slug === ask.ruling) : null;
  const verdict = ratifyItem || ratifying || proposal ? ratifyVerdict(answer) : null;
  need(!(ratifyItem || ratifying) || verdict, verdict ? '' : `${ratifyRefusal(id, ask.ruling, answer)}${answerGiven(answer)}`, () => ({ arg: 1, value: verdictHole() }));
  need(!proposal || verdict, `a-${id} proposes a rule: the answer starts with one word — ${RATIFY_WORDS.join(', ')} to accept it, ${REJECT_WORDS.join(', ')} to reject it${answerGiven(answer)}`, () => ({ arg: 1, value: verdictHole() }));
  need(!ratifying || ruling, `a-${id} ratifies ruling ${ask.ruling}, which is not in force in ${DECISIONS_FILE}`, () => afterView(['jarl.mjs', 'decisions', '--live']));
  need(ask.kind !== 'rule' || !ask.ruling || chosen !== null, `a-${id} offers rule ${ask.ruling} for promotion: answer it with --option and one of ${options.map((o) => o.label).join(', ')}`, () => [{ truncate: 2 }, { flag: '--option', value: hole('<option>') }]);
  return { verdict, ruling, rulings, option, options };
}

// The question's answer, as the ruling, the journal and the issue quote it. An answer to a question with options is either the
// label of the option chosen (marked in the list of options offered) or the person's own words, never both.
function answerRuling(ask, text, chosen, batch) {
  const lines = [`**Question:** ${freeInline(ask.question)}`];
  if (ask.options) {
    lines.push('**Options:**', ...ask.options.map((o) => `- ${o.label}: ${o.effect}${chosen === o.label ? ' (chosen)' : ''}`));
    lines.push(chosen !== null ? `**Chose:** ${chosen}` : `**Answer in own words:** ${freeInline(text)}`);
  } else lines.push(`**Answer:** ${freeInline(text)}`);
  if (batch) lines.push(`**Batch:** answered together with ${batch.map((b) => `a-${b}`).join(', ')}`);
  return lines.join('\n');
}

// The answer to one question, written: the ruling, the question marked answered, the log line and the issue's ruling. A
// ratify item's yes or reject is applied too, with `by` and the batch the question was answered in when several were.
// The library's answer (record.mjs) calls this with no flags: its ruling is the owner's, and it names no options.
export function cmdAnswer(root, rawId, answer, flags = {}) {
  const by = flags.by === undefined ? null : rulingAuthor(flags.by);
  needNoOwnersWords('the answer', answer, flags.option);
  const chosen = flags.option === undefined ? null : noSeparators(flags.option);
  const key = askNumber(rawId);
  const ask = loadAsks(root).find((a) => idKey(a.id) === key);
  need(ask, `no such question: a-${key} — the open ones: ${jarlLine('next', '--as', 'owner', '--all')}`, () => openQuestion(root));
  // The issue the answer is copied into is resolved before the first write, so a number two files carry writes nothing.
  if (ask.issue) findIssue(root, ask.issue);
  const id = ask.id;
  needOwnersAnswer(ask, by);
  const text = answer === undefined ? null : noSeparators(oneBreak(answer));
  const checked = answerChecks(root, ask, text, chosen);
  const shown = chosen !== null ? chosen : text;
  // An escalation is the jarl's to answer: an answer that names nobody, which only the library takes (the command line
  // refuses it), is the jarl's there, and the owner's elsewhere.
  // A proposed rule is accepted by the one it was proposed to: the jarl, or the owner, whose rule no one else accepts.
  need(!(ask.kind === 'rule' && ask.to === OWNER) || by === null || by === OWNER, `a-${id} proposes a rule to the owner: it is his to accept or reject, and only his answer is recorded --by owner`, () => ({ flag: '--by', value: '<the-owner-himself>' }));
  const author = by || (ask.kind === 'escalation' || (ask.kind === 'rule' && ask.to !== OWNER) ? JARL : OWNER);
  const accepted = ask.kind === 'rule' && !ask.ruling && checked.verdict === 'ratified' ? ask.appliesTo : undefined;
  const issue = ask.issue ? findIssue(root, ask.issue) : null;
  // The question and its options are copied into the ruling as the record holds them; a question written before the
  // marker was refused may hold it, and it is carried as it stands, never refused for text the answerer cannot change.
  carryingOwnersWords(copiedQuestion(ask), () => {
    appendDecision(root, `ask-${id}`, answerRuling(ask, text, chosen === null ? null : checked.option.label, flags.batch || null), { by: author, appliesTo: accepted });
    const path = asksPath(jarlDir(root));
    // The item line only: a continuation line of an earlier question is never the one marked.
    writeAtomic(path, readText(path).split('\n').map((l) => (l.startsWith(`- **a-${id}** (open)`) ? l.replace('(open)', '(answered)') : l)).join('\n'));
  });
  appendLog(root, `answered a-${id} · ${firstLine(shown, `${DECISIONS_FILE}, ruling ask-${id}`)}`);
  // The issue the question was about carries the answer too, so reading the issue is enough: its first line and, when
  // there is more, a pointer to the whole ruling.
  if (issue) appendRuling(root, [issue], `Ruling ask-${id} (${ask.kind ? `${ask.kind}, ` : ''}by ${author}): ${firstLine(shown, `${DECISIONS_FILE}, ruling ask-${id}`)}`);
  const out = { id, answer: shown, ...(chosen !== null ? { chose: checked.option.label } : {}), ...(issue ? { issue: issue.id } : {}), ...(accepted ? { rule: `ask-${id}`, appliesTo: accepted } : {}) };
  if (checked.ruling) Object.assign(out, ratify(root, checked.ruling, checked.rulings, checked.verdict, id, by));
  return out;
}

// The CLI's answer: one id, or a comma list of ratify items answered together with one verdict. Every question is checked
// before anything is written, so a refusal writes nothing. A ratify item is answered --by owner and by no one else: the
// answer to it is the owner's ratification, which no one records for him.
export function cmdAnswerMany(root, rawIds, answer, flags = {}) {
  const raw = String(rawIds ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  need(raw.length, 'answer requires an id: one question, or several ratify items as a comma list', () => ({ arg: 0, value: '<a-n>' }));
  const asks = loadAsks(root);
  // A question named twice is answered once: the list is taken in its order with each number kept at its first place.
  const found = [...new Set(raw.map(askNumber))].map((key) => {
    const ask = asks.find((a) => idKey(a.id) === key);
    need(ask, `no such question: a-${key} — the open ones: ${jarlLine('next', '--as', 'owner', '--all')}`, () => { const open = openQuestion(root); const item = raw.find((r) => askNumber(r) === key); return open.arg === 0 && raw.length > 1 ? { replace: item, value: open.value } : open; });
    return ask;
  });
  const batch = found.length > 1 ? found.map((a) => a.id) : null;
  need(!batch || found.every((a) => a.kind === 'ratify'), 'several questions are answered together only when each is a ratify item', () => ({ arg: 0, value: hole('<a-n>') }));
  const by = flags.by === undefined ? undefined : rulingAuthor(flags.by);
  const item = found.find((a) => a.kind === 'ratify');
  if (item) {
    need(by, `a-${item.id} is a ratify item, which needs --by owner: it is the owner's to ratify or reject`, () => ({ flag: '--by', value: hole('<the-owner-himself>') }));
    for (const ask of found) needOwnersAnswer(ask, by);
  }
  // Every question is checked before the first write, so a refusal of one of them writes nothing.
  for (const ask of found) answerChecks(root, ask, answer === undefined ? null : noSeparators(answer), flags.option === undefined ? null : noSeparators(flags.option));
  const results = found.map((ask) => cmdAnswer(root, ask.id, answer, { ...flags, ...(batch ? { batch } : {}) }));
  return results.length === 1 ? results[0] : results;
}

// A ratification answered: the ruling is marked in place. A ratified area ruling hands back the entry for the type's
// decision log (typeDecision: { type, text, supersedes }) and, when it names a rule of the graph (decide --rule), the
// ratification of that rule (ruleRatification: { rule, text }, with by when answer --by named who gave it) — what the command line writes through yg-edge.mjs,
// the one place in Jarl that reaches another tool, and what a caller standing on record.mjs may write with its own
// code. This module never writes either: it reads and writes the loop's files only.
function ratify(root, ruling, rulings, verdict, askId, by = null) {
  markDecision(root, ruling.slug, `**${verdict === 'ratified' ? 'Ratified' : 'Rejected'}:** a-${askId} (${today()})`);
  appendLog(root, `${verdict} ${ruling.slug} · a-${askId}${ruling.area ? ` · area ${ruling.area}` : ''}`);
  const out = { ruling: ruling.slug, verdict, typeDecision: null, typeLog: null, ruleRatification: null, ruleLog: null };
  if (verdict !== 'ratified' || !ruling.area) return out;
  if (ruling.supersededBy) {
    const skipped = { state: 'skipped', reason: `superseded by ${ruling.supersededBy}, whose own item asks about it` };
    return { ...out, typeLog: skipped, ...(ruling.rule ? { ruleLog: skipped } : {}) };
  }
  // The ruling it replaces, when its entry is in the same type's log, is replaced there too.
  const prior = ruling.supersedes ? splitList(ruling.supersedes).map((x) => rulings.find((d) => d.slug === x)).find((d) => d && d.typeLog && d.typeLog.type === ruling.area) : null;
  const supersedes = prior ? prior.typeLog.datetime : null;
  const text = `${ruling.ruling}\n\n(ratified: ${ruling.slug}, a-${askId})`;
  return { ...out, typeDecision: { type: ruling.area, text, supersedes }, ...(ruling.rule ? { ruleRatification: { rule: ruling.rule, text, ...(by ? { by } : {}) } } : {}) };
}

// What became of a ratified area ruling's entry in the type's decision log, recorded: a written one marks the ruling
// **Type log:** <type> · <datetime> (what a later ruling superseding it replaces); a failed one is a log line. Either
// way the ruling stays in the decisions.
export function recordTypeLog(root, slug, decision, result) {
  if (result.state === 'written') {
    markDecision(root, slug, `**Type log:** ${decision.type} · ${result.datetime || 'unknown'}`);
    appendLog(root, `${slug} written into the decision log of type ${decision.type}${decision.supersedes ? ` · supersedes ${decision.supersedes}` : ''}`);
  } else if (result.state === 'failed') {
    appendLog(root, `${slug} NOT written into the decision log of type ${decision.type} · ${result.reason}`);
  }
}

// What became of a ratified ruling's rule ratification in the rule's own log, recorded the same way: a written one
// marks the ruling **Rule log:** <rule> · <datetime>; a failed one is a log line.
export function recordRuleLog(root, slug, ratification, result) {
  if (result.state === 'written') {
    markDecision(root, slug, `**Rule log:** ${ratification.rule} · ${result.datetime || 'unknown'}`);
    appendLog(root, `${slug} ratified rule ${ratification.rule} in its own log · by ${result.by}`);
  } else if (result.state === 'failed') {
    appendLog(root, `${slug} did NOT ratify rule ${ratification.rule} in its own log · ${result.reason}`);
  }
}

// A ruling written into issues' Evidence, after what is there, with one log line each. The status is left
// alone: a ruling may settle the question and still leave work, and done keeps its own preconditions.
function appendRuling(root, issues, line, after = () => []) {
  for (const issue of issues) {
    const text = readText(issue.file);
    const current = (parseIssue(text, issue.file).sections.evidence || '').trim();
    writeAtomic(issue.file, setSection(text, 'Evidence', placeEvidence(current, 'note', noteText(line, current), '\n\n')));
  }
  appendLogLines(root, issues.flatMap((issue) => [`${issue.id} evidence · ${line}`, ...after(issue)]));
}

// The Applies to line of --applies-to and --until, or null when neither is given: the selectors whom the rule applies to,
// and its end, a date or an issue of the loop. --until ends a rule, so it needs --applies-to.
function scopeOf(root, flags) {
  if (flags['applies-to'] === undefined) {
    need(flags.until === undefined, '--until ends a rule with a scope: it needs --applies-to "<selectors>"', () => ({ flag: '--applies-to', value: '<selectors>' }));
    return null;
  }
  need(typeof flags['applies-to'] === 'string', '--applies-to names whom the rule applies to, as text', () => ({ flag: '--applies-to', value: '<selectors>' }));
  const groups = parseScope(flags['applies-to']);
  needKnownRepos(root, readLoop(jarlDir(root)), groups, fieldText(flags['applies-to']));
  need(flags.until === undefined || !isHistory(groups), '--until ends a rule; history is a one-off decision that binds nothing later, so it takes no end', () => ({ rename: '--until', to: '<no-flag-here>' }));
  const until = flags.until === undefined ? null : parseUntil(String(flags.until));
  if (until && until.issue) [{ id: until.issue }] = issuesFor(root, until.issue);
  for (const s of groups.flat().filter((x) => x.word === 'issue')) [{ id: s.value }] = issuesFor(root, s.value);
  return appliesToLine(groups, until);
}

// The owner's words as a row ends with them: after the separator, the last thing in the line.
const endOfRow = (shown) => shown && { text: shown, before: / · $/, after: /^$/ };
// The question and its options as the answer copies them, each where the ruling and the question file write it: the first line
// of the question after its label, the others indented, an option's label and effect on its line.
function copiedQuestion(ask) {
  const lines = ask.question.split('\n').map((text, k) => (k === 0
    ? { text, before: /^(?:\*\*Question:\*\* |- \*\*a-\d+\*\* \([a-z]+\) · (?:[^·\n]+ · )*)$/, after: /^$/ }
    : { text, before: /^ {2}$/, after: /^$/ }));
  const options = (ask.options || []).flatMap((o) => [
    { text: o.label, before: /^(?:- |- \*\*a-\d+\*\* option · )$/, after: /^(?:: | · )/ },
    { text: o.effect, before: /^(?:- .*: |- \*\*a-\d+\*\* option · .* · )$/, after: /^(?: \(chosen\))?$/ },
  ]);
  return [...lines, ...options];
}

// decide <slug> "<text>" --by <who> [--quote "<words>"] [--supersedes <slug>] [--settles <ids>]: the ruling, who ruled
// (--by, which the command line requires and refuses a call without; the library alone takes a call that names nobody,
// and records the coordinator for it. jarl for a choice the loop made under a mandate, owner for the owner's own, which needs his words in --quote,
// kept on one line as the ruling's last paragraph),
// the ruling in force it rests on (--under, for a ruling by anyone but the owner, kept as the text's last paragraph
// `Made under: <slug>`), the earlier ruling it replaces — marked **Superseded by:** in place, so a reader of the decisions, and decisions --live,
// see it is not in force — and the issues it settles. Nothing in the loop names the owner: the name `owner` is his, and a
// --by that reads as it is it (rulingAuthor). The owner's words reach the record from --quote alone: the ruling's text and
// every other flag are refused when they hold the marker in a spelling the check reads, and the row each settled issue gets names who ruled.
export function cmdDecide(root, slug, ruling, flags = {}) {
  if (slug && ruling === undefined && flags['applies-to'] !== undefined) return setScope(root, slug, flags);
  need(slug && ruling, `decide requires <slug> "<text>"`, () => [...(slug ? [] : [{ arg: 0, value: '<slug>' }]), ...(ruling ? [] : [{ arg: 1, value: '<text>' }])]);
  need(flags['applies-to'] !== undefined, `every ruling takes a scope with --applies-to: ${SCOPE_SHAPE}`, () => ({ flag: '--applies-to', value: '<selectors>' }));
  const by = flags.by === undefined ? 'coordinator' : rulingAuthor(flags.by);
  const byOwner = by === OWNER;
  need(flags.quote === undefined || typeof flags.quote === 'string', '--quote is the owner\'s own words, as text', () => ({ flag: '--quote', value: '<his-own-words>' }));
  const quote = flags.quote !== undefined ? fieldText(flags.quote) : null;
  need(flags.quote === undefined || quote, '--quote needs the owner\'s own words', () => ({ flag: '--quote', value: '<his-own-words>' }));
  need(!byOwner || quote, `a ruling by the owner carries his own words: give them with --quote "<his-own-words>"; a question he asked is not a ruling; a loop that names its owner otherwise records him as owner all the same, for the name owner is the rule`, () => ({ flag: '--quote', value: '<his-own-words>' }));
  needNoOwnersWords('the ruling', slug, ruling, { ...flags, quote: undefined });
  need(flags.quote === undefined || byOwner, '--quote is the owner\'s own words: it goes with --by owner', () => ({ rename: '--quote', to: '<no-flag-here>' }));
  if (quote) needNoOwnersWords('--quote', quote);
  need(flags.area === undefined || AREA_RE.test(String(flags.area)), `--area names the type of code the ruling reaches, as the repository's graph names it: one word of letters, digits and . _ - (got "${flags.area}")`, () => ({ flag: '--area', value: '<type>' }));
  need(flags.reach === undefined || flags.area !== undefined, '--reach counts the files of the --area type, so it needs --area', () => ({ flag: '--area', value: '<type>' }));
  need(flags.reach === undefined || /^\d+$/.test(String(flags.reach)), `--reach is how many files the area holds, a whole number (got "${flags.reach}")`, () => ({ flag: '--reach', value: '<number-of-files>' }));
  need(flags.rule === undefined || flags.area !== undefined, '--rule names the rule of the graph the ruling admits on the --area type, so it needs --area', () => ({ flag: '--area', value: '<type>' }));
  need(flags.rule === undefined || RULE_RE.test(String(flags.rule)), `--rule names a rule as the repository's graph names it: its id, segments of letters, digits and . _ - joined by / (got "${flags.rule}")`, () => ({ flag: '--rule', value: '<rule-id>' }));
  need(flags.under === undefined || typeof flags.under === 'string', '--under names the slug of a ruling, as text', () => ({ flag: '--under', value: '<slug>' }));
  need(flags.under === undefined || !byOwner, '--under names the ruling a ruling by the jarl or a coordinator rests on; a ruling by the owner rests on his own words', () => ({ rename: '--under', to: '<no-flag-here>' }));
  const under = flags.under !== undefined ? fieldText(flags.under) : null;
  if (under !== null) {
    // A ruling a later one supersedes, the one this call supersedes, an area ruling the owner rejected and a rule that has
    // ended (its date passed, or its issue closed) hold nothing up.
    const ended = new Set(loopRules(readLoop(jarlDir(root)), today()).filter((r) => r.ended).map((r) => r.slug));
    const inForce = loadDecisions(root).filter((d) => !d.supersededBy && !d.rejected && !ended.has(d.slug) && !(supersedesList(flags.supersedes) ?? []).includes(d.slug)).map((d) => d.slug);
    need(inForce.includes(under), `--under ${under ? `"${under}"` : 'needs a slug'} is not a ruling in force of this loop; the rulings in force: ${inForce.length ? inForce.join(', ') : '(none)'}`, () => ({ flag: '--under', value: hole('<a-ruling-in-force>') }));
  }
  const settles = flags.settles !== undefined ? issuesFor(root, flags.settles) : [];
  // A waiver of review is the owner's alone: a ruling of his, with his words, that names the issues it closes without one.
  need(flags['waives-review'] === undefined || byOwner, `--waives-review closes the named issues without a review, which only the owner rules: a ruling by ${by} waives nothing`, () => [{ flag: '--by', value: hole('<the-owner-himself>') }, { flag: '--quote', value: hole('<his-own-words>') }]);
  const waives = flags['waives-review'] !== undefined ? issuesFor(root, flags['waives-review']) : [];
  const appliesTo = scopeOf(root, flags);
  const area = flags.area !== undefined ? String(flags.area) : null;
  const reach = flags.reach !== undefined ? Number(flags.reach) : null;
  const rule = flags.rule !== undefined ? String(flags.rule) : null;
  const text = freeBlock(oneBreak(ruling).trim());
  appendDecision(root, slug, text, { by, quote, under, supersedes: flags.supersedes, area, reach, rule, settles: settles.map((i) => i.id), appliesTo, waives: waives.map((i) => i.id) });
  appendLog(root, `decided ${slug} · by ${by}${appliesTo ? ` · applies to ${appliesTo}` : ''}${flags.supersedes !== undefined ? ` · supersedes ${(supersedesList(flags.supersedes) ?? []).join(', ')}` : ''}${area ? ` · area ${area}${reach !== null ? ` (${reach} files)` : ''}${rule ? ` · rule ${rule}` : ''}` : ''}`);
  if (settles.length) {
    const shown = quote ? quoteShown(quote) : null;
    carryingOwnersWords([endOfRow(shown)], () => appendRuling(root, settles, `Ruling ${slug} (by ${by}): ${firstLine(oneBreak(ruling).trim(), `${DECISIONS_FILE}, ruling ${slug}`)}${shown ? ` · ${shown}` : ''}`));
  }
  // Each waived issue carries the waiver where the done gate reads it, followed by the tip of its branch, as a verdict is:
  // a new commit after it spends it.
  if (waives.length) {
    const shown = quoteShown(quote);
    carryingOwnersWords([endOfRow(shown)], () => appendRuling(root, waives, `Ruling ${slug} (by owner) waives the review: ${firstLine(oneBreak(ruling).trim(), `${DECISIONS_FILE}, ruling ${slug}`)} · ${shown}`, tipLinesOf(root, waives)));
  }
  return { slug, by, ...(waives.length ? { waives: waives.map((i) => i.id) } : {}), ...(quote ? { quote } : {}), ...(under ? { under } : {}), ...(appliesTo ? { appliesTo } : {}), supersedes: flags.supersedes === undefined ? null : (supersedesList(flags.supersedes) ?? []).join(', '), settles: settles.map((i) => i.id), ...(area ? { area, reach, ...(rule ? { rule } : {}) } : {}) };
}

// The flags of a new ruling, which a scope change does not take.
const NEW_RULING_FLAGS = ['quote', 'under', 'supersedes', 'settles', 'waives-review', 'area', 'reach', 'rule'];
// decide <slug> --applies-to "<selectors>" [--until <date-or-id>] --by <who>, with no text: the scope of a ruling in force is
// set or changed in place, under its own slug, its text and the owner's words untouched; the log keeps the scope it had, the
// one it has now and who changed it. The views read the new scope at once.
function setScope(root, slug, flags) {
  for (const f of NEW_RULING_FLAGS) need(flags[f] === undefined, `--${f} goes with a new ruling: decide ${slug} with no text changes only the scope of a ruling in force`, () => ({ rename: `--${f}`, to: '<no-flag-here>' }));
  const by = flags.by === undefined ? 'coordinator' : rulingAuthor(flags.by);
  const d = loadDecisions(root).find((x) => x.slug === slug);
  need(d, `no ruling ${slug} in ${DECISIONS_FILE} to give a scope — a new ruling takes its text: ${jarlLine('decide', slug, '<text>', '--applies-to', fieldText(flags['applies-to'] ?? ''), '--by', '<who>')}`, () => ({ arg: 1, value: '<text>' }));
  need(!d.supersededBy, `${slug} is superseded by ${d.supersededBy}: give the scope to the ruling in force`, () => ({ arg: 0, value: hole('<a-ruling-in-force>') }));
  const appliesTo = scopeOf(root, flags);
  need(appliesTo !== d.appliesTo, `${slug} already applies to ${appliesTo}`, () => ({ flag: '--applies-to', value: hole('<selectors>') }));
  setAppliesTo(root, slug, appliesTo);
  appendLog(root, `scope of ${slug} · applies to ${appliesTo} · was ${d.appliesTo ?? 'no scope'} · by ${by}`);
  return { slug, by, appliesTo, was: d.appliesTo };
}

// retract <slug> supersession "<why>" --by <who>: a supersession written by mistake is taken back. The ruling is in force
// again; the record keeps what was written and gains one line on the ruling, `Superseded by: (withdrawn) <by> (<date>) · by
// <who> · <why>`, and the log one that says who and why. The ruling that superseded it is not touched, but it does not count
// the ruling among those it supersedes any more.
export function cmdWithdrawSupersession(root, slug, why, flags = {}) {
  need(flags.by !== undefined, 'a supersession is withdrawn by someone: retract names who with --by', () => ({ flag: '--by', value: hole('<who>') }));
  const by = rulingAuthor(flags.by);
  need(fieldText(why ?? ''), 'retract of a supersession says why it is withdrawn', () => ({ arg: 2, value: hole('<why>') }));
  needNoOwnersWords('the reason', why);
  const old = loadDecisions(root).find((d) => d.slug === slug);
  need(old, `no ruling ${slug} in ${DECISIONS_FILE} — the rulings: ${jarlLine('decisions')}`, () => ({ arg: 0, value: hole('<a-ruling>') }));
  need(old.supersededBy, `${slug} is not superseded: there is no supersession of it to withdraw`, () => ({ arg: 0, value: hole('<a-ruling>') }));
  const reason = noSeparators(oneBreak(why).split('\n').map((l) => l.trim()).filter(Boolean).join(' ⏎ '));
  markDecision(root, slug, `**Superseded by:** ${WITHDRAWN}${old.supersededBy} (${today()}) · by ${by} · ${reason}`);
  appendLog(root, `withdrew the supersession of ${slug} by ${old.supersededBy} · by ${by} · ${reason}`);
  return { slug, supersededBy: old.supersededBy, by, why: reason };
}
export const renderWithdrawn = (o) => `supersession of ${o.slug} by ${o.supersededBy} withdrawn by ${o.by}: ${o.slug} is in force again`;

// Whether a question of the record asks about a ruling: a ratify item naming it, or the question the ruling `ask-<n>` was
// written from.
export function questionFor(root, slug) {
  const m = /^ask-(\d+)$/.exec(slug);
  return loadAsks(root).some((a) => a.ruling === slug || (m !== null && idKey(a.id) === idKey(m[1])));
}
// The unfinished issues whose What, Why or Acceptance name a ruling by its slug, as a whole word: the list a supersession
// reports on stderr, so the open issues that cite the ruling it replaces are rewritten. A slug that ends a sentence (a
// stop, a comma, a closing quote or bracket after it) names the ruling; a longer slug that starts with it, hyphenated or
// dotted, does not.
export function issuesNaming(root, slug) {
  const profile = loadProfile(root);
  const named = new RegExp(`(?<![A-Za-z0-9_-])(?<![A-Za-z0-9_]\\.)${slug.replace(/\./g, '\\.')}(?![A-Za-z0-9_]|-[A-Za-z0-9_]|\\.[A-Za-z0-9_])`);
  return loadIssues(root).filter((i) => profile.unfinished(i.status) && named.test([i.sections.what, i.sections.why, i.sections.acceptance].filter(Boolean).join('\n')));
}

// A type name as the repository's graph takes it for a log: one path segment.
export const AREA_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// A rule id as the graph names it: path segments of the same letters, none of them . or .., joined by /.
export const RULE_RE = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

// The loop has no hand-written handoff: everything a new session needs is in the loop's own files — the goal, the
// rulings, the issues with their leases and After, the asks, the log — and in the repositories they name. resume
// reads it all live, so nothing can be stale and nothing has to be written before a session ends (a session that
// gets cut leaves nothing half-said). Intent lives in the order of the priorities and After, and the reasons in the
// rulings and the issues' bodies. A handoff.md left in a loop is read as history only.
function handoffPath(root) { return join(jarlDir(root), 'handoff.md'); }

// How old a handoff file left in the loop is, against the clock and against the loop's last log line: stale when the loop
// moved on for more than HANDOFF_STALE_MS after it was written. Null when there is no handoff file.
export function handoffAge(root, lastActivity, now = Date.now()) {
  if (!existsSync(handoffPath(root))) return null;
  const text = readText(handoffPath(root));
  const at = new RegExp(`^\\*\\*At:\\*\\* (${STAMP_SRC})`, 'm').exec(text)?.[1] || null;
  const atMs = parseStamp(at);
  if (atMs === null) return { at: null, ageMs: null, staleByMs: null, stale: false };
  const last = parseStamp(lastActivity);
  const staleByMs = last !== null && last - atMs > HANDOFF_STALE_MS ? last - atMs : 0;
  return { at, ageMs: now - atMs, staleByMs, stale: staleByMs > 0 };
}

// ---- the ratification batch: area rulings the owner admits when the loop closes ---------------------------

// At most this many area rulings wait for the owner's word at once; the rest wait for the next close.
export const RATIFY_BATCH = 10;
// A ruling's first sentence, as the batch quotes it.
function firstSentence(text) {
  const line = String(text).split('\n').map((l) => l.trim()).find(Boolean) || '';
  const s = /^.+?[.!?](?=\s|$)/.exec(line)?.[0] || line;
  return s.length > 200 ? `${s.slice(0, 199)}…` : s;
}

// The batch: every open ratify item that asks about an area ruling, and new ones filed for the area rulings in force
// that no item has asked about yet — the widest reach first (a ruling with no count last, then oldest first) — up to
// RATIFY_BATCH open in all. A ruling already ratified or rejected is never asked again. Nothing here blocks anything.
export function ratificationBatch(root) {
  const asks = loadAsks(root).filter((a) => a.kind === 'ratify' && a.ruling);
  const asked = new Set(asks.map((a) => a.ruling));
  const pending = asks.filter((a) => a.state === 'open');
  const rulings = loadDecisions(root);
  const candidates = rulings
    .filter((d) => d.area && !d.supersededBy && !d.ratified && !d.rejected && !asked.has(d.slug))
    .map((d, n) => ({ d, n }))
    .sort((a, b) => (b.d.reach ?? -1) - (a.d.reach ?? -1) || a.n - b.n)
    .map((x) => x.d);
  const room = Math.max(0, RATIFY_BATCH - pending.length);
  const filed = candidates.slice(0, room).map((d) => {
    const reach = d.reach !== null ? `${d.reach} file${d.reach === 1 ? '' : 's'}` : 'files not counted';
    // A rule's ratification admits it, as it stands now, on every type the graph has it reach — Yggdrasil reads them,
    // not Jarl — so the question says so: a yes about one area must not pass for consent to less than it gives.
    const scope = d.rule ? `, and to ratify rule ${d.rule} as it stands now on every type the graph has it reach (not only ${d.area})` : '';
    return cmdAsk(root, `area ${d.area}${d.rule ? ` · rule ${d.rule}` : ''} · ${reach} · ${d.slug}: "${firstSentence(d.ruling)}" — yes (tak) to admit it into the type's decisions${scope}, reject (nie) to leave it a ruling of this loop`, { kind: 'ratify', ruling: d.slug }).id;
  });
  const bySlug = new Map(rulings.map((d) => [d.slug, d]));
  const items = loadAsks(root).filter((a) => a.kind === 'ratify' && a.ruling && a.state === 'open').map((a) => {
    const d = bySlug.get(a.ruling);
    return { ask: `a-${a.id}`, ruling: a.ruling, area: d?.area ?? null, reach: d?.reach ?? null, rule: d?.rule ?? null, question: a.question };
  });
  return { items, filed: filed.map((id) => `a-${id}`), waiting: candidates.length - filed.length };
}

// The ways a rule of the loop goes on when the loop closes, offered for each one: the options of its promotion item.
export const PROMOTION_OPTIONS = Object.freeze([
  { label: 'carry', effect: 'carried into the next loop, written there again with decide --applies-to' },
  { label: 'instructions', effect: "written into the repository's agent instructions" },
  { label: 'law', effect: "written into Yggdrasil's law, for a rule about code: as an area ruling, decide --area, which the owner ratifies at close" },
  { label: 'drop', effect: 'dropped with the loop' },
]);
// The promotion offer: every open question offering a rule of the loop for promotion, and new ones filed, on the owner, for
// each rule of the loop in force (its own, not Jarl's) that no question has offered yet. An area ruling is not offered while
// its ratification is how it goes on; one the owner rejected stays a rule of this loop, and is. Nothing here blocks anything.
export function promotionBatch(root) {
  const loop = readLoop(jarlDir(root));
  const offered = new Set(loop.asks.filter((a) => a.kind === 'rule' && a.ruling).map((a) => a.ruling));
  const areas = new Set(loop.decisions.filter((d) => d.area && !d.rejected).map((d) => d.slug));
  const rules = loopRules(loop, today()).filter((r) => !r.ended && !r.unread && !offered.has(r.slug) && !areas.has(r.slug));
  const filed = rules.map((r) => cmdAsk(root, `rule ${r.slug} · ${r.scope}: "${firstSentence(r.text)}" — what becomes of it when the loop closes`, { kind: 'rule', ruling: r.slug, to: OWNER, option: PROMOTION_OPTIONS.map((o) => `${o.label}: ${o.effect}`) }).id);
  const items = loadAsks(root).filter((a) => a.kind === 'rule' && a.ruling && a.state === 'open').map((a) => ({ ask: `a-${a.id}`, ruling: a.ruling, question: a.question }));
  return { items, filed: filed.map((id) => `a-${id}`) };
}

// decisions [--live] [--as <role>]: the rulings, oldest first, each with who ruled and what superseded it; --live leaves out
// the superseded ones — what a session reads at boot as the rulings in force; --as keeps the rulings that are rules reaching
// that role.
// A ruling with a scope carries it (appliesTo, the line as written) and, once it has ended, why (ended); --live
// leaves out an ended rule too.
export function cmdDecisions(root, flags = {}) {
  const loop = readLoop(jarlDir(root));
  const ends = new Map(loopRules(loop, today()).map((r) => [r.slug, r]));
  const ended = new Set([...ends.values()].filter((r) => r.ended).map((r) => r.slug));
  const all = loop.decisions.map((d) => {
    const r = ends.get(d.slug);
    return withUnder(loop.decisions, r && !d.supersededBy && (r.ended || r.unread) ? { ...d, ...(r.ended ? { ended: r.ended } : {}), ...(r.unread ? { unread: r.unread } : {}) } : d, ended);
  });
  const live = flags.live ? all.filter((d) => !d.supersededBy && !d.ended) : all;
  if (flags.as === undefined) return live;
  const role = needRuleRole(flags.as);
  return live.filter((d) => ruleReachesRole(ends.get(d.slug) ?? { groups: null }, role));
}
// The rulings in force, as decisions --live counts them, and the one-off decisions (history), whose Settles names an issue
// the loop holds that is neither done nor dropped (in a status that settles none of the issues waiting on it), each with
// those issues and their status: work that was ruled and is not yet carried out.
export function unsettledRulings(loop) {
  const ended = new Set(loopRules(loop, today()).filter((r) => r.ended && !isHistory(r.groups)).map((r) => r.slug));
  const out = [];
  for (const d of loop.decisions) {
    if (d.supersededBy || ended.has(d.slug) || !d.settles.length) continue;
    const open = loop.issues.filter((i) => i.id !== null && d.settles.some((s) => idKey(s) === idKey(i.id)) && !loop.profile.is(i.status, 'settles-dependents'));
    if (open.length) out.push({ slug: d.slug, issues: open.map((i) => ({ id: i.id, status: i.status })) });
  }
  return out;
}
export const unsettledText = (u) => `settles ${u.issues.map((i) => `${i.id} (${i.status})`).join(', ')}`;
// decide: what was ruled, and what the ruling did to the others.
export function renderDecide(out) {
  if (out.was !== undefined) return `scope of ${out.slug} set by ${out.by}: applies to ${out.appliesTo} (was ${out.was ?? 'no scope'})`;
  const area = out.area ? ` · area ${out.area}${out.reach !== null ? ` (${out.reach} file${out.reach === 1 ? '' : 's'})` : ''}${out.rule ? ` · rule ${out.rule}` : ''} · put to ratification at close` : '';
  return `decided ${out.slug} · by ${out.by}${out.appliesTo ? ` · applies to ${out.appliesTo}` : ''}${out.under ? ` · under ${out.under}` : ''}${out.supersedes ? ` · supersedes ${out.supersedes}` : ''}${out.settles.length ? ` · written into ${out.settles.join(', ')}` : ''}${area}`;
}
// decisions: one line per ruling, its first line cut at 160 characters; an answered question's ruling is its answer, then
// its question, each cut at 160 characters.
export function renderDecisions(rows) {
  if (!rows.length) return '(no rulings)';
  return rows.map((d) => {
    const area = d.area ? ` · area ${d.area}${d.rule ? ` · rule ${d.rule}` : ''}${d.ratified ? ' ratified' : d.rejected ? ' rejected' : ''}` : '';
    const quoted = d.quote ? ` · ${quoteShown(d.quote.split('\n')[0].slice(0, 160))}` : '';
    const answered = answeredLines(d);
    const shown = answered ? `${answered.answer.slice(0, 160)} · ${answered.question.slice(0, 160)}` : (d.ruling.split('\n').find((l) => l.trim()) || '').slice(0, 160);
    const scope = d.appliesTo ? ` · applies to ${d.appliesTo}${d.ended && d.appliesTo !== 'history' ? ` · ENDED: ${d.ended}` : ''}${d.unread ? ` · reaches no one: ${d.unread}` : ''}` : '';
    return `${d.date} · ${d.slug}${d.by ? ` · by ${d.by}` : ''}${d.under ? ` · ${underText(d)}` : ''}${scope}${area}${d.supersededBy ? ` · SUPERSEDED by ${d.supersededBy}` : ''}${d.supersedes ? ` · supersedes ${d.supersedes}` : ''} — ${shown}${quoted}`;
  }).join('\n');
}

// Used by the other modules of the library, and not part of what jarl-lib.mjs exports.
export { handoffPath };

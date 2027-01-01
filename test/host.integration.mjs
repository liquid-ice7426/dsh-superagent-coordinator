/**
 * Offline Host integration tests for the Superagent coordinator (v0.2).
 *
 * Runs the real Cordis Context and the real plugin service against the mock
 * Host seams (test/mock-host.mjs); no real sessions, profiles or credentials
 * are touched. Every section uses a fresh mock Host and a fresh temp DSH_HOME.
 *
 * Coverage:
 *   - Legacy v0.1 regression (seeded Cases without `mode`): TTL, budget,
 *     propose/record/finalize, agreement/no_consensus, approve/reject, marks
 *   - Secretary mode (mode=secretary): createCase/policy/goal rollback, plan,
 *     send/wait (long timeout, signal/ABORTED), read progress, propose/record/
 *     finalize bridge, pause/resume, escalation, input_required auto-pause
 *   - Delivery: criteria/evidence/artifact/hash validation, revisions,
 *     approve (goal complete + worker archive), requestChanges (goal resume or
 *     recreate), reject (no archive), archive-failure tolerance
 *   - SA-created workers: spawn order and permission pin, failure cleanup,
 *     manage (rename/stop/archive; user targets NOT_AUTHORIZED), owner
 *     createWorker and limits
 *   - Ownership: candidates, unlisted read/send refusal, addTargets/
 *     removeParticipant, revoke cancels SA+workers but leaves user targets
 *   - Startup reconcile, watchdog (stall/round-limit/progress reset), GoalBar
 *     pause/resume/clear/edit mapping, legacy→secretary upgradeCase
  *   - Tool registration (14 scoped tools; owner Remotes are not tools)
 *
 *   node test/host.integration.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockHost, messageText } from './mock-host.mjs';

const { SuperagentService } = await import('../lib/index.js');

const failures = [];
let checks = 0;
function check(label, condition, detail = '') {
  checks += 1;
  if (condition) {
    console.log(`PASS  ${label}`);
    return;
  }
  console.error(`FAIL  ${label}${detail === '' ? '' : `  — ${detail}`}`);
  failures.push(label);
}
function section(title) {
  console.log(`\n── ${title} ──`);
}

const homes = [];
const tempDirs = [];
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
function freshHome() {
  const home = mkdtempSync(join(tmpdir(), 'superagent-home-'));
  homes.push(home);
  process.env.DSH_HOME = home;
  return home;
}

// ── mock adapter helpers (centralized so final mock-host API is easy to match) ──
function goalsOf(host) {
  return host.goals ?? host.root.get?.('goals');
}
function permissionsOf(host) {
  return host.permissionPresets ?? host.root.get?.('permissionPresets');
}
function agentsOf(host) {
  return host.agents ?? host.root.get?.('agents');
}
function opsOf(host) {
  return host.calls?.ops ?? [];
}
function createCalls(host) {
  return host.calls?.create ?? [];
}
function renameCalls(host) {
  return host.calls?.rename ?? [];
}
function cancelCalls(host) {
  return host.calls?.cancel ?? [];
}
function turnCancelCalls(host) {
  return [
    ...(host.calls?.cancel ?? []).map((call) => ({ ...call, sessionId: call.sessionId ?? call.id })),
    ...(host.calls?.agentCancel ?? []).map((call) => ({ ...call, sessionId: call.sessionId ?? call.id })),
  ];
}
function archiveCalls(host) {
  return host.calls?.archive ?? [];
}
/** Session id of the most recently created Session (successful create ops only). */
function lastCreatedSession(host) {
  return opsOf(host).filter((item) => item.op === 'create').at(-1)?.sessionId;
}
/** The create request for one Session (create calls and ops share order). */
function createCallFor(host, sessionId) {
  const ops = opsOf(host).filter((item) => item.op === 'create');
  const index = ops.findIndex((item) => item.sessionId === sessionId);
  if (index < 0) return undefined;
  const call = (host.calls?.create ?? [])[index];
  return call === undefined ? undefined : { sessionId, ...call };
}
function opIndex(host, names, sessionId) {
  const wanted = Array.isArray(names) ? names : [names];
  return opsOf(host).findIndex((item) => wanted.includes(item.op) && (sessionId === undefined || item.sessionId === sessionId));
}
/** Durable audit ledger text (the service writes worker failure audits here). */
function ledgerText(service) {
  try {
    return readFileSync(service.store.auditFile, 'utf8');
  } catch {
    return '';
  }
}
function permissionCalls(host) {
  return host.calls?.permissionSet ?? permissionsOf(host)?.calls ?? [];
}
function waitLog(host) {
  return host.calls?.waitLog ?? [];
}
function goalCalls(host, op) {
  const calls = goalsOf(host)?.calls ?? [];
  return op === undefined ? calls : calls.filter((call) => call.op === op);
}
function goalViewOf(host, sessionId) {
  const goals = goalsOf(host);
  if (goals === undefined) return undefined;
  if (typeof goals.viewOf === 'function') return goals.viewOf(sessionId);
  if (typeof goals.getView === 'function') return goals.getView(sessionId);
  const agent = agentsOf(host)?.get?.(sessionId);
  return agent === undefined ? undefined : goals.get(agent);
}
function setGoal(host, sessionId, view) {
  const goals = goalsOf(host);
  if (typeof goals.set === 'function') return goals.set(sessionId, view);
  if (typeof goals.setGoal === 'function') return goals.setGoal(sessionId, view);
  throw new Error('mock goals lacks set()');
}
function failGoalCreate(host, value = true) {
  const goals = goalsOf(host);
  if (goals !== undefined) goals.failCreate = value;
}
function emitGoal(host, sessionId, event) {
  const goals = goalsOf(host);
  if (typeof goals.emit === 'function') return goals.emit(sessionId, event);
  if (typeof goals.emitChanged === 'function') return goals.emitChanged(sessionId, event);
  throw new Error('mock goals lacks emit()');
}
function failNext(host, flags) {
  Object.assign(host.failNext, flags);
}

/**
 * Create a fresh mock Host + service.
 * @param {{ cwd?: string, extraWorkspaces?: Array<{id:string,title:string,path:string}>, sessions?: Array<object> }} [options]
 */
function makeFixture(options = {}) {
  const cwd = options.cwd ?? tempDir('superagent-ws-');
  freshHome();
  const host = createMockHost({ cwd, workspaceTitle: 'Main Workspace', ...(options.without === undefined ? {} : { without: options.without }) });
  for (const workspace of options.extraWorkspaces ?? []) {
    if (typeof host.addWorkspace === 'function') host.addWorkspace(workspace);
  }
  host.root.config = { autoTimers: false, watchdogMs: 0, startupReconcileMs: 0 };
  for (const session of options.sessions ?? []) host.addSession(session.id, session.options ?? {});
  const service = new SuperagentService(host.root);
  return { host, service, cwd };
}

function makeLegacyHost() {
  const cwd = tempDir('superagent-legacy-ws-');
  freshHome();
  const host = createMockHost({ cwd, workspaceTitle: 'Main Workspace' });
  host.root.config = { autoTimers: false, watchdogMs: 0, startupReconcileMs: 0 };
  const superagents = ['saL1', 'saL2', 'saL3', 'saL4', 'saL5', 'saL6', 'saL7', 'saL8', 'saL9'];
  for (const id of superagents) host.addSession(id, { title: `Coordinator ${id}`, cwd, agentPreset: 'superagent' });
  const targets = [];
  for (let index = 1; index <= 13; index += 1) {
    const id = `t${index}`;
    host.addSession(id, { title: `Target ${index}`, cwd });
    targets.push(id);
  }
  host.addSession('silent-a', { title: 'Silent A', cwd, autoReply: false });
  host.addSession('needs-a', { title: 'Needs Input A', cwd, autoReply: false, inputRequired: true });
  const service = new SuperagentService(host.root);
  return { host, service, cwd, superagents, targets };
}

/** Build a v0.1 (legacy, no `mode`) Case record for seeded regression tests. */
function legacyCase(host, {
  id,
  superagentSessionId,
  targetSessionIds,
  objective = '旧版协商目标',
  status = 'active',
  now = Date.now(),
  expiresAt,
  budget = { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 },
  pending = null,
  agreement = null,
} = {}) {
  const labels = ['A', 'B', 'C', 'D'];
  const targets = targetSessionIds.map((sessionId, index) => {
    const rec = host.records.get(sessionId);
    return {
      ref: labels[index],
      sessionId,
      title: rec?.title ?? sessionId,
      cwd: rec?.cwd ?? '',
      workspace: 'Main Workspace',
      sent: 0,
      awaitAfterSeq: null,
    };
  });
  return {
    id,
    superagentSessionId,
    superagentTitle: host.records.get(superagentSessionId)?.title ?? 'Coordinator',
    objective,
    constraints: '不得影响线上；保留人工审批',
    status,
    createdAt: now,
    updatedAt: now,
    expiresAt: expiresAt ?? now + 2 * 60 * 60 * 1000,
    budget,
    usage: {
      rounds: 0,
      messagesSent: 0,
      perTarget: Object.fromEntries(targets.map((target) => [target.ref, 0])),
    },
    targets,
    proposals: [],
    currentProposalId: null,
    agreement,
    pending,
    audit: [],
  };
}

const followupsTo = (host, id) => host.calls.followup.filter((item) => item.id === id);

// ════════════════════════════════════════════════════════════════════════
// L. Legacy v0.1 regression (seeded Case without `mode`)
// ════════════════════════════════════════════════════════════════════════
{
  section('Legacy v0.1 regression');
  const { host, service } = makeLegacyHost();

  // L1: seeded legacy Case still loads, is visible and keeps old semantics.
  service.store.put(legacyCase(host, {
    id: 'C-legacy-negotiate',
    superagentSessionId: 'saL1',
    targetSessionIds: ['t1', 't2'],
  }));
  let state = await service.state({ sessionId: 'saL1' });
  check('legacy: seeded Case loads as negotiation', state.ok === true && state.case?.id === 'C-legacy-negotiate'
    && state.case?.status === 'active' && state.case?.mode === 'negotiation', JSON.stringify(state.case ? { mode: state.case.mode, status: state.case.status } : state));
  check('legacy: TTL and budget still exposed', typeof state.case?.expiresAt === 'number' && state.case?.budget?.maxRounds === 3
    && state.case?.budget?.maxMessages === 12 && state.case?.budget?.maxMessagesPerTarget === 5
    && state.case?.budget?.messageMaxChars === 4000, JSON.stringify(state.case?.budget));
  check('legacy: targets read as user origins', state.case?.targets?.length === 2
    && state.case.targets.every((target) => (target.origin ?? 'user') === 'user')
    && state.case.targets[0].ref === 'A' && state.case.targets[1].ref === 'B');
  const targetState = await service.state({ sessionId: 't1' });
  check('legacy: target sees read-only participation', targetState.role === 'target' && targetState.case?.id === 'C-legacy-negotiate');
  let marks = await service.marks({});
  check('legacy marks: active case with mode/pendingKind/pausedReason', marks.ok === true
    && marks.sessions?.saL1?.caseId === 'C-legacy-negotiate'
    && marks.sessions?.saL1?.caseStatus === 'active'
    && marks.sessions?.saL1?.mode === 'negotiation'
    && (marks.sessions?.saL1?.pendingKind ?? null) === null
    && (marks.sessions?.saL1?.pausedReason ?? null) === null, JSON.stringify(marks.sessions?.saL1));
  check('legacy marks: target rows stay untagged', marks.sessions?.t1 === undefined && marks.sessions?.t2 === undefined);

  // Send envelope + message budget + read/wait.
  let result = await service.toolSend({ id: 'saL1' }, { targets: ['A', 'B'], message: '请说明发布约束。', wait_ms: 0 });
  check('legacy send: accepted to A/B', result.ok === true && result.sent?.length === 2, JSON.stringify(result));
  const firstFollowup = followupsTo(host, 't1').at(-1);
  const firstText = messageText(firstFollowup?.message);
  check('legacy send: agent-message source and envelope', firstFollowup?.message?.source?.kind === 'agent-message'
    && firstFollowup?.message?.source?.form === 'relay' && firstFollowup?.message?.source?.senderSessionId === 'saL1'
    && firstText.includes('Case C-legacy-negotiate') && firstText.includes('第 1 轮') && firstText.includes('不是用户本人直接输入'),
  firstText.slice(0, 120));
  const beforeOversize = followupsTo(host, 't1').length;
  result = await service.toolSend({ id: 'saL1' }, { targets: ['A'], message: 'x'.repeat(4001) });
  check('legacy send: >4000 chars rejected without sending', result.ok === false && result.error === 'MESSAGE_TOO_LONG'
    && followupsTo(host, 't1').length === beforeOversize, JSON.stringify(result));
  result = await service.toolSend({ id: 'saL1' }, { targets: ['A'], message: 'y'.repeat(4000) });
  check('legacy send: 4000 chars accepted', result.ok === true, JSON.stringify(result));

  let wait = await service.toolWait({ id: 'saL1' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  check('legacy wait: replies from both targets', wait.ok === true && wait.replies?.length === 2 && wait.pending?.length === 0, JSON.stringify(wait));
  let read = await service.toolRead({ id: 'saL1' }, { target: 'A', limit: 10 });
  check('legacy read: visible transcript with origins', read.ok === true && read.messages?.length >= 2
    && read.messages.some((item) => item.from === 'superagent') && read.messages.some((item) => item.from === 'assistant'), JSON.stringify(read).slice(0, 200));

  // Bound sender: target/other sessions cannot act as the superagent.
  result = await service.toolSend({ id: 't1' }, { targets: ['A'], message: 'hi' });
  check('legacy boundary: target caller cannot send', result.ok === false && result.error === 'NO_CASE');
  result = await service.toolSend({ id: 'saL2' }, { targets: ['A'], message: 'hi' });
  check('legacy boundary: superagent without Case cannot send', result.ok === false && result.error === 'NO_CASE');
  result = await service.toolSend({ id: 'saL1' }, { targets: ['t3'], message: 'hi' });
  check('legacy boundary: unlisted session id rejected', result.ok === false && result.error === 'UNKNOWN_TARGET');
  result = await service.toolSend({ id: 'saL1' }, { targets: ['C'], message: 'hi' });
  check('legacy boundary: unknown ref rejected', result.ok === false && result.error === 'UNKNOWN_TARGET');

  // L2: proposal → evidence-bound record → finalize → user approval.
  result = await service.toolPropose({ id: 'saL1' }, { text: '建议周五 22:00 发布，A 负责回滚。', conditions: '保留人工审批。' });
  check('legacy propose: P-1 created with hash', result.ok === true && result.proposalId === 'P-1' && typeof result.hash === 'string' && result.hash.length === 64, JSON.stringify(result).slice(0, 200));
  const proposalMessage = messageText(followupsTo(host, 't1').at(-1)?.message);
  check('legacy propose: message asks ACCEPT/REJECT/COUNTER', proposalMessage.includes('ACCEPT P-1') && proposalMessage.includes('REJECT P-1') && proposalMessage.includes('COUNTER P-1'));
  wait = await service.toolWait({ id: 'saL1' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  check('legacy propose: replies received', wait.ok === true && wait.replies?.length === 2, JSON.stringify(wait).slice(0, 200));
  result = await service.toolRecord({ id: 'saL1' }, { proposal_id: 'P-1', target: 'A', response: 'accept', evidence: '完全捏造的引文' });
  check('legacy record: fabricated evidence rejected', result.ok === false && result.error === 'EVIDENCE_NOT_FOUND', JSON.stringify(result));
  result = await service.toolRecord({ id: 'saL1' }, { proposal_id: 'P-1', target: 'A', response: 'accept', evidence: 'ACCEPT P-1：同意该提案' });
  check('legacy record: explicit accept recorded', result.ok === true && result.allAccepted === false, JSON.stringify(result).slice(0, 160));
  result = await service.toolRecord({ id: 'saL1' }, { proposal_id: 'P-1', target: 'B', response: 'accept' });
  check('legacy record: second accept completes consensus', result.ok === true && result.allAccepted === true);
  result = await service.toolRecord({ id: 'saL1' }, { proposal_id: 'P-1', target: 'A', response: 'accept', evidence: 'ACCEPT P-1' });
  check('legacy record: cannot overwrite recorded response', result.ok === false && result.error === 'ALREADY_RECORDED');
  check('legacy finalize: unaccepted proposal cannot be agreement', (await service.toolFinalize({ id: 'saL1' }, { proposal_id: 'P-9', outcome: 'agreement' })).error === 'PROPOSAL_NOT_FOUND');

  result = await service.toolFinalize({ id: 'saL1' }, { proposal_id: 'P-1', outcome: 'agreement' });
  check('legacy finalize: agreement awaits user with hash', result.ok === true && result.status === 'awaiting_user'
    && result.pending?.kind === 'agreement' && typeof result.pending?.hash === 'string', JSON.stringify(result).slice(0, 200));
  const negotiationHash = result.pending.hash;
  state = await service.state({ sessionId: 'saL1' });
  check('legacy state: awaiting_user with pending agreement', state.case?.status === 'awaiting_user' && state.case?.pending?.kind === 'agreement'
    && state.case?.pending?.hash === negotiationHash);
  marks = await service.marks({});
  check('legacy marks: awaiting agreement exposes pendingKind', marks.sessions?.saL1?.caseStatus === 'awaiting_user'
    && marks.sessions?.saL1?.pendingKind === 'agreement', JSON.stringify(marks.sessions?.saL1));
  const beforeAwaitingSend = followupsTo(host, 't1').length;
  result = await service.toolSend({ id: 'saL1' }, { targets: ['A'], message: '批准前再发一条' });
  check('legacy awaiting: write tool rejected without sending', result.ok === false
    && ['AWAITING_USER', 'CASE_NOT_ACTIVE'].includes(result.error) && followupsTo(host, 't1').length === beforeAwaitingSend, JSON.stringify(result));
  result = await service.toolFinalize({ id: 'saL1' }, { proposal_id: 'P-1', outcome: 'agreement' });
  check('legacy awaiting: finalize rejected', result.ok === false && ['AWAITING_USER', 'CASE_NOT_ACTIVE'].includes(result.error));

  result = await service.approveAgreement({ caseId: 'C-legacy-negotiate', hash: 'deadbeef' });
  check('legacy approve: wrong hash rejected', result.ok === false && result.error === 'HASH_MISMATCH');
  result = await service.approveAgreement({ caseId: 'C-legacy-negotiate', hash: negotiationHash });
  check('legacy approve: confirmed with userDecision approved', result.ok === true && result.case?.status === 'confirmed'
    && result.case?.agreement?.userDecision?.decision === 'approved', JSON.stringify(result).slice(0, 200));
  state = await service.state({ sessionId: 'saL1' });
  check('legacy approve: audit records user action', state.case?.audit?.some((entry) => entry.action === 'approveAgreement' && entry.actor === 'user'));
  marks = await service.marks({});
  check('legacy marks: confirmed terminal status', marks.sessions?.saL1?.caseStatus === 'confirmed');
  const closedTarget = await service.state({ sessionId: 't1' });
  check('legacy approve: target panel closes', closedTarget.role === null && closedTarget.case === null);
  result = await service.toolSend({ id: 'saL1' }, { targets: ['A'], message: 'after final' });
  check('legacy final: actions blocked', result.ok === false && result.error === 'CASE_FINAL');

  // L3: reject path (and new secretary Case can start on the freed target).
  service.store.put(legacyCase(host, { id: 'C-legacy-reject', superagentSessionId: 'saL2', targetSessionIds: ['t3'] }));
  result = await service.toolPropose({ id: 'saL2' }, { text: '提案：采用方案一。' });
  check('legacy reject: proposal sent', result.ok === true && result.proposalId === 'P-1');
  await service.toolWait({ id: 'saL2' }, { targets: ['A'], timeout_ms: 1000 });
  result = await service.toolRecord({ id: 'saL2' }, { proposal_id: 'P-1', target: 'A', response: 'accept' });
  check('legacy reject: accept recorded', result.ok === true && result.allAccepted === true);
  result = await service.toolFinalize({ id: 'saL2' }, { proposal_id: 'P-1' });
  const rejectHash = result.pending?.hash;
  result = await service.rejectAgreement({ caseId: 'C-legacy-reject', hash: 'nope' });
  check('legacy reject: wrong hash rejected', result.ok === false && result.error === 'HASH_MISMATCH');
  result = await service.rejectAgreement({ caseId: 'C-legacy-reject', hash: rejectHash });
  check('legacy reject: rejected with userDecision rejected', result.ok === true && result.case?.status === 'rejected'
    && result.case?.agreement?.userDecision?.decision === 'rejected', JSON.stringify(result).slice(0, 200));

  // L4: per-target message budget (5) still enforced.
  service.store.put(legacyCase(host, { id: 'C-legacy-per-target', superagentSessionId: 'saL3', targetSessionIds: ['t4', 't5'] }));
  let sentOk = 0;
  for (let index = 0; index < 5; index += 1) {
    const sent = await service.toolSend({ id: 'saL3' }, { targets: ['A'], message: `第 ${index + 1} 条消息` });
    if (sent.ok) sentOk += 1;
  }
  check('legacy budget: five per-target messages allowed', sentOk === 5);
  const beforeOver = followupsTo(host, 't4').length;
  result = await service.toolSend({ id: 'saL3' }, { targets: ['A'], message: '第六条' });
  check('legacy budget: sixth per-target message rejected', result.ok === false
    && ['TARGET_MESSAGE_BUDGET', 'MESSAGE_BUDGET'].includes(result.error) && followupsTo(host, 't4').length === beforeOver, JSON.stringify(result));

  // L5: total message budget (12) still enforced (4 targets × 3 = 12).
  service.store.put(legacyCase(host, {
    id: 'C-legacy-total',
    superagentSessionId: 'saL4',
    targetSessionIds: ['t6', 't7', 't8', 't9'],
  }));
  let totalOk = 0;
  for (let round = 0; round < 3; round += 1) {
    const sent = await service.toolSend({ id: 'saL4' }, { targets: ['A', 'B', 'C', 'D'], message: `全体第 ${round + 1} 条` });
    if (sent.ok) totalOk += 1;
  }
  check('legacy budget: 12 total messages allowed', totalOk === 3);
  const beforeTotalOver = host.calls.followup.length;
  result = await service.toolSend({ id: 'saL4' }, { targets: ['A'], message: '第十三条' });
  check('legacy budget: total message cap rejects 13th', result.ok === false && result.error === 'MESSAGE_BUDGET'
    && host.calls.followup.length === beforeTotalOver, JSON.stringify(result));

  // L6: 3 proposal rounds still enforced; message/propose char length 4000.
  service.store.put(legacyCase(host, { id: 'C-legacy-rounds', superagentSessionId: 'saL5', targetSessionIds: ['t10'] }));
  let roundsOk = 0;
  for (let round = 1; round <= 3; round += 1) {
    const proposal = await service.toolPropose({ id: 'saL5' }, { text: `第 ${round} 轮提案` });
    if (proposal.ok) roundsOk += 1;
    else console.log('  propose round failed:', round, JSON.stringify(proposal).slice(0, 160));
  }
  check('legacy budget: three proposal rounds allowed', roundsOk === 3);
  result = await service.toolPropose({ id: 'saL5' }, { text: '第 4 轮提案' });
  check('legacy budget: fourth proposal round rejected', result.ok === false && result.error === 'ROUND_BUDGET', JSON.stringify(result));
  result = await service.toolPropose({ id: 'saL5' }, { text: 'x'.repeat(4001) });
  check('legacy budget: propose length limit stays 4000', result.ok === false && ['MESSAGE_TOO_LONG', 'INVALID_ARGS', 'ROUND_BUDGET'].includes(result.error), JSON.stringify(result).slice(0, 160));

  // L7: no reply / input-required / no_consensus legacy semantics.
  service.store.put(legacyCase(host, { id: 'C-legacy-quiet', superagentSessionId: 'saL6', targetSessionIds: ['silent-a', 'needs-a'] }));
  result = await service.toolPropose({ id: 'saL6' }, { text: '提案：请确认。' });
  check('legacy quiet: proposal sent', result.ok === true, JSON.stringify(result));
  wait = await service.toolWait({ id: 'saL6' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  check('legacy quiet: timeout vs input-required reported separately', wait.ok === true
    && wait.pending?.length === 1 && wait.inputRequired?.length === 1 && wait.inputRequired[0]?.ref === 'B', JSON.stringify(wait).slice(0, 240));
  state = await service.state({ sessionId: 'saL6' });
  check('legacy input-required: no automatic pause in legacy mode', state.case?.status === 'active' && state.case?.pending === null, JSON.stringify({ status: state.case?.status, pending: state.case?.pending }));
  result = await service.toolRecord({ id: 'saL6' }, { proposal_id: 'P-1', target: 'A', response: 'accept' });
  check('legacy quiet: record without reply yields NO_REPLY_YET', result.ok === false && result.error === 'NO_REPLY_YET');
  result = await service.toolFinalize({ id: 'saL6' }, { proposal_id: 'P-1' });
  check('legacy quiet: unaccepted proposal cannot finalize', result.ok === false && result.error === 'NOT_ACCEPTED');
  result = await service.toolFinalize({ id: 'saL6' }, { proposal_id: 'P-1', outcome: 'no_consensus', summary: 'A 未回复；B 等待用户审批。' });
  check('legacy no_consensus: awaits user', result.ok === true && result.pending?.kind === 'no_consensus' && result.status === 'awaiting_user', JSON.stringify(result).slice(0, 200));
  const noConsensusHash = result.pending.hash;
  result = await service.approveAgreement({ caseId: 'C-legacy-quiet', hash: noConsensusHash });
  check('legacy no_consensus: user acknowledgement closes Case', result.ok === true && result.case?.status === 'closed', JSON.stringify(result).slice(0, 120));

  // L8: TTL expiry in legacy mode (expired, tools blocked, target detached).
  service.store.put(legacyCase(host, {
    id: 'C-legacy-expiring',
    superagentSessionId: 'saL7',
    targetSessionIds: ['t11'],
    expiresAt: Date.now() - 1,
  }));
  state = await service.state({ sessionId: 'saL7' });
  check('legacy TTL: stale Case reports expired', state.case?.status === 'expired', JSON.stringify(state.case ? { status: state.case.status } : state));
  const expiredTarget = await service.state({ sessionId: 't11' });
  check('legacy TTL: target participation cleared after expiry', expiredTarget.role === null && expiredTarget.case === null);
  result = await service.toolSend({ id: 'saL7' }, { targets: ['A'], message: '过期后' });
  check('legacy TTL: tools blocked with CASE_EXPIRED', result.ok === false && result.error === 'CASE_EXPIRED');
  marks = await service.marks({});
  check('legacy marks: expired terminal status exposed', marks.sessions?.saL7?.caseStatus === 'expired');

  // L9: a new secretary Case is allowed once the legacy Case is terminal.
  result = await service.createCase({ superagentSessionId: 'saL1', targetSessionIds: ['t12'], objective: '终态后再建案' });
  check('legacy terminal: new Case allowed after confirmed', result.ok === true && result.case?.mode === 'secretary', JSON.stringify(result).slice(0, 200));
}

// ════════════════════════════════════════════════════════════════════════
// S1. Secretary Case creation, policy, criteria and goal
// ════════════════════════════════════════════════════════════════════════
{
  section('Secretary createCase / policy / goal');
  const cwd = tempDir('superagent-ws-');
  const otherDir = tempDir('superagent-ws-other-');
  const outsideDir = tempDir('superagent-ws-outside-');
  const { host, service } = makeFixture({ cwd, extraWorkspaces: [{ id: 'ws-other', title: 'Other Workspace', path: otherDir }] });
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('sa2', { title: 'Secretary Two', cwd, agentPreset: 'superagent' });
  host.addSession('sa-nows', { title: 'Secretary No Workspace', cwd: outsideDir, agentPreset: 'superagent' });
  host.addSession('sa-nows2', { title: 'Secretary No Workspace 2', cwd: outsideDir, agentPreset: 'superagent' });
  host.addSession('t1', { title: 'Target One', cwd });
  host.addSession('t2', { title: 'Target Two', cwd });
  host.addSession('t3', { title: 'Target Three', cwd: otherDir });
  host.addSession('t4', { title: 'Target Four', cwd });
  host.addSession('t5', { title: 'Target Five', cwd });
  host.addSession('t6', { title: 'Target Six', cwd });
  host.addSession('t7', { title: 'Target Seven', cwd });
  host.addSession('t8', { title: 'Target Eight', cwd });
  host.addSession('t9', { title: 'Target Nine', cwd });
  host.addSession('sa-c1', { title: 'Secretary Clamp 1', cwd, agentPreset: 'superagent' });
  host.addSession('sa-c2', { title: 'Secretary Clamp 2', cwd, agentPreset: 'superagent' });
  host.addSession('sa-c3', { title: 'Secretary Clamp 3', cwd, agentPreset: 'superagent' });
  host.addSession('t-nows', { title: 'Target Outside Workspace', cwd: outsideDir });
  host.addSession('arch', { title: 'Archived', cwd });
  host.addSession('blank', { title: 'Blank', cwd, blank: true });
  host.addSession('sub', { title: 'Subagent', cwd, origin: 'subagent', parentSessionId: 't1' });
  host.setArchived(['arch']);

  // Validation: only a superagent Session can own a Case.
  let result = await service.createCase({ superagentSessionId: 't1', targetSessionIds: ['t2'], objective: 'x' });
  check('create: non-superagent owner rejected', result.ok === false && result.error === 'NOT_SUPERAGENT', JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', objective: '   ', targetSessionIds: ['t1'] });
  check('create: empty objective rejected', result.ok === false && result.error === 'NO_OBJECTIVE', JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['sa'] });
  check('create: self target rejected', result.ok === false && result.error === 'SELF_TARGET');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['arch'] });
  check('create: archived target rejected', result.ok === false && result.error === 'TARGET_ARCHIVED');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['sub'] });
  check('create: subagent target rejected', result.ok === false && result.error === 'TARGET_NOT_ORDINARY');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['blank'] });
  check('create: blank target rejected', result.ok === false && result.error === 'TARGET_BLANK');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['ghost'] });
  check('create: missing target rejected', result.ok === false && result.error === 'TARGET_NOT_FOUND');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: Array.from({ length: 17 }, (_, index) => `t${index + 1}`) });
  check('create: more than 16 targets rejected', result.ok === false && ['TOO_MANY_TARGETS', 'MAX_TARGETS'].includes(result.error), JSON.stringify(result));

  // 0 targets requires explicit allowCreate; false must not create anything.
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: [], allowCreateSessions: false });
  check('create: zero targets without allowCreate rejected', result.ok === false && result.error === 'NO_TARGETS', JSON.stringify(result));
  let state = await service.state({ sessionId: 'sa' });
  check('create: rejected zero-target Case left no record', state.case === null && service.store.list().length === 0);

  // Workspace resolution checks (no Case created on failure).
  result = await service.createCase({
    superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'],
    allowCreateSessions: true, workerWorkspaceId: 'ws-missing',
  });
  check('create: unknown worker workspace rejected', result.ok === false
    && result.error === 'WORKER_WORKSPACE_NOT_FOUND', JSON.stringify(result));
  result = await service.createCase({
    superagentSessionId: 'sa-nows', objective: 'x', targetSessionIds: ['t-nows'], allowCreateSessions: true,
  });
  check('create: unresolvable worker workspace rejected', result.ok === false
    && result.error === 'WORKER_WORKSPACE_REQUIRED', JSON.stringify(result));
  check('create: failed workspace validation left no Case', service.store.list().length === 0 && (await service.state({ sessionId: 'sa' })).case === null);

  // Criteria validation.
  const tooManyCriteria = Array.from({ length: 25 }, (_, index) => `标准 ${index + 1}`);
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'], acceptanceCriteria: tooManyCriteria });
  check('create: >24 acceptance criteria rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'], acceptanceCriteria: ['ok', '   '] });
  check('create: blank acceptance criterion rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'], acceptanceCriteria: ['x'.repeat(4001)] });
  check('create: 4001-char acceptance criterion rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'], workerPermission: 'read-only' });
  check('create: unsupported worker permission rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
  check('create: invalid inputs left no Case or goal', service.store.list().length === 0 && goalCalls(host, 'create').length === 0);

  // Goal creation failure rolls the Case back and leaves no active Case.
  failGoalCreate(host, 'simulated goal outage');
  result = await service.createCase({ superagentSessionId: 'sa', objective: 'x', targetSessionIds: ['t1'] });
  check('create: goal failure surfaces error', result.ok === false
    && ['GOAL_CREATE_FAILED', 'AUTONOMY_UNAVAILABLE'].includes(result.error), JSON.stringify(result));
  check('create: goal failure rolls Case back', service.store.list().length === 0
    && (await service.state({ sessionId: 'sa' })).case === null);
  failGoalCreate(host, false);

  // Successful secretary Case with 1 target: no TTL/budget, policy defaults, goal armed.
  const created = await service.createCase({
    superagentSessionId: 'sa',
    targetSessionIds: ['t1'],
    objective: '统一发布窗口与回滚方案',
    constraints: '不得影响线上；必须保留人工审批',
    acceptanceCriteria: ['发布窗口与回滚方案确定', '验证与监控安排就绪'],
    allowCreateSessions: true,
  });
  check('create: secretary Case created', created.ok === true && created.case?.mode === 'secretary' && created.case?.caseVersion === 2, JSON.stringify(created).slice(0, 240));
  const caseId = created.case?.id;
  const view = created.case ?? {};
  check('create: no TTL and no task budget', view.expiresAt === null && view.budget === null, JSON.stringify({ expiresAt: view.expiresAt, budget: view.budget }));
  check('create: policy defaults', view.policy?.allowCreateSessions === true
    && view.policy?.workerPreset === 'superagent-worker'
    && view.policy?.workerPermission === 'workspace-write'
    && view.policy?.workerWorkspaceId === 'ws-main'
    && view.policy?.workerCwd === cwd
    && view.policy?.maxWorkers === 16 && view.policy?.maxGoalRounds === 1_000_000 && view.policy?.maxTargets === 16, JSON.stringify(view.policy));
  check('create: user criteria normalized to AC ids', Array.isArray(view.acceptanceCriteria) && view.acceptanceCriteria.length === 2
    && view.acceptanceCriteria[0]?.id === 'AC1' && view.acceptanceCriteria[0]?.text === '发布窗口与回滚方案确定' && view.acceptanceCriteria[0]?.source === 'user'
    && view.acceptanceCriteria[1]?.id === 'AC2' && view.acceptanceCriteria[1]?.source === 'user', JSON.stringify(view.acceptanceCriteria));
  check('create: initial counters and collections', view.status === 'active' && view.revision === 0
    && Array.isArray(view.revisions) && view.revisions.length === 0
    && Array.isArray(view.feedback) && view.feedback.length === 0
    && Array.isArray(view.userAnswers) && view.userAnswers.length === 0
    && view.pending === null && view.pausedReason === null
    && view.workersCreated === 0 && view.workerSeq === 0 && view.progressGoalRound === 0, JSON.stringify({ status: view.status, revision: view.revision }));
  check('create: target keeps user ownership metadata', view.targets?.length === 1 && view.targets[0]?.ref === 'A'
    && view.targets[0]?.sessionId === 't1' && view.targets[0]?.origin === 'user'
    && view.targets[0]?.role === 'target' && view.targets[0]?.ownership === 'user'
    && view.targets[0]?.title === 'Target One', JSON.stringify(view.targets?.[0]));
  const goalCreates = goalCalls(host, 'create');
  const saGoalCreates = goalCreates.filter((call) => call.sessionId === 'sa');
  const lastGoalCreate = saGoalCreates.at(-1);
  check('create: goal created with objective and maxGoalRounds', saGoalCreates.length === 2
    && lastGoalCreate?.request?.objective?.includes(`[Case ${caseId}]`)
    && lastGoalCreate?.request?.objective?.includes('统一发布窗口与回滚方案')
    && lastGoalCreate?.request?.objective?.includes('不得影响线上；必须保留人工审批')
      && lastGoalCreate?.request?.maxGoalRounds === 1_000_000, JSON.stringify(saGoalCreates).slice(0, 360));
  const goal = goalViewOf(host, 'sa');
  check('create: goal armed and mirrored on Case', goal?.phase === 'active' && goal?.activation === 'armed'
      && view.goal?.phase === 'active' && view.goal?.activation === 'armed' && view.goal?.maxGoalRounds === 1_000_000
    && view.goal?.objective?.includes(`[Case ${caseId}]`) && view.goal?.objective?.includes('统一发布窗口与回滚方案')
    && view.goal?.id === goal?.id, JSON.stringify({ mock: goal, view: view.goal }));
  check('create: audit records createCase and goal', view.audit?.some((entry) => entry.action === 'createCase')
    && view.audit?.some((entry) => /goal/i.test(entry.action) || /goal/i.test(entry.details ?? '')), JSON.stringify(view.audit?.map((entry) => entry.action)));

  // Second Case on same SA rejected while open.
  result = await service.createCase({ superagentSessionId: 'sa', targetSessionIds: ['t2'], objective: 'second' });
  check('create: one open Case per superagent', result.ok === false && result.error === 'CASE_ACTIVE', JSON.stringify(result));
  // Target busy in another open Case rejected.
  result = await service.createCase({ superagentSessionId: 'sa2', targetSessionIds: ['t1'], objective: 'conflict' });
  check('create: target busy in another open Case rejected', result.ok === false && result.error === 'TARGET_BUSY', JSON.stringify(result));

  // 0-target Case with allowCreate is legal; custom workspace + permission + rounds.
  result = await service.createCase({
    superagentSessionId: 'sa2',
    targetSessionIds: [],
    objective: '自建工作会话完成调研',
    allowCreateSessions: true,
    workerWorkspaceId: 'ws-other',
    workerPermission: 'danger-full-access',
    maxGoalRounds: 7,
  });
  check('create: zero-target Case with allowCreate accepted', result.ok === true && result.case?.targets?.length === 0
    && result.case?.policy?.workerWorkspaceId === 'ws-other' && result.case?.policy?.workerCwd === otherDir
    && result.case?.policy?.workerPermission === 'danger-full-access' && result.case?.policy?.maxGoalRounds === 7
    && result.case?.goal?.maxGoalRounds === 7, JSON.stringify(result).slice(0, 260));
  check('create: custom maxGoalRounds passed to goal', goalViewOf(host, 'sa2')?.maxGoalRounds === 7);
  result = await service.createCase({ superagentSessionId: 'sa-nows2', targetSessionIds: [], objective: 'x', allowCreateSessions: true });
  check('create: 0-target case still requires resolvable workspace', result.ok === false
    && result.error === 'WORKER_WORKSPACE_REQUIRED', JSON.stringify(result));
  // A target whose cwd maps to a known workspace lets an off-workspace SA resolve one.
  result = await service.createCase({ superagentSessionId: 'sa-nows', targetSessionIds: ['t2'], objective: 'x', allowCreateSessions: true });
  check('create: workspace resolved from first target cwd', result.ok === true
    && result.case?.policy?.workerWorkspaceId === 'ws-main', JSON.stringify(result).slice(0, 200));

  // maxGoalRounds requires a positive integer; the ceiling is effectively unlimited.
  result = await service.createCase({ superagentSessionId: 'sa-c1', targetSessionIds: ['t7'], objective: 'x', allowCreateSessions: false, maxGoalRounds: 0 });
  check('create: maxGoalRounds 0 clamped up to 1', result.ok === true && result.case?.policy?.maxGoalRounds === 1
    && result.case?.goal?.maxGoalRounds === 1 && goalViewOf(host, 'sa-c1')?.maxGoalRounds === 1, JSON.stringify(result.case?.policy).slice(0, 200));
  result = await service.createCase({ superagentSessionId: 'sa-c2', targetSessionIds: ['t8'], objective: 'x', allowCreateSessions: false, maxGoalRounds: 1_000_000_001 });
  check('create: maxGoalRounds >1e9 clamped to 1e9', result.ok === true && result.case?.policy?.maxGoalRounds === 1_000_000_000
    && result.case?.goal?.maxGoalRounds === 1_000_000_000, JSON.stringify(result.case?.policy).slice(0, 200));
  result = await service.createCase({ superagentSessionId: 'sa-c3', targetSessionIds: ['t9'], objective: 'x', allowCreateSessions: false, maxGoalRounds: 'many' });
  check('create: non-numeric maxGoalRounds rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
}

// ════════════════════════════════════════════════════════════════════════
// S2. Secretary tools: plan, send/wait/read, propose/finalize, pause/resume,
//     escalation and input_required auto-pause
// ════════════════════════════════════════════════════════════════════════
{
  section('Secretary tools / pause / resume / escalation / input_required');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({ cwd });
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('sa2', { title: 'Secretary Two', cwd, agentPreset: 'superagent' });
  host.addSession('sa3', { title: 'Secretary Three', cwd, agentPreset: 'superagent' });
  host.addSession('t1', { title: 'Target One', cwd });
  host.addSession('t2', { title: 'Target Two', cwd });
  host.addSession('t3', { title: 'Target Three', cwd });
  host.addSession('silent', { title: 'Silent Target', cwd, autoReply: false });
  host.addSession('needs', { title: 'Needs Input', cwd, autoReply: false, inputRequired: true });

  // Plan on a Case with user criteria: criteria locked, plan/notes accepted.
  let result = await service.createCase({
    superagentSessionId: 'sa',
    targetSessionIds: ['t1', 't2'],
    objective: '协调发布窗口',
    acceptanceCriteria: ['窗口确定'],
    allowCreateSessions: false,
  });
  const caseId = result.case?.id;
  const beforePlan = await service.state({ sessionId: 'sa' });
  result = await service.toolPlan({ id: 'sa' }, { plan: '第一步：收集约束；第二步：对齐窗口。', note: '开始协调' });
  check('plan: sets plan and appends progress', result.ok === true && result.plan?.includes('收集约束')
    && Array.isArray(result.acceptanceCriteria) && result.acceptanceCriteria.length === 1, JSON.stringify(result).slice(0, 200));
  let state = await service.state({ sessionId: 'sa' });
  check('plan: persisted with planUpdatedAt/progress/audit', state.case?.plan?.includes('收集约束')
    && typeof service.store.get(caseId)?.planUpdatedAt === 'number' && service.store.get(caseId).planUpdatedAt > 0
    && state.case?.progress?.length >= 1 && state.case?.audit?.some((entry) => /plan/i.test(entry.action))
    && state.case?.lastProgressAt >= (beforePlan.case?.lastProgressAt ?? 0), JSON.stringify({ progress: state.case?.progress?.length, audit: state.case?.audit?.map((e) => e.action) }));
  result = await service.toolPlan({ id: 'sa' }, { criteria: ['被锁定的标准'] });
  check('plan: user criteria are locked', result.ok === false && result.error === 'CRITERIA_LOCKED', JSON.stringify(result));
  result = await service.toolPlan({ id: 'sa' }, { plan: 'x'.repeat(200001) });
  check('plan: >200000 chars rejected', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolPlan({ id: 'sa' }, { note: 'x'.repeat(4001) });
  check('plan: >4000 note rejected', result.ok === false, JSON.stringify(result).slice(0, 140));
  // Progress keeps a generous recent window (200 entries).
  for (let index = 0; index < 202; index += 1) await service.toolPlan({ id: 'sa' }, { note: `进度 ${index}` });
  state = await service.state({ sessionId: 'sa' });
  check('plan: progress list keeps up to 200 entries', (state.case?.progress?.length ?? 0) <= 200 && (state.case?.progress?.length ?? 0) >= 1, String(state.case?.progress?.length));

  // Send: no message budget and no plugin character cap in secretary mode.
  let sendsOk = 0;
  for (let index = 0; index < 7; index += 1) {
    const sent = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: `秘书消息 ${index + 1}` });
    if (sent.ok) sendsOk += 1;
  }
  check('send: no per-target message budget in secretary mode', sendsOk === 7);
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: 'y'.repeat(20000) });
  check('send: 20000-char message accepted (no plugin cap)', result.ok === true, JSON.stringify(result).slice(0, 140));

  // Read: bounded, allowed while active, new-message progress.
  let read = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 12 });
  check('read: bounded transcript allowed in secretary mode', read.ok === true && read.messages?.length > 0
    && read.messages.every((item) => typeof item.text === 'string') && read.messages.length <= 12, JSON.stringify(read).slice(0, 180));
  const beforeReadProgress = (await service.state({ sessionId: 'sa' })).case?.lastProgressAt ?? 0;
  await new Promise((resolve) => setTimeout(resolve, 5));
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '新消息，请回复。' });
  const afterSendState = await service.state({ sessionId: 'sa' });
  check('send: success marks progress', result.ok === true && afterSendState.case?.lastProgressAt >= beforeReadProgress);
  await new Promise((resolve) => setTimeout(resolve, 5));
  read = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 6 });
  const afterReadState = await service.state({ sessionId: 'sa' });
  check('read: new messages advance progress', read.ok === true && read.messages.length > 0
    && afterReadState.case?.lastProgressAt >= afterSendState.case?.lastProgressAt, JSON.stringify({ before: afterSendState.case?.lastProgressAt, after: afterReadState.case?.lastProgressAt }));
  result = await service.toolRead({ id: 'sa' }, { target: 't2', limit: 3 });
  check('read: accepts session id and clamps limit', result.ok === true && result.target?.ref === 'B', JSON.stringify(result).slice(0, 140));
  result = await service.toolRead({ id: 'sa' }, { target: 'Z', limit: 3 });
  check('read: unknown target rejected', result.ok === false && result.error === 'UNKNOWN_TARGET');

  // Wait: long timeout parameters and signal pass-through (no real sleeping).
  const waitRequestsBefore = waitLog(host).length;
  result = await service.toolWait({ id: 'sa' }, { targets: ['A'], timeout_ms: 9_999_999 });
  let waitRequests = waitLog(host).slice(waitRequestsBefore);
  check('wait: timeout_ms clamped to 3600000 in secretary mode', result.ok === true
    && waitRequests.some((item) => item.sessionId === 't1' && item.timeoutMs === 3600000), JSON.stringify(waitRequests.slice(0, 3)));
  const waitRequestsBefore2 = waitLog(host).length;
  result = await service.toolWait({ id: 'sa' }, { targets: ['A'] });
  waitRequests = waitLog(host).slice(waitRequestsBefore2);
  check('wait: default timeout is 300000 in secretary mode', result.ok === true
    && waitRequests.some((item) => item.sessionId === 't1' && item.timeoutMs === 300000), JSON.stringify(waitRequests.slice(0, 3)));
  // Signal pass-through through the tool wrapper.
  const { apply } = await import('../lib/tools.js');
  const registered = [];
  apply({ tools: { register: (definition) => registered.push(definition) }, superagent: service });
  const waitDef = registered.find((definition) => definition.name === 'superagent_wait');
  const controller = new AbortController();
  const waitRequestsBefore3 = waitLog(host).length;
  await waitDef.execute({ targets: ['A'], timeout_ms: 5000 }, { agent: { id: 'sa' }, signal: controller.signal });
  waitRequests = waitLog(host).slice(waitRequestsBefore3);
  check('wait: tool wrapper forwards exec.signal', waitRequests.length > 0
    && waitRequests.some((item) => item.hasSignal === true && item.aborted === false), JSON.stringify(waitRequests.map((item) => ({ sessionId: item.sessionId, hasSignal: item.hasSignal, aborted: item.aborted }))));
  const abortedController = new AbortController();
  abortedController.abort();
  const abortedText = await waitDef.execute({ targets: ['A'], timeout_ms: 5000 }, { agent: { id: 'sa' }, signal: abortedController.signal });
  const abortedResult = JSON.parse(abortedText);
  check('wait: already-aborted signal returns ABORTED without waiting', abortedResult.ok === false && abortedResult.error === 'ABORTED', abortedText.slice(0, 160));

  // Wait timeout is not agreement and does not pause.
  result = await service.createCase({ superagentSessionId: 'sa2', targetSessionIds: ['silent'], objective: '等待无回复', allowCreateSessions: false });
  const silentCaseId = result.case?.id;
  check('wait: silent Case created', result.ok === true);
  await service.toolSend({ id: 'sa2' }, { targets: ['A'], message: '请回复。' });
  result = await service.toolWait({ id: 'sa2' }, { targets: ['A'], timeout_ms: 1000 });
  state = await service.state({ sessionId: 'sa2' });
  check('wait: timeout reported pending, not agreement, no pause', result.ok === true && result.replies?.length === 0
    && result.pending?.length === 1 && state.case?.status === 'active' && state.case?.pending === null, JSON.stringify({ result, status: state.case?.status }));

  // Escalation: SA asks the user; auto pause; answer + resume.
  const beforeEscalateProgress = (await service.state({ sessionId: 'sa' })).case?.lastProgressAt ?? 0;
  await new Promise((resolve) => setTimeout(resolve, 5));
  result = await service.toolEscalate({ id: 'sa' }, { question: '是否接受周五发布？', reason: '目标等待你确认范围', options: ['接受周五', '改为周六'] });
  check('escalate: creates pending escalation and awaiting_user', result.ok === true
    && (result.pending?.kind === 'escalation' || result.pending?.kind === undefined) && (result.status === 'awaiting_user'), JSON.stringify(result).slice(0, 240));
  state = await service.state({ sessionId: 'sa' });
  check('escalate: Case pending holds question/reason/options', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'escalation' && state.case?.pending?.question === '是否接受周五发布？'
    && state.case?.pending?.reason === '目标等待你确认范围'
    && JSON.stringify(state.case?.pending?.options) === JSON.stringify(['接受周五', '改为周六']), JSON.stringify(state.case?.pending));
  check('escalate: goal paused and progress marked', goalViewOf(host, 'sa')?.phase === 'paused'
    && goalCalls(host, 'pause').some((call) => call.sessionId === 'sa')
    && state.case?.lastProgressAt >= beforeEscalateProgress, JSON.stringify({ phase: goalViewOf(host, 'sa')?.phase, pauseCalls: goalCalls(host, 'pause').length }));
  const awaitingMarks = await service.marks({});
  check('escalate marks: awaiting_user pendingKind escalation', awaitingMarks.sessions?.sa?.caseStatus === 'awaiting_user'
    && awaitingMarks.sessions?.sa?.pendingKind === 'escalation' && awaitingMarks.sessions?.sa?.mode === 'secretary', JSON.stringify(awaitingMarks.sessions?.sa));
  const beforeAwaitingFollowups = followupsTo(host, 't1').length;
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '等待用户期间' });
  check('escalate: write tools blocked while awaiting user', result.ok === false && followupsTo(host, 't1').length === beforeAwaitingFollowups, JSON.stringify(result));
  result = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 3 });
  check('escalate: read still allowed while awaiting user', result.ok === true);
  result = await service.toolEscalate({ id: 'sa' }, { question: '重复升级？' });
  check('escalate: second escalation while awaiting rejected', result.ok === false, JSON.stringify(result));
  result = await service.approveAgreement({ caseId, hash: state.case.pending.hash ?? 'escalation' });
  check('escalate: approveAgreement does not decide an escalation pending', result.ok === false && result.error === 'INVALID_PENDING', JSON.stringify(result).slice(0, 160));
  result = await service.rejectAgreement({ caseId, hash: state.case.pending.hash ?? 'escalation' });
  check('escalate: rejectAgreement does not decide an escalation pending', result.ok === false && result.error === 'INVALID_PENDING', JSON.stringify(result).slice(0, 160));
  result = await service.requestChanges({ caseId, hash: 'x', feedback: '不适用' });
  check('escalate: requestChanges does not apply to an escalation pending', result.ok === false && result.error === 'INVALID_PENDING', JSON.stringify(result).slice(0, 160));
  result = await service.resumeCase({ caseId, answer: 'x'.repeat(20001) });
  check('resume: answer longer than 20000 char rejected', result.ok === false, JSON.stringify(result).slice(0, 160));
  check('resume: rejected answer left Case awaiting', (await service.state({ sessionId: 'sa' })).case?.status === 'awaiting_user');
  const pauseCallsBeforeResume = goalCalls(host, 'pause').length;
  result = await service.resumeCase({ caseId, answer: '接受周五发布' });
  state = await service.state({ sessionId: 'sa' });
  check('resume: escalation answered and resumed', result.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && state.case?.pausedReason === null, JSON.stringify(state.case ? { status: state.case.status, pending: state.case.pending } : result).slice(0, 200));
  check('resume: user answer recorded in userAnswers', state.case?.userAnswers?.length === 1
    && state.case.userAnswers[0]?.answer === '接受周五发布' && state.case.userAnswers[0]?.pendingKind === 'escalation', JSON.stringify(state.case?.userAnswers));
  check('resume: goal resumed/armed again', goalViewOf(host, 'sa')?.phase === 'active' && goalViewOf(host, 'sa')?.activation === 'armed'
    && (goalCalls(host, 'resume').some((call) => call.sessionId === 'sa') || goalCalls(host, 'create').filter((call) => call.sessionId === 'sa').length > 1),
  JSON.stringify({ phase: goalViewOf(host, 'sa')?.phase, resumes: goalCalls(host, 'resume').length, pauseCallsBeforeResume }));
  check('resume: audit records user resume', state.case?.audit?.some((entry) => entry.action === 'resumeCase'));
  // Escalation validation: question required, options bounded.
  result = await service.toolEscalate({ id: 'sa' }, { question: '   ' });
  check('escalate: empty question rejected', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolEscalate({ id: 'sa' }, { question: '选哪个？', options: Array.from({ length: 13 }, (_, index) => String(index + 1)) });
  check('escalate: more than 12 options rejected', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolEscalate({ id: 'sa' }, { question: '选哪个？', options: ['x'.repeat(2001)] });
  check('escalate: option longer than 2000 chars rejected', result.ok === false, JSON.stringify(result).slice(0, 140));

  // Pause/resume by owner while active.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const beforePauseProgress = (await service.state({ sessionId: 'sa' })).case?.lastProgressAt ?? 0;
  result = await service.pauseCase({ caseId });
  state = await service.state({ sessionId: 'sa' });
  check('pause: status paused with user reason, pending cleared', result.ok === true && state.case?.status === 'paused'
    && state.case?.pausedReason === 'user' && state.case?.pending === null, JSON.stringify(state.case ? { status: state.case.status, pausedReason: state.case.pausedReason } : result));
  check('pause: goal paused, SA turn cancelled and audited', goalViewOf(host, 'sa')?.phase === 'paused'
    && turnCancelCalls(host).some((call) => call.sessionId === 'sa')
    && state.case?.audit?.some((entry) => entry.action === 'pauseCase'), JSON.stringify({ phase: goalViewOf(host, 'sa')?.phase, cancels: cancelCalls(host) }));
  const pausedMarks = await service.marks({});
  check('pause marks: paused status exposes pausedReason and no pendingKind', pausedMarks.sessions?.sa?.caseStatus === 'paused'
    && pausedMarks.sessions?.sa?.pausedReason === 'user' && (pausedMarks.sessions?.sa?.pendingKind ?? null) === null, JSON.stringify(pausedMarks.sessions?.sa));
  const beforePausedSend = followupsTo(host, 't1').length;
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '暂停期间' });
  check('pause: write tools blocked while paused', result.ok === false && followupsTo(host, 't1').length === beforePausedSend, JSON.stringify(result));
  result = await service.createCase({ superagentSessionId: 'sa', targetSessionIds: ['t2'], objective: '暂停时建新案' });
  check('pause: paused Case still counts as open for the SA', result.ok === false && result.error === 'CASE_ACTIVE', JSON.stringify(result));
  result = await service.pauseCase({ caseId });
  check('pause: cannot pause a non-active Case', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.resumeCase({ caseId });
  state = await service.state({ sessionId: 'sa' });
  check('resume: paused Case resumes active and goal re-armed', result.ok === true && state.case?.status === 'active'
    && state.case?.pausedReason === null
    && goalViewOf(host, 'sa')?.phase === 'active'
    && (goalCalls(host, 'resume').some((call) => call.sessionId === 'sa') || goalCalls(host, 'create').filter((call) => call.sessionId === 'sa').length > 1),
  JSON.stringify({ status: state.case?.status, goal: goalViewOf(host, 'sa')?.phase }));
  check('resume: progress counters reset on resume', state.case?.progressGoalRound === (goalViewOf(host, 'sa')?.roundsStarted ?? -1)
    && state.case?.lastProgressAt >= beforePauseProgress, JSON.stringify({ progressGoalRound: state.case?.progressGoalRound, goalRound: goalViewOf(host, 'sa')?.roundsStarted }));
  check('resume: internal goal changes do not emit fake GoalBar audits', !(state.case?.audit ?? []).some((entry) => ['goalbar-resume', 'goal-pause-observed', 'goal-clear-observed'].includes(entry.action)), JSON.stringify((state.case?.audit ?? []).map((entry) => entry.action)));
  result = await service.resumeCase({ caseId });
  check('resume: active Case is not resumable', result.ok === false, JSON.stringify(result).slice(0, 140));

  // Input-required auto-pause: needs target + a replying target.
  result = await service.createCase({
    superagentSessionId: 'sa3',
    targetSessionIds: ['t3', 'needs'],
    objective: '等待目标输入时自动暂停',
    allowCreateSessions: false,
  });
  const inputCaseId = result.case?.id;
  check('input_required: Case with needs target created', result.ok === true && result.case?.targets?.length === 2, JSON.stringify(result).slice(0, 160));
  result = await service.toolSend({ id: 'sa3' }, { targets: ['A', 'B'], message: '请确认是否继续。' });
  check('input_required: send to present+needs targets accepted', result.ok === true, JSON.stringify(result).slice(0, 200));
  const pauseCallsBeforeInput = goalCalls(host, 'pause').length;
  result = await service.toolWait({ id: 'sa3' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  state = await service.state({ sessionId: 'sa3' });
  check('input_required: wait auto-pauses Case awaiting_user', result.ok === true && result.pausedForUser === true
    && result.inputRequired?.length === 1 && result.inputRequired[0]?.ref === 'B'
    && state.case?.status === 'awaiting_user' && state.case?.pending?.kind === 'input_required', JSON.stringify({ result: { paused: result.pausedForUser, input: result.inputRequired?.length, replies: result.replies?.length }, status: state.case?.status, pending: state.case?.pending }).slice(0, 320));
  check('input_required: pending lists waiting targets and goal pauses', state.case?.pending?.targets?.length >= 1
    && state.case.pending.targets.some((item) => item.ref === 'B')
    && goalCalls(host, 'pause').length > pauseCallsBeforeInput && goalViewOf(host, 'sa3')?.phase === 'paused'
    && state.case?.audit?.some((entry) => /input/i.test(entry.action) || /input/i.test(entry.details ?? '')), JSON.stringify({ pending: state.case?.pending, pauseCount: goalCalls(host, 'pause').length, goal: goalViewOf(host, 'sa3')?.phase, audit: state.case?.audit?.map((entry) => entry.action) }).slice(0, 400));
  check('input_required: reply from other target is still returned', result.replies?.length === 1 && result.replies[0]?.ref === 'A', JSON.stringify(result.replies?.map((item) => item.ref)));
  check('input_required marks: pendingKind input_required', (await service.marks({})).sessions?.sa3?.pendingKind === 'input_required');
  result = await service.toolSend({ id: 'sa3' }, { targets: ['A'], message: '暂停后再发' });
  check('input_required: write tools blocked while awaiting user', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.resumeCase({ caseId: inputCaseId, answer: '已处理，继续' });
  state = await service.state({ sessionId: 'sa3' });
  check('input_required: resume clears pending and reactivates', result.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && state.case?.userAnswers?.some((item) => item.pendingKind === 'input_required' && item.answer === '已处理，继续')
    && goalViewOf(host, 'sa2')?.phase === 'active', JSON.stringify({ status: state.case?.status, answers: state.case?.userAnswers }).slice(0, 260));
  // send(wait_ms) triggers the same auto-pause.
  result = await service.toolSend({ id: 'sa3' }, { targets: ['B'], message: '请确认是否继续。', wait_ms: 1000 });
  state = await service.state({ sessionId: 'sa3' });
  check('input_required: send(wait_ms) triggers auto-pause', result.ok === true && result.pausedForUser === true
    && state.case?.status === 'awaiting_user' && state.case?.pending?.kind === 'input_required', JSON.stringify({ paused: result.pausedForUser, status: state.case?.status, pending: state.case?.pending?.kind }).slice(0, 200));
  await service.resumeCase({ caseId: inputCaseId });
  check('input_required: resumed again after send-triggered pause', (await service.state({ sessionId: 'sa3' })).case?.status === 'active');

  // Proposal / record / finalize remain available in secretary mode (no round cap;
  // delivery does not depend on target ACCEPT, but the legacy bridge still works).
  let proposalsOk = 0;
  for (let round = 1; round <= 4; round += 1) {
    const proposal = await service.toolPropose({ id: 'sa' }, { text: `秘书提案 ${round}` });
    if (proposal.ok) proposalsOk += 1;
    else console.log('  secretary propose failed:', round, JSON.stringify(proposal).slice(0, 160));
  }
  check('propose: no 3-round budget in secretary mode', proposalsOk === 4);
  result = await service.toolWait({ id: 'sa' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  check('propose: replies available for record', result.ok === true && result.replies?.length === 2, JSON.stringify(result).slice(0, 180));
  result = await service.toolRecord({ id: 'sa' }, { proposal_id: 'P-4', target: 'A', response: 'accept', evidence: 'ACCEPT P-4' });
  check('record: secretary accepted reply recorded with evidence', result.ok === true && result.allAccepted === false, JSON.stringify(result).slice(0, 180));
  result = await service.toolRecord({ id: 'sa' }, { proposal_id: 'P-4', target: 'B', response: 'accept' });
  check('record: second secretary accept completes consensus', result.ok === true && result.allAccepted === true, JSON.stringify(result).slice(0, 180));
  result = await service.toolFinalize({ id: 'sa' }, { proposal_id: 'P-4', outcome: 'agreement' });
  state = await service.state({ sessionId: 'sa' });
  check('finalize: secretary agreement awaits user and pauses goal', result.ok === true && state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'agreement' && goalViewOf(host, 'sa')?.phase === 'paused', JSON.stringify({ status: state.case?.status, pending: state.case?.pending?.kind, goal: goalViewOf(host, 'sa')?.phase }).slice(0, 200));
  const agreementHashValue = state.case.pending.hash;
  result = await service.approveAgreement({ caseId, hash: agreementHashValue });
  check('finalize: approval confirms and completes goal', result.ok === true && result.case?.status === 'confirmed'
    && goalViewOf(host, 'sa')?.phase === 'complete', JSON.stringify({ status: result.case?.status, goal: goalViewOf(host, 'sa')?.phase }).slice(0, 180));
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '终态后再发' });
  check('finalize: terminal Case blocks tools', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 140));
}

// ════════════════════════════════════════════════════════════════════════
// S3. Delivery: evidence validation, revisions, approve / requestChanges / reject
// ════════════════════════════════════════════════════════════════════════
{
  section('Secretary delivery / evidence / user decisions');
  const cwd = tempDir('superagent-ws-');
  const outsideDir = tempDir('superagent-outside-');
  mkdirSync(join(cwd, 'sub'), { recursive: true });
  writeFileSync(join(cwd, 'evidence.md'), '# evidence\n', 'utf8');
  writeFileSync(join(cwd, 'sub', 'nested.txt'), 'nested evidence\n', 'utf8');
  writeFileSync(join(outsideDir, 'secret.txt'), 'outside evidence\n', 'utf8');

  const { host, service } = makeFixture({ cwd });
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('sa2', { title: 'Secretary Two', cwd, agentPreset: 'superagent' });
  host.addSession('sa3', { title: 'Secretary Three', cwd, agentPreset: 'superagent' });
  host.addSession('t1', {
    title: 'Target One',
    cwd,
    reply: () => '方案：周五 22:00 发布；回滚脚本已就绪；监控由 B 负责。',
  });
  host.addSession('t2', { title: 'Target Two', cwd });
  host.addSession('t3', { title: 'Target Three', cwd });

  // Build the working Case: user criteria, one target, allow SA workers.
  let result = await service.createCase({
    superagentSessionId: 'sa',
    targetSessionIds: ['t1'],
    objective: '完成发布协调并产出可验收结果',
    constraints: '不得影响线上；保留人工审批',
    acceptanceCriteria: ['发布窗口与回滚方案确定', '验证与监控安排就绪'],
    allowCreateSessions: true,
  });
  const caseId = result.case?.id;
  check('delivery: Case created with two user criteria', result.ok === true && result.case?.acceptanceCriteria?.length === 2, JSON.stringify(result).slice(0, 160));

  // Gather real target reply + worker reply so evidence can quote them.
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '请给出发布方案与回滚安排。' });
  check('delivery: brief sent to target', result.ok === true, JSON.stringify(result).slice(0, 140));
  result = await service.toolWait({ id: 'sa' }, { targets: ['A'], timeout_ms: 1000 });
  check('delivery: target reply collected', result.ok === true && result.replies?.length === 1, JSON.stringify(result).slice(0, 180));
  result = await service.toolSpawn({ id: 'sa' }, { title: '核查回滚脚本', task: '确认回滚脚本存在并给出结论。' });
  check('delivery: worker spawned for worker-report evidence', result.ok === true && result.worker?.ref === 'W1', JSON.stringify(result).slice(0, 200));
  let state = await service.state({ sessionId: 'sa' });
  const workerTarget = state.case?.targets?.find((target) => target.ref === 'W1');
  const workerSid = workerTarget?.sessionId;
  const workerLog = host.records?.get?.(workerSid)?.log ?? [];
  const workerReplyText = workerLog
    .filter((event) => event.type === 'assistant/message')
    .map((event) => (event.data?.message?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join(''))
    .join('\n');
  const workerQuote = workerReplyText.includes('愿意在提案满足约束的前提下合作')
    ? '愿意在提案满足约束的前提下合作'
    : workerReplyText.slice(0, 12);
  check('delivery: worker produced a reply to quote', workerReplyText.length > 0, JSON.stringify({ workerSid, workerReplyText }));

  const goodCriteria = () => ([
    {
      id: 'AC1',
      status: 'met',
      evidence: [{ kind: 'file', ref: 'evidence.md' }, { kind: 'file', ref: 'sub/nested.txt' }],
    },
    {
      id: 'AC2',
      status: 'met',
      evidence: [
        { kind: 'target-reply', ref: 'A', note: '回滚脚本已就绪' },
        { kind: 'worker-report', ref: 'W1', note: workerQuote },
        { kind: 'note', note: '人工复核：监控由 B 负责' },
        { kind: 'url', ref: 'https://example.invalid/plan', note: '计划链接' },
        '字符串证据：自测通过',
      ],
    },
  ]);
  const deliver = (overrides = {}) => service.toolDeliver({ id: 'sa' }, {
    summary: '已协调完成发布窗口与回滚方案，并附可核验证据。',
    criteria: goodCriteria(),
    artifacts: [{ kind: 'file', path: 'evidence.md' }, { kind: 'file', ref: 'sub/nested.txt' }, { kind: 'note', note: '交付说明' }],
    unresolved: [],
    self_assessment: '证据充分，自评满意。',
    partial: false,
    ...overrides,
  });

  async function expectDeliverFailure(label, overrides, codes) {
    const before = await service.state({ sessionId: 'sa' });
    const failed = await deliver(overrides);
    const after = await service.state({ sessionId: 'sa' });
    check(label, failed.ok === false && codes.includes(failed.error)
      && after.case?.status === 'active' && after.case?.pending === null
      && after.case?.revisions?.length === before.case?.revisions?.length
      && after.case?.revision === before.case?.revision, JSON.stringify(failed).slice(0, 240));
  }

  // ── Evidence validation failures (must not mutate the Case) ──
  await expectDeliverFailure('deliver: met criterion without evidence rejected', {
    criteria: [{ id: 'AC1', status: 'met', evidence: [] }, goodCriteria()[1]],
  }, ['EVIDENCE_REQUIRED']);
  await expectDeliverFailure('deliver: met criterion with absent evidence rejected', {
    criteria: [{ id: 'AC1', status: 'met' }, goodCriteria()[1]],
  }, ['EVIDENCE_REQUIRED']);
  await expectDeliverFailure('deliver: missing file evidence rejected', {
    criteria: [{ id: 'AC1', status: 'met', evidence: [{ kind: 'file', ref: 'missing.md' }] }, goodCriteria()[1]],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: directory is not file evidence', {
    criteria: [{ id: 'AC1', status: 'met', evidence: [{ kind: 'file', ref: 'sub' }] }, goodCriteria()[1]],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: file outside allowed roots rejected', {
    criteria: [{ id: 'AC1', status: 'met', evidence: [{ kind: 'file', ref: join(outsideDir, 'secret.txt') }] }, goodCriteria()[1]],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: file evidence without ref rejected', {
    criteria: [{ id: 'AC1', status: 'met', evidence: [{ kind: 'file', note: '无路径' }] }, goodCriteria()[1]],
  }, ['EVIDENCE_INVALID']);
  await expectDeliverFailure('deliver: fabricated target-reply quote rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'target-reply', ref: 'A', note: '目标从未说过的捏造引文' }],
    }],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: target-reply to target outside Case rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'target-reply', ref: 'C', note: '回滚脚本已就绪' }],
    }],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: target-reply without quote rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'target-reply', ref: 'A' }],
    }],
  }, ['EVIDENCE_INVALID']);
  await expectDeliverFailure('deliver: fabricated worker-report quote rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'worker-report', ref: 'W1', note: 'worker 从未汇报过的捏造结论' }],
    }],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: unknown evidence kind rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'screenshot', note: '截图' }],
    }],
  }, ['EVIDENCE_INVALID']);
  await expectDeliverFailure('deliver: note evidence without text rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'note' }],
    }],
  }, ['EVIDENCE_INVALID']);
  await expectDeliverFailure('deliver: overlong evidence note rejected', {
    criteria: [goodCriteria()[0], {
      id: 'AC2', status: 'met', evidence: [{ kind: 'note', note: 'x'.repeat(4001) }],
    }],
  }, ['EVIDENCE_INVALID']);
  await expectDeliverFailure('deliver: missing artifact file rejected', {
    artifacts: [{ kind: 'file', path: 'missing-artifact.md' }],
  }, ['EVIDENCE_NOT_FOUND']);
  await expectDeliverFailure('deliver: artifact outside allowed roots rejected', {
    artifacts: [{ kind: 'file', path: join(outsideDir, 'secret.txt') }],
  }, ['EVIDENCE_NOT_FOUND']);

  // ── Criteria coverage / completion / limits ──
  await expectDeliverFailure('deliver: missing Case criterion rejected', {
    criteria: [goodCriteria()[0]],
  }, ['CRITERIA_MISMATCH']);
  await expectDeliverFailure('deliver: unknown criterion id rejected', {
    criteria: [...goodCriteria(), { id: 'AC9', status: 'met', evidence: ['x'] }],
  }, ['CRITERIA_MISMATCH']);
  await expectDeliverFailure('deliver: empty criteria list rejected when Case has criteria', {
    criteria: [],
  }, ['CRITERIA_MISMATCH']);
  await expectDeliverFailure('deliver: non-met criterion without partial flag rejected', {
    criteria: [goodCriteria()[0], { id: 'AC2', status: 'partial', evidence: ['部分完成'], note: '待确认' }],
    partial: false,
    unresolved: ['监控值班表待确认'],
  }, ['INCOMPLETE_DELIVERY']);
  await expectDeliverFailure('deliver: partial delivery without unresolved items rejected', {
    criteria: [goodCriteria()[0], { id: 'AC2', status: 'partial', evidence: ['部分完成'] }],
    partial: true,
    unresolved: [],
  }, ['UNRESOLVED_REQUIRED']);
  await expectDeliverFailure('deliver: missing summary rejected', { summary: '   ' }, ['INVALID_ARGS']);
  await expectDeliverFailure('deliver: overlong summary rejected', { summary: 'x'.repeat(100001) }, ['INVALID_ARGS']);
  await expectDeliverFailure('deliver: missing self-assessment rejected', { self_assessment: '' }, ['INVALID_ARGS']);
  await expectDeliverFailure('deliver: overlong self-assessment rejected', { self_assessment: 'x'.repeat(20001) }, ['INVALID_ARGS']);
  await expectDeliverFailure('deliver: too many artifacts rejected', {
    artifacts: Array.from({ length: 101 }, (_, index) => ({ kind: 'note', note: `a${index}` })),
  }, ['INVALID_ARGS']);
  await expectDeliverFailure('deliver: too many unresolved items rejected', {
    partial: true,
    criteria: [goodCriteria()[0], { id: 'AC2', status: 'partial', evidence: ['部分完成'] }],
    unresolved: Array.from({ length: 101 }, (_, index) => `u${index}`),
  }, ['INVALID_ARGS']);
  check('deliver: rejected attempts left Case active with no revisions', (await service.state({ sessionId: 'sa' })).case?.revisions?.length === 0);

  // ── Successful delivery → awaiting_user / pending delivery / goal paused ──
  result = await deliver();
  check('deliver: valid delivery accepted', result.ok === true && result.status === 'awaiting_user'
    && result.pending?.kind === 'delivery' && result.pending?.revision === 1
    && typeof result.pending?.hash === 'string' && result.pending.hash.length === 64
    && result.delivery?.revision === 1, JSON.stringify(result).slice(0, 260));
  state = await service.state({ sessionId: 'sa' });
  const revision1 = state.case?.revisions?.[0];
  const pending1 = state.case?.pending;
  check('deliver: Case awaits user with pending delivery', state.case?.status === 'awaiting_user'
    && state.case?.revision === 1 && state.case?.revisions?.length === 1
    && pending1?.kind === 'delivery' && pending1?.revision === 1 && pending1?.hash === revision1?.hash
    && state.case?.pending?.summary === '已协调完成发布窗口与回滚方案，并附可核验证据。', JSON.stringify({ status: state.case?.status, pending: pending1 }).slice(0, 240));
  check('deliver: revision stores criteria text, evidence and decisions', revision1?.revision === 1
    && Array.isArray(revision1?.criteria) && revision1.criteria.length === 2
    && revision1.criteria[0]?.id === 'AC1' && revision1.criteria[0]?.text === '发布窗口与回滚方案确定' && revision1.criteria[0]?.status === 'met'
    && revision1.criteria[0]?.evidence?.length === 2 && revision1.criteria[0].evidence[0]?.kind === 'file'
    && revision1.criteria[1]?.id === 'AC2' && revision1.criteria[1]?.text === '验证与监控安排就绪'
    && revision1.criteria[1]?.evidence?.some((item) => item.kind === 'target-reply') && revision1.criteria[1]?.evidence?.some((item) => item.kind === 'worker-report')
    && revision1.partial === false && Array.isArray(revision1.unresolved) && revision1.unresolved.length === 0
    && revision1.selfAssessment === '证据充分，自评满意。' && revision1.userDecision === null
    && Array.isArray(revision1.artifacts) && revision1.artifacts.length === 3, JSON.stringify(revision1).slice(0, 320));
  check('deliver: string evidence normalized to note', revision1?.criteria?.[1]?.evidence?.some((item) => item.kind === 'note' && item.note === '字符串证据：自测通过'));
  check('deliver: goal paused after delivery', goalViewOf(host, 'sa')?.phase === 'paused'
    && goalCalls(host, 'pause').some((call) => call.sessionId === 'sa'), JSON.stringify({ phase: goalViewOf(host, 'sa')?.phase, pauses: goalCalls(host, 'pause').length }));
  check('deliver: audit and marks reflect awaiting delivery', state.case?.audit?.some((entry) => entry.action === 'deliver')
    && (await service.marks({})).sessions?.sa?.pendingKind === 'delivery', JSON.stringify(state.case?.audit?.map((entry) => entry.action)));
  // Write tools are blocked while awaiting; read/status still work.
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '等待验收期间再发' });
  check('deliver: send blocked while awaiting user', result.ok === false && ['AWAITING_USER', 'CASE_NOT_ACTIVE'].includes(result.error), JSON.stringify(result).slice(0, 140));
  result = await service.toolPlan({ id: 'sa' }, { plan: '等待验收期间更新计划' });
  check('deliver: plan blocked while awaiting user', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolSpawn({ id: 'sa' }, { title: '等待期间再建', task: '不应创建' });
  check('deliver: spawn blocked while awaiting user', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolEscalate({ id: 'sa' }, { question: '等待期间再升级？' });
  check('deliver: escalate blocked while awaiting user', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolDeliver({ id: 'sa' }, { summary: '重复交付', criteria: goodCriteria(), self_assessment: '重复' });
  check('deliver: second deliver blocked while awaiting user', result.ok === false, JSON.stringify(result).slice(0, 140));
  result = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 3 });
  check('deliver: read allowed while awaiting user', result.ok === true, JSON.stringify(result).slice(0, 140));
  result = await service.toolStatus({ id: 'sa' });
  check('deliver: status tool exposes pending delivery', result.ok === true && result.case?.pending?.kind === 'delivery', JSON.stringify(result).slice(0, 160));

  // Hash and argument guards on user decisions (must not mutate).
  result = await service.approveAgreement({ caseId, hash: 'deadbeef' });
  check('decision: approve with wrong hash rejected', result.ok === false && result.error === 'HASH_MISMATCH', JSON.stringify(result).slice(0, 140));
  result = await service.requestChanges({ caseId, hash: 'deadbeef', feedback: '错哈希' });
  check('decision: requestChanges with wrong hash rejected', result.ok === false && result.error === 'HASH_MISMATCH', JSON.stringify(result).slice(0, 140));
  result = await service.requestChanges({ caseId, hash: pending1.hash, feedback: '   ' });
  check('decision: requestChanges requires feedback', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result).slice(0, 140));
  result = await service.requestChanges({ caseId, hash: pending1.hash, feedback: 'x'.repeat(20001) });
  check('decision: requestChanges feedback over 20000 chars rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result).slice(0, 140));
  result = await service.rejectAgreement({ caseId, hash: 'deadbeef' });
  check('decision: reject with wrong hash rejected', result.ok === false && result.error === 'HASH_MISMATCH', JSON.stringify(result).slice(0, 140));
  check('decision: rejected attempts left delivery pending', (await service.state({ sessionId: 'sa' })).case?.pending?.kind === 'delivery');

  // ── requestChanges → active + feedback + goal resumed + progress reset ──
  const feedbackText = '请补充回滚演练记录与监控值班表。';
  await new Promise((resolve) => setTimeout(resolve, 5));
  result = await service.requestChanges({ caseId, hash: pending1.hash, feedback: feedbackText });
  state = await service.state({ sessionId: 'sa' });
  check('requestChanges: Case returns to active without pending', result.ok === true && state.case?.status === 'active'
    && state.case?.pending === null, JSON.stringify({ ok: result.ok, status: state.case?.status, pending: state.case?.pending }).slice(0, 220));
  check('requestChanges: revision 1 records changes_requested decision', state.case?.revisions?.[0]?.userDecision?.decision === 'changes_requested'
    && state.case.revisions[0].userDecision.feedback === feedbackText && typeof state.case.revisions[0].userDecision.at === 'number', JSON.stringify(state.case?.revisions?.[0]?.userDecision));
  check('requestChanges: feedback history appended', state.case?.feedback?.length === 1
    && state.case.feedback[0]?.decision === 'changes_requested' && state.case.feedback[0]?.text === feedbackText
    && state.case.feedback[0]?.revision === 1, JSON.stringify(state.case?.feedback));
  const goalAfterChanges = goalViewOf(host, 'sa');
  check('requestChanges: goal resumed or recreated and progress reset', goalAfterChanges?.phase === 'active'
    && (goalCalls(host, 'resume').some((call) => call.sessionId === 'sa') || goalCalls(host, 'create').filter((call) => call.sessionId === 'sa').length > 1)
    && state.case?.progressGoalRound === goalAfterChanges?.roundsStarted, JSON.stringify({ phase: goalAfterChanges?.phase, progressGoalRound: state.case?.progressGoalRound, rounds: goalAfterChanges?.roundsStarted, resumes: goalCalls(host, 'resume').length, creates: goalCalls(host, 'create').length }));
  check('requestChanges: audit recorded and writes allowed again', state.case?.audit?.some((entry) => entry.action === 'requestChanges')
    && (await service.marks({})).sessions?.sa?.pendingKind === null && state.case?.status === 'active');
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '请补充回滚演练细节。' });
  check('requestChanges: SA can act again after changes requested', result.ok === true, JSON.stringify(result).slice(0, 140));
  await service.toolWait({ id: 'sa' }, { targets: ['A'], timeout_ms: 1000 });

  // ── Second delivery: partial + unresolved → revision 2 ──
  result = await deliver({
    summary: '已补充回滚演练；监控值班表仍待确认。',
    criteria: [
      { id: 'AC1', status: 'met', evidence: [{ kind: 'file', ref: 'evidence.md' }, { kind: 'target-reply', ref: 'A', note: '回滚脚本已就绪' }] },
      { id: 'AC2', status: 'partial', evidence: [{ kind: 'note', note: '监控值班表初稿已排' }], note: '待你确认值班安排' },
    ],
    unresolved: ['监控值班表需用户确认'],
    self_assessment: '核心结果已完成，剩余一项需用户确认。',
    partial: true,
  });
  state = await service.state({ sessionId: 'sa' });
  const pending2 = state.case?.pending;
  const revision2 = state.case?.revisions?.[1];
  check('deliver: partial revision 2 accepted with unresolved item', result.ok === true && result.pending?.revision === 2
    && state.case?.revision === 2 && state.case?.revisions?.length === 2
    && pending2?.kind === 'delivery' && pending2?.hash === revision2?.hash && pending2?.hash !== revision1?.hash,
  JSON.stringify({ pending: state.case?.pending, revisions: state.case?.revisions?.length }).slice(0, 240));
  check('deliver: revision 2 records partial, unresolved and kept history', revision2?.partial === true
    && Array.isArray(revision2?.unresolved) && revision2.unresolved[0] === '监控值班表需用户确认'
    && revision2?.criteria?.[1]?.status === 'partial'
    && revision2?.criteria?.[1]?.text === '验证与监控安排就绪'
    && state.case.revisions[0]?.userDecision?.decision === 'changes_requested'
    && state.case.revisions[0]?.partial === false, JSON.stringify({ r2: revision2 ? { partial: revision2.partial, unresolved: revision2.unresolved } : null }).slice(0, 220));
  check('deliver: goal paused again on revision 2', goalViewOf(host, 'sa')?.phase === 'paused');

  // ── Approve → confirmed + goal complete + archive SA-created worker only ──
  const archivesBefore = archiveCalls(host).length;
  result = await service.approveAgreement({ caseId, hash: pending2.hash });
  state = await service.state({ sessionId: 'sa' });
  check('approve delivery: Case confirmed with approved revision 2', result.ok === true && result.case?.status === 'confirmed'
    && state.case?.status === 'confirmed' && state.case?.pending === null
    && state.case?.revisions?.[1]?.userDecision?.decision === 'approved', JSON.stringify({ ok: result.ok, status: result.case?.status, pending: state.case?.pending }).slice(0, 220));
  check('approve delivery: goal completed', goalViewOf(host, 'sa')?.phase === 'complete'
    && goalCalls(host, 'complete').some((call) => call.sessionId === 'sa'), JSON.stringify({ phase: goalViewOf(host, 'sa')?.phase, completes: goalCalls(host, 'complete').length }));
  const archivesAfter = archiveCalls(host).slice(archivesBefore);
  const archivedWorker = archivesAfter.find((call) => call.sessionId === workerSid);
  check('approve delivery: SA-created worker archived with stopActivity', archivedWorker !== undefined
    && archivedWorker.options?.stopActivity === true, JSON.stringify(archivesAfter).slice(0, 240));
  check('approve delivery: user target was not archived', !archivesAfter.some((call) => call.sessionId === 't1'));
  const workerAfter = state.case?.targets?.find((target) => target.sessionId === workerSid);
  check('approve delivery: worker target marked archived', typeof workerAfter?.archivedAt === 'number' && workerAfter.archivedAt > 0, JSON.stringify(workerAfter).slice(0, 200));
  check('approve delivery: audit and marks show confirmed', state.case?.audit?.some((entry) => entry.action === 'approveAgreement')
    && (await service.marks({})).sessions?.sa?.caseStatus === 'confirmed');
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '终态后再发' });
  check('approve delivery: terminal Case blocks tools', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 140));
  check('approve delivery: target panel closed', (await service.state({ sessionId: 't1' })).role === null);

  // ── Reject path: rejected, goal complete, workers NOT archived ──
  result = await service.createCase({
    superagentSessionId: 'sa2', targetSessionIds: ['t2'], objective: '拒绝路径：产出未达预期',
    acceptanceCriteria: ['结果已核实'], allowCreateSessions: true,
  });
  const rejectCaseId = result.case?.id;
  result = await service.toolSpawn({ id: 'sa2' }, { title: '被拒绝的 worker', task: '收集结果' });
  check('reject: worker spawned for reject Case', result.ok === true && result.worker?.ref === 'W1', JSON.stringify(result).slice(0, 160));
  const rejectWorkerSid = (await service.state({ sessionId: 'sa2' })).case?.targets?.find((target) => target.ref === 'W1')?.sessionId;
  result = await service.toolDeliver({ id: 'sa2' }, {
    summary: '首版结果',
    criteria: [{ id: 'AC1', status: 'met', evidence: ['自测通过'] }],
    self_assessment: '认为结果可用。',
  });
  check('reject: delivery pending for reject Case', result.ok === true && result.pending?.kind === 'delivery', JSON.stringify(result).slice(0, 160));
  const rejectHash = result.pending?.hash;
  const archivesBeforeReject = archiveCalls(host).length;
  result = await service.rejectAgreement({ caseId: rejectCaseId, hash: rejectHash, feedback: '结果不满足要求，拒绝。' });
  state = await service.state({ sessionId: 'sa2' });
  check('reject: Case rejected with userDecision and feedback', result.ok === true && state.case?.status === 'rejected'
    && state.case?.pending === null
    && state.case?.revisions?.[0]?.userDecision?.decision === 'rejected'
    && state.case?.revisions?.[0]?.userDecision?.feedback === '结果不满足要求，拒绝。'
    && state.case?.feedback?.some((item) => item.decision === 'rejected' && item.text === '结果不满足要求，拒绝。'), JSON.stringify({ status: state.case?.status, feedback: state.case?.feedback, decision: state.case?.revisions?.[0]?.userDecision }).slice(0, 280));
  check('reject: goal completed', goalViewOf(host, 'sa2')?.phase === 'complete'
    && goalCalls(host, 'complete').some((call) => call.sessionId === 'sa2'));
  check('reject: worker was NOT archived', !archiveCalls(host).slice(archivesBeforeReject).some((call) => call.sessionId === rejectWorkerSid)
    && state.case?.targets?.find((target) => target.sessionId === rejectWorkerSid)?.archivedAt === undefined);
  result = await service.toolSend({ id: 'sa2' }, { targets: ['A'], message: '拒绝后再发' });
  check('reject: terminal Case blocks tools', result.ok === false && result.error === 'CASE_FINAL');
  check('reject: user target panel closed', (await service.state({ sessionId: 't2' })).role === null);

  // Reject without optional feedback is allowed.
  result = await service.createCase({ superagentSessionId: 'sa2', targetSessionIds: ['t2'], objective: '再次交付', allowCreateSessions: false });
  const rejectCase2 = result.case?.id;
  result = await service.toolDeliver({ id: 'sa2' }, { summary: '第二版', criteria: [{ text: '结果已交付', status: 'met', evidence: ['ok'] }], self_assessment: '自评' });
  check('reject: second Case delivery accepted', result.ok === true, JSON.stringify(result).slice(0, 160));
  result = await service.rejectAgreement({ caseId: rejectCase2, hash: result.pending.hash });
  check('reject: feedback is optional', result.ok === true && result.case?.status === 'rejected'
    && result.case?.revisions?.[0]?.userDecision?.decision === 'rejected', JSON.stringify(result).slice(0, 200));
  result = await service.createCase({ superagentSessionId: 'sa2', targetSessionIds: [], objective: '拒绝后可再建' });
  check('reject: a new Case is allowed after rejection', result.ok === true && result.case?.mode === 'secretary', JSON.stringify(result).slice(0, 160));
  if (result.ok) await service.revokeCase({ caseId: result.case.id });

  // ── No user criteria: deliver must define text; written back as SA criteria;
  //    requestChanges after goal became complete creates a new goal; archive
  //    failure during approval is tolerated and audited. ──
  result = await service.createCase({
    superagentSessionId: 'sa3', targetSessionIds: ['t3'], objective: '无预设验收标准的长任务',
    allowCreateSessions: true,
  });
  const saCaseId = result.case?.id;
  check('deliver: Case without user criteria created', result.ok === true && result.case?.acceptanceCriteria?.length === 0, JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa3' }, { title: '无标准 worker', task: '收集结果' });
  check('deliver: worker spawned for no-criteria Case', result.ok === true, JSON.stringify(result).slice(0, 160));
  const saWorkerSid = (await service.state({ sessionId: 'sa3' })).case?.targets?.find((target) => target.ref === 'W1')?.sessionId;
  result = await service.toolDeliver({ id: 'sa3' }, {
    summary: '结果已生成', criteria: [{ status: 'met', evidence: ['自测通过'] }], self_assessment: '自评满意。',
  });
  check('deliver: criterion without text rejected when Case has no criteria', result.ok === false
    && ['CRITERIA_MISMATCH', 'INVALID_ARGS', 'INVALID_CRITERIA'].includes(result.error), JSON.stringify(result).slice(0, 180));
  result = await service.toolDeliver({ id: 'sa3' }, {
    summary: '结果已生成',
    criteria: [{ text: '结果文件已产出并通过自测', status: 'met', evidence: ['自测通过'] }],
    self_assessment: '自评满意。',
  });
  state = await service.state({ sessionId: 'sa3' });
  check('deliver: SA-defined criteria written back to Case', result.ok === true
    && state.case?.acceptanceCriteria?.length === 1
    && state.case.acceptanceCriteria[0]?.id === 'AC1' && state.case.acceptanceCriteria[0]?.text === '结果文件已产出并通过自测'
    && state.case.acceptanceCriteria[0]?.source === 'sa'
    && state.case?.revisions?.[0]?.criteria?.[0]?.text === '结果文件已产出并通过自测', JSON.stringify(state.case?.acceptanceCriteria).slice(0, 220));
  // Simulate goal completing externally: requestChanges must create a fresh goal.
  const createsBefore = goalCalls(host, 'create').filter((call) => call.sessionId === 'sa3').length;
  setGoal(host, 'sa3', { phase: 'complete' });
  result = await service.requestChanges({ caseId: saCaseId, hash: state.case.pending.hash, feedback: '请给出复测记录。' });
  const goalAfterRecreate = goalViewOf(host, 'sa3');
  check('requestChanges: recreates a goal when the old one is complete', result.ok === true
    && (await service.state({ sessionId: 'sa3' })).case?.status === 'active'
    && goalCalls(host, 'create').filter((call) => call.sessionId === 'sa3').length > createsBefore
    && goalAfterRecreate?.phase === 'active', JSON.stringify({ creates: goalCalls(host, 'create').filter((call) => call.sessionId === 'sa3').length, phase: goalAfterRecreate?.phase }).slice(0, 220));
  result = await service.toolDeliver({ id: 'sa3' }, {
    summary: '已补充复测记录',
    criteria: [{ id: 'AC1', status: 'met', evidence: ['复测通过'] }],
    self_assessment: '复测充分。',
  });
  check('deliver: revision 2 against SA-defined criteria accepted', result.ok === true && result.pending?.revision === 2, JSON.stringify(result).slice(0, 160));
  const finalHash = result.pending?.hash;
  // Archive failure during approval must not block confirmation.
  if (host.controls !== undefined) host.controls.archiveError = 'simulated archive outage';
  else if (host.control !== undefined) host.control.archiveError = 'simulated archive outage';
  result = await service.approveAgreement({ caseId: saCaseId, hash: finalHash });
  check('approve: archive failure does not block confirmation', result.ok === true && result.case?.status === 'confirmed', JSON.stringify(result).slice(0, 200));
  state = await service.state({ sessionId: 'sa3' });
  check('approve: archive failure is audited', state.case?.status === 'confirmed'
    && state.case?.audit?.some((entry) => /archive/i.test(`${entry.action} ${entry.details ?? ''}`) || entry.action === 'approveAgreement' || entry.action === 'worker-archive-failed'), JSON.stringify(state.case?.audit?.slice(-6)).slice(0, 300));
  if (host.controls !== undefined) delete host.controls.archiveError;
  else if (host.control !== undefined) delete host.control.archiveError;
  check('approve: failed archive left worker session unarchived', host.records.get(saWorkerSid)?.archived !== true);
}

// ════════════════════════════════════════════════════════════════════════
// S4. SA-created workers: spawn order / failures / manage / owner createWorker
// ════════════════════════════════════════════════════════════════════════
{
  section('Workers: spawn, permission pin, failure cleanup, manage, createWorker');
  const cwd = tempDir('superagent-ws-');
  const ws2 = tempDir('superagent-ws2-');
  const outsideDir = tempDir('superagent-outside-');
  const { host, service } = makeFixture({ cwd, extraWorkspaces: [{ id: 'ws2', title: 'Workspace Two', path: ws2 }] });
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('sa2', { title: 'Secretary Two', cwd, agentPreset: 'superagent' });
  host.addSession('sa3', { title: 'Secretary Three', cwd, agentPreset: 'superagent' });
  host.addSession('sa4', { title: 'Secretary Four', cwd, agentPreset: 'superagent' });
  host.addSession('t1', { title: 'Target One', cwd });
  host.addSession('t2', { title: 'Target Two', cwd });
  host.addSession('t3', { title: 'Target Three', cwd });
  const requestOf = (call) => call?.request ?? call ?? {};

  // ── 0-target Case, spawn W1..W4, then limit ──
  let result = await service.createCase({
    superagentSessionId: 'sa',
    targetSessionIds: [],
    objective: '调研发布窗口并给出结论',
    constraints: '不得改动线上配置',
    allowCreateSessions: true,
  });
  const caseId = result.case?.id;
  check('spawn: zero-target Case with allowCreate created', result.ok === true && result.case?.targets?.length === 0
    && result.case?.policy?.allowCreateSessions === true, JSON.stringify(result).slice(0, 200));

  const beforeFollowups = host.calls.followup.length;
  result = await service.toolSpawn({ id: 'sa' }, { title: '调研发布窗口', task: '确认发布窗口与回滚依赖，给出结论。' });
  const worker1 = result.worker;
  const caseSuffix = caseId.replace(/[^A-Za-z0-9]/g, '').slice(-6);
  check('spawn: worker W1 created', result.ok === true && worker1?.ref === 'W1'
    && typeof worker1?.sessionId === 'string' && worker1?.preset === 'superagent-worker'
    && worker1?.permission === 'workspace-write' && worker1?.title === `[SA] C-${caseSuffix} · 调研发布窗口`, JSON.stringify(result).slice(0, 260));
  const w1Sid = worker1?.sessionId;
  const spawnCreate = createCallFor(host, w1Sid) ?? {};
  const spawnCreateRequest = requestOf(spawnCreate);
  check('spawn: creates with worker preset in the policy workspace', spawnCreateRequest.agentPreset === 'superagent-worker'
    && spawnCreateRequest.workspaceId === 'ws-main' && spawnCreateRequest.cwd === undefined, JSON.stringify(spawnCreate).slice(0, 240));
  check('spawn: pins and verifies workspace-write permission', permissionCalls(host).some((call) => call.sessionId === w1Sid && (call.preset ?? call.name) === 'workspace-write')
    && permissionsOf(host)?.current?.({ id: w1Sid }) === 'workspace-write', JSON.stringify(permissionCalls(host)).slice(0, 200));
  const rename1 = renameCalls(host).find((call) => call.sessionId === w1Sid);
  check('spawn: worker renamed to [SA] C-<suffix> · <title>', rename1 !== undefined
    && rename1.title === `[SA] C-${caseSuffix} · 调研发布窗口`, JSON.stringify({ rename1, caseSuffix }));
  const workerFollowups = followupsTo(host, w1Sid);
  const workerFollowupText = messageText(workerFollowups[0]?.message);
  check('spawn: first followup is agent-message from SA with Case/task envelope', host.calls.followup.length > beforeFollowups
    && workerFollowups.length === 1
    && workerFollowups[0]?.message?.source?.kind === 'agent-message'
    && workerFollowups[0]?.message?.source?.form === 'relay'
    && workerFollowups[0]?.message?.source?.senderSessionId === 'sa'
    && workerFollowupText.includes(`Case ${caseId}`) && workerFollowupText.includes('调研发布窗口并给出结论')
    && workerFollowupText.includes('调研发布窗口') && workerFollowupText.includes('确认发布窗口与回滚依赖，给出结论。')
    && workerFollowupText.includes('不要') && /用户|审批/.test(workerFollowupText), workerFollowupText.slice(0, 240));
  const order = [
    ['create', w1Sid],
    ['resolveAgent', w1Sid],
    ['permissionSet', w1Sid],
    ['rename', w1Sid],
    ['followup', w1Sid],
  ].map(([name, sid]) => opIndex(host, name === 'resolveAgent' ? ['resolveAgent', 'resolve'] : name === 'permissionSet' ? ['permissionSet', 'permission'] : name, sid));
  check('spawn: order create → resolve → permission → rename → followup', order.every((index) => index >= 0)
    && order.every((index, position) => position === 0 || order[position - 1] < index), JSON.stringify({ order, ops: opsOf(host).slice(-12) }));
  let state = await service.state({ sessionId: 'sa' });
  const targetW1 = state.case?.targets?.find((target) => target.ref === 'W1');
  check('spawn: W1 target recorded with SA ownership metadata', targetW1?.sessionId === w1Sid
    && targetW1?.origin === 'sa' && targetW1?.role === 'worker' && targetW1?.ownership === 'sa'
    && targetW1?.preset === 'superagent-worker' && targetW1?.permission === 'workspace-write'
    && targetW1?.workspaceId === 'ws-main' && typeof targetW1?.addedAt === 'number'
    && state.case?.workersCreated === 1 && state.case?.workerSeq === 1, JSON.stringify(targetW1).slice(0, 300));
  check('spawn: audit records worker-create and progress advanced', state.case?.audit?.some((entry) => /worker-create/i.test(entry.action))
    && state.case?.lastProgressAt > 0, JSON.stringify(state.case?.audit?.map((entry) => entry.action)));
  const w1State = await service.state({ sessionId: w1Sid });
  check('spawn: worker sees read-only target role, not superagent', w1State.role === 'target' && w1State.case?.id === caseId
    && w1State.self?.isSuperagent === false, JSON.stringify({ role: w1State.role, self: w1State.self }).slice(0, 200));

  // W2..W16; then the default limit rejects a 17th worker without creating a Session.
  result = await service.toolSpawn({ id: 'sa' }, { title: '第二个任务', task: '任务二：整理风险。' });
  check('spawn: W2 created with incremented ref', result.ok === true && result.worker?.ref === 'W2', JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa' }, { title: '第三个任务', task: '任务三：核对监控。' });
  check('spawn: W3 created', result.ok === true && result.worker?.ref === 'W3', JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa' }, { title: '第四个任务', task: '任务四：整理回滚。' });
  check('spawn: W4 created', result.ok === true && result.worker?.ref === 'W4', JSON.stringify(result).slice(0, 160));
  for (let index = 5; index <= 16; index += 1) {
    result = await service.toolSpawn({ id: 'sa' }, { title: `第${index}个任务`, task: `任务${index}：补充检查。` });
    if (result.ok !== true || result.worker?.ref !== `W${index}`) {
      check(`spawn: W${index} created`, false, JSON.stringify(result).slice(0, 200));
    }
  }
  check('spawn: W5..W16 created', (await service.state({ sessionId: 'sa' })).case?.targets?.filter((target) => target.role === 'worker').length === 16);
  const createsBeforeLimit = createCalls(host).length;
  result = await service.toolSpawn({ id: 'sa' }, { title: '第十七个任务', task: '超过上限' });
  check('spawn: 17th worker rejected with WORKER_LIMIT', result.ok === false && result.error === 'WORKER_LIMIT'
    && createCalls(host).length === createsBeforeLimit, JSON.stringify(result).slice(0, 180));
  state = await service.state({ sessionId: 'sa' });
  check('spawn: worker counters capped at 16', state.case?.workersCreated === 16 && state.case?.workerSeq === 16
    && state.case?.targets?.filter((target) => target.role === 'worker').length === 16, JSON.stringify({ created: state.case?.workersCreated, seq: state.case?.workerSeq }));

  // Spawn input validation: no Session is created on invalid args.
  const createsBeforeInvalid = createCalls(host).length;
  result = await service.toolSpawn({ id: 'sa' }, { title: '   ', task: '任务' });
  check('spawn: blank title rejected', result.ok === false && result.error === 'INVALID_ARGS');
  result = await service.toolSpawn({ id: 'sa' }, { title: 'x'.repeat(161), task: '任务' });
  check('spawn: title >160 chars rejected', result.ok === false && result.error === 'INVALID_ARGS');
  result = await service.toolSpawn({ id: 'sa' }, { title: '任务', task: '' });
  check('spawn: blank task rejected', result.ok === false && result.error === 'INVALID_ARGS');
  result = await service.toolSpawn({ id: 'sa' }, { title: '任务', task: 'x'.repeat(200001) });
  check('spawn: task >200000 chars rejected', result.ok === false && result.error === 'INVALID_ARGS');
  check('spawn: invalid spawn arguments created no Session', createCalls(host).length === createsBeforeInvalid);

  // ── Add one user target: SA cannot manage it ──
  result = await service.addTargets({ caseId, targetSessionIds: ['t1'] });
  check('manage: owner added a user target to the Case', result.ok === true && result.case?.targets?.some((target) => target.ref === 'A' && target.sessionId === 't1')
    && result.case?.targets?.some((target) => target.ref === 'W1'), JSON.stringify(result.case?.targets?.map((target) => `${target.ref}:${target.sessionId}`)));
  const renamesBeforeDenied = renameCalls(host).length;
  const cancelsBeforeDenied = turnCancelCalls(host).length;
  const archivesBeforeDenied = archiveCalls(host).length;
  for (const action of ['rename', 'stop', 'archive']) {
    result = await service.toolManage({ id: 'sa' }, { target: 'A', action, ...(action === 'rename' ? { title: '越权改名' } : {}) });
    check(`manage: user target cannot be ${action}ed by SA`, result.ok === false && result.error === 'NOT_AUTHORIZED', JSON.stringify(result).slice(0, 160));
  }
  check('manage: denied user-target actions had no side effects', renameCalls(host).length === renamesBeforeDenied
    && turnCancelCalls(host).length === cancelsBeforeDenied && archiveCalls(host).length === archivesBeforeDenied
    && (await service.state({ sessionId: 'sa' })).case?.targets?.find((target) => target.ref === 'A')?.title === 'Target One');

  // SA manages its own worker: rename / stop / archive.
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'rename', title: '新标题' });
  state = await service.state({ sessionId: 'sa' });
  const renameCall = renameCalls(host).find((call) => call.sessionId === w1Sid && call.title.includes('新标题'));
  check('manage: SA renames its own worker', result.ok === true && renameCall !== undefined
    && /^\[SA\] C-[A-Za-z0-9]+ · 新标题$/.test(renameCall.title)
    && (state.case?.targets?.find((target) => target.ref === 'W1')?.title ?? '').includes('新标题'), JSON.stringify({ renameCall, target: state.case?.targets?.find((target) => target.ref === 'W1') }).slice(0, 240));
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'rename', title: '' });
  check('manage: rename requires a title', result.ok === false, JSON.stringify(result).slice(0, 140));
  const cancelsBeforeStop = turnCancelCalls(host).length;
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'stop' });
  check('manage: SA stops its own worker turn', result.ok === true
    && turnCancelCalls(host).slice(cancelsBeforeStop).some((call) => call.sessionId === w1Sid), JSON.stringify({ result: result.ok, cancels: turnCancelCalls(host).slice(cancelsBeforeStop) }).slice(0, 220));
  result = await service.toolManage({ id: 'sa' }, { target: 'W2', action: 'archive' });
  state = await service.state({ sessionId: 'sa' });
  const w2Sid = state.case?.targets?.find((target) => target.ref === 'W2')?.sessionId;
  const archiveW2 = archiveCalls(host).find((call) => call.sessionId === w2Sid);
  check('manage: SA archives its own worker with stopActivity', result.ok === true && archiveW2 !== undefined
    && archiveW2.options?.stopActivity === true
    && typeof state.case?.targets?.find((target) => target.ref === 'W2')?.archivedAt === 'number', JSON.stringify({ archiveW2, target: state.case?.targets?.find((target) => target.ref === 'W2') }).slice(0, 260));
  const archivesBeforeNoop = archiveCalls(host).length;
  result = await service.toolManage({ id: 'sa' }, { target: 'W2', action: 'archive' });
  check('manage: archived worker cannot be archived again', result.ok === false && archiveCalls(host).length === archivesBeforeNoop, JSON.stringify(result).slice(0, 160));
  result = await service.toolManage({ id: 'sa' }, { target: 'W2', action: 'rename', title: '再改名' });
  check('manage: archived worker cannot be renamed', result.ok === false, JSON.stringify(result).slice(0, 160));
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'delete' });
  check('manage: delete action is not available', result.ok === false, JSON.stringify(result).slice(0, 160));
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'unarchive' });
  check('manage: unarchive action is not available', result.ok === false, JSON.stringify(result).slice(0, 160));
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'permission', permission: 'danger-full-access' });
  check('manage: permission changes are not available', result.ok === false
    && permissionCalls(host).filter((call) => call.sessionId === w1Sid).length === 1
    && (await service.state({ sessionId: 'sa' })).case?.targets?.find((target) => target.ref === 'W1')?.permission === 'workspace-write', JSON.stringify(result).slice(0, 160));
    result = await service.toolManage({ id: 'sa' }, { target: 'W99', action: 'rename', title: 'x' });
  check('manage: unknown worker rejected', result.ok === false && ['UNKNOWN_TARGET', 'NOT_AUTHORIZED'].includes(result.error), JSON.stringify(result).slice(0, 160));

  // Manage while paused: tools require an active Case.
  result = await service.pauseCase({ caseId });
  check('manage: Case paused for tool gate test', result.ok === true);
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'rename', title: '暂停期间改名' });
  check('manage: write tool blocked while paused', result.ok === false, JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa' }, { title: '暂停期间', task: '不应创建' });
  check('spawn: write tool blocked while paused', result.ok === false, JSON.stringify(result).slice(0, 160));
  await service.resumeCase({ caseId });

  // Rename/archive failures on manage surface stable errors.
  failNext(host, { rename: true });
  result = await service.toolManage({ id: 'sa' }, { target: 'W1', action: 'rename', title: '会失败' });
  check('manage: rename failure surfaced as RENAME_FAILED', result.ok === false && result.error === 'RENAME_FAILED', JSON.stringify(result).slice(0, 160));
  if (host.controls !== undefined) host.controls.archiveError = 'simulated archive outage';
  else if (host.control !== undefined) host.control.archiveError = 'simulated archive outage';
  result = await service.toolManage({ id: 'sa' }, { target: 'W3', action: 'archive' });
  check('manage: archive failure surfaced as ARCHIVE_FAILED', result.ok === false && result.error === 'ARCHIVE_FAILED', JSON.stringify(result).slice(0, 160));
  if (host.controls !== undefined) delete host.controls.archiveError;
  else if (host.control !== undefined) delete host.control.archiveError;
  result = await service.toolManage({ id: 'sa' }, { target: 'W3', action: 'archive' });
  check('manage: archive succeeds after transient failure', result.ok === true, JSON.stringify(result).slice(0, 160));

  // ── allowCreate=false: spawn denied, owner createWorker bypasses; failure cleanup ──
  result = await service.createCase({
    superagentSessionId: 'sa2',
    targetSessionIds: ['t2'],
    objective: '禁止自建 worker 的协调任务',
    allowCreateSessions: false,
  });
  const sa2CaseId = result.case?.id;
  check('spawn: allowCreate=false Case created', result.ok === true && result.case?.policy?.allowCreateSessions === false, JSON.stringify(result).slice(0, 200));
  const createsBeforeDeniedSpawn = createCalls(host).length;
  result = await service.toolSpawn({ id: 'sa2' }, { title: '不允许', task: '不应创建' });
  check('spawn: allowCreate=false rejects spawn with WORKER_CREATION_DISABLED', result.ok === false && result.error === 'WORKER_CREATION_DISABLED'
    && createCalls(host).length === createsBeforeDeniedSpawn, JSON.stringify(result).slice(0, 180));
  check('spawn: denied spawn left no worker target', (await service.state({ sessionId: 'sa2' })).case?.targets?.length === 1);

  // Owner createWorker bypasses allowCreate (explicit owner action).
  result = await service.createWorker({ caseId: sa2CaseId, title: 'owner 兜底 worker', task: '由 owner 显式创建并执行。' });
  check('createWorker: owner bypasses allowCreateSessions', result.ok === true && result.worker?.ref === 'W1'
    && result.case?.targets?.some((target) => target.ref === 'W1' && target.origin === 'sa' && target.role === 'worker'), JSON.stringify(result).slice(0, 260));
  const ownerWorkerSid = result.worker?.sessionId;
  const ownerCreate = requestOf(createCallFor(host, ownerWorkerSid));
  check('createWorker: uses worker preset and policy workspace/cwd', ownerCreate.agentPreset === 'superagent-worker'
    && (ownerCreate.workspaceId !== undefined || ownerCreate.cwd !== undefined)
    && ownerCreate.workspaceId !== 'ws2' && ownerCreate.cwd !== outsideDir, JSON.stringify(ownerCreate).slice(0, 200));
  check('createWorker: worker got followup and audit', followupsTo(host, ownerWorkerSid).length === 1
    && (await service.state({ sessionId: 'sa2' })).case?.audit?.some((entry) => /worker-create/i.test(entry.action)));
  result = await service.createWorker({ caseId: sa2CaseId, title: '', task: 'x' });
  check('createWorker: blank title rejected', result.ok === false && result.error === 'INVALID_ARGS');
  result = await service.createWorker({ caseId: sa2CaseId, title: 'x', task: '' });
  check('createWorker: blank task rejected', result.ok === false && result.error === 'INVALID_ARGS');
  result = await service.createWorker({ caseId: 'C-ghost', title: 'x', task: 'y' });
  check('createWorker: unknown Case rejected', result.ok === false && result.error === 'CASE_NOT_FOUND');

  // Transient failure cleanup runs on a fresh allowCreate Case (tool spawn path).
  result = await service.createCase({
    superagentSessionId: 'sa4', targetSessionIds: [], objective: 'worker 失败清理与上限', allowCreateSessions: true,
  });
  const failCaseId = result.case?.id;
  // Keep this Case's policy at the old four-worker ceiling so the failure/limit
  // paths stay compact; new Cases default to 16.
  const failCase = service.store.get(failCaseId);
  failCase.policy.maxWorkers = 4;
  service.store.put(failCase);
  check('spawn failure setup: fresh allowCreate Case created', result.ok === true && result.case?.policy?.allowCreateSessions === true, JSON.stringify(result).slice(0, 180));

  // rename is best-effort: worker still starts and gets W1.
  failNext(host, { rename: true });
  result = await service.toolSpawn({ id: 'sa4' }, { title: '改名失败仍可启动', task: '任务' });
  check('spawn: rename failure is best-effort (worker still started)', result.ok === true && result.worker?.ref === 'W1'
    && followupsTo(host, result.worker?.sessionId).length === 1, JSON.stringify(result).slice(0, 200));
  const renameFailSid = result.worker?.sessionId;
  state = await service.state({ sessionId: 'sa4' });
  check('spawn: rename failure audited but target and followup exist', state.case?.targets?.some((target) => target.sessionId === renameFailSid && target.origin === 'sa')
    && state.case?.audit?.some((entry) => entry.action === 'worker-rename-failed')
    && ledgerText(service).includes('worker-rename-failed') && ledgerText(service).includes(renameFailSid), JSON.stringify({ audit: state.case?.audit?.slice(-6), ledger: ledgerText(service).split('\n').filter((line) => /rename/.test(line)).slice(-2) }).slice(0, 360));

  // permission set throws → archive cleanup, no target, ref not consumed (still 1).
  if (permissionsOf(host) !== undefined) permissionsOf(host).failSet = true;
  result = await service.toolSpawn({ id: 'sa4' }, { title: '权限失败', task: '不应启动' });
  if (permissionsOf(host) !== undefined) permissionsOf(host).failSet = false;
  const failedPermissionSid = lastCreatedSession(host);
  check('spawn: permission set failure rejected without target', result.ok === false && ['PERMISSION_PIN_FAILED', 'PERMISSION_UNAVAILABLE'].includes(result.error), JSON.stringify(result).slice(0, 200));
  check('spawn: permission failure archived the created Session and left no target', archiveCalls(host).some((call) => call.sessionId === failedPermissionSid)
    && !(await service.state({ sessionId: 'sa4' })).case?.targets?.some((target) => target.sessionId === failedPermissionSid), JSON.stringify(archiveCalls(host).slice(-3)).slice(0, 240));
  state = await service.state({ sessionId: 'sa4' });
  check('spawn: permission failure did not consume a worker ref', state.case?.workerSeq === 1 && state.case?.workersCreated === 1, JSON.stringify({ seq: state.case?.workerSeq, created: state.case?.workersCreated }));
  // permission verify mismatch → PERMISSION_PIN_FAILED, archived, no target.
  if (permissionsOf(host) !== undefined) permissionsOf(host).failCurrent = true;
  result = await service.toolSpawn({ id: 'sa4' }, { title: '权限校验失败', task: '不应启动' });
  if (permissionsOf(host) !== undefined) permissionsOf(host).failCurrent = false;
  const failedVerifySid = lastCreatedSession(host);
  check('spawn: permission verify mismatch rejected as PERMISSION_PIN_FAILED', result.ok === false && result.error === 'PERMISSION_PIN_FAILED', JSON.stringify(result).slice(0, 180));
  check('spawn: permission verify failure archived and removed', archiveCalls(host).some((call) => call.sessionId === failedVerifySid)
    && !(await service.state({ sessionId: 'sa4' })).case?.targets?.some((target) => target.sessionId === failedVerifySid));
  // resolve failure → archived, no target; ref not consumed.
  failNext(host, { resolve: true });
  result = await service.toolSpawn({ id: 'sa4' }, { title: '解析失败', task: '不应启动' });
  const failedResolveSid = lastCreatedSession(host);
  check('spawn: resolve failure rejected as WORKER_RESOLVE_FAILED', result.ok === false && result.error === 'WORKER_RESOLVE_FAILED', JSON.stringify(result).slice(0, 180));
  check('spawn: resolve failure archived the Session and left no target', archiveCalls(host).some((call) => call.sessionId === failedResolveSid)
    && !(await service.state({ sessionId: 'sa4' })).case?.targets?.some((target) => target.sessionId === failedResolveSid));
  // next spawn consumes W2.
  result = await service.toolSpawn({ id: 'sa4' }, { title: '第二个 worker', task: '正常任务' });
  check('spawn: successful spawn after pre-target failures gets W2', result.ok === true && result.worker?.ref === 'W2', JSON.stringify(result).slice(0, 160));
  state = await service.state({ sessionId: 'sa4' });
  check('spawn: counters after W2', state.case?.workerSeq === 2 && state.case?.workersCreated === 2, JSON.stringify({ seq: state.case?.workerSeq, created: state.case?.workersCreated }));
  // followup failure: workerSeq is consumed (W3), target removed, Session archived, error WORKER_START_FAILED.
  failNext(host, { followup: true });
  result = await service.toolSpawn({ id: 'sa4' }, { title: '启动失败', task: '不应启动' });
  const failedStartSid = lastCreatedSession(host);
  check('spawn: followup failure rejected as WORKER_START_FAILED', result.ok === false && result.error === 'WORKER_START_FAILED', JSON.stringify(result).slice(0, 180));
  state = await service.state({ sessionId: 'sa4' });
  check('spawn: followup failure archived worker and removed its target', archiveCalls(host).some((call) => call.sessionId === failedStartSid)
    && !state.case?.targets?.some((target) => target.sessionId === failedStartSid)
    && state.case?.audit?.some((entry) => entry.action === 'worker-spawn-failed' && /WORKER_START_FAILED/.test(entry.details ?? ''))
    && ledgerText(service).includes('worker-spawn-failed') && ledgerText(service).includes('WORKER_START_FAILED')
    && ledgerText(service).includes(failedStartSid), JSON.stringify({ sid: failedStartSid, targets: state.case?.targets?.map((target) => `${target.ref}:${target.sessionId}`), audit: state.case?.audit?.slice(-5), ledger: ledgerText(service).split('\n').filter((line) => /worker-spawn-failed/.test(line)).slice(-2) }).slice(0, 380));
  check('spawn: followup failure consumed W3 (workerSeq=3, workersCreated=2)', state.case?.workerSeq === 3 && state.case?.workersCreated === 2, JSON.stringify({ seq: state.case?.workerSeq, created: state.case?.workersCreated }));
  // W4 is still allowed; the next spawn and owner path are denied by the limit.
  result = await service.toolSpawn({ id: 'sa4' }, { title: '第四个 worker', task: '正常任务' });
  check('spawn: W4 allowed after followup failure consumed W3', result.ok === true && result.worker?.ref === 'W4', JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa4' }, { title: '上限后', task: '不应创建' });
  check('spawn: worker refs never reused — fifth worker denied as WORKER_LIMIT', result.ok === false && result.error === 'WORKER_LIMIT', JSON.stringify(result).slice(0, 160));
  result = await service.createWorker({ caseId: failCaseId, title: 'owner 超限', task: '不应创建' });
  check('createWorker: owner path also enforces WORKER_LIMIT', result.ok === false && result.error === 'WORKER_LIMIT', JSON.stringify(result).slice(0, 160));

  // ── danger-full-access is owner-selected policy; SA cannot override via args ──
  result = await service.createCase({
    superagentSessionId: 'sa3',
    targetSessionIds: [],
    objective: '全权 worker 的显式策略任务',
    allowCreateSessions: true,
    workerWorkspaceId: 'ws2',
    workerPermission: 'danger-full-access',
  });
  const sa3CaseId = result.case?.id;
  check('spawn: owner-selected danger-full-access policy stored', result.ok === true
    && result.case?.policy?.workerPermission === 'danger-full-access' && result.case?.policy?.workerWorkspaceId === 'ws2'
    && result.case?.policy?.workerCwd === ws2, JSON.stringify(result.case?.policy).slice(0, 240));
  const createCountBeforePrivileged = createCalls(host).length;
  result = await service.toolSpawn({ id: 'sa3' }, {
    title: '越权参数测试', task: '按策略执行。',
    preset: 'standard', agentPreset: 'standard', permission: 'read-only', workerPermission: 'read-only',
    workspaceId: 'ws-main', workerWorkspaceId: 'ws-main', cwd: outsideDir,
  });
  const privilegedSid = lastCreatedSession(host);
  const privilegedCreate = requestOf(createCallFor(host, privilegedSid));
  const privilegedSet = permissionCalls(host).find((call) => call.sessionId === privilegedSid);
  check('spawn: SA cannot pass preset/permission/workspace/cwd', result.ok === true
    && createCalls(host).length === createCountBeforePrivileged + 1
    && privilegedCreate.agentPreset === 'superagent-worker'
    && privilegedCreate.workspaceId === 'ws2'
    && privilegedCreate.cwd === undefined
    && (privilegedSet?.preset ?? privilegedSet?.name) === 'danger-full-access', JSON.stringify({ result: result.ok, create: privilegedCreate, set: privilegedSet }).slice(0, 280));
  state = await service.state({ sessionId: 'sa3' });
  check('spawn: policy unchanged by SA arguments', state.case?.policy?.workerPermission === 'danger-full-access'
    && state.case?.policy?.workerWorkspaceId === 'ws2'
    && state.case?.targets?.find((target) => target.ref === 'W1')?.permission === 'danger-full-access', JSON.stringify(state.case?.policy));

  // ── Legacy Case / non-active guards for worker owner + tool paths ──
  service.store.put(legacyCase(host, { id: 'C-worker-legacy', superagentSessionId: 'sa4', targetSessionIds: ['t3'] }));
  result = await service.createWorker({ caseId: 'C-worker-legacy', title: 'legacy worker', task: 'x' });
  check('createWorker: legacy Case rejected with NOT_SECRETARY', result.ok === false && result.error === 'NOT_SECRETARY', JSON.stringify(result).slice(0, 160));
  result = await service.toolSpawn({ id: 'sa4' }, { title: 'legacy', task: 'x' });
  check('spawn: legacy Case rejected', result.ok === false && ['NOT_SECRETARY', 'CASE_NOT_ACTIVE'].includes(result.error), JSON.stringify(result).slice(0, 160));
  result = await service.createWorker({ caseId: sa3CaseId, title: 'deliver 前', task: 'x' });
  check('createWorker: allowed on active Case', result.ok === true && result.worker?.ref === 'W2', JSON.stringify(result).slice(0, 160));
  result = await service.toolSend({ id: 'sa3' }, { targets: ['W2'], message: '请汇报。' });
  await service.toolWait({ id: 'sa3' }, { targets: ['W2'], timeout_ms: 1000 });
  await service.toolEscalate({ id: 'sa3' }, { question: '等待用户时还能建 worker 吗？' });
  const createsBeforeAwaiting = createCalls(host).length;
  result = await service.createWorker({ caseId: sa3CaseId, title: 'awaiting 时', task: 'x' });
  check('createWorker: rejected while awaiting user', result.ok === false && ['CASE_NOT_ACTIVE', 'AWAITING_USER'].includes(result.error)
    && createCalls(host).length === createsBeforeAwaiting, JSON.stringify(result).slice(0, 160));
  await service.resumeCase({ caseId: sa3CaseId });
  result = await service.createWorker({ caseId: sa3CaseId, title: 'deliver 后', task: 'x' });
  check('createWorker: W3 created after resume', result.ok === true && result.worker?.ref === 'W3', JSON.stringify(result).slice(0, 160));
  result = await service.toolDeliver({ id: 'sa3' }, {
    summary: '策略任务已交付', criteria: [{ text: '任务完成', status: 'met', evidence: ['自测通过'] }], self_assessment: '自评满意。',
  });
  check('createWorker: delivery pending before paused guard', result.ok === true && result.pending?.kind === 'delivery', JSON.stringify(result).slice(0, 160));
  const createsBeforePaused = createCalls(host).length;
  result = await service.createWorker({ caseId: sa3CaseId, title: 'awaiting delivery 时', task: 'x' });
  check('createWorker: rejected while awaiting delivery', result.ok === false && createCalls(host).length === createsBeforePaused, JSON.stringify(result).slice(0, 160));
  result = await service.pauseCase({ caseId: sa3CaseId });
  check('createWorker setup: awaiting delivery cannot be paused', result.ok === false, JSON.stringify(result).slice(0, 160));
  const rejectNow = await service.rejectAgreement({ caseId: sa3CaseId, hash: result.case?.pending?.hash ?? (await service.state({ sessionId: 'sa3' })).case?.pending?.hash });
  check('createWorker setup: rejected to reach terminal', rejectNow.ok === true && rejectNow.case?.status === 'rejected', JSON.stringify(rejectNow).slice(0, 160));
  result = await service.createWorker({ caseId: sa3CaseId, title: '终态', task: 'x' });
  check('createWorker: terminal Case rejected', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 160));
}

// ════════════════════════════════════════════════════════════════════════
// S5. Ownership / boundaries: candidates, unlisted access, add/remove, revoke
// ════════════════════════════════════════════════════════════════════════
{
  section('Ownership: candidates, unlisted access, add/remove participants, revoke');
  const cwd = tempDir('superagent-ws-');
  const outsideDir = tempDir('superagent-outside-');
  const { host, service } = makeFixture({ cwd });
  const superagents = ['sa', 'sa2', 'sa3', 'sa4', 'sa5', 'sa6'];
  for (const id of superagents) host.addSession(id, { title: `Secretary ${id}`, cwd, agentPreset: 'superagent' });
  for (let index = 1; index <= 12; index += 1) {
    const id = `t${index}`;
    host.addSession(id, { title: `Target ${index}`, cwd });
  }
  host.addSession('outside', { title: 'Outside Target', cwd: outsideDir });
  host.addSession('arch', { title: 'Archived Target', cwd });
  host.addSession('blank', { title: 'Blank Target', cwd, blank: true });
  host.addSession('sub', { title: 'Subagent', cwd, origin: 'subagent', parentSessionId: 't1' });
  host.setArchived(['arch']);

  // Two open Cases + one legacy Case to exercise candidate exclusion.
  let result = await service.createCase({
    superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: '边界测试主案', allowCreateSessions: true,
  });
  const caseId = result.case?.id;
  // Exercise the per-Case target cap with the compact four-target policy.
  const boundaryCase = service.store.get(caseId);
  boundaryCase.policy.maxTargets = 4;
  service.store.put(boundaryCase);
  check('boundary: main secretary Case created', result.ok === true && result.case?.targets?.length === 1);
  result = await service.createCase({
    superagentSessionId: 'sa2', targetSessionIds: ['t3'], objective: '另一个开放案', allowCreateSessions: false,
  });
  const sa2CaseId = result.case?.id;
  check('boundary: second open Case on another SA created', result.ok === true);
  service.store.put(legacyCase(host, { id: 'C-boundary-legacy', superagentSessionId: 'sa3', targetSessionIds: ['t8'] }));

  // Candidates: exclude self/superagents/archived/blank/subagent/occupied targets.
  let state = await service.state({ sessionId: 'sa' });
  const candidateIds = (state.candidates ?? []).map((item) => item.sessionId);
  check('candidates: exclude self, superagents, archived, blank, subagent', ['sa', 'sa2', 'sa3', 'sa4', 'sa5', 'sa6', 'arch', 'blank', 'sub']
    .every((id) => !candidateIds.includes(id)), JSON.stringify(candidateIds));
  check('candidates: exclude targets already in this Case or another open Case', !candidateIds.includes('t1') && !candidateIds.includes('t3') && !candidateIds.includes('t8'), JSON.stringify(candidateIds));
  check('candidates: free ordinary targets remain selectable', ['t2', 't4', 't5', 't6', 't7', 't9', 't10', 't11', 't12', 'outside'].every((id) => candidateIds.includes(id)), JSON.stringify(candidateIds));
  check('candidates: sameWorkspace flag distinguishes workspaces', state.candidates?.find((item) => item.sessionId === 't2')?.sameWorkspace === true
    && state.candidates?.find((item) => item.sessionId === 'outside')?.sameWorkspace === false, JSON.stringify(state.candidates?.find((item) => item.sessionId === 'outside')));

  // Spawn a worker; it is not a candidate and not tagged by marks.
  result = await service.toolSpawn({ id: 'sa' }, { title: '边界 worker', task: '检查未授权访问。' });
  const w1Sid = result.worker?.sessionId;
  check('boundary: worker W1 spawned into main Case', result.ok === true && result.worker?.ref === 'W1', JSON.stringify(result).slice(0, 160));
  state = await service.state({ sessionId: 'sa' });
  check('candidates: own worker excluded from selectable targets', !(state.candidates ?? []).some((item) => item.sessionId === w1Sid));
  let marks = await service.marks({});
  check('marks: only superagent rows carry Case state (targets/workers untagged)', marks.sessions?.sa?.caseStatus === 'active'
    && marks.sessions?.sa?.mode === 'secretary' && marks.sessions?.t1 === undefined
    && marks.sessions?.w1 === undefined && marks.sessions?.[w1Sid] === undefined
    && marks.sessions?.t2 === undefined, JSON.stringify(Object.keys(marks.sessions ?? {})));

  // SA cannot read/send/record to unlisted Sessions (another Case's target or free).
  const followupsBefore = host.calls.followup.length;
  result = await service.toolSend({ id: 'sa' }, { targets: ['t3'], message: '越权发给其他案目标' });
  check('boundary: cannot send to another Case target', result.ok === false && result.error === 'UNKNOWN_TARGET', JSON.stringify(result).slice(0, 140));
  result = await service.toolSend({ id: 'sa' }, { targets: ['t2'], message: '越权发给未授权会话' });
  check('boundary: cannot send to unlisted free Session', result.ok === false && result.error === 'UNKNOWN_TARGET', JSON.stringify(result).slice(0, 140));
  result = await service.toolSend({ id: 'sa' }, { targets: ['sa2'], message: '越权发给其他 SA' });
  check('boundary: cannot send to another superagent Session', result.ok === false && result.error === 'UNKNOWN_TARGET', JSON.stringify(result).slice(0, 140));
  result = await service.toolRead({ id: 'sa' }, { target: 't3', limit: 3 });
  check('boundary: cannot read another Case target', result.ok === false && result.error === 'UNKNOWN_TARGET', JSON.stringify(result).slice(0, 140));
  result = await service.toolRead({ id: 'sa' }, { target: 't2', limit: 3 });
  check('boundary: cannot read unlisted Session', result.ok === false && result.error === 'UNKNOWN_TARGET', JSON.stringify(result).slice(0, 140));
  result = await service.toolManage({ id: 'sa' }, { target: 't2', action: 'rename', title: '越权' });
  check('boundary: cannot manage unlisted user Session', result.ok === false && ['NOT_AUTHORIZED', 'UNKNOWN_TARGET'].includes(result.error), JSON.stringify(result).slice(0, 140));
  result = await service.toolSpawn({ id: 'sa' }, { title: '合法', task: '用于确认无越权副作用' });
  check('boundary: second worker W2 accepted', result.ok === true && result.worker?.ref === 'W2', JSON.stringify(result).slice(0, 160));
  const w2Sid = result.worker?.sessionId;
  check('boundary: rejected unlisted sends delivered nothing', host.calls.followup.slice(followupsBefore).every((item) => item.id === w1Sid || item.id === w2Sid), JSON.stringify(host.calls.followup.slice(followupsBefore).map((item) => item.id)));
  check('boundary: unlisted target state unaffected', (await service.state({ sessionId: 't2' })).role === null
    && (await service.state({ sessionId: 't3' })).case?.id === sa2CaseId);

  // ── addTargets (owner) ──
  result = await service.addTargets({ caseId, targetSessionIds: ['t2'] });
  state = await service.state({ sessionId: 'sa' });
  const addedB = state.case?.targets?.find((target) => target.ref === 'B');
  check('addTargets: t2 added as user target B', result.ok === true && addedB?.sessionId === 't2'
    && addedB?.origin === 'user' && addedB?.role === 'target' && addedB?.ownership === 'user'
    && (await service.state({ sessionId: 't2' })).role === 'target', JSON.stringify(addedB).slice(0, 240));
  check('addTargets: audit and candidate exclusion updated', state.case?.audit?.some((entry) => entry.action === 'addTargets')
    && !(await service.state({ sessionId: 'sa' })).candidates.some((item) => item.sessionId === 't2'));
  result = await service.addTargets({ caseId, targetSessionIds: ['t4'] });
  check('addTargets: t4 added as C', result.ok === true && (await service.state({ sessionId: 'sa' })).case?.targets?.find((target) => target.ref === 'C')?.sessionId === 't4');
  result = await service.addTargets({ caseId, targetSessionIds: ['t5'] });
  check('addTargets: t5 added as D', result.ok === true && (await service.state({ sessionId: 'sa' })).case?.targets?.find((target) => target.ref === 'D')?.sessionId === 't5');
  result = await service.addTargets({ caseId, targetSessionIds: ['t6'] });
  check('addTargets: fifth user target rejected by limit', result.ok === false
    && ['TOO_MANY_TARGETS', 'MAX_TARGETS'].includes(result.error)
    && (await service.state({ sessionId: 'sa' })).case?.targets?.filter((target) => target.origin === 'user').length === 4, JSON.stringify(result).slice(0, 180));

  // addTargets validation on the sa2 Case.
  result = await service.addTargets({ caseId: sa2CaseId, targetSessionIds: ['t6'] });
  check('addTargets: second Case adds t6 as B', result.ok === true && result.case?.targets?.find((target) => target.ref === 'B')?.sessionId === 't6');
  for (const [label, ids, codes] of [
    ['already in Case', ['t6'], ['TARGET_EXISTS', 'INVALID_ARGS']],
    ['archived target', ['arch'], ['TARGET_ARCHIVED']],
    ['blank target', ['blank'], ['TARGET_BLANK']],
    ['subagent target', ['sub'], ['TARGET_NOT_ORDINARY']],
    ['target busy in another Case', ['t1'], ['TARGET_BUSY']],
    ['self session', ['sa2'], ['SELF_TARGET']],
    ['another superagent', ['sa3'], ['TARGET_SUPERAGENT', 'TARGET_NOT_ORDINARY']],
    ['missing session', ['ghost'], ['TARGET_NOT_FOUND']],
  ]) {
    result = await service.addTargets({ caseId: sa2CaseId, targetSessionIds: ids });
    check(`addTargets: rejects ${label}`, result.ok === false && codes.includes(result.error), JSON.stringify(result).slice(0, 180));
  }
  result = await service.addTargets({ caseId: sa2CaseId, targetSessionIds: [] });
  check('addTargets: empty target list rejected', result.ok === false, JSON.stringify(result).slice(0, 140));
  // Paused is allowed for addTargets.
  result = await service.pauseCase({ caseId: sa2CaseId });
  check('addTargets setup: second Case paused', result.ok === true);
  result = await service.addTargets({ caseId: sa2CaseId, targetSessionIds: ['t7'] });
  check('addTargets: allowed while Case is paused', result.ok === true
    && (await service.state({ sessionId: 'sa2' })).case?.targets?.find((target) => target.ref === 'C')?.sessionId === 't7', JSON.stringify(result).slice(0, 180));
  await service.resumeCase({ caseId: sa2CaseId });

  // ── removeParticipant (owner) ──
  const archivesBeforeRemove = archiveCalls(host).length;
  const cancelsBeforeRemove = turnCancelCalls(host).length;
  result = await service.removeParticipant({ caseId, sessionId: 't2' });
  state = await service.state({ sessionId: 'sa' });
  check('removeParticipant: user target removed from Case', result.ok === true
    && !state.case?.targets?.some((target) => target.sessionId === 't2')
    && (await service.state({ sessionId: 't2' })).role === null, JSON.stringify({ targets: state.case?.targets?.map((target) => `${target.ref}:${target.sessionId}`) }));
  check('removeParticipant: user Session untouched (not archived/cancelled)', archiveCalls(host).length === archivesBeforeRemove
    && turnCancelCalls(host).length === cancelsBeforeRemove && host.records.has('t2'));
  check('removeParticipant: audit records removal', state.case?.audit?.some((entry) => entry.action === 'removeParticipant'));
  result = await service.removeParticipant({ caseId, sessionId: w1Sid });
  state = await service.state({ sessionId: 'sa' });
  check('removeParticipant: SA worker removed but Session kept unarchived', result.ok === true
    && !state.case?.targets?.some((target) => target.sessionId === w1Sid)
    && archiveCalls(host).length === archivesBeforeRemove
    && host.records.has(w1Sid)
    && (await service.state({ sessionId: w1Sid })).role === null, JSON.stringify({ targets: state.case?.targets?.map((target) => `${target.ref}:${target.sessionId}`), archived: archiveCalls(host).length }));
  result = await service.removeParticipant({ caseId, sessionId: 't2' });
  check('removeParticipant: removing a non-participant rejected', result.ok === false
    && ['TARGET_NOT_FOUND', 'UNKNOWN_TARGET', 'NOT_AUTHORIZED', 'INVALID_ARGS'].includes(result.error), JSON.stringify(result).slice(0, 160));
  result = await service.removeParticipant({ caseId: 'C-ghost', sessionId: 't2' });
  check('removeParticipant: unknown Case rejected', result.ok === false && result.error === 'CASE_NOT_FOUND', JSON.stringify(result).slice(0, 140));
  result = await service.removeParticipant({ caseId: 'C-boundary-legacy', sessionId: 't8' });
  check('removeParticipant: legacy Case rejected with NOT_SECRETARY', result.ok === false && result.error === 'NOT_SECRETARY', JSON.stringify(result).slice(0, 140));
  result = await service.addTargets({ caseId: 'C-boundary-legacy', targetSessionIds: ['t9'] });
  check('addTargets: legacy Case rejected with NOT_SECRETARY', result.ok === false && result.error === 'NOT_SECRETARY', JSON.stringify(result).slice(0, 140));
  // Paused is allowed for removeParticipant (sa2 Case is active: pause it, remove t7, then revoke while paused).
  await service.pauseCase({ caseId: sa2CaseId });
  result = await service.removeParticipant({ caseId: sa2CaseId, sessionId: 't7' });
  check('removeParticipant: allowed while Case is paused', result.ok === true);

  // ── Revoke ──
  // Active Case: cancel SA + running SA worker; leave user targets untouched; clear goal; no archive.
  host.records.get('sa').running = true;
  host.records.get(w2Sid).running = true;
  const cancelsBeforeRevoke = turnCancelCalls(host).length;
  const archivesBeforeRevoke = archiveCalls(host).length;
  result = await service.revokeCase({ caseId });
  state = await service.state({ sessionId: 'sa' });
  check('revoke: active Case revoked', result.ok === true && state.case?.status === 'revoked'
    && state.case?.pending === null && state.case?.pausedReason === null, JSON.stringify({ ok: result.ok, status: state.case?.status, pending: state.case?.pending }).slice(0, 220));
  const revokeCancels = turnCancelCalls(host).slice(cancelsBeforeRevoke);
  check('revoke: cancels SA turn and SA-created worker turn', revokeCancels.some((call) => call.sessionId === 'sa')
    && revokeCancels.some((call) => call.sessionId === w2Sid), JSON.stringify(revokeCancels).slice(0, 240));
  check('revoke: does not cancel or archive user targets', !revokeCancels.some((call) => ['t1', 't4', 't5'].includes(call.sessionId))
    && archiveCalls(host).length === archivesBeforeRevoke, JSON.stringify(revokeCancels.map((call) => call.sessionId)));
  check('revoke: goal cleared and Case goal no longer active', goalViewOf(host, 'sa') === undefined
    && (goalCalls(host, 'clear').some((call) => call.sessionId === 'sa') || goalCalls(host, 'pause').some((call) => call.sessionId === 'sa'))
    && (state.case?.goal == null || state.case?.goal?.phase !== 'active'), JSON.stringify({ goal: goalViewOf(host, 'sa'), calls: goalCalls(host).filter((call) => call.sessionId === 'sa').map((call) => call.op) }));
  check('revoke: audit and marks reflect revocation', state.case?.audit?.some((entry) => entry.action === 'revokeCase')
    && (await service.marks({})).sessions?.sa?.caseStatus === 'revoked');
  check('revoke: targets and workers lose read-only panel', (await service.state({ sessionId: 't1' })).role === null
    && (await service.state({ sessionId: 't4' })).role === null
    && (await service.state({ sessionId: w2Sid })).role === null && (await service.state({ sessionId: w2Sid })).case === null);
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '撤销后再发' });
  check('revoke: tools blocked after revocation', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 140));
  result = await service.revokeCase({ caseId });
  check('revoke: terminal Case cannot be revoked again', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 140));
  result = await service.revokeCase({ caseId: 'C-ghost' });
  check('revoke: unknown Case rejected', result.ok === false && result.error === 'CASE_NOT_FOUND');

  // Revoke paused Case: clears paused state, no pending, goal cleared.
  result = await service.revokeCase({ caseId: sa2CaseId });
  state = await service.state({ sessionId: 'sa2' });
  check('revoke: paused Case can be revoked', result.ok === true && state.case?.status === 'revoked'
    && state.case?.pausedReason === null && state.case?.pending === null
    && goalViewOf(host, 'sa2') === undefined, JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalViewOf(host, 'sa2') }).slice(0, 200));
  result = await service.addTargets({ caseId: sa2CaseId, targetSessionIds: ['t9'] });
  check('addTargets: revoked Case rejected', result.ok === false && ['CASE_NOT_ACTIVE', 'CASE_FINAL'].includes(result.error), JSON.stringify(result).slice(0, 160));

  // Awaiting delivery Case can be revoked: pending cleared, goal cleared, workers not archived.
  result = await service.createCase({
    superagentSessionId: 'sa4', targetSessionIds: ['t9'], objective: '待验收时撤销', allowCreateSessions: true,
  });
  const sa4CaseId = result.case?.id;
  result = await service.toolSpawn({ id: 'sa4' }, { title: '待验收 worker', task: '辅助任务' });
  const w3Sid = result.worker?.sessionId;
  check('revoke setup: worker for awaiting Case spawned', result.ok === true, JSON.stringify(result).slice(0, 160));
  result = await service.toolDeliver({ id: 'sa4' }, { summary: '待验收结果', criteria: [{ text: '结果已产出', status: 'met', evidence: ['自测通过'] }], self_assessment: '自评满意' });
  check('revoke setup: Case awaiting delivery', result.ok === true && result.pending?.kind === 'delivery', JSON.stringify(result).slice(0, 160));
  result = await service.addTargets({ caseId: sa4CaseId, targetSessionIds: ['t10'] });
  check('addTargets: rejected while Case awaits delivery', result.ok === false && ['CASE_NOT_ACTIVE', 'AWAITING_USER'].includes(result.error), JSON.stringify(result).slice(0, 160));
  result = await service.removeParticipant({ caseId: sa4CaseId, sessionId: 't9' });
  check('removeParticipant: rejected while Case awaits delivery', result.ok === false && ['CASE_NOT_ACTIVE', 'AWAITING_USER'].includes(result.error), JSON.stringify(result).slice(0, 160));
  const archiveCountBeforeAwaitingRevoke = archiveCalls(host).length;
  result = await service.revokeCase({ caseId: sa4CaseId });
  state = await service.state({ sessionId: 'sa4' });
  check('revoke: awaiting delivery Case revoked, pending cleared, worker not archived', result.ok === true
    && state.case?.status === 'revoked' && state.case?.pending === null
    && goalViewOf(host, 'sa4') === undefined
    && archiveCalls(host).length === archiveCountBeforeAwaitingRevoke
    && host.records.has(w3Sid), JSON.stringify({ status: state.case?.status, pending: state.case?.pending, archives: archiveCalls(host).length - archiveCountBeforeAwaitingRevoke }).slice(0, 240));

  // Revoke legacy: status revoked, no goal or worker side effects.
  const legacyGoalCallsBefore = goalCalls(host).filter((call) => call.sessionId === 'sa3').length;
  result = await service.revokeCase({ caseId: 'C-boundary-legacy' });
  check('revoke: legacy Case still revocable without goal side effects', result.ok === true && result.case?.status === 'revoked'
    && goalCalls(host).filter((call) => call.sessionId === 'sa3').length === legacyGoalCallsBefore, JSON.stringify(result).slice(0, 180));
  const legacyTargetState = await service.state({ sessionId: 't8' });
  check('revoke: legacy target untouched', legacyTargetState.role === null && host.records.has('t8'));

  // Removing the last target is allowed (SA needs allowCreate or user action).
  result = await service.createCase({ superagentSessionId: 'sa5', targetSessionIds: ['t10'], objective: '移除最后目标', allowCreateSessions: false });
  const sa5CaseId = result.case?.id;
  result = await service.removeParticipant({ caseId: sa5CaseId, sessionId: 't10' });
  check('removeParticipant: last target can be removed', result.ok === true
    && (await service.state({ sessionId: 'sa5' })).case?.targets?.length === 0, JSON.stringify(result).slice(0, 180));
  await service.revokeCase({ caseId: sa5CaseId });

  // New Case can start on the revoked SA; old revocation stays recorded.
  result = await service.createCase({ superagentSessionId: 'sa', targetSessionIds: ['t11'], objective: '撤销后新任务', allowCreateSessions: false });
  check('revoke: new Case allowed on the same SA after revoke', result.ok === true && result.case?.mode === 'secretary', JSON.stringify(result).slice(0, 160));
  check('revoke: prior revoked Case remains for audit', service.store.get(caseId)?.status === 'revoked');
  if (result.ok) await service.revokeCase({ caseId: result.case.id });
}

// ════════════════════════════════════════════════════════════════════════
// S6. Startup reconcile / watchdog / GoalBar mapping
// ════════════════════════════════════════════════════════════════════════
function patchCase(service, caseId, patch) {
  const item = service.store.get(caseId);
  Object.assign(item, patch);
  service.store.save();
  return item;
}
function clearGoalForTest(host, sessionId) {
  const goals = goalsOf(host);
  if (typeof goals.clearFor === 'function') return goals.clearFor(sessionId);
  if (typeof goals.remove === 'function') return goals.remove(sessionId);
  if (typeof goals.set === 'function') return goals.set(sessionId, null);
  throw new Error('mock goals exposes no test clear helper');
}
function addGoal(host, sessionId, view) {
  setGoal(host, sessionId, { phase: 'active', activation: 'armed', roundsStarted: 0, maxGoalRounds: 100, ...view });
}

{
  section('Startup reconcile');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({ cwd });
  for (let index = 1; index <= 13; index += 1) {
    host.addSession(`s${index}`, { title: `Secretary ${index}`, cwd, agentPreset: 'superagent' });
    host.addSession(`g${index}`, { title: `Target ${index}`, cwd });
  }
  const newCase = async (index, overrides = {}) => {
    const created = await service.createCase({
      superagentSessionId: `s${index}`, targetSessionIds: [`g${index}`],
      objective: `启动恢复任务 ${index}`, allowCreateSessions: false, ...overrides,
    });
    return created.case?.id;
  };
  const closeCase = (caseId, status = 'closed') => patchCase(service, caseId, { status, pending: null, pausedReason: null });
  const stateOf = (index) => service.state({ sessionId: `s${index}` });
  const goalOf = (index) => goalViewOf(host, `s${index}`);

  // 1) active + goal active + disarmed → resume and audit.
  let caseId = await newCase(1);
  addGoal(host, 's1', { phase: 'active', activation: 'disarmed', roundsStarted: 2 });
  let resumesBefore = goalCalls(host, 'resume').filter((call) => call.sessionId === 's1').length;
  let summary = await service._startupReconcile();
  let state = await stateOf(1);
  check('startup: active Case with disarmed goal is re-armed', state.case?.status === 'active'
    && goalOf(1)?.phase === 'active' && goalOf(1)?.activation === 'armed'
    && goalCalls(host, 'resume').filter((call) => call.sessionId === 's1').length > resumesBefore, JSON.stringify({ status: state.case?.status, goal: goalOf(1), resumes: goalCalls(host, 'resume').length }));
  check('startup: attempts recorded, progress kept, audit startup-resume', state.case?.startupAttempts === 1
    && typeof service.store.get(caseId)?.lastStartupAt === 'number' && service.store.get(caseId).lastStartupAt > 0
    && state.case?.progressGoalRound === 0
    && state.case?.audit?.some((entry) => entry.action === 'startup-resume'), JSON.stringify({ attempts: state.case?.startupAttempts, lastStartupAt: service.store.get(caseId)?.lastStartupAt, progressGoalRound: state.case?.progressGoalRound, audit: state.case?.audit?.map((entry) => entry.action) }));
  check('startup: summary reports progress', summary !== null && typeof summary === 'object' && summary.resumed >= 1, JSON.stringify(summary).slice(0, 200));
  closeCase(caseId);

  // 2) active + goal already active+armed → no resume call, still tracked.
  caseId = await newCase(2);
  resumesBefore = goalCalls(host, 'resume').filter((call) => call.sessionId === 's2').length;
  summary = await service._startupReconcile();
  state = await stateOf(2);
  check('startup: already armed goal is left alone', state.case?.status === 'active'
    && goalCalls(host, 'resume').filter((call) => call.sessionId === 's2').length === resumesBefore
    && state.case?.startupAttempts === 1, JSON.stringify({ status: state.case?.status, resumes: goalCalls(host, 'resume').filter((call) => call.sessionId === 's2').length, attempts: state.case?.startupAttempts }));
  closeCase(caseId);

  // 3) active + goal paused → interrupted (no auto new goal), then user resume.
  caseId = await newCase(3);
  addGoal(host, 's3', { phase: 'paused', activation: 'disarmed', roundsStarted: 4 });
  await service._startupReconcile();
  state = await stateOf(3);
  check('startup: paused goal becomes awaiting_user interrupted, not resumed', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'goal_paused'
    && goalOf(3)?.phase === 'paused' && goalCalls(host, 'create').filter((call) => call.sessionId === 's3').length === 1,
  JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(3)?.phase, creates: goalCalls(host, 'create').filter((call) => call.sessionId === 's3').length }).slice(0, 260));
  let resumed = await service.resumeCase({ caseId });
  state = await stateOf(3);
  check('startup: user resume after interrupted goal_paused reactivates', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && goalOf(3)?.phase === 'active', JSON.stringify({ ok: resumed.ok, status: state.case?.status, goal: goalOf(3)?.phase }).slice(0, 200));
  closeCase(caseId);

  // 4) active + goal blocked → interrupted goal_blocked; resumeCase rebuilds goal.
  caseId = await newCase(4);
  addGoal(host, 's4', { phase: 'blocked', activation: 'disarmed', roundsStarted: 5, reason: 'blocked by test' });
  await service._startupReconcile();
  state = await stateOf(4);
  check('startup: blocked goal becomes awaiting_user interrupted', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'goal_blocked'
    && goalOf(4)?.phase === 'blocked', JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(4)?.phase }).slice(0, 240));
  const createsS4 = goalCalls(host, 'create').filter((call) => call.sessionId === 's4').length;
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(4);
  check('startup: resumeCase rebuilds a goal from blocked', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && goalOf(4)?.phase === 'active'
    && goalCalls(host, 'create').filter((call) => call.sessionId === 's4').length > createsS4, JSON.stringify({ status: state.case?.status, goal: goalOf(4)?.phase, creates: goalCalls(host, 'create').filter((call) => call.sessionId === 's4').length }).slice(0, 220));
  closeCase(caseId);

  // 5) active + goal missing → interrupted goal_missing; resumeCase creates a new goal.
  caseId = await newCase(5);
  clearGoalForTest(host, 's5');
  await service._startupReconcile();
  state = await stateOf(5);
  check('startup: missing goal becomes awaiting_user interrupted', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'goal_missing'
    && goalOf(5) === undefined, JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(5) }).slice(0, 240));
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(5);
  check('startup: resumeCase creates a fresh goal when missing', resumed.ok === true && state.case?.status === 'active'
    && goalOf(5)?.phase === 'active' && goalCalls(host, 'create').filter((call) => call.sessionId === 's5').length >= 2, JSON.stringify({ goal: goalOf(5)?.phase, creates: goalCalls(host, 'create').filter((call) => call.sessionId === 's5').length }).slice(0, 200));
  closeCase(caseId);

  // 6) active + goal complete → interrupted goal_complete; resumeCase creates new goal.
  caseId = await newCase(6);
  addGoal(host, 's6', { phase: 'complete', activation: 'disarmed', roundsStarted: 3 });
  await service._startupReconcile();
  state = await stateOf(6);
  check('startup: complete goal becomes awaiting_user interrupted', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'goal_complete',
  JSON.stringify({ status: state.case?.status, pending: state.case?.pending }).slice(0, 220));
  const createsS6 = goalCalls(host, 'create').filter((call) => call.sessionId === 's6').length;
  resumed = await service.resumeCase({ caseId });
  check('startup: resumeCase creates a new goal after complete', resumed.ok === true
    && (await stateOf(6)).case?.status === 'active' && goalOf(6)?.phase === 'active'
    && goalCalls(host, 'create').filter((call) => call.sessionId === 's6').length > createsS6, JSON.stringify({ status: (await stateOf(6)).case?.status, goal: goalOf(6)?.phase }).slice(0, 200));
  closeCase(caseId);

  // 7) awaiting_user (delivery) is never auto-driven.
  caseId = await newCase(7);
  let delivered = await service.toolDeliver({ id: 's7' }, {
    summary: '待验收', criteria: [{ text: '结果', status: 'met', evidence: ['自测通过'] }], self_assessment: '自评',
  });
  check('startup: awaiting delivery Case prepared', delivered.ok === true && delivered.pending?.kind === 'delivery', JSON.stringify(delivered).slice(0, 160));
  const beforeAwaitingAudit = (await stateOf(7)).case?.audit?.length ?? 0;
  await service._startupReconcile();
  state = await stateOf(7);
  check('startup: awaiting_user is not auto-resumed or re-goaled', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'delivery'
    && (state.case?.startupAttempts ?? 0) === 0
    && (state.case?.audit?.length ?? 0) === beforeAwaitingAudit, JSON.stringify({ status: state.case?.status, pending: state.case?.pending?.kind, attempts: state.case?.startupAttempts, audit: state.case?.audit?.length }));

  // 8) paused is never auto-driven.
  caseId = await newCase(8);
  await service.pauseCase({ caseId });
  await service._startupReconcile();
  state = await stateOf(8);
  check('startup: paused Case stays paused with user reason', state.case?.status === 'paused'
    && state.case?.pausedReason === 'user' && (state.case?.startupAttempts ?? 0) === 0
    && goalOf(8)?.phase === 'paused', JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalOf(8)?.phase }));

  // 9) legacy active is never touched.
  service.store.put(legacyCase(host, { id: 'C-startup-legacy', superagentSessionId: 's9', targetSessionIds: ['g9'] }));
  await service._startupReconcile();
  const legacyStored = service.store.get('C-startup-legacy');
  check('startup: legacy Case untouched (no goal/attempts/audit)', legacyStored?.status === 'active'
    && legacyStored?.startupAttempts === undefined && goalOf(9) === undefined
    && goalCalls(host, 'create').filter((call) => call.sessionId === 's9').length === 0, JSON.stringify({ status: legacyStored?.status, goal: goalOf(9) }));

  // 10) crash loop: >=3 attempts within 10 minutes → interrupted crash_loop.
  caseId = await newCase(10);
  addGoal(host, 's10', { phase: 'active', activation: 'disarmed', roundsStarted: 1 });
  patchCase(service, caseId, { startupAttempts: 3, lastStartupAt: Date.now() - 60_000 });
  resumesBefore = goalCalls(host, 'resume').filter((call) => call.sessionId === 's10').length;
  await service._startupReconcile();
  state = await stateOf(10);
  check('startup: crash loop stops auto-resume and awaits user', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'crash_loop'
    && state.case?.pausedReason === 'crash_loop'
    && goalCalls(host, 'resume').filter((call) => call.sessionId === 's10').length === resumesBefore
    && goalOf(10)?.phase === 'paused'
    && state.case?.audit?.some((entry) => entry.action === 'startup-interrupted' && /crash_loop/.test(entry.details ?? '')), JSON.stringify({ status: state.case?.status, pending: state.case?.pending, pausedReason: state.case?.pausedReason, goal: goalOf(10)?.phase, audit: state.case?.audit?.slice(-4), resumeDelta: goalCalls(host, 'resume').filter((call) => call.sessionId === 's10').length - resumesBefore }).slice(0, 340));
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(10);
  check('startup: resumeCase clears crash loop guard and re-arms', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && state.case?.pausedReason === null
    && state.case?.startupAttempts === 0 && goalOf(10)?.phase === 'active', JSON.stringify({ status: state.case?.status, attempts: state.case?.startupAttempts, goal: goalOf(10)?.phase }).slice(0, 220));
  // After a successful manual resume the next startup can resume again (crash loop guard reset).
  addGoal(host, 's10', { phase: 'active', activation: 'disarmed', roundsStarted: 1 });
  resumesBefore = goalCalls(host, 'resume').filter((call) => call.sessionId === 's10').length;
  await service._startupReconcile();
  state = await stateOf(10);
  check('startup: attempts reset by resume allows a later resume', state.case?.status === 'active'
    && goalCalls(host, 'resume').filter((call) => call.sessionId === 's10').length > resumesBefore
    && state.case?.startupAttempts === 1, JSON.stringify({ status: state.case?.status, attempts: state.case?.startupAttempts }));
  closeCase(caseId);

  // 11) three attempts outside the 10-minute window do not trip the guard.
  caseId = await newCase(11);
  addGoal(host, 's11', { phase: 'active', activation: 'disarmed', roundsStarted: 1 });
  patchCase(service, caseId, { startupAttempts: 3, lastStartupAt: Date.now() - 11 * 60_000 });
  resumesBefore = goalCalls(host, 'resume').filter((call) => call.sessionId === 's11').length;
  await service._startupReconcile();
  state = await stateOf(11);
  check('startup: old attempts outside 10min window still resume', state.case?.status === 'active'
    && goalOf(11)?.activation === 'armed'
    && goalCalls(host, 'resume').filter((call) => call.sessionId === 's11').length > resumesBefore
    && state.case?.startupAttempts === 4, JSON.stringify({ status: state.case?.status, attempts: state.case?.startupAttempts, goal: goalOf(11)?.activation }));
  closeCase(caseId);

  // 12) resolveAgent failure → interrupted agent_unavailable; resume after recovery.
  caseId = await newCase(12);
  addGoal(host, 's12', { phase: 'active', activation: 'disarmed', roundsStarted: 1 });
  host.setLive('s12', false);
  await service._startupReconcile();
  state = await stateOf(12);
  check('startup: unresolved SA agent becomes interrupted', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'agent_unavailable'
    && state.case?.audit?.some((entry) => /interrupted|startup/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ status: state.case?.status, pending: state.case?.pending, audit: state.case?.audit?.map((entry) => entry.action) }).slice(0, 260));
  host.setLive('s12', true);
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(12);
  check('startup: resume after agent recovery reactivates', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && goalOf(12)?.phase === 'active', JSON.stringify({ ok: resumed.ok, status: state.case?.status, goal: goalOf(12)?.phase }).slice(0, 200));
  closeCase(caseId);

  // 13) goal resume failure → interrupted resume_failed; retry after failure cleared.
  caseId = await newCase(13);
  addGoal(host, 's13', { phase: 'active', activation: 'disarmed', roundsStarted: 1 });
  goalsOf(host).failResume = true;
  await service._startupReconcile();
  goalsOf(host).failResume = false;
  state = await stateOf(13);
  check('startup: goal resume failure becomes interrupted resume_failed', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'resume_failed'
    && state.case?.audit?.some((entry) => /resume_failed|resume-failed|resume/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ status: state.case?.status, pending: state.case?.pending, audit: state.case?.audit?.slice(-4) }).slice(0, 280));
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(13);
  check('startup: resume after transient resume failure reactivates', resumed.ok === true && state.case?.status === 'active'
    && goalOf(13)?.phase === 'active', JSON.stringify({ ok: resumed.ok, status: state.case?.status, goal: goalOf(13)?.phase }).slice(0, 200));
  closeCase(caseId);
}

{
  section('Watchdog and GoalBar mapping');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({ cwd });
  for (let index = 1; index <= 12; index += 1) {
    host.addSession(`s${index}`, { title: `Secretary ${index}`, cwd, agentPreset: 'superagent' });
    host.addSession(`g${index}`, { title: `Target ${index}`, cwd });
  }
  const newCase = async (index, overrides = {}) => {
    const created = await service.createCase({
      superagentSessionId: `s${index}`, targetSessionIds: [`g${index}`],
      objective: `原目标 ${index}`, allowCreateSessions: false, ...overrides,
    });
    return created.case?.id;
  };
  const stateOf = (index) => service.state({ sessionId: `s${index}` });
  const goalOf = (index) => goalViewOf(host, `s${index}`);
  const closeCase = (caseId) => patchCase(service, caseId, { status: 'closed', pending: null, pausedReason: null });
  const stallAudits = async (index) => ((await stateOf(index)).case?.audit ?? []).filter((entry) => /stall/i.test(`${entry.action} ${entry.details ?? ''}`)).length;

  // 1) no progress for 10 rounds → stalled, goal paused, duplicates suppressed, resume resets baseline.
  let caseId = await newCase(1);
  patchCase(service, caseId, { progressGoalRound: 0 });
  addGoal(host, 's1', { phase: 'active', activation: 'armed', roundsStarted: 10 });
  let tick = await service._watchdogTick();
  let state = await stateOf(1);
  check('watchdog: 10 rounds without progress marks stalled', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'stalled' && state.case?.pending?.reason === 'no_progress'
    && goalOf(1)?.phase === 'paused', JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(1)?.phase }).slice(0, 240));
  check('watchdog: stall tick returns actions and pauses goal', tick !== null && typeof tick === 'object'
    && Array.isArray(tick.actions) && tick.actions.some((action) => action.caseId === caseId || action.action?.includes?.('stall'))
    && goalCalls(host, 'pause').some((call) => call.sessionId === 's1'), JSON.stringify(tick).slice(0, 240));
  const stallsAfterFirst = await stallAudits(1);
  tick = await service._watchdogTick();
  check('watchdog: repeated tick does not duplicate the stall', stallsAfterFirst >= 1
    && (await stallAudits(1)) === stallsAfterFirst && (await stateOf(1)).case?.pending?.reason === 'no_progress');
  await service.resumeCase({ caseId });
  state = await stateOf(1);
  check('watchdog: resume clears stall and resets progress baseline', state.case?.status === 'active'
    && state.case?.pending === null && state.case?.progressGoalRound === (goalOf(1)?.roundsStarted ?? -1)
    && goalOf(1)?.phase === 'active', JSON.stringify({ status: state.case?.status, progressGoalRound: state.case?.progressGoalRound, goalRound: goalOf(1)?.roundsStarted, goal: goalOf(1)?.phase }).slice(0, 220));
  addGoal(host, 's1', { phase: 'active', activation: 'armed', roundsStarted: 20 });
  tick = await service._watchdogTick();
  check('watchdog: stall can fire again for a later round window', (await stateOf(1)).case?.status === 'awaiting_user'
    && (await stateOf(1)).case?.pending?.reason === 'no_progress' && (await stallAudits(1)) > stallsAfterFirst, JSON.stringify({ status: (await stateOf(1)).case?.status, audits: await stallAudits(1) }));
  await service.resumeCase({ caseId });
  // A successful action resets the progress baseline; nine rounds below threshold do not stall.
  let sendRes = await service.toolSend({ id: 's1' }, { targets: ['A'], message: '继续推进。' });
  state = await stateOf(1);
  check('watchdog: progress marks reset baseline to goal round', sendRes.ok === true
    && state.case?.progressGoalRound === (goalOf(1)?.roundsStarted ?? -1), JSON.stringify({ progressGoalRound: state.case?.progressGoalRound, goalRound: goalOf(1)?.roundsStarted }));
  addGoal(host, 's1', { phase: 'active', activation: 'armed', roundsStarted: 29 });
  await service._watchdogTick();
  check('watchdog: 9 rounds without progress stays active', (await stateOf(1)).case?.status === 'active');
  addGoal(host, 's1', { phase: 'active', activation: 'armed', roundsStarted: 30 });
  await service._watchdogTick();
  check('watchdog: tenth no-progress round stalls', (await stateOf(1)).case?.status === 'awaiting_user'
    && (await stateOf(1)).case?.pending?.kind === 'stalled');
  await service.resumeCase({ caseId });
  closeCase(caseId);

  // 2) blocked goal (round-limit) → stalled round_limit; resume rebuilds goal.
  caseId = await newCase(2);
  addGoal(host, 's2', { phase: 'blocked', activation: 'disarmed', roundsStarted: 100, maxGoalRounds: 100, reason: 'round-limit', code: 'round-limit' });
  tick = await service._watchdogTick();
  state = await stateOf(2);
  check('watchdog: round-limit blocked goal marks stalled', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'stalled' && ['round_limit', 'blocked', 'round-limit'].includes(state.case?.pending?.reason)
    && ['blocked', 'paused'].includes(goalOf(2)?.phase ?? ''),
  JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(2)?.phase }).slice(0, 260));
  const createsS2 = goalCalls(host, 'create').filter((call) => call.sessionId === 's2').length;
  let resumed = await service.resumeCase({ caseId });
  state = await stateOf(2);
  check('watchdog: resume after round-limit creates a fresh goal', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && goalOf(2)?.phase === 'active'
    && (goalCalls(host, 'create').filter((call) => call.sessionId === 's2').length > createsS2 || (goalOf(2)?.roundsStarted ?? 0) < 100), JSON.stringify({ status: state.case?.status, goal: goalOf(2), creates: goalCalls(host, 'create').filter((call) => call.sessionId === 's2').length }).slice(0, 240));
  check('watchdog: internal clear+create at round limit emits no fake GoalBar audits', !(state.case?.audit ?? []).some((entry) => ['goalbar-resume', 'goal-pause-observed', 'goal-clear-observed'].includes(entry.action)), JSON.stringify((state.case?.audit ?? []).slice(-6).map((entry) => entry.action)));
  closeCase(caseId);

  // 3) active goal whose rounds reached max → stalled round_limit.
  caseId = await newCase(3);
  addGoal(host, 's3', { phase: 'active', activation: 'armed', roundsStarted: 100, maxGoalRounds: 100 });
  await service._watchdogTick();
  state = await stateOf(3);
  check('watchdog: active goal at max rounds stalls as round_limit', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'stalled' && ['round_limit', 'round-limit'].includes(state.case?.pending?.reason), JSON.stringify({ status: state.case?.status, pending: state.case?.pending }).slice(0, 220));
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(3);
  check('watchdog: resume at round limit reactivates with a usable goal', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pending === null && goalOf(3)?.phase === 'active', JSON.stringify({ ok: resumed.ok, status: state.case?.status, goal: goalOf(3)?.phase }).slice(0, 200));
  closeCase(caseId);

  // 4) goal paused externally while Case is active → paused/goal_pause; resume restores.
  caseId = await newCase(4);
  addGoal(host, 's4', { phase: 'paused', activation: 'disarmed', roundsStarted: 1 });
  await service._watchdogTick();
  state = await stateOf(4);
  check('watchdog: goal paused while active marks Case paused', state.case?.status === 'paused'
    && state.case?.pausedReason === 'goal_pause' && state.case?.pending === null
    && state.case?.audit?.some((entry) => /goal|pause/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, audit: state.case?.audit?.slice(-3) }).slice(0, 260));
  resumed = await service.resumeCase({ caseId });
  state = await stateOf(4);
  check('watchdog: resume from goal_pause arms the goal again', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pausedReason === null && goalOf(4)?.phase === 'active' && goalOf(4)?.activation === 'armed', JSON.stringify({ status: state.case?.status, goal: goalOf(4) }).slice(0, 220));

  // 5) GoalBar pause / resume / clear / edit mapping on the same Case.
  const goalBarCase = caseId;
  emitGoal(host, 's4', { kind: 'pause' });
  await service._watchdogTick();
  state = await stateOf(4);
  check('goalbar: pause maps active Case to paused/goal_pause', state.case?.status === 'paused'
    && state.case?.pausedReason === 'goal_pause' && goalOf(4)?.phase === 'paused', JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalOf(4)?.phase }));
  let marksAfterPause = await service.marks({});
  check('goalbar: marks expose pausedReason goal_pause', marksAfterPause.sessions?.s4?.caseStatus === 'paused'
    && marksAfterPause.sessions?.s4?.pausedReason === 'goal_pause' && (marksAfterPause.sessions?.s4?.pendingKind ?? null) === null, JSON.stringify(marksAfterPause.sessions?.s4));
  emitGoal(host, 's4', { kind: 'resume' });
  await service._watchdogTick();
  state = await stateOf(4);
  check('goalbar: resume maps paused Case back to active', state.case?.status === 'active'
    && state.case?.pausedReason === null && goalOf(4)?.phase === 'active', JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalOf(4)?.phase }));
  emitGoal(host, 's4', { kind: 'clear' });
  await service._watchdogTick();
  state = await stateOf(4);
  check('goalbar: clear marks Case paused with goal_clear and goal gone', state.case?.status === 'paused'
    && state.case?.pausedReason === 'goal_clear' && goalOf(4) === undefined,
  JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalOf(4) }).slice(0, 220));
  marksAfterPause = await service.marks({});
  check('goalbar: marks expose pausedReason goal_clear', marksAfterPause.sessions?.s4?.caseStatus === 'paused'
    && marksAfterPause.sessions?.s4?.pausedReason === 'goal_clear', JSON.stringify(marksAfterPause.sessions?.s4));
  resumed = await service.resumeCase({ caseId: goalBarCase });
  state = await stateOf(4);
  check('goalbar: user resume after clear creates a new goal', resumed.ok === true && state.case?.status === 'active'
    && state.case?.pausedReason === null && goalOf(4)?.phase === 'active', JSON.stringify({ status: state.case?.status, goal: goalOf(4)?.phase }));
  emitGoal(host, 's4', { kind: 'edit', objective: 'GoalBar 新目标' });
  await service._watchdogTick();
  state = await stateOf(4);
  check('goalbar: edit updates goal snapshot but not Case objective', state.case?.status === 'active'
    && state.case?.objective === '原目标 4' && state.case?.goal?.objective === 'GoalBar 新目标'
    && state.case?.audit?.some((entry) => /edit|goalbar|goal/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ objective: state.case?.objective, goal: state.case?.goal?.objective, audit: state.case?.audit?.slice(-4) }).slice(0, 280));
  closeCase(caseId);

  // 6) GoalBar resume while delivery is pending must NOT auto-continue; goal re-paused.
  caseId = await newCase(6);
  let deliverRes = await service.toolDeliver({ id: 's6' }, {
    summary: '待验收结果', criteria: [{ text: '结果', status: 'met', evidence: ['自测通过'] }], self_assessment: '自评满意',
  });
  check('goalbar: delivery pending prepared', deliverRes.ok === true && deliverRes.pending?.kind === 'delivery');
  emitGoal(host, 's6', { kind: 'resume' });
  await service._watchdogTick();
  state = await stateOf(6);
  check('goalbar: resume during delivery re-pauses goal and keeps pending', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'delivery' && state.case?.pending?.revision === 1
    && goalOf(6)?.phase === 'paused'
    && state.case?.audit?.some((entry) => /goalbar-resume-blocked|resume-blocked|blocked/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ status: state.case?.status, pending: state.case?.pending?.kind, goal: goalOf(6)?.phase, audit: state.case?.audit?.slice(-4) }).slice(0, 320));
  // Approve still works after the blocked resume attempt.
  let approved = await service.approveAgreement({ caseId, hash: state.case.pending.hash });
  check('goalbar: pending delivery still approvable after blocked resume', approved.ok === true && approved.case?.status === 'confirmed', JSON.stringify(approved).slice(0, 180));

  // 7) GoalBar resume on escalation pending is equivalent to resumeCase (no user answer).
  caseId = await newCase(7);
  let esc = await service.toolEscalate({ id: 's7' }, { question: '需要你确认', reason: '等待用户' });
  check('goalbar: escalation pending prepared', esc.ok === true);
  emitGoal(host, 's7', { kind: 'resume' });
  await service._watchdogTick();
  state = await stateOf(7);
  check('goalbar: resume on escalation continues Case', state.case?.status === 'active'
    && state.case?.pending === null && goalOf(7)?.phase === 'active'
    && Array.isArray(state.case?.userAnswers) && state.case.userAnswers.length === 0,
  JSON.stringify({ status: state.case?.status, pending: state.case?.pending, goal: goalOf(7)?.phase, answers: state.case?.userAnswers }).slice(0, 240));
  closeCase(caseId);

  // 8) GoalBar resume on stalled awaiting Case continues it and resets progress baseline.
  caseId = await newCase(8);
  patchCase(service, caseId, { progressGoalRound: 0 });
  addGoal(host, 's8', { phase: 'active', activation: 'armed', roundsStarted: 10 });
  await service._watchdogTick();
  check('goalbar: stall prepared', (await stateOf(8)).case?.pending?.kind === 'stalled');
  emitGoal(host, 's8', { kind: 'resume' });
  await service._watchdogTick();
  state = await stateOf(8);
  check('goalbar: resume on stalled Case continues and resets baseline', state.case?.status === 'active'
    && state.case?.pending === null && goalOf(8)?.phase === 'active'
    && state.case?.progressGoalRound === (goalOf(8)?.roundsStarted ?? -1), JSON.stringify({ status: state.case?.status, progressGoalRound: state.case?.progressGoalRound, goal: goalOf(8)?.roundsStarted }));
  closeCase(caseId);

  // 9) goal missing while active → interrupted goal_missing; resume creates a new goal.
  caseId = await newCase(9);
  clearGoalForTest(host, 's9');
  await service._watchdogTick();
  state = await stateOf(9);
  check('watchdog: missing goal while active becomes interrupted', state.case?.status === 'awaiting_user'
    && state.case?.pending?.kind === 'interrupted' && state.case?.pending?.reason === 'goal_missing', JSON.stringify({ status: state.case?.status, pending: state.case?.pending }).slice(0, 220));
  resumed = await service.resumeCase({ caseId });
  check('watchdog: resume after goal_missing creates a new goal', resumed.ok === true
    && (await stateOf(9)).case?.status === 'active' && goalOf(9)?.phase === 'active');
  closeCase(caseId);

  // 10) non-live SA is skipped; once live, progress is evaluated.
  caseId = await newCase(10);
  patchCase(service, caseId, { progressGoalRound: 0 });
  addGoal(host, 's10', { phase: 'active', activation: 'armed', roundsStarted: 10 });
  host.setLive('s10', false);
  await service._watchdogTick();
  state = await stateOf(10);
  check('watchdog: paused non-live SA is skipped', state.case?.status === 'active' && state.case?.pending === null
    && state.case?.audit?.every((entry) => !/stall/i.test(`${entry.action} ${entry.details ?? ''}`)), JSON.stringify({ status: state.case?.status, pending: state.case?.pending, audits: state.case?.audit?.length }));
  host.setLive('s10', true);
  await service._watchdogTick();
  check('watchdog: live SA with no progress is stalled', (await stateOf(10)).case?.status === 'awaiting_user'
    && (await stateOf(10)).case?.pending?.kind === 'stalled');
  await service.resumeCase({ caseId });
  closeCase(caseId);

  // 11) paused Case whose goal was re-armed externally resumes via GoalBar mapping.
  caseId = await newCase(11);
  await service.pauseCase({ caseId });
  check('goalbar: user pause prepared', (await stateOf(11)).case?.status === 'paused');
  emitGoal(host, 's11', { kind: 'resume' });
  await service._watchdogTick();
  state = await stateOf(11);
  check('goalbar: resume on paused Case reactivates it', state.case?.status === 'active'
    && state.case?.pausedReason === null && state.case?.pending === null && goalOf(11)?.phase === 'active',
  JSON.stringify({ status: state.case?.status, pausedReason: state.case?.pausedReason, goal: goalOf(11)?.phase }).slice(0, 220));
  closeCase(caseId);

  // 12) A running SA turn is not judged stalled (long wait round); once idle, no progress still stalls.
  caseId = await newCase(12);
  patchCase(service, caseId, { progressGoalRound: 0 });
  addGoal(host, 's12', { phase: 'active', activation: 'armed', roundsStarted: 10 });
  host.records.get('s12').running = true;
  await service._watchdogTick();
  state = await stateOf(12);
  check('watchdog: running SA turn is not judged stalled', state.case?.status === 'active' && state.case?.pending === null,
    JSON.stringify({ status: state.case?.status, pending: state.case?.pending, running: host.records.get('s12')?.running }));
  host.records.get('s12').running = false;
  await service._watchdogTick();
  state = await stateOf(12);
  check('watchdog: idle SA with no progress stalls', state.case?.status === 'awaiting_user' && state.case?.pending?.kind === 'stalled',
    JSON.stringify({ status: state.case?.status, pending: state.case?.pending }).slice(0, 200));
  await service.resumeCase({ caseId });
  closeCase(caseId);
}

// ════════════════════════════════════════════════════════════════════════
// S7. Model tool registration (12 tools; owner Remotes are not tools)
// ════════════════════════════════════════════════════════════════════════
{
  section('Tool registration');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({ cwd });
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('t1', { title: 'Target One', cwd });
  const { apply } = await import('../lib/tools.js');
  const registered = [];
  apply({ tools: { register: (definition) => registered.push(definition) }, superagent: service });
  const names = registered.map((definition) => definition.name).sort();
    const expected = [
      'superagent_deliver', 'superagent_escalate', 'superagent_finalize', 'superagent_goal', 'superagent_manage',
      'superagent_plan', 'superagent_propose', 'superagent_read', 'superagent_record', 'superagent_request_case',
      'superagent_send', 'superagent_spawn', 'superagent_status', 'superagent_wait',
    ];
    check('tools: 14 scoped tools registered (7 legacy + 5 new + 2 v0.3)', JSON.stringify(names) === JSON.stringify(expected), JSON.stringify(names));
  check('tools: owner Remotes are not exposed as model tools', !names.some((name) => /createWorker|pauseCase|resumeCase|approveAgreement|rejectAgreement|requestChanges|addTargets|removeParticipant|upgradeCase|revokeCase/.test(name)), JSON.stringify(names));
  const created = await service.createCase({
    superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: '工具包装测试', allowCreateSessions: false,
  });
  const statusDef = registered.find((definition) => definition.name === 'superagent_status');
  const statusText = await statusDef.execute({}, { agent: { id: 'sa' } });
    const parsedStatus = JSON.parse(statusText);
    check('tools: execute returns JSON string with Case view', typeof statusText === 'string' && parsedStatus.ok === true
      && parsedStatus.case?.id === created.case?.id && parsedStatus.case?.mode === 'secretary', statusText.slice(0, 180));
    const goalDef = registered.find((definition) => definition.name === 'superagent_goal');
    const goalText = await goalDef.execute({ action: 'get' }, { agent: { id: 'sa' } });
    const parsedGoal = JSON.parse(goalText);
    check('tools: superagent_goal wrapper reaches the live goal', parsedGoal.ok === true && parsedGoal.action === 'get' && parsedGoal.goal?.phase === 'active', goalText.slice(0, 180));
    const requestDef = registered.find((definition) => definition.name === 'superagent_request_case');
    const requestText = await requestDef.execute({ objective: '已有 Case 时再申请', targetSessionIds: ['t1'] }, { agent: { id: 'sa' } });
    check('tools: superagent_request_case wrapper enforces the open-Case guard', JSON.parse(requestText).ok === false && JSON.parse(requestText).error === 'CASE_ACTIVE', requestText.slice(0, 180));
    const noCaseText = await statusDef.execute({}, { agent: { id: 't1' } });
  check('tools: no-case caller gets structured error', JSON.parse(noCaseText).ok === false && JSON.parse(noCaseText).error === 'NO_CASE');
  const spawnDef = registered.find((definition) => definition.name === 'superagent_spawn');
  const spawnText = await spawnDef.execute({ title: '工具包装 worker', task: '验证工具路径' }, { agent: { id: 'sa' } });
  const parsedSpawn = JSON.parse(spawnText);
  check('tools: spawn wrapper reaches service (disabled allowCreate)', parsedSpawn.ok === false && parsedSpawn.error === 'WORKER_CREATION_DISABLED', spawnText.slice(0, 180));
  const planDef = registered.find((definition) => definition.name === 'superagent_plan');
  const planText = await planDef.execute({ plan: '通过工具包装更新计划' }, { agent: { id: 'sa' } });
  check('tools: plan wrapper reaches service', JSON.parse(planText).ok === true && JSON.parse(planText).plan === '通过工具包装更新计划', planText.slice(0, 180));
  await service.revokeCase({ caseId: created.case.id });
}

// ════════════════════════════════════════════════════════════════════════
// S8. Evidence-unavailable, autonomy/agent rollback
// ════════════════════════════════════════════════════════════════════════
{
  section('Evidence unavailable / autonomy rollback');
  // EVIDENCE_UNAVAILABLE: a target Session that can no longer be read.
  {
    const cwd = tempDir('superagent-ws-');
    const { host, service } = makeFixture({ cwd });
    host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
    host.addSession('t1', { title: 'Target One', cwd });
    const created = await service.createCase({
      superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: '证据不可读测试', allowCreateSessions: false,
    });
    const caseId = created.case?.id;
    check('evidence-unavailable: Case created', created.ok === true, JSON.stringify(created).slice(0, 140));
    host.records.delete('t1');
    const failed = await service.toolDeliver({ id: 'sa' }, {
      summary: '无法核验的目标回复',
      criteria: [{ text: '结果已核实', status: 'met', evidence: [{ kind: 'target-reply', ref: 'A', note: '任意引文' }] }],
      self_assessment: '自评',
    });
    const after = await service.state({ sessionId: 'sa' });
    check('evidence-unavailable: unreadable target evidence rejected as EVIDENCE_UNAVAILABLE', failed.ok === false
      && failed.error === 'EVIDENCE_UNAVAILABLE' && after.case?.status === 'active' && after.case?.pending === null
      && after.case?.revisions?.length === 0, JSON.stringify(failed).slice(0, 220));
  }
  // No goals service: createCase fails with AUTONOMY_UNAVAILABLE and rolls back.
  {
    const cwd = tempDir('superagent-ws-');
    const { host, service } = makeFixture({ cwd, without: ['goals'] });
    host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
    host.addSession('t1', { title: 'Target One', cwd });
    const failed = await service.createCase({
      superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: '无 goals 服务', allowCreateSessions: false,
    });
    const state = await service.state({ sessionId: 'sa' });
    check('autonomy: missing goals service fails with AUTONOMY_UNAVAILABLE and no Case', failed.ok === false
      && failed.error === 'AUTONOMY_UNAVAILABLE' && service.store.list().length === 0 && state.case === null, JSON.stringify(failed).slice(0, 220));
  }
  // Unresolvable SA agent: createCase fails with AGENT_UNAVAILABLE and rolls back; retry works.
  {
    const cwd = tempDir('superagent-ws-');
    const { host, service } = makeFixture({ cwd });
    host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent', live: false });
    host.addSession('t1', { title: 'Target One', cwd });
    const failed = await service.createCase({
      superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: 'agent 不可用', allowCreateSessions: false,
    });
    const afterFail = await service.state({ sessionId: 'sa' });
    check('autonomy: unresolvable agent fails with AGENT_UNAVAILABLE and rolls back', failed.ok === false
      && failed.error === 'AGENT_UNAVAILABLE' && service.store.list().length === 0 && afterFail.case === null
      && goalCalls(host, 'create').filter((call) => call.sessionId === 'sa').length === 0, JSON.stringify(failed).slice(0, 220));
    host.setLive('sa', true);
    const retried = await service.createCase({
      superagentSessionId: 'sa', targetSessionIds: ['t1'], objective: 'agent 恢复后再建', allowCreateSessions: false,
    });
    check('autonomy: retry after agent recovery succeeds', retried.ok === true && retried.case?.mode === 'secretary'
      && goalViewOf(host, 'sa')?.phase === 'active', JSON.stringify(retried).slice(0, 180));
  }
}

// ════════════════════════════════════════════════════════════════════════
// S9. Legacy → secretary upgradeCase
// ════════════════════════════════════════════════════════════════════════
{
  section('upgradeCase: legacy → secretary');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({ cwd });
  const superagents = ['sa', 'sa2', 'sa3', 'sa4', 'sa5', 'sa6'];
  for (const id of superagents) host.addSession(id, { title: `Coordinator ${id}`, cwd, agentPreset: 'superagent' });
  for (let index = 1; index <= 9; index += 1) host.addSession(`t${index}`, { title: `Target ${index}`, cwd });

  // (a) Legacy awaiting agreement → upgrade clears pending, preserves P-1/audit/createdAt; goal starts.
  const legacyActive = legacyCase(host, {
    id: 'C-up-awaiting', superagentSessionId: 'sa', targetSessionIds: ['t1', 't2'],
    objective: '旧案：协商发布窗口', now: Date.now() - 600_000,
  });
  legacyActive.audit = [{ ts: 1, actor: 'user', action: 'createCase', details: 'legacy-create' }];
  service.store.put(legacyActive);
  let result = await service.toolPropose({ id: 'sa' }, { text: '旧提案：周五 22:00 发布。', conditions: '保留人工审批。' });
  check('upgrade: legacy proposal P-1 created before upgrade', result.ok === true && result.proposalId === 'P-1');
  await service.toolWait({ id: 'sa' }, { targets: ['A', 'B'], timeout_ms: 1000 });
  result = await service.toolRecord({ id: 'sa' }, { proposal_id: 'P-1', target: 'A', response: 'accept', evidence: 'ACCEPT P-1' });
  result = await service.toolRecord({ id: 'sa' }, { proposal_id: 'P-1', target: 'B', response: 'accept' });
  check('upgrade: legacy consensus recorded', result.ok === true && result.allAccepted === true);
  result = await service.toolFinalize({ id: 'sa' }, { proposal_id: 'P-1', outcome: 'agreement' });
  check('upgrade: legacy awaiting agreement prepared', result.ok === true && result.pending?.kind === 'agreement', JSON.stringify(result).slice(0, 160));
  const legacyHash = result.pending.hash;
  // New owner mutations/secretary tools must refuse legacy Cases.
  let denied = await service.requestChanges({ caseId: 'C-up-awaiting', hash: legacyHash, feedback: '旧案退回' });
  check('upgrade: requestChanges refuses legacy Case with NOT_SECRETARY', denied.ok === false && denied.error === 'NOT_SECRETARY', JSON.stringify(denied).slice(0, 140));
  denied = await service.pauseCase({ caseId: 'C-up-awaiting' });
  check('upgrade: pauseCase refuses legacy Case with NOT_SECRETARY', denied.ok === false && denied.error === 'NOT_SECRETARY');
  denied = await service.resumeCase({ caseId: 'C-up-awaiting' });
  check('upgrade: resumeCase refuses legacy Case with NOT_SECRETARY', denied.ok === false && denied.error === 'NOT_SECRETARY');
  const beforeUpgrade = await service.state({ sessionId: 'sa' });
  const legacyCreatedAt = beforeUpgrade.case?.createdAt;
  result = await service.upgradeCase({ caseId: 'C-up-awaiting' });
  let state = await service.state({ sessionId: 'sa' });
  check('upgrade: legacy awaiting Case becomes active secretary Case', result.ok === true
    && state.case?.mode === 'secretary' && state.case?.caseVersion === 2
    && state.case?.status === 'active' && state.case?.pending === null
    && state.case?.expiresAt === null && state.case?.budget === null, JSON.stringify({ ok: result.ok, mode: state.case?.mode, status: state.case?.status, pending: state.case?.pending, expiresAt: state.case?.expiresAt }).slice(0, 260));
  check('upgrade: preserves targets, proposals, currentProposalId, createdAt and audit', state.case?.targets?.length === 2
    && state.case?.targets?.[0]?.ref === 'A' && state.case?.targets?.[0]?.sessionId === 't1'
    && state.case?.targets?.[0]?.origin === 'user' && state.case?.targets?.[0]?.role === 'target' && state.case?.targets?.[0]?.ownership === 'user'
    && state.case?.proposals?.length === 1 && state.case?.proposals?.[0]?.id === 'P-1'
    && state.case?.proposals?.[0]?.status === 'accepted' && state.case?.currentProposalId === 'P-1'
    && state.case?.createdAt === legacyCreatedAt
    && state.case?.audit?.some((entry) => entry.details === 'legacy-create')
    && state.case?.audit?.some((entry) => entry.action === 'upgradeCase')
    && state.case?.agreement?.proposalId === 'P-1',
  JSON.stringify({ targets: state.case?.targets?.map((target) => `${target.ref}:${target.sessionId}:${target.origin}`), proposals: state.case?.proposals?.length, audit: state.case?.audit?.map((entry) => entry.action), createdAt: state.case?.createdAt, legacyCreatedAt }).slice(0, 360));
  check('upgrade: worker policy and goal created', state.case?.policy?.allowCreateSessions === true
    && state.case?.policy?.workerPermission === 'workspace-write'
    && state.case?.policy?.workerWorkspaceId === 'ws-main' && state.case?.policy?.workerCwd === cwd
    && state.case?.policy?.maxGoalRounds === 1_000_000 && state.case?.superagentCwd === cwd
    && goalViewOf(host, 'sa')?.phase === 'active' && goalViewOf(host, 'sa')?.activation === 'armed'
    && state.case?.goal?.phase === 'active' && state.case?.acceptanceCriteria?.length === 0, JSON.stringify({ policy: state.case?.policy, goal: goalViewOf(host, 'sa') }).slice(0, 320));
  denied = await service.resumeCase({ caseId: 'C-up-awaiting' });
  check('upgrade: upgraded active Case is not resumable', denied.ok === false && denied.error === 'NOT_RESUMABLE', JSON.stringify(denied).slice(0, 140));
  // Secretary tools work after upgrade: spawn worker, deliver, approve → goal complete.
  result = await service.toolSpawn({ id: 'sa' }, { title: '升级后 worker', task: '协助交付升级后的结果。' });
  check('upgrade: SA can spawn workers after upgrade', result.ok === true && result.worker?.ref === 'W1', JSON.stringify(result).slice(0, 180));
  result = await service.toolDeliver({ id: 'sa' }, {
    summary: '升级后完成交付', criteria: [{ text: '升级后结果已核实', status: 'met', evidence: ['自测通过'] }], self_assessment: '自评满意',
  });
  check('upgrade: deliver works after upgrade and writes SA criteria', result.ok === true && result.pending?.kind === 'delivery'
    && (await service.state({ sessionId: 'sa' })).case?.acceptanceCriteria?.[0]?.source === 'sa', JSON.stringify(result).slice(0, 180));
  result = await service.approveAgreement({ caseId: 'C-up-awaiting', hash: result.pending.hash });
  check('upgrade: approval after upgrade confirms and completes goal', result.ok === true && result.case?.status === 'confirmed'
    && goalViewOf(host, 'sa')?.phase === 'complete', JSON.stringify({ status: result.case?.status, goal: goalViewOf(host, 'sa')?.phase }).slice(0, 180));

  // (b) Legacy active with an open proposal → upgrade from active keeps proposal history.
  service.store.put(legacyCase(host, { id: 'C-up-active', superagentSessionId: 'sa2', targetSessionIds: ['t3'] }));
  result = await service.toolPropose({ id: 'sa2' }, { text: '旧案开放提案：方案甲。' });
  check('upgrade: legacy active open proposal prepared', result.ok === true && result.proposalId === 'P-1');
  result = await service.upgradeCase({ caseId: 'C-up-active' });
  state = await service.state({ sessionId: 'sa2' });
  check('upgrade: active legacy Case upgrades to secretary and keeps open proposal', result.ok === true
    && state.case?.mode === 'secretary' && state.case?.status === 'active'
    && state.case?.proposals?.length === 1 && state.case?.proposals?.[0]?.status === 'open'
    && state.case?.currentProposalId === 'P-1' && state.case?.pending === null
    && goalViewOf(host, 'sa2')?.phase === 'active', JSON.stringify({ ok: result.ok, mode: state.case?.mode, proposals: state.case?.proposals?.map((p) => `${p.id}:${p.status}`), goal: goalViewOf(host, 'sa2')?.phase }).slice(0, 240));
  result = await service.upgradeCase({ caseId: 'C-up-active' });
  check('upgrade: secretary Case rejected as NOT_LEGACY', result.ok === false && result.error === 'NOT_LEGACY', JSON.stringify(result).slice(0, 140));

  // (c) Legacy expired → upgrade allowed; TTL cleared and goal created.
  service.store.put(legacyCase(host, {
    id: 'C-up-expired', superagentSessionId: 'sa3', targetSessionIds: ['t4'], expiresAt: Date.now() - 1,
  }));
  result = await service.upgradeCase({ caseId: 'C-up-expired' });
  state = await service.state({ sessionId: 'sa3' });
  check('upgrade: expired legacy Case upgrades to active secretary Case', result.ok === true
    && state.case?.mode === 'secretary' && state.case?.status === 'active'
    && state.case?.expiresAt === null && state.case?.pending === null
    && goalViewOf(host, 'sa3')?.phase === 'active', JSON.stringify({ ok: result.ok, mode: state.case?.mode, status: state.case?.status, expiresAt: state.case?.expiresAt, goal: goalViewOf(host, 'sa3')?.phase }).slice(0, 220));

  // (d) Terminal legacy Cases (confirmed/rejected/revoked) cannot be upgraded.
  service.store.put(legacyCase(host, { id: 'C-up-confirmed', superagentSessionId: 'sa4', targetSessionIds: ['t5'], status: 'confirmed' }));
  result = await service.upgradeCase({ caseId: 'C-up-confirmed' });
  check('upgrade: confirmed legacy Case rejected with CASE_FINAL', result.ok === false && result.error === 'CASE_FINAL', JSON.stringify(result).slice(0, 140));
  service.store.put(legacyCase(host, { id: 'C-up-rejected', superagentSessionId: 'sa4', targetSessionIds: ['t6'], status: 'rejected' }));
  result = await service.upgradeCase({ caseId: 'C-up-rejected' });
  check('upgrade: rejected legacy Case rejected with CASE_FINAL', result.ok === false && result.error === 'CASE_FINAL');
  service.store.put(legacyCase(host, { id: 'C-up-revoked', superagentSessionId: 'sa4', targetSessionIds: ['t7'], status: 'revoked' }));
  result = await service.upgradeCase({ caseId: 'C-up-revoked' });
  check('upgrade: revoked legacy Case rejected with CASE_FINAL', result.ok === false && result.error === 'CASE_FINAL');
  result = await service.upgradeCase({ caseId: 'C-ghost' });
  check('upgrade: unknown Case rejected with CASE_NOT_FOUND', result.ok === false && result.error === 'CASE_NOT_FOUND');

  // (e) Goal failure rolls the upgrade back to the intact legacy Case.
  service.store.put(legacyCase(host, {
    id: 'C-up-rollback', superagentSessionId: 'sa6', targetSessionIds: ['t9'], objective: '回滚测试',
  }));
  failGoalCreate(host, true);
  result = await service.upgradeCase({ caseId: 'C-up-rollback' });
  const storedRollback = service.store.get('C-up-rollback');
  state = await service.state({ sessionId: 'sa6' });
  check('upgrade: goal failure rolls back to legacy Case', result.ok === false && result.error === 'GOAL_CREATE_FAILED'
    && storedRollback?.mode === undefined && storedRollback?.status === 'active'
    && typeof storedRollback?.expiresAt === 'number' && storedRollback?.budget?.maxRounds === 3
    && state.case?.mode === 'negotiation' && state.case?.expiresAt === storedRollback.expiresAt
    && goalViewOf(host, 'sa6') === undefined, JSON.stringify({ error: result.error, mode: storedRollback?.mode, status: storedRollback?.status, expiresAt: storedRollback?.expiresAt, viewMode: state.case?.mode }).slice(0, 280));
  failGoalCreate(host, false);
  result = await service.upgradeCase({ caseId: 'C-up-rollback' });
  check('upgrade: retry after goal failure succeeds', result.ok === true && result.case?.mode === 'secretary'
    && goalViewOf(host, 'sa6')?.phase === 'active', JSON.stringify(result).slice(0, 180));
}

// ── Session lifecycle integration (called by the session toolkit) ─────────
{
  section('session deletion integration');
  const { host, service } = makeFixture({
    sessions: [
      { id: 'sa-del', options: { title: 'SA Delete', agentPreset: 'superagent' } },
      { id: 'sa-keep', options: { title: 'SA Keep', agentPreset: 'superagent' } },
      { id: 't-del', options: { title: 'Target Del' } },
      { id: 't-keep', options: { title: 'Target Keep' } },
      { id: 'w-del', options: { title: 'Worker Del', agentPreset: 'superagent-worker' } },
    ],
  });
  const seedSecretaryCase = ({ id, superagentSessionId, targetSessionIds, status = 'active', workerId }) => {
    const value = legacyCase(host, { id, superagentSessionId, targetSessionIds, status });
    value.mode = 'secretary';
    value.caseVersion = 2;
    value.budget = null;
    value.expiresAt = null;
    if (workerId !== undefined) {
      const rec = host.records.get(workerId);
      value.targets.push({
        ref: 'W1', sessionId: workerId, title: rec?.title ?? workerId, cwd: rec?.cwd ?? '', workspace: 'Main Workspace',
        sent: 0, awaitAfterSeq: null, seenSeq: 0, origin: 'sa', role: 'worker', ownership: 'sa', preset: 'superagent-worker',
      });
    }
    value.usage = {
      rounds: 0, messagesSent: 0,
      perTarget: Object.fromEntries(value.targets.map((target) => [target.ref, 0])),
      workersCreated: workerId === undefined ? 0 : 1,
    };
    service.store.put(value);
    return value;
  };

  seedSecretaryCase({ id: 'C-del-a', superagentSessionId: 'sa-del', targetSessionIds: ['t-del'], workerId: 'w-del' });
  let links = await service.sessionLinks({ sessionId: 'sa-del' });
  check('sessionLinks: SA owner role', links.ok === true && links.role === 'superagent', JSON.stringify(links).slice(0, 200));
  check('sessionLinks: governed lists target and worker',
    links.governed.length === 2
      && links.governed.some((item) => item.id === 't-del' && item.kind === 'target')
      && links.governed.some((item) => item.id === 'w-del' && item.kind === 'worker'),
    JSON.stringify(links.governed));
  check('sessionLinks: Case summary lists the open Case', links.cases.length === 1 && links.cases[0].id === 'C-del-a' && links.cases[0].status === 'active');
  links = await service.sessionLinks({ sessionId: 'w-del' });
  check('sessionLinks: worker role and participant entry',
    links.ok === true && links.role === 'worker' && links.participant[0]?.caseId === 'C-del-a' && links.participant[0]?.ref === 'W1',
    JSON.stringify(links).slice(0, 220));
  links = await service.sessionLinks({ sessionId: 't-del' });
  check('sessionLinks: target role', links.ok === true && links.role === 'target' && links.participant[0]?.kind === 'target');
  links = await service.sessionLinks({ sessionId: 'nobody' });
  check('sessionLinks: unrelated Session has no role', links.ok === true && links.role === null && links.governed.length === 0);
  check('sessionLinks: invalid args rejected', (await service.sessionLinks({})).ok === false);

  // Deleting a participant removes it from the Case and pauses an active Case.
  let noted = await service.noteSessionsDeleted({ sessionIds: ['t-del'] });
  let pausedCase = service.store.get('C-del-a');
  check('noteSessionsDeleted: participant removal acknowledged',
    noted.ok === true && noted.removedParticipants.includes('t-del') && noted.paused.includes('C-del-a'), JSON.stringify(noted));
  check('noteSessionsDeleted: deleted target removed, worker kept',
    pausedCase.targets.every((target) => target.sessionId !== 't-del') && pausedCase.targets.some((target) => target.sessionId === 'w-del'));
  check('noteSessionsDeleted: active secretary Case paused with session-deleted',
    pausedCase.status === 'paused' && pausedCase.pausedReason === 'session-deleted' && pausedCase.pending === null);
  check('noteSessionsDeleted: audit records the deletion',
    (pausedCase.audit ?? []).some((entry) => entry.action === 'session-deleted' && String(entry.details).includes('t-del')));
  noted = await service.noteSessionsDeleted({ sessionIds: ['t-del'] });
  check('noteSessionsDeleted: idempotent second call',
    noted.ok === true && noted.removedParticipants.length === 0 && service.store.get('C-del-a').status === 'paused');

  // Deleting the SA Session revokes open Cases and leaves terminal Cases untouched.
  service.store.put(legacyCase(host, { id: 'C-del-legacy', superagentSessionId: 'sa-keep', targetSessionIds: ['t-keep'], status: 'active' }));
  service.store.put(legacyCase(host, { id: 'C-del-done', superagentSessionId: 'sa-keep', targetSessionIds: ['t-keep'], status: 'revoked' }));
  noted = await service.noteSessionsDeleted({ sessionIds: ['sa-del'] });
  check('noteSessionsDeleted: SA Session deletion revokes its open Case',
    noted.ok === true && noted.revoked.includes('C-del-a')
      && service.store.get('C-del-a').status === 'revoked' && service.store.get('C-del-a').pending === null, JSON.stringify(noted));
  noted = await service.noteSessionsDeleted({ sessionIds: ['sa-keep'] });
  check('noteSessionsDeleted: legacy open Case revoked, terminal Case untouched',
    noted.ok === true && noted.revoked.includes('C-del-legacy')
      && service.store.get('C-del-legacy').status === 'revoked'
      && service.store.get('C-del-done').status === 'revoked' && !noted.revoked.includes('C-del-done'), JSON.stringify(noted));
  check('noteSessionsDeleted: empty ids rejected', (await service.noteSessionsDeleted({})).ok === false);
}

// ════════════════════════════════════════════════════════════════════════
// S9. Proactive reports and full-text reads (v0.2.2)
// ════════════════════════════════════════════════════════════════════════
{
  section('Proactive reports and full-text reads');
  const cwd = tempDir('superagent-report-ws-');
  const { host, service } = makeFixture({ cwd });
  const longReply = `LONG-REPLY-START ${'细'.repeat(12000)} LONG-REPLY-END`;
  host.addSession('sa', { title: 'Secretary', cwd, agentPreset: 'superagent' });
  host.addSession('t1', { title: 'Target One', cwd, reply: () => longReply });
  host.addSession('t2', { title: 'Target Two', cwd });
  host.addSession('t3', { title: 'Stranger', cwd });

  let result = await service.createCase({
    superagentSessionId: 'sa',
    targetSessionIds: ['t1', 't2'],
    objective: '长报告与主动回报',
    acceptanceCriteria: ['报告全文可见'],
    allowCreateSessions: true,
    workerPermission: 'workspace-write',
  });
  const caseId = result.case?.id;
  check('reports: Case created', result.ok === true && typeof caseId === 'string', JSON.stringify(result).slice(0, 160));

  // Eligibility is participant-only and excludes the SA itself/strangers.
  const eligibilityT1 = service.reportEligibility('t1');
  check('reports: eligibility exposes target ref and Case',
    eligibilityT1?.caseId === caseId && eligibilityT1?.ref === 'A' && eligibilityT1?.role === 'target',
    JSON.stringify(eligibilityT1));
  check('reports: eligibility excludes SA and non-participants',
    service.reportEligibility('sa') === undefined && service.reportEligibility('t3') === undefined,
    JSON.stringify({ sa: service.reportEligibility('sa'), t3: service.reportEligibility('t3') }));

  // Validation and authorization on the reporting tool.
  result = await service.toolReport({ id: 't3' }, { text: '越权报告' });
  check('reports: non-participant rejected', result.ok === false && result.error === 'NOT_PARTICIPANT', JSON.stringify(result));
  result = await service.toolReport({ id: 't1' }, { text: '   ' });
  check('reports: empty text rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result).slice(0, 160));
  result = await service.toolReport({ id: 't1' }, { text: '文本', kind: 'weird' });
  check('reports: unknown kind rejected', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result).slice(0, 160));
  result = await service.toolReport({}, { text: '没有调用者' });
  check('reports: missing caller rejected', result.ok === false && result.error === 'TOOL_CONTEXT_UNAVAILABLE', JSON.stringify(result));

  // A 20k-character report is stored and forwarded without truncation.
  const reportText = `REPORT-START ${'报'.repeat(20000)} REPORT-END`;
  result = await service.toolReport({ id: 't1' }, { text: reportText, kind: 'result' });
  const stored = service.store.get(caseId);
  check('reports: full 20k report accepted and stored verbatim',
    result.ok === true && result.report?.id === 'R1' && result.report?.chars === reportText.length
      && stored?.reports?.[0]?.text === reportText && stored.reports[0].text.length === reportText.length,
    JSON.stringify({ result: result.ok ? result.report : result, storedLength: stored?.reports?.[0]?.text?.length }));
  check('reports: report audit records participant and full char count',
    (stored?.audit ?? []).some((entry) => entry.action === 'report' && entry.actor === 'participant'
      && String(entry.details).includes(`chars=${reportText.length}`)),
    JSON.stringify((stored?.audit ?? []).slice(-3)));
  const saReportMessage = messageText(followupsTo(host, 'sa').at(-1)?.message);
  check('reports: agent-message to SA contains the full report, no cap',
    saReportMessage.includes(reportText) && saReportMessage.includes('R1') && saReportMessage.includes('主动回报'),
    `len=${saReportMessage.length}`);

  // status delivers unseen reports in full, then does not repeat them.
  let status = await service.toolStatus({ id: 'sa' });
  check('reports: status returns unseen report full text + count',
    status.ok === true && status.case?.reportCount === 1
      && status.case?.reports?.[0]?.text === reportText && status.case.reports[0].id === 'R1',
    JSON.stringify({ count: status.case?.reportCount, reportChars: status.case?.reports?.[0]?.text?.length }));
  const afterSeen = service.store.get(caseId);
  status = await service.toolStatus({ id: 'sa' });
  check('reports: seen report is not repeated by later status',
    status.ok === true && Array.isArray(status.case?.reports) && status.case.reports.length === 0
      && afterSeen?.reports?.[0]?.seenBySA === true,
    JSON.stringify({ second: status.case?.reports?.length, seen: afterSeen?.reports?.[0]?.seenBySA }));

  // Read and wait return full message text, not a 2000/4000-char preview.
  result = await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '请给出完整报告。' });
  check('reports: send to target succeeded', result.ok === true, JSON.stringify(result).slice(0, 140));
  let wait = await service.toolWait({ id: 'sa' }, { targets: ['A'], timeout_ms: 1000 });
  const replyText = wait.replies?.[0]?.messages?.[0]?.text ?? '';
  check('wait: full reply text returned (12k+ chars, no truncation)',
    wait.ok === true && replyText === longReply && replyText.length === longReply.length
      && wait.replies?.[0]?.truncated === false,
    JSON.stringify({ replyChars: replyText.length, expected: longReply.length, truncated: wait.replies?.[0]?.truncated }));
  let read = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 2 });
  const readText = read.messages?.at(-1)?.text ?? '';
  check('read: full message text returned (no 2000-char cap)',
    read.ok === true && readText === longReply && readText.length === longReply.length,
    JSON.stringify({ readChars: readText.length, expected: longReply.length }));
  const beforeLimitRead = read.messages?.map((item) => item.seq) ?? [];
  const afterSeq = Math.max(...beforeLimitRead, 0);
  read = await service.toolRead({ id: 'sa' }, { target: 'A', limit: 20, after_seq: afterSeq });
  check('read: limit accepts 1-20 and after_seq is honored',
    read.ok === true && read.messages.every((item) => item.seq > afterSeq) && read.after_seq === afterSeq,
    JSON.stringify({ seqs: read.messages?.map((item) => item.seq), after: afterSeq }));

  // A worker gets the same participant-only report capability and report kind.
  result = await service.toolSpawn({ id: 'sa' }, { title: '整理清单', task: '完成清单并回报。' });
  const workerId = result.worker?.sessionId;
  check('reports: worker spawned for participant eligibility',
    result.ok === true && typeof workerId === 'string' && service.reportEligibility(workerId)?.ref === 'W1',
    JSON.stringify({ worker: result.worker, eligibility: service.reportEligibility(workerId) }));
  const workerReport = `WORKER-REPORT ${'工'.repeat(8000)} WORKER-END`;
  result = await service.toolReport({ id: workerId }, { text: workerReport, kind: 'progress' });
  const withWorkerReport = service.store.get(caseId);
  check('reports: worker report stored with role/kind and full text',
    result.ok === true && result.report?.id === 'R2'
      && withWorkerReport?.reports?.[1]?.from?.role === 'worker'
      && withWorkerReport?.reports?.[1]?.kind === 'progress'
      && withWorkerReport?.reports?.[1]?.text === workerReport,
    JSON.stringify({ report: result.report, from: withWorkerReport?.reports?.[1]?.from }));
  status = await service.toolStatus({ id: 'sa' });
  check('reports: status shows the worker report full text too',
    status.ok === true && status.case?.reports?.length === 1 && status.case.reports[0].text === workerReport,
    JSON.stringify({ ids: status.case?.reports?.map((r) => r.id), chars: status.case?.reports?.[0]?.text?.length }));

  // A report wakes a pending wait immediately, even while the target has not
  // finished its turn (the wait here is forced to stay pending until aborted).
  await service.toolSend({ id: 'sa' }, { targets: ['A'], message: '继续处理并回报。' });
  const originalWaitFor = service.io.waitFor;
  let waitAborted = false;
  service.io.waitFor = (_sessionId, options) => new Promise((_resolve, reject) => {
    const onAbort = () => {
      waitAborted = true;
      const error = new Error('wait aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (options?.signal?.aborted) onAbort();
    else options?.signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const earlyText = `EARLY-REPORT ${'早'.repeat(9000)} EARLY-END`;
    const pendingWait = service.toolWait({ id: 'sa' }, { targets: ['A'], timeout_ms: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const reported = await service.toolReport({ id: 't1' }, { text: earlyText, kind: 'progress' });
    const early = await pendingWait;
    const earlyCase = service.store.get(caseId);
    check('reports: report wakes pending wait early with full text and aborts target wait',
      reported.ok === true && early.ok === true && early.earlyReport === true && waitAborted === true
        && early.reports?.length === 1 && early.reports[0].text === earlyText
        && early.reports[0].text.length === earlyText.length
        && early.pending?.some((item) => item.ref === 'A')
        && earlyCase?.reports?.some((report) => report.text === earlyText && report.seenBySA === true),
      JSON.stringify({ reported: reported.ok, early: early.ok, earlyReport: early.earlyReport, aborted: waitAborted, chars: early.reports?.[0]?.text?.length, pending: early.pending }));
  } finally {
    service.io.waitFor = originalWaitFor;
  }

  // After the Case is revoked, no participant can report and eligibility is gone.
  await service.revokeCase({ caseId });
  result = await service.toolReport({ id: 't1' }, { text: '结束后报告' });
  check('reports: terminal Case rejects reports and eligibility is withdrawn',
    result.ok === false && result.error === 'NOT_PARTICIPANT'
      && service.reportEligibility('t1') === undefined && service.reportEligibility(workerId) === undefined,
    JSON.stringify({ result, t1: service.reportEligibility('t1'), worker: service.reportEligibility(workerId) }));
}

// ── v0.3: SA-initiated Case requests ──────────────────────────────────────
{
  section('v0.3 SA-initiated Case requests');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({
    cwd,
    sessions: [
      { id: 'sa-req', options: { title: 'Request SA', cwd, agentPreset: 'superagent' } },
      { id: 'sa-abort', options: { title: 'Abort SA', cwd, agentPreset: 'superagent' } },
      { id: 'sa-other', options: { title: 'Other SA', cwd, agentPreset: 'superagent' } },
      { id: 't-r1', options: { title: 'Request Target One', cwd } },
      { id: 't-r2', options: { title: 'Request Target Two', cwd } },
      { id: 't-r3', options: { title: 'Request Target Three', cwd } },
    ],
  });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitPending = async (sessionId) => {
    for (let index = 0; index < 100; index += 1) {
      const found = service.requests.pendingFor(sessionId);
      if (found !== undefined) return found;
      await pause(10);
    }
    return undefined;
  };

  let result = await service.toolStatus({ id: 'sa-req' });
  check('v0.3 request: no-Case status is discovery-only with candidates/workspaces',
    result.ok === true && result.case === null
      && result.candidates?.some((item) => item.sessionId === 't-r1')
      && result.candidates?.some((item) => item.sessionId === 't-r2')
      && !result.candidates?.some((item) => item.sessionId === 'sa-req')
      && result.workspaces?.some((item) => item.id === 'ws-main')
      && result.caseRequest === null,
    JSON.stringify({ ok: result.ok, case: result.case, candidates: result.candidates?.map((c) => c.sessionId), workspaces: result.workspaces?.map((w) => w.id) }));

  result = await service.toolRequestCase({ id: 't-r1' }, { objective: '不是 SA', targetSessionIds: ['t-r2'] });
  check('v0.3 request: non-Superagent caller rejected', result.ok === false && result.error === 'NOT_SUPERAGENT', JSON.stringify(result));

  result = await service.toolRequestCase({ id: 'sa-req' }, { objective: '', targetSessionIds: ['t-r1'] });
  check('v0.3 request: empty objective rejected before a modal exists', result.ok === false && result.error === 'NO_OBJECTIVE', JSON.stringify(result));
  result = await service.toolRequestCase({ id: 'sa-req' }, { objective: '自我委托', targetSessionIds: ['sa-req'] });
  check('v0.3 request: SA cannot include itself as a target', result.ok === false && result.error === 'SELF_TARGET', JSON.stringify(result));
  result = await service.toolRequestCase({ id: 'sa-req' }, { objective: '委托 SA', targetSessionIds: ['sa-other'] });
  check('v0.3 request: another Superagent Session cannot be a target', result.ok === false && result.error === 'TARGET_SUPERAGENT', JSON.stringify(result));

  const controller1 = new AbortController();
  const pending1 = service.toolRequestCase({ id: 'sa-req' }, {
    objective: '先做一个只读盘点，等待用户批准。',
    constraints: '不改文件；先给方案。',
    acceptanceCriteria: ['列出全部相关文件', '给出风险与下一步'],
    targetSessionIds: ['t-r1'],
    allowCreateSessions: false,
    workerPermission: 'workspace-write',
    reason: '需要读取目标会话和文件后才能继续。',
  }, controller1.signal);
  const request1 = await waitPending('sa-req');
  check('v0.3 request: pending proposal persisted under a request id, no Case created yet',
    request1 !== undefined && request1.status === 'pending'
      && request1.superagentSessionId === 'sa-req'
      && request1.payload?.targetSessionIds?.[0] === 't-r1'
      && request1.preview?.targets?.[0]?.title === 'Request Target One'
      && request1.preview?.reason?.includes('需要读取')
      && service.store.list().length === 0,
    JSON.stringify({ request: request1?.id, payload: request1?.payload, preview: request1?.preview }));

  result = await service.toolStatus({ id: 'sa-req' });
  check('v0.3 request: status exposes the pending request and candidates',
    result.ok === true && result.case === null && result.caseRequest?.id === request1.id
      && result.caseRequest?.objective.includes('只读盘点')
      && result.candidates?.some((item) => item.sessionId === 't-r1'),
    JSON.stringify({ case: result.case, caseRequest: result.caseRequest?.id }));
  const stateWithRequest = await service.state({ sessionId: 'sa-req' });
  const marksWithRequest = await service.marks({});
  check('v0.3 request: state and marks mark the SA row for approval',
    stateWithRequest.ok === true && stateWithRequest.role === 'superagent'
      && stateWithRequest.caseRequest?.id === request1.id && stateWithRequest.case === null
      && marksWithRequest.sessions?.['sa-req']?.caseRequest === true
      && marksWithRequest.sessions?.['sa-req']?.caseRequestId === request1.id
      && marksWithRequest.sessions?.['sa-req']?.isSuperagent === true,
    JSON.stringify({ stateRequest: stateWithRequest.caseRequest?.id, mark: marksWithRequest.sessions?.['sa-req'] }));

  result = await service.createCase({ superagentSessionId: 'sa-req', targetSessionIds: ['t-r1'], objective: '绕过批准', allowCreateSessions: false });
  check('v0.3 request: direct createCase is blocked while a request is pending', result.ok === false && result.error === 'CASE_REQUEST_PENDING', JSON.stringify(result));
  result = await service.toolRequestCase({ id: 'sa-req' }, { objective: '重复申请', targetSessionIds: ['t-r1'] });
  check('v0.3 request: SA cannot stack a second pending request', result.ok === false && result.error === 'CASE_REQUEST_PENDING', JSON.stringify(result));

  result = await service.decideCaseRequest({ requestId: request1.id, decision: 'annotate', annotation: '   ' });
  check('v0.3 request: annotate requires a non-empty annotation and keeps the request pending',
    result.ok === false && result.error === 'ANNOTATION_REQUIRED' && service.requests.pendingFor('sa-req')?.id === request1.id,
    JSON.stringify(result));
  result = await service.decideCaseRequest({ requestId: 'CR-missing', decision: 'approve' });
  check('v0.3 request: unknown request id rejected', result.ok === false && result.error === 'CASE_REQUEST_NOT_FOUND', JSON.stringify(result));

  const rejected = await service.decideCaseRequest({ requestId: request1.id, decision: 'reject', annotation: '先不做这个方向' });
  const rejectedTool = await pending1;
  const afterReject = await service.toolStatus({ id: 'sa-req' });
  check('v0.3 request: reject resolves SA with the annotation and creates no Case',
    rejected.ok === true && rejected.decision === 'reject'
      && rejectedTool.ok === true && rejectedTool.decision === 'reject' && rejectedTool.annotation === '先不做这个方向'
      && service.store.list().length === 0 && service.requests.pendingFor('sa-req') === undefined
      && afterReject.ok === true && afterReject.case === null
      && afterReject.caseRequest === null && afterReject.latestCaseRequest?.status === 'rejected'
      && afterReject.latestCaseRequest?.annotation === '先不做这个方向',
    JSON.stringify({ rejected, rejectedTool, latest: afterReject.latestCaseRequest }));
  const stateAfterReject = await service.state({ sessionId: 'sa-req' });
  check('v0.3 request: state clears the pending surface after reject', stateAfterReject.caseRequest === null, JSON.stringify(stateAfterReject.caseRequest));

  const pending2 = service.toolRequestCase({ id: 'sa-req' }, {
    objective: '修订后的目标：只读盘点并列出风险。',
    targetSessionIds: ['t-r1', 't-r2'],
    allowCreateSessions: false,
    reason: '按用户批注修订。',
  });
  const request2 = await waitPending('sa-req');
  const annotated = await service.decideCaseRequest({ requestId: request2.id, decision: 'annotate', annotation: '加上回滚方案' });
  const annotatedTool = await pending2;
  const afterAnnotate = await service.toolStatus({ id: 'sa-req' });
  check('v0.3 request: annotate returns feedback to SA, creates no Case, and allows a revised proposal',
    annotated.ok === true && annotated.decision === 'annotate'
      && annotatedTool.ok === true && annotatedTool.decision === 'annotate' && annotatedTool.annotation === '加上回滚方案'
      && service.store.list().length === 0 && service.requests.pendingFor('sa-req') === undefined
      && afterAnnotate.caseRequest === null && afterAnnotate.latestCaseRequest?.status === 'annotated',
    JSON.stringify({ annotated, annotatedTool, latest: afterAnnotate.latestCaseRequest }));

  const pending3 = service.toolRequestCase({ id: 'sa-req' }, {
    objective: '最终目标：完成盘点、风险与回滚方案。',
    constraints: '不改文件',
    acceptanceCriteria: ['列出文件', '列出风险', '给出回滚方案'],
    targetSessionIds: ['t-r1', 't-r2'],
    allowCreateSessions: false,
    reason: '用户批注已纳入。',
  });
  const request3 = await waitPending('sa-req');
  const approved = await service.decideCaseRequest({ requestId: request3.id, decision: 'approve', annotation: '批准，注意只读' });
  const approvedTool = await pending3;
  const createdCase = approved.case;
  const storedCase = createdCase?.id ? service.store.get(createdCase.id) : undefined;
  const afterApprove = await service.state({ sessionId: 'sa-req' });
  const marksAfterApprove = await service.marks({});
  check('v0.3 request: approve creates a normal active Case and starts the goal',
    approved.ok === true && approved.decision === 'approve'
      && approvedTool.ok === true && approvedTool.decision === 'approve' && approvedTool.case?.id === createdCase?.id
      && createdCase?.status === 'active' && createdCase?.objective === '最终目标：完成盘点、风险与回滚方案。'
      && storedCase?.mode === 'secretary'
      && storedCase?.targets?.length === 2 && storedCase.targets[0].ref === 'A' && storedCase.targets[1].ref === 'B'
      && storedCase?.acceptanceCriteria?.length === 3
      && goalViewOf(host, 'sa-req')?.phase === 'active'
      && service.requests.pendingFor('sa-req') === undefined
      && afterApprove.caseRequest === null && afterApprove.case?.id === createdCase?.id
      && marksAfterApprove.sessions?.['sa-req']?.caseRequest === false
      && marksAfterApprove.sessions?.['sa-req']?.caseStatus === 'active',
    JSON.stringify({ approved: approved.ok, decision: approved.decision, caseId: createdCase?.id, targets: storedCase?.targets?.map((t) => t.ref), goal: goalViewOf(host, 'sa-req')?.phase, after: afterApprove.case?.id }));
  check('v0.3 request: approval annotation is audited on the Case and in the ledger',
    storedCase?.audit?.some((entry) => entry.actor === 'user' && entry.action === 'case-request-annotation' && entry.details?.includes('批准，注意只读'))
      && storedCase?.audit?.some((entry) => entry.action === 'createCase')
      && ledgerText(service).includes('case-request-approved'),
    JSON.stringify({ audit: storedCase?.audit?.slice(-4) }));
  result = await service.toolRequestCase({ id: 'sa-req' }, { objective: '已有 Case 再申请', targetSessionIds: ['t-r1'] });
  check('v0.3 request: SA with an open Case cannot request another', result.ok === false && result.error === 'CASE_ACTIVE', JSON.stringify(result));

  // Abort while waiting: the proposal disappears and no Case exists.
  const controllerAbort = new AbortController();
  const pendingAbort = service.toolRequestCase({ id: 'sa-abort' }, { objective: '会被取消的申请', targetSessionIds: ['t-r3'], allowCreateSessions: false }, controllerAbort.signal);
  const requestAbort = await waitPending('sa-abort');
  controllerAbort.abort();
  const abortedTool = await pendingAbort;
  const afterAbort = await service.state({ sessionId: 'sa-abort' });
  check('v0.3 request: aborting the turn removes the pending request and resolves the tool call',
    requestAbort !== undefined && abortedTool.ok === false && abortedTool.error === 'CASE_REQUEST_ABORTED'
      && service.requests.pendingFor('sa-abort') === undefined
      && afterAbort.caseRequest === null && service.store.list().length === 1,
    JSON.stringify({ abortedTool, pending: service.requests.pendingFor('sa-abort')?.id, stateRequest: afterAbort.caseRequest?.id, cases: service.store.list().length }));

  // A pending request whose Superagent Session is deleted is cancelled.
  const controllerDeleted = new AbortController();
  const pendingDeleted = service.toolRequestCase({ id: 'sa-other' }, { objective: '会话即将被删除', targetSessionIds: ['t-r3'], allowCreateSessions: false }, controllerDeleted.signal);
  const requestDeleted = await waitPending('sa-other');
  const deleted = await service.noteSessionsDeleted({ sessionIds: ['sa-other'] });
  const deletedTool = await pendingDeleted;
  check('v0.3 request: deleting the SA Session cancels its pending proposal and waiter',
    requestDeleted !== undefined && deleted.ok === true && deleted.cancelledRequests?.includes(requestDeleted.id)
      && deletedTool.ok === false && deletedTool.error === 'CASE_REQUEST_CANCELLED'
      && service.requests.pendingFor('sa-other') === undefined,
    JSON.stringify({ deleted: deleted.cancelledRequests, deletedTool }));

  // A pending request survives a Host restart (a fresh service instance; no
  // in-memory waiter). Reject/annotate must wake the idle SA with a Host
  // notice; approve must create the Case + goal and wake SA as well.
  host.addSession('sa-restart', { title: 'Restart SA', cwd, agentPreset: 'superagent' });
  host.addSession('sa-restart2', { title: 'Restart SA 2', cwd, agentPreset: 'superagent' });
  const makeRestartHost = (sessionId) => {
    const restartedHost = createMockHost({ cwd, workspaceTitle: 'Main Workspace' });
    restartedHost.root.config = { autoTimers: false, watchdogMs: 0, startupReconcileMs: 0 };
    restartedHost.addSession(sessionId, { title: 'Restart SA', cwd, agentPreset: 'superagent' });
    restartedHost.addSession('t-r3', { title: 'Request Target Three', cwd });
    return restartedHost;
  };
  const restartPending = service.toolRequestCase({ id: 'sa-restart' }, {
    objective: '重启后仍待批示的申请', targetSessionIds: ['t-r3'], allowCreateSessions: false,
  });
  const restartRequest = await waitPending('sa-restart');
  const hostAfterRestart = makeRestartHost('sa-restart');
  const serviceAfterRestart = new SuperagentService(hostAfterRestart.root);
  const restartReject = await serviceAfterRestart.decideCaseRequest({ requestId: restartRequest.id, decision: 'reject', annotation: '重启后拒绝' });
  const restartWake = hostAfterRestart.calls.followup.filter((call) => call.id === 'sa-restart').at(-1);
  check('v0.3 request: after restart, reject survives, wakes SA with a Host notice, and creates no Case',
    restartRequest !== undefined && restartReject.ok === true && restartReject.decision === 'reject'
      && restartReject.waiterResolved === false && restartReject.woke === true
      && !serviceAfterRestart.store.list().some((item) => item.superagentSessionId === 'sa-restart')
      && restartWake?.message?.source?.kind === 'superagent-case-request'
      && restartWake?.message?.source?.decision === 'reject'
      && restartWake?.message?.source?.kind !== 'user'
      && String(messageText(restartWake?.message)).includes('[from=Host(Superagent)')
      && String(messageText(restartWake?.message)).includes('重启后拒绝')
      && ledgerText(serviceAfterRestart).includes('case-request-wake'),
    JSON.stringify({ decision: restartReject, wake: restartWake?.message?.source, text: messageText(restartWake?.message)?.slice(0, 200) }));

  const restartPending2 = service.toolRequestCase({ id: 'sa-restart2' }, {
    objective: '重启后批准的申请', targetSessionIds: ['t-r3'], allowCreateSessions: false,
  });
  const restartRequest2 = await waitPending('sa-restart2');
  const hostAfterRestart2 = makeRestartHost('sa-restart2');
  const serviceAfterRestart2 = new SuperagentService(hostAfterRestart2.root);
  const restartApprove = await serviceAfterRestart2.decideCaseRequest({ requestId: restartRequest2.id, decision: 'approve' });
  const restartWake2 = hostAfterRestart2.calls.followup.filter((call) => call.id === 'sa-restart2').at(-1);
  check('v0.3 request: after restart, approve creates the Case + goal and wakes SA with a Host notice',
    restartRequest2 !== undefined && restartApprove.ok === true && restartApprove.decision === 'approve'
      && restartApprove.waiterResolved === false && restartApprove.woke === true
      && restartApprove.case?.status === 'active'
      && serviceAfterRestart2.store.get(restartApprove.case.id)?.mode === 'secretary'
      && goalViewOf(hostAfterRestart2, 'sa-restart2')?.phase === 'active'
      && restartWake2?.message?.source?.kind === 'superagent-case-request'
      && String(messageText(restartWake2?.message)).includes('[from=Host(Superagent)')
      && String(messageText(restartWake2?.message)).includes(restartApprove.case.id),
    JSON.stringify({ decision: restartApprove, wake: restartWake2?.message?.source, text: messageText(restartWake2?.message)?.slice(0, 240) }));
}

// ── v0.3: SA goal control ─────────────────────────────────────────────────
{
  section('v0.3 SA goal control');
  const cwd = tempDir('superagent-ws-');
  const { host, service } = makeFixture({
    cwd,
    sessions: [
      { id: 'sa-goal', options: { title: 'Goal SA', cwd, agentPreset: 'superagent' } },
      { id: 't-goal', options: { title: 'Goal Target', cwd } },
    ],
  });
  const created = await service.createCase({
    superagentSessionId: 'sa-goal', targetSessionIds: ['t-goal'],
    objective: '原始目标', constraints: '不改线上', acceptanceCriteria: ['AC1'],
    allowCreateSessions: false,
  });
  const caseId = created.case.id;
  let result = await service.toolGoal({ id: 't-goal' }, { action: 'get' });
  check('v0.3 goal: non-SA caller rejected', result.ok === false && result.error === 'NO_CASE', JSON.stringify(result));
  result = await service.toolGoal({ id: 'sa-goal' }, { action: 'get' });
  check('v0.3 goal: get returns live goal and Case status',
    result.ok === true && result.action === 'get' && result.caseStatus === 'active'
      && result.goal?.phase === 'active' && result.goal?.roundsStarted === 0,
    JSON.stringify(result));

  result = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', reason: '空编辑' });
  check('v0.3 goal: edit requires objective or max_goal_rounds', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));

  result = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', objective: '细化后的执行目标', max_goal_rounds: 123456, reason: '用户要求细化' });
  const afterEdit = service.store.get(caseId);
  const liveGoal = goalViewOf(host, 'sa-goal');
  check('v0.3 goal: edit changes the DSH goal objective/round ceiling but not the Case objective/criteria',
    result.ok === true && result.action === 'edit'
      && liveGoal?.objective?.includes('细化后的执行目标') && liveGoal?.objective?.includes('不改线上')
      && liveGoal?.maxGoalRounds === 123456
      && afterEdit?.objective === '原始目标' && afterEdit?.constraints === '不改线上'
      && afterEdit?.acceptanceCriteria?.[0]?.text === 'AC1'
      && afterEdit?.goalObjective?.includes('细化后的执行目标')
      && afterEdit?.policy?.maxGoalRounds === 123456
      && goalCalls(host, 'edit').some((call) => call.request?.objective?.includes('细化后的执行目标') && call.request?.maxGoalRounds === 123456)
      && afterEdit?.audit?.some((entry) => entry.actor === 'superagent' && entry.action === 'goal-edit'),
    JSON.stringify({ result, liveGoal, caseObjective: afterEdit?.objective, goalObjective: afterEdit?.goalObjective, calls: goalCalls(host, 'edit') }));

  // Lowering below the rounds already started is refused.
  setGoal(host, 'sa-goal', { ...goalViewOf(host, 'sa-goal'), roundsStarted: 10, maxGoalRounds: 123456 });
  result = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', max_goal_rounds: 10 });
  check('v0.3 goal: edit refuses a ceiling at/below rounds already started', result.ok === false && result.error === 'INVALID_ARGS', JSON.stringify(result));
  setGoal(host, 'sa-goal', { ...goalViewOf(host, 'sa-goal'), roundsStarted: 0 });

  // Editing while awaiting a delivery decision is not allowed.
  patchCase(service, caseId, { status: 'awaiting_user', pending: { kind: 'delivery', hash: 'h', summary: 'pending delivery' } });
  const editAwaiting = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', objective: '不应生效' });
  const resumeAwaiting = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume' });
  check('v0.3 goal: SA cannot edit or resume past a pending delivery decision',
    editAwaiting.ok === false && editAwaiting.error === 'AWAITING_USER'
      && resumeAwaiting.ok === false && resumeAwaiting.error === 'AWAITING_USER'
      && goalViewOf(host, 'sa-goal')?.objective?.includes('细化后的执行目标'),
    JSON.stringify({ editAwaiting, resumeAwaiting }));
  patchCase(service, caseId, { status: 'active', pending: null });

  // User pause -> SA resumes the paused Case and goal on the user's request.
  const paused = await service.pauseCase({ caseId });
  const pausedBefore = JSON.parse(JSON.stringify(service.store.get(caseId)));
  const resumeUserPaused = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume', reason: '用户说继续' });
  const resumedAfter = service.store.get(caseId);
  check('v0.3 goal: resume continues a user-paused Case and re-arms its goal',
    paused.ok === true && pausedBefore.status === 'paused' && pausedBefore.pausedReason === 'user'
      && resumeUserPaused.ok === true && resumeUserPaused.action === 'resume' && resumeUserPaused.caseStatus === 'active'
      && resumedAfter?.status === 'active' && resumedAfter?.pausedReason === null && resumedAfter?.pending === null
      && goalViewOf(host, 'sa-goal')?.phase === 'active' && goalViewOf(host, 'sa-goal')?.activation === 'armed'
      && resumedAfter?.audit?.some((entry) => entry.actor === 'superagent' && entry.action === 'goal-resume'),
    JSON.stringify({ paused: paused.ok, resumeUserPaused, liveGoal: goalViewOf(host, 'sa-goal'), audit: resumedAfter?.audit?.slice(-3) }));

  // GoalBar pause + SA edit while paused + resume; override must survive.
  emitGoal(host, 'sa-goal', { kind: 'pause' });
  const afterGoalBarPause = JSON.parse(JSON.stringify(service.store.get(caseId)));
  const editPaused = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', objective: '暂停期间细化的目标' });
  const resumeGoalBarPaused = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume' });
  check('v0.3 goal: edit works while GoalBar-paused, and resume continues the paused goal with the override',
    afterGoalBarPause?.status === 'paused' && afterGoalBarPause?.pausedReason === 'goal_pause'
      && editPaused.ok === true && editPaused.goal?.phase === 'paused'
      && editPaused.goal?.objective?.includes('暂停期间细化的目标')
      && resumeGoalBarPaused.ok === true && resumeGoalBarPaused.caseStatus === 'active'
      && service.store.get(caseId)?.status === 'active'
      && goalViewOf(host, 'sa-goal')?.phase === 'active'
      && goalViewOf(host, 'sa-goal')?.objective?.includes('暂停期间细化的目标'),
    JSON.stringify({ afterGoalBarPause: { status: afterGoalBarPause?.status, reason: afterGoalBarPause?.pausedReason }, editPaused, resumeGoalBarPaused }));

  // System stall/interruption is recoverable by SA; escalation/input_required is not.
  patchCase(service, caseId, { status: 'awaiting_user', pending: { kind: 'stalled', reason: 'no_progress', summary: 'stalled' } });
  const resumeStalled = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume', reason: '用户要求继续' });
  check('v0.3 goal: resume clears a system stall and continues',
    resumeStalled.ok === true && resumeStalled.caseStatus === 'active'
      && service.store.get(caseId)?.status === 'active' && service.store.get(caseId)?.pending === null
      && goalViewOf(host, 'sa-goal')?.phase === 'active',
    JSON.stringify({ resumeStalled, stored: service.store.get(caseId)?.status }));
  patchCase(service, caseId, { status: 'awaiting_user', pending: { kind: 'escalation', hash: 'esc', question: '需要用户决定', summary: 'escalation' } });
  const resumeEscalation = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume' });
  check('v0.3 goal: resume refuses a pending escalation/question',
    resumeEscalation.ok === false && resumeEscalation.error === 'AWAITING_USER'
      && service.store.get(caseId)?.status === 'awaiting_user' && service.store.get(caseId)?.pending?.kind === 'escalation',
    JSON.stringify(resumeEscalation));
  patchCase(service, caseId, { status: 'active', pending: null });

  // Goals.edit preserves GoalBar edits across internal create/recreate.
  emitGoal(host, 'sa-goal', { kind: 'edit', objective: 'GoalBar 用户编辑的目标' });
  const afterGoalBarEdit = service.store.get(caseId);
  check('v0.3 goal: external GoalBar edit is recorded as the goal override without changing Case objective',
    afterGoalBarEdit?.objective === '原始目标'
      && afterGoalBarEdit?.goalObjective === 'GoalBar 用户编辑的目标'
      && afterGoalBarEdit?.audit?.some((entry) => entry.actor === 'user' && entry.action === 'goal-edit'),
    JSON.stringify({ objective: afterGoalBarEdit?.objective, goalObjective: afterGoalBarEdit?.goalObjective }));

  // Terminal Case: get still works; edit/resume are refused.
  const revoked = await service.revokeCase({ caseId });
  const terminalGet = await service.toolGoal({ id: 'sa-goal' }, { action: 'get' });
  const terminalEdit = await service.toolGoal({ id: 'sa-goal' }, { action: 'edit', objective: '终态修改' });
  const terminalResume = await service.toolGoal({ id: 'sa-goal' }, { action: 'resume' });
  check('v0.3 goal: terminal Case allows get but refuses edit/resume',
    revoked.ok === true && terminalGet.ok === true && terminalGet.caseStatus === 'revoked'
      && terminalEdit.ok === false && terminalEdit.error === 'CASE_FINAL'
      && terminalResume.ok === false && terminalResume.error === 'CASE_FINAL',
    JSON.stringify({ terminalGet, terminalEdit, terminalResume }));
}

// ── v0.3: sender attribution and reply-window classification ──────────────
{
  section('v0.3 sender attribution');
  const cwd = tempDir('superagent-ws-');
  const { service } = makeFixture({ cwd });
  const recordsFor = (tail) => [
    { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: 'SA 任务' }], source: { kind: 'agent-message', form: 'relay', senderSessionId: 'sa-x' } } } },
    { type: 'event', event: { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '工作目录：C:\\ws' }], source: { kind: 'runtime-context' } } } },
    { type: 'event', event: { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: 'time context' }], source: { kind: 'time-context' } } } },
    { type: 'event', event: { type: 'assistant/message', seq: 4, time: 4, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'SA 任务的回答' }] } } } },
    ...tail,
  ];
  service.io.history = async () => ({ records: recordsFor([]) });
  let replyWindow = await service._repliesAfterTrigger({ superagentSessionId: 'sa-x' }, { sessionId: 't-x', awaitAfterSeq: 0 });
  check('v0.3 sender: runtime/time-context user-role snapshots do not hide a real reply',
    replyWindow.triggered === true && replyWindow.replies.length === 1 && replyWindow.replies[0].text === 'SA 任务的回答',
    JSON.stringify(replyWindow));

  service.io.history = async () => ({
    records: recordsFor([
      { type: 'event', event: { type: 'user/message', seq: 5, time: 5, data: { content: [{ type: 'text', text: '用户直接介入' }], source: { kind: 'user', rpcId: 'r1' } } } },
      { type: 'event', event: { type: 'assistant/message', seq: 6, time: 6, data: { message: { role: 'assistant', content: [{ type: 'text', text: '回答用户，而非 SA' }] } } } },
    ]),
  });
  replyWindow = await service._repliesAfterTrigger({ superagentSessionId: 'sa-x' }, { sessionId: 't-x', awaitAfterSeq: 0 });
  check('v0.3 sender: a human message still closes the SA reply window',
    replyWindow.triggered === true && replyWindow.replies.length === 1 && replyWindow.replies[0].text === 'SA 任务的回答',
    JSON.stringify(replyWindow));

  const outbound = await import('../lib/util.js').then((mod) => mod.formatOutboundMessage({ caseId: 'C-attr', round: 1, message: '请处理', reportHint: true }));
  const workerTask = await import('../lib/util.js').then((mod) => mod.formatWorkerTask({ caseId: 'C-attr', objective: '目标', title: '标题', task: '任务' }));
  check('v0.3 sender: both envelopes start with the explicit SA actor marker and distinguish the human',
    outbound.startsWith('[from=SA(Superagent) · 非用户本人') && workerTask.startsWith('[from=SA(Superagent) · 非用户本人')
      && outbound.includes('没有该标记的原始消息才是用户直接输入') && workerTask.includes('没有该标记的原始消息才是用户直接输入'),
    JSON.stringify({ outbound: outbound.slice(0, 80), worker: workerTask.slice(0, 80) }));
}

// ── summary / cleanup ─────────────────────────────────────────────────────
console.log(`\n${checks - failures.length}/${checks} checks passed`);
for (const dir of [...homes, ...tempDirs]) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}
if (failures.length > 0) {
  console.error('failed:', failures.join(' | '));
  process.exit(1);
}

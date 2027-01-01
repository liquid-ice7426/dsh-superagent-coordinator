/** Pure unit tests for the coordinator's message/envelope/evidence helpers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_TTL_MS,
  CRASH_LOOP_MAX_ATTEMPTS,
  CRASH_LOOP_WINDOW_MS,
  DEFAULT_BUDGET,
  LEGACY_WAIT_DEFAULT_MS,
  LEGACY_WAIT_MAX_MS,
  MAX_CRITERIA,
  MAX_CRITERIA_CHARS,
  MAX_GOAL_ROUNDS_DEFAULT,
  MAX_GOAL_ROUNDS_LIMIT,
  MAX_TARGETS,
  MAX_WORKERS,
  SECRETARY_MESSAGE_MAX_CHARS,
  STALL_ROUNDS,
  WAIT_DEFAULT_MS,
  WAIT_MAX_MS,
  WORKER_PERMISSIONS,
  WORKER_PRESET,
  agreementHash,
  boundMessages,
  clampGoalRounds,
  contentText,
  deliveryHash,
  evidenceAppearsIn,
  extractTranscript,
  formatOutboundMessage,
  formatReportMessage,
  formatWorkerTask,
  goalObjectiveFor,
  isDecisionPending,
  isRecoverablePending,
  modeOf,
  normalizeEvidence,
  proposalHash,
  replySupportsResponse,
  stableHash,
  truncate,
  workerRef,
  workerTitleFor,
} from '../lib/util.js';

test('truncate respects code points and marks clipping', () => {
  assert.equal(truncate('abcdef', 3), 'abc…');
  assert.equal(truncate('abc', 3), 'abc');
  assert.equal(truncate('a😀b', 2), 'a😀…');
});

test('contentText keeps visible text and hides reasoning/tool bytes', () => {
  const text = contentText([
    { type: 'text', text: 'hello' },
    { type: 'reasoning', text: 'private thoughts' },
    { type: 'tool-call', name: 'read_file' },
    { type: 'image', data: 'base64-secret' },
    { type: 'text', text: 'world' },
  ]);
  assert.equal(text, 'hello\n[tool call: read_file]\n[image]\nworld');
  assert.equal(contentText('plain'), 'plain');
});

test('extractTranscript only exposes user/assistant text and marks origins', () => {
  const records = [
    { type: 'event', event: { type: 'tool/call', seq: 0, time: 1, data: { name: 'pwsh' } } },
    { type: 'event', event: { type: 'user/message', seq: 1, time: 2, data: { content: [{ type: 'text', text: 'ask' }], source: { kind: 'agent-message', form: 'relay', senderSessionId: 'sa' } } } },
    { type: 'event', event: { type: 'assistant/message', seq: 2, time: 3, data: { message: { content: [{ type: 'text', text: 'answer' }, { type: 'reasoning', text: 'hidden' }] } } } },
    { type: 'event', event: { type: 'tool/result', seq: 3, time: 4, data: { message: { content: [{ type: 'text', text: 'tool secret' }] } } } },
  ];
  const transcript = extractTranscript(records, { superagentSessionId: 'sa' });
  assert.deepEqual(transcript.map((item) => [item.seq, item.role, item.from, item.text]), [
    [1, 'user', 'superagent', 'ask'],
    [2, 'assistant', 'assistant', 'answer'],
  ]);
  assert.equal(extractTranscript(records, { superagentSessionId: 'sa', afterSeq: 1 }).length, 1);
});

test('extractTranscript drops environment snapshots and keeps human/agent input', () => {
  const records = [
    { type: 'event', event: { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: '工作目录：C:\\ws' }], source: { kind: 'runtime-context' } } } },
    { type: 'event', event: { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '现在是 10:00' }], source: { kind: 'time-context' } } } },
    { type: 'event', event: { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: '用户直接提问' }], source: { kind: 'user', rpcId: 'r1' } } } },
    { type: 'event', event: { type: 'user/message', seq: 4, time: 4, data: { content: [{ type: 'text', text: 'SA 委派消息' }], source: { kind: 'agent-message', form: 'relay', senderSessionId: 'sa' } } } },
    { type: 'event', event: { type: 'user/message', seq: 5, time: 5, data: { content: [{ type: 'text', text: '其他 agent 消息' }], source: { kind: 'agent-message', form: 'relay', senderSessionId: 'other' } } } },
    { type: 'event', event: { type: 'user/message', seq: 6, time: 6, data: { content: [{ type: 'text', text: 'goal 轮次' }], source: { kind: 'goal', goalId: 'g1', revision: 1, round: 1 } } } },
    { type: 'event', event: { type: 'user/message', seq: 7, time: 7, data: { content: [{ type: 'text', text: '团队消息' }], source: { kind: 'team-message', senderSessionId: 'teammate' } } } },
  ];
  const transcript = extractTranscript(records, { superagentSessionId: 'sa' });
  assert.deepEqual(transcript.map((item) => [item.seq, item.from, item.text]), [
    [3, 'user', '用户直接提问'],
    [4, 'superagent', 'SA 委派消息'],
    [5, 'agent', '其他 agent 消息'],
    [7, 'agent', '团队消息'],
  ]);
});

test('boundMessages keeps newest messages under both budgets', () => {
  const messages = [
    { seq: 1, role: 'user', text: 'old' },
    { seq: 2, role: 'assistant', text: 'a'.repeat(30) },
    { seq: 3, role: 'assistant', text: 'b'.repeat(10) },
  ];
  const bounded = boundMessages(messages, { maxMessages: 2, maxChars: 25 });
  assert.deepEqual(bounded.messages.map((item) => item.seq), [2, 3]);
  assert.equal(bounded.omitted, 1);
  assert.equal(bounded.messages[0].text.length, 16);
});

test('boundMessages can return full message text (no character cap)', () => {
  const long = `开头-${'细'.repeat(12000)}-结尾`;
  const messages = [
    { seq: 1, role: 'assistant', text: 'old' },
    { seq: 2, role: 'assistant', text: long },
  ];
  const bounded = boundMessages(messages, { maxMessages: 2, maxChars: Infinity, maxMessageChars: Infinity });
  assert.equal(bounded.messages.length, 2);
  assert.equal(bounded.messages[1].text, long);
  assert.equal(bounded.messages[1].text.length, long.length);
  assert.equal(bounded.truncated, false);
  assert.equal(bounded.omitted, 0);
});

test('formatReportMessage forwards the full report and labels it as a report', () => {
  const text = `完整报告 ${'细'.repeat(9000)}\n末尾证据`;
  const message = formatReportMessage({
    caseId: 'C-1',
    reportId: 'R2',
    fromRef: 'W1',
    fromTitle: '整理清单',
    kind: 'result',
    text,
  });
  assert.match(message, /Case C-1/);
  assert.match(message, /R2/);
  assert.match(message, /W1「整理清单」/);
  assert.match(message, /result/);
  assert.ok(message.includes(text));
  assert.ok(message.includes('末尾证据'));
  assert.match(message, /不是用户输入/);
});

test('formatOutboundMessage adds a report hint only for secretary targets', () => {
  const plain = formatOutboundMessage({ caseId: 'C-1', round: 1, message: '请处理。' });
  assert.equal(plain.includes('superagent_report'), false);
  const hinted = formatOutboundMessage({ caseId: 'C-1', round: 1, message: '请处理。', reportHint: true });
  assert.match(hinted, /superagent_report/);
  assert.match(hinted, /不设字数上限/);
});

test('outbound envelope identifies delegation and proposal tokens', () => {
  const text = formatOutboundMessage({
    caseId: 'C-1', round: 2, message: '  please decide  ', proposalId: 'P-2', conditions: 'no schema change',
  });
  assert.match(text, /Case C-1/);
  assert.match(text, /^\[from=SA\(Superagent\) · 非用户本人 · Case C-1/);
  assert.match(text, /第 2 轮/);
  assert.match(text, /please decide/);
  assert.match(text, /条件 \/ 约束：no schema change/);
  assert.match(text, /ACCEPT P-2/);
  assert.match(text, /REJECT P-2: <理由>/);
  assert.match(text, /COUNTER P-2: <反提案>/);
  assert.match(text, /不是用户本人直接输入/);
  assert.match(text, /没有该标记的原始消息才是用户直接输入/);
  assert.doesNotMatch(text, /\buser\/message\b/);
});

test('reply evidence must support the recorded stance', () => {
  assert.equal(replySupportsResponse('ACCEPT P-1：同意', 'P-1', 'accept'), true);
  assert.equal(replySupportsResponse('COUNTER P-1: 改为周六', 'P-1', 'accept'), false);
  assert.equal(replySupportsResponse('COUNTER P-1: 改为周六', 'P-1', 'counter'), true);
  assert.equal(replySupportsResponse('我不同意，这个方案不可行', 'P-1', 'accept'), false);
  assert.equal(replySupportsResponse('我不同意，这个方案不可行', 'P-1', 'reject'), true);
  assert.equal(replySupportsResponse('I do not accept this proposal', 'P-1', 'accept'), false);
  assert.equal(replySupportsResponse('I accept P-1', 'P-1', 'accept'), true);
  assert.equal(replySupportsResponse('REJECT P-1: 太晚', 'P-1', 'reject'), true);
  assert.equal(replySupportsResponse('我接受，但需要补充监控条件', 'P-1', 'accept'), true);
  assert.equal(replySupportsResponse('收到', 'P-1', 'accept'), false);
  assert.equal(evidenceAppearsIn('前缀 ACCEPT P-1：同意 后缀', '  accept   p-1：同意 '), true);
  assert.equal(evidenceAppearsIn('前言', '不存在的引文'), false);
  assert.equal(normalizeEvidence('  A\n  B  '), 'a b');
});

test('hashes bind the agreement text and accepted set', () => {
  const base = { caseId: 'C-1', round: 1, text: 't', conditions: 'c' };
  assert.equal(proposalHash(base), proposalHash({ ...base }));
  assert.notEqual(proposalHash(base), proposalHash({ ...base, text: 't2' }));
  const agreement = { caseId: 'C-1', proposalId: 'P-1', text: 't', conditions: 'c', acceptedBy: ['A', 'B'] };
  assert.equal(agreementHash(agreement), agreementHash({ ...agreement, acceptedBy: ['A', 'B'] }));
  assert.notEqual(agreementHash(agreement), agreementHash({ ...agreement, acceptedBy: ['A'] }));
});

// ── v0.2 secretary-mode pure helpers ─────────────────────────────────────

test('legacy budgets and TTL stay unchanged while secretary guardrails are separate', () => {
  assert.equal(CASE_TTL_MS, 2 * 60 * 60 * 1000);
  assert.deepEqual({ ...DEFAULT_BUDGET }, { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 });
  assert.equal(MAX_TARGETS, 16);
  assert.equal(SECRETARY_MESSAGE_MAX_CHARS, Infinity);
  assert.equal(MAX_GOAL_ROUNDS_DEFAULT, 1_000_000);
  assert.equal(MAX_GOAL_ROUNDS_LIMIT, 1_000_000_000);
  assert.equal(MAX_WORKERS, 16);
  assert.equal(MAX_CRITERIA, 24);
  assert.equal(MAX_CRITERIA_CHARS, 4000);
  assert.equal(STALL_ROUNDS, 10);
  assert.equal(CRASH_LOOP_MAX_ATTEMPTS, 3);
  assert.equal(CRASH_LOOP_WINDOW_MS, 10 * 60 * 1000);
  assert.equal(WAIT_DEFAULT_MS, 300000);
  assert.equal(WAIT_MAX_MS, 3600000);
  assert.equal(LEGACY_WAIT_DEFAULT_MS, 20000);
  assert.equal(LEGACY_WAIT_MAX_MS, 30000);
  assert.equal(WORKER_PRESET, 'superagent-worker');
  assert.deepEqual([...WORKER_PERMISSIONS], ['workspace-write', 'danger-full-access']);
});

test('modeOf treats missing or unknown modes as legacy negotiation', () => {
  assert.equal(modeOf(undefined), 'negotiation');
  assert.equal(modeOf({}), 'negotiation');
  assert.equal(modeOf({ mode: 'negotiation' }), 'negotiation');
  assert.equal(modeOf({ mode: 'standard' }), 'negotiation');
  assert.equal(modeOf({ mode: 'secretary' }), 'secretary');
});

test('clampGoalRounds defaults to an effectively unlimited round count and only clamps to a positive integer', () => {
  assert.equal(clampGoalRounds(undefined), 1_000_000);
  assert.equal(clampGoalRounds(null), 1_000_000);
  assert.equal(clampGoalRounds('7'), 1_000_000);
  assert.equal(clampGoalRounds(0), 1);
  assert.equal(clampGoalRounds(-5), 1);
  assert.equal(clampGoalRounds(7.9), 7);
  assert.equal(clampGoalRounds(1), 1);
  assert.equal(clampGoalRounds(1000), 1000);
  assert.equal(clampGoalRounds(1001), 1001);
  assert.equal(clampGoalRounds(1_000_000_000), 1_000_000_000);
  assert.equal(clampGoalRounds(1_000_000_001), 1_000_000_000);
  assert.equal(clampGoalRounds(5, 24), 5);
});

test('goalObjectiveFor binds Case id, objective and constraints', () => {
  const text = goalObjectiveFor({ id: 'C-20261225-204845-ab12', objective: '  完成发布协调  ', constraints: '不得影响线上' });
  assert.match(text, /^\[Case C-20261225-204845-ab12\] 完成发布协调/);
  assert.match(text, /Constraints: 不得影响线上/);
  const plain = goalObjectiveFor({ id: 'C-2', objective: '仅目标' });
  assert.equal(plain, '[Case C-2] 仅目标');
  assert.ok(!plain.includes('Constraints:'));
  const long = goalObjectiveFor({ id: 'C-3', objective: 'x'.repeat(5000), constraints: 'y'.repeat(1000) });
  assert.equal(long.length, '[Case C-3] '.length + 5000 + '\nConstraints: '.length + 1000);
  assert.ok(long.endsWith('y'));
});

test('worker refs are W1..W16 and titles follow [SA] C-<suffix> · <purpose>', () => {
  assert.deepEqual([1, 4, 16].map(workerRef), ['W1', 'W4', 'W16']);
  assert.equal(workerTitleFor('C-20261225-123456-abcd', '调研回滚脚本'), '[SA] C-56abcd · 调研回滚脚本');
  assert.equal(workerTitleFor('C-1', '短'), '[SA] C-00C1 · 短');
  // Deterministic: digits/letters of the Case id only, last 6 chars.
  assert.equal(workerTitleFor('C-20261225-123456-abcd', '调研回滚脚本'), workerTitleFor('C-20261225-123456-abcd', '调研回滚脚本'));
  // Purpose is trimmed, truncated to 160 code points, whole title capped at 200.
  const long = workerTitleFor('C-20261225-123456-abcd', `  ${'x'.repeat(300)}  `);
  assert.ok(long.length <= 200, `length=${long.length}`);
  assert.ok(long.startsWith('[SA] C-56abcd · '));
  assert.ok(long.endsWith('…'));
  assert.ok(long.length > 80);
});

test('pending kind classifiers split resumable from decision kinds', () => {
  for (const kind of ['escalation', 'input_required', 'stalled', 'interrupted']) {
    assert.equal(isRecoverablePending(kind), true, kind);
    assert.equal(isDecisionPending(kind), false, kind);
  }
  for (const kind of ['delivery', 'agreement', 'no_consensus']) {
    assert.equal(isDecisionPending(kind), true, kind);
    assert.equal(isRecoverablePending(kind), false, kind);
  }
  for (const kind of [undefined, null, '', 'paused', 'unknown']) {
    assert.equal(isRecoverablePending(kind), false, String(kind));
    assert.equal(isDecisionPending(kind), false, String(kind));
  }
});

test('deliveryHash binds revision, criteria, evidence, unresolved and partial', () => {
  const base = {
    caseId: 'C-1',
    revision: 1,
    summary: '完成',
    criteria: [{ id: 'AC1', text: '结果', status: 'met', evidence: [{ kind: 'note', note: 'ok' }] }],
    artifacts: [{ kind: 'file', path: 'out.txt' }],
    unresolved: [],
    selfAssessment: '自评满意',
    partial: false,
  };
  const hash = deliveryHash(base);
  assert.equal(typeof hash, 'string');
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(deliveryHash({ ...base }), hash);
  // Omitted artifacts/unresolved fall back to empty arrays.
  assert.equal(deliveryHash({ ...base, artifacts: undefined, unresolved: undefined }), deliveryHash({ ...base, artifacts: [], unresolved: [] }));
  assert.notEqual(deliveryHash({ ...base, revision: 2 }), hash);
  assert.notEqual(deliveryHash({ ...base, summary: '不同' }), hash);
  assert.notEqual(deliveryHash({ ...base, selfAssessment: '不同' }), hash);
  assert.notEqual(deliveryHash({ ...base, partial: true }), hash);
  assert.notEqual(deliveryHash({ ...base, unresolved: ['待确认'] }), hash);
  assert.notEqual(deliveryHash({ ...base, criteria: [{ ...base.criteria[0], status: 'partial' }] }), hash);
  assert.notEqual(deliveryHash({ ...base, criteria: [{ ...base.criteria[0], evidence: [{ kind: 'note', note: 'changed' }] }] }), hash);
  assert.notEqual(deliveryHash({ ...base, artifacts: [] }), hash);
  // Explicit shape: kind=delivery + normalized artifacts/unresolved defaults.
  assert.equal(hash, stableHash({
    kind: 'delivery',
    caseId: 'C-1',
    revision: 1,
    summary: '完成',
    criteria: base.criteria,
    artifacts: base.artifacts,
    unresolved: [],
    selfAssessment: '自评满意',
    partial: false,
  }));
});

test('formatWorkerTask identifies SA delegation and never asks for negotiation tokens', () => {
  const text = formatWorkerTask({
    caseId: 'C-9',
    objective: '调研回滚方案',
    constraints: '不得改线上',
    title: '核查回滚脚本',
    task: '确认脚本存在并给出结论。',
  });
  assert.match(text, /\[from=SA\(Superagent\) · 非用户本人 · Case C-9 · SA 委派的工作会话 · 受用户委托\]/);
  assert.match(text, /任务标题：核查回滚脚本/);
  assert.match(text, /Case 目标：调研回滚方案/);
  assert.match(text, /约束 \/ 不可谈项：不得改线上/);
  assert.match(text, /任务：\n确认脚本存在并给出结论。/);
  assert.match(text, /不要询问用户/);
  assert.match(text, /没有该标记的原始消息才是用户直接输入/);
  assert.match(text, /Superagent/);
  assert.doesNotMatch(text, /ACCEPT P-\d+/);
  assert.doesNotMatch(text, /REJECT P-\d+/);
  assert.doesNotMatch(text, /COUNTER P-\d+/);
  const plain = formatWorkerTask({ caseId: 'C-10', objective: '目标', title: '标题', task: '任务' });
  assert.doesNotMatch(plain, /约束 \/ 不可谈项/);
});

/**
 * Offline tests for the per-Agent `superagent_report` tool.
 *
 * Uses the real DSH AgentToolRegistry and defineTool against tiny fake Host
 * seams; no Session, profile or credential is touched. Verifies that only Case
 * participants see the tool, that it follows participation changes, that the
 * participant prompt section is scoped, and that the tool forwards arguments to
 * the service without imposing a character cap.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installReportTools, REPORT_TOOL_NAME } from '../lib/report-tools.js';

function makeHarness() {
  const worker = { id: 'w1' };
  const target = { id: 't1' };
  const stranger = { id: 't2' };
  const sa = { id: 'sa' };
  const all = [worker, target, stranger, sa];
  const eligible = new Map([
    ['w1', { caseId: 'C-1', ref: 'W1', title: '整理清单', role: 'worker', origin: 'sa', status: 'active', mode: 'secretary' }],
    ['t1', { caseId: 'C-1', ref: 'A', title: '目标会话', role: 'target', origin: 'user', status: 'active', mode: 'secretary' }],
  ]);
  const calls = [];
  const handlers = {};
  const sections = [];
  const included = [];
  const service = {
    reportEligibility(sessionId) {
      return eligible.get(sessionId);
    },
    async toolReport(agent, args, signal) {
      calls.push({ agentId: agent?.id, args, hasSignal: signal !== undefined });
      return { ok: true, report: { id: 'R1', chars: (args?.text ?? '').length } };
    },
  };
  const tools = { include(registry) { included.push(registry); }, register() { throw new Error('root register should not be used'); } };
  const agents = { list: () => all, get: (id) => all.find((agent) => agent.id === id) };
  const systemPrompt = { section: (section) => { sections.push(section); } };
  const ctx = {
    get(name) {
      if (name === 'tools') return tools;
      if (name === 'agents') return agents;
      if (name === 'systemPrompt') return systemPrompt;
      if (name === 'superagent') return service;
      return undefined;
    },
    on(event, handler) { handlers[event] = handler; },
  };
  return { ctx, service, worker, target, stranger, sa, all, eligible, calls, handlers, sections, included, tools };
}

test('installReportTools mounts one per-Agent tool and scopes it to Case participants', async () => {
  const h = makeHarness();
  const registry = installReportTools(h.ctx, h.service);
  assert.ok(registry);
  assert.equal(h.included.length, 1);
  assert.equal(h.included[0], registry);

  assert.equal(registry.get(REPORT_TOOL_NAME, h.worker)?.name, REPORT_TOOL_NAME);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.target)?.name, REPORT_TOOL_NAME);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.stranger), undefined);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.sa), undefined);

  const tool = registry.get(REPORT_TOOL_NAME, h.worker);
  assert.equal(typeof tool.execute, 'function');
  assert.match(tool.description, /NO character limit|No length limit/i);
  const longText = `完整报告 ${'细'.repeat(9000)}`;
  const output = await tool.execute({ text: longText, kind: 'result' }, { agent: h.worker, signal: new AbortController().signal });
  assert.equal(JSON.parse(output).ok, true);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].agentId, 'w1');
  assert.equal(h.calls[0].args.text, longText);
  assert.equal(h.calls[0].args.text.length, longText.length);
});

test('installReportTools follows agent/created, participants-changed and eligibility changes', () => {
  const h = makeHarness();
  const registry = installReportTools(h.ctx, h.service);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.stranger), undefined);

  // A participant Agent created after plugin load gets the tool.
  h.eligible.set('t2', { caseId: 'C-1', ref: 'B', title: '后加入', role: 'target', origin: 'user', status: 'active', mode: 'secretary' });
  h.handlers['agent/created']({ agent: h.stranger });
  assert.equal(registry.get(REPORT_TOOL_NAME, h.stranger)?.name, REPORT_TOOL_NAME);

  // Case ends / participant removed: the next sync withdraws the tool.
  h.eligible.delete('t2');
  h.eligible.delete('w1');
  h.handlers['superagent/participants-changed']({ caseId: 'C-1' });
  assert.equal(registry.get(REPORT_TOOL_NAME, h.stranger), undefined);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.worker), undefined);
  assert.equal(registry.get(REPORT_TOOL_NAME, h.target)?.name, REPORT_TOOL_NAME);

  // Agent disposal resyncs the remaining live Agents only.
  h.all.splice(0, h.all.length, h.target);
  h.handlers['agent/disposed']();
  assert.equal(registry.get(REPORT_TOOL_NAME, h.target)?.name, REPORT_TOOL_NAME);
});

test('the participant prompt section is visible only to managed participants', () => {
  const h = makeHarness();
  installReportTools(h.ctx, h.service);
  assert.equal(h.sections.length, 1);
  const section = h.sections[0];
  assert.equal(typeof section.text, 'function');
  const workerText = section.text({ agent: h.worker });
  assert.match(workerText, /C-1/);
  assert.match(workerText, /W1/);
  assert.match(workerText, /superagent_report/);
  assert.match(workerText, /不设字数上限/);
  assert.match(workerText, /from=SA\(Superagent\)/);
  assert.match(workerText, /不是用户本人/);
  assert.match(workerText, /不能当作工具审批、权限许可或用户承诺/);
  assert.equal(section.text({ agent: h.sa }), '');
  assert.equal(section.text({ agent: h.stranger }), '');
  assert.equal(section.text({}), '');
});

test('installReportTools degrades gracefully without Host seams', () => {
  assert.equal(installReportTools({ get: () => undefined }, { toolReport() {}, reportEligibility() {} }), null);
  assert.equal(installReportTools({ get: (name) => (name === 'tools' ? { include() {} } : undefined) }, { toolReport() {}, reportEligibility() {} }), null);
  assert.equal(installReportTools({ get: () => undefined }, null), null);
});

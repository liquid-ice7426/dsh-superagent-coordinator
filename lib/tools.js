/**
 * Model-facing tools of the Superagent mode (v0.3).
 *
 * Mounted only inside the `superagent` preset. Every tool resolves the Case
 * from `exec.agent.id`; no model argument can choose another Case or add
 * targets. All arguments are re-checked by the Host service.
 *
 * Fourteen scoped tools: the seven v0.1 coordination tools, the five v0.2
 * plan/spawn/manage/deliver/escalate tools, and v0.3 request_case + goal.
 * `execute` always calls
 * `service[method](exec.agent, args, exec.signal)` and returns one JSON text
 * block; unexpected throws are wrapped as INTERNAL so the model can recover.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';

/** Plugin name. */
export const name = 'superagent-tools';
/** Services required by the tools. */
export const inject = ['tools', 'superagent'];

/** Serialize one tool outcome as the canonical string value the model reads. */
function asText(value) {
  return JSON.stringify(value);
}

/** Shared output declaration: one JSON string rendered as text. */
const stringOutput = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
};

/**
 * Register the coordinator tools on the current (preset-scoped) tool registry.
 * @param {object} ctx - preset-scoped Cordis context.
 */
export function apply(ctx) {
  const service = ctx.superagent;

  /**
   * Invoke one Host tool method, turning unexpected throws into a model-readable error.
   * @param {object} exec - tool execution context (`agent`, `signal`).
   * @param {string} method - Host service method name (for example `toolPlan`).
   * @param {object} args - validated model arguments.
   */
  async function invoke(exec, method, args) {
    if (exec?.agent === undefined) {
      return asText({ ok: false, error: 'TOOL_CONTEXT_UNAVAILABLE', message: 'Superagent tools require a calling Agent' });
    }
    try {
      if (typeof service?.[method] !== 'function') {
        return asText({ ok: false, error: 'INTERNAL', message: `Superagent service does not implement ${method}` });
      }
      // Call through the service so `this` stays bound; every method accepts the
      // same (caller, args, signal) shape and may ignore the signal.
      const result = await service[method](exec.agent, args, exec.signal);
      return asText(result);
    } catch (error) {
      return asText({
        ok: false,
        error: 'INTERNAL',
        message: String(error?.message ?? error),
      });
    }
  }

  ctx.tools.register(defineTool({
    name: 'superagent_status',
    host: 'independent',
    description: 'Show the current Superagent Case: status, mode, objective, constraints, acceptance checklist, current plan, goal (including its DSH objective/round ceiling/phase), participants (user-given targets and SA-created work sessions), pending user decision, latest user answer/feedback, unseen proactive reports from participants (full text, never truncated), report count, and recent audit. Call this first and again whenever you resume or the user responds. If no Case exists yet, it returns selectable candidate Sessions, workspaces, any pending Case request, and the latest request decision; use superagent_request_case to propose a Case when the task needs tools/files/execution or a user grant. A simple tool-free question can be answered directly.',
    parameters: {},
    output: stringOutput,
    async execute(_args, exec) {
      return invoke(exec, 'toolStatus', {});
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_request_case',
    host: 'independent',
    description: 'Propose starting a new Case and wait for the user to approve, reject, or annotate it in an in-session approval modal. Use only when this Superagent Session has no open Case and the task needs tools/files/execution, a workspace/permission grant, or user-authorized coordination. You do NOT create a Case yourself: the Host shows the proposal to the user; approval creates the Case with the normal user grant and starts the goal; rejection starts nothing; annotation returns the user\'s feedback so you can revise and propose again. The call blocks until the user decides (or the turn is aborted), so do not call other tools while waiting. Provide a concrete objective, constraints, outcome-level acceptance criteria, the exact targetSessionIds/workerWorkspaceId from superagent_status (or leave targets empty when SA may create one owner worker), permission, and a short reason. Never claim the user approved before this tool returns an approve decision.',
    parameters: {
      objective: { type: 'string', required: true, description: 'Concrete objective for the proposed Case (1-32000 characters).' },
      constraints: { type: 'string', description: 'Constraints / non-negotiables (optional, up to 100000 characters).' },
      acceptanceCriteria: { type: 'array', items: { type: 'string' }, description: 'Optional outcome-level acceptance criteria (1-24 items, each 1-4000 characters); leave empty to let SA draft them after approval.' },
      targetSessionIds: { type: 'array', items: { type: 'string' }, description: 'Existing Sessions to include, using exact sessionIds from superagent_status (0-16). Do not invent ids; the user must approve them in the modal.' },
      allowCreateSessions: { type: 'boolean', description: 'Allow SA-created owner worker Sessions (default true). If false, provide at least one targetSessionId.' },
      workerPermission: { type: 'string', enum: ['workspace-write', 'danger-full-access'], description: 'Permission for SA-created workers in the proposed Case; default workspace-write.' },
      workerWorkspaceId: { type: 'string', description: 'Workspace id from superagent_status for SA-created workers; omit to derive from SA/target workspace.' },
      maxGoalRounds: { type: 'number', description: 'Optional goal round ceiling for the proposed Case; default 1,000,000.' },
      reason: { type: 'string', description: 'Short reason for the user: why a Case is needed and what you will do (up to 4000 characters).' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolRequestCase', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_goal',
    host: 'independent',
    description: 'Inspect, edit, or resume the Case\'s DSH native goal. action="get" returns the live goal and Case status. action="edit" may replace the goal execution objective and/or max_goal_rounds within the user-granted Case objective/constraints; it does NOT change the Case objective or acceptance criteria and cannot widen scope. action="resume" re-arms a paused/disarmed/blocked/complete-but-not-delivered goal, continues a paused Case, or clears a system stall/interruption after the user asks to continue; it never overrides a pending delivery, escalation, or agreement decision, never resumes a session-deleted Case, and never counts as user acceptance. Use resume on a user-paused Case only when the user has actually asked to continue it, and tell the user what you changed. Every operation is audited.',
    parameters: {
      action: { type: 'string', enum: ['get', 'edit', 'resume'], required: true, description: 'get, edit, or resume.' },
      objective: { type: 'string', description: 'Replacement goal objective (valid only with action=edit; Case objective/constraints still apply, up to 32000 characters).' },
      max_goal_rounds: { type: 'number', description: 'Replacement goal round ceiling (valid only with action=edit; must be greater than rounds already started).' },
      reason: { type: 'string', description: 'Optional short reason for the goal change/resume (up to 4000 characters); recorded in the audit.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolGoal', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_read',
    host: 'independent',
    description: 'Read visible user/assistant messages from one participant Session of the current Case (a user-given target or an SA-created work session). Tool calls, tool output and attachment bytes are not included. target accepts a ref such as A-P/W1..., a Session id, or the current title. limit is 1-200 (default 20); after_seq returns only messages with seq greater than that number (incremental read). Message text is returned in FULL — there is no per-message or total character cap — along with any reports that participant sent to SA (also in full). Use it to understand the full context before planning, sending, or reporting. Sessions outside the Case cannot be read.',
    parameters: {
      target: { type: 'string', required: true, description: 'Participant ref (A-P/W1...), Session id, or title.' },
      limit: { type: 'integer', description: 'Number of recent user/assistant messages, 1-200; default 20.' },
      after_seq: { type: 'integer', description: 'Optional: only return messages with seq greater than this number (incremental read).' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolRead', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_send',
    host: 'independent',
    description: 'Send one complete message to one or more participant Sessions of the current Case (user-given targets and SA-created work sessions). Messages are delivered as agent messages from Superagent on the user\'s behalf, never as the user\'s own input; participants see the Case id and reply in their own Session. targets is a non-empty array of refs (A-P/W1...), ids or titles. message has NO plugin character cap in secretary mode: include all needed detail in one message rather than fragmenting it or compressing it for length. wait_ms optionally waits 0-600000 ms for replies after sending. If any participant needs the user\'s answer or approval, the wait reports inputRequired and the Case pauses for the user. Do not use this for formal proposal acceptance; use superagent_propose and superagent_record for that.',
    parameters: {
      targets: { type: 'array', items: { type: 'string' }, required: true, description: 'One or more participant refs from superagent_status.' },
      message: { type: 'string', required: true, description: 'Complete message (no plugin character cap): outcome, constraints, context, and what each participant should answer; do not abbreviate substantive detail.' },
      wait_ms: { type: 'integer', description: 'Optional wait after sending, 0-600000 ms; default 0.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolSend', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_wait',
    host: 'independent',
    description: 'Wait for replies from participant Sessions after the most recent send, proposal or worker start. targets is a non-empty array of refs (A-P/W1...), ids or titles. timeout_ms is 1000-3600000 (default 300000; legacy negotiation Cases keep their own limit). Returns FULL reply text (no character cap; up to 200 assistant records), pending participants that timed out, inputRequired participants that need the user\'s answer or approval, and any proactive `superagent_report` messages. A report wakes this wait immediately even while the target is still running (earlyReport: true, reports in full) — do not poll read just to discover reports. Long waits are allowed and are the right way to wait for slow work. A timeout or silence is never agreement: call again later or report pending. If any participant is inputRequired, the Case automatically pauses for the user (pausedForUser: true) — stop and report it instead of answering for them.',
    parameters: {
      targets: { type: 'array', items: { type: 'string' }, required: true, description: 'Participant refs (A-P/W1...), ids or titles to wait on.' },
      timeout_ms: { type: 'integer', description: 'Per-target wait timeout in ms, 1000-3600000; default 300000.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolWait', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_propose',
    host: 'independent',
    description: 'Create and send a numbered proposal (P-1, P-2...) to every participant of the current Case. Use it only when a formal, explicitly recorded agreement is needed (for example a negotiation where every participant must accept the same text); for ordinary secretary work, record the plan with superagent_plan and hand results over with superagent_deliver instead. text is the concrete proposal; conditions is optional. Participants are told to reply with ACCEPT P-N, REJECT P-N: reason, or COUNTER P-N: counter. A previous open proposal is superseded. After sending, call superagent_wait, then record each participant\'s explicit response with superagent_record. Secretary Cases have no fixed round budget, but do not loop forever on text participants keep rejecting — escalate or deliver with unresolved items. Legacy negotiation Cases still enforce their own round budget.',
    parameters: {
      text: { type: 'string', required: true, description: 'Concrete proposal terms; state owners, effects, verification and any open conditions.' },
      conditions: { type: 'string', description: 'Optional constraints attached to the proposal.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolPropose', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_record',
    host: 'independent',
    description: 'Record one participant\'s explicit response to the current proposal. proposal_id must be the current proposal (for example P-1). target is a ref (A/B/C/D/W1...), id or title. response is accept, reject, or counter. evidence must be an exact quote (after normalizing whitespace) from that participant\'s assistant reply after the proposal was sent; when omitted, the latest reply must contain the proposal id or a matching accept/reject/counter keyword. A missing reply returns NO_REPLY_YET — wait and retry. Only explicit acceptance counts; never invent acceptance or evidence, and never treat silence, timeout or politeness as agreement.',
    parameters: {
      proposal_id: { type: 'string', required: true, description: 'Current proposal id such as P-1.' },
      target: { type: 'string', required: true, description: 'Participant ref (A/B/C/D/W1...), Session id, or title.' },
      response: { type: 'string', required: true, enum: ['accept', 'reject', 'counter'], description: 'Explicit response from the participant.' },
      reason: { type: 'string', description: 'Optional reason or counter summary stated by the participant.' },
      evidence: { type: 'string', description: 'Optional exact quote from the participant reply; required when the reply is ambiguous.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolRecord', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_finalize',
    host: 'independent',
    description: 'Record a formal agreement or no_consensus outcome and ask the user to decide. Delivery of work results uses superagent_deliver, not this tool; finalize is only for a formal recorded agreement or a factual no-consensus summary. outcome "agreement" requires the current proposal to be accepted by every target; outcome "no_consensus" requires a factual summary of the disagreement. This does NOT confirm or execute anything: the user must approve or reject in the Superagent panel. Never treat your own finalize as user approval. After this call, stop acting except to report the pending decision.',
    parameters: {
      proposal_id: { type: 'string', description: 'Required for outcome agreement: the accepted proposal id. Ignored for no_consensus.' },
      outcome: { type: 'string', enum: ['agreement', 'no_consensus'], description: 'Type of result; default agreement.' },
      summary: { type: 'string', description: 'Required for no_consensus: factual summary of positions, blocking points and open items.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolFinalize', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_plan',
    host: 'independent',
    description: 'Set or update the Case outcome/coordination plan and acceptance checklist, and optionally append a progress note. This is NOT an implementation plan: keep it at outcome/ownership level and leave technical approach and step order to the owning Session. Do not create a worker per plan step. plan is the current plan text (up to 200000 characters). criteria is an optional array of 1-24 outcome-level acceptance criteria (each up to 4000 characters) that replaces the Case checklist; it is allowed only while the Case has no user-provided criteria (otherwise CRITERIA_LOCKED) — user-given criteria are fixed. note appends one progress entry (up to 4000 characters; kind is note, milestone or blocker). Every change counts as progress. Only available for a secretary-mode Case while it is active.',
    parameters: {
      plan: { type: 'string', description: 'Outcome/coordination plan text, up to 200000 characters; do not prescribe per-step worker assignments or technical implementation steps.' },
      criteria: { type: 'array', items: { type: 'string' }, description: 'Optional replacement outcome-level acceptance checklist: 1-24 strings, each up to 4000 characters. Allowed only when the Case has no user-provided criteria.' },
      note: { type: 'string', description: 'Optional progress note appended to the Case, up to 4000 characters.' },
      kind: { type: 'string', enum: ['note', 'milestone', 'blocker'], description: 'Kind of the progress note; default note.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolPlan', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_spawn',
    host: 'independent',
    description: 'Create a new SA work session (preset superagent-worker) in the workspace chosen for this Case and start it with a delegated task. Prefer an existing participant or owner that fits; spawn only when the work genuinely needs a new owner session. One owner should carry a coherent outcome end-to-end (investigation + execution + verification); do NOT spawn a reconnaissance-only worker or one worker per plan step. If work is truly independent/parallel or needs isolation, spawn the minimum additional owners. Only allowed for a secretary-mode Case while it is active, when the Case permits session creation and fewer than 16 work sessions exist. title is 1-160 characters; task is 1-200000 characters describing the complete outcome, constraints, deliverable and evidence to return. The worker runs in the Case workspace with the Case\'s configured permission and has shell/filesystem/jobs/todo tools there, but no web, user questions, approvals, goals, subagents or access to other Sessions. It gets `superagent_report` (per-Agent tool, full text, no character cap) to send progress, blockers or a complete result proactively to SA. It cannot ask the user or approve anything; if it needs user input or approval it reports back or the approval request pauses the Case for the user. Cost/token spend is not a reason to avoid a needed worker or split work; quality and context ownership come first. Returns the worker ref (for example W1), Session id, title, preset and permission.',
    parameters: {
      title: { type: 'string', required: true, description: 'Short worker title, 1-160 characters; the actual Session title becomes "[SA] C-<case> · <title>".' },
      task: { type: 'string', required: true, description: 'Self-contained task up to 200000 characters: the complete outcome (including investigation), scope, constraints, deliverable, evidence to report, and what to do if blocked.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolSpawn', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_manage',
    host: 'independent',
    description: 'Manage one SA-created work session of the current Case. target is the worker ref (for example W1), Session id, or title. Only available for a secretary-mode Case while it is active, and only work sessions you created for this Case can be managed; user-given target Sessions are read/send/wait only and return NOT_AUTHORIZED. action "rename" changes the worker title (title 1-160 characters; the actual Session title becomes "[SA] C-<case> · <title>"); action "stop" cancels the worker\'s running turn and stops it; action "archive" archives the worker Session (not deleted; history remains). title is required for rename and ignored otherwise. You cannot delete sessions, change worker permissions/presets/workspace, or manage user-given Sessions.',
    parameters: {
      target: { type: 'string', required: true, description: 'SA-created worker ref (W1...), Session id, or title.' },
      action: { type: 'string', required: true, enum: ['rename', 'stop', 'archive'], description: 'Management action: rename, stop, or archive.' },
      title: { type: 'string', description: 'New worker title, 1-160 characters; required for action rename.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolManage', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_deliver',
    host: 'independent',
    description: 'Hand work results over to the user for acceptance. Validates the checklist and evidence, records a new delivery revision, pauses the Case goal, sets the Case to awaiting_user with pending kind delivery, and asks the user to accept, request changes, or reject in the Superagent panel. Only available for a secretary-mode Case while it is active. Call it only when the Case acceptance criteria are met with evidence, or deliberately deliver a partial result with explicit unresolved items. criteria must cover every Case acceptance criterion id (unknown or missing ids are rejected); each entry is {id?, text?, status, evidence?, note?}, status is met|partial|unmet. If the Case has no criteria yet, each entry must include text (1-4000 chars) and the delivery defines the checklist. A met entry MUST have non-empty evidence: an array of {kind, ref?, note?} or plain strings (normalized to note), at most 100 entries per criterion, each ref/note up to 4000 characters. Evidence kinds: file = ref is a path to an existing regular file inside the Case workspace (relative paths resolve against the worker workspace or the SA working directory; directories/missing/outside paths are rejected); target-reply = ref is a target ref/id/title and note is an exact quote from that target\'s recent reply; worker-report = ref is a worker ref/id/title and note is an exact quote from that worker\'s report; note or url = self-reported (not verified; url is never fetched). Any criterion with status other than met requires partial: true and a non-empty unresolved list; partial: true always requires unresolved. Do not claim success without evidence: the Host rejects missing files, unmatched quotes, met criteria without evidence, unknown criterion ids, and partial deliveries without unresolved items. After a successful delivery, stop acting until the user responds (request changes resumes you; approval closes the Case; rejection ends it).',
    parameters: {
      summary: { type: 'string', required: true, description: 'Complete delivery summary up to 100000 characters: what was done, how each criterion is met, and what the user should review (no need to compress; include full relevant detail).' },
      criteria: {
        type: 'array',
        required: true,
        items: { type: 'json' },
        description: 'One entry per Case acceptance criterion: {id?, text?, status: "met"|"partial"|"unmet", evidence?: Array<{kind, ref?, note?}|string>, note?}. met requires non-empty evidence; file=existing regular path inside the Case workspace, target-reply/worker-report=ref + exact quote in note, note/url=self-reported. Cover every Case criterion id; when the Case has no criteria yet, each entry needs text.',
      },
      artifacts: {
        type: 'array',
        items: { type: 'json' },
        description: 'Optional deliverables (at most 100). {kind: "file", path|ref} entries must be existing regular files inside the Case workspace; other kinds are recorded as structured references.',
      },
      unresolved: {
        type: 'array',
        items: { type: 'string' },
        description: 'Open items, blockers or unverified parts (at most 100, each up to 4000 characters); required and non-empty when partial is true or any criterion is partial/unmet.',
      },
      self_assessment: { type: 'string', required: true, description: 'Your honest assessment up to 20000 characters: confidence, gaps, and what the user should verify.' },
      partial: { type: 'boolean', description: 'True when any criterion is partial/unmet or unresolved items remain; false only when every criterion is met with evidence and nothing is unresolved. Default false.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolDeliver', args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'superagent_escalate',
    host: 'independent',
    description: 'Pause the Case and ask the user a question when you cannot make progress without their decision or input (for example conflicting requirements, missing credentials or access, an approval only the user can give, or a scope choice). question is 1-20000 characters; reason is an optional explanation up to 4000 characters; options is an optional list of up to 12 suggested answers (each up to 2000 characters). The Case becomes awaiting_user with pending kind escalation and the goal is paused until the user answers in the Superagent panel; the answer resumes the Case. Use this instead of guessing, pretending to be the user, answering for a participant, or looping. Only available for a secretary-mode Case while it is active. Returns the recorded pending question.',
    parameters: {
      question: { type: 'string', required: true, description: 'Concrete question for the user, 1-20000 characters.' },
      reason: { type: 'string', description: 'Optional explanation of why the Case is blocked and what you already tried (up to 4000 characters).' },
      options: { type: 'array', items: { type: 'string' }, description: 'Optional suggested answers, 0-12 strings, each up to 2000 characters.' },
    },
    output: stringOutput,
    async execute(args, exec) {
      return invoke(exec, 'toolEscalate', args);
    },
  }));
}

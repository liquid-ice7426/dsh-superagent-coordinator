/**
 * Superagent coordinator — Host service (v0.2 secretary mode + legacy v0.1).
 *
 * A user-delegated coordinator Session owns one explicit Case at a time. This
 * service is the authority boundary: it stores the Case grant, enforces every
 * read/send/wait/propose/record/finalize/deliver/escalate/plan/spawn/manage
 * against the caller Session and the fixed participant list, drives the DSH
 * goal lifecycle for secretary Cases, creates and manages SA-owned worker
 * Sessions, keeps the append-only audit ledger, and exposes user-only Case
 * mutations to the browser over Remote methods.
 *
 * The service never calls sessionController.prompt (which writes owner
 * user-source input), never registers an approval answerer, never answers user
 * questions and never deletes a Session.
 */
import { Service } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { statSync } from 'node:fs';
import { isAbsolute, relative, resolve as resolvePath } from 'node:path';
import { CaseRequestStore, CaseStore, resolveDshHome } from './store.js';
import { createSessionIO } from './session-io.js';
import {
  CASE_TTL_MS,
  CONSTRAINTS_MAX_CHARS,
  CRASH_LOOP_MAX_ATTEMPTS,
  CRASH_LOOP_WINDOW_MS,
  DEFAULT_BUDGET,
  DELIVER_ITEM_MAX_CHARS,
  ESCALATION_OPTION_MAX_CHARS,
  ESCALATION_QUESTION_MAX_CHARS,
  ESCALATION_REASON_MAX_CHARS,
  FEEDBACK_MAX_CHARS,
  LEGACY_WAIT_DEFAULT_MS,
  LEGACY_WAIT_MAX_MS,
  MAX_DELIVER_ITEMS,
  MAX_CRITERIA,
  MAX_CRITERIA_CHARS,
  MAX_ESCALATION_OPTIONS,
  MAX_GOAL_ROUNDS_DEFAULT,
  MAX_TARGETS,
  MAX_WORKERS,
  NOTE_MAX_CHARS,
  OBJECTIVE_MAX_CHARS,
  PLAN_MAX_CHARS,
  READ_LIMIT_DEFAULT,
  READ_LIMIT_MAX,
  REPORT_KINDS,
  SECRETARY_MESSAGE_MAX_CHARS,
  SELF_ASSESSMENT_MAX_CHARS,
  SEND_WAIT_MAX_MS,
  STALL_ROUNDS,
  SUMMARY_MAX_CHARS,
  TARGET_LABELS,
  TASK_MAX_CHARS,
  TITLE_MAX_CHARS,
  WAIT_DEFAULT_MS,
  WAIT_MAX_MS,
  WAIT_MIN_MS,
  WORKER_PERMISSIONS,
  WORKER_PRESET,
  ANSWER_MAX_CHARS,
  agreementHash,
  boundMessages,
  clampGoalRounds,
  deliveryHash,
  extractTranscript,
  formatReportMessage,
  formatOutboundMessage,
  formatWorkerTask,
  goalObjectiveFor,
  isDecisionPending,
  isRecoverablePending,
  modeOf,
  noConsensusHash,
  normalizeEvidence,
  proposalHash,
  replySupportsResponse,
  truncate,
  workerRef,
  workerTitleFor,
} from './util.js';
import { installReportTools } from './report-tools.js';

/** Structured failure returned by every Remote/tool entry point. */
function failure(code, message, extra = {}) {
  return { ok: false, error: code, message, ...extra };
}

/** Deep-clone plain Case data for a response or rollback snapshot. */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Whether a status still keeps the Case open for its participants. */
function isOpenStatus(status) {
  return status === 'active' || status === 'awaiting_user' || status === 'paused';
}

/** Whether a status is a terminal state. */
function isTerminalStatus(status) {
  return status === 'confirmed' || status === 'rejected' || status === 'revoked' || status === 'closed' || status === 'expired';
}

/** Whether a Case participant record is an SA-created worker. */
function participantKind(target) {
  if (target?.role === 'worker' || target?.origin === 'sa' || target?.ownership === 'sa'
    || target?.preset === WORKER_PRESET) return 'worker';
  return 'target';
}

/** A compact, public view of one participant. */
function publicTarget(target, current, missing = false) {
  const archived = missing || current?.archived === true;
  return {
    ref: target.ref,
    sessionId: target.sessionId,
    title: current?.title ?? target.title,
    cwd: current?.cwd ?? target.cwd ?? '',
    workspace: current?.workspace ?? target.workspace ?? '',
    archived,
    running: current?.running === true,
    sent: target.sent ?? 0,
    origin: target.origin ?? 'user',
    role: target.role ?? 'target',
    ownership: target.ownership ?? 'user',
    ...(typeof target.preset === 'string' && target.preset !== '' ? { preset: target.preset } : {}),
    ...(typeof target.permission === 'string' && target.permission !== '' ? { permission: target.permission } : {}),
    ...(typeof target.workspaceId === 'string' && target.workspaceId !== '' ? { workspaceId: target.workspaceId } : {}),
    ...(Number.isFinite(target.addedAt) ? { addedAt: target.addedAt } : {}),
    ...(Number.isFinite(target.removedAt) ? { removedAt: target.removedAt } : {}),
    ...(Number.isFinite(target.archivedAt) ? { archivedAt: target.archivedAt } : {}),
  };
}

/** A compact, public view of one proposal. */
function publicProposal(proposal) {
  return {
    id: proposal.id,
    round: proposal.round,
    text: proposal.text,
    conditions: proposal.conditions ?? '',
    hash: proposal.hash,
    createdAt: proposal.createdAt,
    status: proposal.status,
    sentTo: [...(proposal.sentTo ?? [])],
    responses: clone(proposal.responses ?? {}),
  };
}

/** Public Case view for the panel and status tool. */
function publicCase(caseValue, { summaries, archived, includeAudit = 30 } = {}) {
  const byId = new Map((summaries ?? []).map((item) => [item.sessionId, item]));
  const mode = modeOf(caseValue);
  return {
    id: caseValue.id,
    superagentSessionId: caseValue.superagentSessionId,
    superagentTitle: caseValue.superagentTitle,
    mode,
    caseVersion: caseValue.caseVersion ?? (mode === 'secretary' ? 2 : 1),
    objective: caseValue.objective,
    constraints: caseValue.constraints ?? '',
    acceptanceCriteria: clone(caseValue.acceptanceCriteria ?? []),
    plan: caseValue.plan ?? '',
    progress: clone(caseValue.progress ?? []),
    policy: caseValue.policy ? clone(caseValue.policy) : null,
    goal: caseValue.goal ? clone(caseValue.goal) : null,
    pausedReason: caseValue.pausedReason ?? null,
    status: caseValue.status,
    createdAt: caseValue.createdAt,
    updatedAt: caseValue.updatedAt,
    expiresAt: caseValue.expiresAt ?? null,
    budget: caseValue.budget === undefined ? null : clone(caseValue.budget),
    usage: clone(caseValue.usage ?? { rounds: 0, messagesSent: 0, perTarget: {} }),
    revision: caseValue.revision ?? 0,
    revisions: clone(caseValue.revisions ?? []),
    feedback: clone(caseValue.feedback ?? []),
    userAnswers: clone(caseValue.userAnswers ?? []),
    reportCount: Array.isArray(caseValue.reports) ? caseValue.reports.length : 0,
    workersCreated: caseValue.workersCreated ?? 0,
    workerSeq: caseValue.workerSeq ?? 0,
    progressGoalRound: caseValue.progressGoalRound ?? 0,
    lastProgressAt: caseValue.lastProgressAt ?? 0,
    startupAttempts: caseValue.startupAttempts ?? 0,
    superagentCwd: caseValue.superagentCwd ?? '',
    workerCwd: caseValue.workerCwd ?? caseValue.policy?.workerCwd ?? null,
    workerWorkspaceId: caseValue.workerWorkspaceId ?? caseValue.policy?.workerWorkspaceId ?? null,
    targets: caseValue.targets.map((target) => {
      const summary = byId.get(target.sessionId);
      const current = summary === undefined
        ? undefined
        : {
          title: typeof summary.projections?.values?.title === 'string'
            ? truncate(summary.projections.values.title, 120)
            : target.title,
          cwd: typeof summary.cwd === 'string' ? summary.cwd : target.cwd,
          workspace: target.workspace,
          archived: archived?.has?.(target.sessionId) === true,
          running: summary.running === true,
        };
      return publicTarget(target, current, summary === undefined);
    }),
    proposals: (caseValue.proposals ?? []).map(publicProposal),
    currentProposalId: caseValue.currentProposalId ?? null,
    agreement: caseValue.agreement ? clone(caseValue.agreement) : null,
    pending: caseValue.pending ? clone(caseValue.pending) : null,
    audit: includeAudit > 0 ? clone((caseValue.audit ?? []).slice(-includeAudit)) : [],
  };
}

/** Whether `candidate` stays inside `root` (both resolved absolute paths). */
function isPathInside(root, candidate) {
  const resolvedRoot = resolvePath(root);
  const rel = relative(resolvedRoot, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Resolve a file evidence/artifact reference to a regular file inside one of
 * the allowed roots. Relative refs are tried against each root in order. Never
 * reads file contents.
 */
function resolveEvidenceFile(ref, roots) {
  if (typeof ref !== 'string' || ref.trim() === '' || roots.length === 0) return undefined;
  const cleaned = ref.trim();
  const candidates = isAbsolute(cleaned) ? [resolvePath(cleaned)] : roots.map((root) => resolvePath(root, cleaned));
  for (const candidate of candidates) {
    if (!roots.some((root) => isPathInside(root, candidate))) continue;
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // try next root / treat as missing
    }
  }
  return undefined;
}

/** True for an AbortError (or our ABORTED marker) raised while waiting. */
function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORTED' || error?.code === 'ABORT_ERR';
}

/** Clamp an optional integer argument; non-numbers use the default. */
function clampInteger(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * The Host `ctx.superagent` service.
 *
 * Remote methods are user controls (create/upgrade/revoke/decide/pause/resume/
 * add or remove participants/create a worker); the `tool*` methods are callable
 * only by the preset's scoped model tools and derive the Case from
 * `caller.id`, never from a model argument.
 */
export class SuperagentService extends TypertRemoteService {
  static inject = ['sessionController', 'sessionQuery', 'workspaceRegistry'];

  /**
   * @param {object} ctx - owning Cordis context.
   * @param {object} [config] - optional plugin config (Cordis passes it as the second constructor argument).
   */
  constructor(ctx, config = {}) {
    super(ctx, 'superagent');
    this.ctx = ctx;
    this.config = config ?? {};
    this.io = createSessionIO(ctx);
    this.store = new CaseStore(resolveDshHome(), { logger: ctx.logger }).load();
    this.requests = new CaseRequestStore(resolveDshHome(), { logger: ctx.logger }).load();
    // In-process waiters for `superagent_request_case`: a pending request's
    // tool call blocks until the user approves, rejects or annotates it.
    this._caseRequestWaiters = new Map();
    this._caseRequestApproval = null;
    this._timers = new Set();
    this._watchdogBusy = false;
    // Resolvers for SA waits that should return as soon as a participant sends
    // a proactive report. Keyed by Case id; never serialized.
    this._reportWaiters = new Map();
    this._reportRegistry = null;
    // Goal events emitted by the service's own goal mutations are suppressed
    // so the GoalBar mapping never mistakes Host bookkeeping for user actions.
    this._goalEventSuppress = 0;
    for (const initializer of instanceInitializers) initializer.call(this);
    // Goal events are the bridge between the DSH GoalBar/round driver and the
    // Case state machine. Handlers never throw into the emitter and never call
    // goal mutations recursively except to re-pause a delivery pending resume.
    try {
      this.ctx.on?.('goal/changed', (payload) => {
        this._onGoalChanged(payload);
      });
      this.ctx.on?.('goal/activation-changed', (payload) => {
        this._onGoalActivationChanged(payload);
      });
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] could not subscribe to goal events: ${String(error)}`);
    }
  }

  /**
   * Cordis plugin lifecycle: schedule the startup reconcile and watchdog. Unit
   * tests construct the service directly and call `_startupReconcile()` /
   * `_watchdogTick()` themselves, so the constructor never starts timers.
   */
  async [Service.init]() {
    // Plugin config is captured in the constructor (Cordis passes it as the
    // second argument); never read `this.ctx.config` here — the context proxy
    // requires an explicit `config` inject, which this service does not declare.
    const config = this.config ?? {};
    const startupReconcileMs = Number.isFinite(config.startupReconcileMs) ? config.startupReconcileMs : 1500;
    const watchdogMs = Number.isFinite(config.watchdogMs) ? config.watchdogMs : 15000;
    // Give every live participant Agent the per-Agent `superagent_report`
    // tool. This uses DSH's public AgentToolRegistry, so user-given Sessions
    // keep their own preset; the service stays a single Host component.
    try {
      this._reportRegistry = installReportTools(this.ctx, this);
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] could not install report tools: ${String(error?.stack ?? error)}`);
    }
    try {
      if (typeof this.ctx.effect === 'function') {
        this.ctx.effect(() => {
          this.startTimers({ startupReconcileMs, watchdogMs });
          return () => this.stopTimers();
        }, 'superagent-timers');
      } else {
        this.startTimers({ startupReconcileMs, watchdogMs });
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] could not start timers: ${String(error)}`);
    }
  }

  /** Start the optional real timers (unref'd so they never hold a test process open). */
  startTimers({ startupReconcileMs = 1500, watchdogMs = 15000 } = {}) {
    this.stopTimers();
    if (startupReconcileMs > 0) {
      const scheduleReconcile = (delay, attempt) => {
        const timer = setTimeout(() => {
          this._timers.delete(timer);
          Promise.resolve()
            .then(() => this._startupReconcile())
            .then((summary) => {
              if (attempt === 0 && summary?.failed > 0) scheduleReconcile(Math.max(200, startupReconcileMs), 1);
            })
            .catch((error) => {
              this.ctx.logger?.warn?.(`[superagent] startup reconcile failed: ${String(error?.stack ?? error)}`);
              if (attempt === 0) scheduleReconcile(Math.max(200, startupReconcileMs), 1);
            });
        }, delay);
        timer.unref?.();
        this._timers.add(timer);
      };
      scheduleReconcile(startupReconcileMs, 0);
    }
    if (watchdogMs > 0) {
      const timer = setInterval(() => {
        this._watchdogTick().catch((error) => {
          this.ctx.logger?.warn?.(`[superagent] watchdog failed: ${String(error?.stack ?? error)}`);
        });
      }, watchdogMs);
      timer.unref?.();
      this._timers.add(timer);
    }
  }

  /** Stop all timers started by the service. */
  stopTimers() {
    for (const timer of this._timers) {
      try {
        clearTimeout(timer);
        clearInterval(timer);
      } catch {
        // best effort
      }
    }
    this._timers.clear();
  }

  /** Dispose hook for callers that own the service instance directly. */
  dispose() {
    this.stopTimers();
  }

  // ── Remote: user controls ──────────────────────────────────────────────

  /**
   * Panel state for the current Session: identity, its latest Case, candidate
   * Sessions, and available workspaces. User-only.
   * @param {{ sessionId: string }} request - current Session.
   */
  async state(request) {
    try {
      const sessionId = request?.sessionId;
      if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return failure('INVALID_ARGS', 'sessionId is required');
      }
      return await this._state(sessionId);
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] state failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Lightweight sidebar identity/status for Superagent Session rows. User-only.
   * Returns only Session ids, preset/Case status and running/archived flags —
   * never conversation content — and is safe to poll from the sidebar.
   *
   * @param {unknown} request - The client sends its standard `request` object.
   *   The Gateway derives wire argument names from this method's JavaScript
   *   signature, so this parameter is required even though its value is unused.
   */
  async marks(request) {
    void request;
    try {
      const summaries = await this.io.listSummaries();
      const archived = this.io.archivedIds();
      const sessions = {};
      const add = (sessionId, caseValue, summary) => {
        if (typeof sessionId !== 'string' || sessionId === '' || sessions[sessionId] !== undefined) return;
        if (caseValue !== undefined) this._expireIfNeeded(caseValue);
        const current = summary ?? summaries.find((item) => item.sessionId === sessionId);
        const pendingRequest = this.requests.pendingFor(sessionId);
        sessions[sessionId] = {
          isSuperagent: true,
          caseId: caseValue?.id ?? null,
          caseStatus: caseValue?.status ?? null,
          caseRequest: pendingRequest !== undefined,
          caseRequestId: pendingRequest?.id ?? null,
          running: current?.running === true,
          archived: archived.has(sessionId),
          mode: caseValue !== undefined ? modeOf(caseValue) : null,
          pendingKind: caseValue?.pending?.kind ?? null,
          pausedReason: caseValue?.pausedReason ?? null,
        };
      };
      // The preset is a Session projection (`agentPreset`), not always in the
      // header: a blank Session may select its mode after creation. The list's
      // summary projection is therefore the authoritative, lightweight source.
      for (const summary of summaries) {
        const sessionId = summary?.sessionId;
        if (typeof sessionId !== 'string' || sessionId === '') continue;
        if (summary.origin === 'subagent') continue;
        let caseValue = this.store.latestForSuperagent(sessionId);
        if (caseValue !== undefined) {
          this._expireIfNeeded(caseValue);
          if (this._syncGoalSnapshot(caseValue)) this.store.put(caseValue);
        }
        const preset = summary?.projections?.values?.agentPreset;
        if (preset !== 'superagent' && caseValue === undefined) continue;
        add(sessionId, caseValue === undefined ? undefined : this.store.get(caseValue.id), summary);
      }
      // Fallback when a summary is absent or its cached projection is missing:
      // every Superagent that owns a Case is still tagged.
      for (const stored of this.store.list()) {
        if (sessions[stored.superagentSessionId] !== undefined) continue;
        const latest = this.store.latestForSuperagent(stored.superagentSessionId);
        if (latest !== undefined && this._syncGoalSnapshot(latest)) this.store.put(latest);
        add(stored.superagentSessionId, latest ?? stored);
      }
      // A pending request can exist without a Case (for example after a Host
      // restart). Keep its Superagent row visible and attention-marked.
      for (const request of this.requests.list()) {
        if (request.status !== 'pending' || sessions[request.superagentSessionId] !== undefined) continue;
        add(request.superagentSessionId, undefined, summaries.find((item) => item.sessionId === request.superagentSessionId));
      }
      return { ok: true, sessions, now: Date.now() };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  // ── Host-only Session lifecycle integration (not Remote) ────────────────
  // The session toolkit owns directory recycling and workspace bookkeeping.
  // It calls these two methods so an SA Session or participant is never left
  // dangling in the Case ledger. Neither method touches Session files.

  /**
   * Read-only description of how a Session relates to Superagent Cases:
   * whether it owns Cases (role `superagent`), participates in one (role
   * `worker` or `target`), and which participant Sessions a Superagent Session
   * governs in its open (else latest) Case.
   * @param {{ sessionId: string }} request
   */
  async sessionLinks(request) {
    try {
      const sessionId = request?.sessionId;
      if (typeof sessionId !== 'string' || sessionId.trim() === '') {
        return failure('INVALID_ARGS', 'sessionId is required');
      }
      const cases = this.store.list();
      const owned = cases.filter((caseValue) => caseValue.superagentSessionId === sessionId);
      const participating = [];
      for (const caseValue of cases) {
        for (const target of caseValue.targets ?? []) {
          if (target.sessionId !== sessionId) continue;
          participating.push({
            caseId: caseValue.id,
            ref: target.ref,
            kind: participantKind(target),
            status: caseValue.status,
            mode: modeOf(caseValue),
            title: typeof target.title === 'string' ? target.title : '',
          });
        }
      }
      const role = owned.length > 0
        ? 'superagent'
        : (participating.length > 0 ? participating[0].kind : null);
      const byNewest = (left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0);
      const governedCase = owned.filter((caseValue) => isOpenStatus(caseValue.status)).sort(byNewest)[0]
        ?? [...owned].sort(byNewest)[0];
      const governed = [];
      const seen = new Set();
      for (const target of governedCase?.targets ?? []) {
        if (typeof target?.sessionId !== 'string' || target.sessionId === '') continue;
        if (target.sessionId === sessionId || seen.has(target.sessionId)) continue;
        seen.add(target.sessionId);
        governed.push({
          id: target.sessionId,
          ref: target.ref,
          kind: participantKind(target),
          title: typeof target.title === 'string' ? target.title : '',
          caseId: governedCase.id,
        });
      }
      const involved = new Map();
      for (const caseValue of [...owned, ...cases]) {
        if (owned.includes(caseValue)) {
          involved.set(caseValue.id, caseValue);
          continue;
        }
        if (participating.some((item) => item.caseId === caseValue.id)) involved.set(caseValue.id, caseValue);
      }
      return {
        ok: true,
        sessionId,
        role,
        cases: [...involved.values()].map((caseValue) => ({
          id: caseValue.id,
          status: caseValue.status,
          mode: modeOf(caseValue),
          pausedReason: caseValue.pausedReason ?? null,
          objective: truncate(typeof caseValue.objective === 'string' ? caseValue.objective : '', 120),
          superagentSessionId: caseValue.superagentSessionId,
        })),
        governed,
        participant: participating,
      };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] sessionLinks failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Record Sessions that were deleted outside Superagent (the session toolkit
   * recycles their directories). Cases owned by a deleted Superagent Session
   * become `revoked`; deleted participants are removed from their Cases, and a
   * still-active secretary Case is paused with `pausedReason: 'session-deleted'`
   * so the coordinator stops acting on missing Sessions. Idempotent; the caller
   * keeps working even when this fails.
   * @param {{ sessionIds: string[] }} request
   */
  async noteSessionsDeleted(request) {
    try {
      const input = Array.isArray(request?.sessionIds) ? request.sessionIds : [];
      const ids = [...new Set(input.filter((id) => typeof id === 'string' && id !== ''))];
      if (ids.length === 0) return failure('INVALID_ARGS', 'sessionIds is required');
      const removed = new Set(ids);
      const result = { ok: true, revoked: [], paused: [], removedParticipants: [], cancelledRequests: [] };
      for (const caseValue of this.store.list()) {
        // 1) The Superagent Session itself is gone: an open Case cannot continue.
        if (removed.has(caseValue.superagentSessionId) && !isTerminalStatus(caseValue.status)) {
          const previous = caseValue.status;
          const pendingKind = caseValue.pending?.kind ?? null;
          caseValue.status = 'revoked';
          caseValue.pending = null;
          caseValue.pausedReason = null;
          this._audit(caseValue, 'user', 'session-deleted', `role=superagent; previous=${previous}${pendingKind === null ? '' : `; pending=${pendingKind}`}`);
          result.revoked.push(caseValue.id);
          if (modeOf(caseValue) === 'secretary') {
            this._cancelWorkerTurns(caseValue);
            const agent = await this._agentForCase(caseValue);
            if (agent !== undefined) {
              this._cancelAgentTurn(agent, { keepInbox: false });
              this._abortGoalSync(caseValue, agent);
            }
          }
          this.store.put(caseValue);
        }
        // 2) A participant Session is gone: drop it from the Case.
        const targets = Array.isArray(caseValue.targets) ? caseValue.targets : [];
        const removedTargets = targets.filter((target) => removed.has(target.sessionId));
        if (removedTargets.length === 0) continue;
        caseValue.targets = targets.filter((target) => !removed.has(target.sessionId));
        if (caseValue.usage?.perTarget !== undefined) {
          for (const target of removedTargets) delete caseValue.usage.perTarget[target.ref];
        }
        this._audit(caseValue, 'user', 'session-deleted',
          `participants=${removedTargets.map((target) => `${target.ref}:${target.sessionId}:${participantKind(target)}`).join(',')}`);
        if (modeOf(caseValue) === 'secretary' && caseValue.status === 'active') {
          caseValue.status = 'paused';
          caseValue.pausedReason = 'session-deleted';
          caseValue.pending = null;
          result.paused.push(caseValue.id);
          const agent = await this._agentForCase(caseValue);
          if (agent !== undefined) {
            const paused = this._pauseGoalSync(caseValue, agent);
            this._audit(caseValue, 'system', 'goal-pause', `session-deleted; action=${paused.action ?? 'failed'}`);
            this._cancelAgentTurn(agent, { keepInbox: true });
          }
        }
        for (const target of removedTargets) {
          if (participantKind(target) !== 'worker') continue;
          const agent = this._liveAgent(target.sessionId);
          if (agent !== undefined) this._cancelAgentTurn(agent, { keepInbox: false });
        }
        result.removedParticipants.push(...removedTargets.map((target) => target.sessionId));
        this.store.put(caseValue);
      }
      // Pending Case proposals owned by a deleted Superagent Session can no
      // longer be approved; cancel them so no modal is left waiting for a
      // Session that no longer exists.
      for (const sessionId of ids) {
        const cancelled = this._cancelCaseRequestsForSession(sessionId, 'session-deleted');
        result.cancelledRequests.push(...cancelled.map((item) => item.id));
      }
      return result;
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] noteSessionsDeleted failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Create the one active Case for a superagent Session in secretary mode.
   * User-only.
   * @param {{ superagentSessionId: string, objective: string, constraints?: string, acceptanceCriteria?: string[], targetSessionIds?: string[], allowCreateSessions?: boolean, workerPermission?: string, workerWorkspaceId?: string, maxGoalRounds?: number }} request
   */
  async createCase(request) {
    try {
      const superagentSessionId = request?.superagentSessionId;
      if (typeof superagentSessionId !== 'string' || superagentSessionId.trim() === '') {
        return failure('INVALID_ARGS', 'superagentSessionId is required');
      }
      if (await this.io.presetOf(superagentSessionId) !== 'superagent') {
        return failure('NOT_SUPERAGENT', 'Only a Session using the Superagent mode can own a Case');
      }
      const existingCase = this.store.openForSuperagent(superagentSessionId);
      if (existingCase !== undefined) {
        this._expireIfNeeded(existingCase);
        if (isOpenStatus(existingCase.status)) {
          return failure('CASE_ACTIVE', 'This Session already has an open Case; finish or revoke it first');
        }
      }
      const pendingRequest = this.requests.pendingFor(superagentSessionId);
      if (pendingRequest !== undefined && this._caseRequestApproval !== pendingRequest.id) {
        return failure('CASE_REQUEST_PENDING', `A Case request is waiting for the user's decision (${pendingRequest.id}); approve, reject or annotate it first`);
      }
      const objective = typeof request?.objective === 'string' ? request.objective.trim() : '';
      if (objective === '') return failure('NO_OBJECTIVE', 'Write a concrete objective for the delegation');
    if (objective.length > OBJECTIVE_MAX_CHARS) return failure('INVALID_ARGS', `objective must be at most ${OBJECTIVE_MAX_CHARS} characters`);
      const constraints = typeof request?.constraints === 'string' ? request.constraints.trim() : '';
    if (constraints.length > CONSTRAINTS_MAX_CHARS) return failure('INVALID_ARGS', `constraints must be at most ${CONSTRAINTS_MAX_CHARS} characters`);

      const allowCreateSessions = request?.allowCreateSessions !== false;
      let workerPermission = 'workspace-write';
      if (request?.workerPermission !== undefined && request?.workerPermission !== null && request?.workerPermission !== '') {
        if (!WORKER_PERMISSIONS.includes(request.workerPermission)) {
          return failure('INVALID_ARGS', `workerPermission must be one of ${WORKER_PERMISSIONS.join(', ')}`);
        }
        workerPermission = request.workerPermission;
      }
      let maxGoalRounds = MAX_GOAL_ROUNDS_DEFAULT;
      if (request?.maxGoalRounds !== undefined && request?.maxGoalRounds !== null) {
        if (typeof request.maxGoalRounds !== 'number' || !Number.isFinite(request.maxGoalRounds)) {
          return failure('INVALID_ARGS', 'maxGoalRounds must be a number');
        }
        maxGoalRounds = clampGoalRounds(request.maxGoalRounds);
      }

      const criterionTexts = [];
      if (request?.acceptanceCriteria !== undefined && request?.acceptanceCriteria !== null) {
        if (!Array.isArray(request.acceptanceCriteria)) {
          return failure('INVALID_ARGS', 'acceptanceCriteria must be an array of strings');
        }
        if (request.acceptanceCriteria.length > MAX_CRITERIA) {
          return failure('INVALID_ARGS', `acceptanceCriteria must have at most ${MAX_CRITERIA} items`);
        }
        for (const item of request.acceptanceCriteria) {
          if (typeof item !== 'string') return failure('INVALID_ARGS', 'each acceptance criterion must be a string');
          const text = item.trim();
          if (text.length === 0 || text.length > MAX_CRITERIA_CHARS) {
            return failure('INVALID_ARGS', `each acceptance criterion must be 1-${MAX_CRITERIA_CHARS} characters`);
          }
          criterionTexts.push(text);
        }
      }

      const rawIds = Array.isArray(request?.targetSessionIds) ? request.targetSessionIds : [];
      const targetSessionIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && id !== ''))];
      if (targetSessionIds.length > MAX_TARGETS) {
        return failure('TOO_MANY_TARGETS', `Select at most ${MAX_TARGETS} Sessions`);
      }
      if (targetSessionIds.length === 0 && !allowCreateSessions) {
        return failure('NO_TARGETS', 'Select at least one Session or allow Superagent to create worker Sessions');
      }
      if (targetSessionIds.includes(superagentSessionId)) {
        return failure('SELF_TARGET', 'A Session cannot coordinate itself');
      }

      const summaries = await this.io.listSummaries();
      const byId = new Map(summaries.map((item) => [item.sessionId, item]));
      const archived = this.io.archivedIds();
      const { index } = this.io.workspaceIndex();
      const now = Date.now();
      const targets = [];
      for (let position = 0; position < targetSessionIds.length; position += 1) {
        const sessionId = targetSessionIds[position];
        const summary = byId.get(sessionId);
        if (summary === undefined) return failure('TARGET_NOT_FOUND', `Session not found: ${sessionId}`);
        const described = this.io.describeSummary(summary, { archived, index });
        if (!described.ordinary) return failure('TARGET_NOT_ORDINARY', `Only ordinary root Sessions can participate: ${sessionId}`);
        if (summary?.projections?.values?.agentPreset === 'superagent') {
          return failure('TARGET_SUPERAGENT', `Superagent Sessions cannot participate as targets: ${sessionId}`);
        }
        if (described.archived) return failure('TARGET_ARCHIVED', `Session is archived: ${sessionId}`);
        if (described.blank) return failure('TARGET_BLANK', `Session has no conversation yet: ${sessionId}`);
        const elsewhere = this._activeCaseForTarget(sessionId);
        if (elsewhere !== undefined) {
          return failure('TARGET_BUSY', `Session is already participating in Case ${elsewhere.id}: ${sessionId}`);
        }
        targets.push({
          ref: TARGET_LABELS[position],
          sessionId,
          title: described.title,
          cwd: described.cwd,
          workspace: described.workspace,
          sent: 0,
          awaitAfterSeq: null,
          seenSeq: 0,
          origin: 'user',
          role: 'target',
          ownership: 'user',
          addedAt: now,
        });
      }

      const selfSummary = byId.get(superagentSessionId);
      const selfDescribed = selfSummary === undefined
        ? { title: 'Superagent', cwd: '' }
        : this.io.describeSummary(selfSummary, { archived, index });
      const superagentCwd = typeof selfDescribed.cwd === 'string' ? selfDescribed.cwd : '';

      let workerWorkspace = null;
      if (allowCreateSessions) {
        const requestedWorkspaceId = typeof request?.workerWorkspaceId === 'string' ? request.workerWorkspaceId.trim() : '';
        if (requestedWorkspaceId !== '') {
          const ws = this.io.workspaceById(requestedWorkspaceId);
          if (ws === undefined) return failure('WORKER_WORKSPACE_NOT_FOUND', `Workspace not found: ${requestedWorkspaceId}`);
          workerWorkspace = { workspaceId: ws.id, workerCwd: ws.path, workerWorkspaceTitle: ws.title };
        } else {
          workerWorkspace = this._deriveWorkerWorkspace({ superagentCwd, targets });
          if (workerWorkspace === null) {
            return failure('WORKER_WORKSPACE_REQUIRED', 'Select an existing workspace for SA-created worker Sessions');
          }
        }
      }

      const policy = {
        allowCreateSessions,
        workerPreset: WORKER_PRESET,
        workerPermission,
        workerWorkspaceId: workerWorkspace?.workspaceId ?? null,
        workerCwd: workerWorkspace?.workerCwd ?? null,
        workerWorkspaceTitle: workerWorkspace?.workerWorkspaceTitle ?? null,
        maxWorkers: MAX_WORKERS,
        maxGoalRounds,
        maxTargets: MAX_TARGETS,
      };
      const caseValue = {
        caseVersion: 2,
        mode: 'secretary',
        id: `C-${new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`,
        superagentSessionId,
        superagentTitle: selfDescribed.title,
        objective,
        constraints,
        acceptanceCriteria: criterionTexts.map((text, position) => ({ id: `AC${position + 1}`, text, source: 'user' })),
        plan: '',
        planUpdatedAt: 0,
        progress: [],
        policy,
        workerSeq: 0,
        workersCreated: 0,
        goal: null,
        progressGoalRound: 0,
        lastProgressAt: now,
        startupAttempts: 0,
        lastStartupAt: 0,
        pausedReason: null,
        revision: 0,
        revisions: [],
        feedback: [],
        userAnswers: [],
        reports: [],
        reportSeq: 0,
        status: 'active',
        expiresAt: null,
        budget: null,
        usage: {
          rounds: 0,
          messagesSent: 0,
          perTarget: Object.fromEntries(targets.map((target) => [target.ref, 0])),
          workersCreated: 0,
        },
        targets,
        proposals: [],
        currentProposalId: null,
        agreement: null,
        pending: null,
        audit: [],
        superagentCwd,
        workerCwd: workerWorkspace?.workerCwd ?? null,
        workerWorkspaceId: workerWorkspace?.workspaceId ?? null,
        createdAt: now,
        updatedAt: now,
      };
      this._audit(caseValue, 'user', 'createCase', `mode=secretary; targets=${targets.map((target) => `${target.ref}:${target.sessionId}`).join(',')}; allowCreate=${allowCreateSessions}; permission=${workerPermission}; workspace=${workerWorkspace?.workspaceId ?? 'none'}; maxGoalRounds=${maxGoalRounds}`);
      this.store.put(caseValue);
      const goalResult = await this._createInitialGoal(caseValue);
      if (!goalResult.ok) {
        this._auditLedger(caseValue, 'system', 'create-rollback', `${goalResult.error}: ${goalResult.message ?? ''}`);
        this.store.remove(caseValue.id);
        return failure(goalResult.error, goalResult.message ?? 'Could not start autonomous continuation');
      }
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue, { summaries, archived, index }) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] createCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Decide an SA-initiated Case request: approve (create the Case), reject, or
   * annotate (return the proposal to SA for revision). User-only. The blocked
   * `superagent_request_case` tool call resumes with the decision; a request
   * surviving a Host restart still records the decision and, on approval,
   * creates the Case so the normal goal lifecycle can start SA.
   *
   * @param {{ requestId: string, decision: 'approve'|'reject'|'annotate', annotation?: string }} request
   */
  async decideCaseRequest(request) {
    try {
      const requestId = typeof request?.requestId === 'string' ? request.requestId.trim() : '';
      if (requestId === '') return failure('INVALID_ARGS', 'requestId is required');
      const decision = request?.decision;
      if (!['approve', 'reject', 'annotate'].includes(decision)) {
        return failure('INVALID_ARGS', 'decision must be approve, reject, or annotate');
      }
      const annotation = typeof request?.annotation === 'string' ? request.annotation.trim() : '';
      if (annotation.length > FEEDBACK_MAX_CHARS) {
        return failure('INVALID_ARGS', `annotation must be at most ${FEEDBACK_MAX_CHARS} characters`);
      }
      if (decision === 'annotate' && annotation === '') {
        return failure('ANNOTATION_REQUIRED', 'An annotation is required when returning a Case request for changes');
      }
      const record = this.requests.get(requestId);
      if (record === undefined) return failure('CASE_REQUEST_NOT_FOUND', 'Case request not found');
      if (record.status !== 'pending') {
        return failure('CASE_REQUEST_DECIDED', `Case request is already ${record.status}`);
      }
      if (await this.io.presetOf(record.superagentSessionId) !== 'superagent') {
        this.requests.cancelForSession(record.superagentSessionId, { status: 'cancelled', reason: 'session-gone', at: Date.now() });
        this._resolveCaseRequestWaiter(record.id, failure('CASE_REQUEST_CANCELLED', 'The Superagent Session is no longer available'));
        return failure('CASE_REQUEST_INVALID', 'The Superagent Session for this request is no longer available');
      }
      const at = Date.now();
      if (decision === 'approve') {
        this._caseRequestApproval = requestId;
        let created;
        try {
          created = await this.createCase({ superagentSessionId: record.superagentSessionId, ...record.payload });
        } finally {
          this._caseRequestApproval = null;
        }
        if (created?.ok !== true) return created;
        const caseView = created.case;
        record.status = 'approved';
        record.decision = 'approve';
        record.decidedAt = at;
        record.annotation = annotation;
        record.caseId = caseView.id;
        this.requests.put(record);
        try {
          this.store.appendAudit({
            ts: at,
            requestId,
            caseId: caseView.id,
            actor: 'user',
            action: 'case-request-approved',
            details: `session=${record.superagentSessionId}; case=${caseView.id}${annotation === '' ? '' : `; annotationChars=${annotation.length}`}`,
          });
        } catch { /* audit best effort */ }
        if (annotation !== '') {
          const stored = this.store.get(caseView.id);
          if (stored !== undefined) {
            this._audit(stored, 'user', 'case-request-annotation', `request=${requestId}; ${annotation}`);
            this.store.put(stored);
          }
        }
        const result = {
          ok: true,
          decision: 'approve',
          requestId,
          case: caseView,
          ...(annotation === '' ? {} : { annotation }),
        };
        const waiterResolved = this._resolveCaseRequestWaiter(requestId, {
          ...result,
          message: 'The user approved the Case request and the Case is now active. Call superagent_status and continue.',
        });
        let woke = false;
        if (!waiterResolved) {
          const wake = await this._wakeCaseRequestDecision(record, 'approve', annotation, caseView);
          woke = wake.ok === true;
        }
        return { ...result, waiterResolved, woke };
      }
      record.status = decision === 'reject' ? 'rejected' : 'annotated';
      record.decision = decision;
      record.decidedAt = at;
      record.annotation = annotation;
      this.requests.put(record);
      try {
        this.store.appendAudit({
          ts: at,
          requestId,
          actor: 'user',
          action: `case-request-${decision}`,
          details: `session=${record.superagentSessionId}${annotation === '' ? '' : `; annotationChars=${annotation.length}`}`,
        });
      } catch { /* audit best effort */ }
      const result = {
        ok: true,
        decision,
        requestId,
        ...(annotation === '' ? {} : { annotation }),
      };
      const waiterResolved = this._resolveCaseRequestWaiter(requestId, {
        ...result,
        message: decision === 'reject'
          ? 'The user rejected the proposed Case. Do not start it; ask how to proceed.'
          : 'The user annotated the proposal without approving it. Revise it and call superagent_request_case again; do not start a Case.',
      });
      let woke = false;
      if (!waiterResolved) {
        const wake = await this._wakeCaseRequestDecision(record, decision, annotation, undefined);
        woke = wake.ok === true;
      }
      return { ...result, waiterResolved, woke };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] decideCaseRequest failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Approve a pending delivery, agreement or no-consensus record. User-only.
   * @param {{ caseId: string, hash: string }} request
   */
  async approveAgreement(request) {
    try {
      return await this._decideAgreement(request, 'approved');
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] approveAgreement failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Reject a pending delivery, agreement or no-consensus record. User-only.
   * @param {{ caseId: string, hash: string, feedback?: string }} request
   */
  async rejectAgreement(request) {
    try {
      return await this._decideAgreement(request, 'rejected');
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] rejectAgreement failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Revoke an active, awaiting or paused Case. User-only.
   * @param {{ caseId: string }} request
   */
  async revokeCase(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      const mode = modeOf(caseValue);
      const revocable = mode === 'secretary' ? ['active', 'awaiting_user', 'paused'] : ['active', 'awaiting_user'];
      if (!revocable.includes(caseValue.status)) {
        return failure('CASE_FINAL', `Case is already ${caseValue.status}`);
      }
      const previous = caseValue.status;
      const previousPending = caseValue.pending?.kind ?? null;
      // Write the Case terminal state first so goal/agent events cannot loop.
      caseValue.status = 'revoked';
      caseValue.pending = null;
      caseValue.pausedReason = null;
      this._audit(caseValue, 'user', 'revokeCase', `previous=${previous}${previousPending === null ? '' : `; pending=${previousPending}`}; mode=${mode}`);
      this.store.put(caseValue);
      if (mode === 'secretary') {
        const agent = await this._agentForCase(caseValue);
        if (agent !== undefined) {
          this._cancelAgentTurn(agent, { keepInbox: false });
          this._abortGoalSync(caseValue, agent);
        }
        this._cancelWorkerTurns(caseValue);
        this.store.put(caseValue);
      }
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] revokeCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Return a delivery for revision. User-only; requires the pending hash and
   * non-empty feedback.
   * @param {{ caseId: string, hash: string, feedback: string }} request
   */
  async requestChanges(request) {
    try {
      const caseId = request?.caseId;
      const hash = request?.hash;
      const feedbackInput = typeof request?.feedback === 'string' ? request.feedback.trim() : '';
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      if (typeof hash !== 'string' || hash === '') return failure('INVALID_ARGS', 'hash is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'Only secretary-mode Cases support requestChanges');
      if (caseValue.status !== 'awaiting_user' || caseValue.pending === null) {
        return failure('NOT_AWAITING_USER', `Case is not awaiting a user decision (status: ${caseValue.status})`);
      }
      if (caseValue.pending.kind !== 'delivery') {
        return failure('INVALID_PENDING', `Pending item (${caseValue.pending.kind}) is not a delivery; use resumeCase or approveAgreement`);
      }
      if (caseValue.pending.hash !== hash) {
        return failure('HASH_MISMATCH', 'The delivery changed; refresh and review the current version');
      }
      if (feedbackInput === '' || feedbackInput.length > FEEDBACK_MAX_CHARS) {
        return failure('INVALID_ARGS', `feedback is required for requestChanges (1-${FEEDBACK_MAX_CHARS} characters)`);
      }
      const pending = caseValue.pending;
      const original = clone(caseValue);
      const at = Date.now();
      const revision = (caseValue.revisions ?? []).find((item) => item.revision === pending.revision)
        ?? (caseValue.revisions ?? [])[caseValue.revisions.length - 1];
      if (revision !== undefined) {
        revision.userDecision = { decision: 'changes_requested', at, feedback: feedbackInput };
      }
      caseValue.feedback = [
        ...(caseValue.feedback ?? []),
        { at, revision: pending.revision, decision: 'changes_requested', text: feedbackInput },
      ];
      caseValue.pending = null;
      caseValue.pausedReason = null;
      caseValue.status = 'active';
      caseValue.lastStalledRound = null;
      this._audit(caseValue, 'user', 'requestChanges', `revision=${pending.revision}; hash=${pending.hash.slice(0, 12)}; feedback=${truncate(feedbackInput, 120)}`);
      this.store.put(caseValue);
      const agent = await this._agentForCase(caseValue);
      if (agent === undefined) {
        this.store.put(original);
        return failure('AGENT_UNAVAILABLE', 'Could not resolve the Superagent Session agent');
      }
      const resumed = this._resumeOrCreateGoal(caseValue, agent);
      if (!resumed.ok) {
        this.store.put(original);
        return failure(resumed.error, resumed.message ?? 'Could not resume autonomous continuation');
      }
      this._markProgress(caseValue);
      this._audit(caseValue, 'user', resumed.action === 'created' ? 'goal-create' : 'goal-resume', `requestChanges; action=${resumed.action}; goal=${caseValue.goal?.id ?? 'none'}`);
      this.store.put(caseValue);
      return { ok: true, case: await this._viewForCase(caseValue) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] requestChanges failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Pause an active secretary Case: goal pause, cancel the current SA turn and
   * keep the Case resumable. User-only.
   * @param {{ caseId: string }} request
   */
  async pauseCase(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'Only secretary-mode Cases can be paused');
      if (caseValue.status !== 'active') {
        return failure('CASE_NOT_ACTIVE', `Only an active Case can be paused (status: ${caseValue.status})`);
      }
      // Persist paused before the goal pause so the goal/changed handler does not
      // mistake our own pause for an external GoalBar pause.
      caseValue.status = 'paused';
      caseValue.pausedReason = 'user';
      caseValue.pending = null;
      this._audit(caseValue, 'user', 'pauseCase', 'reason=user');
      this.store.put(caseValue);
      const agent = await this._agentForCase(caseValue);
      if (agent !== undefined) {
        const paused = this._pauseGoalSync(caseValue, agent);
        this._audit(caseValue, 'user', 'goal-pause', `pauseCase; action=${paused.action ?? 'failed'}`);
        this._cancelAgentTurn(agent, { keepInbox: true });
        this.store.put(caseValue);
      }
      return { ok: true, case: await this._viewForCase(caseValue) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] pauseCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Resume a paused Case or a recoverable awaiting_user pending (escalation,
   * input_required, stalled, interrupted). Optionally records the user's answer.
   * User-only.
   * @param {{ caseId: string, answer?: string }} request
   */
  async resumeCase(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') {
        return failure('NOT_SECRETARY', 'Legacy Cases use their own approval flow; upgrade the Case first');
      }
      const status = caseValue.status;
      const pendingKind = caseValue.pending?.kind ?? null;
      if (isTerminalStatus(status)) return failure('CASE_FINAL', `Case is ${status}; it cannot be resumed`);
      if (status === 'active') return failure('NOT_RESUMABLE', 'Case is already active');
      if (status === 'awaiting_user') {
        if (!isRecoverablePending(pendingKind)) {
          return failure('NOT_RESUMABLE', `Pending item (${pendingKind ?? 'none'}) must be decided with approveAgreement, requestChanges or rejectAgreement`);
        }
      } else if (status !== 'paused') {
        return failure('NOT_RESUMABLE', `Case is ${status} and cannot be resumed`);
      }
      let answer = '';
      if (request?.answer !== undefined && request?.answer !== null) {
        if (typeof request.answer !== 'string') return failure('INVALID_ARGS', 'answer must be a string');
        answer = request.answer.trim();
        if (answer.length > ANSWER_MAX_CHARS) return failure('INVALID_ARGS', `answer must be at most ${ANSWER_MAX_CHARS} characters`);
      }
      const original = clone(caseValue);
      const at = Date.now();
      if (answer !== '') {
        caseValue.userAnswers = [
          ...(caseValue.userAnswers ?? []),
        { at, pendingKind: pendingKind ?? null, answer },
        ];
      }
      caseValue.pending = null;
      caseValue.pausedReason = null;
      caseValue.status = 'active';
      caseValue.startupAttempts = 0;
      caseValue.lastStalledRound = null;
      this._audit(caseValue, 'user', 'resumeCase', `from=${status}${pendingKind === null ? '' : `:${pendingKind}`}${answer === '' ? '' : '; answer=1'}`);
      this.store.put(caseValue);
      const agent = await this._agentForCase(caseValue);
      if (agent === undefined) {
        this.store.put(original);
        return failure('AGENT_UNAVAILABLE', 'Could not resolve the Superagent Session agent');
      }
      const resumed = this._resumeOrCreateGoal(caseValue, agent);
      if (!resumed.ok) {
        this.store.put(original);
        return failure(resumed.error, resumed.message ?? 'Could not resume autonomous continuation');
      }
      this._markProgress(caseValue);
      this._audit(caseValue, 'user', resumed.action === 'created' ? 'goal-create' : 'goal-resume', `resumeCase; action=${resumed.action}; goal=${caseValue.goal?.id ?? 'none'}`);
      this.store.put(caseValue);
      return { ok: true, case: await this._viewForCase(caseValue) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] resumeCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Add user-given Sessions to a secretary Case while it is active or paused.
   * User-only.
   * @param {{ caseId: string, targetSessionIds: string[] }} request
   */
  async addTargets(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      if (!Array.isArray(request?.targetSessionIds)) return failure('INVALID_ARGS', 'targetSessionIds must be an array');
      const sessionIds = [...new Set(request.targetSessionIds.filter((id) => typeof id === 'string' && id !== ''))];
      if (sessionIds.length === 0) return failure('INVALID_ARGS', 'targetSessionIds must contain at least one Session id');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'Only secretary-mode Cases accept addTargets');
      if (isTerminalStatus(caseValue.status)) return failure('CASE_FINAL', `Case is ${caseValue.status}`);
      if (caseValue.status !== 'active' && caseValue.status !== 'paused') {
        return failure('CASE_NOT_ACTIVE', `Participants can only be added while the Case is active or paused (status: ${caseValue.status})`);
      }
      const existingUserCount = caseValue.targets.filter((target) => target.origin !== 'sa').length;
      const maxTargets = Math.min(MAX_TARGETS, Number.isFinite(caseValue.policy?.maxTargets) ? caseValue.policy.maxTargets : MAX_TARGETS);
      if (existingUserCount + sessionIds.length > maxTargets) {
        return failure('TOO_MANY_TARGETS', `A Case can include at most ${maxTargets} user-given Sessions`);
      }
      const summaries = await this.io.listSummaries();
      const byId = new Map(summaries.map((item) => [item.sessionId, item]));
      const archived = this.io.archivedIds();
      const { index } = this.io.workspaceIndex();
      const now = Date.now();
      const added = [];
      for (const sessionId of sessionIds) {
        if (sessionId === caseValue.superagentSessionId) return failure('SELF_TARGET', 'A Session cannot coordinate itself');
        if (caseValue.targets.some((target) => target.sessionId === sessionId)) {
          return failure('TARGET_EXISTS', `Session is already a participant in this Case: ${sessionId}`);
        }
        const summary = byId.get(sessionId);
        if (summary === undefined) return failure('TARGET_NOT_FOUND', `Session not found: ${sessionId}`);
        const described = this.io.describeSummary(summary, { archived, index });
        if (!described.ordinary) return failure('TARGET_NOT_ORDINARY', `Only ordinary root Sessions can participate: ${sessionId}`);
        if (summary?.projections?.values?.agentPreset === 'superagent') {
          return failure('TARGET_SUPERAGENT', `Superagent Sessions cannot participate as targets: ${sessionId}`);
        }
        if (described.archived) return failure('TARGET_ARCHIVED', `Session is archived: ${sessionId}`);
        if (described.blank) return failure('TARGET_BLANK', `Session has no conversation yet: ${sessionId}`);
        const elsewhere = this._activeCaseForTarget(sessionId);
        if (elsewhere !== undefined) {
          return failure('TARGET_BUSY', `Session is already participating in Case ${elsewhere.id}: ${sessionId}`);
        }
        const usedRefs = new Set(caseValue.targets.map((target) => target.ref));
        const label = TARGET_LABELS.find((ref) => !usedRefs.has(ref));
    if (label === undefined) return failure('TOO_MANY_TARGETS', 'No free user target label remains');
        added.push({
          ref: label,
          sessionId,
          title: described.title,
          cwd: described.cwd,
          workspace: described.workspace,
          sent: 0,
          awaitAfterSeq: null,
          seenSeq: 0,
          origin: 'user',
          role: 'target',
          ownership: 'user',
          addedAt: now,
        });
      }
      caseValue.usage = caseValue.usage ?? { rounds: 0, messagesSent: 0, perTarget: {} };
      caseValue.usage.perTarget = caseValue.usage.perTarget ?? {};
      for (const target of added) {
        caseValue.targets.push(target);
        caseValue.usage.perTarget[target.ref] = 0;
      }
      this._audit(caseValue, 'user', 'addTargets', added.map((target) => `${target.ref}:${target.sessionId}`).join(','));
      this._markProgress(caseValue);
      this.store.put(caseValue);
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue, { summaries, archived, index }) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] addTargets failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Remove one participant from a secretary Case. The underlying Session is
   * never archived or deleted; an SA-created worker remains a Session. User-only.
   * @param {{ caseId: string, sessionId: string }} request
   */
  async removeParticipant(request) {
    try {
      const caseId = request?.caseId;
      const sessionId = request?.sessionId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      if (typeof sessionId !== 'string' || sessionId === '') return failure('INVALID_ARGS', 'sessionId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'Only secretary-mode Cases support removeParticipant');
      if (isTerminalStatus(caseValue.status)) return failure('CASE_FINAL', `Case is ${caseValue.status}`);
      if (caseValue.status !== 'active' && caseValue.status !== 'paused') {
        return failure('CASE_NOT_ACTIVE', `Participants can only be removed while the Case is active or paused (status: ${caseValue.status})`);
      }
      const index = caseValue.targets.findIndex((target) => target.sessionId === sessionId);
      if (index < 0) return failure('TARGET_NOT_FOUND', `Session is not a participant in this Case: ${sessionId}`);
      const [removed] = caseValue.targets.splice(index, 1);
      if (caseValue.usage?.perTarget !== undefined) delete caseValue.usage.perTarget[removed.ref];
      this._audit(caseValue, 'user', 'removeParticipant', `${removed.ref}:${removed.sessionId}; origin=${removed.origin ?? 'user'}; role=${removed.role ?? 'target'}`);
      this._markProgress(caseValue);
      this.store.put(caseValue);
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] removeParticipant failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Upgrade a legacy (v0.1) Case to secretary mode while preserving its
   * targets, proposals, currentProposalId, audit and createdAt. User-only.
   * @param {{ caseId: string }} request
   */
  async upgradeCase(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      if (modeOf(caseValue) === 'secretary') return failure('NOT_LEGACY', 'This Case is already in secretary mode');
      this._expireIfNeeded(caseValue);
      const legacyStatus = caseValue.status;
      if (!['active', 'awaiting_user', 'expired'].includes(legacyStatus)) {
        return failure('CASE_FINAL', `Case is ${legacyStatus} and cannot be upgraded`);
      }
      const other = this.store.list().find((item) => item.id !== caseValue.id
        && item.superagentSessionId === caseValue.superagentSessionId
        && isOpenStatus(item.status));
      if (other !== undefined) return failure('CASE_ACTIVE', `This Session already has another open Case: ${other.id}`);
      if (await this.io.presetOf(caseValue.superagentSessionId) !== 'superagent') {
        return failure('NOT_SUPERAGENT', 'Only a Session using the Superagent mode can own a Case');
      }
      const summaries = await this.io.listSummaries();
      const byId = new Map(summaries.map((item) => [item.sessionId, item]));
      const archived = this.io.archivedIds();
      const { index } = this.io.workspaceIndex();
      const selfSummary = byId.get(caseValue.superagentSessionId);
      if (selfSummary === undefined) return failure('AGENT_UNAVAILABLE', 'Superagent Session not found');
      const selfDescribed = this.io.describeSummary(selfSummary, { archived, index });
      const superagentCwd = typeof selfDescribed.cwd === 'string' ? selfDescribed.cwd : '';
      const now = Date.now();
      const targets = caseValue.targets.map((target) => {
        const summary = byId.get(target.sessionId);
        const described = summary === undefined ? undefined : this.io.describeSummary(summary, { archived, index });
        return {
          ...target,
          title: described?.title ?? target.title,
          cwd: described?.cwd ?? target.cwd ?? '',
          origin: target.origin ?? 'user',
          role: target.role ?? 'target',
          ownership: target.ownership ?? 'user',
          addedAt: Number.isFinite(target.addedAt) ? target.addedAt : (caseValue.createdAt ?? now),
          seenSeq: Number.isFinite(target.seenSeq) ? target.seenSeq : 0,
          sent: target.sent ?? 0,
          awaitAfterSeq: target.awaitAfterSeq ?? null,
        };
      });
      const workerWorkspace = this._deriveWorkerWorkspace({ superagentCwd, targets });
      if (workerWorkspace === null) {
        return failure('WORKER_WORKSPACE_REQUIRED', 'No existing workspace matches the Superagent/target cwd; cannot enable worker creation for the upgraded Case');
      }
      const original = clone(caseValue);
      const policy = {
        allowCreateSessions: true,
        workerPreset: WORKER_PRESET,
        workerPermission: 'workspace-write',
        workerWorkspaceId: workerWorkspace.workspaceId,
        workerCwd: workerWorkspace.workerCwd,
        workerWorkspaceTitle: workerWorkspace.workerWorkspaceTitle,
        maxWorkers: MAX_WORKERS,
        maxGoalRounds: MAX_GOAL_ROUNDS_DEFAULT,
        maxTargets: MAX_TARGETS,
      };
      Object.assign(caseValue, {
        caseVersion: 2,
        mode: 'secretary',
        status: 'active',
        pausedReason: null,
        expiresAt: null,
        budget: null,
        pending: null,
        acceptanceCriteria: [],
        plan: '',
        planUpdatedAt: 0,
        progress: [],
        policy,
        workerSeq: 0,
        workersCreated: 0,
        goal: null,
        progressGoalRound: 0,
        lastProgressAt: now,
        startupAttempts: 0,
        lastStartupAt: 0,
        revision: 0,
        revisions: [],
        feedback: [],
        userAnswers: [],
        reports: Array.isArray(caseValue.reports) ? caseValue.reports : [],
        reportSeq: Number.isFinite(caseValue.reportSeq) ? caseValue.reportSeq : 0,
        superagentCwd,
        workerCwd: workerWorkspace.workerCwd,
        workerWorkspaceId: workerWorkspace.workspaceId,
        targets,
        usage: {
          rounds: caseValue.usage?.rounds ?? 0,
          messagesSent: caseValue.usage?.messagesSent ?? 0,
          perTarget: Object.fromEntries(targets.map((target) => [target.ref, caseValue.usage?.perTarget?.[target.ref] ?? 0])),
          workersCreated: 0,
        },
        updatedAt: now,
      });
      this._audit(caseValue, 'user', 'upgradeCase', `from=${legacyStatus}; targets=${targets.map((target) => target.ref).join(',')}; workspace=${workerWorkspace.workspaceId}; preservedProposals=${caseValue.proposals?.length ?? 0}; preservedAudit=${original.audit?.length ?? 0}`);
      this.store.put(caseValue);
      const goalResult = await this._createInitialGoal(caseValue);
      if (!goalResult.ok) {
        this.store.put(original);
        this._auditLedger(caseValue, 'system', 'upgrade-rollback', `${goalResult.error}: ${goalResult.message ?? ''}`);
        return failure(goalResult.error, goalResult.message ?? 'Could not start autonomous continuation');
      }
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue, { summaries, archived, index }) };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] upgradeCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Owner-only fallback to create an SA worker Session for a secretary Case.
   * Bypasses `allowCreateSessions` (the owner is explicit) but otherwise uses
   * the same spawn pipeline (workspace/preset/permission pin/rename/followup).
   * @param {{ caseId: string, title: string, task: string }} request
   */
  async createWorker(request) {
    try {
      const caseId = request?.caseId;
      if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
      const caseValue = this.store.get(caseId);
      if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
      this._expireIfNeeded(caseValue);
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'Worker creation requires a secretary-mode Case');
      if (isTerminalStatus(caseValue.status)) return failure('CASE_FINAL', `Case is ${caseValue.status}`);
      if (caseValue.status !== 'active') return failure('CASE_NOT_ACTIVE', `Workers can only be created while the Case is active (status: ${caseValue.status})`);
      const spawned = await this._spawnWorker(caseValue, {
        titleInput: request?.title,
        taskInput: request?.task,
        actor: 'user',
        bypassAllowCreate: true,
      });
      if (!spawned.ok) return spawned;
      return { ok: true, worker: spawned.worker, case: spawned.case };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] createWorker failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  // ── Model tools (caller = exec.agent) ──────────────────────────────────

  /**
   * SA-initiated request to start a Case. The proposal is persisted and shown
   * to the user in an in-session approval modal; this tool call blocks until
   * the user approves, rejects, annotates, or the turn is aborted. Approval
   * creates the Case through the same createCase path as a panel-created Case.
   */
  async toolRequestCase(caller, args, signal) {
    try {
      const prepared = await this._prepareCaseRequest(caller, args);
      if (prepared.error) return prepared.error;
      const now = Date.now();
      const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const requestId = `CR-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
      const record = {
        id: requestId,
        superagentSessionId: caller.id,
        sessionTitle: prepared.sessionTitle,
        status: 'pending',
        createdAt: now,
        payload: prepared.payload,
        preview: prepared.preview,
      };
      this.requests.put(record);
      try {
        this.store.appendAudit({
          ts: now,
          requestId,
          actor: 'superagent',
          action: 'case-request',
          details: `session=${caller.id}; targets=${prepared.payload.targetSessionIds.join(',') || 'none'}; allowCreate=${prepared.payload.allowCreateSessions}; maxGoalRounds=${prepared.payload.maxGoalRounds}`,
        });
      } catch { /* audit best effort */ }
      return await new Promise((resolve) => {
        let finished = false;
        const finish = (value) => {
          if (finished) return;
          finished = true;
          try { signal?.removeEventListener?.('abort', onAbort); } catch { /* noop */ }
          resolve(value);
        };
        const onAbort = () => {
          if (finished) return;
          this._caseRequestWaiters.delete(requestId);
          const current = this.requests.get(requestId);
          if (current?.status === 'pending') {
            this.requests.remove(requestId);
            try {
              this.store.appendAudit({ ts: Date.now(), requestId, actor: 'system', action: 'case-request-cancelled', details: 'turn aborted before the user decided' });
            } catch { /* audit best effort */ }
          }
          finish(failure('CASE_REQUEST_ABORTED', 'The Case request was cancelled before the user decided'));
        };
        this._caseRequestWaiters.set(requestId, {
          resolve: finish,
          cleanup: () => { try { signal?.removeEventListener?.('abort', onAbort); } catch { /* noop */ } },
        });
        try { signal?.addEventListener?.('abort', onAbort, { once: true }); } catch { /* noop */ }
        if (signal?.aborted === true) onAbort();
      });
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] toolRequestCase failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Inspect, edit, or resume the Case's DSH native goal.
   *
   * `edit` may replace the execution goal's objective and/or round ceiling
   * within the user-granted Case objective/constraints; it never changes the
   * Case objective or acceptance checklist. `resume` re-arms a paused/disarmed/
   * blocked goal, continues a paused Case (except session-deleted), or clears a
   * system stall/interruption. It never overrides pending delivery, escalation
   * or agreement decisions, and it never grants user acceptance.
   */
  async toolGoal(caller, args) {
    try {
      const found = this._caseForCaller(caller, { allowTerminal: true, allowAwaiting: true, allowPaused: true });
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_goal is only available for secretary-mode Cases');
      const action = args?.action;
      if (!['get', 'edit', 'resume'].includes(action)) {
        return failure('INVALID_ARGS', 'action must be get, edit, or resume');
      }
      let reason = '';
      if (args?.reason !== undefined && args?.reason !== null) {
        if (typeof args.reason !== 'string') return failure('INVALID_ARGS', 'reason must be a string');
        reason = args.reason.trim();
        if (reason.length > ESCALATION_REASON_MAX_CHARS) return failure('INVALID_ARGS', `reason must be at most ${ESCALATION_REASON_MAX_CHARS} characters`);
      }
      const agent = await this._agentForCase(caseValue);
      if (agent === undefined) return failure('AGENT_UNAVAILABLE', 'Could not resolve the Superagent Session agent');
      const goals = this._goals();
      if (goals === undefined || goals === null || typeof goals.get !== 'function') {
        return failure('AUTONOMY_UNAVAILABLE', 'The DSH goals service is not available');
      }
      this._syncGoalSnapshot(caseValue, agent);
      if (action === 'get') {
        return {
          ok: true,
          action: 'get',
          caseId: caseValue.id,
          caseStatus: caseValue.status,
          pausedReason: caseValue.pausedReason ?? null,
          pendingKind: caseValue.pending?.kind ?? null,
          goal: caseValue.goal ?? null,
        };
      }
      if (isTerminalStatus(caseValue.status)) {
        return failure('CASE_FINAL', `Case is ${caseValue.status}; its goal cannot be edited or resumed`);
      }
      if (action === 'edit') {
        if (caseValue.status === 'awaiting_user') {
          return failure('AWAITING_USER', 'The Case is waiting for a user decision; resolve it before editing the goal');
        }
        const hasObjective = args?.objective !== undefined && args?.objective !== null;
        const hasRounds = args?.max_goal_rounds !== undefined && args?.max_goal_rounds !== null;
        if (!hasObjective && !hasRounds) return failure('INVALID_ARGS', 'edit requires objective and/or max_goal_rounds');
        let objectiveText;
        if (hasObjective) {
          if (typeof args.objective !== 'string') return failure('INVALID_ARGS', 'objective must be a string');
          const trimmed = args.objective.trim();
          if (trimmed === '') return failure('INVALID_ARGS', 'objective must be non-empty');
          if (trimmed.length > OBJECTIVE_MAX_CHARS) return failure('INVALID_ARGS', `objective must be at most ${OBJECTIVE_MAX_CHARS} characters`);
          objectiveText = goalObjectiveFor({ ...caseValue, objective: trimmed });
        }
        let nextMax;
        if (hasRounds) {
          if (typeof args.max_goal_rounds !== 'number' || !Number.isFinite(args.max_goal_rounds)) {
            return failure('INVALID_ARGS', 'max_goal_rounds must be a number');
          }
          nextMax = clampGoalRounds(args.max_goal_rounds);
          if (nextMax <= (caseValue.goal?.roundsStarted ?? 0)) {
            return failure('INVALID_ARGS', `max_goal_rounds must be greater than rounds already started (${caseValue.goal?.roundsStarted ?? 0})`);
          }
        }
        const original = clone(caseValue);
        let edited;
        try {
          edited = this._withGoalEventsSuppressed(() => {
            const current = goals.get(agent);
            if (current === undefined || current === null) {
              const error = new Error('No current goal exists for this Case');
              error.code = 'GOAL_NOT_FOUND';
              throw error;
            }
            return goals.edit(agent, { id: current.id, revision: current.revision }, {
              ...(objectiveText === undefined ? {} : { objective: objectiveText }),
              ...(nextMax === undefined ? {} : { maxGoalRounds: nextMax }),
            });
          });
        } catch (error) {
          this.store.put(original);
          const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'GOAL_EDIT_FAILED';
          return failure(code, `Could not edit the goal: ${error?.message ?? String(error)}`);
        }
        if (objectiveText !== undefined) caseValue.goalObjective = objectiveText;
        if (nextMax !== undefined) caseValue.policy = { ...(caseValue.policy ?? {}), maxGoalRounds: nextMax };
        this._applyGoalSnapshot(caseValue, edited);
        this._markProgress(caseValue);
        this._audit(caseValue, 'superagent', 'goal-edit', `goal=${edited.id}; maxGoalRounds=${edited.maxGoalRounds ?? '?'}; objectiveChars=${(edited.objective ?? '').length}${reason === '' ? '' : `; reason=${truncate(reason, 160)}`}`);
        this.store.put(caseValue);
        return {
          ok: true,
          action: 'edit',
          caseId: caseValue.id,
          caseStatus: caseValue.status,
          goal: caseValue.goal,
          note: 'The Case objective and acceptance criteria are unchanged; only the DSH goal execution text/round ceiling changed.',
        };
      }
      // action === 'resume'
      const pendingKind = caseValue.pending?.kind ?? null;
      if (caseValue.status === 'awaiting_user' && !['stalled', 'interrupted'].includes(pendingKind)) {
        return failure('AWAITING_USER', `The Case is waiting for a user decision (${pendingKind ?? 'none'}); it cannot be resumed by SA. Ask the user to decide it in the panel.`);
      }
      if (caseValue.status === 'paused' && caseValue.pausedReason === 'session-deleted') {
        return failure('NOT_RESUMABLE', 'The Case was paused because a Session was deleted; the user must decide how to continue');
      }
      const original = clone(caseValue);
      const fromStatus = caseValue.status;
      if (caseValue.status !== 'active') {
        caseValue.status = 'active';
        caseValue.pending = null;
        caseValue.pausedReason = null;
        caseValue.startupAttempts = 0;
        caseValue.lastStalledRound = null;
      }
      const resumed = this._resumeOrCreateGoal(caseValue, agent);
      if (!resumed.ok) {
        this.store.put(original);
        return failure(resumed.error, resumed.message ?? 'Could not resume the goal');
      }
      this._markProgress(caseValue);
      this._audit(caseValue, 'superagent', 'goal-resume', `from=${fromStatus}${pendingKind === null ? '' : `:${pendingKind}`}; action=${resumed.action ?? 'none'}; goal=${caseValue.goal?.id ?? 'none'}${reason === '' ? '' : `; reason=${truncate(reason, 160)}`}`);
      this.store.put(caseValue);
      return {
        ok: true,
        action: 'resume',
        caseId: caseValue.id,
        caseStatus: caseValue.status,
        goal: caseValue.goal ?? null,
        resumed: resumed.action ?? 'none',
        note: 'The Case is active and its goal is armed/continued. Continue from superagent_status; do not redo prior verified work.',
      };
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] toolGoal failed: ${String(error?.stack ?? error)}`);
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Return the caller's Case summary for the model. Keeps working after a Case
   * is terminal/paused so the model can report the recorded outcome.
   */
  async toolStatus(caller) {
    try {
      const callerId = caller?.id;
      if (typeof callerId !== 'string' || callerId === '') {
        return failure('TOOL_CONTEXT_UNAVAILABLE', 'superagent_status requires a calling Agent');
      }
      // Before any Case exists, SA still needs to know which Sessions and
      // workspaces it may propose in a Case request. This is discovery only;
      // it grants no access and exposes no conversation content.
      if (this.store.latestForSuperagent(callerId) === undefined) {
        if (await this.io.presetOf(callerId) !== 'superagent') {
          return failure('NO_CASE', 'This Session is not a Superagent Session and has no Case');
        }
        const state = await this._state(callerId);
        const pending = this.requests.pendingFor(callerId);
        const latestRequest = this.requests.latestFor(callerId);
        return {
          ok: true,
          case: null,
          candidates: state.candidates ?? [],
          workspaces: state.workspaces ?? [],
          caseRequest: pending === undefined ? null : this._publicCaseRequest(pending),
          ...(latestRequest !== undefined && latestRequest.status !== 'pending'
            ? { latestCaseRequest: this._publicCaseRequest(latestRequest) }
            : {}),
          hint: 'No Case exists yet. For work that needs tools/files/execution, propose a Case with superagent_request_case; the user approves, rejects or annotates it in an in-session approval modal. A simple tool-free question can be answered directly.',
        };
      }
      const found = this._caseForCaller(caller, { allowTerminal: true, allowAwaiting: true, allowPaused: true });
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      this._syncGoalSnapshot(caseValue);
      const view = await this._viewForCase(caseValue);
      view.audit = view.audit.slice(-10);
      view.latestUserAnswer = view.userAnswers.length > 0 ? view.userAnswers[view.userAnswers.length - 1] : null;
      view.latestFeedback = view.feedback.length > 0 ? view.feedback[view.feedback.length - 1] : null;
      // Proactive participant reports are shown in full (never truncated). A
      // report is marked seen once returned by status, wait or read so later
      // status calls do not repeat a large report.
      const unseenReports = this._takeUnseenReports(caseValue);
      view.reportCount = this._reportsOf(caseValue).length;
      view.reports = unseenReports;
      if (unseenReports.length > 0) this.store.put(caseValue);
      const pendingRequest = this.requests.pendingFor(callerId);
      view.caseRequest = pendingRequest === undefined ? null : this._publicCaseRequest(pendingRequest);
      if (!isOpenStatus(caseValue.status)) {
        const state = await this._state(callerId);
        view.candidates = state.candidates ?? [];
        view.workspaces = state.workspaces ?? [];
      }
      const latestRequest = this.requests.latestFor(callerId);
      if (latestRequest !== undefined && latestRequest.status !== 'pending' && latestRequest.id !== pendingRequest?.id) {
        const decidedAt = latestRequest.decidedAt ?? latestRequest.createdAt ?? 0;
        if (decidedAt >= (caseValue.createdAt ?? 0)) view.latestCaseRequest = this._publicCaseRequest(latestRequest);
      }
      return { ok: true, case: view };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Read full visible messages from one Case participant. Only the message
   * count is bounded; message text is never truncated. Reports that participant
   * sent are included in full as well.
   */
  async toolRead(caller, args) {
    try {
      const found = this._caseForCaller(caller, { allowAwaiting: true, allowPaused: true });
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const target = this._resolveTarget(caseValue, args?.target);
      if (target === undefined) return failure('UNKNOWN_TARGET', 'target must be a ref such as A/B/W1, a Session id, or a target title');
      const current = await this._currentTarget(target);
      if (current.error) return current.error;
      const limit = clampInteger(args?.limit, READ_LIMIT_DEFAULT, 1, READ_LIMIT_MAX);
      const afterSeq = typeof args?.after_seq === 'number' && Number.isFinite(args.after_seq)
        ? Math.trunc(args.after_seq)
        : undefined;
      const read = await this.io.readRecent(target.sessionId, {
        limit,
        ...(afterSeq === undefined ? {} : { afterSeq }),
        superagentSessionId: caseValue.superagentSessionId,
      });
      const maxSeq = read.messages.reduce((max, message) => Math.max(max, Number.isFinite(message.seq) ? message.seq : 0), 0);
      if (maxSeq > (Number.isFinite(target.seenSeq) ? target.seenSeq : 0)) {
        target.seenSeq = maxSeq;
        this._markProgress(caseValue);
      }
      // Reports from this participant are readable in full through the same
      // tool: no polling for a truncated preview and no loss after compaction.
      const targetReports = this._reportsOf(caseValue).filter((report) => report.from?.sessionId === target.sessionId);
      const unseenTargetReports = targetReports.filter((report) => report.seenBySA !== true);
      if (unseenTargetReports.length > 0) {
        const at = Date.now();
        for (const report of unseenTargetReports) {
          report.seenBySA = true;
          report.seenAt = at;
        }
      }
      this._audit(caseValue, 'superagent', 'read', `${target.ref}:${target.sessionId} limit=${limit} messages=${read.messages.length} omitted=${read.omitted} reports=${targetReports.length}`);
      this.store.put(caseValue);
      return {
        ok: true,
        target: { ref: target.ref, sessionId: target.sessionId, title: current.described.title },
        running: current.described.running,
        archived: false,
        messages: read.messages,
        omitted: read.omitted,
        truncated: read.truncated,
        cursor: read.cursor,
        hasMore: read.hasMore === true,
        ...(afterSeq === undefined ? {} : { after_seq: afterSeq }),
        reports: targetReports,
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Proactive report from a managed participant (user-given target or worker)
   * to SA. The full text is stored in the Case and forwarded to SA; it is never
   * truncated. Does not change the Case state, ask the user or grant approval.
   */
  async toolReport(caller, args, signal) {
    try {
      if (caller === null || typeof caller !== 'object' || typeof caller.id !== 'string' || caller.id === '') {
        return failure('TOOL_CONTEXT_UNAVAILABLE', 'superagent_report requires a calling Agent');
      }
      const caseValue = this.store.openForTarget(caller.id);
      if (caseValue === undefined) {
        return failure('NOT_PARTICIPANT', 'This Session is not a participant of an open Superagent Case; no report was sent');
      }
      this._expireIfNeeded(caseValue);
      if (!isOpenStatus(caseValue.status)) {
        return failure('CASE_FINAL', `This Case is ${caseValue.status}; reports are no longer accepted`);
      }
      const target = caseValue.targets.find((entry) => entry.sessionId === caller.id);
      if (target === undefined) return failure('NOT_PARTICIPANT', 'This Session is not a participant of this Case');
      const text = typeof args?.text === 'string' ? args.text.trim() : '';
      if (text === '') return failure('INVALID_ARGS', 'text must be a non-empty report; there is no character limit');
      const kind = args?.kind === undefined || args?.kind === null ? 'result' : args.kind;
      if (!REPORT_KINDS.includes(kind)) {
        return failure('INVALID_ARGS', `kind must be one of ${REPORT_KINDS.join(', ')}`);
      }
      const reports = this._reportsOf(caseValue);
      const sequence = (Number.isFinite(caseValue.reportSeq) ? caseValue.reportSeq : 0) + 1;
      caseValue.reportSeq = sequence;
      const report = {
        id: `R${sequence}`,
        at: Date.now(),
        kind,
        text,
        from: {
          ref: target.ref,
          sessionId: target.sessionId,
          title: target.title ?? target.ref,
          origin: target.origin ?? 'user',
          role: target.role ?? 'target',
        },
        goalRound: Number.isFinite(caseValue.goal?.roundsStarted) ? caseValue.goal.roundsStarted : 0,
        delivered: false,
        delivery: 'pending',
        seenBySA: false,
        seenAt: null,
      };
      reports.push(report);
      this._markProgress(caseValue);
      this._audit(caseValue, 'participant', 'report', `${target.ref}:${target.sessionId}; id=${report.id}; kind=${kind}; chars=${text.length}`);
      this.store.put(caseValue);
      let notify = { delivered: false, reason: 'not_attempted' };
      try {
        notify = await this._notifySuperagentReport(caseValue, report);
      } catch (error) {
        report.delivery = 'notify_failed';
        this._audit(caseValue, 'system', 'report-notify-failed', `${report.id}: ${String(error?.message ?? error)}`);
      }
      this.store.put(caseValue);
      // An SA wait racing this Case wakes immediately and receives the report
      // in full, even while the reporter keeps working.
      this._resolveReportWaiters(caseValue.id, report);
      return {
        ok: true,
        report: {
          id: report.id,
          kind: report.kind,
          chars: text.length,
          delivered: report.delivered === true,
          delivery: report.delivery,
        },
        message: 'Report stored and forwarded to Superagent in full. Continue your work; use kind=progress/blocker for updates and kind=result for the final report.',
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Send a coordination message to one or more Case participants. */
  async toolSend(caller, args, signal) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const mode = modeOf(caseValue);
      const resolved = this._resolveTargets(caseValue, args?.targets);
      if (resolved.error) return resolved;
      const message = typeof args?.message === 'string' ? args.message.trim() : '';
      if (message === '') return failure('INVALID_ARGS', 'message must be non-empty');
      const maxChars = mode === 'secretary'
        ? SECRETARY_MESSAGE_MAX_CHARS
        : (caseValue.budget?.messageMaxChars ?? DEFAULT_BUDGET.messageMaxChars);
      if (message.length > maxChars) {
        return failure('MESSAGE_TOO_LONG', `message must be at most ${maxChars} characters`);
      }
      if (mode === 'negotiation') {
        const budgetError = this._checkMessageBudget(caseValue, resolved.targets);
        if (budgetError) return budgetError;
      }
      const waitMs = clampInteger(args?.wait_ms, 0, 0, SEND_WAIT_MAX_MS);
      const round = Math.max(1, caseValue.usage?.rounds ?? 0);
      const sent = await this._sendTargets(caseValue, resolved.targets, message, { round });
      if (!sent.ok) {
        // A failed multi-target send may still have delivered/budgeted earlier
        // targets; persist the partial state and audit line before reporting.
        this.store.put(caseValue);
        return sent;
      }
      this._audit(caseValue, 'superagent', 'send', `targets=${sent.sent.map((item) => item.ref).join(',')}; chars=${message.length}`);
      this.store.put(caseValue);
      if (waitMs > 0) {
        const waited = await this._waitForTargets(caseValue, resolved.targets, waitMs, signal);
        this.store.put(caseValue);
        return { ok: true, sent: sent.sent, ...waited };
      }
      return { ok: true, sent: sent.sent };
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) return failure('ABORTED', 'The wait was cancelled');
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Wait for participant replies after the last send/proposal. Does not cancel targets. */
  async toolWait(caller, args, signal) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const mode = modeOf(caseValue);
      const resolved = this._resolveTargets(caseValue, args?.targets);
      if (resolved.error) return resolved;
      const timeoutMs = mode === 'secretary'
        ? clampInteger(args?.timeout_ms, WAIT_DEFAULT_MS, WAIT_MIN_MS, WAIT_MAX_MS)
        : clampInteger(args?.timeout_ms, LEGACY_WAIT_DEFAULT_MS, WAIT_MIN_MS, LEGACY_WAIT_MAX_MS);
      const waited = await this._waitForTargets(caseValue, resolved.targets, timeoutMs, signal);
      this._audit(caseValue, 'superagent', 'wait', `${resolved.targets.map((target) => target.ref).join(',')}; timeoutMs=${timeoutMs}; pending=${waited.pending?.length ?? 0}; inputRequired=${waited.inputRequired?.length ?? 0}${waited.pausedForUser === true ? '; pausedForUser=true' : ''}`);
      this.store.put(caseValue);
      return { ok: true, ...waited };
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) return failure('ABORTED', 'The wait was cancelled');
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Create a numbered proposal and send it to every Case participant. */
  async toolPropose(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const mode = modeOf(caseValue);
      const text = typeof args?.text === 'string' ? args.text.trim() : '';
      if (text === '') return failure('INVALID_ARGS', 'text must be a concrete proposal');
      const conditions = typeof args?.conditions === 'string' ? args.conditions.trim() : '';
      const maxChars = mode === 'secretary'
        ? SECRETARY_MESSAGE_MAX_CHARS
        : (caseValue.budget?.messageMaxChars ?? DEFAULT_BUDGET.messageMaxChars);
      if (text.length + conditions.length > maxChars) {
        return failure('MESSAGE_TOO_LONG', `proposal plus conditions must be at most ${maxChars} characters`);
      }
      const round = (caseValue.usage?.rounds ?? 0) + 1;
      if (mode === 'negotiation' && round > (caseValue.budget?.maxRounds ?? 3)) {
        return failure('ROUND_BUDGET', `Round budget exhausted (${caseValue.budget?.maxRounds ?? 3}); finalize no_consensus or ask the user`);
      }
      const targets = caseValue.targets;
      if (mode === 'negotiation') {
        const budgetError = this._checkMessageBudget(caseValue, targets);
        if (budgetError) return budgetError;
      }
      const proposalId = `P-${round}`;
      const hash = proposalHash({ caseId: caseValue.id, round, text, conditions });
      const proposal = {
        id: proposalId,
        round,
        text,
        conditions,
        hash,
        createdAt: Date.now(),
        status: 'open',
        sentTo: targets.map((target) => target.ref),
        responses: {},
      };
      for (const previous of caseValue.proposals ?? []) {
        if (previous.status === 'open') previous.status = 'superseded';
      }
      caseValue.proposals = caseValue.proposals ?? [];
      caseValue.usage = caseValue.usage ?? { rounds: 0, messagesSent: 0, perTarget: {} };
      caseValue.usage.rounds = round;
      caseValue.proposals.push(proposal);
      caseValue.currentProposalId = proposalId;
      const sent = await this._sendTargets(caseValue, targets, text, {
        round,
        proposalId,
        conditions,
      });
      if (!sent.ok) {
        proposal.status = 'rejected';
        this._audit(caseValue, 'superagent', 'propose-failed', `${proposalId}: ${sent.message ?? sent.error}`);
        this.store.put(caseValue);
        return sent;
      }
      this._audit(caseValue, 'superagent', 'propose', `${proposalId} round=${round} hash=${hash.slice(0, 12)} targets=${targets.map((target) => target.ref).join(',')}`);
      this.store.put(caseValue);
      return {
        ok: true,
        proposalId,
        round,
        hash,
        sentTo: targets.map((target) => target.ref),
        sent: sent.sent,
        note: mode === 'secretary'
          ? 'Wait for replies, then record any explicit acceptance with superagent_record. In secretary mode a proposal is optional; delivery no longer requires every target to ACCEPT.'
          : 'Wait for replies, then record each response with superagent_record. Only explicit acceptance counts.',
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Record one participant's explicit response to the current proposal, bound to reply evidence. */
  async toolRecord(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const proposalId = typeof args?.proposal_id === 'string' ? args.proposal_id.trim() : '';
      const proposal = (caseValue.proposals ?? []).find((item) => item.id === proposalId);
      if (proposal === undefined) return failure('PROPOSAL_NOT_FOUND', 'proposal_id does not exist');
      if (proposal.status === 'superseded') return failure('PROPOSAL_CLOSED', 'This proposal was superseded; record against the current proposal');
      const target = this._resolveTarget(caseValue, args?.target);
      if (target === undefined) return failure('UNKNOWN_TARGET', 'target must be a ref such as A/B/W1, a Session id, or a target title');
      if (proposal.responses[target.ref] !== undefined) {
        return failure('ALREADY_RECORDED', `${target.ref} already has a recorded response; do not overwrite it`);
      }
      if (proposal.status === 'accepted') return failure('PROPOSAL_CLOSED', 'This proposal is already accepted');
      const response = args?.response;
      if (response !== 'accept' && response !== 'reject' && response !== 'counter') {
        return failure('INVALID_ARGS', 'response must be accept, reject, or counter');
      }
      const reversed = await this._assistantRepliesAfter(caseValue, target);
      if (reversed.error) return reversed.error;
      const replies = reversed.messages;
      if (replies.length === 0) {
        return failure('NO_REPLY_YET', `No assistant reply from ${target.ref} after the proposal was sent; call superagent_wait and try again`);
      }
      const combined = replies.map((message) => message.text).join('\n');
      const suppliedEvidence = typeof args?.evidence === 'string' ? args.evidence.trim() : '';
      let evidence;
      if (suppliedEvidence !== '') {
        if (!normalizeEvidence(combined).includes(normalizeEvidence(suppliedEvidence))) {
          return failure('EVIDENCE_NOT_FOUND', 'evidence does not appear in the target reply; quote it accurately');
        }
        if (!replySupportsResponse(suppliedEvidence, proposal.id, response)) {
          return failure('EVIDENCE_REQUIRED', `The quoted evidence does not state ${response}; quote the target's explicit ${response} wording`);
        }
        evidence = truncate(suppliedEvidence, 800);
      } else {
        const latest = replies[replies.length - 1];
        if (!replySupportsResponse(latest.text, proposal.id, response)) {
          return failure('EVIDENCE_REQUIRED', `The reply does not clearly state ${response} or reference ${proposal.id}; quote evidence explicitly`);
        }
        evidence = truncate(latest.text, 800);
      }
      const reason = typeof args?.reason === 'string' ? truncate(args.reason.trim(), 800) : '';
      const reply = replies[replies.length - 1];
      proposal.responses[target.ref] = {
        response,
        reason,
        evidence,
        replySeq: reply.seq,
        at: Date.now(),
      };
      const allAccepted = caseValue.targets.every((item) => proposal.responses[item.ref]?.response === 'accept');
      if (allAccepted) proposal.status = 'accepted';
      this._markProgress(caseValue);
      this._audit(caseValue, 'target', `record:${response}`, `${target.ref}:${target.sessionId} proposal=${proposal.id} evidence=${truncate(evidence, 120)}`);
      this.store.put(caseValue);
      return {
        ok: true,
        proposalId: proposal.id,
        target: target.ref,
        response,
        allAccepted,
        proposal: publicProposal(proposal),
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Freeze an accepted proposal (or a no-consensus report) and ask the user. */
  async toolFinalize(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      const mode = modeOf(caseValue);
      const outcome = args?.outcome === undefined ? 'agreement' : args.outcome;
      if (outcome !== 'agreement' && outcome !== 'no_consensus') {
        return failure('INVALID_ARGS', 'outcome must be agreement or no_consensus');
      }
      if (outcome === 'agreement') {
        const proposalId = typeof args?.proposal_id === 'string' ? args.proposal_id.trim() : '';
        const proposal = (caseValue.proposals ?? []).find((item) => item.id === proposalId);
        if (proposal === undefined) return failure('PROPOSAL_NOT_FOUND', 'proposal_id does not exist');
        if (proposal.status !== 'accepted') {
          return failure('NOT_ACCEPTED', 'Every participant must explicitly accept the current proposal before agreement can be finalized');
        }
        const acceptedBy = caseValue.targets.map((target) => target.ref);
        const hash = agreementHash({
          caseId: caseValue.id,
          proposalId: proposal.id,
          text: proposal.text,
          conditions: proposal.conditions,
          acceptedBy,
        });
        caseValue.agreement = {
          kind: 'agreement',
          proposalId: proposal.id,
          hash,
          text: proposal.text,
          conditions: proposal.conditions,
          acceptedBy,
          responses: clone(proposal.responses),
          createdAt: Date.now(),
          userDecision: null,
        };
        caseValue.pending = {
          kind: 'agreement',
          proposalId: proposal.id,
          hash,
          summary: proposal.text,
        };
      } else {
        const summary = typeof args?.summary === 'string' ? args.summary.trim() : '';
        if (summary === '') return failure('INVALID_ARGS', 'summary is required for no_consensus');
        const hash = noConsensusHash({ caseId: caseValue.id, summary });
        caseValue.agreement = {
          kind: 'no_consensus',
          proposalId: caseValue.currentProposalId ?? null,
          hash,
          text: summary,
          conditions: '',
          acceptedBy: [],
          responses: {},
          createdAt: Date.now(),
          userDecision: null,
        };
        caseValue.pending = { kind: 'no_consensus', proposalId: caseValue.currentProposalId ?? null, hash, summary };
      }
      caseValue.status = 'awaiting_user';
      caseValue.pausedReason = null;
      this._audit(caseValue, 'superagent', 'finalize', `${outcome}; hash=${caseValue.pending.hash.slice(0, 12)}; mode=${mode}`);
      this.store.put(caseValue);
      if (mode === 'secretary') {
        const agent = await this._agentForCase(caseValue);
        if (agent !== undefined) {
          const paused = this._pauseGoalSync(caseValue, agent);
          this._audit(caseValue, 'system', 'goal-pause', `finalize; action=${paused.action ?? 'failed'}`);
          this.store.put(caseValue);
        }
      }
      return {
        ok: true,
        status: caseValue.status,
        pending: clone(caseValue.pending),
        agreement: clone(caseValue.agreement),
        note: 'Waiting for the user to decide in the Superagent panel. Do not claim the agreement is confirmed yet.',
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /**
   * Update the Case plan, supersede SA-drafted acceptance criteria (only when
   * the user did not fix them), and/or append a progress note.
   */
  async toolPlan(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_plan is only available for secretary-mode Cases');
      let nextPlan = caseValue.plan ?? '';
      let planChanged = false;
      if (args?.plan !== undefined && args?.plan !== null) {
        if (typeof args.plan !== 'string') return failure('INVALID_ARGS', 'plan must be a string');
        const text = args.plan.trim();
        if (text.length > PLAN_MAX_CHARS) return failure('INVALID_ARGS', `plan must be at most ${PLAN_MAX_CHARS} characters`);
        if (text !== nextPlan) {
          nextPlan = text;
          planChanged = true;
        }
      }
      let nextCriteria;
      if (args?.criteria !== undefined && args?.criteria !== null) {
        const existingUser = (caseValue.acceptanceCriteria ?? []).filter((item) => item.source === 'user');
        if (existingUser.length > 0) {
          return failure('CRITERIA_LOCKED', 'The user already fixed the acceptance criteria; you cannot replace them');
        }
        if (!Array.isArray(args.criteria) || args.criteria.length < 1 || args.criteria.length > MAX_CRITERIA) {
          return failure('INVALID_ARGS', `criteria must be an array of 1-${MAX_CRITERIA} strings`);
        }
        const texts = [];
        for (const item of args.criteria) {
          if (typeof item !== 'string') return failure('INVALID_ARGS', 'each criterion must be a string');
          const text = item.trim();
          if (text.length === 0 || text.length > MAX_CRITERIA_CHARS) {
            return failure('INVALID_ARGS', `each criterion must be 1-${MAX_CRITERIA_CHARS} characters`);
          }
          texts.push(text);
        }
        nextCriteria = texts.map((text, position) => ({ id: `AC${position + 1}`, text, source: 'sa' }));
      }
      let note = '';
      if (args?.note !== undefined && args?.note !== null) {
        if (typeof args.note !== 'string') return failure('INVALID_ARGS', 'note must be a string');
        note = args.note.trim();
      if (note.length > NOTE_MAX_CHARS) return failure('INVALID_ARGS', `note must be at most ${NOTE_MAX_CHARS} characters`);
      }
      let noteKind = 'note';
      if (args?.kind !== undefined && args?.kind !== null && args?.kind !== '') {
        if (!['note', 'milestone', 'blocker'].includes(args.kind)) {
          return failure('INVALID_ARGS', 'kind must be note, milestone, or blocker');
        }
        noteKind = args.kind;
      }
      const changed = planChanged || nextCriteria !== undefined || note !== '';
      if (planChanged) {
        caseValue.plan = nextPlan;
        caseValue.planUpdatedAt = Date.now();
      }
      if (nextCriteria !== undefined) caseValue.acceptanceCriteria = nextCriteria;
      if (note !== '') this._appendProgress(caseValue, noteKind, note);
      if (changed) {
        this._markProgress(caseValue);
        this._audit(caseValue, 'superagent', 'plan', `planChars=${(caseValue.plan ?? '').length}; criteria=${(caseValue.acceptanceCriteria ?? []).length}; note=${truncate(note, 80)}${note === '' ? '' : `; kind=${noteKind}`}`);
        this.store.put(caseValue);
      }
      return { ok: true, plan: caseValue.plan ?? '', acceptanceCriteria: clone(caseValue.acceptanceCriteria ?? []) };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Create and start one SA worker Session for the caller's Case. */
  async toolSpawn(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_spawn is only available for secretary-mode Cases');
      if (caseValue.policy?.allowCreateSessions !== true) {
        return failure('WORKER_CREATION_DISABLED', 'The user disabled SA-created worker Sessions for this Case; escalate instead');
      }
      const spawned = await this._spawnWorker(caseValue, {
        titleInput: args?.title,
        taskInput: args?.task,
        actor: 'superagent',
        bypassAllowCreate: false,
      });
      if (!spawned.ok) return spawned;
      return { ok: true, worker: spawned.worker, case: spawned.case };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Rename/stop/archive an SA-created worker. User-given Sessions are never manageable. */
  async toolManage(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_manage is only available for secretary-mode Cases');
      return await this._manageWorker(caseValue, {
        targetRef: args?.target,
        action: args?.action,
        titleInput: args?.title,
        actor: 'superagent',
      });
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Submit a delivery revision for user acceptance. */
  async toolDeliver(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_deliver is only available for secretary-mode Cases');
      const reject = (code, message, extra = {}) => {
        this._auditLedger(caseValue, 'superagent', 'deliver-rejected', `${code}: ${message}`);
        return failure(code, message, extra);
      };
      const summary = typeof args?.summary === 'string' ? args.summary.trim() : '';
      if (summary === '' || summary.length > SUMMARY_MAX_CHARS) {
        return reject('INVALID_ARGS', `summary is required (1-${SUMMARY_MAX_CHARS} characters)`);
      }
      const selfAssessment = typeof args?.self_assessment === 'string' ? args.self_assessment.trim() : '';
      if (selfAssessment === '' || selfAssessment.length > SELF_ASSESSMENT_MAX_CHARS) {
        return reject('INVALID_ARGS', `self_assessment is required (1-${SELF_ASSESSMENT_MAX_CHARS} characters)`);
      }
      if (args?.partial !== undefined && typeof args.partial !== 'boolean') {
        return reject('INVALID_ARGS', 'partial must be a boolean');
      }
      const unresolved = [];
      if (args?.unresolved !== undefined && args?.unresolved !== null) {
        if (!Array.isArray(args.unresolved)) return reject('INVALID_ARGS', 'unresolved must be an array of strings');
        if (args.unresolved.length > MAX_DELIVER_ITEMS) return reject('INVALID_ARGS', `unresolved must have at most ${MAX_DELIVER_ITEMS} items`);
        for (const entry of args.unresolved) {
          if (typeof entry !== 'string') return reject('INVALID_ARGS', 'unresolved items must be strings');
          const text = entry.trim();
          if (text === '' || text.length > DELIVER_ITEM_MAX_CHARS) return reject('INVALID_ARGS', `unresolved items must be 1-${DELIVER_ITEM_MAX_CHARS} characters`);
          unresolved.push(text);
        }
      }
      const artifactResult = this._validateArtifacts(caseValue, args?.artifacts);
      if (artifactResult.error !== undefined) return reject(artifactResult.error.error, artifactResult.error.message);
      const cache = new Map();
      const criteriaResult = await this._validateDeliverCriteria(caseValue, args?.criteria, cache);
      if (criteriaResult.error !== undefined) return reject(criteriaResult.error.error, criteriaResult.error.message);
      const { criteria, nextAcceptanceCriteria } = criteriaResult;
      const partial = args?.partial === true;
      const anyNonMet = criteria.some((item) => item.status !== 'met');
      if (anyNonMet && !partial) {
        return reject('INCOMPLETE_DELIVERY', 'Some criteria are not met; set partial=true and list the unresolved items');
      }
      if (partial && unresolved.length === 0) {
        return reject('UNRESOLVED_REQUIRED', 'partial=true requires at least one unresolved item');
      }
      if (anyNonMet && unresolved.length === 0) {
        return reject('UNRESOLVED_REQUIRED', 'Unmet or partial criteria must be listed in unresolved');
      }
      const at = Date.now();
      const revision = (caseValue.revision ?? 0) + 1;
      const artifacts = artifactResult.artifacts;
      const hash = deliveryHash({ caseId: caseValue.id, revision, summary, criteria, artifacts, unresolved, selfAssessment, partial });
      if (nextAcceptanceCriteria !== undefined) caseValue.acceptanceCriteria = nextAcceptanceCriteria;
      caseValue.revision = revision;
      caseValue.revisions = [
        ...(caseValue.revisions ?? []),
        { revision, at, summary, criteria, artifacts, unresolved, selfAssessment, partial, hash, userDecision: null },
      ];
      caseValue.status = 'awaiting_user';
      caseValue.pausedReason = null;
      caseValue.pending = { kind: 'delivery', hash, revision, summary };
      this._markProgress(caseValue);
      this._audit(caseValue, 'superagent', 'deliver', `revision=${revision}; hash=${hash.slice(0, 12)}; partial=${partial}; unresolved=${unresolved.length}; criteria=${criteria.length}`);
      this.store.put(caseValue);
      const agent = await this._agentForCase(caseValue);
      if (agent !== undefined) {
        const paused = this._pauseGoalSync(caseValue, agent);
        this._audit(caseValue, 'system', 'goal-pause', `deliver; action=${paused.action ?? 'failed'}`);
        this.store.put(caseValue);
      }
      return {
        ok: true,
        delivery: { revision, hash, summary, criteria, artifacts, unresolved, selfAssessment, partial },
        pending: clone(caseValue.pending),
        status: caseValue.status,
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  /** Ask the user a structured question and pause the Case until they answer. */
  async toolEscalate(caller, args) {
    try {
      const found = this._caseForCaller(caller);
      if (found.error) return found.error;
      const caseValue = found.caseValue;
      if (modeOf(caseValue) !== 'secretary') return failure('NOT_SECRETARY', 'superagent_escalate is only available for secretary-mode Cases');
      const question = typeof args?.question === 'string' ? args.question.trim() : '';
      if (question === '' || question.length > ESCALATION_QUESTION_MAX_CHARS) {
        return failure('INVALID_ARGS', `question is required (1-${ESCALATION_QUESTION_MAX_CHARS} characters)`);
      }
      let reason = '';
      if (args?.reason !== undefined && args?.reason !== null) {
        if (typeof args.reason !== 'string') return failure('INVALID_ARGS', 'reason must be a string');
        reason = args.reason.trim();
        if (reason.length > ESCALATION_REASON_MAX_CHARS) return failure('INVALID_ARGS', `reason must be at most ${ESCALATION_REASON_MAX_CHARS} characters`);
      }
      const options = [];
      if (args?.options !== undefined && args?.options !== null) {
        if (!Array.isArray(args.options) || args.options.length > MAX_ESCALATION_OPTIONS) {
          return failure('INVALID_ARGS', `options must be an array of at most ${MAX_ESCALATION_OPTIONS} strings`);
        }
        for (const entry of args.options) {
          if (typeof entry !== 'string') return failure('INVALID_ARGS', 'each option must be a string');
          const text = entry.trim();
          if (text === '' || text.length > ESCALATION_OPTION_MAX_CHARS) return failure('INVALID_ARGS', `each option must be 1-${ESCALATION_OPTION_MAX_CHARS} characters`);
          options.push(text);
        }
      }
      caseValue.status = 'awaiting_user';
      caseValue.pausedReason = null;
      caseValue.pending = {
        kind: 'escalation',
        question,
        ...(reason === '' ? {} : { reason }),
        ...(options.length === 0 ? {} : { options }),
        summary: truncate(question, 200),
      };
      this._markProgress(caseValue);
      this._audit(caseValue, 'superagent', 'escalate', `question=${truncate(question, 120)}${reason === '' ? '' : `; reason=${truncate(reason, 80)}`}`);
      this.store.put(caseValue);
      const agent = await this._agentForCase(caseValue);
      if (agent !== undefined) {
        const paused = this._pauseGoalSync(caseValue, agent);
        this._audit(caseValue, 'system', 'goal-pause', `escalate; action=${paused.action ?? 'failed'}`);
        this.store.put(caseValue);
      }
      return {
        ok: true,
        status: caseValue.status,
        pending: clone(caseValue.pending),
        note: 'Waiting for the user to answer in the Superagent panel; do not assume an answer or approval.',
      };
    } catch (error) {
      return failure('INTERNAL', String(error?.message ?? error));
    }
  }

  // ── Internal: state / views / lookup ───────────────────────────────────

  /** Build the panel state for one Session. */
  async _state(sessionId) {
    const summaries = await this.io.listSummaries();
    const byId = new Map(summaries.map((item) => [item.sessionId, item]));
    const archived = this.io.archivedIds();
    const { index } = this.io.workspaceIndex();
    const workspaceRows = this.io.workspaces();
    const preset = await this.io.presetOf(sessionId);
    const isSuperagent = preset === 'superagent';
    const selfSummary = byId.get(sessionId);
    const selfDescribed = selfSummary === undefined
      ? { title: 'Superagent', cwd: '', workspace: '', workspaceKey: '' }
      : this.io.describeSummary(selfSummary, { archived, index });
    const selfWorkspace = workspaceRows.find((workspace) => this.io.samePath(workspace.path, selfDescribed.cwd));

    let caseValue;
    let role = null;
    let caseRole = null;
    if (isSuperagent) {
      role = 'superagent';
      caseValue = this.store.latestForSuperagent(sessionId);
      if (caseValue !== undefined) {
        this._expireIfNeeded(caseValue);
        if (this._syncGoalSnapshot(caseValue)) this.store.put(caseValue);
      }
    } else {
      caseValue = this._activeCaseForTarget(sessionId);
      if (caseValue !== undefined) {
        role = 'target';
        const participant = caseValue.targets.find((target) => target.sessionId === sessionId);
        caseRole = participant?.role ?? 'target';
        if (this._syncGoalSnapshot(caseValue)) this.store.put(caseValue);
      }
    }

    const self = {
      sessionId,
      title: selfDescribed.title,
      cwd: selfDescribed.cwd,
      workspace: selfDescribed.workspace,
      workspaceKey: selfDescribed.workspaceKey,
      isSuperagent,
      ...(selfWorkspace === undefined ? {} : { workspaceId: selfWorkspace.id }),
      ...(caseRole === null ? {} : { caseRole }),
    };
    const caseView = caseValue === undefined
      ? null
      : await this._viewForCase(caseValue, { summaries, archived, index });
    const candidates = role === 'superagent'
      ? this._candidates({ self, summaries, archived, index })
      : [];
    const pendingRequest = role === 'superagent' ? this.requests.pendingFor(sessionId) : undefined;
    return {
      ok: true,
      self,
      role,
      caseRole,
      case: caseView,
      caseRequest: pendingRequest === undefined ? null : this._publicCaseRequest(pendingRequest),
      candidates,
      workspaces: workspaceRows,
      now: Date.now(),
    };
  }

  /** Selectable Sessions for a superagent panel; only explicit, ordinary, available targets. */
  _candidates({ self, summaries, archived, index }) {
    const result = [];
    for (const summary of summaries) {
      if (summary.sessionId === self.sessionId) continue;
      const described = this.io.describeSummary(summary, { archived, index });
      if (!described.ordinary || described.archived || described.blank) continue;
      // Never offer a Superagent Session as a target (loop/self-reference safety).
      if (summary?.projections?.values?.agentPreset === 'superagent') continue;
      if (this._activeCaseForTarget(summary.sessionId) !== undefined) continue;
      result.push({
        sessionId: described.sessionId,
        title: described.title,
        cwd: described.cwd,
        workspace: described.workspace,
        updatedAt: described.updatedAt,
        running: described.running,
        archived: false,
        blank: false,
        selectable: true,
        sameWorkspace: self.workspaceKey !== undefined && self.workspaceKey !== ''
          && described.workspaceKey === self.workspaceKey,
        reason: null,
      });
    }
    return result;
  }

  // ── Internal: SA-initiated Case proposals ("request a Case") ───────────
  // A proposal is not a Case and grants nothing. SA prepares it, the user
  // decides in an in-session approval modal (approve/reject/annotate), and
  // only an approval creates a Case with a normal user grant.

  /** Public, serializable view of a Case request for state/status/tool results. */
  _publicCaseRequest(request) {
    if (request === undefined || request === null) return null;
    const preview = request.preview !== null && typeof request.preview === 'object' ? request.preview : {};
    return {
      id: request.id,
      requestId: request.id,
      superagentSessionId: request.superagentSessionId,
      sessionTitle: request.sessionTitle ?? '',
      status: request.status,
      createdAt: request.createdAt,
      ...(Number.isFinite(request.decidedAt) ? { decidedAt: request.decidedAt } : {}),
      ...(typeof request.decision === 'string' ? { decision: request.decision } : {}),
      ...(typeof request.annotation === 'string' && request.annotation !== '' ? { annotation: request.annotation } : {}),
      ...(typeof request.decisionReason === 'string' && request.decisionReason !== '' ? { decisionReason: request.decisionReason } : {}),
      ...preview,
    };
  }

  /**
   * Validate and normalize a proposed Case without creating it. Mirrors the
   * createCase checks closely enough that the approval modal never presents
   * an obviously invalid proposal; createCase revalidates at approval time.
   */
  async _prepareCaseRequest(caller, args) {
    if (caller === null || typeof caller !== 'object' || typeof caller.id !== 'string' || caller.id === '') {
      return { error: failure('TOOL_CONTEXT_UNAVAILABLE', 'superagent_request_case requires a calling Agent') };
    }
    const sessionId = caller.id;
    if (await this.io.presetOf(sessionId) !== 'superagent') {
      return { error: failure('NOT_SUPERAGENT', 'Only a Session using the Superagent mode can request a Case') };
    }
    const existing = this.store.latestForSuperagent(sessionId);
    if (existing !== undefined) {
      this._expireIfNeeded(existing);
      if (isOpenStatus(existing.status)) {
        return { error: failure('CASE_ACTIVE', `This Session already has an open Case ${existing.id}; finish or revoke it before requesting a new one`) };
      }
    }
    const pending = this.requests.pendingFor(sessionId);
    if (pending !== undefined) {
      return { error: failure('CASE_REQUEST_PENDING', `A Case request is already waiting for the user's decision (${pending.id}); do not submit another one`) };
    }

    const objective = typeof args?.objective === 'string' ? args.objective.trim() : '';
    if (objective === '') return { error: failure('NO_OBJECTIVE', 'Write a concrete objective for the proposed Case') };
    if (objective.length > OBJECTIVE_MAX_CHARS) return { error: failure('INVALID_ARGS', `objective must be at most ${OBJECTIVE_MAX_CHARS} characters`) };
    const constraints = typeof args?.constraints === 'string' ? args.constraints.trim() : '';
    if (constraints.length > CONSTRAINTS_MAX_CHARS) return { error: failure('INVALID_ARGS', `constraints must be at most ${CONSTRAINTS_MAX_CHARS} characters`) };

    let reason = '';
    if (args?.reason !== undefined && args?.reason !== null) {
      if (typeof args.reason !== 'string') return { error: failure('INVALID_ARGS', 'reason must be a string') };
      reason = args.reason.trim();
      if (reason.length > ESCALATION_REASON_MAX_CHARS) return { error: failure('INVALID_ARGS', `reason must be at most ${ESCALATION_REASON_MAX_CHARS} characters`) };
    }

    const allowCreateSessions = args?.allowCreateSessions !== false;
    let workerPermission = 'workspace-write';
    if (args?.workerPermission !== undefined && args?.workerPermission !== null && args?.workerPermission !== '') {
      if (!WORKER_PERMISSIONS.includes(args.workerPermission)) {
        return { error: failure('INVALID_ARGS', `workerPermission must be one of ${WORKER_PERMISSIONS.join(', ')}`) };
      }
      workerPermission = args.workerPermission;
    }
    let maxGoalRounds = MAX_GOAL_ROUNDS_DEFAULT;
    if (args?.maxGoalRounds !== undefined && args?.maxGoalRounds !== null) {
      if (typeof args.maxGoalRounds !== 'number' || !Number.isFinite(args.maxGoalRounds)) {
        return { error: failure('INVALID_ARGS', 'maxGoalRounds must be a number') };
      }
      maxGoalRounds = clampGoalRounds(args.maxGoalRounds);
    }

    const criterionTexts = [];
    if (args?.acceptanceCriteria !== undefined && args?.acceptanceCriteria !== null) {
      if (!Array.isArray(args.acceptanceCriteria)) return { error: failure('INVALID_ARGS', 'acceptanceCriteria must be an array of strings') };
      if (args.acceptanceCriteria.length > MAX_CRITERIA) return { error: failure('INVALID_ARGS', `acceptanceCriteria must have at most ${MAX_CRITERIA} items`) };
      for (const item of args.acceptanceCriteria) {
        if (typeof item !== 'string') return { error: failure('INVALID_ARGS', 'each acceptance criterion must be a string') };
        const text = item.trim();
        if (text.length === 0 || text.length > MAX_CRITERIA_CHARS) {
          return { error: failure('INVALID_ARGS', `each acceptance criterion must be 1-${MAX_CRITERIA_CHARS} characters`) };
        }
        criterionTexts.push(text);
      }
    }

    const rawIds = Array.isArray(args?.targetSessionIds) ? args.targetSessionIds : [];
    const targetSessionIds = [...new Set(rawIds.filter((id) => typeof id === 'string' && id !== ''))];
    if (targetSessionIds.length > MAX_TARGETS) return { error: failure('TOO_MANY_TARGETS', `Select at most ${MAX_TARGETS} Sessions`) };
    if (targetSessionIds.length === 0 && !allowCreateSessions) {
      return { error: failure('NO_TARGETS', 'Select at least one Session or allow Superagent to create worker Sessions') };
    }
    if (targetSessionIds.includes(sessionId)) return { error: failure('SELF_TARGET', 'A Session cannot coordinate itself') };

    const summaries = await this.io.listSummaries();
    const byId = new Map(summaries.map((item) => [item.sessionId, item]));
    const archived = this.io.archivedIds();
    const { index } = this.io.workspaceIndex();
    const previews = [];
    const derivedTargets = [];
    for (const targetSessionId of targetSessionIds) {
      const summary = byId.get(targetSessionId);
      if (summary === undefined) return { error: failure('TARGET_NOT_FOUND', `Session not found: ${targetSessionId}`) };
      const described = this.io.describeSummary(summary, { archived, index });
      if (!described.ordinary) return { error: failure('TARGET_NOT_ORDINARY', `Only ordinary root Sessions can participate: ${targetSessionId}`) };
      if (summary?.projections?.values?.agentPreset === 'superagent') {
        return { error: failure('TARGET_SUPERAGENT', `Superagent Sessions cannot participate as targets: ${targetSessionId}`) };
      }
      if (described.archived) return { error: failure('TARGET_ARCHIVED', `Session is archived: ${targetSessionId}`) };
      if (described.blank) return { error: failure('TARGET_BLANK', `Session has no conversation yet: ${targetSessionId}`) };
      const elsewhere = this._activeCaseForTarget(targetSessionId);
      if (elsewhere !== undefined) return { error: failure('TARGET_BUSY', `Session is already participating in Case ${elsewhere.id}: ${targetSessionId}`) };
      previews.push({
        sessionId: described.sessionId,
        title: described.title,
        workspace: described.workspace,
        cwd: described.cwd,
      });
      derivedTargets.push({
        sessionId: described.sessionId,
        title: described.title,
        cwd: described.cwd,
        workspace: described.workspace,
      });
    }

    const selfSummary = byId.get(sessionId);
    const selfDescribed = selfSummary === undefined
      ? { title: 'Superagent', cwd: '' }
      : this.io.describeSummary(selfSummary, { archived, index });
    const superagentCwd = typeof selfDescribed.cwd === 'string' ? selfDescribed.cwd : '';

    let workerWorkspace = null;
    if (allowCreateSessions) {
      const requestedWorkspaceId = typeof args?.workerWorkspaceId === 'string' ? args.workerWorkspaceId.trim() : '';
      if (requestedWorkspaceId !== '') {
        const ws = this.io.workspaceById(requestedWorkspaceId);
        if (ws === undefined) return { error: failure('WORKER_WORKSPACE_NOT_FOUND', `Workspace not found: ${requestedWorkspaceId}`) };
        workerWorkspace = { workspaceId: ws.id, workerCwd: ws.path, workerWorkspaceTitle: ws.title };
      } else {
        workerWorkspace = this._deriveWorkerWorkspace({ superagentCwd, targets: derivedTargets });
        if (workerWorkspace === null) {
          return { error: failure('WORKER_WORKSPACE_REQUIRED', 'Select an existing workspace for SA-created worker Sessions') };
        }
      }
    }

    const payload = {
      objective,
      constraints,
      acceptanceCriteria: criterionTexts,
      targetSessionIds,
      allowCreateSessions,
      workerPermission,
      ...(workerWorkspace === null ? {} : { workerWorkspaceId: workerWorkspace.workspaceId }),
      maxGoalRounds,
    };
    const preview = {
      objective,
      constraints,
      acceptanceCriteria: criterionTexts,
      targets: previews.map((target) => ({ sessionId: target.sessionId, title: target.title, workspace: target.workspace })),
      allowCreateSessions,
      workerPermission,
      workerWorkspaceId: workerWorkspace?.workspaceId ?? null,
      workerWorkspaceTitle: workerWorkspace?.workerWorkspaceTitle ?? null,
      maxGoalRounds,
      reason,
    };
    return { payload, preview, sessionTitle: selfDescribed.title };
  }

  /** Resolve (and remove) the blocked tool call waiting for one decision, if any. */
  _resolveCaseRequestWaiter(requestId, result) {
    const waiter = this._caseRequestWaiters.get(requestId);
    if (waiter === undefined) return false;
    this._caseRequestWaiters.delete(requestId);
    try { waiter.cleanup?.(); } catch { /* listener cleanup is best effort */ }
    try { waiter.resolve(result); } catch { /* promise already settled */ }
    return true;
  }

  /** Cancel pending proposals for a deleted/unavailable SA Session. */
  _cancelCaseRequestsForSession(sessionId, reason) {
    const changed = this.requests.cancelForSession(sessionId, { status: 'cancelled', reason, at: Date.now() });
    for (const request of changed) {
      this._resolveCaseRequestWaiter(request.id, failure('CASE_REQUEST_CANCELLED', `The Case request was cancelled (${reason})`));
      try {
        this.store.appendAudit({ ts: Date.now(), requestId: request.id, actor: 'system', action: 'case-request-cancelled', details: `session=${sessionId}; reason=${reason}` });
      } catch { /* audit best effort */ }
    }
    return changed;
  }

  /**
   * Wake an idle/cold SA Session after a Case-request decision when the
   * original blocking tool call is gone (e.g. Host restarted while the modal
   * was pending). This is a Host-authored notice with a plugin-owned source,
   * never a forged user prompt. Approve also creates an armed goal; the extra
   * wake guarantees SA notices the new Case even if the goal driver defers.
   */
  async _wakeCaseRequestDecision(record, decision, annotation, caseView) {
    const cid = caseView?.id ?? record.caseId ?? '?';
    let text;
    if (decision === 'approve') {
      text = [
        `[from=Host(Superagent) · 非用户本人 · Case 申请已批准]`,
        '',
        `用户已批准你的 Case 申请 ${record.id}，Case ${cid} 已创建并启动 goal。`,
        '请调用 `superagent_status` 查看最新状态后继续推进；不要重复已经完成的准备工作。',
      ].join('\n');
    } else if (decision === 'reject') {
      text = [
        `[from=Host(Superagent) · 非用户本人 · Case 申请被拒绝]`,
        '',
        `用户拒绝了你的 Case 申请 ${record.id}，没有创建 Case。`,
        annotation === '' ? '请询问用户接下来希望怎么做；如果问题不需要工具，可以直接回答。' : `用户的拒绝备注：${annotation}`,
      ].join('\n');
    } else {
      text = [
        `[from=Host(Superagent) · 非用户本人 · Case 申请被批注]`,
        '',
        `用户批注了你的 Case 申请 ${record.id}，没有批准，也没有创建 Case。`,
        `用户的批注：${annotation}`,
        '请按批注修订方案，然后再次调用 `superagent_request_case`；不要假设已经获得授权。',
      ].join('\n');
    }
    const woken = await this.io.wakeWithHostNotice(record.superagentSessionId, text, { requestId: record.id, decision });
    try {
      this.store.appendAudit({
        ts: Date.now(),
        requestId: record.id,
        ...(caseView?.id ? { caseId: caseView.id } : {}),
        actor: 'system',
        action: 'case-request-wake',
        details: `decision=${decision}; ok=${woken.ok === true}${woken.ok === true ? '' : `; error=${woken.error?.code ?? 'unknown'}`}`,
      });
    } catch { /* audit best effort */ }
    return woken;
  }

  /** Public view refreshed against current Session metadata. */
  async _viewForCase(caseValue, context) {
    const summaries = context?.summaries ?? await this.io.listSummaries();
    const archived = context?.archived ?? this.io.archivedIds();
    this._syncGoalSnapshot(caseValue);
    return publicCase(caseValue, { summaries, archived });
  }

  /** A public target view for one participant using current summaries. */
  _targetPublic(target, summaries, archived) {
    const summary = summaries.find((item) => item.sessionId === target.sessionId);
    const current = summary === undefined
      ? undefined
      : {
        title: typeof summary.projections?.values?.title === 'string'
          ? truncate(summary.projections.values.title, 120)
          : target.title,
        cwd: typeof summary.cwd === 'string' ? summary.cwd : target.cwd,
        workspace: target.workspace,
        archived: archived?.has?.(target.sessionId) === true,
        running: summary.running === true,
      };
    return publicTarget(target, current, summary === undefined);
  }

  // ── Internal: current authority context ────────────────────────────────

  /** Resolve the SA live agent for a Case (resuming a cold Session when needed). */
  async _agentForCase(caseValue) {
    const live = this._liveAgent(caseValue.superagentSessionId);
    if (live !== undefined) return live;
    const found = await this.io.resolveAgent(caseValue.superagentSessionId);
    return found.agent;
  }

  /** The live agents service (optional Host seam). */
  _agents() {
    try {
      return this.ctx.get?.('agents');
    } catch {
      return undefined;
    }
  }

  /** The live goals service (optional Host seam). */
  _goals() {
    try {
      return this.ctx.get?.('goals');
    } catch {
      return undefined;
    }
  }

  /** The live permission-presets service (optional Host seam). */
  _permissionPresets() {
    try {
      return this.ctx.get?.('permissionPresets');
    } catch {
      return undefined;
    }
  }

  /** The current live Agent for a Session, or undefined when not live. */
  _liveAgent(sessionId) {
    try {
      const agents = this._agents();
      if (agents === undefined || agents === null || typeof agents.get !== 'function') return undefined;
      return agents.get(sessionId);
    } catch {
      return undefined;
    }
  }

  /** The report list for a Case (older records may predate `reports`). */
  _reportsOf(caseValue) {
    if (!Array.isArray(caseValue.reports)) caseValue.reports = [];
    if (!Number.isFinite(caseValue.reportSeq)) caseValue.reportSeq = 0;
    return caseValue.reports;
  }

  /** Tell the per-Agent report tool which Agents are currently participants. */
  _emitParticipantsChanged(caseId) {
    try {
      this.ctx.emit?.('superagent/participants-changed', { caseId });
    } catch {
      // Best effort; the report tool also resyncs on Agent creation and its
      // auth checks reject a stale non-participant call.
    }
  }

  /**
   * Whether one Session is a participant of an open Case (and may report to
   * SA). Used by the per-Agent tool registry and its prompt section.
   */
  reportEligibility(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined;
    for (const item of this.store.list()) {
      if (!isOpenStatus(item.status)) continue;
      const target = (item.targets ?? []).find((entry) => entry.sessionId === sessionId);
      if (target === undefined) continue;
      return {
        caseId: item.id,
        ref: target.ref,
        title: target.title ?? target.ref,
        role: target.role ?? 'target',
        origin: target.origin ?? 'user',
        status: item.status,
        mode: modeOf(item),
      };
    }
    return undefined;
  }

  /** Collect reports not yet delivered to SA, marking them seen. Full text is kept. */
  _takeUnseenReports(caseValue) {
    const unseen = this._reportsOf(caseValue).filter((report) => report.seenBySA !== true);
    if (unseen.length === 0) return [];
    const at = Date.now();
    for (const report of unseen) {
      report.seenBySA = true;
      report.seenAt = at;
    }
    this._audit(caseValue, 'superagent', 'report-seen', unseen.map((report) => report.id).join(','));
    return unseen;
  }

  /** Register a resolver resolved by the next report for one Case. */
  _addReportWaiter(caseId, resolve) {
    let set = this._reportWaiters.get(caseId);
    if (set === undefined) {
      set = new Set();
      this._reportWaiters.set(caseId, set);
    }
    set.add(resolve);
    return () => {
      set.delete(resolve);
      if (set.size === 0 && this._reportWaiters.get(caseId) === set) this._reportWaiters.delete(caseId);
    };
  }

  /** Wake SA waits that are racing a proactive report. */
  _resolveReportWaiters(caseId, report) {
    const waiters = this._reportWaiters.get(caseId);
    if (waiters === undefined) return;
    this._reportWaiters.delete(caseId);
    for (const resolve of [...waiters]) {
      try {
        resolve(report);
      } catch {
        // A waiter's own continuation handles errors.
      }
    }
  }

  /**
   * Forward a report to SA as a full agent message when SA is idle and the
   * Case is active. If SA is already running (for example inside a long wait),
   * the wait race wakes it instead; if the Case is paused/awaiting, the report
   * stays stored and unseen until SA's next status/wait after resume.
   */
  async _notifySuperagentReport(caseValue, report) {
    if (caseValue.status !== 'active') {
      report.delivery = 'deferred';
      return { delivered: false, reason: 'case_not_active' };
    }
    let saRunning = false;
    try {
      const state = await this.io.stateOf(caseValue.superagentSessionId);
      saRunning = state?.running === true;
    } catch {
      saRunning = false;
    }
    if (saRunning) {
      report.delivery = 'waiting_for_sa_turn';
      return { delivered: false, reason: 'sa_running' };
    }
    const message = formatReportMessage({
      caseId: caseValue.id,
      reportId: report.id,
      fromRef: report.from?.ref ?? '?',
      fromTitle: report.from?.title ?? '',
      kind: report.kind,
      text: report.text,
    });
    const sent = await this.io.sendAgentMessage(caseValue.superagentSessionId, report.from.sessionId, message);
    if (sent.ok) {
      report.delivered = true;
      report.delivery = 'message';
      return { delivered: true };
    }
    report.delivery = 'notify_failed';
    this._audit(caseValue, 'system', 'report-notify-failed', `${report.id}: ${sent.error?.code ?? 'unknown'}`);
    return { delivered: false, reason: sent.error?.code ?? 'send_failed' };
  }

  /** Apply a goal view to the Case snapshot; returns whether it changed. */
  /**
   * Goal objective text for the live DSH goal. The user-granted Case objective
   * and constraints remain the authority; SA can refine the goal text through
   * `superagent_goal` (recorded in `caseValue.goalObjective`) without changing
   * the Case objective/acceptance checklist. A GoalBar edit is preserved the
   * same way.
   */
  _goalObjectiveText(caseValue) {
    const override = typeof caseValue?.goalObjective === 'string' ? caseValue.goalObjective.trim() : '';
    if (override === '') return goalObjectiveFor(caseValue);
    if (override.startsWith(`[Case ${caseValue.id}]`)) return override;
    return goalObjectiveFor({ ...caseValue, objective: override });
  }

  _applyGoalSnapshot(caseValue, goal) {
    const before = JSON.stringify(caseValue.goal ?? null);
    if (goal === undefined || goal === null) {
      caseValue.goal = null;
    } else {
      const prior = caseValue.goal ?? {};
      caseValue.goal = {
        id: goal.id ?? prior.id ?? null,
        revision: Number.isFinite(goal.revision) ? goal.revision : (prior.revision ?? 0),
        phase: typeof goal.phase === 'string' ? goal.phase : (prior.phase ?? 'active'),
        roundsStarted: Number.isFinite(goal.roundsStarted) ? goal.roundsStarted : (prior.roundsStarted ?? 0),
        maxGoalRounds: Number.isFinite(goal.maxGoalRounds)
          ? goal.maxGoalRounds
          : (prior.maxGoalRounds ?? caseValue.policy?.maxGoalRounds ?? MAX_GOAL_ROUNDS_DEFAULT),
        activation: typeof goal.activation === 'string' ? goal.activation : (prior.activation ?? 'disarmed'),
        objective: typeof goal.objective === 'string' ? goal.objective : (prior.objective ?? ''),
      };
    }
    return JSON.stringify(caseValue.goal ?? null) !== before;
  }

  /** Refresh the Case goal snapshot from the live goal service; returns whether it changed. */
  _syncGoalSnapshot(caseValue, agent) {
    if (caseValue === undefined || caseValue === null) return false;
    const live = agent ?? this._liveAgent(caseValue.superagentSessionId);
    if (live === undefined) return false;
    const goals = this._goals();
    if (goals === undefined || goals === null || typeof goals.get !== 'function') return false;
    let goal;
    try {
      goal = goals.get(live);
    } catch {
      return false;
    }
    return this._applyGoalSnapshot(caseValue, goal);
  }

  /** Record a progress signal: refresh goal snapshot, reset startup/stall counters. */
  _markProgress(caseValue) {
    if (caseValue === undefined || caseValue === null || modeOf(caseValue) !== 'secretary') return;
    this._syncGoalSnapshot(caseValue);
    caseValue.lastProgressAt = Date.now();
    caseValue.startupAttempts = 0;
    caseValue.lastStalledRound = null;
    if (Number.isFinite(caseValue.goal?.roundsStarted)) caseValue.progressGoalRound = caseValue.goal.roundsStarted;
  }

  /** Run a synchronous goal-mutation block without feeding its events back into the Case. */
  _withGoalEventsSuppressed(fn) {
    this._goalEventSuppress = (this._goalEventSuppress ?? 0) + 1;
    try {
      return fn();
    } finally {
      this._goalEventSuppress = Math.max(0, (this._goalEventSuppress ?? 1) - 1);
    }
  }

  /** Append one progress entry (large recent window retained for long runs). */
  _appendProgress(caseValue, kind, note) {
    const goalRound = Number.isFinite(caseValue.goal?.roundsStarted)
      ? caseValue.goal.roundsStarted
      : (caseValue.progressGoalRound ?? 0);
    caseValue.progress = [
      ...(caseValue.progress ?? []),
      { at: Date.now(), goalRound, kind: kind ?? 'note', note: truncate(note ?? '', NOTE_MAX_CHARS) },
    ].slice(-200);
  }

  /** Pause the live goal if it is active; best-effort disarm fallback. */
  _pauseGoalSync(caseValue, agent) {
    const goals = this._goals();
    if (goals === undefined || goals === null || agent === undefined || agent === null) {
      return { ok: false, action: 'unavailable' };
    }
    try {
      let goal = goals.get(agent);
      if (goal === undefined || goal === null) {
        caseValue.goal = null;
        return { ok: true, action: 'missing' };
      }
      this._applyGoalSnapshot(caseValue, goal);
      if (goal.phase === 'paused') return { ok: true, action: 'already' };
      if (goal.phase === 'active') {
        try {
          const paused = goals.pause(agent, { id: goal.id, revision: goal.revision });
          this._applyGoalSnapshot(caseValue, paused);
          return { ok: true, action: 'paused' };
        } catch (error) {
          if (error?.code === 'GOAL_STALE_REVISION') {
            try {
              goal = goals.get(agent);
              if (goal !== undefined && goal !== null && goal.phase === 'active') {
                const paused = goals.pause(agent, { id: goal.id, revision: goal.revision });
                this._applyGoalSnapshot(caseValue, paused);
                return { ok: true, action: 'paused' };
              }
            } catch (retryError) {
              error = retryError;
            }
          }
          this._auditLedger(caseValue, 'system', 'goal-pause-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}`);
          try {
            goals.disarm?.(agent);
          } catch {
            // best effort
          }
          return { ok: false, action: 'disarmed', message: String(error?.message ?? error) };
        }
      }
      return { ok: true, action: goal.phase };
    } catch (error) {
      this._auditLedger(caseValue, 'system', 'goal-pause-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}`);
      return { ok: false, action: 'failed', message: String(error?.message ?? error) };
    }
  }

  /** Complete the live goal after a terminal user decision; best effort. */
  _completeGoalSync(caseValue, agent) {
    const goals = this._goals();
    if (goals === undefined || goals === null || agent === undefined || agent === null) return { ok: false, skipped: true };
    try {
      let goal = goals.get(agent);
      if (goal === undefined || goal === null) {
        caseValue.goal = null;
        return { ok: true, action: 'missing' };
      }
      this._applyGoalSnapshot(caseValue, goal);
      if (goal.phase === 'complete') return { ok: true, action: 'already' };
      try {
        const completed = goals.complete(agent, { id: goal.id, revision: goal.revision });
        this._applyGoalSnapshot(caseValue, completed);
        return { ok: true, action: 'complete' };
      } catch (error) {
        if (error?.code === 'GOAL_STALE_REVISION') {
          goal = goals.get(agent);
          if (goal !== undefined && goal !== null && goal.phase !== 'complete') {
            const completed = goals.complete(agent, { id: goal.id, revision: goal.revision });
            this._applyGoalSnapshot(caseValue, completed);
            return { ok: true, action: 'complete' };
          }
          return { ok: true, action: 'already' };
        }
        throw error;
      }
    } catch (error) {
      this._auditLedger(caseValue, 'system', 'goal-complete-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}`);
      return { ok: false, error: 'GOAL_COMPLETE_FAILED', message: String(error?.message ?? error) };
    }
  }

  /** Complete the Case goal after a terminal decision, resolving a cold agent if needed. */
  async _completeGoalForCase(caseValue) {
    if (modeOf(caseValue) !== 'secretary') return { ok: true, skipped: true };
    const agent = await this._agentForCase(caseValue);
    if (agent === undefined) {
      this._auditLedger(caseValue, 'system', 'goal-complete-skipped', 'agent unavailable');
      return { ok: false, skipped: true };
    }
    const result = this._completeGoalSync(caseValue, agent);
    if (result.ok && result.action === 'complete') {
      this._audit(caseValue, 'user', 'goal-complete', `goal=${caseValue.goal?.id ?? 'none'}`);
    }
    this.store.put(caseValue);
    return result;
  }

  /** Clear the live goal (pause an active one first); returns success. */
  _clearGoalSync(caseValue, agent) {
    const goals = this._goals();
    if (goals === undefined || goals === null || agent === undefined || agent === null) return false;
    try {
      let goal = goals.get(agent);
      if (goal === undefined || goal === null) {
        caseValue.goal = null;
        return true;
      }
      if (goal.phase === 'active') {
        try {
          goals.pause(agent, { id: goal.id, revision: goal.revision });
        } catch (error) {
          if (error?.code === 'GOAL_STALE_REVISION') {
            try {
              const fresh = goals.get(agent);
              if (fresh !== undefined && fresh !== null && fresh.phase === 'active') {
                goals.pause(agent, { id: fresh.id, revision: fresh.revision });
              }
            } catch {
              // clear still attempts below
            }
          }
        }
      }
      const fresh = goals.get(agent);
      if (fresh !== undefined && fresh !== null) goals.clear(agent, { id: fresh.id, revision: fresh.revision });
      caseValue.goal = null;
      return true;
    } catch (error) {
      this._auditLedger(caseValue, 'system', 'goal-clear-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}`);
      return false;
    }
  }

  /** Pause (if active) then clear the goal when revoking a Case. */
  _abortGoalSync(caseValue, agent) {
    const goals = this._goals();
    if (goals === undefined || goals === null || agent === undefined || agent === null) {
      caseValue.goal = null;
      return;
    }
    try {
      let goal = goals.get(agent);
      if (goal === undefined || goal === null) {
        caseValue.goal = null;
        return;
      }
      if (goal.phase === 'active') {
        try {
          goals.pause(agent, { id: goal.id, revision: goal.revision });
        } catch (error) {
          if (error?.code === 'GOAL_STALE_REVISION') {
            try {
              const fresh = goals.get(agent);
              if (fresh !== undefined && fresh !== null && fresh.phase === 'active') {
                goals.pause(agent, { id: fresh.id, revision: fresh.revision });
              }
            } catch {
              // still attempt clear
            }
          }
        }
      }
      const fresh = goals.get(agent);
      if (fresh !== undefined && fresh !== null) goals.clear(agent, { id: fresh.id, revision: fresh.revision });
      caseValue.goal = null;
      this._audit(caseValue, 'user', 'goal-clear', 'revoke');
    } catch (error) {
      this._audit(caseValue, 'system', 'goal-clear-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}`);
      caseValue.goal = null;
    }
  }

  /**
   * Start (or restore) goal continuation for a Case whose Case state is already
   * active: active+armed is a no-op; paused/active-disarmed is resumed; missing
   * or blocked/complete/exhausted goals are recreated with policy maxGoalRounds.
   */
  _resumeOrCreateGoal(caseValue, agent) {
    this._goalEventSuppress = (this._goalEventSuppress ?? 0) + 1;
    try {
      return this._resumeOrCreateGoalInner(caseValue, agent);
    } finally {
      this._goalEventSuppress = Math.max(0, (this._goalEventSuppress ?? 1) - 1);
    }
  }

  /** Implementation of _resumeOrCreateGoal; callers go through the suppressing wrapper. */
  _resumeOrCreateGoalInner(caseValue, agent) {
    const goals = this._goals();
    if (goals === undefined || goals === null) {
      return { ok: false, error: 'AUTONOMY_UNAVAILABLE', message: 'The DSH goals service is not available' };
    }
    let current;
    try {
      current = goals.get(agent);
    } catch (error) {
      return { ok: false, error: 'GOAL_RESUME_FAILED', message: `${error?.code ?? 'goal/get-failed'}: ${error?.message ?? error}` };
    }
    const now = Date.now();
    const create = () => {
      try {
        const created = goals.create(agent, {
          objective: this._goalObjectiveText(caseValue),
          maxGoalRounds: caseValue.policy?.maxGoalRounds ?? MAX_GOAL_ROUNDS_DEFAULT,
        });
        this._applyGoalSnapshot(caseValue, created);
        caseValue.progressGoalRound = Number.isFinite(created?.roundsStarted) ? created.roundsStarted : 0;
        caseValue.lastProgressAt = now;
        caseValue.startupAttempts = 0;
        caseValue.lastStalledRound = null;
        return { ok: true, action: 'created', goal: created };
      } catch (error) {
        return { ok: false, error: 'GOAL_RESUME_FAILED', message: `${error?.code ?? 'goal/create-failed'}: ${error?.message ?? error}` };
      }
    };
    if (current === undefined || current === null) return create();
    this._applyGoalSnapshot(caseValue, current);
    const hasCapacity = current.roundsStarted < current.maxGoalRounds;
    if (current.phase === 'active' && current.activation === 'armed' && hasCapacity) {
      caseValue.progressGoalRound = current.roundsStarted;
      caseValue.lastProgressAt = now;
      caseValue.startupAttempts = 0;
      caseValue.lastStalledRound = null;
      return { ok: true, action: 'none', goal: current };
    }
    if ((current.phase === 'active' || current.phase === 'paused') && hasCapacity) {
      try {
        const resumed = goals.resume(agent, { id: current.id, revision: current.revision });
        this._applyGoalSnapshot(caseValue, resumed);
        caseValue.progressGoalRound = Number.isFinite(resumed?.roundsStarted) ? resumed.roundsStarted : 0;
        caseValue.lastProgressAt = now;
        caseValue.startupAttempts = 0;
        caseValue.lastStalledRound = null;
        return { ok: true, action: 'resumed', goal: resumed };
      } catch (error) {
        if (error?.code === 'GOAL_STALE_REVISION') {
          try {
            const fresh = goals.get(agent);
            if (fresh !== undefined && fresh !== null && (fresh.phase === 'active' || fresh.phase === 'paused') && fresh.roundsStarted < fresh.maxGoalRounds) {
              const resumed = goals.resume(agent, { id: fresh.id, revision: fresh.revision });
              this._applyGoalSnapshot(caseValue, resumed);
              caseValue.progressGoalRound = Number.isFinite(resumed?.roundsStarted) ? resumed.roundsStarted : 0;
              caseValue.lastProgressAt = now;
              caseValue.startupAttempts = 0;
              caseValue.lastStalledRound = null;
              return { ok: true, action: 'resumed', goal: resumed };
            }
          } catch (retryError) {
            error = retryError;
          }
        }
        this._auditLedger(caseValue, 'system', 'goal-resume-failed', `${error?.code ?? 'error'}: ${error?.message ?? error}; falling back to a fresh goal`);
      }
    }
    // Blocked, complete, exhausted or otherwise not resumable: clear the old
    // goal and create a fresh one under the Case's policy cap.
    if (!this._clearGoalSync(caseValue, agent)) {
      return { ok: false, error: 'GOAL_RESUME_FAILED', message: 'Could not clear the previous goal before recreating it' };
    }
    return create();
  }

  /** Create the initial goal for a brand-new or upgraded Case; rolls back on failure. */
  async _createInitialGoal(caseValue) {
    if (caseValue.workerCwd === null && caseValue.policy?.workerCwd !== null && caseValue.policy?.workerCwd !== undefined) {
      caseValue.workerCwd = caseValue.policy.workerCwd;
    }
    const goals = this._goals();
    if (goals === undefined || goals === null) {
      return { ok: false, error: 'AUTONOMY_UNAVAILABLE', message: 'The DSH goals service is not available; cannot start autonomous continuation' };
    }
    const found = await this.io.resolveAgent(caseValue.superagentSessionId);
    if (found.error !== undefined || found.agent === undefined) {
      return { ok: false, error: 'AGENT_UNAVAILABLE', message: `Could not resolve the Superagent Session agent: ${found.error?.code ?? 'unknown'}` };
    }
    const agent = found.agent;
    // Cleanup + create are Host bookkeeping: suppress their goal events so the
    // GoalBar bridge cannot mistake a cleanup pause/clear for a user action.
    const created = this._withGoalEventsSuppressed(() => {
      // Clear a pre-existing non-complete goal (for example from a manual /goal).
      try {
        let current = goals.get(agent);
        if (current !== undefined && current !== null && current.phase !== 'complete') {
          if (current.phase === 'active') {
            try {
              goals.pause(agent, { id: current.id, revision: current.revision });
            } catch {
              // clear still attempts below
            }
          }
          const fresh = goals.get(agent);
          if (fresh !== undefined && fresh !== null) goals.clear(agent, { id: fresh.id, revision: fresh.revision });
        }
      } catch {
        // best effort cleanup; create below reports the real failure
      }
      try {
        return { ok: true, goal: goals.create(agent, { objective: this._goalObjectiveText(caseValue), maxGoalRounds: caseValue.policy?.maxGoalRounds ?? MAX_GOAL_ROUNDS_DEFAULT }) };
      } catch (error) {
        return { ok: false, error: 'GOAL_CREATE_FAILED', message: `${error?.code ?? 'goal/create-failed'}: ${error?.message ?? error}` };
      }
    });
    if (!created.ok) return created;
    this._applyGoalSnapshot(caseValue, created.goal);
    caseValue.progressGoalRound = Number.isFinite(created.goal?.roundsStarted) ? created.goal.roundsStarted : 0;
    caseValue.lastProgressAt = Date.now();
    this._audit(caseValue, 'user', 'goal-create', `goal=${caseValue.goal?.id ?? 'unknown'}; phase=${caseValue.goal?.phase ?? '?'}; maxGoalRounds=${caseValue.policy?.maxGoalRounds ?? '?'}; objective=${truncate(this._goalObjectiveText(caseValue), 120)}`);
    this.store.put(caseValue);
    return { ok: true, goal: created.goal };
  }

  // ── Internal: goal events / watchdog / startup ─────────────────────────

  /** Map one `goal/changed` event onto its secretary Case (GoalBar ↔ Case). */
  _onGoalChanged(payload) {
    try {
      if (this._goalEventSuppress > 0) return;
      const agent = payload?.agent;
      const change = payload?.change;
      if (agent === null || typeof agent !== 'object' || typeof agent.id !== 'string' || change === null || typeof change !== 'object') return;
      const caseValue = this.store.latestForSuperagent(agent.id);
      if (caseValue === undefined || modeOf(caseValue) !== 'secretary') return;
      const operation = change.operation;
      const goal = change.goal;
      const caseStatus = caseValue.status;
      if (goal !== undefined && goal !== null) this._applyGoalSnapshot(caseValue, goal);
      else if (operation === 'clear') caseValue.goal = null;

      if (operation === 'edit') {
        if (typeof goal?.objective === 'string' && goal.objective.trim() !== '') {
          caseValue.goalObjective = goal.objective.trim();
        }
        this._audit(caseValue, 'user', 'goal-edit', `goal=${caseValue.goal?.id ?? 'unknown'}; maxGoalRounds=${caseValue.goal?.maxGoalRounds ?? '?'}; objectiveChars=${(caseValue.goal?.objective ?? '').length}`);
        this.store.put(caseValue);
        return;
      }
      if (operation === 'pause') {
        if (caseStatus === 'active') {
          caseValue.status = 'paused';
          caseValue.pausedReason = 'goal_pause';
          caseValue.pending = null;
          this._audit(caseValue, 'user', 'goal-pause-observed', 'external goal pause');
          this.store.put(caseValue);
        }
        return;
      }
      if (operation === 'clear') {
        if (caseStatus === 'active') {
          caseValue.goal = null;
          caseValue.status = 'paused';
          caseValue.pausedReason = 'goal_clear';
          caseValue.pending = null;
          this._audit(caseValue, 'user', 'goal-clear-observed', 'external goal clear');
          this.store.put(caseValue);
        } else if (caseStatus === 'paused') {
          caseValue.goal = null;
          this._audit(caseValue, 'user', 'goal-clear-observed', 'external goal clear');
          this.store.put(caseValue);
        }
        return;
      }
      if (operation === 'block') {
        if (caseStatus === 'active') {
          const code = goal?.blockedReason?.code ?? 'blocked';
          const reason = code === 'round-limit' ? 'round_limit' : 'blocked';
          const detail = goal?.blockedReason?.message;
          caseValue.status = 'awaiting_user';
          caseValue.pausedReason = null;
          caseValue.pending = { kind: 'stalled', reason, summary: `Goal blocked: ${code}${typeof detail === 'string' && detail !== '' ? ` (${truncate(detail, 200)})` : ''}` };
          this._audit(caseValue, 'system', 'goal-block-observed', `code=${code}`);
          this.store.put(caseValue);
        }
        return;
      }
      if (operation === 'complete') {
        if (caseStatus === 'active') {
          caseValue.status = 'awaiting_user';
          caseValue.pausedReason = null;
          caseValue.pending = { kind: 'interrupted', reason: 'goal_complete', summary: 'The goal ended without a delivery; review the Case, then resume or revoke it.' };
          this._audit(caseValue, 'system', 'goal-complete-observed', 'goal completed outside Host delivery');
          this.store.put(caseValue);
        }
        return;
      }
      if (operation === 'resume') {
        if (caseStatus === 'paused') {
          this._applyGoalBarResume(caseValue, agent);
          return;
        }
        if (caseStatus === 'awaiting_user') {
          const kind = caseValue.pending?.kind ?? null;
          if (isRecoverablePending(kind)) {
            this._applyGoalBarResume(caseValue, agent);
            return;
          }
          if (isDecisionPending(kind)) {
            // Delivery/agreement/no_consensus pending must never continue by
            // resuming the GoalBar: re-pause and leave an audit trail.
            const paused = this._pauseGoalSync(caseValue, agent);
            this._audit(caseValue, 'system', 'goal-resume-blocked', `pending=${kind}; action=${paused.action ?? 'failed'}; GoalBar resume refused while waiting for the user`);
            this.store.put(caseValue);
          }
        }
        return;
      }
      if (operation === 'create') {
        // An external /goal creation while a Case exists is only recorded; it
        // never counts as user approval or delivery.
        if (caseStatus === 'active' || caseStatus === 'paused' || caseStatus === 'awaiting_user') this.store.put(caseValue);
        return;
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] goal/changed handling failed: ${String(error?.stack ?? error)}`);
    }
  }

  /**
   * Fallback mapping for `goal/activation-changed`: an armed goal on a paused
   * or recoverable awaiting Case means the user resumed from the GoalBar.
   * Delivery/agreement pending is left to the goal/changed handler, which
   * re-pauses it.
   */
  _onGoalActivationChanged(payload) {
    try {
      if (this._goalEventSuppress > 0) return;
      const sessionId = payload?.sessionId;
      if (typeof sessionId !== 'string' || sessionId === '') return;
      if (payload?.goal?.activation !== 'armed') return;
      const caseValue = this.store.latestForSuperagent(sessionId);
      if (caseValue === undefined || modeOf(caseValue) !== 'secretary') return;
      if (caseValue.status === 'paused') {
        const agent = this._liveAgent(sessionId);
        if (agent !== undefined) this._applyGoalBarResume(caseValue, agent);
        return;
      }
      if (caseValue.status === 'awaiting_user' && isRecoverablePending(caseValue.pending?.kind)) {
        const agent = this._liveAgent(sessionId);
        if (agent !== undefined) this._applyGoalBarResume(caseValue, agent);
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] goal/activation-changed handling failed: ${String(error?.stack ?? error)}`);
    }
  }

  /** GoalBar resume on a paused/recoverable Case: equivalent to resumeCase (goal already armed). */
  _applyGoalBarResume(caseValue, agent) {
    if (agent !== undefined) this._syncGoalSnapshot(caseValue, agent);
    const fromKind = caseValue.pending?.kind ?? (caseValue.status === 'paused' ? (caseValue.pausedReason ?? 'paused') : 'pending');
    caseValue.status = 'active';
    caseValue.pending = null;
    caseValue.pausedReason = null;
    this._markProgress(caseValue);
    this._audit(caseValue, 'user', 'goalbar-resume', `from=${fromKind}; goal=${caseValue.goal?.id ?? 'none'}; phase=${caseValue.goal?.phase ?? 'none'}; activation=${caseValue.goal?.activation ?? 'none'}`);
    this.store.put(caseValue);
  }

  /**
   * Watchdog tick: enforce the goal/Case invariants for live secretary Cases.
   * Covers external GoalBar actions the event bridge missed and turns observed
   * stalls, round-limit blocks and missing goals into awaiting_user states.
   */
  async _watchdogTick() {
    if (this._watchdogBusy) return { checked: 0, actions: [], busy: true };
    this._watchdogBusy = true;
    const actions = [];
    let checked = 0;
    try {
      const agents = this._agents();
      const goals = this._goals();
      if (agents === undefined || agents === null || typeof agents.get !== 'function') {
        return { checked: 0, actions, unavailable: true };
      }
      for (const caseValue of [...this.store.list()]) {
        if (modeOf(caseValue) !== 'secretary') continue;
        if (!isOpenStatus(caseValue.status)) continue;
        const agent = agents.get(caseValue.superagentSessionId);
        if (agent === undefined || agent === null) continue;
        checked += 1;
        let goal;
        if (goals !== undefined && goals !== null && typeof goals.get === 'function') {
          try {
            goal = goals.get(agent);
          } catch {
            continue;
          }
        }
        const status = caseValue.status;
        if (goal !== undefined && goal !== null) this._applyGoalSnapshot(caseValue, goal);

        if (status === 'active') {
          if (goals === undefined || goals === null) continue;
          if (goal === undefined || goal === null) {
            caseValue.status = 'awaiting_user';
            caseValue.pausedReason = null;
            caseValue.pending = { kind: 'interrupted', reason: 'goal_missing', summary: 'The goal no longer exists; review the Case, then resume to start a new goal or revoke it.' };
            this._audit(caseValue, 'system', 'watchdog-interrupted', 'goal missing while Case active');
            this.store.put(caseValue);
            actions.push({ caseId: caseValue.id, action: 'interrupted', reason: 'goal_missing' });
            continue;
          }
          const blockedCode = goal.phase === 'blocked' ? (goal.blockedReason?.code ?? 'blocked') : null;
          if (goal.phase === 'blocked') {
            const reason = blockedCode === 'round-limit' ? 'round_limit' : 'blocked';
            const detail = goal.blockedReason?.message;
            caseValue.status = 'awaiting_user';
            caseValue.pausedReason = null;
            caseValue.pending = { kind: 'stalled', reason, summary: `Goal blocked: ${blockedCode}${typeof detail === 'string' && detail !== '' ? ` (${truncate(detail, 200)})` : ''}` };
            this._audit(caseValue, 'system', 'watchdog-blocked', `code=${blockedCode}`);
            this.store.put(caseValue);
            actions.push({ caseId: caseValue.id, action: 'stalled', reason });
            continue;
          }
          // While the SA is inside a turn (including a long superagent_wait),
          // rounds are not "completed without progress"; do not cut the turn
          // short. The round cap is enforced by the driver's block event, and
          // the next idle tick evaluates the stall/round-limit conditions.
          if (goal.phase === 'active' && agent?.status === 'running') {
            if (this._syncGoalSnapshot(caseValue)) this.store.put(caseValue);
            continue;
          }
          if (Number.isFinite(goal.roundsStarted) && Number.isFinite(goal.maxGoalRounds) && goal.roundsStarted >= goal.maxGoalRounds) {
            caseValue.status = 'awaiting_user';
            caseValue.pausedReason = null;
            caseValue.pending = { kind: 'stalled', reason: 'round_limit', summary: `Goal reached the round cap (${goal.roundsStarted}/${goal.maxGoalRounds}); resume to start a fresh goal or revoke.` };
            this._audit(caseValue, 'system', 'watchdog-round-limit', `rounds=${goal.roundsStarted}/${goal.maxGoalRounds}`);
            this.store.put(caseValue);
            actions.push({ caseId: caseValue.id, action: 'stalled', reason: 'round_limit' });
            continue;
          }
          if (goal.phase === 'paused') {
            caseValue.status = 'paused';
            caseValue.pausedReason = 'goal_pause';
            caseValue.pending = null;
            this._audit(caseValue, 'system', 'watchdog-goal-paused', 'goal paused while Case active');
            this.store.put(caseValue);
            actions.push({ caseId: caseValue.id, action: 'paused', reason: 'goal_pause' });
            continue;
          }
          if (goal.phase === 'complete') {
            caseValue.status = 'awaiting_user';
            caseValue.pausedReason = null;
            caseValue.pending = { kind: 'interrupted', reason: 'goal_complete', summary: 'The goal completed outside Host delivery; review the Case, then resume or revoke it.' };
            this._audit(caseValue, 'system', 'watchdog-goal-complete', 'goal complete while Case active');
            this.store.put(caseValue);
            actions.push({ caseId: caseValue.id, action: 'interrupted', reason: 'goal_complete' });
            continue;
          }
          if (goal.phase === 'active') {
            const progressRound = Number.isFinite(caseValue.progressGoalRound) ? caseValue.progressGoalRound : 0;
            const diff = (goal.roundsStarted ?? 0) - progressRound;
            if (diff >= STALL_ROUNDS && caseValue.lastStalledRound !== goal.roundsStarted) {
              caseValue.status = 'awaiting_user';
              caseValue.pausedReason = null;
              caseValue.lastStalledRound = goal.roundsStarted;
              caseValue.pending = {
                kind: 'stalled',
                reason: 'no_progress',
                summary: `No Case progress for ${diff} consecutive goal rounds (round ${goal.roundsStarted}); review progress, then resume or revoke.`,
              };
              this._audit(caseValue, 'system', 'watchdog-stalled', `rounds=${goal.roundsStarted}; progressRound=${progressRound}; diff=${diff}`);
              this.store.put(caseValue);
              this._pauseGoalSync(caseValue, agent);
              this.store.put(caseValue);
              actions.push({ caseId: caseValue.id, action: 'stalled', reason: 'no_progress' });
              continue;
            }
          }
          if (this._syncGoalSnapshot(caseValue)) this.store.put(caseValue);
          continue;
        }

        if (status === 'paused') {
          if (goal !== undefined && goal !== null && goal.phase === 'active' && goal.activation === 'armed') {
            this._applyGoalBarResume(caseValue, agent);
            actions.push({ caseId: caseValue.id, action: 'resumed', source: 'watchdog' });
          } else if (this._syncGoalSnapshot(caseValue)) {
            this.store.put(caseValue);
          }
          continue;
        }

        if (status === 'awaiting_user') {
          const kind = caseValue.pending?.kind ?? null;
          if (goal !== undefined && goal !== null && goal.phase === 'active' && goal.activation === 'armed') {
            if (isDecisionPending(kind)) {
              const paused = this._pauseGoalSync(caseValue, agent);
              this._audit(caseValue, 'system', 'goal-resume-blocked', `pending=${kind}; action=${paused.action ?? 'failed'}; watchdog re-paused goal`);
              this.store.put(caseValue);
              actions.push({ caseId: caseValue.id, action: 'goal-repaused', pending: kind });
            } else if (isRecoverablePending(kind)) {
              this._applyGoalBarResume(caseValue, agent);
              actions.push({ caseId: caseValue.id, action: 'resumed', source: 'watchdog' });
            }
          } else if (this._syncGoalSnapshot(caseValue)) {
            this.store.put(caseValue);
          }
          continue;
        }
      }
      return { checked, actions };
    } finally {
      this._watchdogBusy = false;
    }
  }

  /**
   * Startup reconcile: only secretary Cases still marked active are considered.
   * A goal that is active+armed is left alone; active+disarmed is resumed;
   * missing/paused/blocked/complete goals become awaiting_user interrupted.
   * Repeated restarts without progress trip the crash-loop guard.
   */
  async _startupReconcile() {
    const summary = { checked: 0, resumed: 0, interrupted: 0, skipped: 0, failed: 0, actions: [] };
    try {
      const now = Date.now();
      for (const caseValue of [...this.store.list()]) {
        if (modeOf(caseValue) !== 'secretary') continue;
        if (caseValue.status !== 'active') continue;
        summary.checked += 1;
        const attempts = Number.isFinite(caseValue.startupAttempts) ? caseValue.startupAttempts : 0;
        const lastStartupAt = Number.isFinite(caseValue.lastStartupAt) ? caseValue.lastStartupAt : 0;
        const interrupt = async (reason, message, { pauseGoal = true } = {}) => {
          caseValue.status = 'awaiting_user';
          caseValue.pending = { kind: 'interrupted', reason, summary: message };
          if (reason === 'crash_loop') caseValue.pausedReason = 'crash_loop';
          this._audit(caseValue, 'system', 'startup-interrupted', `reason=${reason}; attempts=${attempts}`);
          this.store.put(caseValue);
          if (pauseGoal) {
            const agent = await this._agentForCase(caseValue);
            if (agent !== undefined) {
              this._pauseGoalSync(caseValue, agent);
              this.store.put(caseValue);
            }
          }
          summary.interrupted += 1;
          summary.actions.push({ caseId: caseValue.id, action: 'interrupted', reason });
        };

        if (attempts >= CRASH_LOOP_MAX_ATTEMPTS && now - lastStartupAt >= 0 && now - lastStartupAt < CRASH_LOOP_WINDOW_MS) {
          this._audit(caseValue, 'system', 'startup-crash-loop', `attempts=${attempts}; windowMs=${CRASH_LOOP_WINDOW_MS}; lastStartupAt=${lastStartupAt}`);
          await interrupt('crash_loop', `The Case was restarted ${attempts} times within ${Math.round(CRASH_LOOP_WINDOW_MS / 60000)} minutes without progress; automatic resume is disabled until you resume it.`);
          continue;
        }

        caseValue.startupAttempts = attempts + 1;
        caseValue.lastStartupAt = now;
        this.store.put(caseValue);

        const found = await this.io.resolveAgent(caseValue.superagentSessionId);
        if (found.error !== undefined || found.agent === undefined) {
          await interrupt('agent_unavailable', `Could not resolve the Superagent Session agent on startup: ${found.error?.code ?? 'unknown'}`, { pauseGoal: false });
          continue;
        }
        const agent = found.agent;
        this._applyGoalSnapshot(caseValue, undefined);
        const goals = this._goals();
        if (goals === undefined || goals === null || typeof goals.get !== 'function') {
          await interrupt('autonomy_unavailable', 'The DSH goals service is unavailable on startup; automatic resume is disabled.', { pauseGoal: false });
          continue;
        }
        let goal;
        try {
          goal = goals.get(agent);
        } catch (error) {
          await interrupt('resume_failed', `Could not read the goal on startup: ${error?.code ?? ''} ${error?.message ?? error}`.trim(), { pauseGoal: false });
          continue;
        }
        if (goal === undefined || goal === null) {
          await interrupt('goal_missing', 'The Case is active but no goal exists; resume to start a new goal or revoke the Case.', { pauseGoal: false });
          continue;
        }
        this._applyGoalSnapshot(caseValue, goal);
        if (goal.phase !== 'active') {
          await interrupt(`goal_${goal.phase}`, `The goal was ${goal.phase} at startup; review the Case, then resume or revoke it.`, { pauseGoal: goal.phase === 'active' });
          continue;
        }
        if (goal.activation === 'armed') {
          // Already armed (unexpected after a process restart, e.g. same-process reload): nothing to resume.
          this.store.put(caseValue);
          summary.skipped += 1;
          summary.actions.push({ caseId: caseValue.id, action: 'active-already-armed' });
          continue;
        }
        try {
          const resumed = goals.resume(agent, { id: goal.id, revision: goal.revision });
          this._applyGoalSnapshot(caseValue, resumed);
          this._audit(caseValue, 'system', 'startup-resume', `goal=${caseValue.goal?.id ?? goal.id}; rounds=${caseValue.goal?.roundsStarted ?? '?'}; attempts=${caseValue.startupAttempts}`);
          this.store.put(caseValue);
          summary.resumed += 1;
          summary.actions.push({ caseId: caseValue.id, action: 'resumed', goalId: goal.id });
        } catch (error) {
          summary.failed += 1;
          await interrupt('resume_failed', `Could not re-arm the goal on startup: ${error?.code ?? ''} ${error?.message ?? error}`.trim(), { pauseGoal: false });
        }
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] startup reconcile failed: ${String(error?.stack ?? error)}`);
      summary.failed += 1;
    }
    return summary;
  }

  // ── Internal: delivery validation ──────────────────────────────────────

  /** Allowed file evidence roots: the Case worker cwd and the SA session cwd. */
  _evidenceRoots(caseValue) {
    const roots = [];
    const add = (value) => {
      if (typeof value !== 'string' || value.trim() === '') return;
      if (!roots.some((root) => this.io.samePath(root, value))) roots.push(value);
    };
    add(caseValue.workerCwd);
    add(caseValue.policy?.workerCwd);
    add(caseValue.superagentCwd);
    return roots;
  }

  /** Validate and normalize one evidence entry (string or object). */
  async _validateEvidence(caseValue, raw, cache) {
    if (typeof raw === 'string') {
      const note = raw.trim();
      if (note === '') return { error: failure('EVIDENCE_INVALID', 'evidence string must be non-empty') };
      if (note.length > DELIVER_ITEM_MAX_CHARS) return { error: failure('EVIDENCE_INVALID', `evidence note must be at most ${DELIVER_ITEM_MAX_CHARS} characters`) };
      return { evidence: { kind: 'note', note } };
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: failure('EVIDENCE_INVALID', 'evidence must be a string or an object {kind, ref?, note?}') };
    }
    const kind = raw.kind;
    if (!['file', 'target-reply', 'worker-report', 'note', 'url'].includes(kind)) {
      return { error: failure('EVIDENCE_INVALID', `evidence kind must be one of file, target-reply, worker-report, note, url (got ${String(kind)})`) };
    }
    if (raw.note !== undefined && raw.note !== null && typeof raw.note !== 'string') {
      return { error: failure('EVIDENCE_INVALID', 'evidence note must be a string') };
    }
    if (raw.ref !== undefined && raw.ref !== null && typeof raw.ref !== 'string') {
      return { error: failure('EVIDENCE_INVALID', 'evidence ref must be a string') };
    }
    const ref = typeof raw.ref === 'string' ? raw.ref.trim() : '';
    const note = typeof raw.note === 'string' ? raw.note.trim() : '';
    if (ref.length > DELIVER_ITEM_MAX_CHARS) return { error: failure('EVIDENCE_INVALID', `evidence ref must be at most ${DELIVER_ITEM_MAX_CHARS} characters`) };
    if (note.length > DELIVER_ITEM_MAX_CHARS) return { error: failure('EVIDENCE_INVALID', `evidence note must be at most ${DELIVER_ITEM_MAX_CHARS} characters`) };

    if (kind === 'file') {
      if (ref === '') return { error: failure('EVIDENCE_INVALID', 'file evidence requires ref (a path inside the Case workspaces)') };
      const resolved = resolveEvidenceFile(ref, this._evidenceRoots(caseValue));
      if (resolved === undefined) {
        return { error: failure('EVIDENCE_NOT_FOUND', `file evidence was not found or lies outside the Case workspaces: ${ref}`) };
      }
      return { evidence: { kind: 'file', ref, ...(note === '' ? {} : { note }) } };
    }

    if (kind === 'target-reply' || kind === 'worker-report') {
      if (ref === '') return { error: failure('EVIDENCE_INVALID', `${kind} evidence requires ref (target ref, Session id, or title)`) };
      if (note === '') return { error: failure('EVIDENCE_INVALID', `${kind} evidence requires a non-empty note quoting the reply`) };
      const target = this._resolveTarget(caseValue, ref);
      if (target === undefined) {
        return { error: failure('EVIDENCE_NOT_FOUND', `evidence target is not a participant in this Case: ${ref}`) };
      }
      let messages;
      if (cache.has(target.ref)) {
        messages = cache.get(target.ref);
      } else {
        try {
          const read = await this.io.readRecent(target.sessionId, { limit: 12, superagentSessionId: caseValue.superagentSessionId });
          messages = read.messages;
        } catch (error) {
          return { error: failure('EVIDENCE_UNAVAILABLE', `Could not read target ${target.ref} for evidence: ${String(error?.message ?? error)}`) };
        }
        cache.set(target.ref, messages);
      }
      const haystack = normalizeEvidence(messages.map((message) => message.text).join('\n'));
      if (!haystack.includes(normalizeEvidence(note))) {
        return { error: failure('EVIDENCE_NOT_FOUND', `The quoted evidence does not appear in the recent messages of ${target.ref}; quote the reply accurately`) };
      }
      return { evidence: { kind, ref: target.ref, note } };
    }

    // note / url: accepted as records; URLs are never fetched.
    if (note === '') return { error: failure('EVIDENCE_INVALID', `${kind} evidence requires a non-empty note`) };
    return { evidence: { kind, ...(ref === '' ? {} : { ref }), note } };
  }

  /** Validate and normalize the artifacts array (file artifacts must exist). */
  _validateArtifacts(caseValue, rawArtifacts) {
    if (rawArtifacts === undefined || rawArtifacts === null) return { artifacts: [] };
    if (!Array.isArray(rawArtifacts)) return { error: failure('INVALID_ARGS', 'artifacts must be an array') };
    if (rawArtifacts.length > MAX_DELIVER_ITEMS) return { error: failure('INVALID_ARGS', `artifacts must have at most ${MAX_DELIVER_ITEMS} items`) };
    const artifacts = [];
    const roots = this._evidenceRoots(caseValue);
    for (const raw of rawArtifacts) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        return { error: failure('EVIDENCE_INVALID', 'each artifact must be an object') };
      }
      const kind = typeof raw.kind === 'string' && raw.kind.trim() !== '' ? raw.kind.trim() : 'other';
      const pathValue = typeof raw.path === 'string' ? raw.path.trim() : '';
      const refValue = typeof raw.ref === 'string' ? raw.ref.trim() : '';
      const noteValue = typeof raw.note === 'string' ? raw.note.trim() : '';
      if (pathValue.length > DELIVER_ITEM_MAX_CHARS || refValue.length > DELIVER_ITEM_MAX_CHARS || noteValue.length > DELIVER_ITEM_MAX_CHARS) {
        return { error: failure('EVIDENCE_INVALID', `artifact path, ref, and note must be at most ${DELIVER_ITEM_MAX_CHARS} characters`) };
      }
      if (kind === 'file') {
        const fileRef = pathValue !== '' ? pathValue : refValue;
        if (fileRef === '') return { error: failure('EVIDENCE_INVALID', 'file artifact requires path or ref') };
        if (resolveEvidenceFile(fileRef, roots) === undefined) {
          return { error: failure('EVIDENCE_NOT_FOUND', `artifact file was not found or lies outside the Case workspaces: ${fileRef}`) };
        }
        artifacts.push({
          kind: 'file',
          ...(pathValue !== '' ? { path: pathValue } : { ref: fileRef }),
          ...(noteValue === '' ? {} : { note: noteValue }),
        });
      } else {
        if (pathValue === '' && refValue === '' && noteValue === '') {
          return { error: failure('EVIDENCE_INVALID', 'artifact must carry path, ref, or note') };
        }
        artifacts.push({
          kind,
          ...(pathValue === '' ? {} : { path: pathValue }),
          ...(refValue === '' ? {} : { ref: refValue }),
          ...(noteValue === '' ? {} : { note: noteValue }),
        });
      }
    }
    return { artifacts };
  }

  /** Normalize one deliver criterion and validate its evidence. */
  async _normalizeDeliverCriterion(caseValue, item, id, text, cache) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { error: failure('INVALID_ARGS', `criterion ${id} must be an object`) };
    }
    const status = item.status;
    if (status !== 'met' && status !== 'partial' && status !== 'unmet') {
      return { error: failure('INVALID_ARGS', `criterion ${id} requires status met, partial, or unmet`) };
    }
    let rawEvidence = item.evidence;
    if (rawEvidence === undefined || rawEvidence === null) rawEvidence = [];
    if (!Array.isArray(rawEvidence)) return { error: failure('EVIDENCE_INVALID', `criterion ${id} evidence must be an array`) };
    if (rawEvidence.length > MAX_DELIVER_ITEMS) return { error: failure('EVIDENCE_INVALID', `criterion ${id} evidence must have at most ${MAX_DELIVER_ITEMS} items`) };
    const evidence = [];
    for (const entry of rawEvidence) {
      const validated = await this._validateEvidence(caseValue, entry, cache);
      if (validated.error !== undefined) return validated;
      evidence.push(validated.evidence);
    }
    if (status === 'met' && evidence.length === 0) {
      return { error: failure('EVIDENCE_REQUIRED', `criterion ${id} is marked met but has no evidence`) };
    }
    let note = '';
    if (item.note !== undefined && item.note !== null) {
      if (typeof item.note !== 'string') return { error: failure('INVALID_ARGS', `criterion ${id} note must be a string`) };
      note = item.note.trim();
      if (note.length > DELIVER_ITEM_MAX_CHARS) return { error: failure('INVALID_ARGS', `criterion ${id} note must be at most ${DELIVER_ITEM_MAX_CHARS} characters`) };
    }
    return { criterion: { id, text, status, evidence, ...(note === '' ? {} : { note }) } };
  }

  /** Validate the criteria array against the Case acceptance criteria. */
  async _validateDeliverCriteria(caseValue, raw, cache) {
    const existing = caseValue.acceptanceCriteria ?? [];
    const existingById = new Map(existing.map((item) => [item.id, item]));
    const normalized = [];
    if (!Array.isArray(raw)) {
      return { error: failure('INVALID_ARGS', 'criteria is required and must be an array') };
    }
    if (existing.length === 0) {
      if (raw.length === 0) {
        return { error: failure('INVALID_ARGS', 'criteria is required and must be a non-empty array') };
      }
      if (raw.length > MAX_CRITERIA) return { error: failure('INVALID_ARGS', `criteria must have at most ${MAX_CRITERIA} items`) };
      const nextAcceptanceCriteria = [];
      for (let position = 0; position < raw.length; position += 1) {
        const item = raw[position];
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          return { error: failure('INVALID_ARGS', 'each criterion must be an object') };
        }
        const text = typeof item.text === 'string' ? item.text.trim() : '';
        if (text === '' || text.length > MAX_CRITERIA_CHARS) {
          return { error: failure('INVALID_ARGS', `criterion ${position + 1} requires text (1-${MAX_CRITERIA_CHARS} characters) when the Case has no acceptance criteria`) };
        }
        const id = `AC${position + 1}`;
        nextAcceptanceCriteria.push({ id, text, source: 'sa' });
        const built = await this._normalizeDeliverCriterion(caseValue, item, id, text, cache);
        if (built.error !== undefined) return built;
        normalized.push(built.criterion);
      }
      return { criteria: normalized, nextAcceptanceCriteria };
    }
    if (raw.length !== existing.length) {
      return { error: failure('CRITERIA_MISMATCH', `criteria must cover exactly the Case acceptance criteria (${existing.map((item) => item.id).join(', ')})`) };
    }
    const seen = new Set();
    for (const item of raw) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        return { error: failure('CRITERIA_MISMATCH', 'each criterion must be an object carrying an acceptance criterion id') };
      }
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (id === '' || !existingById.has(id)) {
        return { error: failure('CRITERIA_MISMATCH', `unknown acceptance criterion id: ${String(item.id)}`) };
      }
      if (seen.has(id)) return { error: failure('CRITERIA_MISMATCH', `duplicate acceptance criterion id: ${id}`) };
      seen.add(id);
    }
    for (const ac of existing) {
      if (!seen.has(ac.id)) return { error: failure('CRITERIA_MISMATCH', `missing acceptance criterion: ${ac.id}`) };
    }
    for (const ac of existing) {
      const item = raw.find((entry) => entry.id === ac.id);
      const built = await this._normalizeDeliverCriterion(caseValue, item, ac.id, ac.text, cache);
      if (built.error !== undefined) return built;
      normalized.push(built.criterion);
    }
    return { criteria: normalized };
  }

  // ── Internal: worker creation and management ───────────────────────────

  /** Derive the worker workspace from the SA cwd or the first target cwd. */
  _deriveWorkerWorkspace({ superagentCwd, targets }) {
    const candidates = [];
    if (typeof superagentCwd === 'string' && superagentCwd !== '') candidates.push(superagentCwd);
    for (const target of targets ?? []) {
      if (typeof target?.cwd === 'string' && target.cwd !== '') candidates.push(target.cwd);
    }
    for (const cwd of candidates) {
      const ws = this.io.workspaceForCwd(cwd);
      if (ws !== undefined) return { workspaceId: ws.id, workerCwd: ws.path, workerWorkspaceTitle: ws.title };
    }
    return null;
  }

  /** Worker workspace from the Case policy, deriving one for owner-created workers if needed. */
  _workerWorkspaceFor(caseValue) {
    const policy = caseValue.policy ?? {};
    if (typeof policy.workerWorkspaceId === 'string' && policy.workerWorkspaceId !== '') {
      const ws = this.io.workspaceById(policy.workerWorkspaceId);
      if (ws !== undefined) return { workspaceId: ws.id, cwd: ws.path, workspaceTitle: ws.title, workspace: ws.title };
    }
    if (typeof policy.workerCwd === 'string' && policy.workerCwd !== '') {
      return {
        cwd: policy.workerCwd,
        workspaceTitle: policy.workerWorkspaceTitle ?? '',
        workspace: policy.workerWorkspaceTitle ?? '',
      };
    }
    const derived = this._deriveWorkerWorkspace({ superagentCwd: caseValue.superagentCwd, targets: caseValue.targets });
    if (derived === null) return null;
    return { workspaceId: derived.workspaceId, cwd: derived.workerCwd, workspaceTitle: derived.workerWorkspaceTitle, workspace: derived.workerWorkspaceTitle };
  }

  /** Current cursor for a Session (before sending); -1 when unavailable. */
  async _cursorOf(sessionId) {
    const state = await this.io.stateOf(sessionId);
    if (Number.isFinite(state?.cursor)) return state.cursor;
    try {
      const page = await this.io.history(sessionId, { maxMessages: 1 });
      return page.cursor;
    } catch {
      return -1;
    }
  }

  /** Remove a worker target from the Case (used when the first followup fails). */
  _removeTarget(caseValue, ref) {
    const index = caseValue.targets.findIndex((target) => target.ref === ref);
    if (index >= 0) caseValue.targets.splice(index, 1);
    if (caseValue.usage?.perTarget !== undefined) delete caseValue.usage.perTarget[ref];
  }

  /**
   * Shared worker spawn pipeline (SA tool + owner Remote):
   * validate → create → resolveAgent → permission pin+verify → rename (best
   * effort) → add participant + ledger → first followup task. Any failure after
   * creation archives the worker so no blank Session is left behind.
   */
  async _spawnWorker(caseValue, { titleInput, taskInput, actor, bypassAllowCreate }) {
    const title = typeof titleInput === 'string' ? titleInput.trim() : '';
    if (title === '' || title.length > TITLE_MAX_CHARS) return failure('INVALID_ARGS', `title is required (1-${TITLE_MAX_CHARS} characters)`);
    const task = typeof taskInput === 'string' ? taskInput.trim() : '';
    if (task === '' || task.length > TASK_MAX_CHARS) return failure('INVALID_ARGS', `task is required (1-${TASK_MAX_CHARS} characters)`);
    if (!bypassAllowCreate && caseValue.policy?.allowCreateSessions !== true) {
      return failure('WORKER_CREATION_DISABLED', 'The user disabled SA-created worker Sessions for this Case; escalate instead');
    }
    const maxWorkers = Math.min(MAX_WORKERS, Number.isFinite(caseValue.policy?.maxWorkers) ? caseValue.policy.maxWorkers : MAX_WORKERS);
    if ((caseValue.workerSeq ?? 0) >= maxWorkers) {
      return failure('WORKER_LIMIT', `At most ${maxWorkers} SA-created workers are allowed per Case`);
    }
    const preset = WORKER_PRESET;
    const permission = WORKER_PERMISSIONS.includes(caseValue.policy?.workerPermission)
      ? caseValue.policy.workerPermission
      : 'workspace-write';
    const workspaceInfo = this._workerWorkspaceFor(caseValue);
    if (workspaceInfo === null) {
      return failure('WORKER_WORKSPACE_REQUIRED', 'No workspace is configured for SA-created workers');
    }
    const createRequest = workspaceInfo.workspaceId !== undefined
      ? { workspaceId: workspaceInfo.workspaceId, agentPreset: preset }
      : { cwd: workspaceInfo.cwd, agentPreset: preset };
    const created = await this.io.createSession(createRequest);
    if (!created.ok) {
      this._auditLedger(caseValue, actor, 'worker-spawn-failed', `WORKER_CREATE_FAILED: ${created.error.code}: ${created.error.message}`);
      return failure('WORKER_CREATE_FAILED', `Could not create worker Session: ${created.error.code}: ${created.error.message}`);
    }
    const sessionId = created.sessionId;
    const actualPreset = created.agentPreset ?? preset;
    const cleanup = async (errorCode, message, reason) => {
      this._audit(caseValue, actor, 'worker-spawn-failed', `${errorCode}: ${message}; reason=${reason}; session=${sessionId}`);
      const archived = await this.io.archiveSession(sessionId, { stopActivity: true });
      if (!archived.ok) {
        this._audit(caseValue, actor, 'worker-cleanup-failed', `${archived.error?.code}: ${archived.error?.message}; session=${sessionId}`);
      }
      this.store.put(caseValue);
      return failure(errorCode, message, { sessionId });
    };

    // Resolve the freshly created worker Agent.
    const resolved = await this.io.resolveAgent(sessionId);
    if (resolved.error !== undefined || resolved.agent === undefined) {
      return await cleanup('WORKER_RESOLVE_FAILED', `Could not resolve the new worker agent: ${resolved.error?.code ?? 'unknown'}`, 'resolve-failed');
    }
    const agent = resolved.agent;

    // Pin the permission preset BEFORE any followup so the first turn runs with it.
    const pp = this._permissionPresets();
    if (pp === undefined || pp === null || typeof pp.set !== 'function') {
      return await cleanup('PERMISSION_UNAVAILABLE', 'The permission preset service is unavailable; refusing to start an unpinned worker', 'permission-unavailable');
    }
    try {
      pp.set(agent.session, permission);
    } catch (error) {
      return await cleanup('PERMISSION_PIN_FAILED', `Could not pin the worker permission: ${error?.code ?? ''} ${error?.message ?? error}`.trim(), 'permission-set-failed');
    }
    let currentPermission;
    try {
      currentPermission = typeof pp.current === 'function' ? pp.current(agent.session) : undefined;
    } catch (error) {
      return await cleanup('PERMISSION_PIN_FAILED', `Could not verify the worker permission: ${error?.message ?? error}`, 'permission-current-failed');
    }
    if (currentPermission !== permission) {
      return await cleanup('PERMISSION_PIN_FAILED', `Worker permission pin failed: expected ${permission}, got ${String(currentPermission)}`, 'permission-mismatch');
    }

    // Best-effort rename; a failure is audited but never blocks the spawn.
    const now = Date.now();
    const requestedTitle = workerTitleFor(caseValue.id, title);
    let actualTitle = requestedTitle;
    try {
      const renamed = await this.io.renameSession(sessionId, requestedTitle);
      if (renamed.ok) {
        actualTitle = renamed.title ?? requestedTitle;
      } else {
        this._audit(caseValue, actor, 'worker-rename-failed', `${renamed.error?.code}: ${renamed.error?.message}; session=${sessionId}`);
      }
    } catch (error) {
      this._audit(caseValue, actor, 'worker-rename-failed', `${String(error?.message ?? error)}; session=${sessionId}`);
    }

    // Allocate the monotonic worker ref and add the participant before sending.
    const sequence = (caseValue.workerSeq ?? 0) + 1;
    const ref = workerRef(sequence);
    const target = {
      ref,
      sessionId,
      title: actualTitle,
      cwd: workspaceInfo.cwd ?? '',
      workspace: workspaceInfo.workspaceTitle ?? workspaceInfo.workspace ?? '',
      ...(workspaceInfo.workspaceId === undefined ? {} : { workspaceId: workspaceInfo.workspaceId }),
      sent: 0,
      awaitAfterSeq: null,
      seenSeq: 0,
      origin: 'sa',
      role: 'worker',
      ownership: 'sa',
      preset: actualPreset,
      permission,
      addedAt: now,
    };
    caseValue.workerSeq = sequence;
    caseValue.targets.push(target);
    caseValue.usage = caseValue.usage ?? { rounds: 0, messagesSent: 0, perTarget: {} };
    caseValue.usage.perTarget = caseValue.usage.perTarget ?? {};
    caseValue.usage.perTarget[ref] = 0;
    this.store.put(caseValue);
    // Make the report tool visible on the worker's very first step (the
    // Agent already exists; Case participation was just established).
    this._emitParticipantsChanged(caseValue.id);

    // First task: agent-message followup with the worker envelope.
    const cursor = await this._cursorOf(sessionId);
    const text = formatWorkerTask({
      caseId: caseValue.id,
      objective: caseValue.objective,
      constraints: caseValue.constraints,
      title,
      task,
    });
    const delivered = await this.io.sendAgentMessage(sessionId, caseValue.superagentSessionId, text);
    if (!delivered.ok) {
      this._removeTarget(caseValue, ref);
      this._audit(caseValue, actor, 'worker-spawn-failed', `WORKER_START_FAILED: ${delivered.error?.code ?? 'send-failed'}: ${delivered.error?.message ?? ''}; ref=${ref}; session=${sessionId}`);
      const archived = await this.io.archiveSession(sessionId, { stopActivity: true });
      if (!archived.ok) {
        this._audit(caseValue, actor, 'worker-cleanup-failed', `${archived.error?.code}: ${archived.error?.message}; session=${sessionId}`);
      }
      this.store.put(caseValue);
      this._emitParticipantsChanged(caseValue.id);
      return failure('WORKER_START_FAILED', `Could not start the worker Session: ${delivered.error?.code ?? 'send-failed'}: ${delivered.error?.message ?? 'unknown error'}`, { sessionId });
    }
    target.awaitAfterSeq = Number.isFinite(cursor) ? cursor : -1;
    target.sent = 1;
    caseValue.usage.messagesSent = (caseValue.usage.messagesSent ?? 0) + 1;
    caseValue.usage.perTarget[ref] = 1;
    caseValue.workersCreated = (caseValue.workersCreated ?? 0) + 1;
    caseValue.usage.workersCreated = caseValue.workersCreated;
    this._markProgress(caseValue);
    this._audit(caseValue, actor, 'worker-create', `${ref}:${sessionId}; title=${truncate(actualTitle, 80)}; preset=${actualPreset}; permission=${permission}; workspace=${workspaceInfo.workspaceId ?? workspaceInfo.cwd ?? 'none'}`);
    this.store.put(caseValue);
    const worker = {
      ref,
      sessionId,
      title: actualTitle,
      preset: actualPreset,
      permission,
      cwd: workspaceInfo.cwd ?? '',
      ...(workspaceInfo.workspaceId === undefined ? {} : { workspaceId: workspaceInfo.workspaceId }),
    };
    return { ok: true, worker, case: await this._viewForCase(caseValue) };
  }

  /** Rename/stop/archive one SA-created worker; refuses user-given Sessions. */
  async _manageWorker(caseValue, { targetRef, action, titleInput, actor }) {
    const target = this._resolveTarget(caseValue, targetRef);
    if (target === undefined) {
      return failure('UNKNOWN_TARGET', 'target must be a Case participant ref (e.g. W1), Session id, or title');
    }
    if (target.origin !== 'sa' || target.ownership !== 'sa' || target.role !== 'worker') {
      return failure('NOT_AUTHORIZED', 'Only SA-created worker Sessions can be managed; user-given Sessions are read/send/wait only');
    }
    if (action !== 'rename' && action !== 'stop' && action !== 'archive') {
      return failure('INVALID_ARGS', 'action must be rename, stop, or archive');
    }
    const summaries = await this.io.listSummaries();
    const archived = this.io.archivedIds();
    const summary = summaries.find((item) => item.sessionId === target.sessionId);
    if (summary === undefined) return failure('TARGET_NOT_FOUND', `Worker Session no longer exists: ${target.sessionId}`);
    const described = this.io.describeSummary(summary, { archived, index: this.io.workspaceIndex().index });
    if (!described.ordinary) return failure('TARGET_NOT_ORDINARY', `Worker Session is no longer an ordinary Session: ${target.sessionId}`);
    if (described.archived) return failure('TARGET_ARCHIVED', `Worker Session is archived: ${target.sessionId}`);
    const now = Date.now();

    if (action === 'rename') {
      const purpose = typeof titleInput === 'string' ? titleInput.trim() : '';
    if (purpose === '' || purpose.length > TITLE_MAX_CHARS) return failure('INVALID_ARGS', `title is required for rename (1-${TITLE_MAX_CHARS} characters)`);
      const nextTitle = workerTitleFor(caseValue.id, purpose);
      const renamed = await this.io.renameSession(target.sessionId, nextTitle);
      if (!renamed.ok) {
        this._audit(caseValue, actor, 'worker-rename-failed', `${target.ref}: ${renamed.error?.code}: ${renamed.error?.message}`);
        this.store.put(caseValue);
        return failure('RENAME_FAILED', `Could not rename worker ${target.ref}: ${renamed.error?.code ?? 'unknown'}: ${renamed.error?.message ?? ''}`);
      }
      target.title = renamed.title ?? nextTitle;
      this._audit(caseValue, actor, 'worker-rename', `${target.ref}:${target.sessionId}; title=${truncate(target.title, 80)}`);
      this._markProgress(caseValue);
      this.store.put(caseValue);
      const refreshedArchived = this.io.archivedIds();
      return {
        ok: true,
        action: 'rename',
        title: target.title,
        target: this._targetPublic(target, summaries, refreshedArchived),
        case: await this._viewForCase(caseValue, { summaries, archived: refreshedArchived }),
      };
    }

    if (action === 'stop') {
      const agent = this._liveAgent(target.sessionId);
      let running = described.running;
      if (agent !== undefined && typeof agent.cancel === 'function') {
        try {
          agent.cancel({ kind: 'user' }, { keepInbox: false });
        } catch (error) {
          this._audit(caseValue, actor, 'worker-stop-failed', `${target.ref}: ${String(error?.message ?? error)}`);
          this.store.put(caseValue);
          return failure('STOP_FAILED', `Could not stop worker ${target.ref}: ${String(error?.message ?? error)}`);
        }
        if (typeof agent.whenIdle === 'function') {
          try {
            await Promise.race([
              agent.whenIdle().catch(() => {}),
              new Promise((resolve) => {
                const timer = setTimeout(resolve, 500);
                timer.unref?.();
              }),
            ]);
          } catch {
            // best effort wait
          }
        }
        const state = await this.io.stateOf(target.sessionId);
        running = state !== undefined && typeof state.running === 'boolean' ? state.running : false;
      } else if (agent === undefined) {
        // A cold worker is not running; nothing live to cancel.
        running = false;
      }
      this._audit(caseValue, actor, 'worker-stop', `${target.ref}:${target.sessionId}; running=${running}`);
      this._markProgress(caseValue);
      this.store.put(caseValue);
      return {
        ok: true,
        action: 'stop',
        running,
        target: this._targetPublic(target, summaries, archived),
        case: await this._viewForCase(caseValue, { summaries, archived }),
      };
    }

    // archive: never deletes; the workspace archive set is the source of truth.
    const archivedResult = await this.io.archiveSession(target.sessionId, { stopActivity: true });
    if (!archivedResult.ok) {
      this._audit(caseValue, actor, 'worker-archive-failed', `${target.ref}: ${archivedResult.error?.code}: ${archivedResult.error?.message}`);
      this.store.put(caseValue);
      return failure('ARCHIVE_FAILED', `Could not archive worker ${target.ref}: ${archivedResult.error?.code ?? 'unknown'}: ${archivedResult.error?.message ?? ''}`);
    }
    target.archivedAt = now;
    this._audit(caseValue, actor, 'worker-archive', `${target.ref}:${target.sessionId}`);
    this._markProgress(caseValue);
    this.store.put(caseValue);
    const refreshedArchived = this.io.archivedIds();
    return {
      ok: true,
      action: 'archive',
      archived: true,
      target: this._targetPublic(target, summaries, refreshedArchived),
      case: await this._viewForCase(caseValue, { summaries, archived: refreshedArchived }),
    };
  }

  /** Archive every unarchived SA-created worker (best effort, used on approval). */
  async _archiveCaseWorkers(caseValue, { reason = 'delivery-approved' } = {}) {
    const archived = [];
    const failed = [];
    for (const target of caseValue.targets) {
      if (target.origin !== 'sa' || target.role !== 'worker') continue;
      if (Number.isFinite(target.archivedAt)) continue;
      const result = await this.io.archiveSession(target.sessionId, { stopActivity: true });
      if (result.ok) {
        target.archivedAt = Date.now();
        archived.push(target.ref);
        this._audit(caseValue, 'user', 'worker-archive', `${target.ref}:${target.sessionId}; reason=${reason}`);
      } else {
        failed.push(target.ref);
        this._audit(caseValue, 'user', 'worker-archive-failed', `${target.ref}: ${result.error?.code}: ${result.error?.message}`);
      }
    }
    return { archived, failed };
  }

  // ── Internal: participants and budgets ─────────────────────────────────

  /** Apply token/round budgets before sending to a target set (legacy only). */
  _checkMessageBudget(caseValue, targets) {
    if (caseValue.usage.messagesSent + targets.length > caseValue.budget.maxMessages) {
      return failure('MESSAGE_BUDGET', `Message budget exhausted (${caseValue.budget.maxMessages}); ask the user or finalize no_consensus`);
    }
    for (const target of targets) {
      const sent = caseValue.usage.perTarget[target.ref] ?? 0;
      if (sent + 1 > caseValue.budget.maxMessagesPerTarget) {
        return failure('TARGET_MESSAGE_BUDGET', `Target ${target.ref} already received ${sent} messages (limit ${caseValue.budget.maxMessagesPerTarget})`);
      }
    }
    return undefined;
  }

  /** Send one envelope to each target, capturing the cursor before each send. */
  async _sendTargets(caseValue, targets, message, { round, proposalId, conditions }) {
    const summaries = await this.io.listSummaries();
    const archived = this.io.archivedIds();
    const byId = new Map(summaries.map((item) => [item.sessionId, item]));
    for (const target of targets) {
      const summary = byId.get(target.sessionId);
      const described = summary === undefined ? undefined : this.io.describeSummary(summary, { archived, index: this.io.workspaceIndex().index });
      if (described === undefined || !described.ordinary) {
        return failure('TARGET_UNAVAILABLE', `Target ${target.ref} is not an ordinary Session: ${target.sessionId}`);
      }
      if (described.archived) return failure('TARGET_ARCHIVED', `Target ${target.ref} is archived: ${target.sessionId}`);
    }
    const sent = [];
    for (const target of targets) {
      let cursor;
      const state = await this.io.stateOf(target.sessionId);
      if (Number.isFinite(state?.cursor)) cursor = state.cursor;
      if (cursor === undefined) {
        const page = await this.io.history(target.sessionId, { maxMessages: 1 });
        cursor = page.cursor;
      }
      const text = formatOutboundMessage({
        caseId: caseValue.id,
        round,
        message,
        proposalId,
        conditions,
        reportHint: modeOf(caseValue) === 'secretary',
      });
      const result = await this.io.sendAgentMessage(
        target.sessionId,
        caseValue.superagentSessionId,
        text,
      );
      if (!result.ok) {
        this._audit(caseValue, 'superagent', 'send-failed', `${target.ref}:${result.error?.code ?? 'unknown'}`);
        return failure(result.error?.code ?? 'SEND_FAILED', `Could not send to ${target.ref}: ${result.error?.message ?? 'unknown error'}`);
      }
      target.awaitAfterSeq = Number.isFinite(cursor) ? cursor : -1;
      target.sent = (target.sent ?? 0) + 1;
      caseValue.usage = caseValue.usage ?? { rounds: 0, messagesSent: 0, perTarget: {} };
      caseValue.usage.messagesSent = (caseValue.usage.messagesSent ?? 0) + 1;
      caseValue.usage.perTarget = caseValue.usage.perTarget ?? {};
      caseValue.usage.perTarget[target.ref] = target.sent;
      sent.push({ ref: target.ref, sessionId: target.sessionId, messageId: result.messageId });
    }
    if (sent.length > 0) this._markProgress(caseValue);
    return { ok: true, sent };
  }

  /** Wait on each target after its last send/proposal cursor. */
  async _waitTargets(caseValue, targets, timeoutMs, signal) {
    const replies = [];
    const pending = [];
    const inputRequired = [];
    const errors = [];
    let aborted = false;
    await Promise.all(targets.map(async (target) => {
      if (!Number.isFinite(target.awaitAfterSeq)) {
        errors.push({ ref: target.ref, error: 'NO_PENDING', message: 'No message has been sent to this target yet' });
        return;
      }
      try {
        const waited = await this.io.waitFor(target.sessionId, {
          afterSeq: target.awaitAfterSeq,
          timeoutMs,
          superagentSessionId: caseValue.superagentSessionId,
          maxMessages: 200,
          ...(signal === undefined ? {} : { signal }),
        });
        // Only assistant output produced AFTER our own message is a reply.
        // A running target may emit its in-flight turn after the send cursor
        // but before it dequeues our follow-up; never attribute that to us.
        const afterTrigger = await this._repliesAfterTrigger(caseValue, target);
        // Return full reply text. Only the number of messages is capped; no
        // per-message or total character limit applies (fine-grained reports
        // must not be cut off).
        const bounded = boundMessages(afterTrigger.replies, { maxMessages: 200, maxChars: Infinity, maxMessageChars: Infinity });
        if (waited.reason === 'input-required') {
          this._noteSeen(target, bounded.messages);
          inputRequired.push({
            ref: target.ref,
            sessionId: target.sessionId,
            pendingInput: waited.state?.pendingInput ?? [],
            replies: bounded.messages,
          });
          return;
        }
        if (bounded.messages.length > 0) {
          this._noteSeen(target, bounded.messages);
          replies.push({
            ref: target.ref,
            sessionId: target.sessionId,
            reason: waited.reason,
            messages: bounded.messages,
            omitted: bounded.omitted,
            truncated: bounded.truncated,
          });
          return;
        }
        pending.push({
          ref: target.ref,
          sessionId: target.sessionId,
          reason: afterTrigger.triggered ? 'waiting' : 'queued',
          truncated: waited.truncated,
        });
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) {
          aborted = true;
          return;
        }
        errors.push({ ref: target.ref, error: 'WAIT_FAILED', message: String(error?.message ?? error) });
      }
    }));
    if (aborted) {
      const error = new Error('Wait was cancelled');
      error.code = 'ABORTED';
      throw error;
    }
    replies.sort((left, right) => left.ref.localeCompare(right.ref));
    pending.sort((left, right) => left.ref.localeCompare(right.ref));
    inputRequired.sort((left, right) => left.ref.localeCompare(right.ref));
    if (replies.length > 0) this._markProgress(caseValue);
    return {
      replies,
      pending,
      inputRequired,
      ...(errors.length > 0 ? { errors } : {}),
    };
  }

  /** Record the newest seen seq for a target (progress only on replies, not timeouts). */
  _noteSeen(target, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return;
    const maxSeq = messages.reduce((max, message) => Math.max(max, Number.isFinite(message?.seq) ? message.seq : 0), 0);
    if (maxSeq > (Number.isFinite(target.seenSeq) ? target.seenSeq : 0)) target.seenSeq = maxSeq;
  }

  /** Shared wait path: wait, then auto-pause secretary Cases when a target needs the user. */
  async _waitForTargets(caseValue, targets, timeoutMs, signal) {
    const pendingTargets = () => targets.map((target) => ({
      ref: target.ref,
      sessionId: target.sessionId,
      reason: 'waiting',
    }));

    // Deliver reports that arrived before the wait started without blocking.
    const queuedReports = this._takeUnseenReports(caseValue);
    if (queuedReports.length > 0) {
      this.store.put(caseValue);
      return { replies: [], pending: pendingTargets(), inputRequired: [], reports: queuedReports, earlyReport: true };
    }

    // Race the target waits against a proactive report. A report resolves SA's
    // wait even while the target is still running and has not ended its turn.
    const controller = new AbortController();
    let externalAborted = false;
    const onExternalAbort = () => {
      externalAborted = true;
      controller.abort(signal?.reason ?? new Error('Wait was cancelled'));
    };
    if (signal?.aborted) controller.abort(signal.reason);
    else if (signal !== undefined) signal.addEventListener('abort', onExternalAbort, { once: true });

    let reportResolve;
    const reportPromise = new Promise((resolve) => { reportResolve = resolve; });
    const removeWaiter = this._addReportWaiter(caseValue.id, reportResolve);
    const waitPromise = this._waitTargets(caseValue, targets, timeoutMs, controller.signal)
      .then((value) => ({ kind: 'wait', value }))
      .catch((error) => ({ kind: 'error', error }));

    let first;
    try {
      first = await Promise.race([
        waitPromise,
        reportPromise.then((report) => ({ kind: 'report', value: report })),
      ]);
    } finally {
      removeWaiter();
      if (signal !== undefined) signal.removeEventListener('abort', onExternalAbort);
    }

    if (first.kind === 'report') {
      // Stop waiting on targets; collect the report(s) in full. The reporter
      // may still be running and will report again or reply when done.
      controller.abort();
      await waitPromise.catch(() => {});
      const unseen = this._takeUnseenReports(caseValue);
      const reports = unseen.length > 0 ? unseen : [first.value];
      this.store.put(caseValue);
      return {
        replies: [],
        pending: pendingTargets(),
        inputRequired: [],
        reports,
        earlyReport: true,
        ...(externalAborted ? { interrupted: true } : {}),
      };
    }

    if (first.kind === 'error') {
      if (externalAborted || signal?.aborted || isAbortError(first.error)) {
        const error = new Error('Wait was cancelled');
        error.code = 'ABORTED';
        throw error;
      }
      throw first.error;
    }

    const waited = first.value;
    if (modeOf(caseValue) === 'secretary' && waited.inputRequired.length > 0) {
      await this._pauseForInputRequired(caseValue, waited.inputRequired);
      waited.pausedForUser = true;
    }
    // Include any report that arrived in the same instant the target finished.
    const unseen = this._takeUnseenReports(caseValue);
    if (unseen.length > 0) waited.reports = unseen;
    this.store.put(caseValue);
    return waited;
  }

  /**
   * Auto-pause a secretary Case when any target reports input-required. The
   * user handles the target's approval/question and clicks resume; SA never
   * answers for the target.
   */
  async _pauseForInputRequired(caseValue, inputRequired) {
    const targets = inputRequired.map((item) => {
      const target = caseValue.targets.find((entry) => entry.ref === item.ref)
        ?? caseValue.targets.find((entry) => entry.sessionId === item.sessionId);
      return { ref: item.ref, title: target?.title ?? item.ref };
    });
    caseValue.status = 'awaiting_user';
    caseValue.pausedReason = null;
    caseValue.pending = {
      kind: 'input_required',
      reason: 'input_required',
      targets,
      summary: `目标 ${targets.map((target) => `${target.ref}(${target.title})`).join('、')} 需要你处理审批/输入；处理后在面板点「继续」。`,
    };
    this._audit(caseValue, 'superagent', 'input-required', `targets=${targets.map((target) => target.ref).join(',')}; pending=${inputRequired.map((item) => (item.pendingInput ?? []).join('|')).join(',')}`);
    this.store.put(caseValue);
    const agent = await this._agentForCase(caseValue);
    if (agent !== undefined) {
      const paused = this._pauseGoalSync(caseValue, agent);
      if (paused.action !== 'paused' && paused.action !== 'already' && paused.action !== 'missing') {
        this._audit(caseValue, 'system', 'goal-pause-failed', `input-required: action=${paused.action ?? 'failed'}`);
      }
      this.store.put(caseValue);
    }
    return caseValue.pending;
  }

  /** Assistant replies from one target strictly after its last send cursor. */
  async _assistantRepliesAfter(caseValue, target) {
    if (!Number.isFinite(target.awaitAfterSeq)) {
      return { error: failure('NO_PENDING', 'No message has been sent to this target yet') };
    }
    const afterTrigger = await this._repliesAfterTrigger(caseValue, target);
    if (!afterTrigger.triggered) {
      return { error: failure('NO_REPLY_YET', 'The target has not processed the superagent message yet; wait and try again') };
    }
    return { messages: afterTrigger.replies };
  }

  /**
   * Assistant messages strictly after the superagent's own last message in the
   * target's log. This distinguishes a real reply from an in-flight turn that
   * completed after our send cursor but before the queued follow-up started.
   */
  async _repliesAfterTrigger(caseValue, target) {
    // A long worker turn can contain hundreds of tool events; read deep enough
    // to find our trigger message instead of assuming it is in the last 60.
    const page = await this.io.history(target.sessionId, { maxMessages: 5000 });
    const messages = extractTranscript(page.records, {
      superagentSessionId: caseValue.superagentSessionId,
      afterSeq: target.awaitAfterSeq,
    });
    let triggerIndex = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'user' && messages[index].from === 'superagent') {
        triggerIndex = index;
        break;
      }
    }
    if (triggerIndex < 0) return { triggered: false, replies: [] };
    const triggerSeq = messages[triggerIndex].seq;
      // Stop at the next human message: if the user intervened in the target
      // Session, a later assistant turn may answer the user rather than
      // Superagent. Environment snapshots (runtime-context/time-context) are
      // not human input; extractTranscript already drops them, and a different
      // agent's message is not the human taking over either.
      const replies = [];
      for (const message of messages.slice(triggerIndex + 1)) {
        // Stop only at a human message. A later SA message would be a newer
        // trigger (we already picked the last one); other agent messages are not
        // the human taking over the Session.
        if (message.role === 'user' && message.from === 'user') break;
      if (message.role === 'assistant') replies.push(message);
    }
    return {
      triggered: true,
      triggerSeq,
      replies,
    };
  }

  /** Current authoritative target metadata; rejects missing/non-ordinary/archived targets. */
  async _currentTarget(target) {
    const summaries = await this.io.listSummaries();
    const archived = this.io.archivedIds();
    const { index } = this.io.workspaceIndex();
    const summary = summaries.find((item) => item.sessionId === target.sessionId);
    if (summary === undefined) return { error: failure('TARGET_NOT_FOUND', `Target ${target.ref} no longer exists`) };
    const described = this.io.describeSummary(summary, { archived, index });
    if (!described.ordinary) return { error: failure('TARGET_NOT_ORDINARY', `Target ${target.ref} is no longer an ordinary Session`) };
    if (described.archived) return { error: failure('TARGET_ARCHIVED', `Target ${target.ref} is archived`) };
    return { described };
  }

  /** Resolve one model-supplied target reference within the fixed Case. */
  _resolveTarget(caseValue, ref) {
    if (typeof ref !== 'string') return undefined;
    const value = ref.trim();
    if (value === '') return undefined;
    const upper = value.toUpperCase();
    const byRef = (caseValue.targets ?? []).find((target) => String(target.ref).toUpperCase() === upper);
    if (byRef !== undefined) return byRef;
    const label = value.match(/^([A-P]|W\d+)(?:\s|\(|:|$)/i)?.[1]?.toUpperCase();
    if (label !== undefined) {
      const byLabel = (caseValue.targets ?? []).find((target) => String(target.ref).toUpperCase() === label);
      if (byLabel !== undefined) return byLabel;
    }
    const byId = (caseValue.targets ?? []).find((target) => target.sessionId === value);
    if (byId !== undefined) return byId;
    const lowered = value.toLowerCase();
    return (caseValue.targets ?? []).find((target) => String(target.title ?? '').toLowerCase() === lowered);
  }

  /** Resolve a non-empty target array without duplicates. */
  _resolveTargets(caseValue, refs) {
    if (!Array.isArray(refs) || refs.length === 0) return failure('INVALID_ARGS', 'targets must be a non-empty array of target refs');
    const targets = [];
    for (const ref of refs) {
      const target = this._resolveTarget(caseValue, ref);
      if (target === undefined) return failure('UNKNOWN_TARGET', `Unknown target: ${String(ref)}`);
      if (targets.some((item) => item.ref === target.ref)) continue;
      targets.push(target);
    }
    return { targets };
  }

  /** The open Case holding `sessionId`, expiring stale legacy Cases first. */
  _activeCaseForTarget(sessionId) {
    for (const item of this.store.list()) {
      if (!isOpenStatus(item.status)) continue;
      if (!item.targets.some((target) => target.sessionId === sessionId)) continue;
      this._expireIfNeeded(item);
      if (isOpenStatus(item.status)) return item;
    }
    return undefined;
  }

  /** Find the caller's Case; optionally allow awaiting/paused/terminal states. */
  _caseForCaller(caller, { allowAwaiting = false, allowTerminal = false, allowPaused = false } = {}) {
    if (caller === null || typeof caller !== 'object' || typeof caller.id !== 'string') {
      return { error: failure('TOOL_CONTEXT_UNAVAILABLE', 'Superagent tools require a calling Agent') };
    }
    const caseValue = this.store.latestForSuperagent(caller.id);
    if (caseValue === undefined) {
      return {
        error: failure('NO_CASE', 'No Case exists for this Session. Use superagent_status for candidates and propose a Case with superagent_request_case, or ask the user to open the Superagent panel.'),
      };
    }
    this._expireIfNeeded(caseValue);
    if (allowTerminal) return { caseValue };
    if (caseValue.status === 'expired') return { error: failure('CASE_EXPIRED', 'This Case expired; ask the user to create a new one') };
    if (caseValue.status === 'awaiting_user') {
      if (allowAwaiting) return { caseValue };
      return { error: failure('AWAITING_USER', 'The user is being asked to decide or handle an item; do not send more messages or change the Case until they resume') };
    }
    if (caseValue.status === 'paused') {
      if (allowPaused) return { caseValue };
      return { error: failure('CASE_NOT_ACTIVE', 'This Case is paused; wait for the user to resume it') };
    }
    if (caseValue.status !== 'active') {
      return { error: failure('CASE_FINAL', `This Case is ${caseValue.status}; no further actions are allowed`) };
    }
    return { caseValue };
  }

  /** User approval/rejection of a pending delivery, agreement or no-consensus record. */
  async _decideAgreement(request, decision) {
    const caseId = request?.caseId;
    const hash = request?.hash;
    if (typeof caseId !== 'string' || caseId === '') return failure('INVALID_ARGS', 'caseId is required');
    if (typeof hash !== 'string' || hash === '') return failure('INVALID_ARGS', 'hash is required');
    const caseValue = this.store.get(caseId);
    if (caseValue === undefined) return failure('CASE_NOT_FOUND', 'Case not found');
    this._expireIfNeeded(caseValue);
    if (caseValue.status !== 'awaiting_user' || caseValue.pending === null) {
      return failure('NOT_AWAITING_USER', `Case is not awaiting a user decision (status: ${caseValue.status})`);
    }
    const pending = caseValue.pending;
    const mode = modeOf(caseValue);
    const decidable = pending.kind === 'delivery' || pending.kind === 'agreement' || pending.kind === 'no_consensus';
    if (!decidable) {
      return failure('INVALID_PENDING', `Pending item (${pending.kind}) cannot be approved or rejected; use resumeCase or requestChanges`);
    }
    if (pending.hash !== hash) {
      return failure('HASH_MISMATCH', 'The pending result changed; refresh and review the current version');
    }
    const at = Date.now();
    if (mode === 'secretary' && pending.kind === 'delivery') {
      return await this._decideDelivery(caseValue, pending, decision, request, at);
    }
    if (pending.kind !== 'agreement' && pending.kind !== 'no_consensus') {
      return failure('INVALID_PENDING', `Pending item (${pending.kind}) cannot be approved or rejected; use resumeCase or requestChanges`);
    }
    const feedback = typeof request?.feedback === 'string' ? request.feedback.trim() : '';
    if (caseValue.agreement !== null && caseValue.agreement !== undefined) {
      caseValue.agreement.userDecision = {
        decision,
        at,
        ...(feedback === '' ? {} : { feedback: truncate(feedback, FEEDBACK_MAX_CHARS) }),
      };
    }
    if (feedback !== '') {
      caseValue.feedback = [
        ...(caseValue.feedback ?? []),
        { at, revision: caseValue.revision ?? 0, decision: decision === 'approved' ? 'approved' : 'rejected', text: truncate(feedback, FEEDBACK_MAX_CHARS) },
      ];
    }
    caseValue.pending = null;
    caseValue.pausedReason = null;
    if (decision === 'approved') {
      caseValue.status = pending.kind === 'no_consensus' ? 'closed' : 'confirmed';
    } else {
      caseValue.status = 'rejected';
    }
    this._audit(caseValue, 'user', decision === 'approved' ? 'approveAgreement' : 'rejectAgreement', `${pending.kind}; hash=${hash.slice(0, 12)}; mode=${mode}`);
    this.store.put(caseValue);
    if (mode === 'secretary') {
      await this._completeGoalForCase(caseValue);
      this.store.put(caseValue);
    }
    this._emitParticipantsChanged(caseValue.id);
    return { ok: true, case: await this._viewForCase(caseValue) };
  }

  /** Decide a pending secretary delivery (accept/reject). */
  async _decideDelivery(caseValue, pending, decision, request, at) {
    const feedback = typeof request?.feedback === 'string' ? request.feedback.trim() : '';
    const revision = (caseValue.revisions ?? []).find((item) => item.revision === pending.revision)
      ?? (caseValue.revisions ?? [])[caseValue.revisions.length - 1];
    if (revision !== undefined) {
      revision.userDecision = {
        decision: decision === 'approved' ? 'approved' : 'rejected',
        at,
        ...(feedback === '' ? {} : { feedback: truncate(feedback, FEEDBACK_MAX_CHARS) }),
      };
    }
    caseValue.pending = null;
    caseValue.pausedReason = null;
    if (decision === 'approved') {
      caseValue.status = 'confirmed';
      if (feedback !== '') {
        caseValue.feedback = [
          ...(caseValue.feedback ?? []),
          { at, revision: pending.revision, decision: 'approved', text: truncate(feedback, FEEDBACK_MAX_CHARS) },
        ];
      }
      this._audit(caseValue, 'user', 'approveAgreement', `delivery revision=${pending.revision}; hash=${pending.hash.slice(0, 12)}`);
      this.store.put(caseValue);
      await this._completeGoalForCase(caseValue);
      // Default: archive SA-created workers after acceptance (best effort; failures are audited but do not block).
      const archived = await this._archiveCaseWorkers(caseValue, { reason: 'delivery-approved' });
      if (archived.archived.length > 0 || archived.failed.length > 0) {
        this._audit(caseValue, 'user', 'archive-workers', `archived=${archived.archived.join(',') || 'none'}; failed=${archived.failed.join(',') || 'none'}`);
      }
      this.store.put(caseValue);
      this._emitParticipantsChanged(caseValue.id);
      return { ok: true, case: await this._viewForCase(caseValue) };
    }
    caseValue.status = 'rejected';
    if (feedback !== '') {
      caseValue.feedback = [
        ...(caseValue.feedback ?? []),
        { at, revision: pending.revision, decision: 'rejected', text: truncate(feedback, FEEDBACK_MAX_CHARS) },
      ];
    }
    this._audit(caseValue, 'user', 'rejectAgreement', `delivery revision=${pending.revision}; hash=${pending.hash.slice(0, 12)}`);
    this.store.put(caseValue);
    await this._completeGoalForCase(caseValue);
    this.store.put(caseValue);
    this._emitParticipantsChanged(caseValue.id);
    return { ok: true, case: await this._viewForCase(caseValue) };
  }

  /** Stop the current turn of a live Agent (optionally discarding its inbox). */
  _cancelAgentTurn(agent, { keepInbox = false } = {}) {
    try {
      if (agent !== null && typeof agent === 'object' && typeof agent.cancel === 'function') {
        agent.cancel({ kind: 'user' }, { keepInbox });
        return true;
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] agent cancel failed: ${String(error)}`);
    }
    return false;
  }

  /** Cancel running turns of SA-created workers only; user-given Sessions are untouched. */
  _cancelWorkerTurns(caseValue) {
    const cancelled = [];
    for (const target of caseValue.targets ?? []) {
      if (target.origin !== 'sa' || target.role !== 'worker') continue;
      const agent = this._liveAgent(target.sessionId);
      if (agent === undefined) continue;
      try {
        if (agent.status === 'running' || agent.status === undefined) {
          this._cancelAgentTurn(agent, { keepInbox: false });
          cancelled.push(target.ref);
        }
      } catch {
        // best effort: revocation never fails because a worker cancel failed
      }
    }
    if (cancelled.length > 0) this._audit(caseValue, 'user', 'worker-cancel', `revoke; refs=${cancelled.join(',')}`);
    return cancelled;
  }

  /** Expire an open legacy Case once its TTL passes; records an audit line. */
  _expireIfNeeded(caseValue) {
    if (modeOf(caseValue) === 'secretary') return false;
    if (caseValue.status !== 'active' && caseValue.status !== 'awaiting_user') return false;
    if (!Number.isFinite(caseValue.expiresAt)) return false;
    if (Date.now() <= caseValue.expiresAt) return false;
    caseValue.status = 'expired';
    caseValue.pending = null;
    this._audit(caseValue, 'system', 'expire', `expiresAt=${new Date(caseValue.expiresAt).toISOString()}`);
    this.store.put(caseValue);
    this._emitParticipantsChanged(caseValue.id);
    return true;
  }

  /** Append one audit entry to the Case and the durable JSONL ledger. */
  _audit(caseValue, actor, action, details) {
    const entry = {
      ts: Date.now(),
      actor,
      action,
      details: truncate(typeof details === 'string' ? details : JSON.stringify(details ?? {}), 500),
    };
    caseValue.audit = [...(caseValue.audit ?? []), entry].slice(-1000);
    caseValue.updatedAt = entry.ts;
    try {
      this.store.appendAudit({ caseId: caseValue.id, ...entry });
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] could not append audit line: ${String(error)}`);
    }
  }

  /** Append one audit entry to the durable JSONL ledger only (no Case mutation). */
  _auditLedger(caseValue, actor, action, details) {
    const entry = {
      ts: Date.now(),
      actor,
      action,
      details: truncate(typeof details === 'string' ? details : JSON.stringify(details ?? {}), 500),
    };
    try {
      this.store.appendAudit({ caseId: caseValue.id, ...entry });
    } catch (error) {
      this.ctx.logger?.warn?.(`[superagent] could not append audit line: ${String(error)}`);
    }
  }
}

// Plain JavaScript has no decorator syntax; apply the same Remote metadata the
// existing profile plugins use so the Gateway generates the client methods.
const instanceInitializers = [];
for (const methodName of [
  'state',
  'marks',
  'createCase',
  'decideCaseRequest',
  'approveAgreement',
  'rejectAgreement',
  'revokeCase',
  'requestChanges',
  'pauseCase',
  'resumeCase',
  'addTargets',
  'removeParticipant',
  'upgradeCase',
  'createWorker',
]) {
  Remote(methodName)(SuperagentService.prototype[methodName], {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    access: {
      has: (target) => methodName in target,
      get: (target) => target[methodName],
    },
    addInitializer(initializer) { instanceInitializers.push(initializer); },
  });
}

export default SuperagentService;

/**
 * Minimal real-Cordis mock Host for offline Superagent tests (v0.2).
 *
 * It models the Host seams the coordinator actually uses:
 *   - sessionController.list/state/events/wait/resolveAgent/create/rename/cancel
 *   - Agent.followup/steer/cancel/status/whenIdle + agent-message sources
 *   - sessionQuery.readSession/listSessions
 *   - workspaceRegistry.list/get/archiveSession/unarchiveSession + archive set
 *   - agentPresets.presetForSession
 *   - permissionPresets.set/current (injectable failure)
 *   - goals.get/create/edit/pause/resume/complete/block/clear/disarm + events
 *   - agents.get(sessionId) (live Agent registry)
 *
 * No real session files or credentials are touched.
 *
 * Test control surface (per `createMockHost()` return value `host`):
 *   host.calls:
 *     followup[], steer[], list, wait, resolveAgent,
 *     create[], rename[], cancel[], archive[], unarchive[],
 *     permissionSet[], waitLog[], agentCancel[], ops[], goalEvents[]
 *     - `ops` is an ordered log: create/resolveAgent/permissionSet/rename/
 *       followup/cancel/archive/wait (plus `goal:<op>` entries from the goal
 *       service). A spawn order looks like:
 *       create -> resolveAgent -> permissionSet -> rename -> resolveAgent ->
 *       followup (the second resolveAgent comes from sendAgentMessage).
 *   host.goals: get/create/edit/pause/resume/complete/block/clear/disarm,
 *     advanceRound(sessionId, n=1), set(sessionId, patch|null), emit(sessionId,
 *     {kind, ...}), calls[].
 *     - goals.failCreate = 'CODE' | true (one-shot); goals.failResume/failPause.
 *     - set(sessionId, {phase, roundsStarted, maxGoalRounds, activation,
 *       objective, id, revision, blockedReason}) mutates state without events.
 *     - emit(sessionId, {kind:'pause'|'resume'|'clear'|'edit'|'complete'|
 *       'block', objective?, maxGoalRounds?}) applies the matching state change
 *       and fires BOTH goal/activation-changed (if activation changed) and
 *       goal/changed, like the real GoalBar/GoalService.
 *   host.permissionPresets: set(session, name)/current(session)/calls[],
 *     failSet (boolean), failCurrent (boolean -> current returns 'read-only').
 *   host.agents: {get(sessionId)}; host.setLive(sessionId, bool).
 *   host.failNext: one-shot injection object, consumed on first use:
 *     {create, resolve, followup, rename, archive, permissionSet,
 *      permissionCurrent, goalCreate, goalPause, goalResume}
 *     value `true` -> generic failure; string -> error code.
 *   host.controls: persistent knobs:
 *     {createError, renameError, archiveError, cancelError, permissionSetError,
 *      permissionCurrentOverride, nextSessionId, createDefaults:{autoReply?,
 *      running?, blank?, live?, inputRequired?}, goalEvents:true}
 *   host.addWorkspace({id,title,path}); host.workspaces;
 *   host.setArchived(ids); host.records (Map); host.addSession(id, opts):
 *     opts: title,cwd,origin,parentSessionId,agentPreset,projectionAgentPreset,
 *           blank,running,inputRequired,autoReply,inFlightReply,reply,
 *           resolveFail,followupFail,live,permission,workspaceId
 *   host.emitGoalChanged(sessionId, change) / host.emitActivationChanged(
 *     sessionId, goal?) for manual event injection.
 */
import { Context } from '@deepseek-ai/cordis';

/** Extract plain text from a `createUserMessage` message. */
export function messageText(message) {
  return (message?.content ?? [])
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

/** Build an Error carrying a stable code. */
function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/** Normalize a Session title the way the host title service does. */
function normalizeTitle(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * Build a mock Host context.
 * @param {{ cwd?: string, workspaceTitle?: string, workspaces?: Array<{id:string,title?:string,path:string}>, without?: string[] }} [options]
 */
export function createMockHost({ cwd = 'C:\\mock\\main', workspaceTitle = 'Main Workspace', workspaces: seedWorkspaces, without = [] } = {}) {
  const records = new Map();
  const calls = {
    followup: [],
    steer: [],
    list: 0,
    wait: 0,
    resolveAgent: 0,
    reconciled: [],
    create: [],
    rename: [],
    cancel: [],
    archive: [],
    unarchive: [],
    permissionSet: [],
    waitLog: [],
    agentCancel: [],
    goalEvents: [],
    ops: [],
  };
  const controls = {
    createError: null,
    renameError: null,
    archiveError: null,
    cancelError: null,
    permissionSetError: null,
    permissionCurrentOverride: null,
    nextSessionId: null,
    createDefaults: null,
    goalEvents: true,
  };
  const failNext = {};
  let clock = Date.now() - 60_000;
  let createSequence = 0;
  let goalSequence = 0;

  /** Consume a one-shot failure injection; returns an error code or undefined. */
  function consumeFail(name) {
    if (!Object.prototype.hasOwnProperty.call(failNext, name)) return undefined;
    const value = failNext[name];
    if (value === false || value === undefined || value === null) return undefined;
    delete failNext[name];
    return value === true ? 'INJECTED_FAILURE' : String(value);
  }

  function pushOp(entry) {
    calls.ops.push({ at: Date.now(), ...entry });
  }

  const workspaces = [];
  function addWorkspace({ id, title, path: workspacePath }) {
    if (typeof id !== 'string' || id === '' || typeof workspacePath !== 'string' || workspacePath === '') {
      throw new Error('addWorkspace requires {id, path}');
    }
    const row = { id, title: title ?? id, path: workspacePath, sessionIds: [] };
    workspaces.push(row);
    return row;
  }
  if (Array.isArray(seedWorkspaces) && seedWorkspaces.length > 0) {
    for (const seed of seedWorkspaces) addWorkspace(seed);
  } else {
    addWorkspace({ id: 'ws-main', title: workspaceTitle, path: cwd });
  }

  /** Add one ordinary or special Session fixture. */
  function addSession(id, options = {}) {
    const rec = {
      id,
      title: options.title ?? `Session ${id}`,
      cwd: options.cwd ?? cwd,
      origin: options.origin,
      parentSessionId: options.parentSessionId,
      agentPreset: options.agentPreset,
      projectionAgentPreset: options.projectionAgentPreset,
      blank: options.blank === true,
      running: options.running === true,
      inputRequired: options.inputRequired === true,
      autoReply: options.autoReply !== false,
      inFlightReply: options.inFlightReply === true,
      inFlightEmitted: false,
      reply: options.reply,
      log: [],
      nextSeq: 0,
      updatedAt: clock += 1000,
      followupCalls: [],
      steerCalls: [],
      cancelCalls: [],
      live: options.live !== false,
      permission: options.permission ?? 'danger-full-access',
      resolveFail: options.resolveFail === true,
      followupFail: options.followupFail === true,
      workspaceId: options.workspaceId,
      agent: null,
    };
    rec.agent = makeAgent(rec);
    records.set(id, rec);
    if (typeof rec.workspaceId === 'string') {
      const ws = workspaces.find((item) => item.id === rec.workspaceId);
      if (ws !== undefined && !ws.sessionIds.includes(id)) ws.sessionIds.push(id);
    }
    return rec;
  }

  /** The reply policy used when a target has no custom reply. */
  function defaultReply(text) {
    const proposal = text.match(/(?:ACCEPT|REJECT|COUNTER)\s+(P-\d+)/);
    if (proposal !== null) return `ACCEPT ${proposal[1]}：同意该提案，按提案内容执行。`;
    return '收到，我的立场：愿意在提案满足约束的前提下合作。';
  }

  function pushEvent(rec, type, data) {
    const event = {
      type,
      seq: rec.nextSeq,
      time: clock += 1,
      data,
      surfaceOp: 'append',
    };
    rec.nextSeq += 1;
    rec.log.push(event);
    rec.updatedAt = event.time;
    return event;
  }

  function deliver(rec, message) {
    const text = messageText(message);
    rec.blank = false;
    rec.running = true;
    // Simulate a running target whose current turn emits an assistant message
    // after the send cursor but before our queued follow-up is dequeued.
    if (rec.inFlightReply && !rec.inFlightEmitted) {
      rec.inFlightEmitted = true;
      pushEvent(rec, 'assistant/message', {
        turn: 1,
        step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: '这是发送前那一轮的旧回复，不是对你的回答。' }] },
        stream: [],
      });
    }
    pushEvent(rec, 'user/message', {
      role: 'user',
      content: message.content,
      source: message.source,
    });
    if (!rec.autoReply) return;
    const reply = typeof rec.reply === 'function' ? rec.reply(text, rec) : rec.reply;
    const finalText = reply === undefined ? defaultReply(text) : reply;
    if (finalText === null || finalText === undefined || finalText === '') {
      rec.running = false;
      return;
    }
    pushEvent(rec, 'assistant/message', {
      turn: 1,
      step: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: finalText }] },
      stream: [],
    });
    rec.running = false;
  }

  function makeAgent(rec) {
    return {
      id: rec.id,
      session: {
        id: rec.id,
        agentPreset: rec.agentPreset,
        cwd: rec.cwd,
        header: { id: rec.id, cwd: rec.cwd, agentPreset: rec.agentPreset },
      },
      get status() {
        return rec.running ? 'running' : 'idle';
      },
      async followup(message) {
        calls.followup.push({ id: rec.id, message });
        rec.followupCalls.push(message);
        pushOp({ op: 'followup', sessionId: rec.id, kind: 'followup' });
        const fail = consumeFail('followup');
        if (fail !== undefined || rec.followupFail) {
          throw codedError(fail ?? 'session/send-failed', 'injected followup failure');
        }
        deliver(rec, message);
      },
      async steer(message) {
        calls.steer.push({ id: rec.id, message });
        rec.steerCalls.push(message);
        pushOp({ op: 'followup', sessionId: rec.id, kind: 'steer' });
        const fail = consumeFail('followup');
        if (fail !== undefined || rec.followupFail) {
          throw codedError(fail ?? 'session/send-failed', 'injected followup failure');
        }
        deliver(rec, message);
      },
      cancel(cause, options = {}) {
        calls.agentCancel.push({ id: rec.id, cause, options: { ...options } });
        rec.cancelCalls.push({ cause, options: { ...options } });
        pushOp({ op: 'cancel', sessionId: rec.id, keepInbox: options?.keepInbox !== false });
        if (options?.keepInbox === false) rec.inboxClearedAt = Date.now();
        rec.running = false;
      },
      async whenIdle() {
        // Mock turns settle synchronously on cancel/followup; when idle resolves.
        return undefined;
      },
    };
  }

  function summaryOf(rec) {
    return {
      agentAvailable: true,
      sessionId: rec.id,
      updatedAt: rec.updatedAt,
      running: rec.running,
      blank: rec.blank,
      ...(rec.parentSessionId !== undefined ? { parentSessionId: rec.parentSessionId } : {}),
      ...(rec.origin !== undefined ? { origin: rec.origin } : {}),
      cwd: rec.cwd,
      projections: {
        kind: 'cached',
        asOfSeq: rec.nextSeq - 1,
        values: {
          title: rec.title,
          ...((rec.projectionAgentPreset ?? rec.agentPreset) === undefined
            ? {}
            : { agentPreset: rec.projectionAgentPreset ?? rec.agentPreset }),
        },
      },
    };
  }

  function page(rec) {
    const cursor = rec.nextSeq - 1;
    return {
      records: rec.log.map((event) => ({ type: 'event', event })),
      cursor,
      hasMore: false,
    };
  }

  function stateOfRecord(rec) {
    return {
      cursor: rec.nextSeq - 1,
      active: false,
      running: rec.running,
      queue: null,
      pendingInput: rec.inputRequired ? ['approval'] : [],
    };
  }

  const sessionController = {
    async list() {
      calls.list += 1;
      return { items: [...records.values()].map(summaryOf) };
    },
    async resolveAgent(sessionId) {
      calls.resolveAgent += 1;
      pushOp({ op: 'resolveAgent', sessionId });
      const fail = consumeFail('resolve');
      const rec = records.get(sessionId);
      if (fail !== undefined) return { error: { code: fail === 'INJECTED_FAILURE' ? 'session/agent-unavailable' : fail, message: 'injected resolve failure' } };
      if (rec === undefined) return { error: { code: 'session/not-found', message: 'Session not found' } };
      if (rec.resolveFail) return { error: { code: 'session/agent-unavailable', message: 'injected resolve failure' } };
      if (rec.live === false) return { error: { code: 'session/agent-unavailable', message: 'Session is not live' } };
      return { agent: rec.agent };
    },
    async create(request) {
      const requestCopy = { ...(request ?? {}) };
      calls.create.push(requestCopy);
      if (requestCopy.workspaceId !== undefined && requestCopy.cwd !== undefined) {
        throw codedError('gateway/bad-request', 'session.create accepts workspaceId or cwd, not both');
      }
      const fail = consumeFail('create');
      if (fail !== undefined) throw codedError(fail === 'INJECTED_FAILURE' ? 'gateway/internal' : fail, 'injected create failure');
      if (controls.createError) throw controls.createError instanceof Error ? controls.createError : codedError('gateway/internal', String(controls.createError));
      let createCwd = requestCopy.cwd ?? cwd;
      let workspace;
      if (requestCopy.workspaceId !== undefined) {
        workspace = workspaces.find((item) => item.id === requestCopy.workspaceId);
        if (workspace === undefined) throw codedError('workspace/not-found', `workspace "${requestCopy.workspaceId}" not found`);
        createCwd = workspace.path;
      }
      let sessionId;
      if (typeof controls.nextSessionId === 'string' && controls.nextSessionId !== '') {
        sessionId = controls.nextSessionId;
        controls.nextSessionId = null;
      } else {
        createSequence += 1;
        sessionId = `session-${createSequence}`;
        while (records.has(sessionId)) {
          createSequence += 1;
          sessionId = `session-${createSequence}`;
        }
      }
      const preset = requestCopy.agentPreset ?? 'standard';
      const defaults = controls.createDefaults ?? {};
      const rec = addSession(sessionId, {
        title: '',
        cwd: createCwd,
        agentPreset: preset,
        blank: true,
        ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
        ...defaults,
      });
      calls.create[calls.create.length - 1].sessionId = rec.id;
      calls.create[calls.create.length - 1].createdPreset = preset;
      if (workspace !== undefined && !workspace.sessionIds.includes(sessionId)) workspace.sessionIds.unshift(sessionId);
      pushOp({ op: 'create', sessionId, workspaceId: requestCopy.workspaceId, cwd: createCwd, agentPreset: preset });
      return { sessionId: rec.id, agentPreset: preset };
    },
    async rename(request) {
      calls.rename.push({ sessionId: request?.sessionId, title: request?.title });
      pushOp({ op: 'rename', sessionId: request?.sessionId });
      const fail = consumeFail('rename');
      if (fail !== undefined) throw codedError(fail === 'INJECTED_FAILURE' ? 'gateway/internal' : fail, 'injected rename failure');
      if (controls.renameError) throw controls.renameError instanceof Error ? controls.renameError : codedError('gateway/internal', String(controls.renameError));
      const rec = records.get(request?.sessionId);
      if (rec === undefined) throw codedError('session/not-found', `session "${request?.sessionId}" not found`);
      const title = normalizeTitle(request?.title);
      if (title === '') throw codedError('session/title-invalid', 'title must not be empty');
      rec.title = title;
      rec.updatedAt = clock += 1;
      const event = pushEvent(rec, 'session/title', { title, source: { kind: 'user' } });
      return { title, seq: event.seq };
    },
    async cancel(request) {
      calls.cancel.push({ sessionId: request?.sessionId });
      pushOp({ op: 'cancel', sessionId: request?.sessionId });
      const fail = consumeFail('cancel');
      if (fail !== undefined) throw codedError(fail === 'INJECTED_FAILURE' ? 'gateway/internal' : fail, 'injected cancel failure');
      if (controls.cancelError) throw controls.cancelError instanceof Error ? controls.cancelError : codedError('gateway/internal', String(controls.cancelError));
      const rec = records.get(request?.sessionId);
      if (rec === undefined || rec.live === false) throw codedError('session/not-found', `session "${request?.sessionId}" not found (not attached)`);
      rec.agent.cancel({ kind: 'user' }, { keepInbox: true });
      return { accepted: true };
    },
    async state({ sessionId }) {
      const rec = records.get(sessionId);
      if (rec === undefined) throw new Error('Session not found');
      return stateOfRecord(rec);
    },
    async events(request) {
      const rec = records.get(request?.address?.sessionId);
      if (rec === undefined) throw new Error('Session not found');
      return page(rec);
    },
    async wait(request, signal) {
      calls.wait += 1;
      calls.waitLog.push({
        sessionId: request?.sessionId,
        timeoutMs: request?.timeoutMs,
        afterSeq: request?.afterSeq,
        hasSignal: signal !== undefined && signal !== null,
        aborted: signal?.aborted === true,
      });
      pushOp({ op: 'wait', sessionId: request?.sessionId, timeoutMs: request?.timeoutMs, afterSeq: request?.afterSeq });
      if (signal?.aborted) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
      const rec = records.get(request?.sessionId);
      if (rec === undefined) throw new Error('Session not found');
      const afterSeq = Number.isFinite(request?.afterSeq) ? request.afterSeq : -1;
      const state = stateOfRecord(rec);
      if (signal?.aborted) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        throw error;
      }
      if (rec.inputRequired) {
        return { reason: 'input-required', state, output: { records: [], truncated: false } };
      }
      const assistant = rec.log
        .filter((event) => event.type === 'assistant/message' && event.seq > afterSeq)
        .map((event) => ({ type: 'event', event }));
      if (assistant.length === 0) {
        return { reason: 'timeout', state, output: { records: [], truncated: false } };
      }
      return { reason: 'idle', state, output: { records: assistant, truncated: false } };
    },
  };

  const sessionQuery = {
    async listSessions() {
      return [...records.values()].map((rec) => ({
        header: {
          id: rec.id,
          createdAt: rec.updatedAt,
          cwd: rec.cwd,
          ...(rec.origin !== undefined ? { origin: rec.origin } : {}),
          ...(rec.parentSessionId !== undefined ? { parentSessionId: rec.parentSessionId } : {}),
          ...(rec.agentPreset !== undefined ? { agentPreset: rec.agentPreset } : {}),
        },
        live: rec.live !== false,
        persisted: true,
        formatStatus: 'current',
      }));
    },
    async readSession(sessionId) {
      const rec = records.get(sessionId);
      if (rec === undefined) throw new Error('Session not found');
      return {
        session: { id: rec.id, agentPreset: rec.agentPreset, cwd: rec.cwd },
        events: rec.log,
      };
    },
  };

  const workspaceRegistry = {
    archivedSessionIds: [],
    workspaces,
    sessionIds: [],
    get archived() {
      return this.archivedSessionIds;
    },
    list: () => workspaces,
    get: (id) => workspaces.find((workspace) => workspace.id === id),
    async archiveSession(sessionId, options = {}) {
      calls.archive.push({ sessionId, options: { ...options } });
      pushOp({ op: 'archive', sessionId, stopActivity: options.stopActivity === true });
      const fail = consumeFail('archive');
      if (fail !== undefined) throw codedError(fail === 'INJECTED_FAILURE' ? 'workspace/archive-failed' : fail, 'injected archive failure');
      if (controls.archiveError) throw controls.archiveError instanceof Error ? controls.archiveError : codedError('workspace/archive-failed', String(controls.archiveError));
      if (!records.has(sessionId) && !workspaceRegistry.archivedSessionIds.includes(sessionId)) {
        throw codedError('workspace/session-unknown', `unknown session "${sessionId}"`);
      }
      if (!workspaceRegistry.archivedSessionIds.includes(sessionId)) workspaceRegistry.archivedSessionIds.push(sessionId);
      const rec = records.get(sessionId);
      const ws = workspaces.find((item) => item.sessionIds.includes(sessionId));
      if (ws !== undefined) ws.archivedAt = Date.now();
      if (options.stopActivity === true && rec !== undefined) {
        rec.running = false;
        rec.agent.cancel({ kind: 'user' }, { keepInbox: false });
      }
    },
    async unarchiveSession(sessionId) {
      calls.unarchive.push({ sessionId });
      workspaceRegistry.archivedSessionIds = workspaceRegistry.archivedSessionIds.filter((id) => id !== sessionId);
    },
    async archiveAllSessions() {
      throw new Error('archiveAllSessions must never be called by Superagent');
    },
  };

  const agentPresets = {
    presetForSession(session) {
      return session?.agentPreset;
    },
  };

  const agents = {
    get(sessionId) {
      const rec = records.get(sessionId);
      return rec !== undefined && rec.live !== false ? rec.agent : undefined;
    },
  };

  // ── permissionPresets ───────────────────────────────────────────────────
  function permissionSessionId(session) {
    return typeof session === 'string' ? session : session?.id;
  }
  const permissionPresets = {
    calls: [],
    failSet: false,
    failCurrent: false,
    set(session, preset) {
      const sessionId = permissionSessionId(session);
      calls.permissionSet.push({ sessionId, preset });
      permissionPresets.calls.push({ sessionId, preset });
      pushOp({ op: 'permissionSet', sessionId, preset });
      const fail = consumeFail('permissionSet');
      if (fail !== undefined) throw codedError(fail === 'INJECTED_FAILURE' ? 'permission/set-failed' : fail, 'injected permission set failure');
      if (controls.permissionSetError) throw controls.permissionSetError instanceof Error ? controls.permissionSetError : codedError('permission/set-failed', String(controls.permissionSetError));
      if (permissionPresets.failSet === true) throw codedError('permission/set-failed', 'injected permission set failure');
      const rec = records.get(sessionId);
      if (rec === undefined) throw codedError('session/not-found', `session "${sessionId}" not found`);
      rec.permission = preset;
    },
    current(session) {
      const sessionId = permissionSessionId(session);
      const fail = consumeFail('permissionCurrent');
      if (fail !== undefined) return 'read-only';
      if (controls.permissionCurrentOverride !== null && controls.permissionCurrentOverride !== undefined) return controls.permissionCurrentOverride;
      if (permissionPresets.failCurrent === true) return 'read-only';
      const rec = records.get(sessionId);
      return rec === undefined ? 'danger-full-access' : rec.permission;
    },
  };

  // ── goals ───────────────────────────────────────────────────────────────
  /** sessionId -> { goal: {id, revision, objective, phase, maxGoalRounds, blockedReason?}, roundsStarted, createdAt, updatedAt, activation } */
  const goalStates = new Map();
  const goalCalls = [];

  function goalStateOf(sessionId) {
    let state = goalStates.get(sessionId);
    if (state === undefined) {
      state = { goal: undefined, roundsStarted: 0, createdAt: 0, updatedAt: 0, activation: 'disarmed' };
      goalStates.set(sessionId, state);
    }
    return state;
  }

  function goalView(state) {
    if (state === undefined || state.goal === undefined) return undefined;
    return {
      ...state.goal,
      roundsStarted: state.roundsStarted,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      activation: state.activation,
    };
  }

  function assertGoalLive(agent) {
    if (agent === null || typeof agent !== 'object' || typeof agent.id !== 'string') {
      throw codedError('GOAL_AGENT_NOT_LIVE', 'goal operation requires a live Agent');
    }
    const rec = records.get(agent.id);
    if (rec === undefined || rec.live === false || rec.agent !== agent) {
      throw codedError('GOAL_AGENT_NOT_LIVE', `agent "${agent.id}" is not the live registry instance`);
    }
    return rec;
  }

  function fireActivationChanged(rec, goal) {
    if (controls.goalEvents === false) return;
    const payload = goal === undefined
      ? { sessionId: rec.id }
      : { sessionId: rec.id, goal: { id: goal.id, revision: goal.revision, activation: goal.activation } };
    calls.goalEvents.push({ sessionId: rec.id, kind: 'activation-changed', goal: payload.goal });
    root.emit('goal/activation-changed', payload);
  }

  function fireGoalChanged(rec, change) {
    if (controls.goalEvents === false) return;
    calls.goalEvents.push({ sessionId: rec.id, kind: 'goal/changed', change });
    root.emit('goal/changed', { agent: rec.agent, change });
  }

  function applyActivation(rec, state, activation) {
    const previous = state.activation;
    state.activation = activation;
    if (previous !== activation) fireActivationChanged(rec, goalView(state));
  }

  const goals = {
    calls: goalCalls,
    failCreate: null,
    failResume: null,
    failPause: null,
    failClear: null,
    failComplete: null,
    failEdit: null,
    failBlock: null,
    get(agent) {
      const rec = assertGoalLive(agent);
      return goalView(goalStates.get(rec.id));
    },
    create(agent, request) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'create', sessionId: rec.id, request: { ...(request ?? {}) } });
      pushOp({ op: 'goal:create', sessionId: rec.id });
      const injected = consumeFail('goalCreate') ?? (goals.failCreate === true ? 'GOAL_CREATE_FAILED' : (typeof goals.failCreate === 'string' ? goals.failCreate : undefined));
      if (injected !== undefined) {
        goals.failCreate = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_CREATE_FAILED' : injected, 'injected goal create failure');
      }
      const objective = typeof request?.objective === 'string' ? request.objective.trim() : '';
      if (objective === '') throw codedError('GOAL_INVALID_OBJECTIVE', 'goal objective must be non-empty');
      let maxGoalRounds = 256;
      if (request?.maxGoalRounds !== undefined) {
        if (typeof request.maxGoalRounds !== 'number' || !Number.isInteger(request.maxGoalRounds) || request.maxGoalRounds < 1) {
          throw codedError('GOAL_INVALID_MAX_ROUNDS', 'maxGoalRounds must be a positive integer');
        }
        maxGoalRounds = request.maxGoalRounds;
      }
      const state = goalStateOf(rec.id);
      if (state.goal !== undefined && state.goal.phase !== 'complete') {
        throw codedError('GOAL_ALREADY_EXISTS', `goal "${state.goal.id}" already exists with phase "${state.goal.phase}"`);
      }
      const now = clock += 1;
      goalSequence += 1;
      state.goal = {
        id: `goal-${goalSequence}`,
        revision: 1,
        objective,
        phase: 'active',
        maxGoalRounds,
      };
      state.roundsStarted = 0;
      state.createdAt = now;
      state.updatedAt = now;
      state.activation = 'disarmed';
      const view = goalView(state);
      applyActivation(rec, state, 'armed');
      const finalView = goalView(state);
      fireGoalChanged(rec, { operation: 'create', ref: { id: state.goal.id, revision: state.goal.revision }, goal: finalView });
      return finalView;
    },
    edit(agent, ref, request) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'edit', sessionId: rec.id, ref, request: { ...(request ?? {}) } });
      pushOp({ op: 'goal:edit', sessionId: rec.id });
      const injected = consumeFail('goalEdit') ?? (goals.failEdit === true ? 'GOAL_INVALID_EDIT' : (typeof goals.failEdit === 'string' ? goals.failEdit : undefined));
      if (injected !== undefined) {
        goals.failEdit = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_INVALID_EDIT' : injected, 'injected goal edit failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) {
        throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      }
      if (request?.objective === undefined && request?.maxGoalRounds === undefined) throw codedError('GOAL_INVALID_EDIT', 'goal edit requires objective and/or maxGoalRounds');
      const next = { ...state.goal, revision: state.goal.revision + 1 };
      if (request?.objective !== undefined) {
        const objective = typeof request.objective === 'string' ? request.objective.trim() : '';
        if (objective === '') throw codedError('GOAL_INVALID_OBJECTIVE', 'goal objective must be non-empty');
        next.objective = objective;
      }
      if (request?.maxGoalRounds !== undefined) {
        if (typeof request.maxGoalRounds !== 'number' || !Number.isInteger(request.maxGoalRounds) || request.maxGoalRounds < 1) {
          throw codedError('GOAL_INVALID_MAX_ROUNDS', 'maxGoalRounds must be a positive integer');
        }
        next.maxGoalRounds = request.maxGoalRounds;
      }
      state.goal = next;
      state.updatedAt = clock += 1;
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'edit', ref: { id: next.id, revision: next.revision }, goal: view });
      return view;
    },
    pause(agent, ref) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'pause', sessionId: rec.id, ref });
      pushOp({ op: 'goal:pause', sessionId: rec.id });
      const injected = consumeFail('goalPause') ?? (goals.failPause === true ? 'GOAL_INVALID_TRANSITION' : (typeof goals.failPause === 'string' ? goals.failPause : undefined));
      if (injected !== undefined) {
        goals.failPause = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_INVALID_TRANSITION' : injected, 'injected goal pause failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      if (state.goal.phase !== 'active') throw codedError('GOAL_INVALID_TRANSITION', `cannot pause goal from phase "${state.goal.phase}"`);
      state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'paused' };
      state.updatedAt = clock += 1;
      applyActivation(rec, state, 'disarmed');
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'pause', ref: { id: state.goal.id, revision: state.goal.revision }, goal: view });
      return view;
    },
    resume(agent, ref) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'resume', sessionId: rec.id, ref });
      pushOp({ op: 'goal:resume', sessionId: rec.id });
      const injected = consumeFail('goalResume') ?? (goals.failResume === true ? 'GOAL_INVALID_TRANSITION' : (typeof goals.failResume === 'string' ? goals.failResume : undefined));
      if (injected !== undefined) {
        goals.failResume = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_INVALID_TRANSITION' : injected, 'injected goal resume failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      if (!['active', 'paused', 'blocked'].includes(state.goal.phase)) throw codedError('GOAL_INVALID_TRANSITION', `cannot resume goal from phase "${state.goal.phase}"`);
      if (state.goal.phase === 'active' && state.activation === 'armed') throw codedError('GOAL_INVALID_TRANSITION', 'goal is already active and armed');
      if (state.roundsStarted >= state.goal.maxGoalRounds) throw codedError('GOAL_INVALID_TRANSITION', 'goal round budget is exhausted');
      state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'active' };
      state.updatedAt = clock += 1;
      applyActivation(rec, state, 'armed');
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'resume', ref: { id: state.goal.id, revision: state.goal.revision }, goal: view });
      return view;
    },
    complete(agent, ref) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'complete', sessionId: rec.id, ref });
      pushOp({ op: 'goal:complete', sessionId: rec.id });
      const injected = consumeFail('goalComplete') ?? (goals.failComplete === true ? 'GOAL_INVALID_TRANSITION' : (typeof goals.failComplete === 'string' ? goals.failComplete : undefined));
      if (injected !== undefined) {
        goals.failComplete = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_INVALID_TRANSITION' : injected, 'injected goal complete failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      if (!['active', 'paused', 'blocked'].includes(state.goal.phase)) throw codedError('GOAL_INVALID_TRANSITION', `cannot complete goal from phase "${state.goal.phase}"`);
      state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'complete' };
      state.updatedAt = clock += 1;
      applyActivation(rec, state, 'disarmed');
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'complete', ref: { id: state.goal.id, revision: state.goal.revision }, goal: view });
      return view;
    },
    block(agent, ref, reason) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'block', sessionId: rec.id, ref, reason });
      pushOp({ op: 'goal:block', sessionId: rec.id });
      const injected = consumeFail('goalBlock') ?? (goals.failBlock === true ? 'GOAL_INVALID_TRANSITION' : (typeof goals.failBlock === 'string' ? goals.failBlock : undefined));
      if (injected !== undefined) {
        goals.failBlock = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_INVALID_TRANSITION' : injected, 'injected goal block failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      if (state.goal.phase !== 'active') throw codedError('GOAL_INVALID_TRANSITION', `cannot block goal from phase "${state.goal.phase}"`);
      const code = typeof reason?.code === 'string' && reason.code !== '' ? reason.code : 'blocked';
      const message = typeof reason?.message === 'string' ? reason.message : '';
      state.goal = {
        ...state.goal,
        revision: state.goal.revision + 1,
        phase: 'blocked',
        blockedReason: { code, message },
      };
      state.updatedAt = clock += 1;
      applyActivation(rec, state, 'disarmed');
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'block', ref: { id: state.goal.id, revision: state.goal.revision }, goal: view });
      return view;
    },
    clear(agent, ref) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'clear', sessionId: rec.id, ref });
      pushOp({ op: 'goal:clear', sessionId: rec.id });
      const injected = consumeFail('goalClear') ?? (goals.failClear === true ? 'GOAL_STALE_REVISION' : (typeof goals.failClear === 'string' ? goals.failClear : undefined));
      if (injected !== undefined) {
        goals.failClear = null;
        throw codedError(injected === 'INJECTED_FAILURE' ? 'GOAL_STALE_REVISION' : injected, 'injected goal clear failure');
      }
      const state = goalStateOf(rec.id);
      if (state.goal === undefined || state.goal.id !== ref?.id || state.goal.revision !== ref?.revision) throw codedError('GOAL_STALE_REVISION', 'goal revision is stale');
      const tombstone = { id: state.goal.id, revision: state.goal.revision + 1 };
      state.goal = undefined;
      state.updatedAt = clock += 1;
      applyActivation(rec, state, 'disarmed');
      const view = goalView(state);
      fireGoalChanged(rec, { operation: 'clear', ref: { ...tombstone }, ...(view === undefined ? {} : { goal: view }) });
      return tombstone;
    },
    disarm(agent) {
      const rec = assertGoalLive(agent);
      goalCalls.push({ op: 'disarm', sessionId: rec.id });
      pushOp({ op: 'goal:disarm', sessionId: rec.id });
      const state = goalStateOf(rec.id);
      applyActivation(rec, state, 'disarmed');
      return goalView(state);
    },
    /** Test helper: bump roundsStarted without emitting goal/changed (driver round start). */
    advanceRound(sessionId, count = 1) {
      const state = goalStateOf(sessionId);
      if (state.goal === undefined) throw codedError('GOAL_MISSING', 'no goal to advance');
      state.roundsStarted += count;
      return goalView(state);
    },
    /** Test helper: directly position goal state without emitting events. */
    set(sessionId, patch) {
      if (patch === null || patch === undefined) {
        goalStates.delete(sessionId);
        return undefined;
      }
      const state = goalStateOf(sessionId);
      const now = clock += 1;
      if (state.goal === undefined) {
        goalSequence += 1;
        state.goal = {
          id: patch.id ?? `goal-${goalSequence}`,
          revision: patch.revision ?? 1,
          objective: patch.objective ?? '',
          phase: patch.phase ?? 'active',
          maxGoalRounds: patch.maxGoalRounds ?? 100,
        };
        state.createdAt = now;
        state.roundsStarted = patch.roundsStarted ?? 0;
        state.activation = patch.activation ?? (state.goal.phase === 'active' ? 'armed' : 'disarmed');
      } else {
        state.goal = {
          ...state.goal,
          ...(patch.id === undefined ? {} : { id: patch.id }),
          ...(patch.revision === undefined ? {} : { revision: patch.revision }),
          ...(patch.objective === undefined ? {} : { objective: patch.objective }),
          ...(patch.phase === undefined ? {} : { phase: patch.phase }),
          ...(patch.maxGoalRounds === undefined ? {} : { maxGoalRounds: patch.maxGoalRounds }),
          ...(patch.blockedReason === undefined ? {} : { blockedReason: patch.blockedReason }),
        };
        if (patch.roundsStarted !== undefined) state.roundsStarted = patch.roundsStarted;
        if (patch.activation !== undefined) state.activation = patch.activation;
        else if (patch.phase !== undefined) state.activation = patch.phase === 'active' ? 'armed' : 'disarmed';
      }
      state.updatedAt = now;
      return goalView(state);
    },
    /** Test helper: apply a GoalBar-like operation and emit activation/goal events. */
    emit(sessionId, change = {}) {
      const rec = records.get(sessionId);
      if (rec === undefined) throw new Error(`unknown session "${sessionId}"`);
      const kind = change.kind ?? change.operation;
      const state = goalStateOf(sessionId);
      const now = clock += 1;
      if (kind === 'pause') {
        if (state.goal !== undefined && state.goal.phase === 'active') {
          state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'paused' };
          state.updatedAt = now;
          applyActivation(rec, state, 'disarmed');
        }
        const view = goalView(state);
        fireGoalChanged(rec, { operation: 'pause', ref: { id: state.goal?.id, revision: state.goal?.revision }, ...(view === undefined ? {} : { goal: view }) });
        return view;
      }
      if (kind === 'resume') {
        if (state.goal !== undefined && ['paused', 'blocked'].includes(state.goal.phase)) {
          state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'active' };
          state.updatedAt = now;
          applyActivation(rec, state, 'armed');
        } else if (state.goal !== undefined && state.goal.phase === 'active' && state.activation !== 'armed') {
          state.updatedAt = now;
          applyActivation(rec, state, 'armed');
        }
        const view = goalView(state);
        fireGoalChanged(rec, { operation: 'resume', ref: { id: state.goal?.id, revision: state.goal?.revision }, ...(view === undefined ? {} : { goal: view }) });
        return view;
      }
      if (kind === 'clear') {
        if (state.goal !== undefined) {
          state.goal = undefined;
          state.updatedAt = now;
          applyActivation(rec, state, 'disarmed');
        }
        fireGoalChanged(rec, { operation: 'clear', ref: change.ref ?? { id: 'goal', revision: 1 } });
        return undefined;
      }
      if (kind === 'complete') {
        if (state.goal !== undefined && ['active', 'paused', 'blocked'].includes(state.goal.phase)) {
          state.goal = { ...state.goal, revision: state.goal.revision + 1, phase: 'complete' };
          state.updatedAt = now;
          applyActivation(rec, state, 'disarmed');
        }
        const view = goalView(state);
        fireGoalChanged(rec, { operation: 'complete', ref: { id: state.goal?.id, revision: state.goal?.revision }, ...(view === undefined ? {} : { goal: view }) });
        return view;
      }
      if (kind === 'edit') {
        if (state.goal !== undefined) {
          state.goal = {
            ...state.goal,
            revision: state.goal.revision + 1,
            ...(change.objective === undefined ? {} : { objective: change.objective }),
            ...(change.maxGoalRounds === undefined ? {} : { maxGoalRounds: change.maxGoalRounds }),
          };
          state.updatedAt = now;
        }
        const view = goalView(state);
        fireGoalChanged(rec, { operation: 'edit', ref: { id: state.goal?.id, revision: state.goal?.revision }, ...(view === undefined ? {} : { goal: view }) });
        return view;
      }
      if (kind === 'block') {
        if (state.goal !== undefined && state.goal.phase === 'active') {
          state.goal = {
            ...state.goal,
            revision: state.goal.revision + 1,
            phase: 'blocked',
            blockedReason: { code: change.code ?? 'round-limit', message: change.message ?? 'Round limit reached' },
          };
          state.updatedAt = now;
          applyActivation(rec, state, 'disarmed');
        }
        const view = goalView(state);
        fireGoalChanged(rec, { operation: 'block', ref: { id: state.goal?.id, revision: state.goal?.revision }, ...(view === undefined ? {} : { goal: view }) });
        return view;
      }
      throw new Error(`goals.emit: unknown kind "${String(kind)}"`);
    },
  };

  function emitGoalChanged(sessionId, change) {
    const rec = records.get(sessionId);
    if (rec === undefined) throw new Error(`unknown session "${sessionId}"`);
    fireGoalChanged(rec, change);
  }
  function emitActivationChangedPublic(sessionId, goal) {
    const rec = records.get(sessionId);
    if (rec === undefined) throw new Error(`unknown session "${sessionId}"`);
    fireActivationChanged(rec, goal);
  }

  const root = new Context();
  root.provide('sessionController', sessionController);
  root.provide('sessionQuery', sessionQuery);
  root.provide('workspaceRegistry', workspaceRegistry);
  root.provide('agentPresets', agentPresets);
  if (!without.includes('agents')) root.provide('agents', agents);
  if (!without.includes('permissionPresets')) root.provide('permissionPresets', permissionPresets);
  if (!without.includes('goals')) root.provide('goals', goals);

  return {
    root,
    records,
    calls,
    controls,
    failNext,
    workspaces,
    addWorkspace,
    addSession,
    setArchived(ids) {
      workspaceRegistry.archivedSessionIds = [...ids];
    },
    setLive(sessionId, live) {
      const rec = records.get(sessionId);
      if (rec !== undefined) rec.live = live !== false;
    },
    summarize(sessionId) {
      const rec = records.get(sessionId);
      return rec === undefined ? undefined : summaryOf(rec);
    },
    goals,
    permissionPresets,
    agents,
    workspaceRegistry,
    sessionController,
    emitGoalChanged,
    emitActivationChanged: emitActivationChangedPublic,
    summaries: () => [...records.values()].map(summaryOf),
  };
}

/**
 * DSH Session boundary for the Superagent coordinator.
 *
 * Every cross-Session read, message and wait goes through this adapter. The
 * service above it checks the Case grant; this module only speaks the public
 * Host seams: sessionController.list/resolveAgent/state/events/wait and
 * Agent.followup/steer, with Host-level session metadata from
 * sessionQuery/workspaceRegistry.
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { basename, resolve } from 'node:path';
import { boundMessages, extractTranscript, truncate } from './util.js';

const LIST_TIMEOUT_MS = 8000;
const STATE_TIMEOUT_MS = 5000;
const EVENTS_TIMEOUT_MS = 8000;

/** Default signal for one bounded Host read. */
function timeout(ms) {
  return AbortSignal.timeout(ms);
}

/** Build the Session boundary over the live Host context. */
export function createSessionIO(ctx) {
  const sessionController = ctx.sessionController;
  /** Read all visible Session summaries (owner context; no Gateway filtering). */
  async function listSummaries(signal = timeout(LIST_TIMEOUT_MS)) {
    const result = await sessionController.list({}, signal);
    return Array.isArray(result?.items) ? result.items : [];
  }

  /** Current passive state; returns undefined when the target is unavailable. */
  async function stateOf(sessionId, signal = timeout(STATE_TIMEOUT_MS)) {
    try {
      return await sessionController.state({ sessionId }, signal);
    } catch {
      return undefined;
    }
  }

  /** Read a bounded, cold-safe history page for one target. */
  async function history(sessionId, { maxMessages = 20, signal = timeout(EVENTS_TIMEOUT_MS) } = {}) {
    const page = await sessionController.events(
      { address: { kind: 'session', sessionId }, maxMessages },
      signal,
    );
    return {
      records: Array.isArray(page?.records) ? page.records : [],
      cursor: Number.isFinite(page?.cursor) ? page.cursor : -1,
      hasMore: page?.hasMore === true,
    };
  }

  /**
   * Resolve one target Agent. A cold ordinary Session is restored by the
   * controller and left resident, exactly like opening it in the Web UI.
   */
  async function resolveAgent(sessionId) {
    try {
      const found = await sessionController.resolveAgent(sessionId);
      if (found !== null && typeof found === 'object') {
        if ('error' in found && found.error !== undefined) return { error: found.error };
        if ('agent' in found && found.agent) return { agent: found.agent };
      }
      return { error: { code: 'session/agent-unavailable', message: 'Session has no live Agent' } };
    } catch (error) {
      return { error: { code: 'session/resolve-failed', message: String(error?.message ?? error) } };
    }
  }

  /**
   * Send one agent-authored message to a live/cold target. Uses followup so a
   * running target receives it at its next turn boundary instead of being
   * interrupted mid-step; falls back to steer only if followup is absent.
   */
  async function sendAgentMessage(sessionId, superagentSessionId, text, { signal } = {}) {
    const found = await resolveAgent(sessionId);
    if ('error' in found) return { ok: false, error: found.error };
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'agent-message', form: 'relay', senderSessionId: superagentSessionId },
    });
    signal?.throwIfAborted?.();
    try {
      if (typeof found.agent.followup === 'function') {
        await found.agent.followup(message);
      } else if (typeof found.agent.steer === 'function') {
        await found.agent.steer(message);
      } else {
        return { ok: false, error: { code: 'session/send-unavailable', message: 'Agent accepts no follow-up input' } };
      }
    } catch (error) {
      return { ok: false, error: { code: 'session/send-failed', message: String(error?.message ?? error) } };
    }
    return { ok: true, messageId: message.id };
  }

  /**
   * Wake a (possibly idle or cold) Superagent Session with a Host-authored
   * notice about a Case-request decision whose tool waiter is gone (for
   * example after a Host restart). The source is plugin-owned, never `user`;
   * the model sees an explicit Host envelope, not a user instruction.
   */
  async function wakeWithHostNotice(sessionId, text, { requestId, decision } = {}) {
    const found = await resolveAgent(sessionId);
    if ('error' in found) return { ok: false, error: found.error };
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'superagent-case-request', requestId, decision },
    });
    try {
      if (typeof found.agent.followup === 'function') {
        await found.agent.followup(message);
      } else if (typeof found.agent.steer === 'function') {
        await found.agent.steer(message);
      } else {
        return { ok: false, error: { code: 'session/send-unavailable', message: 'Agent accepts no follow-up input' } };
      }
    } catch (error) {
      return { ok: false, error: { code: 'session/send-failed', message: String(error?.message ?? error) } };
    }
    return { ok: true, messageId: message.id };
  }

  /**
   * Wait for a target to become idle / need input after `afterSeq`, returning
   * bounded assistant text. Never cancels target execution.
   */
  async function waitFor(sessionId, { afterSeq, timeoutMs, superagentSessionId, signal, maxMessages = 6 } = {}) {
    const waitSignal = signal ?? timeout((timeoutMs ?? 20000) + 5000);
    const value = await sessionController.wait(
      {
        sessionId,
        timeoutMs: timeoutMs ?? 20000,
        afterSeq: Number.isFinite(afterSeq) ? afterSeq : undefined,
        maxMessages,
      },
      waitSignal,
    );
    const replies = extractTranscript(value?.output?.records ?? [], { superagentSessionId });
    return {
      reason: value?.reason ?? 'timeout',
      replies,
      state: value?.state ?? null,
      truncated: value?.output?.truncated === true,
    };
  }

  /**
   * Read visible messages for one target. Bounded by message count and chars;
   * the coordinator never receives raw tool output or attachment bytes.
   */
  async function readRecent(sessionId, { limit = 6, afterSeq, superagentSessionId, signal } = {}) {
    // Read enough event records to find `limit` visible messages even when the
    // participant has many tool calls between them. Message text is returned in
    // full: only the message count is bounded, never the characters.
    // Read deep enough that a 200-message request is not silently starved by
    // tool-heavy turns; the caller still bounds the returned transcript by
    // `limit` messages with no character cap.
    const maxMessages = Math.min(10000, Math.max(1000, limit * 50));
    const page = await history(sessionId, { maxMessages, signal });
    const all = extractTranscript(page.records, {
      superagentSessionId,
      ...(Number.isFinite(afterSeq) ? { afterSeq } : {}),
    });
    const bounded = boundMessages(all, { maxMessages: limit, maxChars: Infinity, maxMessageChars: Infinity });
    return { ...bounded, cursor: page.cursor, total: all.length, hasMore: page.hasMore };
  }

  /** Current readable preset id for a Session; live selection first, log fallback. */
  async function presetOf(sessionId) {    const found = await resolveAgent(sessionId);
    if ('agent' in found) {
      const presets = ctx.get?.('agentPresets');
      if (presets !== undefined && typeof presets.presetForSession === 'function') {
        try {
          const selected = presets.presetForSession(found.agent.session);
          if (typeof selected === 'string' && selected !== '') return selected;
        } catch {
          // Fall through to the recorded header below.
        }
      }
      // A live ordinary Session with no recorded preset must not force a full
      // log read just to learn that it is not a superagent Session.
      const headerPreset = found.agent.session?.header?.agentPreset;
      if (typeof headerPreset === 'string' && headerPreset !== '') return headerPreset;
      return undefined;
    }
    // No live Agent (e.g. archived or still cold): read the durable record.
    try {
      const snapshot = await ctx.sessionQuery?.readSession(sessionId);
      let preset = snapshot?.session?.agentPreset;
      for (const event of snapshot?.events ?? []) {
        if (event?.type !== 'agent-preset/selected') continue;
        const data = event.data;
        if (typeof data === 'string') preset = data;
        else if (data !== null && typeof data === 'object') {
          preset = data.agentPreset ?? data.preset ?? data.id ?? preset;
        }
      }
      return typeof preset === 'string' && preset !== '' ? preset : undefined;
    } catch {
      return undefined;
    }
  }

  /** Archived Session ids from the workspace ledger (global archive set). */
  function archivedIds() {
    const value = ctx.workspaceRegistry?.archivedSessionIds;
    return new Set(Array.isArray(value) ? value : []);
  }

  /** All DSH workspaces as plain `{id,title,path}` rows. */
  function workspaces() {
    try {
      const list = ctx.workspaceRegistry?.list?.() ?? [];
      return list
        .filter((item) => item !== null && typeof item === 'object' && typeof item.id === 'string')
        .map((item) => ({
          id: item.id,
          title: typeof item.title === 'string' && item.title !== '' ? item.title : item.id,
          path: typeof item.path === 'string' ? item.path : '',
        }));
    } catch {
      return [];
    }
  }

  /** Canonical comparison for workspace/cwd paths (case-insensitive on Windows). */
  function samePath(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || left === '' || right === '') return false;
    try {
      const a = resolve(left);
      const b = resolve(right);
      return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    } catch {
      return left === right;
    }
  }

  /** Resolve one registry workspace by id. */
  function workspaceById(workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId === '') return undefined;
    return workspaces().find((item) => item.id === workspaceId);
  }

  /** Resolve the registry workspace whose path equals a Session cwd. */
  function workspaceForCwd(cwd) {
    return workspaces().find((item) => samePath(item.path, cwd));
  }

  /** Create a fresh ordinary Session (worker path); returns the Host-minted identity. */
  async function createSession(request) {
    try {
      const created = await sessionController.create(request);
      if (created === null || typeof created !== 'object' || typeof created.sessionId !== 'string' || created.sessionId === '') {
        return { ok: false, error: { code: 'session/create-failed', message: 'sessionController.create returned no sessionId' } };
      }
      return {
        ok: true,
        sessionId: created.sessionId,
        ...(typeof created.agentPreset === 'string' ? { agentPreset: created.agentPreset } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' && error.code !== '' ? error.code : 'session/create-failed',
          message: String(error?.message ?? error),
        },
      };
    }
  }

  /** Rename one Session (best-effort titles for SA-created workers). */
  async function renameSession(sessionId, title) {
    try {
      const renamed = await sessionController.rename({ sessionId, title });
      return {
        ok: true,
        title: typeof renamed?.title === 'string' && renamed.title !== '' ? renamed.title : title,
        seq: Number.isFinite(renamed?.seq) ? renamed.seq : undefined,
      };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' && error.code !== '' ? error.code : 'session/rename-failed',
          message: String(error?.message ?? error),
        },
      };
    }
  }

  /** Request cancellation of one live Session's active turn (controller keeps its inbox). */
  async function cancelSession(sessionId) {
    try {
      await sessionController.cancel({ sessionId });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' && error.code !== '' ? error.code : 'session/cancel-failed',
          message: String(error?.message ?? error),
        },
      };
    }
  }

  /** Archive one Session through the workspace ledger; stopActivity discards its queue. */
  async function archiveSession(sessionId, { stopActivity = true } = {}) {
    try {
      await ctx.workspaceRegistry.archiveSession(sessionId, { stopActivity });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: typeof error?.code === 'string' && error.code !== '' ? error.code : 'workspace/archive-failed',
          message: String(error?.message ?? error),
        },
      };
    }
  }

  /** Map canonical workspace path -> workspace title. */
  function workspaceIndex() {
    const index = new Map();
    let workspaces = [];
    try {
      workspaces = ctx.workspaceRegistry?.list?.() ?? [];
    } catch {
      workspaces = [];
    }
    for (const workspace of workspaces) {
      if (typeof workspace?.path === 'string') index.set(workspace.path, workspace);
    }
    return { index, workspaces };
  }

  /** Presentation metadata for one Session summary. */
  function describeSummary(summary, { archived, index }) {
    const cwd = typeof summary?.cwd === 'string' ? summary.cwd : '';
    const workspace = cwd === '' ? undefined : index.get(cwd);
    const rawTitle = summary?.projections?.values?.title;
    const title = typeof rawTitle === 'string' && rawTitle.trim() !== ''
      ? rawTitle.trim()
      : (summary?.blank === true ? '(blank session)' : '(untitled session)');
    const ordinary = summary?.origin === undefined && summary?.parentSessionId === undefined;
    const isArchived = summary?.sessionId !== undefined && archived.has(summary.sessionId);
    return {
      sessionId: summary?.sessionId,
      title: truncate(title, 120),
      cwd,
      workspace: workspace?.title ?? (cwd === '' ? '' : basename(cwd)),
      workspaceKey: workspace?.id ?? (cwd === '' ? '' : `cwd:${cwd}`),
      updatedAt: Number.isFinite(summary?.updatedAt) ? summary.updatedAt : 0,
      running: summary?.running === true,
      agentAvailable: summary?.agentAvailable === true,
      archived: isArchived,
      blank: summary?.blank === true,
      ordinary,
    };
  }

  return {
    listSummaries,
    stateOf,
    history,
    resolveAgent,
    sendAgentMessage,
    wakeWithHostNotice,
    waitFor,
    readRecent,
    presetOf,
    archivedIds,
    workspaceIndex,
    describeSummary,
    workspaces,
    samePath,
    workspaceById,
    workspaceForCwd,
    createSession,
    renameSession,
    cancelSession,
    archiveSession,
  };
}

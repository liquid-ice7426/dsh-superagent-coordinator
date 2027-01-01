/**
 * Durable, plugin-owned store for Cases and their append-only audit lines.
 *
 * Session logs remain the conversation evidence; Case grants, proposals and
 * user decisions live here (not as new Session event types). Writes are
 * atomic where the platform allows it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Resolve the DSH home the same way the harness does (explicit > env > ~/.dsh). */
export function resolveDshHome(configured) {
  const env = process.env.DSH_HOME;
  const chosen = configured ?? (typeof env === 'string' && env.trim() !== '' ? env : join(homedir(), '.dsh'));
  if (chosen === '~') return homedir();
  if (chosen.startsWith('~/') || chosen.startsWith('~\\')) return resolve(join(homedir(), chosen.slice(2)));
  return resolve(chosen);
}

/** One Case store backed by `<dshHome>/superagent/cases.json`. */
export class CaseStore {
  /**
   * @param {string} dshHome - resolved DSH home.
   * @param {{ logger?: { warn?: Function } }} [options]
   */
  constructor(dshHome, options = {}) {
    this.home = resolveDshHome(dshHome);
    this.dir = join(this.home, 'superagent');
    this.casesFile = join(this.dir, 'cases.json');
    this.auditFile = join(this.dir, 'audit.jsonl');
    this.logger = options.logger;
    this.loaded = false;
    this.data = { version: 1, cases: {} };
  }

  /** Read state from disk once, backing up unreadable state instead of overwriting it. */
  load() {
    if (this.loaded) return this;
    this.loaded = true;
    try {
      mkdirSync(this.dir, { recursive: true });
      if (existsSync(this.casesFile)) {
        const parsed = JSON.parse(readFileSync(this.casesFile, 'utf8'));
        if (parsed !== null && typeof parsed === 'object' && parsed.cases !== null && typeof parsed.cases === 'object') {
          this.data = { version: 1, cases: parsed.cases };
        }
      }
    } catch (error) {
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
      try {
        if (existsSync(this.casesFile)) renameSync(this.casesFile, join(this.dir, `cases.broken-${stamp}.json`));
      } catch {
        // Keep the original file if it cannot be renamed; never silently overwrite it.
      }
      this.logger?.warn?.(`[superagent] could not read cases.json; starting empty: ${String(error)}`);
      this.data = { version: 1, cases: {} };
    }
    return this;
  }

  /** Persist the current Cases atomically. */
  save() {
    mkdirSync(this.dir, { recursive: true });
    const payload = `${JSON.stringify(this.data, null, 2)}\n`;
    const temp = `${this.casesFile}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temp, payload, 'utf8');
    try {
      renameSync(temp, this.casesFile);
    } catch {
      // Some Windows filesystems refuse rename-over-existing; fall back to a direct write.
      writeFileSync(this.casesFile, payload, 'utf8');
      try { rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
  }

  /** All stored Cases in insertion order. */
  list() {
    return Object.values(this.data.cases);
  }

  /** Read one Case. */
  get(caseId) {
    return this.data.cases[caseId];
  }

  /** Insert or replace one Case and persist. */
  put(caseValue) {
    this.data.cases[caseValue.id] = caseValue;
    this.save();
    return caseValue;
  }

  /** Remove one Case and persist (used to roll back a failed provision). */
  remove(caseId) {
    if (!Object.hasOwn(this.data.cases, caseId)) return false;
    delete this.data.cases[caseId];
    this.save();
    return true;
  }

  /** Latest Case for one superagent Session, regardless of status. */
  latestForSuperagent(superagentSessionId) {
    let latest;
    for (const item of this.list()) {
      if (item.superagentSessionId !== superagentSessionId) continue;
      if (latest === undefined || (item.updatedAt ?? 0) >= (latest.updatedAt ?? 0)) latest = item;
    }
    return latest;
  }

  /** Active, awaiting or paused Case for one superagent Session. */
  openForSuperagent(superagentSessionId) {
    return this.list().find(
      (item) => item.superagentSessionId === superagentSessionId
        && (item.status === 'active' || item.status === 'awaiting_user' || item.status === 'paused'),
    );
  }

  /** Case in which `targetSessionId` is currently a participant and not terminal. */
  openForTarget(targetSessionId) {
    return this.list().find(
      (item) => (item.status === 'active' || item.status === 'awaiting_user' || item.status === 'paused')
        && item.targets.some((target) => target.sessionId === targetSessionId),
    );
  }

  /** Append one audit line to the durable JSONL ledger. */
  appendAudit(auditEntry) {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.auditFile, `${JSON.stringify(auditEntry)}\n`, 'utf8');
  }
}

/**
 * Durable store for SA "request a Case" proposals. Requests are separate from
 * Cases so an undecided proposal never masquerades as an authorized Case; a
 * decision is recorded before the Case (if approved) is created.
 *
 * Backed by `<dshHome>/superagent/case-requests.json`. Pending requests are
 * shown to the user in an in-session approval modal; decided requests remain
 * as a small audit history and are visible to SA through `superagent_status`.
 */
export class CaseRequestStore {
  /**
   * @param {string} dshHome - resolved DSH home.
   * @param {{ logger?: { warn?: Function }, maxDecided?: number }} [options]
   */
  constructor(dshHome, options = {}) {
    this.home = resolveDshHome(dshHome);
    this.dir = join(this.home, 'superagent');
    this.file = join(this.dir, 'case-requests.json');
    this.logger = options.logger;
    this.maxDecided = Number.isFinite(options.maxDecided) ? Math.max(1, Math.trunc(options.maxDecided)) : 100;
    this.loaded = false;
    this.data = { version: 1, requests: {} };
  }

  /** Read state from disk once; back up unreadable state instead of overwriting it. */
  load() {
    if (this.loaded) return this;
    this.loaded = true;
    try {
      mkdirSync(this.dir, { recursive: true });
      if (existsSync(this.file)) {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
        if (parsed !== null && typeof parsed === 'object' && parsed.requests !== null && typeof parsed.requests === 'object') {
          this.data = { version: 1, requests: parsed.requests };
        }
      }
    } catch (error) {
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
      try {
        if (existsSync(this.file)) renameSync(this.file, join(this.dir, `case-requests.broken-${stamp}.json`));
      } catch {
        // Keep the original file if it cannot be renamed.
      }
      this.logger?.warn?.(`[superagent] could not read case-requests.json; starting empty: ${String(error)}`);
      this.data = { version: 1, requests: {} };
    }
    return this;
  }

  /** Persist the current requests atomically (with a Windows rename fallback). */
  save() {
    mkdirSync(this.dir, { recursive: true });
    const payload = `${JSON.stringify(this.data, null, 2)}\n`;
    const temp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(temp, payload, 'utf8');
    try {
      renameSync(temp, this.file);
    } catch {
      writeFileSync(this.file, payload, 'utf8');
      try { rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
  }

  /** All requests in insertion order. */
  list() {
    return Object.values(this.data.requests);
  }

  /** Read one request. */
  get(requestId) {
    return this.data.requests[requestId];
  }

  /** Insert or replace one request and persist; trims old decided requests. */
  put(request) {
    this.data.requests[request.id] = request;
    const decided = this.list()
      .filter((item) => item.status !== 'pending')
      .sort((left, right) => (left.decidedAt ?? left.createdAt ?? 0) - (right.decidedAt ?? right.createdAt ?? 0));
    const overflow = decided.length - this.maxDecided;
    for (let index = 0; index < overflow; index += 1) {
      const item = decided[index];
      if (item !== undefined && item.id !== request.id) delete this.data.requests[item.id];
    }
    this.save();
    return request;
  }

  /** Remove one request and persist (used for cancellation/cleanup). */
  remove(requestId) {
    if (!Object.hasOwn(this.data.requests, requestId)) return false;
    delete this.data.requests[requestId];
    this.save();
    return true;
  }

  /** Pending request owned by one Superagent Session, newest first. */
  pendingFor(sessionId) {
    for (const item of this.list()) {
      if (item.status === 'pending' && item.superagentSessionId === sessionId) return item;
    }
    return undefined;
  }

  /** Newest request (pending or decided) owned by one Superagent Session. */
  latestFor(sessionId) {
    let latest;
    for (const item of this.list()) {
      if (item.superagentSessionId !== sessionId) continue;
      if (latest === undefined || (item.createdAt ?? 0) >= (latest.createdAt ?? 0)) latest = item;
    }
    return latest;
  }

  /** Cancel/remove every pending request owned by a deleted Superagent Session. */
  cancelForSession(sessionId, { status = 'cancelled', reason = 'session-deleted', at = Date.now() } = {}) {
    const changed = [];
    for (const item of this.list()) {
      if (item.superagentSessionId !== sessionId || item.status !== 'pending') continue;
      item.status = status;
      item.decision = status;
      item.decidedAt = at;
      item.decisionReason = reason;
      changed.push(item);
    }
    if (changed.length > 0) this.save();
    return changed;
  }
}

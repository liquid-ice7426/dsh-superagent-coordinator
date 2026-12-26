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

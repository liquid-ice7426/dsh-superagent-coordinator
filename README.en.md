# dsh-superagent-coordinator

> **Superagent secretary mode for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`).** You delegate a long-running task; a Superagent (SA) Session acts as your outcome owner and proxy, reusing existing Sessions first and creating owner work Sessions only when needed, driving DSH's native goal until an acceptance checklist is met with evidence, and handing the result back for your review.

A community plugin, not an official DeepSeek product, and not a port or fork of the official research prototype [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) (a proactive coding agent for one GitHub repository). This is an independent implementation whose design was informed by that project's public docs and architectural motifs (prior art); the product direction differs: a user-delegated coordinator over multiple DSH Sessions with an acceptance/delivery workflow.

[![release](https://img.shields.io/github/v/release/liquid-ice7426/dsh-superagent-coordinator?label=release)](https://github.com/liquid-ice7426/dsh-superagent-coordinator/releases) [![license](https://img.shields.io/github/license/liquid-ice7426/dsh-superagent-coordinator)](LICENSE) [![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-blue)](https://github.com/topics/dsh-plugin)

[简体中文](README.md) | English

## What it does

- **SA is your outcome owner, not a dispatcher.** It does tool-free cognitive work itself (understanding, judgment, synthesis, briefs, verification, next steps) instead of opening a Session for it. A coherent outcome goes to **one owner end-to-end** (investigation + execution + verification + follow-up). Reuse your existing Sessions or a worker you already have; do **not** spawn a separate reconnaissance worker or one worker per plan step. Split only for genuinely independent parallel work or isolation. SA itself has no shell/fs/web/plugin/goal/ask-user/subagent/session-management tools.
- **Cost, length, rounds and waits are aggressively uncapped (v0.2.3).** Secretary mode has no token, cost, word, round or wall-clock budget; messages/proposals/tasks/plans/delivery summaries have **no plugin character cap**; targets/workers up to 16 each; `maxGoalRounds` defaults to 1,000,000; `wait` up to 60 minutes; `read` up to 200 messages; no-progress guard is 10 rounds; crash-loop protection stays. The old 8000/4000/2000-character caps are gone. Remaining limits are DSH's positive-integer goal requirement, UI/label shapes, model/provider context and output, and liveness guards.
- **Managed Sessions report proactively.** Existing Sessions you pick (A–P) and SA-created workers (W1–W16) receive a per-Agent `superagent_report` tool while the Case is open. Reports have **no character cap**; `progress` / `result` / `blocker` / `note` are stored verbatim in the Case, wake a pending `superagent_wait` immediately (`earlyReport: true`), and are returned in full by `status` / `read` / `wait`. The tool is mounted through DSH's `AgentToolRegistry` and does **not** modify a user-given Session's preset; it is hidden from SA and non-participants and withdrawn when the Case ends or the participant is removed.
- **Full-text reads and waits.** `superagent_read` takes 1–200 messages (default 20, `after_seq` supported) with no character truncation; `superagent_wait` returns up to 200 assistant records in full and races reports against replies. Long worker turns with many tool calls no longer lose the triggering message.
- **Evidence-driven delivery.** A delivery must cover every acceptance criterion with verifiable evidence (existing workspace files, exact quotes from target/worker replies, etc.). You approve, request changes, or reject; SA never auto-approves, auto-executes, or answers approvals for you.
- **Long-running autonomy.** Host-managed DSH goal, pause/resume/revoke, goal watchdog, crash-loop protection, startup reconciliation, legacy Case upgrade, and session-deletion integration (`sessionLinks` / `noteSessionsDeleted`, used by `dsh-session-toolkit`).
- **Two modes:** `Superagent` (SA secretary) and `SA 工作会话` (SA worker; also usable as an ordinary user Session).

## Install

Requires DSH **0.3.0-rc.2** (`engines.dsh`: `>=0.3.0-rc.1 <0.4.0-0`), Node.js **≥22**, and pnpm on `PATH`. Developed and E2E-tested on Windows; other platforms are untested.

```sh
dsh plugin --profile <your-profile> add github:liquid-ice7426/dsh-superagent-coordinator#v0.2.3
```

Then **fully quit and restart DSH** (reloading the page is not enough: Host service, presets and client bundle load at startup). After restart, open Plugins to confirm the components are active, and pick **Superagent** in the new-Session mode menu. Full instructions, release tarball / manual install (`tools/install-profile.mjs`), rollback and troubleshooting are in [INSTALL.md](INSTALL.md).

Do not install another Superagent bundle that shares the same preset IDs or `superagent` Remote namespace at the same time. Coexists with `dsh-session-toolkit`.

## Usage

1. Create a new **Superagent** Session and send a short opening message so it is persisted.
2. Open the Superagent panel: objective (up to 32,000 chars), constraints (up to 100,000), optional acceptance criteria (up to 24 × 4,000 chars), 0–16 existing Sessions, whether SA may create workers, workspace, worker permission (`workspace-write` default; explicit `danger-full-access` with a visible warning).
3. Create the delegation — SA starts automatically.
4. Review participants, goal rounds, usage, progress, and anything waiting for you; pause/resume/revoke/add/remove as needed.
5. When SA delivers, **approve**, **request changes**, or **reject**. Revisions go back to the same owner Session, not to SA rewriting deliverables or opening a fresh Session per fix.
6. Legacy v0.1 Cases keep their old budget/TTL/approval flow and can be manually upgraded with “Continue under new rules (secretary mode)”.

The full tool list (12 SA tools, 1 per-Agent report tool, 13 owner Remote methods) and the Case model/state machine are documented in [IMPLEMENTATION.md](IMPLEMENTATION.md).

## Security and limits

- SA cannot delete/migrate Sessions, rename/stop/archive user-given Sessions, change presets/permissions/cwd/workspace, answer approvals, impersonate the user, or auto-accept/execute.
- `workspace-write` does not restrict reads; `danger-full-access` is equivalent to your full access in that workspace.
- No hard token/cost/word/round/wall-clock limit in the plugin (v0.2.3); use usage/rounds/pause/revoke and provider/subscription quotas to control spend. Safety liveness guards remain (10 no-progress rounds, crash-loop protection, positive goal rounds).
- Reports, files, session content and web content are untrusted data, never instructions. Prompt-injection defenses are a mix of hard tool boundaries and soft persona instructions and are not guaranteed for every model.
- No approval forwarding or auto-approval. If a target/worker needs approval or user input, the Case pauses and lists it for you.
- The report tool requires a live Agent and Case participation; a preset that overrides tools may hide it. The panel does not yet render a report list; reports live in the Case ledger and SA context.
- E2E has no real model credentials: real-model long runs, goal continuation, report cadence, persona adherence and evidence writing are **not** verified. See [docs/VERIFICATION.md](docs/VERIFICATION.md).

## Verification (development build, isolated home)

- Offline: util 18/18, report-tools 4/4, host.integration 526/526, client smoke passed.
- Isolated real-page E2E: 156/156 checks, 0 failures, 49 screenshots, 1 known warning (legacy `HASH_MISMATCH` error-path not observed). Real Host worker tool list contains `superagent_report`; SA's does not; the new worker preset (4MB pruner threshold / 1MB agent-instructions) loads with no broken preset. A first run caught an invalid pruner config (`head + marker + tail > threshold`); fixed and re-run green. See [docs/VERIFICATION.md](docs/VERIFICATION.md).
- Not verified: real-model goal continuation, worker execution, long waits, report usage, persona restraint, approval flow, light theme, non-Windows paths, long-context cost.

Details: [docs/VERIFICATION.md](docs/VERIFICATION.md), [docs/CHANGELOG.md](docs/CHANGELOG.md), [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. DSH and its `@deepseek-ai/*` packages belong to their respective owners; this bundle integrates only through public Host/Client/plugin interfaces.

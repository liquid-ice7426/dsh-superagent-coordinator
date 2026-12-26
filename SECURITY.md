# Security

## Reporting a vulnerability

Please report security issues **privately** through GitHub's
[private vulnerability reporting](https://github.com/liquid-ice7426/dsh-superagent-coordinator/security/advisories/new)
for this repository. Do not open a public issue with exploit details, real
Case/Session content, hostnames, tokens or credentials.

Please include: affected version/commit, DSH version, a minimal reproduction
(redacted), impact and suggested fix if known. Reports are handled on a
best-effort basis; this is a community project without a bounty program.

## Scope and security model

This bundle is a local, single-owner DSH plugin. It does **not** implement
multi-user isolation, remote authorization, token/cost caps, or a sandbox for
worker Sessions.

- **Owner authority.** The 13 `superagent/*` Remote methods are owner-local UI
  actions. They are not exposed to SA or worker models. Any local process with
  access to the DSH profile can drive them.
- **SA authority.** SA has no shell, filesystem, network, plugin, goal,
  ask-user, subagent or session-control tools. It can only act on Sessions in
  the Case's `targets` list through `agent-message` and Host-managed Session
  operations.
- **Worker authority.** SA-created workers use the `superagent-worker` preset
  and the Case's chosen permission, pinned before the first follow-up.
  `workspace-write` does **not** restrict reads; `danger-full-access` is
  equivalent to the user's full access in that workspace. Choose carefully.
- **Approvals.** SA never answers approvals or user-input requests. If a target
  or worker needs approval/input, the Case is paused and the request is left
  for the user in the corresponding Session. There is no approval forwarding.
- **Data flow.** `superagent_report` is a one-way participant → SA channel. It
  stores full report text in the Case ledger (`$DSH_HOME/superagent/cases.json`)
  and forwards it to the SA Session. Reports are treated as untrusted data, not
  instructions. Do not put credentials or secrets in reports, Case fields,
  messages or workspace files.
- **No credential access.** The plugin does not read model/account credentials,
  DSH auth files or environment tokens. `superagent_report`/Case/Session data
  stay in the local DSH home; the plugin does not phone home.
- **Prompts are untrusted input.** Participant messages, reports, files, web
  content and logs can contain prompt-injection attempts. Hard tool boundaries
  (SA has no fs/shell; targets are read-only; message origin labels; Case state
  machine) and soft persona rules both apply; no model-based agent is immune to
  prompt injection. Review deliveries and approval/input requests yourself.
- **Uninstalling / disposing.** Removing the bundle leaves `$DSH_HOME/superagent/`
  data in place. Back up and delete it yourself if needed.

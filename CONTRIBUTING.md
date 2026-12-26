# Contributing

Thanks for considering a contribution. This is a small community plugin for
DeepSeek Harness (DSH 0.3.0-rc.2). Keep changes focused and documented.

## Ground rules

- Don't commit credentials, tokens, cookies, private keys, real Case/Session
  content, screenshots containing local paths, or `tmp/` artifacts. `tmp/` and
  `node_modules/` are gitignored.
- Don't add a dependency unless it is unavoidable and clearly documented. The
  package is intentionally pure JavaScript with no runtime npm dependencies;
  `@deepseek-ai/*` imports are resolved by the DSH runtime.
- Do not broaden SA's authority (fs/shell/web/network/plugin/session-control,
  deleting user Sessions, changing user-given Session presets or permissions,
  answering approvals, auto-accepting deliveries) without a strong design
  discussion.
- Keep the legacy v0.1 negotiation flow and old Case records working; new
  behavior generally belongs in secretary mode or a backwards-compatible
  optional field.
- Reports/reads are full-text by design: do not reintroduce character
  truncation in `superagent_report`, `superagent_read` or `superagent_wait`
  without discussing context-window tradeoffs. Message-count limits are fine.
- E2E and probes must use an isolated `DSH_HOME`/profile. Never point tests or
  probes at a real `~/.dsh` or a real profile.
- UI text must stay in both `zh` and `en` in `lib/client.js`; keep existing
  `data-sa-*` attributes stable for tests.

## Development setup

Requirements: Node.js ≥22, DSH 0.3.0-rc.2 runtime, pnpm (if installing via
`dsh plugin`), and for the full E2E a local DSH installation plus headless
Edge. See [INSTALL.md](INSTALL.md) for installing and running the plugin.

Offline tests import `@deepseek-ai/*` from a DSH runtime. Point the runner at a
DSH `node_modules` directory (containing `@deepseek-ai/cordis`):

```sh
node test/run-all.mjs "<path-to-dsh>/node_modules"
# or: DSH_RUNTIME_NODE_MODULES=<...>/node_modules node test/run-all.mjs
# or create a node_modules link/junction to that directory and run:
node test/run-all.mjs

# no DSH runtime needed:
node --test test/util.test.mjs
node test/client.smoke.mjs
```

The runner uses a junction/symlink for `./node_modules` when absent; after a
fresh checkout, link your DSH runtime's `node_modules` there. Do not commit it.

E2E (isolated `DSH_HOME` + temp profile + headless Edge; no real model
credentials):

```sh
$env:DSH_NODE_EXECUTABLE = "<DSH executable>"
$env:DSH_BIN = "<path-to>/dsh/lib/bin.js"
$env:EDGE_PATH = "<msedge executable>"
node test/host.e2e.mjs --port 51640 --results tmp/e2e
```

The E2E script refuses `--home` values equal to or containing `~/.dsh` or your
home directory. It never modifies the desktop profile. Do not add paths or
credentials of your own machine to the repository.

## Pull requests

1. Keep the diff scoped; describe user-visible behavior and any Case/ledger
   schema changes.
2. Run:
   - `node --test test/util.test.mjs`
   - `node test/client.smoke.mjs`
   - `node test/run-all.mjs "<dsh-runtime-node_modules>"`
   - E2E if you touched Host, client, presets, persona or docs claims.
3. Update `docs/CHANGELOG.md` and the affected docs (`README.md`,
   `README.en.md`, `INSTALL.md`, `IMPLEMENTATION.md`, `docs/VERIFICATION.md`).
4. If behavior is unverified with real models, say so explicitly in the PR and
   docs. Don't claim real-model completion from credential-less E2E.

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

By contributing, you agree your contributions are licensed under the
repository's MIT License.

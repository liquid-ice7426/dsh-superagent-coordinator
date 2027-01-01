# 安装、升级、回滚与排障

适用版本：DSH **0.3.0-rc.2**（`engines.dsh`: `>=0.3.0-rc.1 <0.4.0-0`）、Node.js **≥22**、pnpm 在 PATH。开发与 E2E 在 Windows 上验证；其他平台尚未实测。

> 本插件是社区项目，不是 DeepSeek 官方产品。安装/升级前建议备份 `$DSH_HOME/superagent/`。不要同时安装与本插件共用 `superagent` 模式/Remote 命名空间的其他 Superagent 类 bundle。

## 1. 安装前

- 安装本身**不会**启动或重启 DSH；装完必须**完全退出并重新启动 DSH** 才会加载新 Host 服务、preset 与浏览器 bundle。
- 一个 DSH 安装里可能有多个 profile（Desktop 通常是 `desktop`，Web 通常是 `web`）；把下面的 `<profile>` 换成你实际启动的 profile。
- 本包是纯 JavaScript、无构建步骤、无运行时 npm 依赖：`@deepseek-ai/*` 由 DSH 运行时解析，不需要 `allowBuilds`。
- 本包声明了 `dsh.bundle.patch`（`cordis.patch.yml`）和 `dsh.client`，因此可以通过 `dsh plugin add` 安装；只声明 `dsh.client` 不足以安装。

## 2. 安装方式

### 2.1 DSH 插件命令（推荐）

```sh
dsh plugin --profile <profile> add github:liquid-ice7426/dsh-superagent-coordinator#v0.3.0
```

- 固定 tag（`#v0.3.0`）或 commit（`#<sha>`）可避免上游更新悄悄改变实际运行代码；需要跟随 main 时可省略 `#...`。
- `dsh plugin` 会把参数转发给该 profile 的 pnpm。若不带 tag 的 npm 包刚发布，pnpm 可能仍解析到 24 小时前的旧版本；请显式写版本/tag。
- 安装完成后**完全退出并重启 DSH**。

### 2.2 Release 包（可选）

从 [Releases](https://github.com/liquid-ice7426/dsh-superagent-coordinator/releases) 下载 `dsh-superagent-coordinator-0.3.0.tgz`，然后：

```sh
dsh plugin --profile <profile> add <path-to>/dsh-superagent-coordinator-0.3.0.tgz
```

再完全重启 DSH。

### 2.3 手动安装脚本（备用，不需要 pnpm 访问 GitHub）

适合离线环境、GitHub 不可达，或想精确控制复制内容。脚本只改目标 profile：

- 复制包到 `<profile>/node_modules/dsh-superagent-coordinator`；
- 在 `<profile>/package.json` 的 `dependencies` 写 `file:<复制后的绝对路径>`（不是 `link:` 回源码目录）；
- 把 `dsh-superagent-coordinator` 追加到 `dsh.profile.bundles`（去重）；
- 修改前备份 `<profile>/package.json` 与 `<profile>/cordis.patch.yml` 为 `.bak-superagent-<时间戳>`；
- 不修改其他插件、依赖或 bundle 顺序；不触碰 `$DSH_HOME/superagent/` 数据。

```sh
# 默认目标：$DSH_HOME/profiles/desktop（或 ~/.dsh/profiles/desktop）
node tools/install-profile.mjs --dry-run --json
node tools/install-profile.mjs --json

# 指定 profile
node tools/install-profile.mjs --profile "<profile-dir>" --strict --json
```

安装脚本 `--json` 会返回备份路径、安装目录、复制文件列表与 `file:` 依赖；核对安装目录的 `lib/*.js`、`cordis.patch.yml` 与仓库一致。然后完全退出并重启 DSH。

> 脚本默认假设 DSH 的 desktop profile 位于 `$DSH_HOME/profiles/desktop` 或 `~/.dsh/profiles/desktop`；其他启动方式请用 `--profile <dir>` 明确指定。

## 3. 重启后确认

1. 打开「插件」页：应看到本 bundle 的 Host 服务与两个 preset 行已加载、无报错（顶层组件以插件页实际列出为准），`superagent-tools` 作为 preset 子项为 active；
2. 新建会话 → 模式菜单出现 **Superagent** 与 **SA 工作会话**；
3. 选 **Superagent** 新建会话，发送一句开场（如 `准备接任务`）让会话落盘；输入框下方出现 **Superagent** 按钮；
4. 打开面板，填写目标/验收标准/参与者/工作区/权限，点**创建委托**；SA 自动开始（GoalBar 出现，创建后无需再发消息启动）；
5. 真实模型（有凭据）下观察 `superagent_plan` / `superagent_spawn` / `superagent_send` / `superagent_wait` 等；无凭据时 SA 首轮可能 `MISSING_CREDENTIAL`，Case 仍会创建，可检查 UI/状态。

## 4. 升级

1. 备份 `$DSH_HOME/superagent/{cases.json,audit.jsonl,case-requests.json}`（建议连 `*.broken-*.json` 一起；旧版可能没有 `case-requests.json`）；
2. 用新的 tag/commit 重跑 `dsh plugin --profile <profile> add github:...`（或手动脚本）；
3. **完全退出并重启 DSH**；
4. 检查旧 Case 是否仍在面板中；旧版 Case 不会自动升级、不会自动发消息，需要时在面板点「按新规则继续（秘书模式）」。

> 旧 Case 的 `targets`、`proposals`、`audit` 会保留；`upgradeCase` 只对 legacy 的 `active | awaiting_user | expired` 生效。终态旧案不显示升级按钮。

> **v0.2.3 升级提示**：新建 Case 默认 `maxGoalRounds=1,000,000`、最多 16 个用户会话/16 个 worker、验收最多 24 条×4000 字；秘书模式消息/提案/任务/计划/交付摘要无插件字符上限，`read` 1–200 条、`wait` 最长 60 分钟。**旧 Case 保留其已保存的 policy**（例如旧的上限 4 个目标/4 个 worker、100 轮）；如需新上限，新建 Case 最稳妥。SA persona 与工具描述已改为“结果 owner/资源优先/单 owner 端到端/成本不设限”，旧 SA 会话的历史不会自动改写，建议新开 SA 会话/Case 观察新行为；旧 Case 可继续，但可能仍带旧习惯。

> **v0.3.0 升级提示**：新增 SA 申请 Case + 会话内批示窗口、`superagent_goal`、用户/SA 身份信封、浅色模式 token 层；`case-requests.json` 为 v0.3 新增，旧版忽略它。已有 Case 的 `goalObjective` 为空时按 Case objective/constraints 生成 goal；SA/worker 既有会话历史不会被改写。回滚旧版后，已创建的待批示请求/已批准 Case 仍留在账本中，旧代码可能无法处理，回滚前请备份。

## 5. 回滚与卸载

### 5.1 用 `dsh plugin` 安装的

```sh
dsh plugin --profile <profile> remove dsh-superagent-coordinator
```

然后完全退出并重启 DSH。卸载不会删除 `$DSH_HOME/superagent/`；如需彻底清理，先备份再删除该目录（会丢 Case/审计）。

### 5.2 用安装脚本安装的

```sh
node tools/revert-profile.mjs --profile "<profile-dir>" --json
```

回滚会移除本包的依赖条目、bundle 条目与已复制目录；不动其他插件；安装时的备份保留为 `*.bak-superagent-*`。整份恢复安装前 manifest：

```sh
node tools/revert-profile.mjs --profile "<profile-dir>" --restore-backup "<profile-dir>/package.json.bak-superagent-<timestamp>"
```

回滚到 v0.1 后，v0.2+ 新建的 secretary Case 仍会留在 `cases.json`（旧代码可能无法继续），旧 legacy Case 仍按旧规则；建议回滚前先备份 `cases.json` / `audit.jsonl`。

## 6. 数据与备份

- 唯一账本：`$DSH_HOME/superagent/cases.json`（`version: 1`、新 Case `caseVersion: 2`）、`audit.jsonl` 与 v0.3 `case-requests.json`；Case 正文/报告/交付存在 `reports` / `revisions` 中，worker/SA 会话正文在 DSH Session 日志里。
- 安装/升级/卸载脚本**不会**读取或修改 `$DSH_HOME/superagent/`；但重启后新版本的启动 reconcile / watchdog 可能会处理已有 Case，因此升级前仍建议备份。
- 损坏的 Case 文件会在读取时被备份为 `cases.broken-<timestamp>.json` 并按可恢复部分处理；极端损坏/手动改文件可能需要人工恢复。
- `sessionLinks` / `noteSessionsDeleted` 是 Host-only（非 Remote）方法：删除 SA 会话会撤销其未终态 Case 并取消 SA/worker turn；删除参与者会从 Case 移除；进行中的 secretary Case 会被置 `paused` + `pausedReason: 'session-deleted'`。实际删除由 `dsh-session-toolkit` 等外部工具执行，本插件不删除 Session 文件。
- `$DSH_HOME/profiles/...` 的 manifest 已由安装/卸载脚本备份；不要手工改正在运行的 Case（会与 goal/会话状态不一致）。

## 7. 排障

| 现象 | 排查 |
|---|---|
| 模式菜单没有 Superagent | 确认装到了实际启动的 profile；**完全退出重启**；插件页看 `superagent-service` / `preset-superagent` 是否 active；看是否有其他 Superagent 类 bundle 冲突。 |
| 插件页有组件但面板不出现 | 确认会话是 `Superagent` preset 且已落盘（发过一句开场）；刷新页面；看浏览器 console 是否有 client 加载错误。 |
| 创建委托报 `AUTONOMY_UNAVAILABLE` | 当前 DSH Host 没有可用的 `goals` 服务（或 preset/goal 装配被改动）；确认 DSH 0.3.0-rc.2 的 goals/goal-round-driver 组件 active。 |
| 创建后 SA 不动 | 无模型凭据（首轮 `MISSING_CREDENTIAL`）或 provider 失败；看 SA 会话/GoalBar；配好凭据；可在面板继续/重试；Case 可能被 watchdog 标为待处理。 |
| 创建 worker 报权限/工作区错误 | 检查 Case 的 workspace 是否存在、`workerPermission` 是否被允许、该 Case 的 worker 上限（新 Case ≤16，旧 Case 可 4，见 Case policy）；`danger-full-access` 需要显式选择。 |
| 报告没送到 SA / SA 没醒 | 确认报告者是 open Case 参与者且 Agent 存活；SA 空闲时以 `agent-message` 唤醒，SA 正在 `wait` 时由等待竞速返回；Case `awaiting_user`/`paused` 时报告只存不唤醒，恢复后由 `status`/`wait`/`read` 取。 |
| `superagent_read` 看不到某条消息 | `read` 只读可见 user/assistant 文本（不含工具输出/附件字节）；`limit` 最大 200（默认 20），用 `after_seq` 增量；`status` 的未读报告与 `read` 的 `reports` 是独立通道。 |
| `state`/Remote 报 `INTERNAL` | 看 Host 日志与 `$DSH_HOME/superagent/cases.json`；损坏文件会备份为 `cases.broken-*.json`；旧版可能不认识新字段。 |
| 批示窗口没弹出/不更新 | 自动弹窗只作用于当前选中的 SA 会话；其他会话看侧栏「待你批示」并点开该会话。dock 每 3s 轮询；待批示请求持久化在 `case-requests.json`（损坏会备份为 `case-requests.broken-*.json`）；SA 会话被删除时请求自动取消。 |
| SA 申请后审批了但没继续 | 工具仍在等待时结果直接返回；Host 重启/工具中断时拒绝/批注通过 Host 通知唤醒 SA，批准同时启动 goal；若无反应，检查 SA 会话存活与模型凭据，或发消息让 SA 调 `superagent_status` 看 `latestCaseRequest`。 |
| SA 编辑/恢复 goal 无效果 | 仅 `active`/`paused`/可恢复 `awaiting_user(stalled/interrupted)` 可恢复；待验收/升级/协议待决不可 resume；`max_goal_rounds` 须大于已开始轮次；编辑只改 goal 文本，不改 Case 目标/验收；看审计 `goal-edit`/`goal-resume`。 |
| 浅色下仍发淡 | 确认 DSH 主题已切到浅色（`body[data-ds-dark-theme]` 缺失）；自定义主题/第三方 CSS 可能覆盖 token；重启加载新 bundle。 |
| 想彻底重来 | 备份后停 DSH，删除 `$DSH_HOME/superagent/`（丢 Case/审计），重装/重启。 |

## 8. 安全提醒

- 真实任务/写文件前确认 Case 里 worker 权限与工作区；`danger-full-access` 等于用户全权，SA 可间接执行你所能做的一切。
- 旧 `cases.json` / `audit.jsonl` / `case-requests.json` 是账本；升级前备份；不要手工改正在运行的 Case；不要手工把请求改成已批准（批准必须经 `decideCaseRequest` 才会创建/授权）。Host 通知使用独立插件 source，不是用户消息。
- 真实模型成本无插件硬上限（v0.2.3 起无 token/费用/字数/轮次/墙钟预算）；用面板用量、Goal 轮次、暂停/撤销控制；provider/订阅额度、模型上下文与单次输出是最终约束。安全护栏仍保留：无进展 10 轮暂停、crash-loop 保护、goal 正整数、参与者范围限制。
- 报告、文件、目标/worker 内容一律是不可信数据；不要把凭据、令牌、私钥写入 Case、报告或工作区文件；本插件不读取或转发你的模型/账号凭据。

## 9. 隔离页面 E2E（开发/复核）

E2E 使用临时 `DSH_HOME`、临时 profile（从内置 `web` profile 创建）与无凭据模型回合（按预期 `MISSING_CREDENTIAL`）；不会读写真实 `~/.dsh` 或 desktop profile。需要本机 DSH Desktop/CLI 与无头 Edge：

```sh
$env:DSH_NODE_EXECUTABLE = "<DSH executable>"
$env:DSH_BIN = "<path-to>/dsh/lib/bin.js"   # 如 app.asar 内的 dsh/lib/bin.js（先解包）
$env:EDGE_PATH = "<msedge executable>"
node test/host.e2e.mjs --port 51640 --results tmp/e2e
```

参数：`--port <n>`、`--results <dir>`、`--keep`、`--home <dir>`（必须不是 `~/.dsh`）、`--legacy-only` / `--v02-only`。v0.3 额外覆盖：浅色模式（`prefers-color-scheme: light`）下暂停/活跃/选中标签、面板与浮钮样式；Host 停机期间预置 `case-requests.json`，重启后无等待者时自动弹出批示窗口并测试批注/拒绝/批准创建 Case + goal。没有模型凭据时 E2E 只验证到 goal 首轮、worker 派工、状态机/UI/证据校验/权限投影/工具挂载，不声称真实模型完成。

离线测试需要 DSH 运行时的 `node_modules`（`@deepseek-ai/*`）；纯 util 与 client smoke 不需要：

```sh
node test/run-all.mjs "<path-to-dsh>/node_modules"
node --test test/util.test.mjs
node test/client.smoke.mjs
```

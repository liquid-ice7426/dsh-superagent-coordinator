# 验证记录与覆盖范围

> 验证环境：DSH **0.3.0-rc.2**（Windows desktop 构建）、Node.js 24、隔离 `DSH_HOME` + 临时 profile、**无真实模型凭据**。全部测试均不读写真实 `~/.dsh` 或 desktop profile。本仓库不提交 E2E 生成的截图（截图可能包含运行机器的本地路径）；测试结果由脚本现场生成。

## 1. 离线测试

命令：`node test/run-all.mjs <dsh-runtime-node_modules>`（纯 util/client 检查可单独运行，见 README）。

| 套件 | 结果 | 覆盖 |
|---|---|---|
| `test/util.test.mjs` | **19/19** | 预算/护栏纯函数（16 目标/worker、24×4000 criteria、1,000,000 默认轮次/上限 1e9、wait 60 分钟）、hash、证据校验、ref/title（W1..W16）、`boundMessages`（可 Infinity）、`formatReportMessage` 全文信封、`formatOutboundMessage` 身份信封/报告提示、`extractTranscript` 过滤 runtime/time-context 环境快照 |
| `test/report-tools.test.mjs` | **4/4** | 真实 DSH `AgentToolRegistry`/`defineTool`：per-Agent 工具作用域、参与者变更事件、prompt section 作用域（含 SA/Host 身份规则）、缺少 seams 时优雅跳过 |
| `test/host.integration.mjs` | **565/565** | legacy 回归、秘书 createCase/goal、14 工具参数/错误矩阵、交付证据矩阵、worker 创建/权限/失败清理/manage、所有权/add/remove/revoke、startup reconcile、watchdog/GoalBar、upgradeCase、14 工具注册、主动回报/全文读取、`sessionLinks`/`noteSessionsDeleted` 删除联动；v0.3 新增 Case 请求全生命周期（发现/拒绝/批注/批准/中止/会话删除/重启后 Host 通知唤醒）、goal get/edit/resume 与边界、身份信封/回复窗口、客户端批示模态/浅色结构断言 |
| `test/client.smoke.mjs` | 通过 | 客户端 bundle 语法/无 DSH client 私包导入、14 Remote 透传、slot/文案/视图/实时状态/无远程模式、批示模态自动弹出/关闭重开/批注必填/批准、待批示 marks、浅色 CSS 结构 |

## 2. 隔离真实页面 E2E

命令（需本机 DSH Desktop/CLI 与无头 Edge；环境变量见 README / INSTALL）：

```sh
node test/host.e2e.mjs --port 51640 --results tmp/e2e
```

结果（v0.3.0 本轮，2027-01-01）：**167/167 checks、0 fail、58 张截图**（旧回归/装配 **87** + v0.2/v0.3 专项 **80**；其中 v03 专项 11 项）。唯一 warning：旧流 UI 的 `HASH_MISMATCH` 错误提示路径未被 E2E 触发（错误 hash 在 RPC 层被拒且状态不变已由断言覆盖；UI 通用错误渲染由 client smoke 覆盖）。v02-only 子集 **80/80、0 fail、0 warning、29 张截图**。

E2E 使用真实 DSH Host + 真实 Web UI + 无头 Edge，覆盖：

- 旧 86 项基线回归（插件/预设装配、dock/面板、候选、建案、目标只读、撤销、seeded pending 审批/拒绝、侧栏标签/动画/紧凑布局、无 console error）；
- 秘书模式真实 UI 建案（0 目标 / 验收标准 / 允许自建 / 工作区 / 权限）、Goal 首轮与 GoalBar、owner `createWorker` 真实创建（preset / 权限投影 / 标题 / 首轮 `agent-message` / workspace-write 与 danger-full-access）；
- seeded 交付、退回修改、验收通过、拒绝、暂停/继续、escalation / input_required / stalled / interrupted、旧案升级、add/remove、删除联动场景（通过 Host 方法/账本）；
- **真实 Host 工具挂载**：读取 worker 会话日志的 `request/header`，确认 worker 工具表含 `superagent_report`（13 个工具）且 SA 工具表不含（14 个 SA 工具，含 v0.3 `superagent_request_case`/`superagent_goal`）；
- **v0.2.3 配置/限制**：真实 Host 成功加载新的 worker preset（大 `tool-result-pruner` 阈值、`agent-instructions` 1MB）且无 broken preset；SA/worker persona 新文本随 preset 加载；表单 0/16 与 24×4000 上限由 client smoke 与真实页面建案流程覆盖（E2E 建案路径仍使用 API 默认新 policy）。
- **v0.3 浅色模式**：CDP `prefers-color-scheme: light` 切换后断言 `body[data-ds-dark-theme]` 缺失；暂停 idle 标签 opacity < 0.7、无动画、面板/浮钮有可见边框；恢复后 live+selected SA 行 opacity ≥ 0.99、标签/行动画、选中描边、极光行背景与阴影存在；截图 `v02-04c/04d/05c/05d-*-light*`。
- **v0.3 重启后待批示 Case 请求**：Host 停机期间写入 `case-requests.json`；重开页面选中 SA 会话后自动弹出批示窗口（无等待者）；空批注客户端拦截；批注/拒绝均不建 Case；批准创建 active secretary Case（0 targets、allowCreate、2 条验收、goal 创建、`createCase`/`goal-create` 审计）且可撤销；截图 `v03-01..05`。
- 截图/Failure 证据输出到 `--results` 指定目录（不进入版本库）。

## 3. 未验证 / 限制

E2E 不调用真实模型（无凭据；模型回合按预期 `MISSING_CREDENTIAL`），因此以下**未验证**：

- 真实模型下 SA 的 goal 自动续跑、长 wait、`superagent_plan/spawn/send/manage/deliver/escalate` 与 worker 实际执行/写文件/产出；
- 真实模型下 SA 是否按 persona 调用 `superagent_request_case`、等待批示后继续、`superagent_goal` 的 edit/resume 调用时机与效果、身份信封对模型的约束；
- 真实模型是否主动使用 `superagent_report`、报告节奏与长报告在模型上下文中的完整性；
- persona 是否克制“不抢活”、不设字数限制、不重复索要；
- `workspace-write` 审批流、真实 `input-required`（ask-user/审批）与处理后续跑；
- 真实模型的协商、证据撰写与交付质量；
- 真实 desktop 浅色设置下的人工逐项验收、自定义 DSH 主题/第三方 CSS 兼容、非 Windows 平台路径、长上下文/费用、provider 失败/重试；
- 真实删除工具（`dsh-session-toolkit`）端到端联调：本仓库只验证 Host-only `sessionLinks`/`noteSessionsDeleted` 的行为与集成测试，实际删除由外部工具执行。

## 4. 关键验证事实

- 20,000 字 `superagent_report` 原文完整进入 Case、审计 `chars=20000`、发给 SA 的 agent-message 含全文；`status` 首次返回未读全文、二次不重复。
- 12,000+ 字目标回复经 `superagent_wait` / `superagent_read` 全文返回（`truncated:false`）；`read` 支持 `after_seq` 与 `limit` 1–200（默认 20；v0.2.3）。
- v0.2.3：20,000 字 `superagent_send` 消息不再被 `MESSAGE_TOO_LONG` 拒绝；目标/worker 上限 16、`maxGoalRounds` 默认 1,000,000、验收 24×4000；`superagent_wait` 请求超时 3,600,000ms 被正确 clamp；旧 Case 的 policy 保留旧值（4/4/100）由专门断言覆盖。
- 报告到达时进行中的 `wait` 立即返回 `earlyReport:true` + 全文，目标等待被 abort、pending 保留；`status`/`read` 返回报告；非参与者/空文本/非法 kind/无 caller/终态 Case 被拒绝，Case 撤销后 eligibility 同步撤回。
- 真实 Host 中 per-Agent 挂载生效（worker 有 `superagent_report`，SA 没有）；Case 结束/参与者移出后按 eligibility 撤回。
- v0.3：Case 请求在无等待者时由 Host 通知唤醒（插件 source `superagent-case-request`，非 `user`）；批注必填、拒绝/批注不创建 Case、批准创建 Case+goal；`superagent_goal edit` 只改 goal 文本/轮次上限、不改 Case 目标/验收；`resume` 拒绝 delivery/escalation 待决与 session-deleted；环境快照不再截断回复窗口。

（v0.2.2/v0.2.3/v0.3.0 的详细开发验收记录含环境快照与本地路径，不随仓库分发；本文件是面向公开发布的验证摘要。）

# Changelog

## v0.3.0 — in-session Case request modal, native goal control, actor identity, light mode

- **SA 主动申请 Case**：新增 `superagent_request_case`（14 个 SA 工具）与 owner Remote `decideCaseRequest`；无 Case 时 SA 可基于 `superagent_status` 的候选会话/工作区提交方案，SA 会话自动弹出批示窗口（批准并开始 / 拒绝 / 批注修改；批注重填、退回修订）。批准前不创建 Case、不授权；请求持久化在 `$DSH_HOME/superagent/case-requests.json`，重启后仍可批示；关闭窗口≠拒绝，同一请求不重复自动弹；SA 会话删除时取消待批示请求；无等待中的工具调用时用插件 source 的 Host 通知唤醒 SA。
- **原生 goal 控制**：新增 `superagent_goal`（`get`/`edit`/`resume`）；`edit` 只改 goal 执行文本/轮次上限（不改 Case 目标/约束/验收；新上限须大于已开始轮次）；`resume` 恢复 paused/disarmed/blocked/complete-not-delivered goal、继续 paused Case、清理 `stalled`/`interrupted`；不越过 delivery/escalation/agreement 待决，不恢复 session-deleted；GoalBar 编辑作为 `goalObjective` 覆盖持久化；SA 操作记 `actor=superagent` 审计。
- **用户 vs SA 身份**：SA 消息信封改为 `[from=SA(Superagent) · 非用户本人 ...]`；Host 通知 `[from=Host(Superagent) ...]` + 插件 source `superagent-case-request`；参与者 prompt 说明 SA/Host 消息不是用户审批；`extractTranscript` 过滤 `runtime-context`/`time-context` 等环境快照，`_repliesAfterTrigger` 只在真实人类消息处停止，修复环境快照可能截断回复窗口的问题；`team-message` 归为 agent 消息。
- **浅色模式视觉**：以 DSH 的 `body[data-ds-dark-theme]` 为切换点的 SA token 层；浅色深极光渐变、实心紫竖条/描边、实心选中底色、可见卡片/药丸/按钮/输入框/候选/悬浮态；标签/活行/选中行/悬浮卡/浮钮适配；空闲/终态浅色 dim `.68`（E2E 仍 < .7），live 保持 opacity 1 与动画；`DOCK_POLL_MS` 15s→3s 以更快发现待批示；`hovercard` 保持 DSH 深色卡底。
- **客户端**：待批示请求自动打开 Superagent 面板（每个 request id 仅一次）、`decideCaseRequest` 调用、批注必填校验、侧栏/dock 「待你批示」状态；14 个 Remote 透传描述符。
- **文档/测试**：新增 `docs/v03-acceptance.md`；离线 util 19/19、report-tools 4/4、host.integration 565/565、client smoke 通过；隔离 E2E 覆盖浅色视觉与重启后 pending Case request 的批示流程（见 `docs/VERIFICATION.md`）。

## v0.2.3 — outcome-owning SA, resource-first prompt, aggressively uncapped cost/limits

- **SA persona 重写（结果 owner / 资源阶梯 / 单 owner 端到端）**：SA 不再把自己定位为“只派活的项目经理”；不依赖工具的认知工作（理解、判断、归纳、比较、brief、验收、下一步）直接做。默认一个 coherent outcome 由一个 owner 端到端负责（调查 + 执行 + 验证 + 跟进）；优先复用已有会话/已有 worker；**不为“先看看/清点/调研”单独 spawn，不按 plan step 一人一 worker**；只有真正独立并行/隔离才加最少量的 owner。`superagent_plan`/`superagent_spawn` 描述同步改写，不再鼓励 per-step worker；worker persona 明确“你拥有整个结果，不要停在侦察/把计划交回”。
- **成本/长度/轮次/等待大幅放开**：秘书模式无 token、费用、字数、轮次、墙钟预算；消息/提案无插件字符上限（旧 8000）；任务 200k、计划 200k、目标 32k、约束 100k、交付摘要 100k、自评 20k、问题 20k、选项 12×2000、反馈/回答 20k、证据/未决项 100×4000；目标/worker 各 16（A–P / W1–W16）；验收 24×4000；`maxGoalRounds` 默认 1,000,000（上限 1e9）；`wait` 最长 60 分钟；`read` 1–200（默认 20），wait 返回最多 200 条 assistant 记录；无进展护栏 3→10 轮；crash-loop 保护（10min 3 次）保留。worker `tool-result-pruner` 阈值 8KB→4MB、`agent-instructions` 上限 64KB→1MB，避免大输出/说明被悄悄截断。
- **表单/文案**：用户会话 0–16、验收 24×4000、目标 ≤32000、约束 ≤100000；旧 Case 保留其已保存 policy（例如 4 目标/4 worker/100 轮），新 Case 用新默认；`createCase` 不传 `maxGoalRounds` 用 1,000,000。
- **兼容**：legacy v0.1 Case 仍按旧预算/TTL/4000 字单条/审批 UI；升级后进入秘书模式新护栏；外部 API 名称不变。
- **验证**：离线 util 18/18、report-tools 4/4、host 526/526、client smoke；隔离真实页面 E2E **156/156、0 fail、49 张截图、1 条已知 warning**（首次运行发现 pruner 配置不合法并修复后重跑）。详见 `docs/VERIFICATION.md`。

## v0.2.2 — proactive reports, full-text reads, SA role

- **`superagent_report`（per-Agent，受管会话 → SA）**：用户给定会话（A–D）与 SA 自建 worker（W1–W4）在 open Case 期间通过 DSH `AgentToolRegistry` 获得该工具；不修改对方 preset，不暴露给 SA/无关会话，Case 结束/移出后撤回。`text` 无字数上限，`kind` ∈ `progress|result|blocker|note`；全文写入 Case `reports`（R1..）。
- **报告唤醒等待**：`superagent_wait` 与未读报告竞速；报告先到立即返回 `earlyReport:true` + 全文并中止对目标的等待；`superagent_status` 返回未读报告全文并标记已读；`superagent_read` 返回该参与者全部报告；未读报告不会重复。
- **全文读取**：`superagent_read` 1–20 条（`after_seq` 增量），`superagent_wait` 最多 20 条 assistant 记录，**取消 2000/4000 字截断**；`_repliesAfterTrigger` 读取 1000 条事件且只在人类 user 消息处停止，修复长 worker 回合找不到触发消息、误报 `queued`。
- **SA / worker persona 重写**：SA 明确为用户侧代理人/秘书（下完整需求、协商、精确转述、桥接、验收，不抢活、不设字数上限、不重写交付物）；worker 在关键节点/阻塞/结束时主动 `superagent_report`，最终回复可写摘要。
- 报告工具/全文读取新增 21 项 host 集成检查 + 4 项 report-tools 单测 + 3 项 util 单测；E2E 增加真实 Host worker 工具表断言。
- 验证：离线 util 18/18、report-tools 4/4、host 526/526、client smoke；隔离真实页面 E2E 156/156、0 fail、1 已知 warning。

## v0.2.1 — session deletion integration

- Host-only（非 Remote）方法 `sessionLinks({sessionId})` 与 `noteSessionsDeleted({sessionIds})`，供 `dsh-session-toolkit` 等删除流程同步 Case：
  - 删除 SA 会话 → 其未终态 Case 置 `revoked`，取消 SA/worker turn，清理 goal；
  - 删除参与者 → 从 Case 移除；进行中的 secretary Case 置 `paused` + `pausedReason:'session-deleted'`；
  - 幂等；不触碰 Session 文件。
- 客户端增加 `case.pausedReason.session-deleted` 文案（中/英）。

## v0.2.0 — secretary mode

- 新增 `Superagent`（SA 秘书，order 20）与 `SA 工作会话`（worker，order 30）preset；12 个 SA 工具；13 个 owner Remote；面板/侧栏标签。
- Case 状态机：`active → awaiting_user(delivery|escalation|input_required|stalled|interrupted|agreement|no_consensus) → confirmed/rejected/revoked/paused`；验收清单 + 证据 + SA 自评交付 + 用户验收/退回/拒绝。
- DSH 原生 goal 自持、启动 reconcile、15s watchdog、连续 3 轮无进展暂停、10 分钟 3 次启动 crash-loop 保护；`GoalBar` pause/clear/resume 映射。
- worker：专用 preset、创建时钉定权限（`workspace-write` 默认 / 显式 `danger-full-access`）、`[SA] C-<suffix> · <title>` 标题、Case W1–W4 所有权、失败清理；SA 可改名/停止/归档自建 worker，不能删除；用户给定会话只读/发/等。
- 交付校验：criteria 覆盖、`met` 证据、`partial` + `unresolved`、`file` 存在/范围、`target-reply`/`worker-report` 精确引文匹配、`artifacts`、stable hash；错误不改变状态。
- 旧 v0.1 协商模式保留：旧 TTL/预算/审批 UI；旧案可在面板手动升级（不自动升级/发消息）。
- 离线 490/490（v0.2.0 时点）+ 隔离真实页面 E2E 155/155（v0.2.0 时点）。

## v0.1.0 — negotiation prototype

- 早期协商模式：用户选会话、SA 提案、目标 ACCEPT、用户批准协议；固定 TTL/预算；7 个 `superagent_*` 工具。
- v0.2 起作为 legacy 保留，不用于新建委托。

# Changelog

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

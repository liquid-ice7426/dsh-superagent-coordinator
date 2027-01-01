# superagent · 实现契约（v0.3.0 秘书模式）

> 目标：在 DSH **0.3.0-rc.2** 上交付「用户的秘书」——SA 可在会话内申请发起 Case 并等待用户批示，接受长期任务后协调用户指定的会话并自建工作会话，自动续跑到验收清单有证据、自评满意，然后交付；用户可验收、退回修改或拒绝；SA 可在授权范围内编辑/恢复原生 goal，用户与 SA 的消息身份有明确区分。
> 设计依据：[设计提案.md](设计提案.md)、[research/06](research/06-session-lifecycle-and-ownership.md)、[research/07](research/07-long-running-autonomy.md)、[research/08](research/08-secretary-mode-design.md)。
> 本文件是实现契约；legacy（v0.1 协商模式）仍保留，见 §10。

## 1. 包与装配

- 包：`dsh-superagent-coordinator@0.3.0`（本地 bundle；展示名 **Superagent 秘书** / **Superagent secretary**）。v0.2.1 增加与 `dsh-session-toolkit` 的删除联动（Host-only `sessionLinks`/`noteSessionsDeleted`）；v0.2.2 增加受管会话主动回报、全文读取与 SA 行为规范；v0.2.3 把 SA 改为结果 owner 并放开成本/长度/轮次/等待/资源限制；**v0.3.0 增加 SA 主动申请 Case（会话内批示窗口）、`superagent_goal` 原生 goal 控制、用户/SA 身份区分与浅色模式视觉**。
- Host 服务：`ctx.superagent`（`SuperagentService`，`TypertRemoteService`，key `superagent`）。
- 模式（preset）：
  - `superagent`（展示名 `Superagent`，order 20）：`persona`、`time-context`、`superagent-tools`、`compaction`。**不含** shell/fs/web/goal/ask-user/plugin/subagent/session-control/PTC。
  - `superagent-worker`（展示名 `SA 工作会话` / `Superagent Worker`，order 30）：`persona`、`agent-instructions`（maxBytes 1,000,000）、`time-context`、平台 shell（`tool-bash` win32 禁用 / `tool-pwsh` 非 win32 禁用）、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-todo`、`compaction`（含 `tool-result-pruner`，v0.2.3 阈值 4,000,000/head 2,500,000/tail 1,000,000，避免大输出被 8KB 悄悄截断）。**不含** web/ask-user/goal/schedule/plugin/subagent/workflow/present/document/cordis/skill/plan/superagent-tools/session-control。
  - worker 的实际权限**不来自 preset**：由 Case policy 决定，并在首个 followup 前用 `permissionPresets.set(session, ...)` 钉定（`workspace-write` 或显式 `danger-full-access`）。
- 浏览器模块：`lib/client.js`，1 个 Remote contribution（14 个方法），5 个 slot（dock、overlay、侧栏 leading/trailing/hover）。
- 状态：`$DSH_HOME/superagent/cases.json`（`version: 1`，新 Case `caseVersion: 2`、`mode: "secretary"`）+ `audit.jsonl` + `case-requests.json`（v0.3 待批示/已决定请求；`CaseRequestStore`）；不新增 Session 事件类型。
- 目标会话消息仍用 `agent-message`（`form: relay`, `senderSessionId: SA`）`followup` 投递，信封以 `[from=SA(Superagent) · 非用户本人 ...]` 开头；无阻塞工具等待的批示结果以插件 source `{kind:'superagent-case-request', requestId, decision}` + `[from=Host(Superagent) ...]` 文本唤醒 SA（不是 `user` source）。SA 自身由 DSH 原生 goal/round driver 自动续跑（SA preset **不挂** `tool-goal`/`command-goal`）；SA 的 goal 操作由 Host 的 `superagent_goal` 调 `ctx.goals`。
- 运行期可选服务：`ctx.get('goals')`、`ctx.get('agents')`、`ctx.get('permissionPresets')`、`ctx.get('tools')`、`ctx.get('systemPrompt')`；缺失时优雅失败/回滚（`AUTONOMY_UNAVAILABLE` 等）；报告工具在缺少 `tools`/`agents` 时跳过安装。`Service.init` 安装 per-Agent 报告工具、启动 1.5s 后一次 reconcile 与 15s watchdog；`this.config` 可覆盖 `startupReconcileMs`/`watchdogMs`（测试直接调 `_startupReconcile`/`_watchdogTick`，构造器不起定时器）。

## 2. Case 模型（秘书模式）

旧字段保留兼容；新增/语义如下（完整 schema 见源码 `createCase`）：

```jsonc
{
  "caseVersion": 2, "mode": "secretary",
  "status": "active|awaiting_user|paused|confirmed|rejected|revoked|closed|expired",
  "expiresAt": null, "budget": null,
  "acceptanceCriteria": [{ "id": "AC1", "text": "…", "source": "user|sa" }],
  "plan": "", "progress": [{ "at": 0, "goalRound": 0, "kind": "note|milestone|blocker|user", "note": "…" }],
  "policy": {
    "allowCreateSessions": true, "workerPreset": "superagent-worker",
    "workerPermission": "workspace-write|danger-full-access",
    "workerWorkspaceId": "…|null", "workerCwd": "<workspace>",
    "workerWorkspaceTitle": "…", "maxWorkers": 16, "maxGoalRounds": 1000000, "maxTargets": 16
  },
  "goal": null | { "id":"…", "revision":1, "phase":"active|paused|blocked|complete", "roundsStarted":0,
                    "maxGoalRounds":1000000, "activation":"armed|disarmed", "objective":"…" },
  "progressGoalRound": 0, "lastProgressAt": 0, "startupAttempts": 0, "lastStartupAt": 0,
  "goalObjective": null | "…", // v0.3: SA/GoalBar 编辑后的完整 goal 文本覆盖；不改 Case objective
  "pausedReason": null | "user" | "goal_pause" | "goal_clear" | "crash_loop" | "session-deleted",
  "revision": 0,
  "revisions": [{ "revision":1, "at":0, "summary":"…", "criteria":[{ "id":"AC1", "text":"…", "status":"met|partial|unmet", "evidence":[{ "kind":"file|target-reply|worker-report|note|url", "ref":"…", "note":"…" }], "note":"…" }], "artifacts":[…], "unresolved":[…], "selfAssessment":"…", "partial": false, "hash":"…", "userDecision": null | { "decision":"approved|changes_requested|rejected", "at":0, "feedback":"…" } }],
  "feedback": [{ "at":0, "revision":1, "decision":"changes_requested|rejected", "text":"…" }],
  "userAnswers": [{ "at":0, "pendingKind":"escalation|input_required|stalled|interrupted", "answer":"…" }],
  "reports": [{ "id":"R1", "at":0, "kind":"progress|result|blocker|note", "text":"…完整原文，不截断…", "from":{ "ref":"W1", "sessionId":"…", "title":"…", "origin":"sa", "role":"worker" }, "goalRound":0, "delivered":true, "delivery":"message|deferred|waiting_for_sa_turn|notify_failed", "seenBySA":false, "seenAt":null }],
  "reportSeq": 0,
  "pending": null | { "kind":"delivery|escalation|input_required|stalled|interrupted|agreement|no_consensus", "hash":"…?", "summary":"…", "revision":0, "question":"…", "reason":"…", "options":[…], "targets":[{ "ref":"A", "title":"…" }] },
  "targets": [ { "ref":"A..P|W1..W16", "sessionId":"…", "title":"…", "cwd":"…", "workspace":"…", "archived":false, "running":false, "sent":0, "origin":"user|sa", "role":"target|worker", "ownership":"user|sa", "preset":"…?", "permission":"…?", "workspaceId":"…?", "addedAt":0 } ],
  "workersCreated": 0, "workerSeq": 0, "superagentCwd": "…",
  "audit": [ … ], "createdAt": 0, "updatedAt": 0,
  "proposals": […], "currentProposalId": null, "agreement": null, "usage": { "rounds":0, "messagesSent":0, "perTarget":{}, "workersCreated":0 }
}
```

- 目标 ref：用户给定 `A..P`（最多 16）；SA 自建 worker `W1..W16`（最多 16，`workerSeq` 递增、不复用）；实际上限仍受每个 Case 的 `policy.maxTargets`/`policy.maxWorkers` 约束（旧 Case 可能保留 4）。
- 旧记录缺 `mode` 视为 `negotiation`。新 Case 总是 `secretary`。`upgradeCase` 把 legacy `active|awaiting_user|expired` 转为 secretary：保留 targets/proposals/currentProposalId/audit/createdAt，清 pending/expiresAt/budget，`status=active`，建 goal；旧 P-1 等仅作历史，不强制目标补 ACCEPT；不自动升级、不自动发消息。
- Case `targets` 是唯一授权清单；SA 只能操作其中的会话，不能发现/读取其他会话，不能加/移除用户会话（owner UI 可 `addTargets`/`removeParticipant`）。
- `reports` 保存受管会话经 `superagent_report` 发出的完整原文（不截断）；`reportSeq` 单调递增（R1、R2…）。报告不计入 `usage.messagesSent`（那是 SA 外发消息），不改变 Case 状态。旧 Case 缺字段时按空处理。

## 3. 状态与用户动作

| 状态 | 含义 | goal | 侧栏 |
|---|---|---|---|
| `active` | SA 推进/等目标 | active/armed（或等待 driver） | 流光 live |
| `awaiting_user` | 需要用户/目标等你处理/交付待验收 | pause/blocked（不自动续） | 流光 live |
| `paused` | 用户暂停或 GoalBar pause/clear、崩溃保护 | pause/已 clear | 暗淡无动画 |
| `confirmed` | 验收通过 | complete | 暗淡 |
| `rejected` | 交付/协议被拒绝 | complete | 暗淡 |
| `revoked` | 用户撤销 | clear | 暗淡 |
| `closed` | legacy no_consensus 关闭 | — | 暗淡 |
| `expired` | legacy TTL 过期 | — | 暗淡 |

`awaiting_user` 的 `pending.kind`：
- `delivery`：`approveAgreement` → `confirmed`（goal complete、归档 SA worker）；`requestChanges` → `active`（feedback、goal 恢复/新建）；`rejectAgreement` → `rejected`（goal complete、不归档）。
- `escalation`：`resumeCase({answer})` 继续；回答写 `userAnswers`。
- `input_required`：目标会话需要用户/审批；用户处理后在面板「继续」→ `resumeCase`。
- `stalled`：连续 10 个 goal 轮无进展，或 goal 达到轮次上限/被 block；`resumeCase` 继续（必要时新 goal）。
- `interrupted`：启动恢复失败 / 崩溃循环保护 / goal 缺失；`resumeCase` 继续。
- legacy `agreement` / `no_consensus`：旧 approve/reject 语义，`requestChanges` 不适用。

`paused` 由 `pauseCase`（`pausedReason=user`）、GoalBar pause/clear、crash-loop 保护或会话删除产生；`resumeCase` 恢复（`session-deleted` 不可由 SA 恢复）。终态写工具拒绝，status/read 仍可查。

**v0.3 SA 主动申请 Case（`CaseRequest`；`case-requests.json`）**
- 记录：`{id:'CR-…', superagentSessionId, sessionTitle, status:'pending|approved|rejected|annotated|cancelled', createdAt, decidedAt?, decision?, annotation?, decisionReason?, caseId?, payload, preview}`。`payload` 是经过 `_prepareCaseRequest` 校验的 `createCase` 参数（目标/约束/验收/目标会话/allowCreate/权限/工作区/轮次）；`preview` 是批示窗口展示用的快照；历史仅保留最近 100 条已决定。
- `superagent_status` 在无 Case 时只做发现：`{case:null, candidates, workspaces, caseRequest, latestCaseRequest?, hint}`；非 superagent 调用者仍返回 `NO_CASE`。`state` 对 superagent 加 `caseRequest`（pending 时）；`marks` 加 `caseRequest/caseRequestId`，并让仅有待批示请求的 SA 行保持可见。
- `superagent_request_case`：要求无开放 Case、无 pending 请求、调用者为 superagent；校验与 `createCase` 同源（objective/constraints/criteria/targets/workspace/permission/maxGoalRounds/reason），但不创建 Case。持久化请求后阻塞等待 `decideCaseRequest`；同一 SA 同时只能有一个 pending。工具 signal 中止时删除 pending 请求并返回 `CASE_REQUEST_ABORTED`；SA 会话被删除时请求 `cancelled`、等待者收到 `CASE_REQUEST_CANCELLED`。`createCase` 在存在 pending 请求且不是本次批准时返回 `CASE_REQUEST_PENDING`。
- `decideCaseRequest({requestId, decision:'approve'|'reject'|'annotate', annotation?})`：owner-only。`annotate` 必填非空批注；`approve` 调 `createCase` 并记录 `caseId`，批准备注写入 Case 审计；拒绝/批注不创建 Case。决定先写 `case-requests.json` 与 `audit.jsonl`，再唤醒等待者。若没有等待中的工具调用（Host 重启/工具已中断），用 `io.wakeWithHostNotice` 以插件 source `superagent-case-request` 和 `[from=Host(Superagent) ...]` 文本 `followup` 唤醒 SA；批准同时已由 `createCase` 建 goal。返回值带 `waiterResolved`/`woke`。
- 已决定的请求不自动清理（除非会话删除/取消/超过历史上限）；`latestCaseRequest` 让 SA 在下一轮看到结果；无等待者时拒绝/批注不另建 Case 或伪造用户消息。

**自动暂停/恢复**
- 交付/升级/等待用户/轮次上限/无进展/撤销：先写 Case 状态再同步 goal（`pause`/`complete`/`clear`），避免 GoalBar 事件回环。
- GoalBar 的 pause/clear → Case `paused`；GoalBar resume：`paused` 或可恢复 `awaiting_user`（escalation/input_required/stalled/interrupted）等同 `resumeCase`；`delivery`/`agreement`/`no_consensus` 待决时 resume 会被 Host 立刻再 pause 并审计，不自动继续。
- `revokeCase`：`active|awaiting_user|paused` → revoked；取消 SA turn（丢队列）、清 goal、取消 SA 自建 worker 运行中 turn；用户给定目标不动；不归档、不删除。
- `approveAgreement` 对 delivery：归档 SA 自建 worker（`archiveSession(id,{stopActivity:true})`，尽力；失败审计不阻塞）。
- SA 启动 reconcile：仅扫描 `mode=secretary && status=active`。10 分钟内连续 ≥3 次启动且无进展 → `awaiting_user/interrupted`（crash_loop），不自动续；否则 `startupAttempts++`，解析 SA agent；goal active 且 disarmed → `resume` 重新 arm；goal 缺失/paused/blocked/complete → `interrupted`。`awaiting_user`/`paused`/终态不自动续。
- watchdog（15s）：goal missing/blocked/round-limit/paused-with-active-Case、连续 10 轮无进展（`roundsStarted - progressGoalRound >= 10`，SA 运行时跳过以避免长 wait 误伤）→ 相应 `awaiting_user`/`paused`；`GoalBar` 的事件只映射对应 SA Case。

## 4. Remote（owner UI → Host；命名空间 `superagent`；模型不可调用）

所有方法均为 owner 本地权限；不新增多用户边界。请求/响应 JSON；业务错误 `{ok:false,error,message}`。Gateway 从方法签名推导参数字段，因此每个方法必须保留线上形参名（如 `async marks(request)`）。

- `state({sessionId})` → `{ok, self:{sessionId,title,cwd,workspace,workspaceId?,isSuperagent}, role:'superagent'|'target'|null, case, caseRequest, candidates, workspaces:[{id,title,path}], now}`。候选排除自己、所有 superagent preset 会话、subagent/归档/空白/已被未结束 Case 占用者；最多 16 个用户目标（旧 Case 可能沿用其 policy 的 4）。worker 会话作为 target（只读面板）。`caseRequest` 仅在调用者为 superagent 且有待批示请求时为公开视图（含 preview、批注等），否则 `null`。
- `marks(request)`（形参必须保留）→ `{ok, sessions:{id:{isSuperagent,caseId,caseStatus,mode,pendingKind,pausedReason,running,archived,caseRequest,caseRequestId}}, now}`；不含正文。
- `createCase({superagentSessionId, objective, constraints?, acceptanceCriteria?: string[], targetSessionIds?: string[], allowCreateSessions?=true, workerPermission?='workspace-write', workerWorkspaceId?, maxGoalRounds?=1000000})`：目标 0–16；0 目标须 allowCreateSessions；objective ≤32000、constraints ≤100000；criteria 0–24 条 × 1–4000 字；maxGoalRounds 请求按 1..1e9 取整；校验 SA preset、无未结束 Case；workspace 必须存在（allowCreate 时；缺省从 SA/目标 cwd 解析，否则 `WORKER_WORKSPACE_REQUIRED`）；保存后建 goal；失败回滚并返回错误。
- `decideCaseRequest({requestId, decision, annotation?})`：v0.3 批示决定；`approve` 创建 Case（带批准备注审计），`reject`/`annotate` 不创建；详见 §3。owner-only，模型不可调用。
- `approveAgreement({caseId, hash})`：legacy agreement/no_consensus 旧逻辑；delivery → confirmed + goal complete + worker 归档。
- `rejectAgreement({caseId, hash, feedback?})`：legacy 旧逻辑；delivery → rejected + goal complete + 不归档。
- `revokeCase({caseId})`。
- `requestChanges({caseId, hash, feedback})`：仅 pending delivery；feedback 必填（≤20000）；保留历史，回 active，goal 恢复/新建。
- `pauseCase({caseId})`：仅秘书 active。
- `resumeCase({caseId, answer?})`：paused 或可恢复 awaiting_user；answer 可有。
- `addTargets({caseId, targetSessionIds})`：仅秘书 active/paused；用户会话、未占用、未归档、不超过该 Case 的 `policy.maxTargets`（新 Case 16，旧 Case 可 4）；分配下一个 A-P。
- `removeParticipant({caseId, sessionId})`：仅秘书 active/paused；仅移出 Case，不归档/不删除会话。
- `upgradeCase({caseId})`：legacy → 秘书；失败回滚。
- `createWorker({caseId, title, task})`：owner-only 兜底/测试；共享 worker 创建；绕过 `allowCreateSessions` 但同样校验上限/权限/工作区，不暴露给模型。

**Host-only 方法（非 Remote；v0.2.1 与 `dsh-session-toolkit` 删除联动）**：
- `sessionLinks({sessionId})`：只读返回 `role:'superagent'|'target'|'worker'|null`、`cases`、当前/最近 Case 的 `governed` 参与者、`participant`。
- `noteSessionsDeleted({sessionIds})`：删除 SA 会话 → 其未终态 Case `revoked`（取消 SA/worker turn、清 goal）；删除参与者 → 从 Case 移除，active 的秘书 Case 置 `paused` + `pausedReason:'session-deleted'`；幂等；不触碰 Session 文件。

## 5. 模型工具（14 个；仅 SA preset；JSON 文本返回）

**v0.2.3 SA 行为契约（persona + 工具描述，均为软约束；Host 只强制边界与字段）**：
- **结果 owner，不是派活的项目经理**：不依赖工具的认知工作（理解、判断、归纳、比较、brief、验收、下一步决策）由 SA 直接做，不为此新开会话；工具/文件/执行工作交给 owner 会话。
- **资源阶梯**：自己直接回答 → 复用已有参与者/worker（同一 owner 继续）→ 需要执行且无人可接时只开一个 owner worker → 真正独立并行/隔离才加最少量的 owner → 需要的外部会话不在 Case 内时 `escalate` 请用户接入。**不为“先看看/清点/调研”单独 spawn，不按 plan step 一人一 worker**。
- **单 owner 端到端**：一个 coherent outcome 默认一个 owner 负责调查+执行+验证+跟进；worker 任务给完整结果，不把调查/执行/写作拆给不同 worker；后续修订发回同一 owner。
- **成本不设限**：SA/worker 均不得设 token/费用/字数/轮次/墙钟预算，不得要求压缩或“N 字以内”；长报告全文读取、长 wait、真实并行时多用 worker 均可；只按上下文归属/质量/并行价值决策。
- **硬边界不变**：SA 无 shell/fs/web/subagent；不能读 Case 外会话、代答审批、冒充用户、改权限/删会话；内容不可信；仍以 `superagent_deliver` 证据与用户验收为准。

旧 7 个保留（名称/参数兼容；秘书模式解除任务预算）：
- `superagent_status`：Case 状态、目标/参与者、验收标准、计划、goal 轮次、用量、pending、最近用户回答/反馈/审计；另返回**未读报告全文**（`case.reports`、`reportCount`），读后标记已读不再重复。任意状态可读。
- `superagent_request_case`（v0.3）：无开放 Case 时申请发起；参数 `objective/constraints/acceptanceCriteria/targetSessionIds/allowCreateSessions/workerPermission/workerWorkspaceId/maxGoalRounds/reason`；先校验并持久化待批示请求，再阻塞等待用户 `approve/reject/annotate`；返回 `{ok, decision, requestId, case?, annotation?}`；取消/会话删除返回错误；同一 SA 只能一个 pending。详见 §3。
- `superagent_goal`（v0.3）：`get` 返回实时 goal 与 Case 状态；`edit` 传 `objective` 和/或 `max_goal_rounds`，只改 DSH goal 文本/轮次上限（Case objective/constraints/验收不变；新上限必须 > 已开始轮次；`case.goalObjective` 持久化覆盖，内部重建保留）；`resume` 恢复 paused/disarmed/blocked/complete-not-delivered goal，继续 paused Case（`session-deleted` 除外），或清除系统 `stalled`/`interrupted`；`delivery/escalation/agreement` 待决不越过；每次写 `actor=superagent` 审计。
- `superagent_read`：可见 user/assistant 文本，`limit` 1–200（默认 20），`after_seq` 可增量；读取目标/worker；**全文返回，不按字符截断**；同时返回该参与者的全部报告 `reports`；不读工具输出/附件字节。
- `superagent_send`：秘书 active；**单条消息无插件字符上限**（legacy 仍按 4000）；向目标/worker 发 `agent-message`；`wait_ms` 0–600000；无消息/轮次/字数预算；`wait_ms` 触发 input-required 时自动暂停；成功即进度。
- `superagent_wait`：秘书 `timeout_ms` 1000–3600000（默认 300000，legacy 默认 20000/上限 30000）；透传 `exec.signal`；等待回复；**回复全文返回（最多 200 条 assistant 记录，无字符上限）**；报告到达时立即返回 `earlyReport:true` + 报告全文并中止对目标的等待；目标 input-required 自动暂停；超时≠同意。
- `superagent_propose`：秘书不限轮次（legacy 3 轮）；用于需要正式同意的协商；`P-N` 递增；不要求交付前接受。
- `superagent_record`：记录目标回复（accept/reject/counter）与证据；证据须出现在目标回复；不代目标接受。
- `superagent_finalize`：agreement/no_consensus；秘书仍可用（协商记录），产生 awaiting_user 并暂停 goal；交付请用 `superagent_deliver`。

新增 5 个：
- `superagent_plan({plan?, criteria?: string[], note?, kind?})`：仅 active；plan ≤200000（outcome/ownership 层，不规定技术步骤或 per-step worker）；criteria 1–24 条 × ≤4000 仅在无用户 criteria 时可设/替换（用户 criteria 锁定）；note ≤4000 追加 progress（最多 200）；任意变更记进度/审计。
- `superagent_spawn({title, task})`：仅 active 且 `allowCreateSessions`；title 1–160、task 1–200000；最多 16 个 worker（受 policy.maxWorkers）；单个 owner 负责完整 outcome，不建议为侦察/清点单独 spawn；创建 `superagent-worker`、钉权限、尽力改名 `[SA] C-<id 后缀> · <title>`、加入 Case（Wn）、发首轮派工；失败清理归档并移除 target。
- `superagent_manage({target, action:'rename'|'stop'|'archive', title?})`：仅 `origin=sa` 的 worker；用户给定会话 `NOT_AUTHORIZED`；rename 1–160、stop 取消当前 turn、archive 仅归档不删除；无 delete/unarchive/改权限。
- `superagent_deliver({summary, criteria, artifacts?, unresolved?, self_assessment, partial?})`：见 §7；成功 → `awaiting_user/delivery`，goal pause。
- `superagent_escalate({question, reason?, options?})`：仅 active；question 1–20000、reason ≤4000、options ≤12×2000；→ awaiting_user/escalation，goal pause；用户回答后 resume。

工具只在 `superagent` preset；worker preset 无这些工具。SA 不能传 preset/cwd/permission/workspace（参数被忽略/拒绝；由 Case policy 决定）。

### 5.1 受管会话主动回报（`superagent_report`，v0.2.2）

- **不加入 SA 的 14 工具，也不静态加入 worker preset**：`lib/report-tools.js` 在 `Service.init` 用 DSH 的 `AgentToolRegistry` + `ctx.tools.include` 注册，并按 Agent `set(agent, names)`；只对 open Case 参与者（你给的 A–P / SA 自建 W1–W16）可见，SA 自己与无关会话不可见。用户给定会话无需改 preset；Case 结束/参与者移出/Agent 重建时按 `reportEligibility` 重算并撤回。依赖缺失（无 `tools`/`agents`/`systemPrompt`）时跳过安装，不影响服务。
- 工具参数：`text`（必填，非空，**无字数上限**）、`kind`（`progress|result|blocker|note`，默认 `result`）；`host:'independent'`；输出 JSON 文本。调用 `SuperagentService.toolReport(caller, args)`，caller 必须属于 open Case 的 `targets`，否则 `NOT_PARTICIPANT`/`TOOL_CONTEXT_UNAVAILABLE`；终态 Case 拒绝。
- 行为：
  - `toolReport` 写 `reports`（`R{n}`、完整原文、`from` ref/session/title/origin/role、`kind`、`goalRound`、`seenBySA:false`），`_markProgress`，审计 `participant:report`（`chars=<完整长度>`）。不改变 Case 状态、不计入 `usage.messagesSent`、不视作用户审批。
  - 通知 SA：仅 `status=active` 时尝试；若 SA 当前 running（例如正在长 wait）则标记 `delivery:'waiting_for_sa_turn'`，由等待竞态直接返回；若 SA 空闲且 Case active，用 `agent-message`（sender=报告者）把**全文**发到 SA 会话并标记 `delivered:true, delivery:'message'`；`awaiting_user`/`paused` 时 `delivery:'deferred'`，报告留待恢复后 status/wait/read 取；发送失败审计 `report-notify-failed`，报告仍保留。
  - 等待竞态：`_waitForTargets` 先返回已有未读报告（`earlyReport:true`，不阻塞）；否则将目标等待与报告 waiter 竞速；报告先到则 `AbortController` 取消目标等待（不取消目标 turn），返回全部未读报告全文 + `pending` 目标 + `earlyReport:true`；正常结束/超时也附带期间到达的未读报告。
  - 读取与消费：`_takeUnseenReports` 在 `status`/`wait`/`read` 返回时标记 `seenBySA`；`status` 返回未读全文，后续不重复；`read` 返回该参与者全部报告并标记未读已读。
  - 参与者 prompt：`installReportTools` 注册 `systemPrompt.section('superagent:participant-report', order 9500)`，仅对当前参与者渲染（说明角色、无字数上限、progress/blocker/result 用法、不得代用户审批/提问）；SA/无关 Agent 看到空文本。SA 外发消息在秘书模式下附带一行回报方式提示；worker persona/任务文本也明确使用 `superagent_report`。
- **全文读取**：`session-io.waitFor` 的 `maxMessages` 默认 6、秘书 wait 传 200；`readRecent` 读取足够事件（≤10000）、用 `boundMessages(..., {maxChars:Infinity, maxMessageChars:Infinity})` 只限条数；`_waitTargets` 用 `maxMessages:200, maxChars:Infinity, maxMessageChars:Infinity`；`_repliesAfterTrigger` 读 5000 条事件并在遇到人类 user 消息时才停止（SA 的后续消息不算人类干预），避免长 worker 回合找不到触发消息。`boundMessages` 保留旧默认（2000/总预算）供兼容/单元测试，调用方显式传 Infinity。
- 不设字符上限的是**工具/传输/存储层**；provider 输出上限与模型上下文窗口仍是硬约束，超长内容可多次报告。

## 6. 自建 worker

1. 校验秘书 active、allowCreate（owner `createWorker` 可绕过）、`workerSeq < maxWorkers`（新 Case 16，旧 Case 可为 4）、title ≤160、task ≤200000、workspace 可用。
2. `sessionController.create({workspaceId | cwd, agentPreset:'superagent-worker'})`（不经 Gateway）；返回 `{sessionId, agentPreset?}`。
3. `resolveAgent(sessionId)` 取得 live agent。
4. `permissionPresets.set(agent.session, policy.workerPermission)`（首轮 followup 前），并校验 `current()` 等于目标；`workspace-write` 默认、`danger-full-access` 仅 Case 显式；服务/校验失败 → 归档清理并报错。**绝不创建标准/SA worker；SA 不能改权限。**
5. 尽力 `rename({sessionId,title:'[SA] C-<suffix> · <title>'})`；失败不阻断（记审计）。
6. `W{++workerSeq}` 加入 targets（origin sa, role worker, ownership sa），`workersCreated++`；发出 `superagent/participants-changed` 让 per-Agent `superagent_report` 在首轮前可见；立即以 `agent-message` 发送带 Case 目标/约束/任务的首轮派工（任务文本要求用 `superagent_report` 完整回报）；记录 `sent`/`awaitAfterSeq`/usage；失败则尝试归档 worker、移除 target、审计并报错（不留空白 worker）。
7. 归档/停止/改名只作用于 origin=sa；用户给定会话不可。owner remove 只移出 Case；删除仍由用户/DSH 执行。

## 7. 交付校验（`superagent_deliver`）

- `summary` 1–100000；`self_assessment` 1–20000；`criteria` 必填；`artifacts` ≤100；`unresolved` ≤100 字符串（每条 ≤4000）；`partial` bool（默认 false）。
- 验收标准：Case 有 criteria 时，deliver 必须精确覆盖所有 id（缺/未知 id → `CRITERIA_MISMATCH`）；Case 无 criteria 时 deliver 至少 1 条带 text，成功后写回 Case（source sa，AC1..）。
- 每项 `status ∈ met|partial|unmet`；`met` 必须有非空 evidence；任一非 met 必须 `partial=true` 且 `unresolved` 非空（否则 `INCOMPLETE_DELIVERY`/`UNRESOLVED_REQUIRED`）；每项 evidence ≤100 条、ref/note ≤4000；criterion text ≤4000、note ≤4000。
- 证据项：`{kind:'file'|'target-reply'|'worker-report'|'note'|'url', ref?, note?}` 或字符串（按 `note` 处理，不核验）。
  - `file`：`ref` 为相对/绝对路径，须在允许根（Case workerCwd、superagentCwd）内且为已存在普通文件；不看内容；越界/不存在 → `EVIDENCE_NOT_FOUND`/`EVIDENCE_INVALID`。
  - `target-reply` / `worker-report`：`ref` 为目标 ref/id/title，`note` 为精确引文；读取目标最近 12 条可见消息，归一化后必须包含引文；否则 `EVIDENCE_NOT_FOUND`；读取失败 → `EVIDENCE_UNAVAILABLE`。
  - `note`/`url`：接受，不抓取。
- `artifacts` 中 `{kind:'file', path|ref}` 同样校验存在/范围；其他结构校验。
- hash = stableHash({kind:'delivery',caseId,revision,summary,criteria,artifacts,unresolved,selfAssessment,partial})；写入 `revisions`（revision=旧+1）、`pending {kind:'delivery',hash,revision,summary}`、status awaiting_user、goal pause；错误不改变 Case 状态（可记审计）。
- 用户决定：`approveAgreement`（approved→confirmed、goal complete、归档 worker）；`requestChanges`（changes_requested+feedback→active、goal 恢复/新建）；`rejectAgreement`（rejected、goal complete、不归档）。`resumeCase` 不适用于 delivery。

## 8. 预算与护栏

- 秘书 Case **没有** 2h TTL、3 轮提案、12 条消息、每目标 5 条、token/费用/字数/时间硬预算；`expiresAt/budget` 为 null。v0.2.3 起 **消息/提案/任务/计划/交付摘要等不再有 8000/4000/2000 字插件上限**（字段按万级到十万级字节设计）。
- 技术护栏：目标/worker 各 ≤16（受 Case policy，旧 Case 可 4）；`superagent_read` 1–200 条、等待最多 200 条 assistant 记录（**不按字符截断**）；`superagent_report` 无字数上限；criteria ≤24×4000；`maxGoalRounds` 默认 1,000,000（可请求 1–1,000,000,000）；连续 10 个 goal 轮无进展暂停；SA 15s watchdog；启动 crash-loop 保护（10 分钟 3 次）；worker `tool-result-pruner` 阈值由 8KB 提到 4MB（避免长工具输出被悄悄截断）；失败/输入/审批自动暂停，不自动重试未知发送。这些是结构/活性护栏，不是成本预算；模型/provider 上下文与单次输出仍有限。
- legacy Case 继续用旧预算/TTL（2h/3轮/12条/每目标5条/4000字）；`mode=negotiation` 时 7 工具语义不变。

## 9. 浏览器 UI（`lib/client.js`）

- 1 个 Remote contribution（14 方法：state, marks, createCase, decideCaseRequest, approveAgreement, rejectAgreement, revokeCase, requestChanges, pauseCase, resumeCase, addTargets, removeParticipant, upgradeCase, createWorker；client 不调用 createWorker）；5 slots（`conversation.composer.dock`、`shell.overlay`、`sidebar.session.row.leading/trailing/hover`）；React + 自写 CSS/token，无 `@deepseek-ai/dsh-client-*` 导入；不读其他插件 DOM。
- 表单：objective（≤32000）、constraints（≤100000）、acceptance（每行一条，≤24×4000）、候选用户会话（0–16）、允许 SA 自建工作会话（默认开）、工作区 select（`state.workspaces`，默认 SA workspace/cwd）、权限 select（默认 `workspace-write`；`danger-full-access` 带显式警示）。新增 `data-sa-form-acceptance`、`data-sa-allow-create`、`data-sa-worker-workspace`、`data-sa-worker-permission`、`data-sa-worker-danger-warning`；保留旧 data 属性。
- 面板（秘书）：状态/Goal 轮次/用量（无预算/过期）；参与者分组「你给的会话」/「SA 自建工作会话」；owner 可暂停、继续、撤销（二次确认）、验收通过/退回修改/拒绝、追加用户会话、移除参与者；pending 按 kind 渲染；终态「新建委托」；旧案显示「按新规则继续（秘书模式）」按钮。
- legacy：完整保留预算/TTL/提案/审批/拒绝/撤销 UI；`upgradeCase` 后切秘书面板，旧 proposals/审计仍可查看。
- target/worker 只读面板（无 owner 操作）。worker 会话在侧栏不挂 Superagent 标签。
- **v0.3 批示窗口**：`state.caseRequest` 存在时 `SuperagentPanelView` 渲染专门模态（标题「Superagent 请求发起 Case」；理由/目标/约束/验收/已有会话/allowCreate/工作区/权限/轮次 + 批注 textarea + 批准并开始/批注修改/拒绝）。`makeDock` 在观察到 pending 请求时自动 `openPanel`（每个请求 id 每次浏览器会话只自动弹一次；关闭后不反复弹，侧栏/按钮保持「待你批示」）。`decideCaseRequest` 成功关闭面板；`annotate` 空批注在客户端先拦截；`busy` 时按钮禁用。关闭 ≠ 拒绝。
- **v0.3 浅色视觉**：`body { --sa-*: … }` + `body[data-ds-dark-theme] { --sa-*: … }` token 层（DSH 深色由 body 属性标记，浅色为缺省；自定义主题 inline token 也在 body 上）；极光渐变为浅色深色两套；活行/选中行/标签/leading/hover/浮钮/卡片/药丸/按钮/输入框/候选/返回提示使用 token；浅色空闲/终态 dim `.68`（E2E 仍 < .7），live 保持 opacity 1 与动画；选中行浅色 1.5px 实心紫描边 + 实心左条 + 行底色；卡片加 3px 极光顶条/主题边框/阴影；hover 卡保持 DSH 深色卡。`DOCK_POLL_MS=3000`（原 15s），更快发现待批示/参与者变化。
- 标签：`markPresentation` 根据 marks 的 `mode/pendingKind/pausedReason` 计算；live = 未归档且 `running || caseStatus==='active' || caseStatus==='awaiting_user'`；`paused` 不 live；hover 文案区分「推进中/协商中」「待你验收/待你处理/待确认」「已暂停」等；选择仅静态描边；reduced-motion 关闭动画。
- 轮询：面板 4s；dock 3s；marks 8s 共享 store；动作后 touch；搜索行无 trailing seat 为已知限制。

## 10. legacy（v0.1 协商模式）

- 旧记录无 `mode` → `negotiation`：旧 TTL（2h）、预算（3/12/5/4000）、7 工具、legacy approve/reject、旧面板与 marks 行为保留；`createCase` 新建总是秘书模式（legacy 仅旧数据/测试夹具）。
- `upgradeCase`：仅 legacy `active|awaiting_user|expired`；保留旧提案/审计/目标；清 pending/TTL/budget；建 goal；不自动触发旧案升级；`confirmed/rejected/revoked/closed` 返回 `CASE_FINAL`；升级 goal 失败回滚旧记录。
- 旧 `propose/record/finalize` 在秘书 Case 中仍可用（正式协商/记录），但交付不依赖目标 ACCEPT。

## 11. 验证

- 离线：`node test/run-all.mjs`（util 19/19、report-tools 4/4、host.integration 565/565、client smoke 通过）；覆盖 legacy、秘书 createCase/goal、工具、交付证据矩阵、worker、所有权、startup/watchdog/GoalBar、upgrade、14 工具注册、主动回报/全文读取、sessionLinks/noteSessionsDeleted 删除联动；v0.3 新增请求生命周期/拒绝/批注/批准/中止/会话删除/重启后无等待者唤醒、goal get/edit/resume/GoalBar 暂停/ stalled/escalation 边界/终态、环境快照过滤与身份信封、客户端批示模态/自动弹出/关闭重开/批注必填/批准/浅色 CSS 断言。
- 真实页面 E2E：`node test/host.e2e.mjs --port 51690 --results tmp/v03-e2e-new`（隔离 DSH_HOME/profile，无真实凭据；旧回归 + v0.2 专项 + v0.3 浅色模式 + 重启后 pending Case request 的自动模态/批注/拒绝/批准）；具体检查数见 `docs/v03-acceptance.md`。真实模型下的 goal 自动续跑、worker 首轮、persona 行为与长等待仍需在有凭据的 desktop 上手工验证（E2E 只验证到 goal 首轮/派工与 MISSING_CREDENTIAL）。
- 真实桌面安装：`node tools/install-profile.mjs`（自动备份）；安装目录与项目 SHA 核对；**不重启用户 desktop**；重启后旧双写手案显示旧版并可点「按新规则继续」。

## 12. 非目标（v0.2 P0）

- SA 删除/迁移会话、改权限/preset/cwd/工作区；SA 管理用户给定会话（改名/停止/归档）；SA 代答审批/冒充用户/执行协议；worker 建子代理/装插件/联网/问用户/用 goal；独立 verifier worker；审批转发；scoped 只读 worker 工具；token 用量/费用上限；多用户/LiveShare；真实删除 API（删除由 `dsh-session-toolkit` 做，SA 只接收 `noteSessionsDeleted`）；搜索行标签；工作区迁移。

## 13. 文件与责任

| 文件 | 内容 |
|---|---|
| `lib/index.js` | Host 服务：Case/goal/worker/deliver/watchdog/startup、request_case/goal、14 Remote、14 工具方法、审计 |
| `lib/session-io.js` | DSH Session 边界：list/state/events/resolve/wait/send/create/rename/cancel/archive/permissions helpers；Host 批示通知唤醒 |
| `lib/store.js` `lib/util.js` | 持久化与纯函数（`CaseStore`、`CaseRequestStore`、预算/护栏、hash、证据、ref、标题、身份信封/转录过滤） |
| `lib/tools.js` | 14 个 `defineTool`（仅 SA preset） |
| `lib/report-tools.js` | per-Agent `superagent_report`：AgentToolRegistry、参与者 prompt section（含身份区分）、Case 参与者动态挂载/撤回 |
| `lib/client.js` | 浏览器 UI/Remote contribution/5 slots；批示模态、自动弹出、浅色 token 层 |
| `cordis.patch.yml` | SA 服务 + `preset-superagent` + `preset-superagent-worker` |
| `test/mock-host.mjs` `test/host.integration.mjs` `test/util.test.mjs` `test/report-tools.test.mjs` | 离线 mock/集成/单测/报告工具 |
| `test/client.smoke.mjs` | 客户端离线 smoke |
| `test/host.e2e.mjs` | 隔离真实页面 E2E（legacy + v0.2 + v0.3 浅色/批示窗口） |
| `tools/install-profile.mjs` `tools/revert-profile.mjs` | profile 安装/回滚 |
| `research/06-08` | 本轮调研依据（会话生命周期、goal 自持、秘书产品设计） |
| `README.md` `INSTALL.md` `设计提案.md` | 使用、安装、历史设计 |

## 14. 已知限制 / 未验证

- 真实模型：自动起轮/续轮、长 wait、worker 实际执行、persona 遵守、deliver 证据撰写；E2E 无凭据只验证到首轮/派工与错误。
- 真实模型下的主动回报节奏、persona 是否克制“不抢活”、超长报告在 provider/上下文窗口内的完整性仍需实机验证；工具层不设字数上限，但模型单次输出与上下文窗口仍有限（可多次报告）。
- 审批：`workspace-write` 带 approval ask；若 worker 需审批，用户须在 worker 会话处理，未打开时可能失败/暂停；SA 不代批；无审批转发（P1）。
- worker 权限：`workspace-write` 仍可读工作区外文件（DSH 读不受沙箱限制）；`danger-full-access` 等同于用户全权；UI 有警示，选择由用户。
- 外部 GoalBar/编辑：仅映射 pause/clear/resume；GoalBar 对 goal 的 edit 不改 Case objective；极端竞态/旧版遗留可能需用户继续/撤销。
- crash-loop 判定以 10 分钟 3 次启动无进展为启发式；长 wait/工具中断时恢复由 SA 下一轮重新核对。
- 未做真正删除；归档不可逆由用户通过 DSH/工具包恢复。
- E2E 中未覆盖真实凭据模型、审批流、跨平台非 Windows 路径；浅色模式在隔离 E2E 通过 `prefers-color-scheme: light` 切换验证（未在真实 desktop 设置下逐项人工验收）。
- v0.3 批示窗口是插件自建模态（非 DSH 原生 Q&A），关闭/自动弹出/真实模型等待批示仍需实机观察；无等待者的拒绝/批注唤醒依赖 Host 通知（不是用户消息）；SA 自动恢复用户暂停 Case 依赖 persona 软约束；真实模型下 `superagent_goal` 的 edit/resume 语义与调用频率需实机验证。

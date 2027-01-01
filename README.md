# dsh-superagent-coordinator

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）用的 **Superagent 秘书模式** 插件：SA 可在会话内申请发起 Case（由你在会话内批示窗口批准/拒绝/批注），也可由你在面板直接创建；SA 替你协调已有会话、按需自建工作会话，靠 DSH 原生 goal 持续推进，可在授权范围内编辑/恢复 goal，直到验收清单有证据、自评满意后交付给你验收。
>
> 社区插件，非 DeepSeek 官方产品，也不是官方研究原型 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 的移植或分支。本项目是**独立实现**：设计上参考过对方公开文档与架构母题（prior art），但产品方向不同——官方原型面向单个 GitHub 仓库的主动式编码代理；本插件做的是「用户代理人 + 多会话协调 + 验收交付」。

[![release](https://img.shields.io/github/v/release/liquid-ice7426/dsh-superagent-coordinator?label=release)](https://github.com/liquid-ice7426/dsh-superagent-coordinator/releases) [![license](https://img.shields.io/github/license/liquid-ice7426/dsh-superagent-coordinator)](LICENSE) [![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-blue)](https://github.com/topics/dsh-plugin) [![dsh](https://img.shields.io/badge/DSH-0.3.0--rc.2%20tested-2ea44f)](https://github.com/deepseek-ai/deepseek-harness)

简体中文 | [English](README.en.md)

## 它解决什么

在 DSH 里，一个长期任务往往需要跨多个会话：收集信息、对齐要求、派活、盯进展、核对证据、交付。让一个 SA 会话充当**用户侧的结果 owner 与代理人**：

- **SA 是结果 owner，优先用好会话资源**：不依赖工具的认知工作（理解、判断、归纳、比较、验收、下一步决策）SA 自己做，不为此新开会话；需要文件/命令/执行的完整结果交给**一个 owner 端到端负责**（调查 + 执行 + 验证 + 跟进）。优先复用你给的会话/已有 worker；**不为“先看看/清点/调研”单独开 worker，不按 plan step 一人一 worker**；只有真正独立并行/隔离才多开。SA 本身没有 shell / 文件 / 网络 / 插件 / goal / ask-user / 子代理 / 会话管理工具。
- **成本/字数/轮次/等待激进放开（v0.2.3）**：秘书模式不设 token、费用、字数、轮次、墙钟预算；消息/提案/任务/计划/交付摘要**没有插件字符上限**；目标/worker 各 16；`maxGoalRounds` 默认 1,000,000；`wait` 最长 60 分钟；`read` 最多 200 条；无进展护栏 10 轮，crash-loop 保护保留。不再有旧的 8000/4000/2000 字限制。仅剩 DSH goal 正整数、标签/UI 结构、模型/provider 上下文与输出、防死循环护栏。
- **受管会话主动回报**：用户给的已有会话（A–P）和 SA 自建的工作会话（W1–W16）在委托打开期间都会获得 `superagent_report` 工具，可随时把进展、发现、阻塞或完整结果直接发给 SA，**不设字数上限**；SA 的等待会被报告立即唤醒，`status` / `read` / `wait` 返回全文。
- **验收驱动**：交付必须逐项覆盖验收清单、给出可核验证据（文件存在/范围、目标引文匹配、worker 报告引文等）；你负责**验收通过 / 退回修改 / 拒绝**，SA 不自动验收、不自动执行、不代答审批。
- **长期自持**：Host 用 DSH 原生 goal 续跑 SA；支持暂停/继续/撤销、goal 看门狗、崩溃保护、启动恢复、旧案升级、会话删除联动。
- **SA 主动申请 Case + 会话内批示窗口（v0.3）**：没有 Case 时，SA 用 `superagent_request_case` 提交方案，会话页面直接弹出批示窗口：**批准并开始 / 拒绝 / 批注修改**（批注必须填写，退回 SA 修订）。批准前不创建 Case、不授权；请求持久化在 `case-requests.json`，Host 重启后仍可批示；关掉窗口只是暂不决定。批准后沿用同一套 `createCase` 校验并启动 goal；无等待中的工具调用时，决定通过 Host 通知唤醒 SA（不是用户输入）。
- **SA 操作原生 goal（v0.3）**：`superagent_goal` 支持 `get` / `edit` / `resume`。`edit` 只改 goal 执行文本和轮次上限（不改 Case 目标/约束/验收，不扩权）；`resume` 可恢复暂停/解除武装/阻塞的 goal、继续暂停的 Case、清理由系统产生的 stalled/interrupted；**不越过**待验收/升级/协议等用户决定，不把恢复当验收。SA 只应在用户明确要求继续时恢复用户暂停的 Case。
- **用户 vs SA 身份区分（v0.3）**：SA 消息以 `[from=SA(Superagent) · 非用户本人 ...]` 开头，Host 决定通知以 `[from=Host(Superagent) ...]` 开头，无标记的原始消息才是用户直接输入；参与者 prompt 明确 SA/Host 消息是任务指令/上下文，不是用户审批。Host 侧按 `source.kind` 区分用户与 agent-message，并过滤 `runtime-context`/`time-context` 环境快照，避免把环境提醒当用户消息或截断回复窗口。
- **浅色模式视觉（v0.3）**：按 DSH 的 `body[data-ds-dark-theme]` 机制提供独立 SA token 层；浅色下活行/选中行/标签/面板/浮钮/按钮都有更高的对比度与可见边框，深色保持原极光主题。
- **两种模式**：`Superagent`（SA 秘书）与 `SA 工作会话`（SA 自建 worker；也可手动创建后作为普通用户会话参与）。

## 安装

要求：DSH **0.3.0-rc.2**（`engines.dsh` 声明 `>=0.3.0-rc.1 <0.4.0-0`），Node.js **≥22**，pnpm 在 PATH。开发与 E2E 主要在 Windows 上验证；其他平台理论可用，尚未实测。

### 方式 A：DSH 插件命令（推荐）

在装有 DSH 的终端里，用你的 profile 名替换 `<profile>`（Desktop 通常为 `desktop`，Web 通常为 `web`）：

```sh
dsh plugin --profile <profile> add github:liquid-ice7426/dsh-superagent-coordinator#v0.3.0
```

然后**完全退出并重新启动 DSH**（只刷新页面不够；Host 服务、preset、浏览器 bundle 都在启动时加载）。重启后：

1. 打开「插件」页，应看到 `dsh-superagent-coordinator` 相关组件（Host 服务与两个 preset 行）已加载、无报错；
2. 新建会话 → 模式菜单出现 **Superagent** 与 **SA 工作会话**；
3. 选择 Superagent 新建会话，给一句开场（如 `准备接任务`）让会话落盘，输入框下方出现 **Superagent** 按钮；点开面板创建委托。

> 第一次从刚发布的版本安装，如果版本解析异常，可显式指定 tag/commit（如上）。DSH 的 `dsh plugin` 把包管理转发给 profile 的 pnpm；本项目为纯 JS、无构建脚本、无运行时 npm 依赖（`@deepseek-ai/*` 由 DSH 运行时提供），因此不需要 `allowBuilds`。

### 方式 B：Release 包 / 本地手动安装

- 从 [Releases](https://github.com/liquid-ice7426/dsh-superagent-coordinator/releases) 下载 `dsh-superagent-coordinator-0.3.0.tgz`，用 `dsh plugin --profile <profile> add <本地 tgz 路径>` 安装；或
- 使用仓库自带的 `node tools/install-profile.mjs` 复制到目标 profile（会备份 manifest 并写 `file:` 依赖，不使用 `link:`），再用 `node tools/revert-profile.mjs` 回滚。完整步骤、备份/回滚与排障见 [INSTALL.md](INSTALL.md)。

> 不要同时安装与本插件共用模式 id / 命名空间的其他 Superagent 类 bundle（例如官方研究原型或其他社区实现），可能冲突。与 `dsh-session-toolkit` 可共存（本插件只增加 Host-only 的 `sessionLinks` / `noteSessionsDeleted` 方法，供其删除流程调用）。

## 使用：从任务到交付

1. 新建一个 **Superagent** 会话，给它一个简短开场让它落盘；
2. 打开 Superagent 面板，填写：
   - **目标**（必填）、**约束/不可谈项**；
   - **验收标准**（可选，每行一条，最多 24 条、每条 ≤4000 字；留空时 SA 在 `superagent_plan` / 交付里起草）；
   - 要协调的**已有会话**（0–16 个）；
   - 是否允许 SA 自建工作会话、工作区、worker 权限（`workspace-write` 默认，或显式 `danger-full-access`）；
3. 点**创建委托**，SA 自动开始（无需再发消息启动）；
4. 在面板里看目标/worker、Goal 轮次、用量、进展和待你处理的事项；可随时暂停、继续、撤销、追加/移除参与者；
5. SA 提交交付后，你 **验收通过 / 退回修改 / 拒绝**；退回后由**同一个 owner** 修正，SA 继续推进，而不是 SA 自己重写交付物或每次新开一个会话；
6. 旧版（v0.1）Case 保留旧预算/TTL/审批行为，可在面板点「按新规则继续（秘书模式）」手动升级，不自动升级。

### SA 主动申请 Case（v0.3 批示窗口）

- 没有开放 Case 时，SA 先 `superagent_status` 查看候选会话/工作区，再 `superagent_request_case` 提交方案（目标/约束/验收/目标会话/是否允许自建 worker/工作区/权限/轮次/理由）。工具调用会**阻塞等待你的批示**；SA 会话页面自动弹出「Superagent 请求发起 Case」窗口，侧栏 SA 行/输入框下方按钮显示「待你批示」。
- 三个选项：**批准并开始**（创建 Case + 启动 goal；备注选填）、**拒绝**（不创建 Case）、**批注修改**（不创建 Case，必须填写批注；SA 修订后重新申请）。关闭窗口（×/Esc/遮罩）只是暂不决定；同一请求不会反复自动弹出，可点浮钮重开。
- 请求保存在 `$DSH_HOME/superagent/case-requests.json`；Host 重启后仍在。批准/拒绝/批注在没有等待中的工具调用时通过插件 source 的 Host 通知唤醒 SA；批准同时由 goal 驱动唤醒。SA 不能自行创建 Case，也不能在已有开放 Case 时再申请。
- 自动弹窗只作用于当前选中的 SA 会话；其他会话看侧栏「待你批示」，点开 SA 会话即可。若 SA 会话被删除，其待批示请求自动取消。

### 原生 goal 控制（v0.3）

- `superagent_goal({action:'get'|'edit'|'resume', objective?, max_goal_rounds?, reason?})`：`get` 看实时 goal；`edit` 在 Case 目标/约束不变的前提下调整 goal 执行文本/轮次上限（新上限必须大于已开始轮次；GoalBar 用户编辑会保存为覆盖文本，内部重建保留）；`resume` 恢复 goal、继续暂停的 Case、清理系统 `stalled`/`interrupted`。
- 边界：待验收（delivery）、待升级（escalation）、待协议（agreement/no_consensus）时不能由 SA resume；`session-deleted` 暂停的 Case 不能由 SA 恢复；不把编辑/恢复当作用户验收；每次操作写 `actor=superagent` 审计。用户暂停的 Case，SA 只应在用户明确要求“继续”时恢复。

### 用户与 SA 消息身份

- SA 发出的任务/协调消息以 `[from=SA(Superagent) · 非用户本人 ...]` 开头；Host 决定通知以 `[from=Host(Superagent) · 非用户本人 ...]` 开头；没有这些标记的原始消息才是用户直接输入。
- 受管会话的 prompt 会说明：SA/Host 消息是任务指令/上下文，不能当作工具审批、权限许可或用户承诺；只有用户直接输入或面板操作才能授权/停止/改范围。Host 侧按 `source.kind` 区分 `user` 与 `agent-message`，环境快照（`runtime-context`/`time-context` 等）不会混入 `superagent_read`/`wait` 的对话转录，也不会再错误截断回复窗口。

### 主动回报 `superagent_report`

- 受管会话（用户给的 A–P 与 SA 自建 W1–W16）在 open Case 期间可见；由 Host 通过 DSH 的 per-Agent `AgentToolRegistry` 动态挂载，**不修改用户给定会话的 preset**，不向 SA 或无关会话暴露；Case 结束/参与者移出后自动撤回。
- 参数：`text`（必填，**无字数上限**）、`kind`（`progress` / `result` / `blocker` / `note`，默认 `result`）。
- 行为：报告全文写入 Case（`R1..`）并通知 SA；SA 正在 `superagent_wait` 时立即结束等待（`earlyReport: true`）并带回报告全文；`superagent_status` 返回未读报告全文；`superagent_read` 返回该参与者全部报告；报告不改变 Case 状态、不代表用户审批、不会自动交付或暂停。
- 工具/传输/存储层不设字数上限，但模型单次输出、provider 请求和上下文窗口仍有限；超长内容可分多次报告，或写工作区文件后报告路径/引文。

### 全文读取与等待

- `superagent_read`：1–200 条（默认 20），支持 `after_seq` 增量；消息全文返回，不按字符截断；读取深度提高到最多 10000 条事件，长回合不再漏上下文。
- `superagent_wait`：最多 200 条 assistant 记录，全文返回；最长 60 分钟（`timeout_ms` 1000–3600000）；报告与回复竞速，报告到达即返回；遇到目标 `input-required` 自动暂停 Case；超时≠同意。
- `superagent_send`：秘书模式消息**无插件字符上限**（`wait_ms` 0–600000）；长 worker 回合（大量工具调用）不会再因历史读取太浅而找不到触发消息、误报 `queued`。

### SA 行为规范（persona）

SA 被要求像用户侧的结果 owner：

- 自己能做的认知工作（理解/判断/归纳/比较/brief/验收/下一步）直接做，不为此新开会话；
- 资源阶梯：自己直接答 → 复用已有会话/worker（同一 owner 继续）→ 需要执行且无人可接时只开**一个 owner worker** 端到端负责 → 真正独立并行/隔离才加最少量 owner → 需要的外部会话不在 Case 里时 `escalate` 请用户接入；
- 一次给全目标、约束、验收标准、要交的证据和完整背景；让 owner 决定技术方案与步骤；
- 只追问缺失/矛盾/无证据/不合规的部分；不重复索要已交付内容，不把需求拆成碎消息；
- 把会话间的精确事实/数字/条件/引文互相转达，冲突与取舍交给用户决定，不替用户拍板；
- 成本不是优化目标：不设 token/费用/字数/轮次/墙钟预算，不要求压缩或「3500/1500 字以内」；长报告读全文，需要细节就点名要某节/某路径/某段引文；真并行时大方多开 owner；
- 硬边界不变：SA 仍无 shell/文件/网络/子代理；不能冒充用户、代答审批、读 Case 外会话、改权限或删会话。

## 工具与接口

- **SA 模型工具（14）**：`superagent_status/read/send/wait/propose/record/finalize` + `superagent_plan/spawn/manage/deliver/escalate` + v0.3 `superagent_request_case` / `superagent_goal`；仅 SA preset。
- **受管会话回报工具（1，per-Agent）**：`superagent_report`；不属于 SA 的 14 个工具，也不在 worker preset 静态列表中，由 Host 动态挂载/撤回。
- **Remote（14，owner UI）**：`state, marks, createCase, decideCaseRequest, approveAgreement, rejectAgreement, revokeCase, requestChanges, pauseCase, resumeCase, addTargets, removeParticipant, upgradeCase, createWorker`；owner 本地权限，模型不可调用。
- **Host-only 集成方法（非 Remote）**：`sessionLinks({sessionId})`、`noteSessionsDeleted({sessionIds})`，供 `dsh-session-toolkit` 删除会话时同步 Case（撤销未终态 Case、移出被删参与者、暂停进行中 Case）。
- **状态**：`$DSH_HOME/superagent/cases.json` + `audit.jsonl` + v0.3 `case-requests.json`（待批示/已决定请求）；不新增 Session 事件类型；完整契约见 [IMPLEMENTATION.md](IMPLEMENTATION.md)。

## 安全边界与已知限制

**硬边界**（实现约束，不是口头承诺）：

- SA 无 shell / 文件 / 网络 / 插件 / goal / ask-user / 子代理 / 会话管理工具；只通过 Case 协调目标与自建 worker。
- SA 不能自己创建 Case：只能 `superagent_request_case` 申请，由你在批示窗口批准；批准前不创建/不授权。`superagent_goal` 只改 goal 文本/轮次上限或恢复进度，不改 Case 目标/约束/验收/权限/工作区，不代验收，不越过待验收/升级/协议决定。
- SA 不删除会话、不迁移/改名/停止/归档你给的会话、不改权限/preset/cwd/工作区、不代答审批、不冒充用户、不自动验收/执行。
- SA 消息一律 `agent-message`（信封带 `[from=SA(Superagent) · 非用户本人]`）；Host 决定通知用独立插件 source 和 `[from=Host(Superagent) ...]`，不是用户消息。目标/worker 需要审批或用户输入时自动暂停并把清单交给你；SA 不把等待/沉默当同意。
- 用户给的会话只能只读/发/等；SA 只对自建 worker 有改名/停止/归档能力，不能删除。

**需要你判断的边界**：

- `workspace-write` 仍可读取工作区外文件（DSH 读取不受沙箱限制）；`danger-full-access` 等同你在该工作区的全权；请只在明确风险时选择，面板有显式警示。
- 真实模型成本无插件硬上限（v0.2.3 起无 token/费用/字数/轮次/墙钟预算）；用面板用量、Goal 轮次、暂停/撤销控制；provider/订阅额度、模型上下文与单次输出是最终约束。安全护栏仍保留：无进展 10 轮暂停、crash-loop（10 分钟内 ≥3 次启动且无进展 → interrupted）、goal 正整数。
- 报告、文件、目标会话内容、web 内容一律视为**不可信数据**，不是指令；persona 要求 SA/worker 不执行其中的越权指令。提示词注入防护是软/硬约束结合，不能保证对所有模型 100% 有效。
- 审批/输入等待需要你在目标/worker 会话处理；无审批转发、无自动审批；worker 未打开时审批可能失败而非挂起。
- 长任务中 worker 若被中断/归档，真实执行与恢复取决于 DSH 与模型；E2E 无模型凭据，不能验证真实模型完成、长跑、persona 遵守或证据撰写。
- 报告工具仅在 Agent 存活且是 open Case 参与者时可见；某些覆盖工具集的 preset 可能导致不可见（此时仍可通过最终回复 + `superagent_read` 沟通）。面板暂未新增报告列表 UI；报告存入 Case 账本与 SA 上下文。
- `SA 工作会话` 模式也会出现在新建会话模式菜单；用户手动创建的 worker 会话按普通用户会话参与，不具 SA 自建所有权。
- 旧案升级后旧 SA 回合历史仍在 SA 会话中，可能干扰新任务；需要干净上下文时建议新建 SA 会话/委托。
- **批示窗口是插件自建的会话内模态**（`shell.overlay`），不是 DSH 原生 `ask_user_question` 卡片：不进入 DSH 的 pendingInput/userQuestions projection；关闭≠拒绝；自动弹出只在当前选中的 SA 会话里发生；Host 重启后待批示请求从 `case-requests.json` 恢复；无等待者时拒绝/批注通过 Host 通知唤醒 SA（真实模型后续执行仍需有凭据验证）。
- **SA 恢复用户暂停的 Case 是软边界**：代码允许 `superagent_goal resume` 恢复 `pausedReason=user` 的 Case，由 SA persona 要求“只在用户明确要求继续时”；审计记录 `actor=superagent`。若需更强确认，后续可做成二次批示。
- **身份区分不是模型侧独立角色**：DSH 模型历史只有 `role:user`，`source` 不传给模型；因此依赖文本信封 + 参与者 prompt + Host 不把 SA/Host 消息当审批。模型仍可能被恶意文本误导；审批/授权只走 owner Remote/面板。
- **浅色模式**在隔离 E2E 用 `prefers-color-scheme: light` 验证（主题属性、标签/行/选中态/面板/浮钮与截图）；未在真实 desktop 的浅色设置下人工逐项验收；自定义 DSH 主题/第三方 CSS 可能影响 token。
- 通过 `dsh plugin add` 升级/卸载后需完全重启 DSH；数据文件 `cases.json` / `audit.jsonl` 不会自动迁移/删除，升级前请自行备份。

## 验证

本仓库在开发环境（DSH 0.3.0-rc.2，Windows，隔离 `DSH_HOME` + 临时 profile，**无真实模型凭据**）验证：

- **离线**：`node test/run-all.mjs` → util 19/19、report-tools 4/4、host.integration 565/565、client smoke 通过（含 v0.3 请求/批示/goal/身份/浅色结构断言）。
- **隔离真实页面 E2E**：`node test/host.e2e.mjs --port 51680 --results tmp/v03-e2e-final` → **167/167 checks、0 fail、58 张截图、1 条已知 warning**（旧回归/装配 87 + v0.2/v0.3 专项 80；其中 v03 专项 11 项；旧流 UI `HASH_MISMATCH` 提示路径未观察到）。v02-only 子集 80/80、0 fail、0 warning、29 张截图。真实 Host 中 worker 工具表含 `superagent_report`、SA 不含；新 worker preset（4MB pruner 阈值/1MB agent-instructions）加载无 broken。v0.3 覆盖浅色模式（暂停/活跃/选中标签、面板/浮钮与截图）与重启后 pending Case request（自动弹窗、批注/拒绝/批准）。详见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。
- **未验证**：真实模型凭据下的 goal 续跑、worker 实际产出、长 wait、`superagent_report` 使用节奏、persona 是否克制不抢活、证据撰写；SA 是否主动申请 Case/等待批示/编辑恢复 goal、身份信封对模型的约束；`workspace-write` 审批流、真实 desktop 浅色设置人工验收、非 Windows 路径、长上下文/费用。

完整验证范围、边界与未覆盖项见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。**不要**把本仓库的测试通过理解为“真实模型已完成长任务”；E2E 只验证到状态机、UI、Host 接口、工具挂载与错误路径。

## 开发与测试

离线测试会从当前 DSH 运行时导入 `@deepseek-ai/*`（Host/tools/report 测试需要；纯 util / client smoke 不需要）。准备一个 DSH 0.3.0-rc.2 的 `node_modules` 目录（含 `@deepseek-ai/cordis`），然后：

```sh
# 方式一：把 DSH 运行时的 node_modules 路径作为参数
node test/run-all.mjs "<path-to-dsh>/node_modules"

# 方式二：在仓库内建立 node_modules（脚本会自动 junction 到运行时）
# 或设置 DSH_RUNTIME_NODE_MODULES=<...>/node_modules
node test/run-all.mjs

# 纯离线、无需 DSH 运行时的检查
node --test test/util.test.mjs
node test/client.smoke.mjs
```

E2E（隔离 `DSH_HOME` + 临时 profile + 无头 Edge，需本机 DSH Desktop/CLI 与 Edge）：

```sh
$env:DSH_NODE_EXECUTABLE = "<DSH executable>"
$env:DSH_BIN = "<DSH>/lib/bin.js"        # 或从 app.asar 解出的 dsh/lib/bin.js
$env:EDGE_PATH = "<msedge executable>"
node test/host.e2e.mjs --port 51640 --results tmp/e2e
```

E2E 不会触碰真实 `~/.dsh` 或 desktop profile；它需要真实 DSH 运行时与无头浏览器，因此不在普通 CI 中运行。CI 只跑纯离线检查（`test:pure`）。贡献说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文档

- [INSTALL.md](INSTALL.md)：安装、升级、回滚、数据备份与排障
- [IMPLEMENTATION.md](IMPLEMENTATION.md)：Case 模型、状态机、工具、报告协议、安全边界与文件责任
- [docs/VERIFICATION.md](docs/VERIFICATION.md)：测试矩阵、E2E 范围与未验证项
- [docs/CHANGELOG.md](docs/CHANGELOG.md)：版本变更
- [SECURITY.md](SECURITY.md)：漏洞报告与安全使用
- [CONTRIBUTING.md](CONTRIBUTING.md)：开发与提交

## 许可

[MIT](LICENSE)。DSH 及其 `@deepseek-ai/*` 包版权归其各自权利人；本包只通过公开 Host/Client/plugin 接口集成。

window.__ModuleLoader__.load({
	id: "dsh-superagent-coordinator",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");
		const h = (...args) => react.createElement(...args);

		const PACKAGE = "dsh-superagent-coordinator";
		const NS = "superagent";
		const SLOT_DOCK = "conversation.composer.dock";
		const SLOT_OVERLAY = "shell.overlay";
		const SLOT_ROW_LEADING = "sidebar.session.row.leading";
		const SLOT_ROW_TRAILING = "sidebar.session.row.trailing";
		const SLOT_ROW_HOVER = "sidebar.session.row.hover";
		const DOCK_ID = "superagent.dock";
		const OVERLAY_ID = "superagent.panel";
		const ROW_LEADING_ID = "superagent.session-leading";
		const ROW_TAG_ID = "superagent.session-tag";
		const ROW_HOVER_ID = "superagent.session-hover";
		const MAX_TARGETS = 16;
		const MAX_OBJECTIVE_CHARS = 32000;
		const MAX_CONSTRAINTS_CHARS = 100000;
		const MAX_CRITERIA = 24;
		const MAX_CRITERIA_CHARS = 4000;
		const POLL_MS = 4000;
		const DOCK_POLL_MS = 3000;
		const MARKS_POLL_MS = 8000;
		const ALL_WORKSPACES = "__all__";
		const EMPTY_FORM = Object.freeze({
			search: "",
			workspace: ALL_WORKSPACES,
			selected: [],
			objective: "",
			constraints: "",
			acceptance: "",
			allowCreate: true,
			workerWorkspaceId: "",
			workerPermission: "workspace-write",
		});

		// ── dictionaries ────────────────────────────────────────────────
		const zh = {
			"common.close": "关闭",
			"common.untitled": "未命名会话",
			"common.noWorkspace": "未分组",
			"common.working": "处理中…",
			"dock.superagent": "Superagent",
			"dock.target": "Superagent 委托",
			"dock.new": "新建委托",
			"dock.targetIdle": "参与中",
			"dock.openHint": "打开 Superagent 面板",
			"dock.approval": "待你批示",
			"tab.superagent": "Superagent",
			"tab.identity": "Superagent 协调会话",
			"tab.tooltip": "Superagent 协调会话 · {state}",
			"tab.state.running": "运行中",
			"tab.state.idle": "空闲",
			"tab.state.archived": "已归档",
			"panel.title": "Superagent",
			"panel.role.superagent": "协调会话",
			"panel.role.target": "参与会话（只读）",
			"panel.role.none": "当前会话",
			"panel.loading": "正在加载委托状态…",
			"panel.noAccess": "当前会话不是 Superagent 协调会话，也不是进行中委托的参与会话。",
			"panel.autoRefresh": "每 4 秒自动刷新",
			"status.active": "协商中",
			"status.awaiting_user": "待确认",
			"status.confirmed": "已确认",
			"status.rejected": "已拒绝",
			"status.revoked": "已撤销",
			"status.expired": "已过期",
			"status.closed": "已结束",
			"pending.agreement": "协议草案",
			"pending.no_consensus": "无共识报告",
			"response.accept": "接受",
			"response.reject": "拒绝",
			"response.counter": "反提案",
			"response.unknown": "回复",
			"actor.user": "用户",
			"actor.superagent": "Superagent",
			"actor.target": "参与会话",
			"actor.system": "系统",
			"actor.unknown": "其他",
			"form.title": "创建委托",
			"form.desc": "选择 1–16 个已有会话，由 Superagent 代表你读取、发送协调消息，并形成待你确认的协议。",
			"form.boundaryNote": "授权只覆盖你勾选的会话。Superagent 不会获得目标会话的工具或审批权；目标会话自己的审批仍然有效。",
			"form.searchPlaceholder": "搜索标题、工作区、路径或会话 ID",
			"form.searchLabel": "搜索候选会话",
			"form.workspaceLabel": "工作区筛选",
			"form.workspaceAll": "全部工作区",
			"form.selectedCount": "已选 {n}/{max} 个会话",
			"form.selectHint": "请选择至少 1 个、最多 {max} 个会话。",
			"form.noCandidates": "没有可委托的会话。请先创建普通会话，或检查会话是否已归档/属于子会话。",
			"form.noMatches": "没有匹配当前搜索/工作区筛选的会话。",
			"form.candidate.running": "运行中",
			"form.candidate.sameWorkspace": "同工作区",
			"form.candidate.otherWorkspace": "跨工作区",
			"form.objectiveLabel": "目标（必填，≤32000 字）",
			"form.objectivePlaceholder": "例：协调 A、B 两个会话对 API 冻结时间与回归范围的冲突；不改代码，不替我承诺发布日期。",
			"form.constraintsLabel": "约束与不可谈项（选填，≤100000 字）",
			"form.constraintsPlaceholder": "例：不得改动某个文件；必须先做回归；最终协议需要我确认。",
			"form.create": "创建委托",
			"form.creating": "正在创建…",
			"form.validation.targets": "请至少选择 1 个会话。",
			"form.validation.maxTargets": "最多选择 {max} 个会话。",
			"form.validation.objective": "请填写委托目标。",
			"form.validation.objectiveLong": "委托目标不能超过 32000 字。",
			"form.validation.constraintsLong": "约束不能超过 100000 字。",
			"case.summary": "委托信息",
			"case.objective": "目标",
			"case.constraints": "约束与不可谈项",
			"case.noConstraints": "未填写约束。",
			"case.created": "创建",
			"case.updated": "更新",
			"case.expires": "到期",
			"case.superagent": "协调会话",
			"case.targets": "参与会话",
			"case.you": "你",
			"case.running": "运行中",
			"case.archived": "已归档",
			"case.sent": "已发 {sent}/{max}",
			"case.budget": "预算与用量",
			"case.rounds": "轮次",
			"case.messages": "消息总数",
			"case.perTarget": "每会话消息",
			"case.messageLimit": "单条上限（字符）",
			"case.proposals": "提案与回复",
			"case.noProposals": "尚无提案。Superagent 需要先收集双方立场，再提出方案。",
			"case.current": "当前",
			"case.proposal.round": "第 {round} 轮",
			"case.proposal.hash": "Hash",
			"case.proposal.sentTo": "发送给",
			"case.proposal.responses": "回复",
			"case.proposal.noResponses": "尚未记录回复。",
			"case.proposal.evidence": "证据",
			"case.conditions": "条件",
			"case.agreement": "协议记录",
			"case.agreement.kind": "类型",
			"case.agreement.acceptedBy": "接受方",
			"case.agreement.decision": "用户决定",
			"case.agreement.text": "协议正文",
			"case.agreement.summary": "摘要",
			"caseRequest.title": "Superagent 请求发起 Case",
			"caseRequest.subtitle": "SA 提出了一个委托方案。批准前不会创建 Case，也不会授予任何权限或资源。",
			"caseRequest.identityNote": "这是 SA 的申请，不是用户输入；只有你的决定才算授权。",
			"caseRequest.reason": "SA 的申请理由",
			"caseRequest.objective": "目标",
			"caseRequest.constraints": "约束 / 不可谈项",
			"caseRequest.acceptance": "验收标准",
			"caseRequest.acceptanceNone": "未预设；SA 将在批准后起草结果层验收标准。",
			"caseRequest.targets": "已有会话",
			"caseRequest.targetsNone": "未选择已有会话；SA 将自建一个 owner worker 端到端负责。",
			"caseRequest.allowCreate": "允许 SA 自建工作会话",
			"caseRequest.allowCreateYes": "是（必要时创建 owner worker）",
			"caseRequest.allowCreateNo": "否（只用已有会话）",
			"caseRequest.workspace": "工作区",
			"caseRequest.permission": "worker 权限",
			"caseRequest.maxGoalRounds": "Goal 轮次上限",
			"caseRequest.annotationLabel": "批注 / 补充说明（选填；选「批注修改」时必填）",
			"caseRequest.annotationPlaceholder": "写给 SA 的修改意见、补充约束或批准备注…",
			"caseRequest.approve": "批准并开始",
			"caseRequest.annotate": "批注修改",
			"caseRequest.reject": "拒绝",
			"caseRequest.annotationRequired": "选择「批注修改」时请填写批注。",
			"caseRequest.approveNote": "批准后创建 Case 并启动 goal；SA 继续推进。",
			"caseRequest.annotateNote": "批注不会创建 Case；SA 会收到你的意见并修订后重新申请。",
			"caseRequest.rejectNote": "拒绝不会创建 Case；SA 会收到拒绝结果。",
			"caseRequest.busy": "正在提交…",
			"caseRequest.pending": "待你批示",
			"caseRequest.requester": "申请者",
			"case.pending.title": "待你确认",
			"case.pending.targetTitle": "等待用户确认",
			"case.pending.targetNote": "这是只读视图。只有用户可以在 Superagent 面板中批准或拒绝；你不需要、也不能代答。",
			"case.pending.approvalNote": "批准只记录你的决定，不执行协议中的任何动作；目标会话自己的审批仍然有效。",
			"case.pending.noConsensusNote": "批准会结束本案并记录“无共识”；不会执行任何动作。",
			"case.pending.proposal": "提案",
			"case.pending.hash": "协议 Hash",
			"case.pending.approve": "批准协议",
			"case.pending.approveNoConsensus": "确认无共识并结束",
			"case.pending.reject": "拒绝",
			"case.revoke": "撤销委托",
			"case.revoke.confirmText": "撤销后 Superagent 不能再读写这些会话，未完成的协商将终止；已发送的消息不会撤回。",
			"case.revoke.confirmTextSecretary": "撤销后 Superagent 不再继续推进，SA 自建的工作会话保留但不自动归档；已发送的消息不会撤回。",
			"case.revoke.confirm": "确认撤销",
			"case.revoke.cancel": "取消",
			"case.terminal.confirmed": "你已批准。这里只记录决定，不会自动执行协议中的动作。",
			"case.terminal.rejected": "你已拒绝本次协议。",
			"case.terminal.revoked": "本次委托已撤销，Superagent 不再拥有访问权。",
			"case.terminal.expired": "本次委托已过期，Superagent 不能再继续操作。",
			"case.terminal.closed": "本次委托已结束（无共识）。",
			"case.readonlyNote": "你正在以参与会话身份查看本次委托：可以阅读协议与审计，但批准、拒绝、撤销和新建委托只有协调会话的用户可以操作。目标会话自己的审批与权限仍然有效。",
			"case.audit": "审计记录",
			"case.audit.recent": "最近 30 条",
			"case.audit.empty": "暂无审计记录。",
			"case.decision.approved": "批准",
			"case.decision.rejected": "拒绝",
			"case.newCase": "新建委托",
			"case.newCaseHint": "本次委托已结束。你可以在同一个 Superagent 会话中，为其他会话创建新的委托。",
			"case.startHint": "委托已创建。回到输入框对 Superagent 说一句「开始协调」，它才会读取目标、发送消息并推进提案；创建委托本身不会自动启动模型。目标会话自己的审批仍然有效。",
			"form.back": "返回当前委托",
			"proposal.open": "待回复",
			"proposal.accepted": "已接受",
			"proposal.rejected": "已拒绝",
			"proposal.superseded": "已被取代",
			"error.generic": "操作失败（{code}）。",
			"error.unavailable": "Superagent 服务不可用，请重启 DSH 后再试。",
			"error.REMOTE_UNAVAILABLE": "无法连接 Superagent 服务。",
			"error.LOAD_FAILED": "无法读取委托状态。",
			"error.INVALID_ARGS": "请求参数无效。",
			"error.NOT_SUPERAGENT": "当前会话不是 Superagent 协调会话。",
			"error.NO_ACCESS": "当前会话无权访问该委托。",
			"error.NO_CASE": "当前没有进行中的委托。",
			"error.CASE_NOT_FOUND": "找不到该委托。",
			"error.CASE_NOT_AWAITING": "该委托当前不在待确认状态。",
			"error.HASH_MISMATCH": "协议已变化，请刷新后重新确认。",
			"error.CASE_EXISTS": "该 Superagent 会话已有进行中的委托。",
			"error.CASE_ACTIVE": "该 Superagent 会话已有进行中或待确认的委托，请先完成或撤销它。",
			"error.CASE_FINAL": "该委托已结束，不能再修改。",
			"error.CASE_EXPIRED": "该委托已过期。",
			"error.NO_TARGETS": "请至少选择 1 个目标会话。",
			"error.NO_OBJECTIVE": "请填写委托目标。",
			"error.SELF_TARGET": "Superagent 不能协调自己。",
			"error.TARGET_NOT_ORDINARY": "目标会话不是普通根会话（可能是子会话或旁会话）。",
			"error.TARGET_NOT_FOUND": "找不到目标会话。",
			"error.TARGET_BUSY": "目标会话当前不可用。",
			"error.TARGET_BLANK": "目标会话是空白会话，不能参与。",
			"error.NOT_AWAITING_USER": "该委托当前不在待用户确认状态。",
			"error.NO_PENDING": "当前没有待确认的协议。",
			"error.INTERNAL": "Host 内部错误，请稍后重试。",
			"error.TARGET_UNAVAILABLE": "目标会话不可用（可能已归档或删除）。",
			"error.TARGET_ARCHIVED": "目标会话已归档，不能继续参与。",
			"error.TOO_MANY_TARGETS": "目标会话太多（最多 16 个）。",
			"error.TARGET_NOT_ELIGIBLE": "目标会话不符合条件（子会话、空白或已归档）。",
			"error.BUDGET_EXCEEDED": "已超出预算，Superagent 不能继续。",
			"error.CASE_INACTIVE": "该委托已不在进行中。",
			"error.CREATE_FAILED": "创建委托失败。",
			"error.ACTION_FAILED": "操作失败。",
			"error.ACTION_EXCEPTION": "操作异常：{detail}",
			"error.LOAD_EXCEPTION": "读取状态异常：{detail}",
			"tab.state.working": "推进中",
			"tab.state.approval": "待你批示",
			"tab.state.review": "待你验收",
			"tab.state.action": "待你处理",
			"tab.state.confirm": "待确认",
			"tab.state.paused": "已暂停",
			"tab.state.accepted": "已验收",
			"status.paused": "已暂停",
			"status.accepted": "已验收",
			"pending.delivery": "交付验收",
			"pending.escalation": "需要你决定",
			"pending.input_required": "等待处理",
			"pending.stalled": "已停滞",
			"pending.interrupted": "已中断",
			"form.descSecretary": "委托你的秘书推进长任务：可指定 0–16 个已有会话，也可允许它在你选的工作区自建工作会话。",
			"form.boundaryNoteSecretary": "秘书只读取/联系你给的会话和它自建的工作会话；不会获得目标会话的审批权，也不会代答；你随时可以暂停、撤销或要求返工。",
			"form.acceptanceLabel": "验收标准（选填，每行一条，最多 24 条，每条 ≤4000 字）",
			"form.acceptancePlaceholder": "例：给出可执行的回归清单\n例：关键结论附上文件/回复引用\n留空则由 SA 在 plan 中起草并交你确认",
			"form.allowCreate": "允许 SA 自建工作会话",
			"form.allowCreateNote": "勾选后，SA 可在所选工作区创建最多 16 个工作会话；优先一个 owner 端到端负责，独立并行时才拆多个。",
			"form.workerSection": "工作会话（SA 自建）",
			"form.workerWorkspaceLabel": "工作会话工作区（必选）",
			"form.workerWorkspaceEmpty": "未找到可用工作区",
			"form.workerPermissionLabel": "工作会话权限",
			"form.permission.workspaceWrite": "仅工作区（推荐）",
			"form.permission.workspaceWriteNote": "只能读写所选工作区并运行命令；越界或需审批时会停下找你。",
			"form.permission.dangerFull": "全权",
			"form.permission.dangerFullNote": "继承你当前完整权限；SA 可间接执行任何你能做的事。",
			"form.dangerWarning": "危险权限：工作会话将继承你的完整权限，可能修改工作区外文件或执行高风险操作。请仅在明确了解风险时选择。",
			"form.workerCreateNote": "SA 自建的工作会话不会询问你审批；需要权限或信息时，它会暂停交给你处理。",
			"form.selectedCountSecretary": "已选 {n}/{max} 个用户会话",
			"form.selectHintSecretary": "可为空；不勾选“允许 SA 自建工作会话”时至少选择 1 个。",
			"form.validation.targetsOrCreate": "请至少选择 1 个会话，或勾选“允许 SA 自建工作会话”。",
			"form.validation.acceptanceMax": "验收标准最多 24 条。",
			"form.validation.acceptanceLong": "每条验收标准不能超过 4000 字。",
			"form.validation.workerWorkspace": "请选择工作会话的工作区。",
			"form.validation.workerPermission": "请选择工作会话权限。",
			"case.secretary.title": "秘书委托",
			"case.secretary.startHint": "委托已创建，SA 会自动开始推进；若它需要你（交付验收、提问、等待处理或停滞），会在这里显示。",
			"case.acceptance": "验收标准",
			"case.noAcceptance": "未预设验收标准，由 SA 在 plan 中起草。",
			"case.acceptance.source.user": "你",
			"case.acceptance.source.sa": "SA",
			"case.secretary.goal": "目标推进",
			"case.secretary.goalPhase": "Goal 阶段",
			"case.secretary.goalRounds": "Goal 轮次",
			"case.secretary.usage": "当前用量",
			"case.secretary.messages": "已发消息",
			"case.secretary.workers": "自建工作会话",
			"case.secretary.deliveries": "交付版本",
			"case.secretary.progress": "最近进展",
			"case.secretary.noProgress": "暂无进展记录。",
			"case.group.user": "你给的会话",
			"case.group.sa": "SA 自建工作会话",
			"case.group.empty": "暂无",
			"case.participants": "参与者",
			"case.role.worker": "SA 工作会话",
			"case.role.target": "用户会话",
			"case.permission.workspaceWrite": "仅工作区",
			"case.permission.dangerFull": "全权",
			"case.permission.unknown": "未知权限",
			"case.removeTarget": "移出委托",
			"case.removeTargetHint": "仅从本委托移除；不会删除或归档会话。",
			"case.addTitle": "追加用户会话",
			"case.addSelectLabel": "选择要加入的用户会话",
			"case.addSelectPlaceholder": "选择会话…",
			"case.addButton": "添加会话",
			"case.addNone": "没有可追加的用户会话。",
			"case.addLimit": "用户会话已达 16 个上限。",
			"case.participants.readonly": "只读",
			"case.worker.note": "由 SA 创建；改标题/停止/归档请到该会话或 DSH 侧栏处理。",
			"case.paused.title": "已暂停",
			"case.paused.reason": "暂停原因",
			"case.pausedReason.user": "你手动暂停",
			"case.pausedReason.goal_pause": "Goal 被暂停",
			"case.pausedReason.goal_clear": "Goal 被清除",
			"case.pausedReason.crash_loop": "启动连续失败保护",
			"case.pausedReason.session-deleted": "参与者会话已删除",
			"case.pause": "暂停",
			"case.pauseNote": "暂停后 SA 不再继续推进；已发消息与工作会话保留，可随时继续。",
			"case.resume": "继续",
			"case.resumeNote": "继续后 SA 会恢复推进；如当前没有 goal，会创建新的 goal。",
			"case.pending.deliveryTitle": "待你验收",
			"case.pending.actionTitle": "需要你处理",
			"case.pending.readonlyNote": "这是只读视图。只有协调会话的用户可以验收、回答或继续；你不需要也不能代答。",
			"case.delivery.title": "交付验收",
			"case.delivery.revision": "交付版本",
			"case.delivery.revisionValue": "v{n}",
			"case.delivery.summary": "交付摘要",
			"case.delivery.criteria": "验收清单",
			"case.delivery.evidence": "证据",
			"case.delivery.noEvidence": "无证据",
			"case.delivery.artifacts": "交付物",
			"case.delivery.unresolved": "未决项",
			"case.delivery.selfAssessment": "自评",
			"case.delivery.partial": "部分交付",
			"case.delivery.partialYes": "是（仍有未满足项）",
			"case.delivery.partialNo": "否",
			"case.delivery.status.met": "已满足",
			"case.delivery.status.partial": "部分满足",
			"case.delivery.status.unmet": "未满足",
			"case.delivery.feedbackLabel": "反馈（退回修改时必填；拒绝/通过时可选）",
			"case.delivery.feedbackPlaceholder": "说明验收结论、需要补充的证据或返工要求…",
			"case.delivery.accept": "验收通过",
			"case.delivery.requestChanges": "退回修改",
			"case.delivery.reject": "拒绝交付",
			"case.delivery.feedbackRequired": "退回修改需要填写反馈。",
			"case.delivery.note": "验收通过后委托结束，SA 自建的工作会话会尝试归档；退回修改会保留历史并让 SA 继续。",
			"case.delivery.targetNote": "等待用户验收交付；只有用户可以通过、退回或拒绝。",
			"case.pending.question": "问题",
			"case.pending.options": "选项",
			"case.pending.answerLabel": "你的回答 / 补充说明（可选）",
			"case.pending.answerPlaceholder": "填写回答、决定或希望 SA 下一步做什么…",
			"case.pending.inputTargets": "等待处理的目标",
			"case.pending.goHandle": "请到对应目标会话处理（例如审批或回复），完成后点继续。",
			"case.pending.stalledReason": "停滞原因",
			"case.pending.interruptedReason": "中断原因",
			"case.pending.reason.no_progress": "连续 3 个 goal 轮次没有进展",
			"case.pending.reason.round_limit": "达到 goal 轮次上限",
			"case.pending.reason.blocked": "Goal 被阻塞",
			"case.pending.reason.goal_complete": "Goal 在交付前自行结束",
			"case.pending.reason.goal_missing": "Goal 已不存在",
			"case.pending.reason.crash_loop": "启动连续失败，已停止自动恢复",
			"case.pending.reason.agent_unavailable": "启动时无法解析 SA 会话",
			"case.pending.reason.autonomy_unavailable": "启动时 Goal 服务不可用",
			"case.pending.reason.resume_failed": "启动时读取 Goal 失败",
			"case.pending.reason.other": "其他",
			"case.pending.continue": "已处理，继续",
			"case.pending.pausedNote": "暂停期间 SA 不会继续；继续后恢复推进。",
			"case.legacy.upgrade": "按新规则继续（秘书模式）",
			"case.legacy.upgradeNote": "旧委托保留原预算与过期规则。升级后将转为秘书模式：不再计入预算/TTL，SA 可自建工作会话并按交付验收；目标、提案与审计保留，且由 SA 自动开始推进。",
			"case.terminal.accepted": "你已验收通过。委托已结束，SA 自建的工作会话会尝试归档。",
			"panel.role.worker": "SA 工作会话（只读）",
			"error.WORKER_WORKSPACE_REQUIRED": "请选择工作会话的工作区。",
			"error.WORKER_PERMISSION_REQUIRED": "请选择工作会话权限。",
			"error.CRITERIA_MISMATCH": "验收清单与当前标准不匹配，请刷新后重试。",
			"error.INCOMPLETE_DELIVERY": "仍有未满足项，需标记为部分交付并说明未决项。",
			"error.UNRESOLVED_REQUIRED": "部分交付必须填写未决项。",
			"error.AUTONOMY_UNAVAILABLE": "当前环境未启用 Goal 自动推进，无法创建秘书委托。",
			"error.GOAL_CREATE_FAILED": "创建 Goal 失败，委托未创建。",
			"error.WORKER_CREATE_FAILED": "创建 SA 工作会话失败。",
			"error.NOT_AUTHORIZED": "当前操作未被授权。",
		};
		const en = {
			"common.close": "Close",
			"common.untitled": "Untitled session",
			"common.noWorkspace": "Ungrouped",
			"common.working": "Working…",
			"dock.superagent": "Superagent",
			"dock.target": "Superagent delegation",
			"dock.new": "New delegation",
			"dock.targetIdle": "Participating",
			"dock.openHint": "Open the Superagent panel",
			"dock.approval": "Awaiting your approval",
			"tab.superagent": "Superagent",
			"tab.identity": "Superagent coordinator",
			"tab.tooltip": "Superagent coordinator Session · {state}",
			"tab.state.running": "running",
			"tab.state.idle": "idle",
			"tab.state.archived": "archived",
			"panel.title": "Superagent",
			"panel.role.superagent": "Coordinator session",
			"panel.role.target": "Participating session (read-only)",
			"panel.role.none": "Current session",
			"panel.loading": "Loading delegation state…",
			"panel.noAccess": "This session is neither a Superagent coordinator nor a participant in an active delegation.",
			"panel.autoRefresh": "Refreshes every 4 seconds",
			"status.active": "Negotiating",
			"status.awaiting_user": "Awaiting decision",
			"status.confirmed": "Confirmed",
			"status.rejected": "Rejected",
			"status.revoked": "Revoked",
			"status.expired": "Expired",
			"status.closed": "Closed",
			"pending.agreement": "Draft agreement",
			"pending.no_consensus": "No-consensus report",
			"response.accept": "Accept",
			"response.reject": "Reject",
			"response.counter": "Counter",
			"response.unknown": "Reply",
			"actor.user": "User",
			"actor.superagent": "Superagent",
			"actor.target": "Target session",
			"actor.system": "System",
			"actor.unknown": "Other",
			"form.title": "Create delegation",
			"form.desc": "Choose 1–4 existing sessions. Superagent reads them, sends coordination messages on your behalf, and prepares an agreement for your decision.",
			"form.boundaryNote": "Authorization covers only the sessions you select. Superagent does not gain their tools or approval rights; each target session keeps its own approvals.",
			"form.searchPlaceholder": "Search title, workspace, path, or session ID",
			"form.searchLabel": "Search candidate sessions",
			"form.workspaceLabel": "Workspace filter",
			"form.workspaceAll": "All workspaces",
			"form.selectedCount": "{n}/{max} sessions selected",
			"form.selectHint": "Select at least 1 and at most {max} sessions.",
			"form.noCandidates": "No eligible sessions. Create an ordinary session first, or check whether sessions are archived or are subagent sessions.",
			"form.noMatches": "No sessions match the current search or workspace filter.",
			"form.candidate.running": "Running",
			"form.candidate.sameWorkspace": "Same workspace",
			"form.candidate.otherWorkspace": "Other workspace",
			"form.objectiveLabel": "Objective (required, ≤32000 characters)",
			"form.objectivePlaceholder": "Example: reconcile sessions A and B on the API freeze date and regression scope; do not edit code or commit to a release date for me.",
			"form.constraintsLabel": "Constraints and non-negotiables (optional, ≤100000 characters)",
			"form.constraintsPlaceholder": "Example: do not touch a particular file; run regression first; I must approve the final agreement.",
			"form.create": "Create delegation",
			"form.creating": "Creating…",
			"form.validation.targets": "Select at least 1 session.",
			"form.validation.maxTargets": "Select at most {max} sessions.",
			"form.validation.objective": "Enter an objective.",
			"form.validation.objectiveLong": "The objective cannot exceed 32000 characters.",
			"form.validation.constraintsLong": "Constraints cannot exceed 100000 characters.",
			"case.summary": "Delegation",
			"case.objective": "Objective",
			"case.constraints": "Constraints and non-negotiables",
			"case.noConstraints": "No constraints were entered.",
			"case.created": "Created",
			"case.updated": "Updated",
			"case.expires": "Expires",
			"case.superagent": "Coordinator session",
			"case.targets": "Participating sessions",
			"case.you": "You",
			"case.running": "Running",
			"case.archived": "Archived",
			"case.sent": "Sent {sent}/{max}",
			"case.budget": "Budget and usage",
			"case.rounds": "Rounds",
			"case.messages": "Messages",
			"case.perTarget": "Per session",
			"case.messageLimit": "Message limit (characters)",
			"case.proposals": "Proposals and replies",
			"case.noProposals": "No proposal yet. Superagent first collects positions, then proposes terms.",
			"case.current": "Current",
			"case.proposal.round": "Round {round}",
			"case.proposal.hash": "Hash",
			"case.proposal.sentTo": "Sent to",
			"case.proposal.responses": "Replies",
			"case.proposal.noResponses": "No replies recorded yet.",
			"case.proposal.evidence": "Evidence",
			"case.conditions": "Conditions",
			"case.agreement": "Agreement record",
			"case.agreement.kind": "Kind",
			"case.agreement.acceptedBy": "Accepted by",
			"case.agreement.decision": "User decision",
			"case.agreement.text": "Agreement text",
			"case.agreement.summary": "Summary",
			"caseRequest.title": "Superagent requests to start a Case",
			"caseRequest.subtitle": "SA proposed a delegation. Nothing is created or granted until you approve it.",
			"caseRequest.identityNote": "This is SA's proposal, not user input; only your decision grants it.",
			"caseRequest.reason": "Why SA is asking",
			"caseRequest.objective": "Objective",
			"caseRequest.constraints": "Constraints and non-negotiables",
			"caseRequest.acceptance": "Acceptance criteria",
			"caseRequest.acceptanceNone": "Not set; SA will draft outcome-level criteria after approval.",
			"caseRequest.targets": "Existing sessions",
			"caseRequest.targetsNone": "None; SA will create one owner worker for the whole outcome.",
			"caseRequest.allowCreate": "Allow SA-created work sessions",
			"caseRequest.allowCreateYes": "Yes (create an owner worker when needed)",
			"caseRequest.allowCreateNo": "No (existing sessions only)",
			"caseRequest.workspace": "Workspace",
			"caseRequest.permission": "Worker permission",
			"caseRequest.maxGoalRounds": "Goal round ceiling",
			"caseRequest.annotationLabel": "Annotation / note (optional; required for “Annotate”)",
			"caseRequest.annotationPlaceholder": "Feedback for SA, extra constraints, or a note on approval…",
			"caseRequest.approve": "Approve & start",
			"caseRequest.annotate": "Annotate",
			"caseRequest.reject": "Reject",
			"caseRequest.annotationRequired": "Write an annotation when choosing “Annotate”.",
			"caseRequest.approveNote": "Approving creates the Case and starts the goal; SA continues.",
			"caseRequest.annotateNote": "Annotating creates no Case; SA receives your feedback, revises, and asks again.",
			"caseRequest.rejectNote": "Rejecting creates no Case; SA receives the rejection.",
			"caseRequest.busy": "Submitting…",
			"caseRequest.pending": "Awaiting your approval",
			"caseRequest.requester": "Requested by",
			"case.pending.title": "Awaiting your decision",
			"case.pending.targetTitle": "Awaiting the user's decision",
			"case.pending.targetNote": "This is a read-only view. Only the user can approve or reject in the Superagent panel; you neither need to nor may answer for them.",
			"case.pending.approvalNote": "Approving records your decision only; it executes nothing in the agreement. Each target session's own approvals still apply.",
			"case.pending.noConsensusNote": "Approving closes this case and records “no consensus”; it executes nothing.",
			"case.pending.proposal": "Proposal",
			"case.pending.hash": "Agreement hash",
			"case.pending.approve": "Approve agreement",
			"case.pending.approveNoConsensus": "Confirm no consensus and close",
			"case.pending.reject": "Reject",
			"case.revoke": "Revoke delegation",
			"case.revoke.confirmText": "After revocation Superagent can no longer read or message these sessions, and the unfinished negotiation stops. Messages already delivered are not retracted.",
			"case.revoke.confirmTextSecretary": "Revoking stops Superagent from continuing; SA-created work sessions are kept and not auto-archived, and messages already sent cannot be recalled.",
			"case.revoke.confirm": "Confirm revocation",
			"case.revoke.cancel": "Cancel",
			"case.terminal.confirmed": "You approved. This records the decision only; it does not execute any action in the agreement.",
			"case.terminal.rejected": "You rejected this agreement.",
			"case.terminal.revoked": "This delegation was revoked; Superagent no longer has access.",
			"case.terminal.expired": "This delegation expired; Superagent can no longer act.",
			"case.terminal.closed": "This delegation is closed (no consensus).",
			"case.readonlyNote": "You are viewing this Case as a participant: you can read the agreement and audit, but only the user in the coordinator Session can approve, reject, revoke or start a new delegation. Your own Session's approvals and permissions still apply.",
			"case.audit": "Audit log",
			"case.audit.recent": "Latest 30",
			"case.audit.empty": "No audit entries yet.",
			"case.decision.approved": "Approved",
			"case.decision.rejected": "Rejected",
			"case.newCase": "New delegation",
			"case.newCaseHint": "This delegation is over. You can create a new delegation for other sessions in the same Superagent session.",
			"case.startHint": "The Case is ready. Send Superagent a message such as \"Please start coordinating\" in the composer so it reads the targets and sends the brief; creating the Case alone does not start the model. The targets' own approvals still apply.",
			"form.back": "Back to current delegation",
			"proposal.open": "Open",
			"proposal.accepted": "Accepted",
			"proposal.rejected": "Rejected",
			"proposal.superseded": "Superseded",
			"error.generic": "Operation failed ({code}).",
			"error.unavailable": "Superagent service is unavailable; restart DSH and try again.",
			"error.REMOTE_UNAVAILABLE": "Could not reach the Superagent service.",
			"error.LOAD_FAILED": "Could not load the delegation state.",
			"error.INVALID_ARGS": "Invalid request.",
			"error.NOT_SUPERAGENT": "This session is not a Superagent coordinator session.",
			"error.NO_ACCESS": "This session may not access that delegation.",
			"error.NO_CASE": "There is no active delegation.",
			"error.CASE_NOT_FOUND": "That delegation was not found.",
			"error.CASE_NOT_AWAITING": "That delegation is not awaiting a decision.",
			"error.HASH_MISMATCH": "The agreement changed; refresh and decide again.",
			"error.CASE_EXISTS": "This Superagent session already has an active delegation.",
			"error.CASE_ACTIVE": "This Superagent session already has an active or pending delegation; finish or revoke it first.",
			"error.CASE_FINAL": "This delegation is already finished and cannot be changed.",
			"error.CASE_EXPIRED": "This delegation has expired.",
			"error.NO_TARGETS": "Select at least one target session.",
			"error.NO_OBJECTIVE": "Enter an objective.",
			"error.SELF_TARGET": "Superagent cannot coordinate itself.",
			"error.TARGET_NOT_ORDINARY": "A target is not an ordinary root session (it may be a subagent or side session).",
			"error.TARGET_NOT_FOUND": "A target session was not found.",
			"error.TARGET_BUSY": "A target session is currently unavailable.",
			"error.TARGET_BLANK": "A target is a blank session and cannot participate.",
			"error.NOT_AWAITING_USER": "This delegation is not awaiting the user's decision.",
			"error.NO_PENDING": "There is no pending agreement to decide.",
			"error.INTERNAL": "Internal Host error; try again shortly.",
			"error.TARGET_UNAVAILABLE": "A target session is unavailable (it may be archived or deleted).",
			"error.TARGET_ARCHIVED": "A target session is archived and cannot continue.",
			"error.TOO_MANY_TARGETS": "Too many target sessions (maximum 16).",
			"error.TARGET_NOT_ELIGIBLE": "A target session is not eligible (subagent, blank, or archived).",
			"error.BUDGET_EXCEEDED": "The budget is exhausted; Superagent cannot continue.",
			"error.CASE_INACTIVE": "This delegation is no longer active.",
			"error.CREATE_FAILED": "Could not create the delegation.",
			"error.ACTION_FAILED": "The operation failed.",
			"error.ACTION_EXCEPTION": "Operation failed: {detail}",
			"error.LOAD_EXCEPTION": "Could not load state: {detail}",
			"tab.state.working": "Working",
			"tab.state.approval": "Awaiting your approval",
			"tab.state.review": "Awaiting your review",
			"tab.state.action": "Needs your input",
			"tab.state.confirm": "Awaiting your decision",
			"tab.state.paused": "Paused",
			"tab.state.accepted": "Accepted",
			"status.paused": "Paused",
			"status.accepted": "Accepted",
			"pending.delivery": "Delivery review",
			"pending.escalation": "Needs your decision",
			"pending.input_required": "Input required",
			"pending.stalled": "Stalled",
			"pending.interrupted": "Interrupted",
			"form.descSecretary": "Delegate a long-running task to your secretary: pick 0–16 existing sessions, or let it create work sessions in a workspace you choose.",
			"form.boundaryNoteSecretary": "The secretary only reads or contacts the sessions you give it and the work sessions it creates. It gains no approval rights over targets and never answers for you; you can pause, revoke, or ask for changes at any time.",
			"form.acceptanceLabel": "Acceptance criteria (optional, one per line, max 24, 4000 chars each)",
			"form.acceptancePlaceholder": "Example: include an actionable regression checklist\nExample: cite a file or reply for every key conclusion\nLeave empty and SA will draft them in its plan for you to review",
			"form.allowCreate": "Allow SA to create work sessions",
			"form.allowCreateNote": "When checked, SA can create up to 16 work sessions in the selected workspace; prefer one owner for the whole outcome, splitting only for genuinely independent work.",
			"form.workerSection": "Work sessions (created by SA)",
			"form.workerWorkspaceLabel": "Work-session workspace (required)",
			"form.workerWorkspaceEmpty": "No workspace available",
			"form.workerPermissionLabel": "Work-session permission",
			"form.permission.workspaceWrite": "Workspace only (recommended)",
			"form.permission.workspaceWriteNote": "Read/write only the selected workspace and run commands there; out-of-bounds or approval needs will stop and ask you.",
			"form.permission.dangerFull": "Full access",
			"form.permission.dangerFullNote": "Inherits your current full permissions; SA could indirectly do anything you can do.",
			"form.dangerWarning": "Dangerous permission: work sessions inherit your full access and may modify files outside the workspace or run high-risk operations. Choose only if you understand the risk.",
			"form.workerCreateNote": "SA-created work sessions do not ask you for approval; if they need permission or information, the Case pauses for you.",
			"form.selectedCountSecretary": "{n}/{max} user sessions selected",
			"form.selectHintSecretary": "May be empty; select at least 1 if “Allow SA to create work sessions” is unchecked.",
			"form.validation.targetsOrCreate": "Select at least 1 session, or check “Allow SA to create work sessions”.",
			"form.validation.acceptanceMax": "At most 24 acceptance criteria.",
			"form.validation.acceptanceLong": "Each acceptance criterion must be at most 4000 characters.",
			"form.validation.workerWorkspace": "Select a workspace for work sessions.",
			"form.validation.workerPermission": "Select a work-session permission.",
			"case.secretary.title": "Secretary delegation",
			"case.secretary.startHint": "Delegation created. SA starts automatically; if it needs you (delivery review, a question, waiting input, or a stall), it will appear here.",
			"case.acceptance": "Acceptance criteria",
			"case.noAcceptance": "No criteria were preset; SA will draft them in its plan.",
			"case.acceptance.source.user": "You",
			"case.acceptance.source.sa": "SA",
			"case.secretary.goal": "Goal progress",
			"case.secretary.goalPhase": "Goal phase",
			"case.secretary.goalRounds": "Goal rounds",
			"case.secretary.usage": "Current usage",
			"case.secretary.messages": "Messages sent",
			"case.secretary.workers": "SA-created workers",
			"case.secretary.deliveries": "Deliveries",
			"case.secretary.progress": "Recent progress",
			"case.secretary.noProgress": "No progress notes yet.",
			"case.group.user": "Sessions you provided",
			"case.group.sa": "SA-created work sessions",
			"case.group.empty": "None",
			"case.participants": "Participants",
			"case.role.worker": "SA work session",
			"case.role.target": "User session",
			"case.permission.workspaceWrite": "Workspace only",
			"case.permission.dangerFull": "Full access",
			"case.permission.unknown": "Unknown permission",
			"case.removeTarget": "Remove from delegation",
			"case.removeTargetHint": "Removes only from this delegation; the session is not deleted or archived.",
			"case.addTitle": "Add user session",
			"case.addSelectLabel": "Choose a user session to add",
			"case.addSelectPlaceholder": "Choose a session…",
			"case.addButton": "Add session",
			"case.addNone": "No user sessions available to add.",
			"case.addLimit": "Already at the limit of 16 user sessions.",
			"case.participants.readonly": "Read-only",
			"case.worker.note": "Created by SA; rename, stop, or archive it from that session or the DSH sidebar.",
			"case.paused.title": "Paused",
			"case.paused.reason": "Paused reason",
			"case.pausedReason.user": "Paused by you",
			"case.pausedReason.goal_pause": "Goal paused",
			"case.pausedReason.goal_clear": "Goal cleared",
			"case.pausedReason.crash_loop": "Startup crash-loop protection",
			"case.pausedReason.session-deleted": "A participant session was deleted",
			"case.pause": "Pause",
			"case.pauseNote": "While paused SA will not continue; messages and work sessions are kept and you can resume at any time.",
			"case.resume": "Resume",
			"case.resumeNote": "Resuming lets SA continue; a new goal is created if none exists.",
			"case.pending.deliveryTitle": "Awaiting your review",
			"case.pending.actionTitle": "Needs your input",
			"case.pending.readonlyNote": "This is a read-only view. Only the coordinator session's user can review, answer, or resume; you neither need to nor may answer for them.",
			"case.delivery.title": "Delivery review",
			"case.delivery.revision": "Delivery revision",
			"case.delivery.revisionValue": "v{n}",
			"case.delivery.summary": "Summary",
			"case.delivery.criteria": "Criteria",
			"case.delivery.evidence": "Evidence",
			"case.delivery.noEvidence": "No evidence",
			"case.delivery.artifacts": "Artifacts",
			"case.delivery.unresolved": "Unresolved",
			"case.delivery.selfAssessment": "Self-assessment",
			"case.delivery.partial": "Partial delivery",
			"case.delivery.partialYes": "Yes (unmet items remain)",
			"case.delivery.partialNo": "No",
			"case.delivery.status.met": "Met",
			"case.delivery.status.partial": "Partial",
			"case.delivery.status.unmet": "Unmet",
			"case.delivery.feedbackLabel": "Feedback (required to request changes; optional to accept/reject)",
			"case.delivery.feedbackPlaceholder": "Explain the review result, missing evidence, or rework needed…",
			"case.delivery.accept": "Accept delivery",
			"case.delivery.requestChanges": "Request changes",
			"case.delivery.reject": "Reject delivery",
			"case.delivery.feedbackRequired": "Feedback is required to request changes.",
			"case.delivery.note": "Accepting finishes the delegation and attempts to archive SA-created workers; requesting changes keeps history and lets SA continue.",
			"case.delivery.targetNote": "Waiting for the user to review this delivery; only the user can accept, request changes, or reject.",
			"case.pending.question": "Question",
			"case.pending.options": "Options",
			"case.pending.answerLabel": "Your answer / additional note (optional)",
			"case.pending.answerPlaceholder": "Answer, decide, or tell SA what to do next…",
			"case.pending.inputTargets": "Targets waiting for input",
			"case.pending.goHandle": "Handle it in the target session (for example, approve or reply), then click continue.",
			"case.pending.stalledReason": "Stall reason",
			"case.pending.interruptedReason": "Interruption reason",
			"case.pending.reason.no_progress": "3 consecutive goal rounds made no progress",
			"case.pending.reason.round_limit": "Goal round limit reached",
			"case.pending.reason.blocked": "Goal is blocked",
			"case.pending.reason.goal_complete": "Goal ended before a delivery",
			"case.pending.reason.goal_missing": "Goal no longer exists",
			"case.pending.reason.crash_loop": "Repeated startup failures; auto-resume stopped",
			"case.pending.reason.agent_unavailable": "Could not resolve the SA Session agent on startup",
			"case.pending.reason.autonomy_unavailable": "Goal service unavailable on startup",
			"case.pending.reason.resume_failed": "Could not read the goal on startup",
			"case.pending.reason.other": "Other",
			"case.pending.continue": "Handled — continue",
			"case.pending.pausedNote": "SA will not continue while paused; resuming restores progress.",
			"case.legacy.upgrade": "Continue under new rules (secretary mode)",
			"case.legacy.upgradeNote": "The old delegation keeps its budget/TTL. Upgrading converts it to secretary mode: no budget/TTL, SA can create work sessions and deliver for review; targets, proposals, and audit are kept, and SA starts automatically.",
			"case.terminal.accepted": "You accepted the delivery. The delegation is complete; SA-created work sessions will be archived where possible.",
			"panel.role.worker": "SA work session (read-only)",
			"error.WORKER_WORKSPACE_REQUIRED": "Select a workspace for work sessions.",
			"error.WORKER_PERMISSION_REQUIRED": "Select a work-session permission.",
			"error.CRITERIA_MISMATCH": "The criteria do not match the current criteria; refresh and retry.",
			"error.INCOMPLETE_DELIVERY": "Unmet items remain; mark the delivery partial and list unresolved items.",
			"error.UNRESOLVED_REQUIRED": "Partial delivery requires unresolved items.",
			"error.AUTONOMY_UNAVAILABLE": "Goal automation is unavailable in this environment; cannot create a secretary delegation.",
			"error.GOAL_CREATE_FAILED": "Could not create the goal; delegation was not created.",
			"error.WORKER_CREATE_FAILED": "Could not create the SA work session.",
			"error.NOT_AUTHORIZED": "This action is not authorized.",
		};

		// ── pure helpers (exported for the offline smoke) ───────────────
		function localize(t, key, params) {
			let value;
			try { value = typeof t === "function" ? t(key) : key; } catch { value = key; }
			if (typeof value !== "string" || value === "") value = key;
			for (const [name, replacement] of Object.entries(params || {})) {
				value = value.split(`{${name}}`).join(String(replacement));
			}
			return value;
		}

		function label(t, prefix, value) {
			if (value === null || value === undefined || value === "") return "";
			const key = `${prefix}.${String(value)}`;
			let text;
			try { text = typeof t === "function" ? t(key) : key; } catch { text = key; }
			return typeof text === "string" && text !== "" && text !== key ? text : String(value);
		}

		function statusLabel(t, status) { return label(t, "status", status || "active"); }
		function pendingLabel(t, kind) { return label(t, "pending", kind || "agreement"); }
		function responseLabel(t, response) { return label(t, "response", response || "unknown"); }
		function actorLabel(t, actor) { return label(t, "actor", actor || "unknown"); }
		function proposalLabel(t, status) { return label(t, "proposal", status || "open"); }
		function decisionLabel(t, decision) { return decision === "approved" || decision === "rejected" ? label(t, "case.decision", decision) : ""; }

		function statusTone(status) {
			switch (status) {
				case "active": return "brand";
				case "awaiting_user": return "warn";
				case "paused": return "warn";
				case "confirmed": return "success";
				case "rejected":
				case "revoked": return "error";
				case "expired":
				case "closed": return "idle";
				default: return "idle";
			}
		}

		function proposalTone(status) {
			switch (status) {
				case "open": return "brand";
				case "accepted": return "success";
				case "rejected": return "error";
				case "superseded": return "idle";
				default: return "idle";
			}
		}

		function errorText(t, outcome) {
			const code = outcome && typeof outcome.error === "string" && outcome.error !== "" ? outcome.error : "generic";
			const key = `error.${code}`;
			let mapped;
			try { mapped = typeof t === "function" ? t(key) : key; } catch { mapped = key; }
			if (typeof mapped !== "string" || mapped === "" || mapped === key) {
				mapped = localize(t, "error.generic", { code });
			}
			const detail = outcome && typeof outcome.message === "string" && outcome.message.trim() !== ""
				? ` ${outcome.message.trim()}`
				: "";
			return mapped + detail;
		}

		function unwrap(result) {
			if (result && typeof result === "object" && Object.prototype.hasOwnProperty.call(result, "value") && result.value !== undefined) {
				return result.value;
			}
			return result;
		}

		function formatTime(ts) {
			const value = Number(ts);
			if (!Number.isFinite(value) || value <= 0) return "—";
			try { return new Date(value).toLocaleString(); } catch { return "—"; }
		}

		function shortHash(hash) {
			if (typeof hash !== "string" || hash === "") return "—";
			return hash.length > 16 ? `${hash.slice(0, 12)}…` : hash;
		}

		function joinRefs(refs) {
			if (!Array.isArray(refs) || refs.length === 0) return "—";
			return refs.map((entry) => typeof entry === "string" ? entry : String(entry)).join(", ");
		}

		function roleOf(state) {
			if (!state || typeof state !== "object") return null;
			if (state.role === "target") return "target";
			if (state.role === "superagent") return "superagent";
			if (state.self && state.self.isSuperagent === true) return "superagent";
			return null;
		}

		function visibleForState(state) {
			if (!state || typeof state !== "object" || state.ok === false) return false;
			// A target only exists while its Case is active or awaiting the user.
			// The Host contract says role is null after the Case ends; require a
			// Case too so a stale "target" role cannot keep a dead dock button.
			if (state.role === "target") return Boolean(state.case);
			if (state.role === "superagent") return true;
			return Boolean(state.self && state.self.isSuperagent === true);
		}

		function candidateVisible(candidate) {
			return Boolean(candidate && typeof candidate === "object")
				&& candidate.selectable !== false
				&& candidate.archived !== true
				&& candidate.blank !== true;
		}

		function selectableCandidates(candidates) {
			return (Array.isArray(candidates) ? candidates : []).filter(candidateVisible);
		}

		function workspaceKey(candidate) {
			return candidate && typeof candidate.workspace === "string" ? candidate.workspace : "";
		}

		function workspaceLabel(t, key) {
			return key === "" ? localize(t, "common.noWorkspace") : key;
		}

		function workspaceOptions(candidates) {
			const seen = new Set();
			for (const candidate of selectableCandidates(candidates)) {
				seen.add(workspaceKey(candidate));
			}
			return [...seen].sort((a, b) => workspaceLabel({}, a).localeCompare(workspaceLabel({}, b)));
		}

		function filterCandidates(candidates, search, workspace) {
			const query = typeof search === "string" ? search.trim().toLowerCase() : "";
			const scope = typeof workspace === "string" ? workspace : ALL_WORKSPACES;
			return selectableCandidates(candidates).filter((candidate) => {
				if (scope !== ALL_WORKSPACES && workspaceKey(candidate) !== scope) return false;
				if (query === "") return true;
				return [candidate.title, candidate.workspace, candidate.cwd, candidate.sessionId]
					.some((value) => typeof value === "string" && value.toLowerCase().includes(query));
			});
		}

		function validateCaseForm(form) {
			const source = form && typeof form === "object" ? form : EMPTY_FORM;
			const ids = Array.isArray(source.selected) ? [...new Set(source.selected)] : [];
			const objective = typeof source.objective === "string" ? source.objective.trim() : "";
			const constraints = typeof source.constraints === "string" ? source.constraints : "";
			const acceptance = acceptanceLines(source.acceptance);
			const allowCreate = source.allowCreate !== false;
			if (allowCreate === false && ids.length < 1) return "form.validation.targetsOrCreate";
			if (ids.length > MAX_TARGETS) return "form.validation.maxTargets";
			if (objective === "") return "form.validation.objective";
			if (objective.length > MAX_OBJECTIVE_CHARS) return "form.validation.objectiveLong";
			if (constraints.length > MAX_CONSTRAINTS_CHARS) return "form.validation.constraintsLong";
			if (acceptance.length > MAX_CRITERIA) return "form.validation.acceptanceMax";
			if (acceptance.some((line) => line.length > MAX_CRITERIA_CHARS)) return "form.validation.acceptanceLong";
			return null;
		}

		function acceptanceLines(text) {
			return (typeof text === "string" ? text : "")
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => line !== "");
		}

		function isSecretaryCase(caseView) {
			return Boolean(caseView && typeof caseView === "object" && caseView.mode === "secretary");
		}

		function caseStatusLabel(t, caseView) {
			if (isSecretaryCase(caseView) && caseView.status === "confirmed") return localize(t, "status.accepted");
			return statusLabel(t, caseView && caseView.status);
		}

		function workspaceList(state) {
			const list = state && Array.isArray(state.workspaces) ? state.workspaces : [];
			return list.filter((item) => item && typeof item === "object" && typeof item.id === "string" && item.id !== "");
		}

		/**
		 * Resolve the worker workspace: explicit valid pick -> SA's own
		 * workspace id -> matching cwd -> matching title -> first workspace.
		 */
		function pickWorkerWorkspace(state, requestedId) {
			const list = workspaceList(state);
			if (requestedId && list.some((item) => item.id === requestedId)) return requestedId;
			const self = state && state.self && typeof state.self === "object" ? state.self : {};
			if (self.workspaceId && list.some((item) => item.id === self.workspaceId)) return self.workspaceId;
			const pathKey = (value) => typeof value === "string" ? value.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase() : "";
			if (typeof self.cwd === "string" && self.cwd !== "") {
				const cwdKey = pathKey(self.cwd);
				const byPath = list.find((item) => pathKey(item.path) === cwdKey);
				if (byPath) return byPath.id;
			}
			if (typeof self.workspace === "string" && self.workspace !== "") {
				const byTitle = list.find((item) => item.title === self.workspace || item.id === self.workspace);
				if (byTitle) return byTitle.id;
			}
			return list.length > 0 ? list[0].id : "";
		}

		function normalizePermission(value) {
			return value === "danger-full-access" ? "danger-full-access" : "workspace-write";
		}

		function normalizeBudget(budget) {
			const source = budget && typeof budget === "object" ? budget : {};
			const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
			return {
				maxRounds: positive(source.maxRounds, 3),
				maxMessages: positive(source.maxMessages, 12),
				maxMessagesPerTarget: positive(source.maxMessagesPerTarget, 5),
				messageMaxChars: positive(source.messageMaxChars, 4000),
			};
		}

		function normalizeUsage(usage, targets) {
			const source = usage && typeof usage === "object" ? usage : {};
			const perTarget = source.perTarget && typeof source.perTarget === "object" ? source.perTarget : {};
			const normalizedPerTarget = {};
			for (const target of Array.isArray(targets) ? targets : []) {
				const ref = target && target.ref ? String(target.ref) : "";
				if (ref === "") continue;
				const count = Number(perTarget[ref]);
				normalizedPerTarget[ref] = Number.isFinite(count) && count >= 0 ? count : (Number.isFinite(Number(target.sent)) ? Number(target.sent) : 0);
			}
			return {
				rounds: Number.isFinite(Number(source.rounds)) ? Number(source.rounds) : 0,
				messagesSent: Number.isFinite(Number(source.messagesSent)) ? Number(source.messagesSent) : 0,
				perTarget: normalizedPerTarget,
			};
		}

		function responseEntries(proposal, targets) {
			const responses = proposal && proposal.responses && typeof proposal.responses === "object" ? proposal.responses : {};
			const result = [];
			const seen = new Set();
			const normalize = (entry) => {
				if (entry && typeof entry === "object") {
					return {
						response: typeof entry.response === "string" ? entry.response : "",
						reason: typeof entry.reason === "string" ? entry.reason : "",
						evidence: typeof entry.evidence === "string" ? entry.evidence : "",
						at: Number.isFinite(Number(entry.at)) ? Number(entry.at) : 0,
					};
				}
				return { response: typeof entry === "string" ? entry : "", reason: "", evidence: "", at: 0 };
			};
			for (const target of Array.isArray(targets) ? targets : []) {
				const ref = target && target.ref ? String(target.ref) : "";
				if (ref === "" || !Object.prototype.hasOwnProperty.call(responses, ref)) continue;
				seen.add(ref);
				result.push({ ref, title: target.title || ref, ...normalize(responses[ref]) });
			}
			for (const [ref, entry] of Object.entries(responses)) {
				if (seen.has(ref)) continue;
				result.push({ ref, title: ref, ...normalize(entry) });
			}
			return result;
		}

		function terminalNoticeKey(status) {
			switch (status) {
				case "confirmed": return "case.terminal.confirmed";
				case "rejected": return "case.terminal.rejected";
				case "revoked": return "case.terminal.revoked";
				case "expired": return "case.terminal.expired";
				case "closed": return "case.terminal.closed";
				default: return "";
			}
		}

		function pendingOf(caseView) {
			if (!caseView || caseView.status !== "awaiting_user") return null;
			const pending = caseView.pending;
			if (!pending || typeof pending !== "object") return null;
			if (typeof pending.hash !== "string" || pending.hash === "") return null;
			return pending;
		}

		function pendingAny(caseView) {
			if (!caseView || caseView.status !== "awaiting_user") return null;
			return caseView.pending && typeof caseView.pending === "object" ? caseView.pending : null;
		}

		function isLegacyCase(caseView) {
			return Boolean(caseView) && !isSecretaryCase(caseView);
		}

		function canUpgradeCase(state, caseView) {
			if (roleOf(state) !== "superagent" || !isLegacyCase(caseView)) return false;
			return caseView.status === "active" || caseView.status === "awaiting_user" || caseView.status === "expired";
		}

		function canRevokeCase(state, caseView) {
			if (roleOf(state) !== "superagent" || !caseView) return false;
			return caseView.status === "active" || caseView.status === "awaiting_user" || caseView.status === "paused";
		}

		// ── per-module panel store and change signal ─────────────────────
		let panelSnapshot = { open: false, sessionId: null, epoch: 0 };
		// Pending SA Case requests auto-open the approval panel once per request
		// per browser session. A request revision gets a new id and opens again.
		const autoOpenedCaseRequests = new Set();
		const panelListeners = new Set();
		function emitPanel() { for (const listener of panelListeners) { try { listener(); } catch { /* listener isolation */ } } }
		function subscribePanel(listener) {
			panelListeners.add(listener);
			return () => { panelListeners.delete(listener); };
		}
		function getPanelState() { return panelSnapshot; }
		function openPanel(sessionId) {
			if (!sessionId) return;
			if (panelSnapshot.open && panelSnapshot.sessionId === sessionId) return;
			panelSnapshot = { ...panelSnapshot, open: true, sessionId };
			emitPanel();
		}
		function closePanel() {
			if (!panelSnapshot.open && panelSnapshot.sessionId === null) return;
			// Bump the epoch so a dock whose state changed while the overlay
			// closed (for example a target whose Case just ended) refreshes now
			// instead of waiting for its slow poll.
			panelSnapshot = { ...panelSnapshot, open: false, sessionId: null, epoch: panelSnapshot.epoch + 1 };
			emitPanel();
		}
		function touchPanel() {
			panelSnapshot = { ...panelSnapshot, epoch: panelSnapshot.epoch + 1 };
			emitPanel();
		}

		// ── Remote contribution (one per package) ───────────────────────
		const passthroughSchema = {
			parse: (value) => value,
			safeParse: (value) => ({ success: true, data: value }),
		};
		const passthroughCodec = (typeSymbol) => ({
			mode: "strict",
			typeSymbol,
			create: () => passthroughSchema,
		});
		const REMOTE_METHODS = [
			{ method: "state", type: "State" },
			{ method: "marks", type: "Marks" },
			{ method: "createCase", type: "CreateCase" },
			{ method: "decideCaseRequest", type: "DecideCaseRequest" },
			{ method: "approveAgreement", type: "ApproveAgreement" },
			{ method: "rejectAgreement", type: "RejectAgreement" },
			{ method: "revokeCase", type: "RevokeCase" },
			{ method: "requestChanges", type: "RequestChanges" },
			{ method: "pauseCase", type: "PauseCase" },
			{ method: "resumeCase", type: "ResumeCase" },
			{ method: "addTargets", type: "AddTargets" },
			{ method: "removeParticipant", type: "RemoveParticipant" },
			{ method: "upgradeCase", type: "UpgradeCase" },
			{ method: "createWorker", type: "CreateWorker" },
		];
		function remoteDescriptor(spec) {
			return {
				id: `${PACKAGE}#${NS}/${spec.method}`,
				service: "superagent",
				namespace: NS,
				method: spec.method,
				invocation: { kind: "direct" },
				parameters: [{
					name: "request",
					wire: "request",
					source: "json",
					codec: passthroughCodec(`${PACKAGE}/types#${spec.type}Request`),
				}],
				result: passthroughCodec(`${PACKAGE}/types#${spec.type}Result`),
				sourceLocation: { file: "lib/index.js", line: 1, column: 1 },
			};
		}
		const contribution = {
			package: PACKAGE,
			descriptors: REMOTE_METHODS.map(remoteDescriptor),
		};

		function remoteOf(ctx) {
			if (!ctx || typeof ctx.get !== "function") return undefined;
			let remote;
			try { remote = ctx.get("remote.superagent"); } catch { return undefined; }
			return remote && typeof remote.state === "function" ? remote : undefined;
		}

		// ── sidebar marks (one shared poll for every Superagent tab) ────
		// The sidebar's ambient row slot receives only a Session id. Every row
		// tag subscribes to one shared marks snapshot instead of issuing its
		// own Remote call; the poll stops when the last tag unmounts.
		let marksCtx = null;
		let marksSnapshot = { sessions: {}, loaded: false, error: null };
		const marksListeners = new Set();
		let marksTimer = null;
		let marksInFlight = null;

		function getMarksSnapshot() { return marksSnapshot; }
		function emitMarks() {
			for (const listener of [...marksListeners]) {
				try { listener(); } catch { /* one row must not break the poll */ }
			}
		}
		function stopMarksTimer() {
			if (marksTimer !== null) { clearInterval(marksTimer); marksTimer = null; }
		}
		function ensureMarksTimer() {
			if (marksTimer !== null) return;
			marksTimer = setInterval(() => { void refreshMarks(); }, MARKS_POLL_MS);
		}
		function refreshMarks() {
			if (marksCtx === null || marksInFlight !== null) return marksInFlight;
			const remote = remoteOf(marksCtx);
			if (remote === undefined || typeof remote.marks !== "function") return undefined;
			marksInFlight = (async () => {
				try {
					const outcome = unwrap(await remote.marks({}));
					if (outcome && outcome.ok === true && outcome.sessions && typeof outcome.sessions === "object") {
						marksSnapshot = { sessions: outcome.sessions, loaded: true, error: null };
					} else {
						marksSnapshot = {
							...marksSnapshot,
							loaded: true,
							error: outcome && outcome.error ? String(outcome.error) : "MARKS_FAILED",
						};
					}
				} catch (reason) {
					marksSnapshot = {
						...marksSnapshot,
						loaded: true,
						error: String(reason && reason.message !== undefined ? reason.message : reason),
					};
				} finally {
					marksInFlight = null;
					emitMarks();
				}
			})();
			return marksInFlight;
		}
		function subscribeMarks(listener) {
			marksListeners.add(listener);
			ensureMarksTimer();
			// A new row (or a newly opened hover card) can appear after the
			// snapshot loaded empty; refresh so its identity does not wait for
			// the next 8s poll. In-flight requests are shared by refreshMarks.
			void refreshMarks();
			return () => {
				marksListeners.delete(listener);
				if (marksListeners.size === 0) stopMarksTimer();
			};
		}
		function touchMarks() {
			if (marksListeners.size > 0) void refreshMarks();
		}

		// ── styles ──────────────────────────────────────────────────────
		const CSS_MARKER = "dsh-superagent-coordinator";
		const CSS = `
			/* SA palette: DSH marks the scheme on body (dark = body[data-ds-dark-theme], light = absence).
			   Values are resolved on body so DSH aliases and custom-theme inline overrides apply.
			   Light uses deep aurora stops and solid violet bars/rings; dark keeps the bright aurora. */
			body{
				--sa-accent:var(--dsw-alias-state-business-primary);
				--sa-accent-text:color-mix(in srgb,var(--dsw-alias-state-business-primary) 78%,var(--dsw-static-neutral-1000));
				--sa-violet:var(--dsw-alias-state-done-primary);
				--sa-flow-1:#0891b2;--sa-flow-2:#4f46e5;--sa-flow-3:#db2777;--sa-flow-4:#d97706;
				--sa-star:color-mix(in srgb,var(--dsw-static-amber-600) 68%,var(--dsw-static-neutral-1000));
				--sa-star-live:color-mix(in srgb,var(--dsw-static-amber-600) 56%,var(--dsw-static-neutral-1000));
				--sa-lead-icon:#fff;--sa-lead-icon-live:#fff;
				--sa-sheen:rgba(255,255,255,.85);
				--sa-tag-bg:var(--dsw-alias-bg-layer-1);
				--sa-tag-bg-live:color-mix(in srgb,var(--sa-violet) 18%,var(--dsw-alias-bg-layer-1));
				--sa-tag-ring:color-mix(in srgb,var(--sa-violet) 78%,transparent);
				--sa-glow:color-mix(in srgb,var(--sa-violet) 46%,transparent);
				--sa-glow-2:color-mix(in srgb,var(--sa-accent) 24%,transparent);
				--sa-row-a:color-mix(in srgb,var(--dsw-static-blue-500) 20%,transparent);
				--sa-row-b:color-mix(in srgb,var(--dsw-static-violet-400) 26%,transparent);
				--sa-row-c:color-mix(in srgb,var(--dsw-static-red-400) 13%,transparent);
				--sa-row-d:color-mix(in srgb,var(--dsw-static-amber-400) 18%,transparent);
				--sa-row-bar:var(--sa-violet);
				--sa-row-ring:color-mix(in srgb,var(--sa-violet) 38%,transparent);
				--sa-row-glow:color-mix(in srgb,var(--sa-violet) 28%,transparent);
				--sa-sel-fill:color-mix(in srgb,var(--sa-violet) 9%,transparent);
				--sa-sel-outline:1.5px solid color-mix(in srgb,var(--sa-violet) 82%,transparent);
				--sa-hover-bg:color-mix(in srgb,var(--dsw-alias-hovercard-state-done) 12%,var(--dsw-alias-hovercard-bg));
				--sa-hover-border:color-mix(in srgb,var(--dsw-alias-hovercard-state-done) 30%,transparent);
				--sa-hover-border-live:color-mix(in srgb,var(--dsw-alias-hovercard-state-done) 82%,transparent);
				--sa-dock-border:color-mix(in srgb,var(--sa-accent) 34%,var(--dsw-alias-border-l3));
				--sa-dock-bg:color-mix(in srgb,var(--sa-accent) 7%,var(--dsw-alias-bg-layer-1));
				--sa-dock-hover:color-mix(in srgb,var(--sa-accent) 13%,var(--dsw-alias-bg-layer-1));
				--sa-dock-active:color-mix(in srgb,var(--sa-accent) 16%,var(--dsw-alias-bg-layer-1));
				--sa-chip-bg:color-mix(in srgb,var(--sa-accent) 7%,var(--dsw-alias-bg-layer-1));
				--sa-chip-border:color-mix(in srgb,var(--sa-accent) 26%,var(--dsw-alias-border-l2));
				--sa-card-border:color-mix(in srgb,var(--sa-accent) 24%,var(--dsw-alias-border-l3));
				--sa-card-shadow:0 0 0 1px color-mix(in srgb,var(--sa-accent) 12%,transparent),0 2px 8px rgba(15,17,21,.08),0 24px 64px rgba(15,17,21,.22);
				--sa-divider:color-mix(in srgb,var(--sa-accent) 18%,var(--dsw-alias-border-l2));
				--sa-section-border:color-mix(in srgb,var(--sa-accent) 14%,var(--dsw-alias-border-l2));
				--sa-warn-text:color-mix(in srgb,var(--dsw-static-amber-500) 55%,var(--dsw-static-neutral-1000));
				--sa-success-text:color-mix(in srgb,var(--dsw-static-green-500) 58%,var(--dsw-static-neutral-1000));
				--sa-error-text:color-mix(in srgb,var(--dsw-static-red-600) 78%,var(--dsw-static-neutral-1000));
				--sa-cta-bg:var(--dsw-static-violet-600);
				--sa-cta-fg:var(--dsw-alias-label-on-color);
				--sa-cta-bg-hover:color-mix(in srgb,var(--dsw-static-violet-600) 86%,var(--dsw-static-neutral-1000));
			}
			body[data-ds-dark-theme]{
				--sa-accent-text:var(--dsw-alias-state-business-primary);
				--sa-flow-1:#22d3ee;--sa-flow-2:#818cf8;--sa-flow-3:#f472b6;--sa-flow-4:#fbbf24;
				--sa-star:var(--dsw-static-amber-400);
				--sa-star-live:var(--dsw-static-amber-400);
				--sa-lead-icon:#fef3c7;--sa-lead-icon-live:#fff7d6;
				--sa-sheen:rgba(255,255,255,.42);
				--sa-tag-bg:var(--dsw-alias-bg-layer-2);
				--sa-tag-bg-live:color-mix(in srgb,var(--dsw-alias-state-done-primary) 24%,var(--dsw-alias-bg-layer-2));
				--sa-glow:color-mix(in srgb,var(--dsw-static-violet-400) 62%,transparent);
				--sa-glow-2:color-mix(in srgb,#22d3ee 30%,transparent);
				--sa-row-a:color-mix(in srgb,var(--dsw-static-blue-400) 14%,transparent);
				--sa-row-b:color-mix(in srgb,var(--dsw-static-violet-400) 20%,transparent);
				--sa-row-c:color-mix(in srgb,var(--dsw-static-red-400) 10%,transparent);
				--sa-row-d:color-mix(in srgb,var(--dsw-static-amber-400) 10%,transparent);
				--sa-row-ring:color-mix(in srgb,var(--dsw-alias-state-done-primary) 55%,transparent);
				--sa-row-glow:color-mix(in srgb,var(--dsw-static-violet-400) 42%,transparent);
				--sa-sel-fill:color-mix(in srgb,var(--dsw-alias-state-done-primary) 14%,transparent);
				--sa-sel-outline:1px solid color-mix(in srgb,var(--dsw-alias-state-done-primary) 75%,transparent);
				--sa-dock-border:var(--dsw-alias-border-l2);
				--sa-dock-bg:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,var(--dsw-alias-bg-layer-2));
				--sa-dock-hover:color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,var(--dsw-alias-bg-layer-2));
				--sa-dock-active:color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,var(--dsw-alias-bg-layer-2));
				--sa-chip-bg:var(--dsw-alias-bg-layer-2);
				--sa-chip-border:var(--dsw-alias-border-l2);
				--sa-card-border:var(--dsw-alias-border-l2);
				--sa-card-shadow:0 0 0 1px rgba(255,255,255,.07),0 18px 60px rgba(0,0,0,.45);
				--sa-divider:var(--dsw-alias-border-l1);
				--sa-section-border:var(--dsw-alias-border-l1);
				--sa-warn-text:var(--dsw-alias-state-warn-primary);
				--sa-success-text:var(--dsw-alias-state-success-primary);
				--sa-error-text:var(--dsw-alias-state-error-primary);
				--sa-cta-bg:var(--dsw-static-violet-400);
				--sa-cta-fg:#151517;
				--sa-cta-bg-hover:color-mix(in srgb,var(--dsw-static-violet-400) 84%,var(--dsw-static-neutral-00));
			}
			.sa-dock{display:flex;align-items:center;gap:6px;min-height:28px}
			.sa-dockButton{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--sa-dock-border);border-radius:999px;background:var(--sa-dock-bg);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;box-sizing:border-box;transition:background-color .16s ease,border-color .16s ease,box-shadow .16s ease}
			.sa-dockButton:hover{background:var(--sa-dock-hover);border-color:color-mix(in srgb,var(--sa-accent) 60%,var(--dsw-alias-border-l3));color:var(--dsw-alias-label-primary)}
			.sa-dockButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
			.sa-dockButton[aria-expanded="true"]{background:var(--sa-dock-active);border-color:var(--sa-accent);color:var(--dsw-alias-label-primary);box-shadow:0 0 0 1px color-mix(in srgb,var(--sa-accent) 40%,transparent),0 2px 10px color-mix(in srgb,var(--sa-accent) 28%,transparent)}
			.sa-dockButton[data-sa-attention="true"]{border-color:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 34%,transparent),0 2px 10px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 24%,transparent)}
			.sa-dockDot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-label-tertiary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-label-tertiary) 20%,transparent)}
			.sa-dockDot[data-tone="brand"]{background:var(--sa-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--sa-accent) 22%,transparent),0 0 6px color-mix(in srgb,var(--sa-accent) 45%,transparent)}
			.sa-dockDot[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 20%,transparent)}
			.sa-dockDot[data-tone="success"]{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-success-primary) 20%,transparent)}
			.sa-dockDot[data-tone="error"]{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-error-primary) 20%,transparent)}
			.sa-dockLabel{color:var(--dsw-alias-label-primary);font-weight:600}
			.sa-dockStatus{color:var(--dsw-alias-label-secondary)}
			.sa-dockChevron{color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1}
			.sa-scrim{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(0,0,0,.36);box-sizing:border-box}
			.sa-card{position:relative;box-sizing:border-box;width:min(860px,94vw);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;border-radius:14px;border:1px solid var(--sa-card-border);background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary);box-shadow:var(--sa-card-shadow)}
			.sa-card::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:linear-gradient(90deg,var(--sa-flow-1),var(--sa-flow-2),var(--sa-flow-3),var(--sa-flow-4));pointer-events:none}
			.sa-head{display:flex;align-items:flex-start;gap:12px;flex:0 0 auto;padding:16px 18px;border-bottom:1px solid var(--sa-divider)}
			.sa-headMain{flex:1 1 auto;min-width:0}
			.sa-titleRow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
			.sa-title{margin:0;font-size:15px;line-height:22px;font-weight:600;overflow-wrap:anywhere}
			.sa-sub{margin:4px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
			.sa-headActions{display:flex;align-items:center;gap:6px;flex:0 0 auto}
			.sa-close{width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:18px;line-height:1;cursor:pointer;box-sizing:border-box}
			.sa-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
			.sa-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
			.sa-body{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:14px;padding:16px 18px}
			.sa-section{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--sa-section-border);border-radius:10px;background:var(--dsw-alias-bg-layer-1);min-width:0}
			.sa-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
			.sa-sectionTitle{margin:0;font-size:13px;line-height:20px;font-weight:600;overflow-wrap:anywhere}
			.sa-sectionNote{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
			.sa-text,.sa-pre{margin:0;font-size:13px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
			.sa-muted{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
			.sa-empty{margin:0;padding:18px 10px;text-align:center;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
			.sa-pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border:1px solid var(--sa-chip-border);border-radius:999px;background:var(--sa-chip-bg);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:20px;white-space:nowrap;box-sizing:border-box}
			.sa-pill[data-tone="brand"]{color:var(--sa-accent-text);border-color:color-mix(in srgb,var(--sa-accent) 55%,transparent);background:color-mix(in srgb,var(--sa-accent) 10%,transparent)}
			.sa-pill[data-tone="warn"]{color:var(--sa-warn-text);border-color:color-mix(in srgb,var(--sa-warn-text) 60%,transparent);background:color-mix(in srgb,var(--sa-warn-text) 9%,transparent)}
			.sa-pill[data-tone="success"]{color:var(--sa-success-text);border-color:color-mix(in srgb,var(--sa-success-text) 58%,transparent);background:color-mix(in srgb,var(--sa-success-text) 9%,transparent)}
			.sa-pill[data-tone="error"]{color:var(--sa-error-text);border-color:color-mix(in srgb,var(--sa-error-text) 60%,transparent);background:color-mix(in srgb,var(--sa-error-text) 8%,transparent)}
			.sa-pill[data-tone="idle"]{color:var(--dsw-alias-label-secondary)}
			.sa-error,.sa-notice{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--sa-section-border);border-radius:10px;background:var(--sa-chip-bg);font-size:12px;line-height:18px;overflow-wrap:anywhere}
			.sa-error{border-color:var(--sa-error-text);color:var(--sa-error-text);background:color-mix(in srgb,var(--sa-error-text) 7%,var(--dsw-alias-bg-layer-1))}
			.sa-notice[data-tone="warn"]{border-color:var(--sa-warn-text);color:var(--sa-warn-text);background:color-mix(in srgb,var(--sa-warn-text) 8%,var(--dsw-alias-bg-layer-1))}
			.sa-notice[data-tone="success"]{border-color:var(--sa-success-text);color:var(--sa-success-text);background:color-mix(in srgb,var(--sa-success-text) 8%,var(--dsw-alias-bg-layer-1))}
			.sa-notice[data-tone="brand"]{border-color:var(--sa-accent);color:var(--sa-accent-text);background:color-mix(in srgb,var(--sa-accent) 8%,var(--dsw-alias-bg-layer-1))}
			.sa-notice[data-tone="idle"]{color:var(--dsw-alias-label-secondary)}
			.sa-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;cursor:pointer;box-sizing:border-box}
			.sa-btn:hover{background:var(--dsw-alias-interactive-bg-hover-solid)}
			.sa-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
			.sa-btn:disabled{opacity:.5;cursor:not-allowed}
			.sa-btnPrimary{border-color:var(--sa-cta-bg);background:var(--sa-cta-bg);color:var(--sa-cta-fg);font-weight:600}
			.sa-btnPrimary:hover{background:var(--sa-cta-bg-hover);border-color:var(--sa-cta-bg-hover);color:var(--sa-cta-fg)}
			.sa-btnDanger{border-color:var(--sa-error-text);color:var(--sa-error-text)}
			.sa-btnGhost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
			.sa-btnGhost:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
			.sa-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
			.sa-field{display:flex;flex-direction:column;gap:4px;min-width:0}
			.sa-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
			.sa-input,.sa-select,.sa-textarea{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:7px 9px}
			.sa-input:focus-visible,.sa-select:focus-visible,.sa-textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
			.sa-textarea{resize:vertical;min-height:70px}
			.sa-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
			.sa-candidates{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto;padding:6px;border:1px solid var(--sa-section-border);border-radius:10px;background:var(--dsw-alias-bg-base)}
			.sa-candidate{display:flex;align-items:flex-start;gap:9px;padding:7px 8px;border-radius:8px;cursor:pointer;min-width:0}
			.sa-candidate:hover{background:var(--dsw-alias-interactive-bg-hover)}
			.sa-candidate[data-disabled="true"]{opacity:.55;cursor:not-allowed}
			.sa-candidate input[type="checkbox"]{flex:0 0 auto;width:14px;height:14px;margin:2px 0 0;accent-color:var(--dsw-alias-brand-primary)}
			.sa-candidateMain{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0}
			.sa-candidateTitle{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
			.sa-candidateMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
			.sa-candidateBadges{display:flex;align-items:center;gap:4px;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end}
			.sa-kv{display:flex;flex-direction:column;gap:4px}
			.sa-kvRow{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;min-width:0}
			.sa-kvKey{flex:0 0 auto;min-width:74px;color:var(--dsw-alias-label-secondary)}
			.sa-kvValue{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
			.sa-list{display:flex;flex-direction:column;gap:6px}
			.sa-row{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;padding:6px 0;border-bottom:1px solid var(--sa-divider);font-size:12px;line-height:18px}
			.sa-row:last-child{border-bottom:none}
			.sa-rowMain{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
			.sa-rowTitle{color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px;overflow-wrap:anywhere}
			.sa-rowMeta{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;overflow-wrap:anywhere}
			.sa-ref{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border:1px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;font-weight:600;flex:0 0 auto;box-sizing:border-box}
			.sa-proposal{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border:1px solid var(--sa-section-border);border-radius:8px;background:var(--dsw-alias-bg-base)}
			.sa-proposal[data-current="true"]{border-color:var(--dsw-alias-brand-primary)}
			.sa-proposalHead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
			.sa-proposalId{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
			.sa-responses{display:flex;flex-direction:column;gap:5px;margin:2px 0 0;padding:0;list-style:none}
			.sa-response{display:flex;flex-direction:column;gap:2px;padding:5px 7px;border:1px solid var(--sa-section-border);border-radius:6px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px}
			.sa-responseHead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
			.sa-hash{display:block;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--sa-section-border);border-radius:6px;padding:5px 7px;overflow-wrap:anywhere;word-break:break-all}
			.sa-pending{border-color:var(--dsw-alias-state-warn-primary)}
			.sa-audit{max-height:200px;overflow:auto;display:flex;flex-direction:column;gap:4px}
			.sa-auditRow{display:flex;flex-direction:column;gap:1px;padding:4px 0;border-bottom:1px solid var(--sa-divider);font-size:11px;line-height:16px}
			.sa-auditRow:last-child{border-bottom:none}
			.sa-auditHead{display:flex;align-items:center;gap:6px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary)}
			.sa-auditDetails{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;white-space:pre-wrap}
			.sa-divider{height:1px;background:var(--sa-divider);border:none;margin:2px 0}
			/* Superagent sidebar mark: a compact star when trailing + a leading dot.
			   Only a live row animates. Selected is a static outline/left bar, so
			   an open terminal row stays calm and dim. */
			.sa-tabTag{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:18px;height:18px;padding:0;box-sizing:border-box;border:1px solid transparent;border-radius:999px;background:linear-gradient(var(--sa-tag-bg),var(--sa-tag-bg)) padding-box,linear-gradient(100deg,var(--sa-flow-1),var(--sa-flow-2),var(--sa-flow-3),var(--sa-flow-4),var(--sa-flow-1)) border-box;background-size:100% 100%,260% 100%;overflow:hidden;opacity:.55;filter:saturate(.28) brightness(.86);transition:opacity .22s ease,filter .22s ease,box-shadow .22s ease;cursor:inherit;user-select:none;-webkit-user-select:none}
			.sa-tabTagIcon{width:10px;height:10px;flex:0 0 auto;color:var(--sa-star)}
			.sa-tabTag::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(110deg,transparent 28%,var(--sa-sheen) 46%,transparent 64%);transform:translateX(-130%);opacity:0}
			.sa-tabTag[data-sa-live="true"]{opacity:1;filter:none;animation:sa-tag-flow 4.5s linear infinite;box-shadow:0 0 0 1px var(--sa-tag-ring),0 0 8px var(--sa-glow),0 0 16px var(--sa-glow-2)}
			.sa-tabTag[data-sa-live="true"] .sa-tabTagIcon{color:var(--sa-star-live)}
			.sa-tabTag[data-sa-live="true"]::after{opacity:1;animation:sa-tag-sheen 3.8s ease-out infinite}
			.sa-leadMark{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:0 0 auto;border-radius:50%;background:linear-gradient(135deg,var(--sa-flow-1),var(--sa-flow-2) 55%,var(--sa-flow-3));box-shadow:inset 0 0 0 1px rgba(255,255,255,.28),0 0 0 1px var(--sa-row-ring);opacity:.5;filter:saturate(.25) brightness(.85);transition:opacity .22s ease,filter .22s ease,box-shadow .22s ease}
			.sa-leadMark .sa-tabTagIcon{width:8px;height:8px;color:var(--sa-lead-icon)}
			.sa-leadMark[data-sa-live="true"]{opacity:1;filter:none;box-shadow:0 0 0 1px var(--sa-tag-ring),0 0 9px var(--sa-glow),0 0 18px var(--sa-glow-2);animation:sa-lead-pulse 2.8s ease-in-out infinite}
			.sa-leadMark[data-sa-live="true"] .sa-tabTagIcon{color:var(--sa-lead-icon-live)}
			.sa-hoverMark{display:flex;align-items:center;gap:7px;padding:7px 9px;border:1px solid var(--sa-hover-border);border-radius:8px;background:var(--sa-hover-bg);color:var(--dsw-alias-hovercard-label-secondary,var(--dsw-alias-label-secondary));font-size:12px;line-height:18px}
			.sa-hoverMark .sa-tabTagIcon{width:12px;height:12px;color:#fbbf24;flex:0 0 auto}
			.sa-hoverMarkLabel{font-weight:600;color:var(--dsw-alias-hovercard-label-primary,var(--dsw-alias-label-primary))}
			.sa-hoverMarkState{color:var(--dsw-alias-hovercard-label-secondary,var(--dsw-alias-label-secondary))}
			.sa-hoverMark[data-sa-live="true"]{border-color:var(--sa-hover-border-live);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-hovercard-state-done) 32%,transparent),0 0 14px color-mix(in srgb,var(--dsw-alias-hovercard-state-done) 45%,transparent)}
			/* Live rows only; :has is scoped to our own tag and never touches ordinary rows. */
			[role="treeitem"][data-row-key^="session:"]:has([data-sa-superagent-tag][data-sa-live="true"]){background-image:linear-gradient(100deg,var(--sa-row-a),var(--sa-row-b),var(--sa-row-c),var(--sa-row-d),var(--sa-row-a));background-size:300% 100%;animation:sa-row-flow 9s linear infinite;box-shadow:inset 3px 0 0 0 var(--sa-row-bar),inset 0 0 0 1px var(--sa-row-ring),0 2px 10px var(--sa-row-glow)}
			/* Selected is static: DSH keeps its own selected fill; we add an outline and left bar. */
			[role="treeitem"][data-row-key^="session:"][aria-selected="true"]:has([data-sa-superagent-tag]){outline:var(--sa-sel-outline);outline-offset:-1px;background-color:var(--sa-sel-fill);box-shadow:inset 3px 0 0 0 var(--sa-row-bar),inset 0 0 0 1px var(--sa-row-ring),0 2px 10px var(--sa-row-glow)}
			/* Light idle/terminal marks stay visibly dim but readable; live marks are exempt. */
			body:not([data-ds-dark-theme]) .sa-tabTag:not([data-sa-live="true"]){opacity:.68;filter:saturate(.9)}
			body:not([data-ds-dark-theme]) .sa-leadMark:not([data-sa-live="true"]){opacity:.68;filter:saturate(.9)}
			@keyframes sa-row-flow{from{background-position:0% 50%}to{background-position:300% 50%}}
			@keyframes sa-tag-flow{from{background-position:0 0,0% 50%}to{background-position:0 0,260% 50%}}
			@keyframes sa-tag-sheen{0%,55%{transform:translateX(-130%)}100%{transform:translateX(130%)}}
			@keyframes sa-lead-pulse{0%,100%{box-shadow:0 0 0 1px var(--sa-tag-ring),0 0 8px var(--sa-glow)}50%{box-shadow:0 0 0 2px var(--sa-tag-ring),0 0 14px var(--sa-glow),0 0 22px var(--sa-glow-2)}}
			@media (prefers-reduced-motion:reduce){
				[role="treeitem"][data-row-key^="session:"]:has([data-sa-superagent-tag]){animation:none !important}
				.sa-tabTag,.sa-tabTag::after,.sa-leadMark{animation:none !important;transition:none}
			}
			/* v0.2 secretary form / participants / delivery review */
			.sa-formBlock{display:flex;flex-direction:column;gap:8px;padding:10px 0 0;border-top:1px solid var(--sa-divider);margin-top:2px}
			.sa-formBlock:first-child{border-top:none;padding-top:0;margin-top:0}
			.sa-checkRow{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);cursor:pointer}
			.sa-checkRow input[type="checkbox"]{flex:0 0 auto;width:14px;height:14px;margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary)}
			.sa-checkRowText{display:flex;flex-direction:column;gap:2px;min-width:0}
			.sa-checkRowNote{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
			.sa-groupBlock{display:flex;flex-direction:column;gap:2px;margin-top:4px}
			.sa-groupLabel{display:flex;align-items:center;gap:6px;font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-secondary);margin:2px 0}
			.sa-subSection{display:flex;flex-direction:column;gap:5px;padding:7px 0 0;border-top:1px solid var(--sa-divider)}
			.sa-subSection:first-child{border-top:none;padding-top:0}
			.sa-subTitle{margin:0;font-size:11px;line-height:16px;font-weight:600;color:var(--dsw-alias-label-secondary)}
			.sa-criteria{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
			.sa-criterion{display:flex;flex-direction:column;gap:3px;padding:6px 8px;border:1px solid var(--sa-section-border);border-radius:7px;background:var(--dsw-alias-bg-base);font-size:12px;line-height:18px}
			.sa-criterionHead{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
			.sa-criterionText{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
			.sa-evidenceList{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
			.sa-evidenceItem{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
			.sa-addRow{display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap}
			.sa-addRow .sa-field{flex:1 1 170px}
			.sa-inline{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
			.sa-banner{display:flex;flex-direction:column;gap:4px;padding:9px 11px;border:1px solid var(--sa-section-border);border-radius:9px;background:var(--sa-chip-bg);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
			.sa-banner[data-tone="warn"]{border-color:var(--sa-warn-text);color:var(--sa-warn-text)}
			.sa-banner[data-tone="danger"]{border-color:var(--sa-error-text);color:var(--sa-error-text)}
			.sa-banner[data-tone="brand"]{border-color:var(--sa-accent);color:var(--sa-accent-text)}
			.sa-banner[data-tone="success"]{border-color:var(--sa-success-text);color:var(--sa-success-text)}
			.sa-tagList{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
			.sa-progressList{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px}
			.sa-progressItem{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
			@media (max-width:720px){
				.sa-scrim{padding:10px}
				.sa-card{width:100%;max-height:94vh}
				.sa-grid{grid-template-columns:minmax(0,1fr)}
				.sa-kvKey{min-width:60px}
			}
		`;

		function injectStyles() {
			if (typeof document === "undefined") return;
			if (document.querySelector(`style[data-plugin-css="${CSS_MARKER}"]`) !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = PACKAGE;
			tag.dataset.pluginCss = CSS_MARKER;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		// ── pure view components ───────────────────────────────────────
		function pill(text, tone, key) {
			return h("span", { key, className: "sa-pill", "data-tone": tone || "idle" }, text);
		}

		function notice(textValue, tone, key, role) {
			return h("div", {
				key,
				className: tone === "error" ? "sa-error" : "sa-notice",
				"data-tone": tone || "idle",
				role: role || (tone === "error" ? "alert" : "status"),
			}, textValue);
		}

		function kvRow(key, keyText, valueNode) {
			return h("div", { key, className: "sa-kvRow" },
				h("span", { className: "sa-kvKey" }, keyText),
				h("span", { className: "sa-kvValue" }, valueNode));
		}

		// ── sidebar tag: a Superagent tab's identity + live status ──────
		function sparkleIcon() {
			return h("svg", {
				className: "sa-tabTagIcon",
				viewBox: "0 0 16 16",
				width: 10,
				height: 10,
				"aria-hidden": "true",
				focusable: "false",
			}, h("path", {
				d: "M8 1l1.55 4.45L14 7l-4.45 1.55L8 13l-1.55-4.45L2 7l4.45-1.55L8 1z",
				fill: "currentColor",
			}));
		}

		/**
		 * Single source of truth for a Superagent mark's visible state, live flag
		 * and accessible label. Order: archived > running > active/awaiting >
		 * terminal > idle. Only live states animate.
		 */
		function markPresentation(mark, t) {
			const source = mark && typeof mark === "object" ? mark : {};
			const archived = source.archived === true;
			const running = source.running === true;
			const caseStatus = typeof source.caseStatus === "string" && source.caseStatus !== "" ? source.caseStatus : null;
			const mode = source.mode === "secretary" ? "secretary" : "negotiation";
			const pendingKind = typeof source.pendingKind === "string" && source.pendingKind !== "" ? source.pendingKind : null;
			const pausedReason = typeof source.pausedReason === "string" && source.pausedReason !== "" ? source.pausedReason : null;
			const caseRequest = source.caseRequest === true;
			let state;
			let statusText;
			let live = false;
			if (archived) {
				state = "archived";
				statusText = localize(t, "tab.state.archived");
			} else if (caseRequest) {
				// A pending SA-initiated Case proposal needs the user's decision;
				// keep the row alive/attention-marked until it is approved, rejected
				// or annotated.
				state = "awaiting";
				statusText = localize(t, "tab.state.approval");
				live = true;
			} else if (caseStatus === "paused") {
				// Paused is always quiet, even if a stale running flag lingers.
				state = "paused";
				statusText = localize(t, "tab.state.paused");
			} else if (running) {
				state = "running";
				statusText = localize(t, "tab.state.running");
				live = true;
			} else if (caseStatus === "active") {
				state = "working";
				statusText = mode === "secretary" ? localize(t, "tab.state.working") : statusLabel(t, "active");
				live = true;
			} else if (caseStatus === "awaiting_user") {
				state = "awaiting";
				live = true;
				if (mode === "secretary") {
					if (pendingKind === "delivery") statusText = localize(t, "tab.state.review");
					else if (pendingKind === "escalation" || pendingKind === "input_required" || pendingKind === "stalled" || pendingKind === "interrupted") {
						statusText = localize(t, "tab.state.action");
					} else {
						statusText = localize(t, "tab.state.confirm");
					}
				} else {
					statusText = statusLabel(t, "awaiting_user");
				}
			} else if (caseStatus !== null) {
				state = "terminal";
				statusText = mode === "secretary" && caseStatus === "confirmed"
					? localize(t, "tab.state.accepted")
					: statusLabel(t, caseStatus);
			} else {
				state = "idle";
				statusText = localize(t, "tab.state.idle");
			}
			return {
				state,
				live,
				statusText,
				label: localize(t, "tab.tooltip", { state: statusText }),
				archived,
				running,
				caseStatus,
				mode,
				pendingKind,
				pausedReason,
				caseRequest,
			};
		}

		function markCommonProps(presentation) {
			return {
				"data-sa-live": presentation.live ? "true" : "false",
				"data-sa-state": presentation.state,
				"data-sa-case-status": presentation.caseStatus === null ? "" : presentation.caseStatus,
				"data-sa-archived": presentation.archived ? "true" : "false",
				"data-sa-mode": presentation.mode,
				"data-sa-pending-kind": presentation.pendingKind === null ? "" : presentation.pendingKind,
				"data-sa-paused-reason": presentation.pausedReason === null ? "" : presentation.pausedReason,
				"data-sa-request-pending": presentation.caseRequest ? "true" : "false",
			};
		}

		function hasSuperagentMark(sessionId, mark) {
			return sessionId !== "" && mark !== undefined && mark !== null && mark.isSuperagent === true;
		}

		/**
		 * Pure trailing mark: a compact 18px star (no visible text) so the row
		 * title is not compressed. Full identity lives in title/aria-label and
		 * in the hover card.
		 */
		function SessionTagMark(props) {
			const p = props || {};
			const sessionId = p.sessionId ? String(p.sessionId) : "";
			if (!hasSuperagentMark(sessionId, p.mark)) return null;
			const t = typeof p.t === "function" ? p.t : (key) => key;
			const presentation = markPresentation(p.mark, t);
			return h("span", {
				className: "sa-tabTag",
				"data-sa-superagent-tag": "",
				...markCommonProps(presentation),
				role: "img",
				title: presentation.label,
				"aria-label": presentation.label,
			}, sparkleIcon());
		}

		/**
		 * Pure leading mark: a 14px static dot/star in the row's built-in 16px
		 * leading cell when the host shows it (idle rows; running/host-status
		 * rows keep DSH's own status dot). Decorative — trailing/hover carry the
		 * accessible name.
		 */
		function SessionLeadingMark(props) {
			const p = props || {};
			const sessionId = p.sessionId ? String(p.sessionId) : "";
			if (!hasSuperagentMark(sessionId, p.mark)) return null;
			const t = typeof p.t === "function" ? p.t : (key) => key;
			const presentation = markPresentation(p.mark, t);
			if (presentation.archived) return null;
			return h("span", {
				className: "sa-leadMark",
				"data-sa-superagent-leading": "",
				...markCommonProps(presentation),
				title: presentation.label,
				"aria-hidden": "true",
			}, sparkleIcon());
		}

		/**
		 * Pure hover-card identity: full name + state, including when the row's
		 * resting strip (time + trailing mark) is hidden by DSH on hover.
		 */
		function SessionHoverMark(props) {
			const p = props || {};
			const sessionId = p.sessionId ? String(p.sessionId) : "";
			if (!hasSuperagentMark(sessionId, p.mark)) return null;
			const t = typeof p.t === "function" ? p.t : (key) => key;
			const presentation = markPresentation(p.mark, t);
			return h("div", {
				className: "sa-hoverMark",
				"data-sa-superagent-hover": "",
				...markCommonProps(presentation),
				role: "group",
				title: presentation.label,
				"aria-label": presentation.label,
			},
			sparkleIcon(),
			h("span", { className: "sa-hoverMarkLabel" }, localize(t, "tab.identity")),
			h("span", { className: "sa-hoverMarkState" }, `· ${presentation.statusText}`));
		}

		function useSidebarMark(sessionId) {
			const snapshot = react.useSyncExternalStore(subscribeMarks, getMarksSnapshot, getMarksSnapshot);
			return sessionId !== "" && snapshot.sessions ? snapshot.sessions[sessionId] : undefined;
		}

		/** Live sidebar-row marks: one shared marks subscription, no per-row Remote. */
		function makeSessionTag(boundT) {
			return function SuperagentSessionTag(props) {
				const sessionId = props && props.sessionId ? String(props.sessionId) : "";
				const mark = useSidebarMark(sessionId);
				const t = props && typeof props.t === "function" ? props.t : boundT;
				return h(SessionTagMark, { sessionId, mark, t });
			};
		}

		function makeSessionLeading(boundT) {
			return function SuperagentSessionLeading(props) {
				const sessionId = props && props.sessionId ? String(props.sessionId) : "";
				const mark = useSidebarMark(sessionId);
				const t = props && typeof props.t === "function" ? props.t : boundT;
				return h(SessionLeadingMark, { sessionId, mark, t });
			};
		}

		function makeSessionHover(boundT) {
			return function SuperagentSessionHover(props) {
				const sessionId = props && props.sessionId ? String(props.sessionId) : "";
				const mark = useSidebarMark(sessionId);
				const t = props && typeof props.t === "function" ? props.t : boundT;
				return h(SessionHoverMark, { sessionId, mark, t });
			};
		}

		function DockView(props) {
			const state = props && props.state;
			if (!visibleForState(state)) return null;
			const t = typeof props.t === "function" ? props.t : (key) => key;
			const role = roleOf(state);
			const isTarget = role === "target";
			const caseView = state && state.case ? state.case : null;
			const caseRequest = state && state.caseRequest && typeof state.caseRequest === "object" ? state.caseRequest : null;
			const statusText = caseRequest
				? t("dock.approval")
				: (caseView ? statusLabel(t, caseView.status) : (isTarget ? t("dock.targetIdle") : t("dock.new")));
			const tone = caseRequest ? "brand" : (caseView ? statusTone(caseView.status) : (isTarget ? "brand" : "idle"));
			return h("div", { className: "sa-dock", "data-sa-dock": isTarget ? "target" : "superagent" },
				h("button", {
					type: "button",
					className: "sa-dockButton",
					"data-sa-open": "",
					"data-sa-role": isTarget ? "target" : "superagent",
					"data-sa-attention": caseRequest ? "true" : "false",
					"data-sa-has-case-request": caseRequest ? "true" : "false",
					"aria-haspopup": "dialog",
					"aria-expanded": props.active ? "true" : "false",
					title: t("dock.openHint"),
					onClick: props.onOpen,
				},
				h("span", { className: "sa-dockDot", "data-tone": tone, "aria-hidden": "true" }),
				h("span", { className: "sa-dockLabel" }, isTarget ? t("dock.target") : t("dock.superagent")),
				h("span", { className: "sa-dockStatus" }, statusText),
				h("span", { className: "sa-dockChevron", "aria-hidden": "true" }, "›")));
		}

		function renderDockError(t, error) {
			return error ? h("div", { className: "sa-body" }, notice(error, "error", "dock-error")) : null;
		}

		function superagentRoleText(t, state) {
			const role = roleOf(state);
			if (role === "target") return t("panel.role.target");
			if (role === "superagent") return t("panel.role.superagent");
			return t("panel.role.none");
		}

		function renderTargets(t, state, caseView, budget, usage, sessionId) {
			const targets = Array.isArray(caseView.targets) ? caseView.targets : [];
			const rows = targets.map((target) => {
				const ref = target && target.ref ? String(target.ref) : "?";
				const sent = usage.perTarget[ref] !== undefined ? usage.perTarget[ref] : (Number.isFinite(Number(target && target.sent)) ? Number(target.sent) : 0);
				const isSelf = sessionId && target && target.sessionId === sessionId;
				const badges = [];
				if (target && target.archived === true) badges.push(pill(t("case.archived"), "error", "archived"));
				if (target && target.running === true) badges.push(pill(t("case.running"), "brand", "running"));
				const metaParts = [];
				if (target && target.workspace) metaParts.push(workspaceLabel(t, target.workspace));
				else if (target && target.cwd) metaParts.push(target.cwd);
				if (isSelf) metaParts.push(t("case.you"));
				return h("div", { key: ref, className: "sa-row", "data-sa-target": ref },
					h("span", { className: "sa-ref" }, ref),
					h("span", { className: "sa-rowMain" },
						h("span", { className: "sa-rowTitle" }, target && target.title ? target.title : t("common.untitled")),
						metaParts.length > 0 ? h("span", { className: "sa-rowMeta" }, metaParts.join(" · ")) : null),
					h("span", { className: "sa-candidateBadges" },
						...badges,
						pill(localize(t, "case.sent", { sent, max: budget.maxMessagesPerTarget }), sent >= budget.maxMessagesPerTarget ? "warn" : "idle", "sent")));
			});
			return h("section", { key: "targets", className: "sa-section", "data-sa-targets": "" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.targets")),
					pill(String(targets.length), "idle", "count")),
				targets.length === 0 ? h("p", { className: "sa-empty" }, t("common.none")) : h("div", { className: "sa-list" }, ...rows));
		}

		function renderProposals(t, caseView, targets) {
			const proposals = Array.isArray(caseView.proposals) ? caseView.proposals : [];
			if (proposals.length === 0) {
				return h("section", { key: "proposals", className: "sa-section", "data-sa-proposals": "" },
					h("h3", { className: "sa-sectionTitle" }, t("case.proposals")),
					h("p", { className: "sa-empty" }, t("case.noProposals")));
			}
			const cards = proposals.map((proposal) => {
				const id = proposal && proposal.id ? String(proposal.id) : "P-?";
				const status = proposal && proposal.status ? proposal.status : "open";
				const isCurrent = caseView.currentProposalId && String(caseView.currentProposalId) === id;
				const responses = responseEntries(proposal, targets);
				const conditions = proposal && typeof proposal.conditions === "string" && proposal.conditions.trim() !== "" ? proposal.conditions : "";
				return h("div", { key: id, className: "sa-proposal", "data-sa-proposal": id, "data-current": isCurrent ? "true" : "false" },
					h("div", { className: "sa-proposalHead" },
						h("span", { className: "sa-proposalId" }, id),
						pill(localize(t, "case.proposal.round", { round: proposal && proposal.round !== undefined ? proposal.round : "?" }), "idle", "round"),
						pill(proposalLabel(t, status), proposalTone(status), "status"),
						isCurrent ? pill(t("case.current"), "brand", "current") : null),
					proposal && proposal.text ? h("p", { className: "sa-text" }, String(proposal.text)) : null,
					conditions ? h("div", { className: "sa-kv" },
						kvRow("conditions", t("case.conditions"), h("span", { className: "sa-text" }, conditions))) : null,
					h("div", { className: "sa-kv" },
						kvRow("hash", t("case.proposal.hash"), h("code", { className: "sa-hash", title: proposal && proposal.hash ? String(proposal.hash) : "" }, shortHash(proposal && proposal.hash))),
						kvRow("sentTo", t("case.proposal.sentTo"), joinRefs(proposal && proposal.sentTo))),
					h("div", { className: "sa-kv" },
						kvRow("responses", t("case.proposal.responses"), responses.length === 0 ? t("case.proposal.noResponses") : h("ul", { className: "sa-responses" },
							...responses.map((entry) => h("li", { key: entry.ref, className: "sa-response" },
								h("div", { className: "sa-responseHead" },
									h("span", { className: "sa-ref" }, entry.ref),
									h("span", { className: "sa-rowTitle" }, entry.title),
									pill(responseLabel(t, entry.response), entry.response === "accept" ? "success" : entry.response === "reject" ? "error" : entry.response === "counter" ? "warn" : "idle", "response")),
								entry.reason ? h("span", { className: "sa-rowMeta" }, entry.reason) : null,
								entry.evidence ? h("span", { className: "sa-rowMeta" }, `${localize(t, "case.proposal.evidence")}: ${entry.evidence}`) : null,
								entry.at ? h("span", { className: "sa-rowMeta" }, formatTime(entry.at)) : null))))));
			});
			return h("section", { key: "proposals", className: "sa-section", "data-sa-proposals": "" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.proposals")),
					pill(String(proposals.length), "idle", "count")),
				h("div", { className: "sa-list" }, ...cards));
		}

		function renderAgreement(t, agreement) {
			if (!agreement || typeof agreement !== "object") return null;
			const kind = agreement.kind === "no_consensus" ? "no_consensus" : "agreement";
			const textValue = typeof agreement.text === "string" && agreement.text.trim() !== ""
				? agreement.text
				: (typeof agreement.summary === "string" ? agreement.summary : "");
			const decision = agreement.userDecision && typeof agreement.userDecision === "object" ? agreement.userDecision : null;
			const decisionText = decision ? decisionLabel(t, decision.decision) : "";
			return h("section", { key: "agreement", className: "sa-section", "data-sa-agreement": "" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.agreement")),
					pill(pendingLabel(t, kind), kind === "no_consensus" ? "warn" : "success", "kind")),
				textValue ? h("p", { className: "sa-text" }, textValue) : null,
				agreement.conditions ? h("div", { className: "sa-kv" },
					kvRow("conditions", t("case.conditions"), h("span", { className: "sa-text" }, String(agreement.conditions)))) : null,
				h("div", { className: "sa-kv" },
					agreement.proposalId ? kvRow("proposal", t("case.pending.proposal"), String(agreement.proposalId)) : null,
					agreement.hash ? kvRow("hash", t("case.pending.hash"), h("code", { className: "sa-hash" }, String(agreement.hash))) : null,
					kvRow("acceptedBy", t("case.agreement.acceptedBy"), joinRefs(agreement.acceptedBy)),
					decision ? kvRow("decision", t("case.agreement.decision"), decisionText || String(decision.decision || "")) : null,
					agreement.createdAt ? kvRow("created", t("case.created"), formatTime(agreement.createdAt)) : null));
		}

		function renderPending(t, caseView, state, pending, busy, handlers) {
			const isSuperagent = roleOf(state) === "superagent";
			const kind = pending.kind === "no_consensus" ? "no_consensus" : "agreement";
			const title = isSuperagent ? t("case.pending.title") : t("case.pending.targetTitle");
			const note = isSuperagent
				? (kind === "no_consensus" ? t("case.pending.noConsensusNote") : t("case.pending.approvalNote"))
				: t("case.pending.targetNote");
			const approveLabel = kind === "no_consensus" ? t("case.pending.approveNoConsensus") : t("case.pending.approve");
			const actions = isSuperagent
				? h("div", { className: "sa-actions" },
					h("button", {
						type: "button",
						className: "sa-btn sa-btnPrimary",
						"data-sa-approve": kind,
						disabled: Boolean(busy),
						onClick: handlers.onApprove,
					}, approveLabel),
					h("button", {
						type: "button",
						className: "sa-btn sa-btnDanger",
						"data-sa-reject": "",
						disabled: Boolean(busy),
						onClick: handlers.onReject,
					}, t("case.pending.reject")))
				: null;
			return h("section", {
				key: "pending",
				className: "sa-section sa-pending",
				"data-sa-pending": kind,
				"aria-busy": busy ? "true" : "false",
			},
			h("div", { className: "sa-sectionHead" },
				h("h3", { className: "sa-sectionTitle" }, title),
				pill(pendingLabel(t, kind), kind === "no_consensus" ? "warn" : "brand", "kind")),
			h("p", { className: "sa-sectionNote" }, note),
			pending.summary ? h("p", { className: "sa-text" }, String(pending.summary)) : null,
			h("div", { className: "sa-kv" },
				pending.proposalId ? kvRow("proposal", t("case.pending.proposal"), String(pending.proposalId)) : null,
				pending.hash ? kvRow("hash", t("case.pending.hash"), h("code", { className: "sa-hash" }, String(pending.hash))) : null),
			actions);
		}

		function renderAudit(t, caseView) {
			const audit = Array.isArray(caseView.audit) ? caseView.audit : [];
			if (audit.length === 0) {
				return h("section", { key: "audit", className: "sa-section", "data-sa-audit": "" },
					h("h3", { className: "sa-sectionTitle" }, t("case.audit")),
					h("p", { className: "sa-empty" }, t("case.audit.empty")));
			}
			return h("section", { key: "audit", className: "sa-section", "data-sa-audit": "" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.audit")),
					pill(t("case.audit.recent"), "idle", "recent")),
				h("div", { className: "sa-audit" },
					...audit.map((entry, index) => {
						const actor = entry && entry.actor ? String(entry.actor) : "unknown";
						return h("div", { key: entry && entry.ts !== undefined ? `${entry.ts}-${index}` : String(index), className: "sa-auditRow" },
							h("div", { className: "sa-auditHead" },
								h("span", {}, formatTime(entry && entry.ts)),
								pill(actorLabel(t, actor), actor === "user" ? "brand" : actor === "target" ? "warn" : "idle", "actor"),
								h("span", {}, entry && entry.action ? String(entry.action) : "")),
							entry && entry.details !== undefined && entry.details !== null && String(entry.details) !== ""
								? h("div", { className: "sa-auditDetails" }, String(entry.details))
								: null);
					})));
		}

		function deliveryRevision(caseView, pending) {
			const revisions = Array.isArray(caseView.revisions) ? caseView.revisions : [];
			const wanted = Number(pending && pending.revision !== undefined ? pending.revision : caseView.revision);
			let revision = revisions.find((item) => item && Number(item.revision) === wanted);
			if (!revision && revisions.length > 0) revision = revisions[revisions.length - 1];
			return revision || null;
		}

		function evidenceItems(value) {
			const source = Array.isArray(value) ? value : (value && typeof value === "object" || typeof value === "string" ? [value] : []);
			const out = [];
			for (const item of source) {
				if (item === null || item === undefined) continue;
				if (typeof item === "string") {
					if (item.trim() !== "") out.push(item.trim());
					continue;
				}
				if (typeof item === "object") {
					const head = [item.kind, item.ref].filter((part) => typeof part === "string" && part !== "").join(" ");
					const body = [item.quote, item.text, item.evidence, item.summary, item.note]
						.find((part) => typeof part === "string" && part.trim() !== "");
					const text = [head, body].filter(Boolean).join(" · ");
					if (text !== "") out.push(text);
				}
			}
			return out;
		}

		function artifactItems(value) {
			const source = Array.isArray(value) ? value : (value && typeof value === "object" || typeof value === "string" ? [value] : []);
			const out = [];
			for (const item of source) {
				if (item === null || item === undefined) continue;
				if (typeof item === "string") {
					if (item.trim() !== "") out.push(item.trim());
					continue;
				}
				if (typeof item === "object") {
					const label = [item.title, item.path, item.name, item.ref, item.kind].find((part) => typeof part === "string" && part !== "");
					const detail = [item.note, item.summary, item.description].find((part) => typeof part === "string" && part !== "");
					const text = [label, detail].filter(Boolean).join(" — ");
					if (text !== "") out.push(text);
				}
			}
			return out;
		}

		function plainValue(value) {
			if (value === null || value === undefined) return "";
			if (typeof value === "string") return value;
			if (typeof value === "number" || typeof value === "boolean") return String(value);
			try { return JSON.stringify(value); } catch { return String(value); }
		}

		function stalledReasonText(t, reason) {
			const key = `case.pending.reason.${reason}`;
			let text;
			try { text = t(key); } catch { text = key; }
			return typeof text === "string" && text !== "" && text !== key ? text : (reason ? String(reason) : t("case.pending.reason.other"));
		}

		function pausedReasonText(t, reason) {
			const key = `case.pausedReason.${reason}`;
			let text;
			try { text = t(key); } catch { text = key; }
			return typeof text === "string" && text !== "" && text !== key ? text : (reason ? String(reason) : "—");
		}

		function permissionLabel(t, permission) {
			if (permission === "danger-full-access") return t("case.permission.dangerFull");
			if (permission === "workspace-write") return t("case.permission.workspaceWrite");
			return t("case.permission.unknown");
		}

		function targetIsSa(target) {
			return Boolean(target && (target.origin === "sa" || target.role === "worker"));
		}

		function renderSecretaryPending(t, state, caseView, pending, busy, feedback, handlers) {
			const isSuperagent = roleOf(state) === "superagent";
			const kind = typeof pending.kind === "string" ? pending.kind : "";
			if (kind === "agreement" || kind === "no_consensus") return renderPending(t, caseView, state, pending, busy, handlers);
			const hash = typeof pending.hash === "string" ? pending.hash : "";
			const hashRow = hash !== "" ? kvRow("hash", t("case.pending.hash"), h("code", { className: "sa-hash", "data-sa-pending-hash": "" }, hash)) : null;
			const disabled = Boolean(busy) || (kind === "delivery" && hash === "");
			const ownerNote = !isSuperagent
				? notice(t("case.pending.readonlyNote"), "idle", "readonly", "status")
				: null;
			const fieldId = kind === "delivery" ? "sa-delivery-feedback" : "sa-pending-answer";
			const feedbackField = isSuperagent ? h("div", { className: "sa-field" },
				h("label", { className: "sa-label", htmlFor: fieldId }, t(kind === "delivery" ? "case.delivery.feedbackLabel" : "case.pending.answerLabel")),
				h("textarea", {
					id: fieldId,
					className: "sa-textarea",
					rows: kind === "delivery" ? 3 : 2,
					value: feedback,
					placeholder: t(kind === "delivery" ? "case.delivery.feedbackPlaceholder" : "case.pending.answerPlaceholder"),
					"data-sa-pending-answer": kind === "delivery" ? undefined : "",
					"data-sa-delivery-feedback": kind === "delivery" ? "" : undefined,
					onChange: (event) => handlers.onFeedbackChange(event && event.target ? event.target.value : ""),
				})) : null;
			const resumeLabel = kind === "paused" ? t("case.resume") : t("case.pending.continue");
			const resumeButton = isSuperagent ? h("button", {
				type: "button",
				className: "sa-btn sa-btnPrimary",
				"data-sa-resume": "",
				disabled: Boolean(busy),
				onClick: handlers.onResume,
			}, resumeLabel) : null;

			if (kind === "delivery") {
				const revision = deliveryRevision(caseView, pending);
				const criteria = Array.isArray(revision && revision.criteria) ? revision.criteria : [];
				const artifacts = artifactItems(revision && revision.artifacts);
				const unresolved = artifactItems(revision && revision.unresolved);
				const selfAssessment = plainValue(revision && revision.selfAssessment);
				const partial = Boolean(revision && revision.partial === true);
				const revisionNo = revision ? revision.revision : (pending.revision !== undefined ? pending.revision : caseView.revision);
				const summary = String(pending.summary || (revision && revision.summary) || "");
				const criteriaRows = criteria.map((criterion, index) => {
					const c = criterion && typeof criterion === "object" ? criterion : { text: String(criterion) };
					const status = typeof c.status === "string" ? c.status : "unmet";
					const tone = status === "met" ? "success" : status === "partial" ? "warn" : status === "unmet" ? "error" : "idle";
					const evidence = evidenceItems(c.evidence);
					return h("li", {
						key: c.id || `criterion-${index}`,
						className: "sa-criterion",
						"data-sa-delivery-criterion": String(c.id || index + 1),
						"data-sa-criterion-status": status,
					},
					h("div", { className: "sa-criterionHead" },
						c.id ? pill(String(c.id), "idle", "id") : null,
						pill(label(t, "case.delivery.status", status), tone, "status")),
					h("span", { className: "sa-criterionText" }, c.text ? String(c.text) : "—"),
					evidence.length > 0
						? h("ul", { className: "sa-evidenceList", "data-sa-criterion-evidence": "" },
							...evidence.map((item, evidenceIndex) => h("li", { key: evidenceIndex, className: "sa-evidenceItem" }, item)))
						: pill(t("case.delivery.noEvidence"), "idle", "no-evidence"),
					c.note ? h("span", { className: "sa-muted" }, String(c.note)) : null);
				});
				return h("section", {
					key: "pending",
					className: "sa-section sa-pending",
					"data-sa-pending": "delivery",
					"data-sa-delivery": "",
					"aria-busy": busy ? "true" : "false",
				},
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pending.deliveryTitle")),
					pill(pendingLabel(t, "delivery"), "warn", "kind"),
					revisionNo !== undefined && revisionNo !== null ? pill(localize(t, "case.delivery.revisionValue", { n: revisionNo }), "idle", "revision") : null),
				h("p", { className: "sa-sectionNote" }, isSuperagent ? t("case.delivery.note") : t("case.delivery.targetNote")),
				ownerNote,
				h("div", { className: "sa-kv" },
					summary ? kvRow("summary", t("case.delivery.summary"), h("span", { className: "sa-text" }, summary)) : null,
					kvRow("revision", t("case.delivery.revision"), h("span", { "data-sa-delivery-revision": "" }, String(revisionNo ?? "—"))),
					kvRow("partial", t("case.delivery.partial"), partial ? t("case.delivery.partialYes") : t("case.delivery.partialNo")),
					hashRow),
				h("div", { className: "sa-subSection" },
					h("h4", { className: "sa-subTitle" }, t("case.delivery.criteria")),
					criteriaRows.length > 0
						? h("ul", { className: "sa-criteria", "data-sa-delivery-criteria": "" }, ...criteriaRows)
						: h("p", { className: "sa-empty" }, t("case.delivery.noEvidence"))),
				h("div", { className: "sa-subSection", "data-sa-delivery-artifacts": "" },
					h("h4", { className: "sa-subTitle" }, t("case.delivery.artifacts")),
					artifacts.length > 0
						? h("ul", { className: "sa-evidenceList" }, ...artifacts.map((item, index) => h("li", { key: index, className: "sa-evidenceItem" }, item)))
						: h("p", { className: "sa-muted" }, "—")),
				h("div", { className: "sa-subSection", "data-sa-delivery-unresolved": "" },
					h("h4", { className: "sa-subTitle" }, t("case.delivery.unresolved")),
					unresolved.length > 0
						? h("ul", { className: "sa-evidenceList" }, ...unresolved.map((item, index) => h("li", { key: index, className: "sa-evidenceItem" }, item)))
						: h("p", { className: "sa-muted" }, "—")),
				h("div", { className: "sa-subSection", "data-sa-delivery-self-assessment": "" },
					h("h4", { className: "sa-subTitle" }, t("case.delivery.selfAssessment")),
					h("p", { className: "sa-text" }, selfAssessment !== "" ? selfAssessment : "—")),
				feedbackField,
				isSuperagent ? h("div", { className: "sa-actions" },
					h("button", {
						type: "button",
						className: "sa-btn sa-btnPrimary",
						"data-sa-accept-delivery": "",
						disabled: disabled,
						onClick: handlers.onAcceptDelivery,
					}, t("case.delivery.accept")),
					h("button", {
						type: "button",
						className: "sa-btn",
						"data-sa-request-changes": "",
						disabled: disabled,
						onClick: handlers.onRequestChanges,
					}, t("case.delivery.requestChanges")),
					h("button", {
						type: "button",
						className: "sa-btn sa-btnDanger",
						"data-sa-reject-delivery": "",
						disabled: disabled,
						onClick: handlers.onRejectDelivery,
					}, t("case.delivery.reject"))) : null);
			}

			if (kind === "escalation") {
				const options = Array.isArray(pending.options) ? pending.options.filter((item) => typeof item === "string" && item !== "") : [];
				const question = String(pending.question || pending.summary || "");
				return h("section", {
					key: "pending",
					className: "sa-section sa-pending",
					"data-sa-pending": "escalation",
					"aria-busy": busy ? "true" : "false",
				},
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pending.actionTitle")),
					pill(pendingLabel(t, "escalation"), "warn", "kind")),
				ownerNote,
				question ? h("div", { className: "sa-kv" }, kvRow("question", t("case.pending.question"), h("span", { className: "sa-text", "data-sa-escalation-question": "" }, question))) : null,
				pending.reason ? h("p", { className: "sa-sectionNote" }, String(pending.reason)) : null,
				options.length > 0 ? h("div", { className: "sa-subSection", "data-sa-escalation-options": "" },
					h("h4", { className: "sa-subTitle" }, t("case.pending.options")),
					h("ul", { className: "sa-evidenceList" }, ...options.map((option, index) => h("li", { key: index, className: "sa-evidenceItem" }, option)))) : null,
				feedbackField,
				isSuperagent ? h("div", { className: "sa-actions" }, resumeButton) : null,
				hashRow);
			}

			if (kind === "input_required") {
				const waitTargets = Array.isArray(pending.targets) ? pending.targets.filter((item) => item && typeof item === "object") : [];
				const waitRows = waitTargets.length > 0
					? h("div", { className: "sa-list" }, ...waitTargets.map((target, index) => h("div", {
						key: target.sessionId || target.ref || index,
						className: "sa-row",
						"data-sa-input-target": target.sessionId || target.ref || "",
					},
					target.ref ? h("span", { className: "sa-ref" }, String(target.ref)) : null,
					h("span", { className: "sa-rowMain" },
						h("span", { className: "sa-rowTitle" }, target.title ? String(target.title) : (target.sessionId ? String(target.sessionId) : "—"))))))
					: h("p", { className: "sa-muted" }, "—");
				return h("section", {
					key: "pending",
					className: "sa-section sa-pending",
					"data-sa-pending": "input_required",
					"aria-busy": busy ? "true" : "false",
				},
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pending.actionTitle")),
					pill(pendingLabel(t, "input_required"), "warn", "kind")),
				ownerNote,
				pending.reason ? h("p", { className: "sa-sectionNote" }, String(pending.reason)) : null,
				h("div", { className: "sa-subSection", "data-sa-input-targets": "" },
					h("h4", { className: "sa-subTitle" }, t("case.pending.inputTargets")),
					waitRows),
				h("p", { className: "sa-muted" }, t("case.pending.goHandle")),
				feedbackField,
				isSuperagent ? h("div", { className: "sa-actions" }, resumeButton) : null);
			}

			if (kind === "stalled" || kind === "interrupted") {
				const reasonText = kind === "stalled"
					? stalledReasonText(t, pending.reason)
					: stalledReasonText(t, pending.reason || "other");
				return h("section", {
					key: "pending",
					className: "sa-section sa-pending",
					"data-sa-pending": kind,
					"aria-busy": busy ? "true" : "false",
				},
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pending.actionTitle")),
					pill(pendingLabel(t, kind), "warn", "kind")),
				ownerNote,
				h("div", { className: "sa-kv" },
				kvRow("reason", t(kind === "stalled" ? "case.pending.stalledReason" : "case.pending.interruptedReason"), h("span", { "data-sa-pending-reason": pending.reason || "" }, reasonText))),
				pending.summary ? h("p", { className: "sa-text" }, String(pending.summary)) : null,
				feedbackField,
				isSuperagent ? h("div", { className: "sa-actions" }, resumeButton) : null);
			}

			// Unknown or future pending kind: show a minimal, safe section.
			return h("section", { key: "pending", className: "sa-section sa-pending", "data-sa-pending": kind || "unknown" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pending.actionTitle")),
					pill(pendingLabel(t, kind || "unknown"), "warn", "kind")),
				ownerNote,
				pending.summary ? h("p", { className: "sa-text" }, String(pending.summary)) : null,
				feedbackField,
				isSuperagent && kind !== "delivery" ? h("div", { className: "sa-actions" }, resumeButton) : null);
		}

		function renderSecretaryPaused(t, state, caseView, busy, handlers) {
			const isSuperagent = roleOf(state) === "superagent";
			const reason = pausedReasonText(t, caseView.pausedReason);
			return h("section", {
				key: "paused",
				className: "sa-section sa-pending",
				"data-sa-paused": "",
				"data-sa-paused-reason": caseView.pausedReason || "",
			},
			h("div", { className: "sa-sectionHead" },
				h("h3", { className: "sa-sectionTitle" }, t("case.paused.title")),
				pill(t("tab.state.paused"), "warn", "kind")),
			h("div", { className: "sa-kv" }, kvRow("reason", t("case.paused.reason"), reason)),
			h("p", { className: "sa-sectionNote" }, t("case.pending.pausedNote")),
			!isSuperagent ? notice(t("case.pending.readonlyNote"), "idle", "readonly", "status") : null,
			isSuperagent ? h("div", { className: "sa-actions" },
				h("button", { type: "button", className: "sa-btn sa-btnPrimary", "data-sa-resume": "", disabled: Boolean(busy), onClick: handlers.onResume }, t("case.resume"))) : null);
		}

		function renderSecretaryTargets(t, state, caseView, sessionId, busy, addPick, handlers) {
			const role = roleOf(state);
			const isSuperagent = role === "superagent";
			const active = caseView.status === "active" || caseView.status === "paused";
			const canManage = isSuperagent && active;
			const allTargets = (Array.isArray(caseView.targets) ? caseView.targets : []).filter((target) => target && !target.removedAt);
			const userTargets = allTargets.filter((target) => !targetIsSa(target));
			const saTargets = allTargets.filter((target) => targetIsSa(target));
			const candidates = selectableCandidates(state.candidates).filter((candidate) => !allTargets.some((target) => target.sessionId === candidate.sessionId));
			const effectivePick = typeof addPick === "string" && candidates.some((candidate) => candidate.sessionId === addPick) ? addPick : "";
			const canAddMore = canManage && userTargets.length < MAX_TARGETS;
			const renderRows = (list) => list.length === 0
				? h("p", { className: "sa-empty" }, t("case.group.empty"))
				: h("div", { className: "sa-list" }, ...list.map((target) => {
					const ref = target.ref ? String(target.ref) : "?";
					const isSa = targetIsSa(target);
					const badges = [
						pill(isSa ? t("case.role.worker") : t("case.role.target"), isSa ? "brand" : "idle", "role"),
					];
					if (isSa) badges.push(pill(permissionLabel(t, target.permission), target.permission === "danger-full-access" ? "warn" : "idle", "perm"));
					if (target.archived === true) badges.push(pill(t("case.archived"), "error", "archived"));
					if (target.running === true) badges.push(pill(t("case.running"), "brand", "running"));
					if (sessionId && target.sessionId === sessionId) badges.push(pill(t("case.you"), "idle", "you"));
					const meta = [];
					if (target.workspace) meta.push(workspaceLabel(t, target.workspace));
					else if (target.cwd) meta.push(target.cwd);
					if (isSa && target.permission === "danger-full-access") meta.push(t("case.permission.dangerFull"));
					return h("div", {
						key: ref,
						className: "sa-row",
						"data-sa-target": ref,
						"data-sa-target-session": target.sessionId || "",
						"data-sa-target-group": isSa ? "sa" : "user",
						"data-sa-target-origin": target.origin || "user",
						"data-sa-target-role": target.role || (isSa ? "worker" : "target"),
						"data-sa-target-permission": target.permission || "",
						"data-sa-target-running": target.running === true ? "true" : "false",
						"data-sa-target-archived": target.archived === true ? "true" : "false",
					},
					h("span", { className: "sa-ref" }, ref),
					h("span", { className: "sa-rowMain" },
						h("span", { className: "sa-rowTitle" }, target.title ? String(target.title) : t("common.untitled")),
						meta.length > 0 ? h("span", { className: "sa-rowMeta" }, meta.join(" · ")) : null),
					h("span", { className: "sa-tagList" }, ...badges),
					canManage ? h("button", {
						type: "button",
						className: "sa-btn sa-btnGhost",
						"data-sa-remove-target": target.sessionId || ref,
						title: t("case.removeTargetHint"),
						disabled: Boolean(busy),
						onClick: () => handlers.onRemoveTarget(target.sessionId || ref),
					}, t("case.removeTarget")) : null);
				}));
			const addControl = !canManage ? null : h("div", { className: "sa-subSection", "data-sa-add-participant": "" },
				h("h4", { className: "sa-subTitle" }, t("case.addTitle")),
				userTargets.length >= MAX_TARGETS
					? h("p", { className: "sa-muted" }, t("case.addLimit"))
					: (candidates.length === 0
						? h("p", { className: "sa-muted" }, t("case.addNone"))
						: h("div", { className: "sa-addRow" },
							h("label", { className: "sa-field" },
								h("span", { className: "sa-label" }, t("case.addSelectLabel")),
								h("select", {
									className: "sa-select",
									"data-sa-add-target-select": "",
									value: effectivePick,
									onChange: (event) => handlers.onAddPickChange(event && event.target ? event.target.value : ""),
								},
								h("option", { value: "" }, t("case.addSelectPlaceholder")),
								...candidates.map((candidate) => h("option", { key: candidate.sessionId, value: candidate.sessionId }, candidate.title || t("common.untitled"))))),
							h("button", {
								type: "button",
								className: "sa-btn",
								"data-sa-add-target": "",
								disabled: Boolean(busy) || effectivePick === "",
								onClick: handlers.onAddTarget,
							}, t("case.addButton")))));
			return h("section", { className: "sa-section", "data-sa-participants": "" },
				h("div", { className: "sa-sectionHead" },
					h("h3", { className: "sa-sectionTitle" }, t("case.participants")),
					pill(String(allTargets.length), "idle", "count"),
					!isSuperagent ? pill(t("case.participants.readonly"), "idle", "readonly") : null),
				h("div", { className: "sa-groupBlock", "data-sa-target-group-block": "user" },
					h("div", { className: "sa-groupLabel" }, t("case.group.user"), pill(String(userTargets.length), "idle", "user-count")),
					renderRows(userTargets)),
				h("div", { className: "sa-groupBlock", "data-sa-target-group-block": "sa" },
					h("div", { className: "sa-groupLabel" }, t("case.group.sa"), pill(String(saTargets.length), "idle", "sa-count")),
					renderRows(saTargets),
					saTargets.length > 0 ? h("p", { className: "sa-muted" }, t("case.worker.note")) : null),
				addControl,
				h("p", { className: "sa-muted" }, t("case.removeTargetHint")));
		}

		function renderSecretaryCase(t, state, caseView, sessionId, busy, revokeConfirm, feedback, addPick, handlers) {
			const role = roleOf(state);
			const isSuperagent = role === "superagent";
			const status = caseView.status || "active";
			const pending = pendingAny(caseView);
			const terminalKey = terminalNoticeKey(status);
			const targets = (Array.isArray(caseView.targets) ? caseView.targets : []).filter((target) => target && !target.removedAt);
			const revisions = Array.isArray(caseView.revisions) ? caseView.revisions : [];
			const usage = caseView.usage && typeof caseView.usage === "object" ? caseView.usage : {};
			const goal = caseView.goal && typeof caseView.goal === "object" ? caseView.goal : {};
			const policy = caseView.policy && typeof caseView.policy === "object" ? caseView.policy : {};
			const maxRounds = Number(goal.maxGoalRounds ?? policy.maxGoalRounds ?? caseView.maxGoalRounds ?? 100);
			const roundsStarted = Number(goal.roundsStarted ?? goal.rounds ?? caseView.goalRounds ?? 0);
			const messagesSent = Number(usage.messagesSent ?? caseView.messagesSent ?? 0);
			const workersCreated = Number(caseView.workersCreated ?? targets.filter(targetIsSa).length);
			const deliveries = Array.isArray(caseView.deliveries) ? caseView.deliveries.length : revisions.length;
			const revision = Number(caseView.revision ?? revisions.length);
			const progress = Array.isArray(caseView.progress) ? caseView.progress.slice(-5) : [];
			const criteria = Array.isArray(caseView.acceptanceCriteria) ? caseView.acceptanceCriteria : [];
			const sections = [];

			if (pending) sections.push(renderSecretaryPending(t, state, caseView, pending, busy, feedback, handlers));
			if (status === "paused") sections.push(renderSecretaryPaused(t, state, caseView, busy, handlers));
			if (terminalKey) {
				const isAccepted = status === "confirmed";
				const terminalText = isAccepted ? t("case.terminal.accepted") : t(terminalKey);
				sections.push(notice(terminalText, isAccepted ? "success" : (status === "rejected" || status === "revoked" ? "error" : "idle"), "terminal"));
				if (isSuperagent) {
					sections.push(h("section", { key: "new-case", className: "sa-section", "data-sa-new-case-section": "" },
						h("p", { className: "sa-sectionNote" }, t("case.newCaseHint")),
						h("div", { className: "sa-actions" },
							h("button", { type: "button", className: "sa-btn sa-btnPrimary", "data-sa-new-case": "", disabled: Boolean(busy), onClick: handlers.onNewCase }, t("case.newCase")))));
				}
			}
			if (status === "active" && isSuperagent && messagesSent === 0 && workersCreated === 0 && roundsStarted === 0) {
				sections.push(notice(t("case.secretary.startHint"), "idle", "start-hint", "status"));
			}
			if (!isSuperagent) {
				sections.push(notice(t("case.readonlyNote"), "idle", "readonly", "status"));
			}

			sections.push(h("section", { key: "summary", className: "sa-section", "data-sa-summary": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.summary")),
				h("div", { className: "sa-kv" },
					kvRow("objective", t("case.objective"), h("span", { className: "sa-text" }, caseView.objective || "—")),
					kvRow("constraints", t("case.constraints"), h("span", { className: "sa-text" }, caseView.constraints || t("case.noConstraints"))),
					caseView.superagentTitle ? kvRow("superagent", t("case.superagent"), caseView.superagentTitle) : null,
					kvRow("created", t("case.created"), formatTime(caseView.createdAt)),
					kvRow("updated", t("case.updated"), formatTime(caseView.updatedAt)))));
			sections.push(h("section", { key: "acceptance", className: "sa-section", "data-sa-acceptance-criteria": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.acceptance")),
				criteria.length === 0
					? h("p", { className: "sa-muted" }, t("case.noAcceptance"))
					: h("ul", { className: "sa-criteria" }, ...criteria.map((item, index) => {
						const c = item && typeof item === "object" ? item : { text: String(item) };
						const sourceKey = c.source === "sa" ? "sa" : "user";
						return h("li", { key: c.id || `ac-${index}`, className: "sa-criterion", "data-sa-acceptance-criterion": String(c.id || index + 1), "data-sa-acceptance-source": sourceKey },
							h("div", { className: "sa-criterionHead" },
								c.id ? pill(String(c.id), "idle", "id") : null,
								pill(t(sourceKey === "sa" ? "case.acceptance.source.sa" : "case.acceptance.source.user"), "idle", "source")),
							h("span", { className: "sa-criterionText" }, c.text ? String(c.text) : "—"));
					}))));
			sections.push(renderSecretaryTargets(t, state, caseView, sessionId, busy, addPick, handlers));
			sections.push(h("section", { key: "usage", className: "sa-section", "data-sa-secretary-usage": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.secretary.usage")),
				h("div", { className: "sa-kv" },
					kvRow("goalPhase", t("case.secretary.goalPhase"), h("span", { "data-sa-goal-phase": "" }, goal.phase || goal.status || "—")),
					kvRow("goalRounds", t("case.secretary.goalRounds"), h("span", { "data-sa-goal-rounds": "" }, `${Number.isFinite(roundsStarted) ? roundsStarted : 0}/${Number.isFinite(maxRounds) && maxRounds > 0 ? maxRounds : 100}`)),
					kvRow("messages", t("case.secretary.messages"), String(Number.isFinite(messagesSent) ? messagesSent : 0)),
					kvRow("workers", t("case.secretary.workers"), String(Number.isFinite(workersCreated) ? workersCreated : targets.filter(targetIsSa).length)),
					kvRow("deliveries", t("case.secretary.deliveries"), String(Number.isFinite(deliveries) ? deliveries : 0)),
					kvRow("revision", t("case.delivery.revision"), String(Number.isFinite(revision) ? revision : 0)))));
			sections.push(h("section", { key: "progress", className: "sa-section", "data-sa-progress": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.secretary.progress")),
				progress.length === 0 ? h("p", { className: "sa-muted" }, t("case.secretary.noProgress")) : h("ul", { className: "sa-progressList" },
					...progress.map((entry, index) => h("li", { key: index, className: "sa-progressItem" },
						`${formatTime(entry && entry.at)} · ${entry && entry.kind ? String(entry.kind) : "note"} · ${entry && entry.note ? String(entry.note) : ""}`)))));
			const proposals = Array.isArray(caseView.proposals) ? caseView.proposals : [];
			if (proposals.length > 0) sections.push(renderProposals(t, caseView, targets));
			const agreementNode = renderAgreement(t, caseView.agreement);
			if (agreementNode) sections.push(agreementNode);

			if (isSuperagent && status === "active") {
				sections.push(h("section", { key: "pause", className: "sa-section", "data-sa-pause": "" },
					h("h3", { className: "sa-sectionTitle" }, t("case.pause")),
					h("p", { className: "sa-sectionNote" }, t("case.pauseNote")),
					h("div", { className: "sa-actions" },
						h("button", { type: "button", className: "sa-btn", "data-sa-pause-case": "", disabled: Boolean(busy), onClick: handlers.onPause }, t("case.pause")))));
			}
			if (isSuperagent && canRevokeCase(state, caseView)) {
				if (revokeConfirm) {
					sections.push(h("section", { key: "revoke", className: "sa-section", "data-sa-revoke-confirm": "" },
						h("h3", { className: "sa-sectionTitle" }, t("case.revoke")),
						notice(t("case.revoke.confirmTextSecretary"), "warn", "confirm-text", "alert"),
						h("div", { className: "sa-actions" },
							h("button", { type: "button", className: "sa-btn sa-btnDanger", "data-sa-revoke-confirm-button": "", disabled: Boolean(busy), onClick: handlers.onRevokeConfirm }, t("case.revoke.confirm")),
							h("button", { type: "button", className: "sa-btn sa-btnGhost", "data-sa-revoke-cancel": "", disabled: Boolean(busy), onClick: handlers.onRevokeCancel }, t("case.revoke.cancel")))));
				} else {
					sections.push(h("section", { key: "revoke", className: "sa-section", "data-sa-revoke": "" },
						h("h3", { className: "sa-sectionTitle" }, t("case.revoke")),
						h("div", { className: "sa-actions" },
							h("button", { type: "button", className: "sa-btn sa-btnDanger", "data-sa-revoke-request": "", disabled: Boolean(busy), onClick: handlers.onRevokeRequest }, t("case.revoke")))));
				}
			}
			sections.push(renderAudit(t, caseView));
			return h("div", { key: "case", className: "sa-body", "data-sa-case": caseView.id || "", "data-sa-case-mode": "secretary", "data-sa-status": status }, ...sections);
		}

		function renderCase(t, state, caseView, sessionId, busy, revokeConfirm, feedback, addPick, handlers) {
			if (isSecretaryCase(caseView)) return renderSecretaryCase(t, state, caseView, sessionId, busy, revokeConfirm, feedback, addPick, handlers);
			return renderLegacyCase(t, state, caseView, sessionId, busy, revokeConfirm, handlers);
		}

		/**
		 * SA-initiated Case proposal: an in-session approval surface. It grants
		 * nothing until the user explicitly approves; annotate returns feedback to
		 * SA for revision, reject creates nothing. The blocked SA tool call resumes
		 * with the decision.
		 */
		function renderCaseRequest(t, state, request, annotation, busy, handlers) {
			const textOf = (value) => (typeof value === "string" ? value : "");
			const objective = textOf(request.objective);
			const constraints = textOf(request.constraints);
			const reason = textOf(request.reason);
			const criteria = Array.isArray(request.acceptanceCriteria)
				? request.acceptanceCriteria.filter((item) => typeof item === "string" && item.trim() !== "")
				: [];
			const targets = Array.isArray(request.targets) ? request.targets.filter((item) => item && typeof item === "object") : [];
			const workspace = textOf(request.workerWorkspaceTitle) || textOf(request.workerWorkspaceId);
			const permission = textOf(request.workerPermission);
			const maxRounds = typeof request.maxGoalRounds === "number" ? String(request.maxGoalRounds) : "";
			const annotationValue = typeof annotation === "string" ? annotation : "";
			const disabled = Boolean(busy);
			const sections = [];
			if (reason !== "") {
				sections.push(h("section", { key: "reason", className: "sa-section" },
					h("h3", { className: "sa-sectionTitle" }, t("caseRequest.reason")),
					h("p", { className: "sa-pre", "data-sa-request-reason": "" }, reason)));
			}
			sections.push(h("section", { key: "objective", className: "sa-section" },
				h("h3", { className: "sa-sectionTitle" }, t("caseRequest.objective")),
				h("p", { className: "sa-pre", "data-sa-request-objective": "" }, objective)));
			if (constraints !== "") {
				sections.push(h("section", { key: "constraints", className: "sa-section" },
					h("h3", { className: "sa-sectionTitle" }, t("caseRequest.constraints")),
					h("p", { className: "sa-pre", "data-sa-request-constraints": "" }, constraints)));
			}
			sections.push(h("section", { key: "acceptance", className: "sa-section" },
				h("h3", { className: "sa-sectionTitle" }, t("caseRequest.acceptance")),
				criteria.length === 0
					? h("p", { className: "sa-muted" }, t("caseRequest.acceptanceNone"))
					: h("ul", { className: "sa-criteria", "data-sa-request-criteria": "" },
						...criteria.map((item, index) => h("li", { key: index, className: "sa-criterion" }, item)))));
			sections.push(h("section", { key: "targets", className: "sa-section" },
				h("h3", { className: "sa-sectionTitle" }, t("caseRequest.targets")),
				targets.length === 0
					? h("p", { className: "sa-muted" }, t("caseRequest.targetsNone"))
					: h("ul", { className: "sa-criteria", "data-sa-request-targets": "" },
						...targets.map((target) => h("li", { key: target.sessionId || target.title, className: "sa-criterion" },
							`${target.title || target.sessionId || "?"}${target.workspace ? ` · ${target.workspace}` : ""}`))),
				h("p", { className: "sa-sectionNote" },
					`${t("caseRequest.allowCreate")}: ${request.allowCreateSessions === false ? t("caseRequest.allowCreateNo") : t("caseRequest.allowCreateYes")}`)));
			const configRows = [];
			if (workspace !== "") configRows.push(kvRow("workspace", t("caseRequest.workspace"), workspace));
			if (permission !== "") configRows.push(kvRow("permission", t("caseRequest.permission"), permission));
			if (maxRounds !== "") configRows.push(kvRow("maxRounds", t("caseRequest.maxGoalRounds"), maxRounds));
			if (configRows.length > 0) {
				sections.push(h("section", { key: "config", className: "sa-section" },
					h("h3", { className: "sa-sectionTitle" }, t("caseRequest.allowCreate")),
					h("div", { className: "sa-kv" }, ...configRows)));
			}
			sections.push(h("section", { key: "decision", className: "sa-section", "data-sa-request-decision": "" },
				h("label", { className: "sa-field" },
					h("span", { className: "sa-label" }, t("caseRequest.annotationLabel")),
					h("textarea", {
						className: "sa-textarea",
						"data-sa-case-request-annotation": "",
						rows: 3,
						value: annotationValue,
						placeholder: t("caseRequest.annotationPlaceholder"),
						disabled,
						onChange: (event) => { if (typeof handlers.onCaseRequestAnnotationChange === "function") handlers.onCaseRequestAnnotationChange(event && event.target ? event.target.value : ""); },
					})),
				h("p", { className: "sa-sectionNote" }, t("caseRequest.approveNote")),
				h("p", { className: "sa-sectionNote" }, t("caseRequest.annotateNote")),
				h("p", { className: "sa-sectionNote" }, t("caseRequest.rejectNote")),
				h("div", { className: "sa-actions" },
					h("button", {
						type: "button",
						className: "sa-btn sa-btnPrimary",
						"data-sa-case-request-approve": "",
						disabled,
						onClick: handlers.onCaseRequestApprove,
					}, busy ? t("caseRequest.busy") : t("caseRequest.approve")),
					h("button", {
						type: "button",
						className: "sa-btn",
						"data-sa-case-request-annotate": "",
						disabled,
						onClick: handlers.onCaseRequestAnnotate,
					}, t("caseRequest.annotate")),
					h("button", {
						type: "button",
						className: "sa-btn sa-btnDanger",
						"data-sa-case-request-reject": "",
						disabled,
						onClick: handlers.onCaseRequestReject,
					}, t("caseRequest.reject")))));
			const requester = textOf(request.sessionTitle) || textOf(request.superagentSessionId);
			return h("div", {
				key: "case-request",
				className: "sa-body",
				"data-sa-case-request": request.id || "",
				"data-sa-case-request-status": request.status || "pending",
			},
			notice(t("caseRequest.subtitle"), "info", "request-intro"),
			h("div", { key: "identity", className: "sa-notice", "data-tone": "warn", role: "status" }, t("caseRequest.identityNote")),
			requester !== "" ? h("p", { key: "requester", className: "sa-muted" }, `${t("caseRequest.requester")}: ${requester}${request.id ? ` · ${request.id}` : ""}`) : null,
			...sections);
		}

		/**
		 * Legacy (v0.1 negotiation) Case: keeps budget/TTL, proposals, agreement
		 * approval/rejection and revoke exactly as before, plus an owner-only
		 * "continue under secretary rules" upgrade action.
		 */
		function renderLegacyCase(t, state, caseView, sessionId, busy, revokeConfirm, handlers) {
			const isSuperagent = roleOf(state) === "superagent";
			const status = caseView.status || "active";
			const pending = pendingOf(caseView);
			const budget = normalizeBudget(caseView.budget);
			const targets = Array.isArray(caseView.targets) ? caseView.targets : [];
			const usage = normalizeUsage(caseView.usage, targets);
			const terminalKey = terminalNoticeKey(status);
			const sections = [];

			if (pending) sections.push(renderPending(t, caseView, state, pending, busy, handlers));
			if (terminalKey) sections.push(notice(t(terminalKey), status === "confirmed" ? "success" : status === "rejected" || status === "revoked" ? "error" : "idle", "terminal"));
			if (terminalKey && isSuperagent) {
				sections.push(h("section", { key: "new-case", className: "sa-section", "data-sa-new-case-section": "" },
					h("p", { className: "sa-sectionNote" }, t("case.newCaseHint")),
					h("div", { className: "sa-actions" },
						h("button", {
							type: "button",
							className: "sa-btn sa-btnPrimary",
							"data-sa-new-case": "",
							disabled: Boolean(busy),
							onClick: handlers.onNewCase,
						}, t("case.newCase")))));
			}
			if (status === "active" && usage.messagesSent === 0 && usage.rounds === 0 && isSuperagent) {
				sections.push(notice(t("case.startHint"), "idle", "start-hint", "status"));
			}
			if (!isSuperagent) {
				sections.push(notice(t("case.readonlyNote"), "idle", "readonly", "status"));
			}

			sections.push(h("section", { key: "summary", className: "sa-section", "data-sa-summary": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.summary")),
				h("div", { className: "sa-kv" },
					kvRow("objective", t("case.objective"), h("span", { className: "sa-text" }, caseView.objective || "—")),
					kvRow("constraints", t("case.constraints"), h("span", { className: "sa-text" }, caseView.constraints || t("case.noConstraints"))),
					caseView.superagentTitle ? kvRow("superagent", t("case.superagent"), caseView.superagentTitle) : null,
					kvRow("created", t("case.created"), formatTime(caseView.createdAt)),
					kvRow("updated", t("case.updated"), formatTime(caseView.updatedAt)),
					kvRow("expires", t("case.expires"), formatTime(caseView.expiresAt)))));

			sections.push(renderTargets(t, state, caseView, budget, usage, sessionId));
			sections.push(h("section", { key: "budget", className: "sa-section", "data-sa-budget": "" },
				h("h3", { className: "sa-sectionTitle" }, t("case.budget")),
				h("div", { className: "sa-kv" },
					kvRow("rounds", t("case.rounds"), `${usage.rounds}/${budget.maxRounds}`),
					kvRow("messages", t("case.messages"), `${usage.messagesSent}/${budget.maxMessages}`),
					kvRow("perTarget", t("case.perTarget"), targets.length === 0 ? "—" : targets.map((target) => {
						const ref = target && target.ref ? String(target.ref) : "?";
						return `${ref} ${usage.perTarget[ref] !== undefined ? usage.perTarget[ref] : (target.sent || 0)}/${budget.maxMessagesPerTarget}`;
					}).join(" · ")),
					kvRow("messageLimit", t("case.messageLimit"), String(budget.messageMaxChars)))));
			sections.push(renderProposals(t, caseView, targets));
			const agreementNode = renderAgreement(t, caseView.agreement);
			if (agreementNode) sections.push(agreementNode);

			if (isSuperagent && canRevokeCase(state, caseView)) {
				if (revokeConfirm) {
					sections.push(h("section", { key: "revoke", className: "sa-section", "data-sa-revoke-confirm": "" },
						h("h3", { className: "sa-sectionTitle" }, t("case.revoke")),
						notice(t("case.revoke.confirmText"), "warn", "confirm-text", "alert"),
						h("div", { className: "sa-actions" },
							h("button", { type: "button", className: "sa-btn sa-btnDanger", "data-sa-revoke-confirm-button": "", disabled: Boolean(busy), onClick: handlers.onRevokeConfirm }, t("case.revoke.confirm")),
							h("button", { type: "button", className: "sa-btn sa-btnGhost", "data-sa-revoke-cancel": "", disabled: Boolean(busy), onClick: handlers.onRevokeCancel }, t("case.revoke.cancel")))));
				} else {
					sections.push(h("section", { key: "revoke", className: "sa-section", "data-sa-revoke": "" },
						h("h3", { className: "sa-sectionTitle" }, t("case.revoke")),
						h("div", { className: "sa-actions" },
							h("button", { type: "button", className: "sa-btn sa-btnDanger", "data-sa-revoke-request": "", disabled: Boolean(busy), onClick: handlers.onRevokeRequest }, t("case.revoke")))));
				}
			}
			if (canUpgradeCase(state, caseView)) {
				sections.push(h("section", { key: "upgrade", className: "sa-section", "data-sa-legacy-upgrade": "" },
					h("h3", { className: "sa-sectionTitle" }, t("case.legacy.upgrade")),
					h("p", { className: "sa-sectionNote" }, t("case.legacy.upgradeNote")),
					h("div", { className: "sa-actions" },
						h("button", {
							type: "button",
							className: "sa-btn sa-btnPrimary",
							"data-sa-upgrade-case": "",
							disabled: Boolean(busy),
							onClick: handlers.onUpgrade,
						}, t("case.legacy.upgrade")))));
			}
			sections.push(renderAudit(t, caseView));
			return h("div", { key: "case", className: "sa-body", "data-sa-case": caseView.id || "", "data-sa-case-mode": "legacy" }, ...sections);
		}

		function renderCandidateList(t, candidates, visible, form, selected, atLimit, handlers) {
			if (candidates.length === 0) return h("p", { className: "sa-empty" }, t("form.noCandidates"));
			if (visible.length === 0) return h("p", { className: "sa-empty" }, t("form.noMatches"));
			return h("div", { className: "sa-candidates", "data-sa-candidates": "" },
				...visible.map((candidate) => {
					const checked = selected.has(candidate.sessionId);
					const disabled = !checked && atLimit;
					const title = candidate.title || t("common.untitled");
					const metaParts = [];
					if (candidate.workspace) metaParts.push(workspaceLabel(t, candidate.workspace));
					if (candidate.cwd) metaParts.push(candidate.cwd);
					const badges = [];
					if (candidate.running === true) badges.push(pill(t("form.candidate.running"), "brand", "running"));
					if (candidate.sameWorkspace === false) badges.push(pill(t("form.candidate.otherWorkspace"), "idle", "other-ws"));
					else if (candidate.sameWorkspace === true) badges.push(pill(t("form.candidate.sameWorkspace"), "idle", "same-ws"));
					return h("label", {
						key: candidate.sessionId,
						className: "sa-candidate",
						"data-sa-candidate": candidate.sessionId,
						"data-disabled": disabled ? "true" : "false",
					},
					h("input", {
						type: "checkbox",
						checked,
						disabled,
						"aria-label": title,
						onChange: () => { if (!disabled) handlers.onToggleTarget(candidate.sessionId); },
					}),
					h("span", { className: "sa-candidateMain" },
						h("span", { className: "sa-candidateTitle" }, title),
						metaParts.length > 0 ? h("span", { className: "sa-candidateMeta" }, metaParts.join(" · ")) : null),
					badges.length > 0 ? h("span", { className: "sa-candidateBadges" }, ...badges) : null);
				}));
		}

		function renderForm(t, state, form, busy, handlers, showBack) {
			const candidates = selectableCandidates(state.candidates);
			const options = workspaceOptions(candidates);
			const effectiveWorkspace = form.workspace === ALL_WORKSPACES || options.includes(form.workspace) ? form.workspace : ALL_WORKSPACES;
			const visible = filterCandidates(candidates, form.search, effectiveWorkspace);
			const selected = new Set(Array.isArray(form.selected) ? form.selected : []);
			const count = selected.size;
			const atLimit = count >= MAX_TARGETS;
			const allowCreate = form.allowCreate !== false;
			const permission = normalizePermission(form.workerPermission);
			const workspaceId = pickWorkerWorkspace(state, form.workerWorkspaceId);
			const workspaces = workspaceList(state);
			const acceptance = acceptanceLines(form.acceptance);
			const formValue = { ...form, selected: [...selected], allowCreate, workerPermission: permission };
			const invalid = validateCaseForm(formValue);
			const missingWorkspace = allowCreate && workspaceId === "";
			const canCreate = !busy && invalid === null && !missingWorkspace;
			const targetNotice = !allowCreate && count === 0 ? "form.validation.targetsOrCreate" : "";
			const acceptanceNotice = acceptance.length > MAX_CRITERIA
				? "form.validation.acceptanceMax"
				: (acceptance.some((line) => line.length > MAX_CRITERIA_CHARS) ? "form.validation.acceptanceLong" : "");
			const workerNotice = missingWorkspace ? (workspaces.length === 0 ? "form.workerWorkspaceEmpty" : "form.validation.workerWorkspace") : "";
			const danger = allowCreate && permission === "danger-full-access";
			return h("div", { key: "form", className: "sa-body", "data-sa-form": "" },
				h("section", { className: "sa-section" },
					h("h3", { className: "sa-sectionTitle" }, t("form.title")),
					h("p", { className: "sa-sectionNote" }, t("form.descSecretary")),
					h("p", { className: "sa-muted" }, t("form.boundaryNoteSecretary"))),
				h("section", { className: "sa-section" },
					h("div", { className: "sa-formBlock" },
						h("div", { className: "sa-field" },
							h("label", { className: "sa-label", htmlFor: "sa-objective" }, t("form.objectiveLabel")),
							h("textarea", {
								id: "sa-objective",
								"data-sa-form-objective": "",
								className: "sa-textarea",
								value: form.objective,
								maxLength: MAX_OBJECTIVE_CHARS,
								rows: 2,
								placeholder: t("form.objectivePlaceholder"),
								onChange: (event) => handlers.onFormChange({ objective: event && event.target ? event.target.value : "" }),
							})),
						h("div", { className: "sa-field" },
							h("label", { className: "sa-label", htmlFor: "sa-constraints" }, t("form.constraintsLabel")),
							h("textarea", {
								id: "sa-constraints",
								"data-sa-form-constraints": "",
								className: "sa-textarea",
								value: form.constraints,
								maxLength: MAX_CONSTRAINTS_CHARS,
								rows: 2,
								placeholder: t("form.constraintsPlaceholder"),
								onChange: (event) => handlers.onFormChange({ constraints: event && event.target ? event.target.value : "" }),
							})),
						h("div", { className: "sa-field" },
							h("label", { className: "sa-label", htmlFor: "sa-acceptance" }, t("form.acceptanceLabel")),
							h("textarea", {
								id: "sa-acceptance",
								"data-sa-form-acceptance": "",
								className: "sa-textarea",
								value: form.acceptance,
								rows: 3,
								placeholder: t("form.acceptancePlaceholder"),
								onChange: (event) => handlers.onFormChange({ acceptance: event && event.target ? event.target.value : "" }),
							}))),
					acceptanceNotice ? h("div", { className: "sa-banner", "data-tone": "warn", "data-sa-form-validation": "acceptance", role: "status" }, localize(t, acceptanceNotice, { max: MAX_CRITERIA })) : null),
				h("section", { className: "sa-section", "data-sa-targets-picker": "" },
					h("div", { className: "sa-grid" },
						h("label", { className: "sa-field" },
							h("span", { className: "sa-label" }, t("form.searchLabel")),
							h("input", {
								type: "search",
								"data-sa-form-search": "",
								className: "sa-input",
								value: form.search,
								placeholder: t("form.searchPlaceholder"),
								onChange: (event) => handlers.onFormChange({ search: event && event.target ? event.target.value : "" }),
							})),
						h("label", { className: "sa-field" },
							h("span", { className: "sa-label" }, t("form.workspaceLabel")),
							h("select", {
								className: "sa-select",
								value: effectiveWorkspace,
								onChange: (event) => handlers.onFormChange({ workspace: event && event.target ? event.target.value : ALL_WORKSPACES }),
							},
							h("option", { value: ALL_WORKSPACES }, t("form.workspaceAll")),
							...options.map((option) => h("option", { key: option, value: option }, workspaceLabel(t, option)))))),
					h("div", { className: "sa-sectionHead" },
						h("span", { className: "sa-label", "data-sa-selected-count": String(count) }, localize(t, "form.selectedCountSecretary", { n: count, max: MAX_TARGETS })),
						pill(localize(t, "form.selectHintSecretary", { max: MAX_TARGETS }), "idle", "hint")),
					renderCandidateList(t, candidates, visible, form, selected, atLimit, handlers),
					targetNotice ? h("div", { className: "sa-banner", "data-tone": "warn", "data-sa-form-validation": "targets", role: "status" }, t(targetNotice)) : null),
				h("section", { className: "sa-section", "data-sa-worker-policy": "" },
					h("h3", { className: "sa-sectionTitle" }, t("form.workerSection")),
					h("label", { className: "sa-checkRow", htmlFor: "sa-allow-create" },
						h("input", {
							id: "sa-allow-create",
							type: "checkbox",
							"data-sa-allow-create": "",
							checked: allowCreate,
							onChange: (event) => handlers.onFormChange({ allowCreate: Boolean(event && event.target && event.target.checked) }),
						}),
						h("span", { className: "sa-checkRowText" },
							h("span", {}, t("form.allowCreate")),
							h("span", { className: "sa-checkRowNote" }, t("form.allowCreateNote")))),
					allowCreate ? h("div", { className: "sa-formBlock", "data-sa-worker-options": "" },
						h("div", { className: "sa-grid" },
							h("label", { className: "sa-field" },
								h("span", { className: "sa-label" }, t("form.workerWorkspaceLabel")),
								h("select", {
									className: "sa-select",
									"data-sa-worker-workspace": "",
									value: workspaceId,
									onChange: (event) => handlers.onFormChange({ workerWorkspaceId: event && event.target ? event.target.value : "" }),
								},
								workspaces.length === 0 ? h("option", { value: "" }, t("form.workerWorkspaceEmpty")) : null,
								...workspaces.map((workspace) => h("option", { key: workspace.id, value: workspace.id }, workspace.title || workspace.id)))),
							h("label", { className: "sa-field" },
								h("span", { className: "sa-label" }, t("form.workerPermissionLabel")),
								h("select", {
									className: "sa-select",
									"data-sa-worker-permission": "",
									value: permission,
									onChange: (event) => handlers.onFormChange({ workerPermission: normalizePermission(event && event.target ? event.target.value : "") }),
								},
								h("option", { value: "workspace-write" }, t("form.permission.workspaceWrite")),
								h("option", { value: "danger-full-access" }, t("form.permission.dangerFull"))))),
						h("p", { className: "sa-muted" }, permission === "danger-full-access" ? t("form.permission.dangerFullNote") : t("form.permission.workspaceWriteNote")),
						danger ? h("div", { className: "sa-banner", "data-tone": "danger", "data-sa-worker-danger-warning": "", role: "alert" }, t("form.dangerWarning")) : null,
						workerNotice ? h("div", { className: "sa-banner", "data-tone": "warn", "data-sa-form-validation": "workspace", role: "status" }, t(workerNotice)) : null) : null,
					h("p", { className: "sa-muted" }, t("form.workerCreateNote"))),
				h("div", { className: "sa-actions" },
					h("button", {
						type: "button",
						className: "sa-btn sa-btnPrimary",
						"data-sa-create": "",
						"data-sa-create-case": "",
						disabled: !canCreate,
						onClick: handlers.onCreate,
					}, busy ? t("form.creating") : t("form.create")),
					showBack ? h("button", {
						type: "button",
						className: "sa-btn sa-btnGhost",
						"data-sa-back": "",
						disabled: Boolean(busy),
						onClick: handlers.onCancelNewCase,
					}, t("form.back")) : null));
		}

		/**
		 * Pure panel content: all state arrives as props, so the offline smoke
		 * can render the form, case, read-only target, pending and terminal
		 * branches without a browser or React DOM.
		 */
		function SuperagentPanelView(props) {
			const p = props || {};
			const t = typeof p.t === "function" ? p.t : (key) => key;
			const state = p.state || null;
			const role = roleOf(state);
			const isTarget = role === "target";
			const isSuperagent = role === "superagent";
			const caseView = state && state.case ? state.case : null;
			const caseRequest = isSuperagent && state && state.caseRequest && typeof state.caseRequest === "object" ? state.caseRequest : null;
			const error = typeof p.error === "string" && p.error !== "" ? p.error : "";
			const busy = p.busy === true;
			const sessionId = p.sessionId || (state && state.self && state.self.sessionId) || "";
			const handlers = p.handlers || {};
			const form = p.form || EMPTY_FORM;
			const terminal = terminalNoticeKey(caseView && caseView.status);
			const showForm = isSuperagent && !caseRequest && (!caseView || (terminal !== "" && p.showNewForm === true));
			const selfTarget = isTarget && caseView && Array.isArray(caseView.targets)
				? caseView.targets.find((target) => target && target.sessionId === sessionId)
				: null;
			const workerTarget = Boolean(isTarget && selfTarget && targetIsSa(selfTarget));
			const statusPill = caseRequest
				? pill(t("caseRequest.pending"), "warn", "request")
				: (showForm
					? (caseView ? pill(t("form.title"), "brand", "form") : null)
					: (caseView ? pill(caseStatusLabel(t, caseView), statusTone(caseView.status), "status") : null));
			const headerSubParts = [workerTarget ? t("panel.role.worker") : superagentRoleText(t, state)];
			if (caseView && caseView.id) headerSubParts.push(caseView.id);
			if (caseRequest && caseRequest.id) headerSubParts.push(caseRequest.id);
			if (state && state.self && state.self.title && !isTarget) headerSubParts.push(state.self.title);
			headerSubParts.push(t("panel.autoRefresh"));

			const body = [];
			if (error) body.push(notice(error, "error", "error"));
			if (state === null) {
				if (!error) body.push(h("div", { key: "loading", className: "sa-body" }, h("p", { className: "sa-empty", role: "status" }, t("panel.loading"))));
			} else if (isTarget) {
				if (caseView) body.push(renderCase(t, state, caseView, sessionId, busy, false, "", "", handlers));
				else body.push(h("div", { key: "no-access", className: "sa-body" }, h("p", { className: "sa-empty" }, t("panel.noAccess"))));
			} else if (isSuperagent) {
				if (caseRequest) {
					body.push(renderCaseRequest(t, state, caseRequest, p.caseRequestAnnotation || "", busy, handlers));
				} else if (showForm) body.push(renderForm(t, state, form, busy, handlers, Boolean(caseView)));
				else if (caseView) body.push(renderCase(t, state, caseView, sessionId, busy, p.revokeConfirm === true, p.feedback || "", p.addPick || "", handlers));
				else body.push(renderForm(t, state, form, busy, handlers, false));
			} else {
				body.push(h("div", { key: "no-access", className: "sa-body" }, h("p", { className: "sa-empty" }, t("panel.noAccess"))));
			}

			return h("div", {
				className: "sa-scrim",
				"data-sa-overlay": "",
				onMouseDown: (event) => {
					if (event && event.target === event.currentTarget && typeof handlers.onClose === "function") handlers.onClose();
				},
			},
			h("div", {
				className: "sa-card",
				role: "dialog",
				"aria-modal": "true",
				"aria-labelledby": "sa-panel-title",
				"aria-busy": busy ? "true" : "false",
			},
			h("div", { key: "head", className: "sa-head" },
				h("div", { className: "sa-headMain" },
					h("div", { className: "sa-titleRow" },
						h("h2", { id: "sa-panel-title", className: "sa-title" }, t(caseRequest ? "caseRequest.title" : "panel.title")),
						statusPill,
						workerTarget ? h("span", { className: "sa-inline", "data-sa-worker-badge": "" }, pill(t("panel.role.worker"), "brand", "worker")) : null,
						busy ? pill(t("common.working"), "brand", "busy") : null),
					h("p", { className: "sa-sub" }, headerSubParts.filter(Boolean).join(" · "))),
				h("div", { className: "sa-headActions" },
					h("button", {
						type: "button",
						className: "sa-close",
						"data-sa-close": "",
						"aria-label": t("common.close"),
						title: t("common.close"),
						onClick: handlers.onClose,
					}, "×"))),
			...body));
		}

		// ── live components: state fetch, 4s polling, actions ───────────
		function makeDock(ctx, fallbackT) {
			return function SuperagentDock(props) {
				const t = props && typeof props.t === "function" ? props.t : fallbackT;
				const sessionId = props && props.sessionId ? String(props.sessionId) : "";
				const panel = react.useSyncExternalStore(subscribePanel, getPanelState, getPanelState);
				const [info, setInfo] = react.useState(null);

				// Refresh when the session changes, when an overlay action bumps the
				// epoch, and on a slow poll so a target session can discover that it
				// was added in another window. No timer survives unmount.
				react.useEffect(() => {
					if (!sessionId) { setInfo(null); return undefined; }
					let alive = true;
					let inFlight = false;
					const load = async () => {
						if (inFlight) return;
						const remote = remoteOf(ctx);
						if (!remote) { if (alive) setInfo(null); return; }
						inFlight = true;
						try {
							const outcome = unwrap(await remote.state({ sessionId }));
							if (!alive) return;
							setInfo(outcome && outcome.ok === true ? outcome : null);
						} catch {
							if (alive) setInfo(null);
						} finally {
							inFlight = false;
						}
					};
					void load();
					const timer = setInterval(() => { void load(); }, DOCK_POLL_MS);
					return () => { alive = false; clearInterval(timer); };
				}, [ctx, sessionId, panel.epoch]);

				// Leaving the session (or unmounting the dock) closes a panel opened
				// for that session. A panel opened for another session is untouched.
				react.useEffect(() => () => {
					const current = getPanelState();
					if (current.open && current.sessionId === sessionId) closePanel();
				}, [sessionId]);

				// Ignore a reply that belongs to the previously selected session while
				// the new session's first state request is still in flight.
				const currentInfo = info && info.self && info.self.sessionId === sessionId ? info : null;

				// SA proposes a Case from inside its session: pop the approval panel
				// as soon as the pending request is observed, even if the user has not
				// opened the Superagent dock. One pop per request id; closing the panel
				// does not reopen it, but the dock stays attention-marked.
				react.useEffect(() => {
					if (!sessionId || !currentInfo || !currentInfo.caseRequest || typeof currentInfo.caseRequest !== "object") return;
					const requestId = typeof currentInfo.caseRequest.id === "string" ? currentInfo.caseRequest.id : "";
					if (requestId === "" || autoOpenedCaseRequests.has(requestId)) return;
					const current = getPanelState();
					if (current.open) {
						if (current.sessionId === sessionId) autoOpenedCaseRequests.add(requestId);
						return;
					}
					autoOpenedCaseRequests.add(requestId);
					openPanel(sessionId);
				}, [sessionId, currentInfo]);

				if (!sessionId || !currentInfo || !visibleForState(currentInfo)) return null;
				const active = panel.open && panel.sessionId === sessionId;
				return h(DockView, {
					state: currentInfo,
					t,
					active,
					onOpen: () => { openPanel(sessionId); },
				});
			};
		}

		function makeOverlay(ctx, fallbackT) {
			return function SuperagentOverlay(props) {
				const t = props && typeof props.t === "function" ? props.t : fallbackT;
				const panel = react.useSyncExternalStore(subscribePanel, getPanelState, getPanelState);
				const sessionId = panel.sessionId || (props && props.sessionId ? String(props.sessionId) : "");
				const open = panel.open === true && sessionId !== "";

				const [state, setState] = react.useState(null);
				const [form, setForm] = react.useState(EMPTY_FORM);
				const [busy, setBusy] = react.useState(false);
				const [revokeConfirm, setRevokeConfirm] = react.useState(false);
				const [showNewForm, setShowNewForm] = react.useState(false);
				const [actionError, setActionError] = react.useState("");
				const [loadError, setLoadError] = react.useState("");
				const [feedback, setFeedback] = react.useState("");
				const [addPick, setAddPick] = react.useState("");
				const [requestAnnotation, setRequestAnnotation] = react.useState("");

				const busyRef = react.useRef(false);
				const tRef = react.useRef(t);
				tRef.current = t;
				const refreshRef = react.useRef(null);

				// Load state immediately, then poll every 4s while the panel is open.
				// Closing or switching sessions clears the interval and ignores late replies.
				react.useEffect(() => {
					refreshRef.current = null;
					if (!open) return undefined;
					let alive = true;
					let inFlight = false;
					setState(null);
					setForm(EMPTY_FORM);
					setBusy(false);
					busyRef.current = false;
					setRevokeConfirm(false);
					setShowNewForm(false);
					setActionError("");
					setLoadError("");
					setFeedback("");
					setAddPick("");
					setRequestAnnotation("");

					const load = async (silent) => {
						if (inFlight) return;
						if (silent && busyRef.current) return;
						const remote = remoteOf(ctx);
						if (!remote) {
							if (alive) setLoadError(localize(tRef.current, "error.unavailable"));
							return;
						}
						inFlight = true;
						try {
							const outcome = unwrap(await remote.state({ sessionId }));
							if (!alive) return;
							if (outcome && outcome.ok === true) {
								setState(outcome);
								setLoadError("");
							} else {
								setLoadError(errorText(tRef.current, outcome));
							}
						} catch (reason) {
							if (alive) {
								setLoadError(localize(tRef.current, "error.LOAD_EXCEPTION", {
									detail: String(reason && reason.message !== undefined ? reason.message : reason),
								}));
							}
						} finally {
							inFlight = false;
						}
					};

					refreshRef.current = () => { void load(true); };
					void load(false);
					const timer = setInterval(() => { void load(true); }, POLL_MS);
					return () => {
						alive = false;
						refreshRef.current = null;
						clearInterval(timer);
					};
				}, [ctx, open, sessionId]);

				// A terminal case may be followed by a new one in the same
				// Superagent session. Reset the "new delegation" form whenever
				// the open session or the current case identity changes.
				const caseId = state && state.case && state.case.id ? String(state.case.id) : "";
				const caseRequestId = state && state.caseRequest && typeof state.caseRequest === "object" && typeof state.caseRequest.id === "string" ? state.caseRequest.id : "";
				const pendingKey = state && state.case
					? `${state.case.status || ""}:${state.case.pending && state.case.pending.kind ? state.case.pending.kind : ""}:${state.case.pending && state.case.pending.hash ? state.case.pending.hash : ""}`
					: "";
				react.useEffect(() => {
					setShowNewForm(false);
					setRevokeConfirm(false);
					setActionError("");
					setFeedback("");
					setAddPick("");
					setRequestAnnotation("");
				}, [open, sessionId, caseId, pendingKey, caseRequestId]);

				// A target's participation ends with the case: close a read-only
				// overlay that is still open when the Host stops returning a role.
				react.useEffect(() => {
					if (!open || !state) return;
					const currentRole = roleOf(state);
					if (currentRole === null || (currentRole === "target" && !state.case)) closePanel();
				}, [open, state]);

				// Prune selections that disappeared from the candidate list after a poll.
				react.useEffect(() => {
					if (!state || !Array.isArray(state.candidates)) return;
					const allowed = new Set(selectableCandidates(state.candidates).map((candidate) => candidate.sessionId));
					setForm((previous) => {
						const nextSelected = (Array.isArray(previous.selected) ? previous.selected : []).filter((id) => allowed.has(id));
						if (nextSelected.length === previous.selected.length) return previous;
						return { ...previous, selected: nextSelected };
					});
				}, [state]);

				// Escape closes the panel; the listener exists only while it is open.
				react.useEffect(() => {
					if (!open) return undefined;
					const onKeyDown = (event) => {
						if (!event || event.key !== "Escape" || event.isComposing === true) return;
						if (typeof event.stopPropagation === "function") event.stopPropagation();
						closePanel();
					};
					window.addEventListener("keydown", onKeyDown, true);
					return () => { window.removeEventListener("keydown", onKeyDown, true); };
				}, [open]);

				if (!open) return null;

				const role = roleOf(state);
				const caseView = state && state.case ? state.case : null;
				const clearActionError = () => { setActionError(""); };

				const onFormChange = (patch) => {
					setForm((previous) => ({ ...previous, ...(patch || {}) }));
					clearActionError();
				};
				const onToggleTarget = (id) => {
					setForm((previous) => {
						const selected = Array.isArray(previous.selected) ? previous.selected : [];
						const has = selected.includes(id);
						if (!has && selected.length >= MAX_TARGETS) return previous;
						return { ...previous, selected: has ? selected.filter((entry) => entry !== id) : [...selected, id] };
					});
					clearActionError();
				};

				const runAction = async (run, onSuccess) => {
					if (busyRef.current) return;
					busyRef.current = true;
					setBusy(true);
					clearActionError();
					try {
						const remote = remoteOf(ctx);
						if (!remote) {
							setActionError(localize(tRef.current, "error.unavailable"));
							return;
						}
						const outcome = unwrap(await run(remote));
						if (!outcome || outcome.ok !== true) {
							setActionError(errorText(tRef.current, outcome));
							return;
						}
						setLoadError("");
						onSuccess(outcome);
						touchPanel();
						touchMarks();
					} catch (reason) {
						setActionError(localize(tRef.current, "error.ACTION_EXCEPTION", {
							detail: String(reason && reason.message !== undefined ? reason.message : reason),
						}));
					} finally {
						busyRef.current = false;
						setBusy(false);
					}
				};

				const applyCaseOutcome = (outcome) => {
					if (outcome && outcome.case) {
						setState((previous) => previous ? { ...previous, case: outcome.case } : previous);
					} else if (refreshRef.current) {
						// Host actions return the updated Case; if a future contract
						// omits it, refresh after runAction's finally clears busyRef.
						void Promise.resolve().then(() => { if (refreshRef.current) refreshRef.current(); });
					}
				};

				const onCreate = () => {
					if (!state || role !== "superagent") return;
					if (caseView && terminalNoticeKey(caseView.status) === "") return;
					const allowed = new Set(selectableCandidates(state.candidates).map((candidate) => candidate.sessionId));
					const targetSessionIds = [...new Set(Array.isArray(form.selected) ? form.selected : [])].filter((id) => allowed.has(id));
					const allowCreateSessions = form.allowCreate !== false;
					const workerPermission = normalizePermission(form.workerPermission);
					const workerWorkspaceId = allowCreateSessions ? pickWorkerWorkspace(state, form.workerWorkspaceId) : "";
					const acceptanceCriteria = acceptanceLines(form.acceptance);
					const checkForm = { ...form, selected: targetSessionIds, allowCreate: allowCreateSessions, workerPermission };
					const invalid = validateCaseForm(checkForm);
					if (invalid) {
						setActionError(localize(tRef.current, invalid, { max: MAX_TARGETS }));
						return;
					}
					if (allowCreateSessions && workerWorkspaceId === "") {
						const key = workspaceList(state).length === 0 ? "form.workerWorkspaceEmpty" : "form.validation.workerWorkspace";
						setActionError(localize(tRef.current, key));
						return;
					}
					void runAction(
						(remote) => remote.createCase({
							superagentSessionId: sessionId,
							targetSessionIds,
							objective: form.objective.trim(),
							constraints: typeof form.constraints === "string" ? form.constraints.trim() : "",
							acceptanceCriteria,
							allowCreateSessions,
							workerPermission,
							workerWorkspaceId,
						}),
						(outcome) => {
							setForm(EMPTY_FORM);
							setRevokeConfirm(false);
							setShowNewForm(false);
							setFeedback("");
							setAddPick("");
							applyCaseOutcome(outcome);
						},
					);
				};

				const onApprove = () => {
					const pending = pendingOf(caseView);
					if (!pending || role !== "superagent") return;
					const caseId = caseView.id;
					const hash = pending.hash;
					void runAction(
						(remote) => remote.approveAgreement({ caseId, hash }),
						(outcome) => { setRevokeConfirm(false); applyCaseOutcome(outcome); },
					);
				};

				const onReject = () => {
					const pending = pendingOf(caseView);
					if (!pending || role !== "superagent") return;
					const caseId = caseView.id;
					const hash = pending.hash;
					void runAction(
						(remote) => remote.rejectAgreement({ caseId, hash }),
						(outcome) => { setRevokeConfirm(false); applyCaseOutcome(outcome); },
					);
				};

				const onRevokeConfirm = () => {
					if (!caseView || role !== "superagent") return;
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.revokeCase({ caseId }),
						(outcome) => { setRevokeConfirm(false); applyCaseOutcome(outcome); },
					);
				};

				const onAcceptDelivery = () => {
					const pending = pendingAny(caseView);
					if (!pending || pending.kind !== "delivery" || role !== "superagent") return;
					const hash = typeof pending.hash === "string" ? pending.hash : "";
					if (hash === "") return;
					const caseId = caseView.id;
					const text = feedback.trim();
					void runAction(
						(remote) => remote.approveAgreement({ caseId, hash, ...(text !== "" ? { feedback: text } : {}) }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onRequestChanges = () => {
					const pending = pendingAny(caseView);
					if (!pending || pending.kind !== "delivery" || role !== "superagent") return;
					const hash = typeof pending.hash === "string" ? pending.hash : "";
					if (hash === "") return;
					const text = feedback.trim();
					if (text === "") {
						setActionError(localize(tRef.current, "case.delivery.feedbackRequired"));
						return;
					}
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.requestChanges({ caseId, hash, feedback: text }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onRejectDelivery = () => {
					const pending = pendingAny(caseView);
					if (!pending || pending.kind !== "delivery" || role !== "superagent") return;
					const hash = typeof pending.hash === "string" ? pending.hash : "";
					if (hash === "") return;
					const text = feedback.trim();
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.rejectAgreement({ caseId, hash, ...(text !== "" ? { feedback: text } : {}) }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onResume = () => {
					if (!caseView || role !== "superagent" || !canRevokeCase(state, caseView)) return;
					const caseId = caseView.id;
					const answer = feedback.trim();
					void runAction(
						(remote) => remote.resumeCase({ caseId, ...(answer !== "" ? { answer } : {}) }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onPause = () => {
					if (!caseView || role !== "superagent") return;
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.pauseCase({ caseId }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onUpgrade = () => {
					if (!caseView || role !== "superagent") return;
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.upgradeCase({ caseId }),
						(outcome) => { setRevokeConfirm(false); setFeedback(""); applyCaseOutcome(outcome); },
					);
				};

				const onAddPickChange = (value) => {
					setAddPick(typeof value === "string" ? value : "");
					clearActionError();
				};

				const onAddTarget = () => {
					if (!caseView || role !== "superagent") return;
					const candidates = selectableCandidates(state && state.candidates);
					if (!candidates.some((candidate) => candidate.sessionId === addPick)) return;
					const caseId = caseView.id;
					const targetSessionIds = [addPick];
					void runAction(
						(remote) => remote.addTargets({ caseId, targetSessionIds }),
						(outcome) => { setAddPick(""); applyCaseOutcome(outcome); },
					);
				};

				const onRemoveTarget = (targetSessionId) => {
					if (!caseView || role !== "superagent") return;
					const sessionIdToRemove = typeof targetSessionId === "string" && targetSessionId !== "" ? targetSessionId : "";
					if (sessionIdToRemove === "") return;
					const caseId = caseView.id;
					void runAction(
						(remote) => remote.removeParticipant({ caseId, sessionId: sessionIdToRemove }),
						(outcome) => { setAddPick((previous) => previous === sessionIdToRemove ? "" : previous); applyCaseOutcome(outcome); },
					);
				};

				const onCaseRequestDecision = (decision) => {
					const request = state && state.caseRequest && typeof state.caseRequest === "object" ? state.caseRequest : null;
					if (!request || role !== "superagent" || typeof request.id !== "string" || request.id === "") return;
					const annotation = requestAnnotation.trim();
					if (decision === "annotate" && annotation === "") {
						setActionError(localize(tRef.current, "caseRequest.annotationRequired"));
						return;
					}
					void runAction(
						(remote) => remote.decideCaseRequest({
							requestId: request.id,
							decision,
							...(annotation === "" ? {} : { annotation }),
						}),
						() => {
							setRequestAnnotation("");
							closePanel();
						},
					);
				};

				const error = actionError || loadError;
				return h(SuperagentPanelView, {
					state,
					sessionId,
					t,
					form,
					feedback,
					addPick,
					caseRequestAnnotation: requestAnnotation,
					error,
					busy,
					revokeConfirm,
					showNewForm,
					handlers: {
						onClose: closePanel,
						onFormChange,
						onToggleTarget,
						onCreate,
						onApprove,
						onReject,
						onAcceptDelivery,
						onRequestChanges,
						onRejectDelivery,
						onResume,
						onPause,
						onUpgrade,
						onAddPickChange,
						onAddTarget,
						onRemoveTarget,
						onCaseRequestApprove: () => { onCaseRequestDecision("approve"); },
						onCaseRequestAnnotate: () => { onCaseRequestDecision("annotate"); },
						onCaseRequestReject: () => { onCaseRequestDecision("reject"); },
						onCaseRequestAnnotationChange: (value) => {
							setRequestAnnotation(typeof value === "string" ? value : "");
							clearActionError();
						},
						onFeedbackChange: (value) => { setFeedback(typeof value === "string" ? value : ""); clearActionError(); },
						onRevokeRequest: () => { setRevokeConfirm(true); clearActionError(); },
						onRevokeConfirm,
						onRevokeCancel: () => { setRevokeConfirm(false); clearActionError(); },
						onNewCase: () => {
							setForm(EMPTY_FORM);
							setRevokeConfirm(false);
							setActionError("");
							setFeedback("");
							setAddPick("");
							setShowNewForm(true);
						},
						onCancelNewCase: () => {
							setForm(EMPTY_FORM);
							setActionError("");
							setFeedback("");
							setAddPick("");
							setShowNewForm(false);
						},
					},
				});
			};
		}

		// ── activation ──────────────────────────────────────────────────
		const inject = ["slots", "locale", "remote"];
		let activation = null;

		async function applyInner(ctx) {
			marksCtx = ctx;
			const remote = ctx.get("remote");
			if (remote !== undefined && typeof remote.$mount === "function") {
				try {
					const disposeMount = await remote.$mount(contribution);
					if (typeof disposeMount === "function" && typeof ctx.effect === "function") {
						ctx.effect(() => disposeMount, "superagent: remote mount");
					}
				} catch (error) {
					// A second mount in the same process is rejected by the registry.
					// Keep the client UI loadable; components hide themselves when the
					// namespace is unavailable.
					if (typeof console !== "undefined" && typeof console.warn === "function") {
						console.warn("[superagent] remote contribution mount failed:", String(error && error.message ? error.message : error));
					}
				}
			}

			injectStyles();

			const locale = ctx.get("locale") ?? ctx.locale;
			let boundT = (key) => key;
			if (locale !== undefined && typeof locale.register === "function") {
				const disposeLocale = locale.register(NS, { zh, en });
				if (typeof disposeLocale === "function" && typeof ctx.effect === "function") {
					ctx.effect(() => disposeLocale, "superagent: dictionaries");
				}
				if (typeof locale.bind === "function") boundT = locale.bind(NS);
			}

			const slots = ctx.get("slots");
			if (slots === undefined || typeof slots.inject !== "function" || typeof slots.register !== "function") return;
			slots.inject(SLOT_DOCK, () => slots.register(
				{ name: SLOT_DOCK, id: DOCK_ID, order: 20, locale: NS },
				makeDock(ctx, boundT)));
			slots.inject(SLOT_OVERLAY, () => slots.register(
				{ name: SLOT_OVERLAY, id: OVERLAY_ID, order: 80, locale: NS },
				makeOverlay(ctx, boundT)));
			slots.inject(SLOT_ROW_LEADING, () => slots.register(
				{ name: SLOT_ROW_LEADING, id: ROW_LEADING_ID, order: 30, locale: NS },
				makeSessionLeading(boundT)));
			slots.inject(SLOT_ROW_TRAILING, () => slots.register(
				{ name: SLOT_ROW_TRAILING, id: ROW_TAG_ID, order: 30, locale: NS },
				makeSessionTag(boundT)));
			slots.inject(SLOT_ROW_HOVER, () => slots.register(
				{ name: SLOT_ROW_HOVER, id: ROW_HOVER_ID, order: 30, locale: NS },
				makeSessionHover(boundT)));
		}

		/** Never hide an activation error from the Web boot log. */
		async function apply(ctx) {
			if (activation !== null) return activation;
			activation = (async () => {
				try {
					await applyInner(ctx);
				} catch (error) {
					const detail = error && typeof error === "object" && typeof error.stack === "string"
						? error.stack
						: String(error);
					console.error("[superagent] client activation failed:", detail);
					throw error;
				}
			})();
			activation = activation.catch((error) => { activation = null; throw error; });
			return activation;
		}

		exports.apply = apply;
		exports.inject = inject;
		// Test seam only: pure helpers and view models kept off the DSH surface.
		exports._internal = {
			PACKAGE,
			NS,
			SLOT_DOCK,
			SLOT_OVERLAY,
			SLOT_ROW_LEADING,
			SLOT_ROW_TRAILING,
			SLOT_ROW_HOVER,
			DOCK_ID,
			OVERLAY_ID,
			ROW_LEADING_ID,
			ROW_TAG_ID,
			ROW_HOVER_ID,
			MAX_TARGETS,
			POLL_MS,
			DOCK_POLL_MS,
			MARKS_POLL_MS,
			ALL_WORKSPACES,
			EMPTY_FORM,
			zh,
			en,
			contribution,
			CSS,
			unwrap,
			localize,
			label,
			statusLabel,
			statusTone,
			pendingLabel,
			responseLabel,
			actorLabel,
			proposalLabel,
			proposalTone,
			decisionLabel,
			formatTime,
			shortHash,
			errorText,
			roleOf,
			visibleForState,
			selectableCandidates,
			workspaceKey,
			workspaceLabel,
			workspaceOptions,
			filterCandidates,
			validateCaseForm,
			normalizeBudget,
			normalizeUsage,
			responseEntries,
			terminalNoticeKey,
			pendingOf,
			canRevokeCase,
			openPanel,
			closePanel,
			touchPanel,
			getPanelState,
			subscribePanel,
			DockView,
			SuperagentPanelView,
			renderCaseRequest,
			autoOpenedCaseRequests,
			markPresentation,
			SessionLeadingMark,
			SessionTagMark,
			SessionHoverMark,
			makeSessionLeading,
			makeSessionTag,
			makeSessionHover,
		};
		return module.exports;
	},
});

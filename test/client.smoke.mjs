/**
 * Offline smoke for lib/client.js.
 *
 * It does not start DSH or a browser. It loads the browser bundle through a
 * fake ModuleLoader, applies it to fake slots/locale/remote services, renders
 * the pure view functions with a tiny createElement implementation, and then
 * runs the real registered dock/overlay components through a tiny hook runtime
 * with fake timers and a mock Remote. The real page E2E lives with the e2e
 * owner; this file guards the bundle shape, contribution count, dictionaries,
 * read-only gating, static views, and the create/approve/reject/revoke/
 * terminal-new-delegation handlers.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.resolve(here, "..", "lib", "client.js");
const source = fs.readFileSync(clientPath, "utf8");

// ── static bundle invariants ───────────────────────────────────────────────
assert.ok(source.includes("window.__ModuleLoader__.load({"), "bundle must register via window.__ModuleLoader__.load");
assert.ok(source.includes('id: "dsh-superagent-coordinator"'), "module id must match the package");
assert.ok(source.includes('require("react")'), "bundle must use React");
assert.ok(!source.includes("@deepseek-ai/dsh-client"), "must not import DSH client packages");
assert.ok(!source.includes("ui-primitives"), "must not import ui-primitives");
assert.ok(!source.includes("document.body"), "must not write document.body");
assert.ok(!source.includes("dangerouslySetInnerHTML"), "must not inject raw HTML");
assert.ok(source.includes("--dsw-alias-"), "styles must use DSH theme tokens");

// ── fake browser / loader ──────────────────────────────────────────────────
const styles = [];
const windowListeners = new Map();
globalThis.window = {
	__ModuleLoader__: {
		loaded: null,
		load(definition) { this.loaded = definition; },
	},
	addEventListener(type, fn) {
		const list = windowListeners.get(type) || [];
		list.push(fn);
		windowListeners.set(type, list);
	},
	removeEventListener(type, fn) {
		const list = windowListeners.get(type) || [];
		windowListeners.set(type, list.filter((entry) => entry !== fn));
	},
};
globalThis.document = {
	querySelector(selector) {
		return styles.find((tag) => selector.includes(tag.dataset.pluginCss)) || null;
	},
	createElement(tagName) {
		return { tagName, dataset: {}, textContent: "" };
	},
	head: {
		appendChild(tag) { styles.push(tag); },
	},
};

const fakeReact = {
	Fragment: Symbol.for("react.fragment"),
	createElement(type, props, ...children) {
		return { type, props: props || {}, children: children.flat(Infinity) };
	},
};
const requireCalls = [];
function fakeRequire(id) {
	requireCalls.push(id);
	if (id === "react") return fakeReact;
	throw new Error(`unexpected require: ${id}`);
}

await import(`${pathToFileURL(clientPath).href}?smoke=${Date.now()}`);
const definition = globalThis.window.__ModuleLoader__.loaded;
assert.ok(definition, "loader must receive the module definition");
assert.equal(definition.id, "dsh-superagent-coordinator");
assert.equal(typeof definition.factory, "function");
const client = definition.factory(fakeRequire);
assert.deepEqual(requireCalls, ["react"], "the browser bundle must require only React");
assert.equal(typeof client.apply, "function");
assert.deepEqual(client.inject, ["slots", "locale", "remote"]);
assert.ok(client._internal, "test seam should be present");

const internal = client._internal;

// ── fake DSH runtime ───────────────────────────────────────────────────────
const mountCalls = [];
const registeredSlots = [];
const localeRegs = [];
const effects = [];
const remoteMethods = {
	state: async () => ({ ok: true, self: {}, role: null, case: null, candidates: [] }),
	marks: async () => ({ ok: true, sessions: {} }),
	createCase: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	approveAgreement: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	rejectAgreement: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	revokeCase: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	requestChanges: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	pauseCase: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	resumeCase: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	addTargets: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	removeParticipant: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	upgradeCase: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
	createWorker: async () => ({ ok: false, error: "INTERNAL", message: "not called" }),
};
const remoteService = {
	...remoteMethods,
	$mount(contribution) {
		mountCalls.push(contribution);
		return () => {};
	},
};
const slots = {
	inject(_slot, callback) { return callback(); },
	register(definitionValue, component) {
		registeredSlots.push({ definition: definitionValue, component });
		return () => {};
	},
};
const locale = {
	register(namespace, dictionaries) {
		localeRegs.push({ namespace, dictionaries });
		return () => {};
	},
	bind(namespace) {
		const entry = localeRegs.find((item) => item.namespace === namespace);
		return (key) => entry && entry.dictionaries && entry.dictionaries.zh && entry.dictionaries.zh[key] !== undefined
			? entry.dictionaries.zh[key]
			: key;
	},
};
const ctx = {
	get(name) {
		if (name === "remote") return remoteService;
		if (name === "remote.superagent") return remoteService;
		if (name === "slots") return slots;
		if (name === "locale") return locale;
		return undefined;
	},
	effect(fn, label) {
		const disposer = fn();
		if (typeof disposer === "function") effects.push({ label, disposer });
		return () => {};
	},
};

await client.apply(ctx);
await client.apply(ctx);

// ── Remote contribution: exactly one mount, strict passthrough codecs ─────
assert.equal(mountCalls.length, 1, "Remote contribution must be mounted once even if apply is called twice");
assert.equal(registeredSlots.length, 5, "dock, overlay, leading, trailing and hover slot entries should be registered");
assert.equal(localeRegs.length, 1, "one dictionary registration");
assert.equal(styles.length, 1, "one style tag");
assert.equal(styles[0].dataset.plugin, "dsh-superagent-coordinator");
assert.equal(styles[0].dataset.pluginCss, "dsh-superagent-coordinator");
assert.ok(styles[0].textContent.includes(".sa-dockButton"));
assert.ok(styles[0].textContent.includes("--dsw-alias-bg-overlay"));
assert.ok(effects.length >= 2, "remote mount and locale disposers should be registered");

const contribution = mountCalls[0];
assert.equal(contribution.package, "dsh-superagent-coordinator");
assert.equal(contribution.descriptors.length, 14);
const methods = contribution.descriptors.map((descriptor) => descriptor.method).sort();
assert.deepEqual(methods, ["addTargets", "approveAgreement", "createCase", "createWorker", "decideCaseRequest", "marks", "pauseCase", "rejectAgreement", "removeParticipant", "requestChanges", "resumeCase", "revokeCase", "state", "upgradeCase"]);
const ids = new Set(contribution.descriptors.map((descriptor) => descriptor.id));
assert.equal(ids.size, 14, "descriptor ids must be unique");
for (const descriptor of contribution.descriptors) {
	assert.equal(descriptor.service, "superagent");
	assert.equal(descriptor.namespace, "superagent");
	assert.equal(descriptor.invocation.kind, "direct");
	assert.equal(descriptor.parameters.length, 1);
	assert.equal(descriptor.parameters[0].name, "request");
	assert.equal(descriptor.parameters[0].wire, "request");
	assert.equal(descriptor.parameters[0].codec.mode, "strict");
	const requestSchema = descriptor.parameters[0].codec.create();
	assert.equal(requestSchema.parse({ probe: 1 }).probe, 1);
	assert.deepEqual(requestSchema.safeParse({ probe: 2 }), { success: true, data: { probe: 2 } });
	assert.equal(descriptor.result.mode, "strict");
	const resultSchema = descriptor.result.create();
	assert.equal(resultSchema.parse("ok"), "ok");
	assert.equal(descriptor.result.typeSymbol.startsWith("dsh-superagent-coordinator/types#"), true);
}

// ── slot registration ──────────────────────────────────────────────────────
const dockRegistration = registeredSlots.find((entry) => entry.definition.name === "conversation.composer.dock");
const overlayRegistration = registeredSlots.find((entry) => entry.definition.name === "shell.overlay");
const leadingRegistration = registeredSlots.find((entry) => entry.definition.name === "sidebar.session.row.leading");
const tagRegistration = registeredSlots.find((entry) => entry.definition.name === "sidebar.session.row.trailing");
const hoverRegistration = registeredSlots.find((entry) => entry.definition.name === "sidebar.session.row.hover");
assert.ok(dockRegistration, "dock slot must be registered");
assert.ok(overlayRegistration, "overlay slot must be registered");
assert.ok(leadingRegistration, "sidebar session leading slot must be registered");
assert.ok(tagRegistration, "sidebar session tag slot must be registered");
assert.ok(hoverRegistration, "sidebar session hover slot must be registered");
assert.equal(dockRegistration.definition.id, "superagent.dock");
assert.equal(dockRegistration.definition.order, 20);
assert.equal(dockRegistration.definition.locale, "superagent");
assert.equal(typeof dockRegistration.component, "function");
assert.equal(overlayRegistration.definition.id, "superagent.panel");
assert.equal(overlayRegistration.definition.order, 80);
assert.equal(overlayRegistration.definition.locale, "superagent");
assert.equal(typeof overlayRegistration.component, "function");
assert.equal(leadingRegistration.definition.id, "superagent.session-leading");
assert.equal(leadingRegistration.definition.order, 30);
assert.equal(leadingRegistration.definition.locale, "superagent");
assert.equal(typeof leadingRegistration.component, "function");
assert.equal(tagRegistration.definition.id, "superagent.session-tag");
assert.equal(tagRegistration.definition.order, 30);
assert.equal(tagRegistration.definition.locale, "superagent");
assert.equal(typeof tagRegistration.component, "function");
assert.equal(hoverRegistration.definition.id, "superagent.session-hover");
assert.equal(hoverRegistration.definition.order, 30);
assert.equal(hoverRegistration.definition.locale, "superagent");
assert.equal(typeof hoverRegistration.component, "function");
assert.ok(source.includes("sidebar.session.row.trailing"), "sidebar tag uses the workspace ambient trailing slot");
assert.ok(source.includes("sidebar.session.row.leading"), "sidebar leading mark uses the idle leading cell");
assert.ok(source.includes("sidebar.session.row.hover"), "hover card identity uses the row hover seat");
assert.ok(source.includes(':has([data-sa-superagent-tag][data-sa-live="true"])'), "row flow is scoped to live rows containing our own tag");
assert.ok(source.includes("@keyframes sa-row-flow") && source.includes("@keyframes sa-tag-flow"), "active flow keyframes exist");
assert.ok(source.includes("prefers-reduced-motion"), "active flow respects reduced motion");
const cssText = styles[0].textContent;
assert.ok(cssText.includes(".sa-leadMark"), "leading mark styles exist");
assert.ok(cssText.includes(".sa-hoverMark"), "hover identity styles exist");
assert.ok(cssText.includes(".sa-tabTag{") && cssText.includes("width:18px"), "trailing mark is a compact 18px star");
assert.ok(cssText.includes('[data-sa-live="true"]{opacity:1'), "live tag is bright");
assert.ok(/\.sa-tabTag\{[^}]*opacity:\.55[^}]*filter:saturate\(\.28\) brightness\(\.86\)/.test(cssText), "idle/terminal tag is dimmed");
assert.ok(/\[role="treeitem"\]\[data-row-key\^="session:"\]\[aria-selected="true"\]:has\(\[data-sa-superagent-tag\]\)\{outline:/.test(cssText), "selected row gets a static outline");
assert.ok(!/aria-selected="true"\][^{]*\{[^}]*animation:/.test(cssText), "selected rows must not animate");
assert.ok(/@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?:has\(\[data-sa-superagent-tag\]\)\{animation:none !important\}/.test(cssText), "reduced motion disables row animation");
assert.ok(/@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.sa-tabTag,\.sa-tabTag::after,\.sa-leadMark\{animation:none !important/.test(cssText), "reduced motion disables mark animation");

// ── dictionaries ───────────────────────────────────────────────────────────
assert.equal(localeRegs.length, 1);
assert.equal(localeRegs[0].namespace, "superagent");
const { zh, en } = localeRegs[0].dictionaries;
const zhKeys = Object.keys(zh).sort();
const enKeys = Object.keys(en).sort();
assert.deepEqual(enKeys, zhKeys, "zh and en dictionaries must expose the same keys");
for (const key of zhKeys) {
	assert.equal(typeof zh[key], "string", `zh ${key} must be a string`);
	assert.equal(typeof en[key], "string", `en ${key} must be a string`);
	assert.ok(zh[key].length > 0, `zh ${key} must not be empty`);
	assert.ok(en[key].length > 0, `en ${key} must not be empty`);
}
for (const required of [
	"panel.title", "form.title", "form.create", "form.back", "case.pending.approve", "case.pending.reject",
	"case.newCase", "case.revoke", "case.audit", "status.awaiting_user", "error.HASH_MISMATCH", "dock.superagent",
	"dock.target", "case.pending.targetNote", "tab.identity", "tab.tooltip", "tab.state.idle", "tab.state.archived",
	"tab.state.working", "tab.state.review", "tab.state.action", "tab.state.confirm", "tab.state.paused", "tab.state.accepted",
	"status.paused", "status.accepted", "pending.delivery", "pending.escalation", "pending.input_required", "pending.stalled", "pending.interrupted",
	"form.acceptanceLabel", "form.allowCreate", "form.workerSection", "form.workerWorkspaceLabel", "form.workerPermissionLabel",
	"form.permission.workspaceWrite", "form.permission.dangerFull", "form.dangerWarning", "form.validation.targetsOrCreate",
	"form.validation.acceptanceMax", "form.validation.acceptanceLong", "form.validation.workerWorkspace",
	"case.participants", "case.group.user", "case.group.sa", "case.role.worker", "case.role.target",
	"case.permission.workspaceWrite", "case.permission.dangerFull", "case.removeTarget", "case.addTitle", "case.addButton",
	"case.pause", "case.resume", "case.paused.title", "case.paused.reason", "case.pausedReason.user", "case.pausedReason.goal_pause",
	"case.pending.deliveryTitle", "case.pending.actionTitle", "case.pending.answerLabel", "case.pending.continue",
	"case.pending.goHandle", "case.pending.stalledReason", "case.pending.readonlyNote",
	"case.delivery.accept", "case.delivery.requestChanges", "case.delivery.reject", "case.delivery.feedbackRequired",
	"case.delivery.criteria", "case.delivery.artifacts", "case.delivery.unresolved", "case.delivery.selfAssessment",
	"case.delivery.status.met", "case.delivery.status.partial", "case.delivery.status.unmet",
	"case.legacy.upgrade", "case.legacy.upgradeNote", "case.terminal.accepted", "case.secretary.startHint",
]) {
	assert.ok(required in zh, `missing zh key ${required}`);
	assert.ok(required in en, `missing en key ${required}`);
}
const tzh = (key) => (zh[key] !== undefined ? zh[key] : key);
const ten = (key) => (en[key] !== undefined ? en[key] : key);

// ── pure helpers ───────────────────────────────────────────────────────────
const candidates = [
	{ sessionId: "a", title: "Alpha", workspace: "w1", cwd: "C:\\alpha", selectable: true, sameWorkspace: true, running: false, archived: false, blank: false },
	{ sessionId: "b", title: "Beta", workspace: "w2", cwd: "C:\\beta", selectable: true, sameWorkspace: false, running: true, archived: false, blank: false },
	{ sessionId: "c", title: "Gamma", workspace: "w1", cwd: "C:\\gamma", selectable: false, sameWorkspace: true, running: false, archived: true, blank: false },
	{ sessionId: "d", title: "Delta", workspace: "w1", cwd: "C:\\delta", selectable: true, sameWorkspace: true, running: false, archived: false, blank: true },
];
assert.deepEqual(internal.selectableCandidates(candidates).map((item) => item.sessionId), ["a", "b"]);
assert.deepEqual(internal.workspaceOptions(candidates), ["w1", "w2"]);
assert.deepEqual(internal.filterCandidates(candidates, "", internal.ALL_WORKSPACES).map((item) => item.sessionId), ["a", "b"]);
assert.deepEqual(internal.filterCandidates(candidates, "alp", internal.ALL_WORKSPACES).map((item) => item.sessionId), ["a"]);
assert.deepEqual(internal.filterCandidates(candidates, "", "w2").map((item) => item.sessionId), ["b"]);
assert.equal(internal.filterCandidates(candidates, "gamma", internal.ALL_WORKSPACES).length, 0);

assert.equal(internal.validateCaseForm({ selected: [], objective: "x" }), null, "0 targets is valid when SA may create work sessions");
assert.equal(internal.validateCaseForm({ selected: [], objective: "x", allowCreate: false }), "form.validation.targetsOrCreate");
assert.equal(internal.validateCaseForm({ selected: Array.from({ length: 17 }, (_, index) => `s${index}`), objective: "x" }), "form.validation.maxTargets");
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "  " }), "form.validation.objective");
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "x".repeat(32001) }), "form.validation.objectiveLong");
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "x", constraints: "y".repeat(100001) }), "form.validation.constraintsLong");
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "agenda" }), null);
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "agenda", acceptance: Array.from({ length: 25 }, (_, index) => `c${index}`).join("\n") }), "form.validation.acceptanceMax");
assert.equal(internal.validateCaseForm({ selected: ["a"], objective: "agenda", acceptance: `ok\n${"z".repeat(4001)}` }), "form.validation.acceptanceLong");
assert.equal(internal.validateCaseForm({ selected: [], objective: "agenda", allowCreate: false, acceptance: "one\ntwo" }), "form.validation.targetsOrCreate");

assert.equal(internal.visibleForState({ ok: true, self: { isSuperagent: true }, role: "superagent", case: null }), true);
assert.equal(internal.visibleForState({ ok: true, self: { isSuperagent: false }, role: "target", case: {} }), true);
assert.equal(internal.visibleForState({ ok: true, self: { isSuperagent: false }, role: null, case: null }), false);
assert.equal(internal.visibleForState({ ok: false, role: "target", self: { isSuperagent: false } }), false);
assert.equal(internal.roleOf({ role: "target", self: { isSuperagent: false } }), "target");
assert.equal(internal.roleOf({ self: { isSuperagent: true } }), "superagent");

assert.equal(internal.statusLabel(tzh, "awaiting_user"), "待确认");
assert.equal(internal.statusTone("confirmed"), "success");
assert.equal(internal.statusTone("revoked"), "error");
assert.equal(internal.pendingLabel(tzh, "no_consensus"), "无共识报告");
assert.equal(internal.responseLabel(tzh, "counter"), "反提案");
assert.equal(internal.actorLabel(tzh, "user"), "用户");
assert.equal(internal.proposalLabel(tzh, "superseded"), "已被取代");
assert.equal(internal.formatTime(0), "—");
assert.equal(internal.shortHash("1234567890abcdefghij"), "1234567890ab…");
assert.ok(internal.errorText(tzh, { error: "HASH_MISMATCH", message: "changed" }).includes("协议已变化"));
assert.ok(internal.errorText(tzh, { error: "HASH_MISMATCH", message: "changed" }).includes("changed"));
assert.ok(internal.errorText(tzh, { error: "SOMETHING_NEW", message: "detail" }).includes("SOMETHING_NEW"));
assert.ok(internal.errorText(tzh, { error: "SOMETHING_NEW", message: "detail" }).includes("detail"));
assert.deepEqual(internal.normalizeBudget(undefined), { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 });
const normalizedUsage = internal.normalizeUsage({ rounds: 1, messagesSent: 2, perTarget: { A: 1 } }, [{ ref: "A", sent: 9 }, { ref: "B", sent: 2 }]);
assert.deepEqual(normalizedUsage, { rounds: 1, messagesSent: 2, perTarget: { A: 1, B: 2 } });
const responseList = internal.responseEntries(
	{ responses: { B: { response: "counter", reason: "later", evidence: "quote", at: 5 }, A: { response: "accept", reason: "ok", evidence: "", at: 3 } } },
	[{ ref: "A", title: "Alpha" }, { ref: "B", title: "Beta" }],
);
assert.deepEqual(responseList.map((entry) => entry.ref), ["A", "B"]);
assert.equal(responseList[1].response, "counter");
assert.equal(responseList[1].evidence, "quote");

// ── sidebar Superagent marks: one presentation model, three seats ──────────
const superMark = (overrides = {}) => ({ isSuperagent: true, caseStatus: null, running: false, archived: false, ...overrides });
assert.equal(internal.SessionTagMark({ sessionId: "s", mark: undefined, t: tzh }), null, "ordinary Sessions have no tag");
assert.equal(internal.SessionTagMark({ sessionId: "", mark: superMark(), t: tzh }), null, "missing session id renders nothing");
assert.equal(internal.SessionTagMark({ sessionId: "s", mark: { isSuperagent: false }, t: tzh }), null, "non-superagent mark renders nothing");

// Presentation: archived > running > active/awaiting > terminal > idle.
const activeMark = internal.markPresentation(superMark({ caseStatus: "active" }), tzh);
assert.deepEqual(
	{ state: activeMark.state, live: activeMark.live, statusText: activeMark.statusText },
	{ state: "working", live: true, statusText: "协商中" },
);
const awaitingMark = internal.markPresentation(superMark({ caseStatus: "awaiting_user" }), tzh);
assert.deepEqual({ state: awaitingMark.state, live: awaitingMark.live, statusText: awaitingMark.statusText }, { state: "awaiting", live: true, statusText: "待确认" });
const terminalMark = internal.markPresentation(superMark({ caseStatus: "confirmed" }), tzh);
assert.deepEqual({ state: terminalMark.state, live: terminalMark.live, statusText: terminalMark.statusText }, { state: "terminal", live: false, statusText: "已确认" });
const runningMark = internal.markPresentation(superMark({ running: true }), tzh);
assert.deepEqual({ state: runningMark.state, live: runningMark.live, statusText: runningMark.statusText }, { state: "running", live: true, statusText: "运行中" });
const runningTerminalMark = internal.markPresentation(superMark({ running: true, caseStatus: "confirmed" }), tzh);
assert.deepEqual({ state: runningTerminalMark.state, live: runningTerminalMark.live, statusText: runningTerminalMark.statusText }, { state: "running", live: true, statusText: "运行中" });
const archivedMark = internal.markPresentation(superMark({ archived: true, running: true, caseStatus: "active" }), tzh);
assert.deepEqual({ state: archivedMark.state, live: archivedMark.live, statusText: archivedMark.statusText }, { state: "archived", live: false, statusText: "已归档" });
const idleMark = internal.markPresentation(superMark(), tzh);
assert.deepEqual({ state: idleMark.state, live: idleMark.live, statusText: idleMark.statusText }, { state: "idle", live: false, statusText: "空闲" });

// Trailing: compact star, no visible text; full identity + state in title/aria.
const activeTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseStatus: "active" }), t: tzh });
assert.ok(activeTag, "superagent live mark renders a star");
assert.equal(activeTag.props["data-sa-superagent-tag"], "");
assert.equal(activeTag.props["data-sa-live"], "true");
assert.equal(activeTag.props["data-sa-state"], "working");
assert.equal(activeTag.props["data-sa-case-status"], "active");
assert.equal(activeTag.props["data-sa-archived"], "false");
assert.equal(activeTag.props.role, "img");
assert.ok(activeTag.props.title.includes("协商中"));
assert.ok(activeTag.props["aria-label"].includes("Superagent 协调会话"));
assert.equal(textOf(activeTag), "", "compact star carries no visible label text");
const awaitingTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseStatus: "awaiting_user" }), t: ten });
assert.equal(awaitingTag.props["data-sa-live"], "true");
assert.equal(awaitingTag.props["data-sa-state"], "awaiting");
assert.ok(awaitingTag.props.title.toLowerCase().includes("await"));
const terminalTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseStatus: "confirmed" }), t: tzh });
assert.equal(terminalTag.props["data-sa-live"], "false", "terminal Case is quiet");
assert.equal(terminalTag.props["data-sa-state"], "terminal");
assert.equal(terminalTag.props["data-sa-case-status"], "confirmed");
assert.ok(terminalTag.props.title.includes("已确认"));
const idleTag = internal.SessionTagMark({ sessionId: "s", mark: superMark(), t: tzh });
assert.equal(idleTag.props["data-sa-live"], "false", "idle no-case Superagent is quiet");
assert.equal(idleTag.props["data-sa-state"], "idle");
assert.ok(idleTag.props.title.includes("空闲"));
const runningTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ running: true }), t: tzh });
assert.equal(runningTag.props["data-sa-live"], "true");
assert.equal(runningTag.props["data-sa-state"], "running");
assert.ok(runningTag.props.title.includes("运行中"));
const runningTerminalTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ running: true, caseStatus: "confirmed" }), t: tzh });
assert.equal(runningTerminalTag.props["data-sa-live"], "true", "running outranks terminal in the shared model");
assert.ok(runningTerminalTag.props.title.includes("运行中"));
const archivedTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ archived: true, running: true, caseStatus: "active" }), t: tzh });
assert.equal(archivedTag.props["data-sa-live"], "false", "archived Superagent row is quiet");
assert.equal(archivedTag.props["data-sa-state"], "archived");
assert.ok(archivedTag.props.title.includes("已归档"));
assert.ok(!archivedTag.props.title.includes("协商中"));

// Leading: decorative dot/star for the idle leading cell; archived rows are skipped.
assert.equal(internal.SessionLeadingMark({ sessionId: "s", mark: undefined, t: tzh }), null);
const leadingIdle = internal.SessionLeadingMark({ sessionId: "s", mark: superMark(), t: tzh });
assert.ok(leadingIdle);
assert.equal(leadingIdle.props["data-sa-superagent-leading"], "");
assert.equal(leadingIdle.props["data-sa-state"], "idle");
assert.equal(leadingIdle.props["data-sa-live"], "false");
assert.equal(leadingIdle.props["aria-hidden"], "true");
assert.ok(leadingIdle.props.title.includes("空闲"));
assert.equal(textOf(leadingIdle), "");
const leadingLive = internal.SessionLeadingMark({ sessionId: "s", mark: superMark({ caseStatus: "awaiting_user" }), t: tzh });
assert.equal(leadingLive.props["data-sa-live"], "true");
assert.equal(leadingLive.props["data-sa-state"], "awaiting");
assert.equal(internal.SessionLeadingMark({ sessionId: "s", mark: superMark({ archived: true }), t: tzh }), null, "archived rows keep their own dim trailing mark");

// Hover card: full identity + state, including archived/terminal.
assert.equal(internal.SessionHoverMark({ sessionId: "s", mark: undefined, t: tzh }), null);
const hoverAwaiting = internal.SessionHoverMark({ sessionId: "s", mark: superMark({ caseStatus: "awaiting_user" }), t: tzh });
assert.ok(hoverAwaiting);
assert.equal(hoverAwaiting.props["data-sa-superagent-hover"], "");
assert.equal(hoverAwaiting.props["data-sa-live"], "true");
assert.equal(hoverAwaiting.props["data-sa-state"], "awaiting");
assert.equal(hoverAwaiting.props.role, "group");
assert.ok(textOf(hoverAwaiting).includes("Superagent 协调会话"));
assert.ok(textOf(hoverAwaiting).includes("待确认"));
assert.ok(hoverAwaiting.props["aria-label"].includes("Superagent 协调会话"));
const hoverIdle = internal.SessionHoverMark({ sessionId: "s", mark: superMark(), t: tzh });
assert.ok(textOf(hoverIdle).includes("空闲"));
const hoverTerminal = internal.SessionHoverMark({ sessionId: "s", mark: superMark({ caseStatus: "rejected" }), t: tzh });
assert.equal(hoverTerminal.props["data-sa-live"], "false");
assert.equal(hoverTerminal.props["data-sa-state"], "terminal");
assert.ok(textOf(hoverTerminal).includes("已拒绝"));
const hoverArchived = internal.SessionHoverMark({ sessionId: "s", mark: superMark({ archived: true, caseStatus: "active" }), t: tzh });
assert.equal(hoverArchived.props["data-sa-live"], "false");
assert.equal(hoverArchived.props["data-sa-state"], "archived");
assert.ok(textOf(hoverArchived).includes("已归档"));
assert.ok(!textOf(hoverArchived).includes("协商中"));

// Shared fixtures needed by both v0.2 secretary tests and the legacy panel tests.
const superState = {
	ok: true,
	self: { sessionId: "sa", title: "Coordinator", isSuperagent: true, workspaceId: "w1", workspace: "Default", cwd: "C:\\alpha" },
	role: "superagent",
	case: null,
	candidates,
	workspaces: [
		{ id: "w1", title: "Default", path: "C:\\alpha" },
		{ id: "w2", title: "Other", path: "C:\\beta" },
	],
};
const handlers = {
	onClose: () => {},
	onFormChange: () => {},
	onToggleTarget: () => {},
	onCreate: () => {},
	onApprove: () => {},
	onReject: () => {},
	onRevokeRequest: () => {},
	onRevokeConfirm: () => {},
	onRevokeCancel: () => {},
	onNewCase: () => {},
	onCancelNewCase: () => {},
	onAcceptDelivery: () => {},
	onRequestChanges: () => {},
	onRejectDelivery: () => {},
	onResume: () => {},
	onPause: () => {},
	onUpgrade: () => {},
	onAddPickChange: () => {},
	onAddTarget: () => {},
	onRemoveTarget: () => {},
	onFeedbackChange: () => {},
};
const baseForm = {
	search: "",
	workspace: internal.ALL_WORKSPACES,
	selected: [],
	objective: "",
	constraints: "",
	acceptance: "",
	allowCreate: true,
	workerWorkspaceId: "",
	workerPermission: "workspace-write",
};

// ══ v0.2 secretary mode: form, panel, pending, legacy upgrade, marks ════════
const secWorkspaces = [
	{ id: "w1", title: "Default", path: "C:\\alpha" },
	{ id: "w2", title: "Other", path: "C:\\beta" },
];
const secTargets = [
	{ ref: "A", sessionId: "a", title: "Alpha", origin: "user", role: "target", workspace: "w1", cwd: "C:\\alpha", archived: false, running: false, sent: 1, addedAt: 1 },
	{ ref: "B", sessionId: "b", title: "Beta", origin: "sa", role: "worker", permission: "workspace-write", workspace: "w1", cwd: "C:\\alpha", archived: false, running: true, sent: 2, addedAt: 2 },
	{ ref: "C", sessionId: "c", title: "Gamma", origin: "sa", role: "worker", permission: "danger-full-access", workspace: "w2", cwd: "C:\\beta", archived: true, running: false, sent: 1, addedAt: 3 },
];
const secDeliveryRevision = {
	revision: 1,
	at: 1_700_000_200_000,
	summary: "Delivered the checklist and evidence",
	criteria: [
		{ id: "AC1", text: "Regression checklist included", status: "met", evidence: ["reply 1 lists the checks"], note: "verified" },
		{ id: "AC2", text: "Every key conclusion cites a file", status: "partial", evidence: [{ kind: "file", ref: "src/a.ts", quote: "line 12" }] },
		{ id: "AC3", text: "Release date is not promised", status: "unmet", evidence: [] },
	],
	artifacts: ["docs/report.md", { path: "src/a.ts", note: "change" }],
	unresolved: ["AC3 needs a follow-up"],
	selfAssessment: "Mostly done; one item remains open.",
	partial: true,
	hash: "delivery-hash-1",
	userDecision: null,
};
function secCase(overrides = {}) {
	return {
		id: "C-20261225-SEC1",
		caseVersion: 2,
		mode: "secretary",
		superagentSessionId: "sa",
		superagentTitle: "Coordinator",
		objective: "Prepare the release readiness report",
		constraints: "Do not change production files",
		status: "active",
		acceptanceCriteria: [
			{ id: "AC1", text: "Regression checklist included", source: "user" },
			{ id: "AC2", text: "Every key conclusion cites a file", source: "sa" },
		],
		policy: { allowCreateSessions: true, workerPermission: "workspace-write", workerWorkspaceId: "w1", maxGoalRounds: 100 },
		goal: { phase: "working", roundsStarted: 2, maxGoalRounds: 100 },
		usage: { messagesSent: 3, rounds: 2 },
		workersCreated: 2,
		deliveries: 1,
		revisions: [secDeliveryRevision],
		revision: 1,
		progress: [{ at: 1_700_000_050_000, goalRound: 1, kind: "milestone", note: "Plan drafted" }],
		targets: secTargets,
		proposals: [],
		audit: [{ ts: 1_700_000_010_000, actor: "user", action: "createCase", details: "secretary" }],
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_100_000,
		expiresAt: null,
		budget: null,
		pending: null,
		pausedReason: null,
		...overrides,
	};
}
function secState(caseView, extra = {}) {
	return {
		ok: true,
		self: { sessionId: "sa", title: "Coordinator", isSuperagent: true, workspaceId: "w1", workspace: "Default", cwd: "C:\\alpha" },
		role: "superagent",
		case: caseView,
		candidates: [{ sessionId: "d", title: "Delta", workspace: "w1", cwd: "C:\\delta", selectable: true }],
		workspaces: secWorkspaces,
		...extra,
	};
}
const secHandlers = (spies = {}) => ({ ...handlers, ...spies });

// v0.2 form: defaults, 0 targets, validation, danger warning, workspace select.
{
	const zero = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh,
		form: { ...baseForm, objective: "Ship a plan" }, error: "", busy: false, handlers: secHandlers(),
	});
	const zeroNodes = nodesOf(zero);
	assert.equal(findData(zeroNodes, "data-sa-create").props.disabled, false, "0 targets is submittable while allow-create is on");
	assert.equal(findData(zeroNodes, "data-sa-form-acceptance").props.value, "", "acceptance textarea is present");
	assert.equal(findData(zeroNodes, "data-sa-allow-create").props.checked, true);
	assert.ok(findData(zeroNodes, "data-sa-worker-workspace").children.filter(Boolean).some((option) => option.props.value === "w1"));
	const denied = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh,
		form: { ...baseForm, objective: "Ship a plan", allowCreate: false }, error: "", busy: false, handlers: secHandlers(),
	});
	const deniedNodes = nodesOf(denied);
	assert.equal(findData(deniedNodes, "data-sa-create").props.disabled, true, "no targets and no allow-create blocks create");
	assert.equal(findData(deniedNodes, "data-sa-form-validation", "targets").props["data-tone"], "warn");
	assert.equal(hasData(deniedNodes, "data-sa-worker-workspace"), false, "worker options hide when allow-create is off");
	const danger = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh,
		form: { ...baseForm, objective: "Ship a plan", allowCreate: true, workerPermission: "danger-full-access", workerWorkspaceId: "w2" }, error: "", busy: false, handlers: secHandlers(),
	});
	const dangerNodes = nodesOf(danger);
	assert.equal(findData(dangerNodes, "data-sa-worker-workspace").props.value, "w2");
	assert.equal(findData(dangerNodes, "data-sa-worker-permission").props.value, "danger-full-access");
	assert.ok(findData(dangerNodes, "data-sa-worker-danger-warning"));
	assert.ok(textOf(danger).includes("危险权限"));
	const badAcceptance = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh,
		form: { ...baseForm, objective: "Ship a plan", acceptance: Array.from({ length: 25 }, (_, index) => `c${index}`).join("\n") }, error: "", busy: false, handlers: secHandlers(),
	});
	const badNodes = nodesOf(badAcceptance);
	assert.equal(findData(badNodes, "data-sa-create").props.disabled, true, "more than 24 acceptance lines blocks create");
	assert.ok(findData(badNodes, "data-sa-form-validation", "acceptance"));
	assert.ok(textOf(badAcceptance).includes("验收标准最多 24 条"));
	const noWs = internal.SuperagentPanelView({
		state: { ...superState, workspaces: [], self: { ...superState.self, workspaceId: "", cwd: "", workspace: "" } }, sessionId: "sa", t: tzh,
		form: { ...baseForm, objective: "Ship a plan" }, error: "", busy: false, handlers: secHandlers(),
	});
	assert.equal(findData(nodesOf(noWs), "data-sa-create").props.disabled, true, "allow-create without a workspace blocks create");
	assert.ok(textOf(noWs).includes("未找到可用工作区"));
}

// v0.2 secretary active panel: no budget/expiry; grouped participants; usage/goal; controls.
{
	const activeCase = secCase();
	const view = internal.SuperagentPanelView({ state: secState(activeCase), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	const nodes = nodesOf(view);
	const text = textOf(view);
	assert.equal(findData(nodes, "data-sa-case-mode", "secretary").props["data-sa-status"], "active");
	assert.equal(hasData(nodes, "data-sa-budget"), false, "secretary panel has no budget section");
	assert.equal(text.includes("到期"), false, "secretary panel has no expiry");
	assert.equal(text.includes("预算"), false, "secretary panel has no budget copy");
	assert.ok(findData(nodes, "data-sa-summary"));
	assert.equal(nodes.filter((node) => node.props && node.props["data-sa-acceptance-criterion"] !== undefined).length, 2);
	assert.equal(findData(nodes, "data-sa-acceptance-source", "user").props["data-sa-acceptance-source"], "user");
	assert.equal(findData(nodes, "data-sa-target-group-block", "user") && true, true);
	assert.equal(nodes.filter((node) => node.props && node.props["data-sa-target"] !== undefined).length, 3);
	assert.equal(findData(nodes, "data-sa-target", "A").props["data-sa-target-group"], "user");
	assert.equal(findData(nodes, "data-sa-target", "B").props["data-sa-target-group"], "sa");
	assert.equal(findData(nodes, "data-sa-target", "C").props["data-sa-target-archived"], "true");
	assert.equal(findData(nodes, "data-sa-target", "B").props["data-sa-target-permission"], "workspace-write");
	assert.equal(findData(nodes, "data-sa-target", "C").props["data-sa-target-permission"], "danger-full-access");
	assert.equal(nodes.filter((node) => node.props && node.props["data-sa-remove-target"] !== undefined).length, 3, "owner can remove each participant while active");
	assert.ok(findData(nodes, "data-sa-add-participant"));
	assert.equal(findData(nodes, "data-sa-add-target-select").props.value, "");
	assert.equal(findData(nodes, "data-sa-add-target").props.disabled, true, "add needs a picked candidate");
	assert.equal(textOf(findData(nodes, "data-sa-goal-phase")).trim(), "working");
	assert.equal(textOf(findData(nodes, "data-sa-goal-rounds")).trim(), "2/100");
	assert.ok(text.includes("已发消息"));
	assert.ok(findData(nodes, "data-sa-pause-case"));
	assert.ok(findData(nodes, "data-sa-revoke-request"));
	assert.equal(hasData(nodes, "data-sa-resume"), false);
	assert.ok(findData(nodes, "data-sa-new-case") === undefined, "active case has no new-case button");

	// add/remove handlers are wired to session/participant ids.
	const removed = [];
	const picked = [];
	const spy = secHandlers({ onRemoveTarget: (id) => removed.push(id), onAddPickChange: (value) => picked.push(value) });
	const interactive = internal.SuperagentPanelView({ state: secState(activeCase), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, addPick: "d", handlers: spy });
	const interactiveNodes = nodesOf(interactive);
	assert.equal(findData(interactiveNodes, "data-sa-add-target").props.disabled, false, "picked candidate enables add");
	findData(interactiveNodes, "data-sa-add-target-select").props.onChange({ target: { value: "d" } });
	assert.deepEqual(picked, ["d"], "add picker reports the chosen session");
	findData(interactiveNodes, "data-sa-remove-target", "b").props.onClick();
	assert.deepEqual(removed, ["b"], "remove reports the participant session id, not its ref");

	// read-only target: no management buttons, worker badge when the viewer is an SA-created worker.
	const targetState = secState(activeCase, { role: "target", self: { sessionId: "b", title: "Beta", isSuperagent: false }, candidates: [] });
	const targetView = internal.SuperagentPanelView({ state: targetState, sessionId: "b", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	const targetNodes = nodesOf(targetView);
	assert.ok(findData(targetNodes, "data-sa-worker-badge"), "worker viewer shows the SA work-session badge");
	assert.equal(hasData(targetNodes, "data-sa-remove-target"), false);
	assert.equal(hasData(targetNodes, "data-sa-add-target"), false);
	assert.equal(hasData(targetNodes, "data-sa-pause-case"), false);
	assert.equal(hasData(targetNodes, "data-sa-revoke-request"), false);
	assert.ok(textOf(targetView).includes("只读"));
	const userTargetState = secState(activeCase, { role: "target", self: { sessionId: "a", title: "Alpha", isSuperagent: false }, candidates: [] });
	const userTargetView = internal.SuperagentPanelView({ state: userTargetState, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	assert.equal(hasData(nodesOf(userTargetView), "data-sa-worker-badge"), false, "user-given target does not get the worker badge");
}

// v0.2 delivery review: criteria/evidence/artifacts/unresolved/self-assessment + hash-bound actions.
{
	const deliveryCase = secCase({
		status: "awaiting_user",
		pending: { kind: "delivery", hash: "delivery-hash-1", revision: 1, summary: "Delivered the checklist and evidence" },
	});
	const view = internal.SuperagentPanelView({ state: secState(deliveryCase), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	const nodes = nodesOf(view);
	const text = textOf(view);
	assert.ok(findData(nodes, "data-sa-pending", "delivery"));
	assert.equal(textOf(findData(nodes, "data-sa-pending-hash")).trim(), "delivery-hash-1");
	assert.equal(textOf(findData(nodes, "data-sa-delivery-revision")).trim(), "1");
	const criteria = nodes.filter((node) => node.props && node.props["data-sa-delivery-criterion"] !== undefined);
	assert.equal(criteria.length, 3);
	assert.deepEqual(criteria.map((node) => node.props["data-sa-criterion-status"]), ["met", "partial", "unmet"]);
	assert.ok(text.includes("reply 1 lists the checks"));
	assert.ok(text.includes("src/a.ts"));
	assert.ok(text.includes("docs/report.md"));
	assert.ok(text.includes("AC3 needs a follow-up"));
	assert.ok(text.includes("Mostly done"));
	assert.ok(text.includes("部分交付"));
	assert.ok(findData(nodes, "data-sa-delivery-feedback"));
	assert.equal(findData(nodes, "data-sa-delivery-feedback").props.value, "");
	assert.ok(findData(nodes, "data-sa-accept-delivery"));
	assert.ok(findData(nodes, "data-sa-request-changes"));
	assert.ok(findData(nodes, "data-sa-reject-delivery"));
	assert.ok(findData(nodes, "data-sa-revoke-request"), "delivery pending is revocable");
	assert.equal(hasData(nodes, "data-sa-pause-case"), false, "awaiting case has no pause button");
	assert.equal(hasData(nodes, "data-sa-resume"), false, "delivery uses accept/request/reject, not generic resume");
	const targetState = secState(deliveryCase, { role: "target", self: { sessionId: "a", title: "Alpha", isSuperagent: false }, candidates: [] });
	const targetView = internal.SuperagentPanelView({ state: targetState, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	const targetNodes = nodesOf(targetView);
	assert.ok(findData(targetNodes, "data-sa-pending", "delivery"), "target still sees the delivery summary");
	assert.equal(hasData(targetNodes, "data-sa-delivery-feedback"), false, "target has no feedback box");
	assert.equal(hasData(targetNodes, "data-sa-accept-delivery"), false);
	assert.equal(hasData(targetNodes, "data-sa-request-changes"), false);
	assert.equal(hasData(targetNodes, "data-sa-reject-delivery"), false);
	assert.equal(hasData(targetNodes, "data-sa-revoke-request"), false);
}

// v0.2 escalation / input_required / stalled / interrupted / paused.
{
	const cases = [
		{ kind: "escalation", question: "Choose the rollout order", options: ["beta first", "stable first"], reason: "two options conflict" },
		{ kind: "input_required", reason: "target A needs approval", targets: [{ ref: "A", title: "Alpha" }] },
		{ kind: "stalled", reason: "no_progress" },
		{ kind: "interrupted", reason: "crash_loop" },
	];
	for (const pending of cases) {
		const awaiting = secCase({ status: "awaiting_user", pending });
		const ownerView = internal.SuperagentPanelView({ state: secState(awaiting), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
		const ownerNodes = nodesOf(ownerView);
		assert.ok(findData(ownerNodes, "data-sa-pending", pending.kind), `${pending.kind} pending section`);
		assert.ok(findData(ownerNodes, "data-sa-pending-answer"), `${pending.kind} owner answer box`);
		assert.ok(findData(ownerNodes, "data-sa-resume"), `${pending.kind} owner resume button`);
		assert.ok(findData(ownerNodes, "data-sa-revoke-request"), `${pending.kind} is revocable`);
		if (pending.kind === "escalation") {
			assert.ok(textOf(ownerView).includes("Choose the rollout order"));
			assert.ok(textOf(ownerView).includes("beta first"));
			assert.ok(textOf(ownerView).includes("two options conflict"));
		}
		if (pending.kind === "input_required") {
			assert.ok(findData(ownerNodes, "data-sa-input-target", "A"));
			assert.ok(textOf(ownerView).includes("Alpha"));
			assert.ok(textOf(ownerView).includes("请到对应目标会话处理"));
		}
		if (pending.kind === "stalled") assert.ok(textOf(ownerView).includes("连续 3 个 goal 轮次没有进展"));
		if (pending.kind === "interrupted") assert.ok(textOf(ownerView).includes("启动连续失败"));
		const targetState = secState(awaiting, { role: "target", self: { sessionId: "a", title: "Alpha", isSuperagent: false }, candidates: [] });
		const targetView = internal.SuperagentPanelView({ state: targetState, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
		const targetNodes = nodesOf(targetView);
		assert.equal(hasData(targetNodes, "data-sa-pending-answer"), false, `${pending.kind} target has no answer box`);
		assert.equal(hasData(targetNodes, "data-sa-resume"), false, `${pending.kind} target has no resume`);
		assert.equal(hasData(targetNodes, "data-sa-revoke-request"), false, `${pending.kind} target has no revoke`);
	}
	const pausedCase = secCase({ status: "paused", pausedReason: "user", pending: null });
	const pausedView = internal.SuperagentPanelView({ state: secState(pausedCase), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	const pausedNodes = nodesOf(pausedView);
	assert.equal(findData(pausedNodes, "data-sa-paused").props["data-sa-paused-reason"], "user");
	assert.ok(textOf(pausedView).includes("你手动暂停"));
	assert.ok(findData(pausedNodes, "data-sa-resume"));
	assert.ok(findData(pausedNodes, "data-sa-revoke-request"));
	assert.equal(hasData(pausedNodes, "data-sa-pause-case"), false);
	assert.equal(hasData(pausedNodes, "data-sa-pending"), false);
	const pausedTarget = secState(pausedCase, { role: "target", self: { sessionId: "a", title: "Alpha", isSuperagent: false }, candidates: [] });
	const pausedTargetNodes = nodesOf(internal.SuperagentPanelView({ state: pausedTarget, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() }));
	assert.equal(hasData(pausedTargetNodes, "data-sa-resume"), false, "target cannot resume a paused case");
	assert.equal(hasData(pausedTargetNodes, "data-sa-pause-case"), false);
}

// v0.2 watching states: active -> pause, owner paused -> resume, terminal -> new delegation.
{
	const pausedTargetNodes = null; // (covered above)
	for (const status of ["confirmed", "rejected", "revoked", "closed", "expired"]) {
		const terminalCase = secCase({ status, pending: null, pausedReason: null });
		const view = internal.SuperagentPanelView({ state: secState(terminalCase), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
		const nodes = nodesOf(view);
		assert.ok(findData(nodes, "data-sa-new-case"), `${status} terminal offers a new delegation`);
		assert.equal(hasData(nodes, "data-sa-pause-case"), false);
		assert.equal(hasData(nodes, "data-sa-revoke-request"), false);
		assert.equal(hasData(nodes, "data-sa-remove-target"), false);
	}
	const accepted = internal.SuperagentPanelView({ state: secState(secCase({ status: "confirmed", pending: null })), sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	assert.ok(textOf(accepted).includes("你已验收通过"));
	const legacyTerminal = internal.SuperagentPanelView({ state: { ok: true, self: superState.self, role: "superagent", case: { id: "C-LEGACY-2", objective: "Legacy", constraints: "", status: "confirmed", createdAt: 1, updatedAt: 2, expiresAt: 3, budget: { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 }, usage: { rounds: 1, messagesSent: 1, perTarget: {} }, targets: [], proposals: [], pending: null, agreement: { kind: "agreement", hash: "h", text: "done", userDecision: { decision: "approved" } }, audit: [] }, candidates: [] }, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
	assert.equal(hasData(nodesOf(legacyTerminal), "data-sa-legacy-upgrade"), false, "confirmed legacy case has no upgrade");
}

// v0.2 legacy upgrade: only owner sees it for active / awaiting_user / expired, and legacy budget/TTL remain.
{
	for (const status of ["active", "awaiting_user", "expired"]) {
		const legacy = {
			id: "C-LEGACY-1",
			superagentSessionId: "sa",
			superagentTitle: "Coordinator",
			objective: "Legacy negotiation",
			constraints: "",
			status,
			createdAt: 1_700_000_000_000,
			updatedAt: 1_700_000_100_000,
			expiresAt: 1_700_007_200_000,
			budget: { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 },
			usage: { rounds: 1, messagesSent: 1, perTarget: {} },
			targets: [],
			proposals: [],
			pending: status === "awaiting_user" ? { kind: "agreement", hash: "legacy-hash", summary: "Legacy agreement", proposalId: "P-1" } : null,
			agreement: null,
			audit: [],
		};
		const view = internal.SuperagentPanelView({ state: { ok: true, self: superState.self, role: "superagent", case: legacy, candidates: [] }, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
		const nodes = nodesOf(view);
		assert.equal(findData(nodes, "data-sa-case-mode", "legacy").props["data-sa-case-mode"], "legacy");
		assert.ok(findData(nodes, "data-sa-budget"), `${status} legacy keeps the budget section`);
		assert.ok(findData(nodes, "data-sa-upgrade-case"), `${status} legacy offers the upgrade button`);
		assert.ok(textOf(view).includes("按新规则继续"));
		const target = internal.SuperagentPanelView({ state: { ok: true, self: { sessionId: "a", title: "Alpha", isSuperagent: false }, role: "target", case: legacy, candidates: [] }, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, handlers: secHandlers() });
		assert.equal(hasData(nodesOf(target), "data-sa-upgrade-case"), false, "target cannot upgrade a legacy case");
	}
}

// v0.2 marks: paused is quiet; pendingKind drives awaiting copy; secretary active/terminal copy.
{
	const pausedMark = internal.markPresentation(superMark({ caseStatus: "paused", pausedReason: "user", running: true, mode: "secretary" }), tzh);
	assert.deepEqual({ state: pausedMark.state, live: pausedMark.live, statusText: pausedMark.statusText }, { state: "paused", live: false, statusText: "已暂停" });
	const pausedTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseStatus: "paused", pausedReason: "user", running: true, mode: "secretary" }), t: tzh });
	assert.equal(pausedTag.props["data-sa-live"], "false", "paused is quiet even if a running flag lingers");
	assert.equal(pausedTag.props["data-sa-state"], "paused");
	assert.equal(pausedTag.props["data-sa-paused-reason"], "user");
	assert.equal(pausedTag.props["data-sa-mode"], "secretary");
	const pausedLead = internal.SessionLeadingMark({ sessionId: "s", mark: superMark({ caseStatus: "paused", pausedReason: "user", running: true, mode: "secretary" }), t: tzh });
	assert.equal(pausedLead.props["data-sa-live"], "false");
	assert.equal(pausedLead.props["data-sa-state"], "paused");
	const pausedHover = internal.SessionHoverMark({ sessionId: "s", mark: superMark({ caseStatus: "paused", pausedReason: "user", mode: "secretary" }), t: tzh });
	assert.equal(pausedHover.props["data-sa-live"], "false");
	assert.ok(textOf(pausedHover).includes("Superagent 协调会话 · 已暂停"));
	assert.equal(pausedHover.props["data-sa-paused-reason"], "user");

	const expecting = [
		["delivery", "待你验收"],
		["escalation", "待你处理"],
		["input_required", "待你处理"],
		["stalled", "待你处理"],
		["interrupted", "待你处理"],
		["agreement", "待确认"],
		["no_consensus", "待确认"],
		[null, "待确认"],
	];
	for (const [pendingKind, statusText] of expecting) {
		const mark = internal.markPresentation(superMark({ caseStatus: "awaiting_user", mode: "secretary", pendingKind }), tzh);
		assert.deepEqual({ state: mark.state, live: mark.live, statusText: mark.statusText }, { state: "awaiting", live: true, statusText }, `secretary awaiting ${pendingKind}`);
		const tag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseStatus: "awaiting_user", mode: "secretary", pendingKind }), t: tzh });
		assert.equal(tag.props["data-sa-pending-kind"], pendingKind || "");
		assert.equal(tag.props["data-sa-mode"], "secretary");
		assert.equal(tag.props["data-sa-live"], "true");
		const hover = internal.SessionHoverMark({ sessionId: "s", mark: superMark({ caseStatus: "awaiting_user", mode: "secretary", pendingKind }), t: tzh });
		assert.ok(textOf(hover).includes(`Superagent 协调会话 · ${statusText}`), `hover copy for ${pendingKind}`);
	}
	const legacyAwaiting = internal.markPresentation(superMark({ caseStatus: "awaiting_user", pendingKind: "agreement" }), tzh);
	assert.deepEqual({ state: legacyAwaiting.state, live: legacyAwaiting.live, statusText: legacyAwaiting.statusText }, { state: "awaiting", live: true, statusText: "待确认" });
	const secretaryActive = internal.markPresentation(superMark({ caseStatus: "active", mode: "secretary" }), tzh);
	assert.deepEqual({ state: secretaryActive.state, live: secretaryActive.live, statusText: secretaryActive.statusText }, { state: "working", live: true, statusText: "推进中" });
	const legacyActive = internal.markPresentation(superMark({ caseStatus: "active" }), tzh);
	assert.equal(legacyActive.statusText, "协商中");
	const secretaryAccepted = internal.markPresentation(superMark({ caseStatus: "confirmed", mode: "secretary" }), tzh);
	assert.deepEqual({ state: secretaryAccepted.state, live: secretaryAccepted.live, statusText: secretaryAccepted.statusText }, { state: "terminal", live: false, statusText: "已验收" });
	const legacyConfirmed = internal.markPresentation(superMark({ caseStatus: "confirmed" }), tzh);
	assert.deepEqual({ state: legacyConfirmed.state, live: legacyConfirmed.live, statusText: legacyConfirmed.statusText }, { state: "terminal", live: false, statusText: "已确认" });
	const archivedPaused = internal.markPresentation(superMark({ caseStatus: "paused", archived: true, mode: "secretary" }), tzh);
	assert.equal(archivedPaused.state, "archived", "archived outranks paused");
	const requestMark = internal.markPresentation(superMark({ caseRequest: true, caseRequestId: "req-x" }), tzh);
	assert.deepEqual({ state: requestMark.state, live: requestMark.live, statusText: requestMark.statusText, caseRequest: requestMark.caseRequest },
		{ state: "awaiting", live: true, statusText: "待你批示", caseRequest: true });
	const requestTag = internal.SessionTagMark({ sessionId: "s", mark: superMark({ caseRequest: true, caseRequestId: "req-x" }), t: tzh });
	assert.equal(requestTag.props["data-sa-request-pending"], "true", "pending Case request marks the row for approval");
	assert.equal(requestTag.props["data-sa-live"], "true");
	}

// ── tree helpers for the pure views ────────────────────────────────────────
function nodesOf(node, out = []) {
	if (node === null || node === undefined || node === false) return out;
	if (Array.isArray(node)) {
		for (const child of node) nodesOf(child, out);
		return out;
	}
	if (typeof node === "object") {
		out.push(node);
		if (Array.isArray(node.children)) {
			for (const child of node.children) nodesOf(child, out);
		}
	}
	return out;
}

function textOf(node) {
	if (node === null || node === undefined || node === false) return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOf).join(" ");
	if (typeof node === "object") return (node.children || []).map(textOf).join(" ");
	return "";
}

function hasData(nodes, name, value) {
	return nodes.some((node) => node.props && Object.prototype.hasOwnProperty.call(node.props, name)
		&& (value === undefined || node.props[name] === value));
}

function findData(nodes, name, value) {
	return nodes.find((node) => node.props && Object.prototype.hasOwnProperty.call(node.props, name)
		&& (value === undefined || node.props[name] === value));
}

// ── DockView: only superagent and target roles ─────────────────────────────
const targetState = {
	ok: true,
	self: { sessionId: "a", title: "Alpha", isSuperagent: false },
	role: "target",
	case: { id: "C-20261225-1", status: "active" },
	candidates: [],
};
const targetNoCaseState = { ...targetState, case: null };
const normalState = { ok: true, self: { sessionId: "n", title: "Normal", isSuperagent: false }, role: null, case: null, candidates: [] };
assert.equal(internal.DockView({ state: normalState, t: tzh, active: false, onOpen: () => {} }), null);
assert.equal(internal.DockView({ state: targetNoCaseState, t: tzh, active: false, onOpen: () => {} }), null);
assert.equal(internal.visibleForState(targetNoCaseState), false, "a target role without a live case must not keep a dock button");
const dockSuper = internal.DockView({ state: superState, t: tzh, active: false, onOpen: () => {} });
const dockSuperNodes = nodesOf(dockSuper);
assert.equal(internal.DockView({ state: superState, t: tzh, active: true, onOpen: () => {} }).props["data-sa-dock"], "superagent");
assert.ok(textOf(dockSuper).includes("Superagent"));
assert.ok(textOf(dockSuper).includes("新建委托"));
assert.ok(hasData(dockSuperNodes, "data-sa-open"));
const dockTarget = internal.DockView({ state: targetState, t: tzh, active: false, onOpen: () => {} });
assert.equal(dockTarget.props["data-sa-dock"], "target");
assert.ok(textOf(dockTarget).includes("Superagent 委托"));

// ── pure panel views ───────────────────────────────────────────────────────
// 1) superagent, no case: candidates, search/workspace filters, create gating.
{
	const view = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers,
	});
	const nodes = nodesOf(view);
	assert.ok(hasData(nodes, "data-sa-form"), "form branch");
	assert.ok(hasData(nodes, "data-sa-candidates"));
	const checkboxes = nodes.filter((node) => node.type === "input" && node.props.type === "checkbox");
	assert.equal(checkboxes.length, 3, "two selectable candidates plus the allow-create checkbox");
	assert.equal(nodes.filter((node) => node.props && node.props["data-sa-candidate"] !== undefined).length, 2, "only selectable candidates are rendered");
	assert.equal(findData(nodes, "data-sa-allow-create").props.checked, true, "allow SA to create work sessions is on by default");
	assert.equal(findData(nodes, "data-sa-worker-workspace").props.value, "w1", "worker workspace defaults to SA's own workspace");
	assert.equal(findData(nodes, "data-sa-worker-permission").props.value, "workspace-write", "worker permission defaults to workspace-write");
	assert.ok(textOf(view).includes("Alpha"));
	assert.ok(textOf(view).includes("Beta"));
	assert.ok(!textOf(view).includes("Gamma"), "non-selectable candidate must be hidden");
	assert.ok(textOf(view).includes("已选 0/16 个用户会话"), "0 targets are allowed when SA may create work sessions");
	assert.ok(textOf(view).includes("可为空"), "select hint explains the 0-target rule");
	assert.ok(!/\{[a-z]+\}/.test(textOf(view)), "no raw {placeholder} should remain in rendered copy");
	const createBefore = findData(nodes, "data-sa-create");
	assert.equal(createBefore.props.disabled, true, "create is disabled before selecting a target and entering an objective");

	const ready = internal.SuperagentPanelView({
		state: superState,
		sessionId: "sa",
		t: tzh,
		form: { ...baseForm, selected: ["a"], objective: "Agree on a date", constraints: "No code changes" },
		error: "",
		busy: false,
		handlers,
	});
	const readyNodes = nodesOf(ready);
	const createReady = findData(readyNodes, "data-sa-create");
	assert.equal(createReady.props.disabled, false);
	assert.ok(textOf(ready).includes("已选 1/16 个用户会话"));
	assert.equal(findData(readyNodes, "data-sa-allow-create").props.checked, true);

	const busy = internal.SuperagentPanelView({
		state: superState, sessionId: "sa", t: tzh, form: { ...baseForm, selected: ["a"], objective: "x" }, error: "", busy: true, handlers,
	});
	assert.equal(findData(nodesOf(busy), "data-sa-create").props.disabled, true);
	assert.ok(textOf(busy).includes("正在创建…"));
}

// 2) superagent, awaiting case: pending hash, approve/reject, proposals, budget, audit, revoke.
const pendingHash = "agreement-hash-0123456789abcdef";
const targets = [
	{ ref: "A", sessionId: "a", title: "Alpha", cwd: "C:\\alpha", workspace: "w1", archived: false, running: false, sent: 1 },
	{ ref: "B", sessionId: "b", title: "Beta", cwd: "C:\\beta", workspace: "w2", archived: false, running: true, sent: 1 },
];
function makeCase(overrides = {}) {
	return {
		id: "C-20261225-1",
		superagentSessionId: "sa",
		superagentTitle: "Coordinator",
		objective: "Reconcile the freeze date and regression scope",
		constraints: "No code changes; no release-date commitment",
		status: "awaiting_user",
		createdAt: 1_700_000_000_000,
		updatedAt: 1_700_000_100_000,
		expiresAt: 1_700_007_200_000,
		budget: { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 },
		usage: { rounds: 1, messagesSent: 2, perTarget: { A: 1, B: 1 } },
		targets,
		proposals: [{
			id: "P-1", round: 1, text: "Freeze the interface on 11/18; regression on 11/19–20.", conditions: "Only bug fixes during regression",
			hash: "proposal-hash-0123456789", createdAt: 1_700_000_050_000, status: "open", sentTo: ["A", "B"],
			responses: {
				A: { response: "accept", reason: "Meets the downstream schedule", evidence: "ACCEPT P-1", at: 1_700_000_060_000 },
				B: { response: "counter", reason: "Needs a 48-hour window", evidence: "COUNTER P-1", at: 1_700_000_070_000 },
			},
		}],
		currentProposalId: "P-1",
		agreement: null,
		pending: { kind: "agreement", proposalId: "P-1", hash: pendingHash, summary: "Freeze the interface on 11/18; regression on 11/19–20." },
		audit: [
			{ ts: 1_700_000_000_000, actor: "user", action: "createCase", details: "targets=A:alpha, B:beta" },
			{ ts: 1_700_000_050_000, actor: "superagent", action: "propose", details: "P-1 round=1" },
		],
		...overrides,
	};
}
const awaitingMode = { ok: true, self: superState.self, role: "superagent", case: makeCase(), candidates };
const awaitingView = internal.SuperagentPanelView({ state: awaitingMode, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, revokeConfirm: false, handlers });
const awaitingNodes = nodesOf(awaitingView);
const awaitingText = textOf(awaitingView);
assert.ok(hasData(awaitingNodes, "data-sa-case", "C-20261225-1"));
assert.ok(hasData(awaitingNodes, "data-sa-pending", "agreement"));
assert.ok(hasData(awaitingNodes, "data-sa-approve", "agreement"), "superagent gets an approve button");
assert.ok(hasData(awaitingNodes, "data-sa-reject"), "superagent gets a reject button");
assert.ok(hasData(awaitingNodes, "data-sa-revoke-request"), "superagent gets a revoke entry");
assert.ok(!hasData(awaitingNodes, "data-sa-new-case"), "new-case entry only appears after a terminal case");
assert.ok(awaitingText.includes("待确认"), "case status is visible in the header");
assert.ok(awaitingText.includes(pendingHash), "pending hash is shown");
assert.ok(awaitingText.includes("P-1"));
assert.ok(awaitingText.includes("Freeze the interface on 11/18"));
assert.ok(awaitingText.includes("Meets the downstream schedule"));
assert.ok(awaitingText.includes("Needs a 48-hour window"));
assert.ok(awaitingText.includes("createCase"));
assert.ok(awaitingText.includes("第 1 轮"));
assert.equal(findData(awaitingNodes, "data-sa-approve", "agreement").props.disabled, false);

// 2b) busy disables approve/reject/revoke.
const busyCase = internal.SuperagentPanelView({ state: awaitingMode, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: true, revokeConfirm: false, handlers });
const busyNodes = nodesOf(busyCase);
assert.equal(findData(busyNodes, "data-sa-approve", "agreement").props.disabled, true);
assert.equal(findData(busyNodes, "data-sa-reject").props.disabled, true);
assert.equal(findData(busyNodes, "data-sa-revoke-request").props.disabled, true);

// 2c) revoke second confirmation.
const revokeView = internal.SuperagentPanelView({ state: awaitingMode, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, revokeConfirm: true, handlers });
const revokeNodes = nodesOf(revokeView);
assert.ok(hasData(revokeNodes, "data-sa-revoke-confirm"));
assert.ok(hasData(revokeNodes, "data-sa-revoke-confirm-button"));
assert.ok(hasData(revokeNodes, "data-sa-revoke-cancel"));
assert.ok(!hasData(revokeNodes, "data-sa-revoke-request"));
assert.ok(textOf(revokeView).includes("已发送的消息不会撤回"));

// 3) target role: read-only — no approve/reject/revoke/new-case/create.
const targetCaseState = { ok: true, self: targetState.self, role: "target", case: makeCase(), candidates: [] };
const targetView = internal.SuperagentPanelView({ state: targetCaseState, sessionId: "a", t: tzh, form: baseForm, error: "", busy: false, revokeConfirm: false, handlers });
const targetNodes = nodesOf(targetView);
const targetText = textOf(targetView);
assert.ok(hasData(targetNodes, "data-sa-case"));
assert.ok(!hasData(targetNodes, "data-sa-approve"), "target must not get approve");
assert.ok(!hasData(targetNodes, "data-sa-reject"), "target must not get reject");
assert.ok(!hasData(targetNodes, "data-sa-revoke-request"), "target must not get revoke");
assert.ok(!hasData(targetNodes, "data-sa-revoke-confirm"), "target must not get revoke confirm");
assert.ok(!hasData(targetNodes, "data-sa-new-case"), "target must not get new-case");
assert.ok(!hasData(targetNodes, "data-sa-create"), "target must not get create form");
assert.ok(targetText.includes("等待用户确认"));
assert.ok(targetText.includes("只有用户可以在 Superagent 面板中批准或拒绝"));
assert.ok(targetText.includes(pendingHash));

// 4) terminal case: no approve/revoke; new delegation entry returns to the form.
const confirmedCase = makeCase({
	status: "confirmed",
	pending: null,
	agreement: {
		kind: "agreement", proposalId: "P-1", hash: pendingHash, text: "Freeze the interface on 11/18; regression on 11/19–20.",
		conditions: "Only bug fixes during regression", acceptedBy: ["A", "B"], createdAt: 1_700_000_200_000,
		userDecision: { decision: "approved", at: 1_700_000_300_000 },
	},
});
const terminalState = { ok: true, self: superState.self, role: "superagent", case: confirmedCase, candidates };
const terminalView = internal.SuperagentPanelView({ state: terminalState, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, revokeConfirm: false, handlers });
const terminalNodes = nodesOf(terminalView);
const terminalText = textOf(terminalView);
assert.ok(hasData(terminalNodes, "data-sa-new-case"), "terminal superagent case gets a new-delegation entry");
assert.ok(!hasData(terminalNodes, "data-sa-approve"));
assert.ok(!hasData(terminalNodes, "data-sa-reject"));
assert.ok(!hasData(terminalNodes, "data-sa-revoke-request"));
assert.ok(hasData(terminalNodes, "data-sa-agreement"));
assert.ok(terminalText.includes("已确认"), "terminal status pill is shown");
assert.ok(terminalText.includes("你已批准"));
assert.ok(terminalText.includes("已批准"));
assert.ok(!hasData(terminalNodes, "data-sa-pending"), "terminal case has no pending box");

const terminalFormView = internal.SuperagentPanelView({
	state: terminalState, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, revokeConfirm: false, showNewForm: true, handlers,
});
const terminalFormNodes = nodesOf(terminalFormView);
assert.ok(hasData(terminalFormNodes, "data-sa-form"), "new delegation form replaces the terminal case");
assert.ok(hasData(terminalFormNodes, "data-sa-back"), "form can return to the terminal case");
assert.ok(!hasData(terminalFormNodes, "data-sa-new-case"));
assert.equal(findData(terminalFormNodes, "data-sa-create").props.disabled, true);

// 5) error / initial loading / no-access branches.
{
	const errorView = internal.SuperagentPanelView({ state: null, sessionId: "sa", t: tzh, form: baseForm, error: "boom", busy: false, handlers });
	const errorNodes = nodesOf(errorView);
	assert.ok(hasData(errorNodes, "data-sa-overlay"));
	assert.ok(textOf(errorView).includes("boom"));
	assert.ok(errorNodes.some((node) => node.props && node.props.role === "alert"));
	const loadingView = internal.SuperagentPanelView({ state: null, sessionId: "sa", t: tzh, form: baseForm, error: "", busy: false, handlers });
	assert.ok(textOf(loadingView).includes("正在加载委托状态"));
	const noAccess = internal.SuperagentPanelView({ state: normalState, sessionId: "n", t: tzh, form: baseForm, error: "", busy: false, handlers });
	assert.ok(textOf(noAccess).includes("当前会话不是 Superagent 协调会话"));
}

// 6) English rendering uses the English dictionary without fallback keys.
{
	const view = internal.SuperagentPanelView({
		state: awaitingMode, sessionId: "sa", t: ten, form: baseForm, error: "", busy: false, revokeConfirm: false, handlers,
	});
	const text = textOf(view);
	assert.ok(text.includes("Awaiting your decision"));
	assert.ok(text.includes("Approve agreement"));
	assert.ok(!text.includes("case.pending.approve"));
}

// ── live component harness ─────────────────────────────────────────────────
// A tiny hook runtime runs the registered dock/overlay components with fake
// timers and a mock Remote. This covers the handlers (not just pure views):
// form → create → approve → terminal → new delegation → revoke, target
// read-only, Escape/scrim close, role=null dock hide, auto-close, timer
// cleanup, reject, and a no-remote application.
async function runLiveComponentChecks() {
	const realSetInterval = globalThis.setInterval;
	const realClearInterval = globalThis.clearInterval;
	let timerSeq = 0;
	const timers = new Map();
	globalThis.setInterval = (fn, ms) => {
		const id = ++timerSeq;
		timers.set(id, { fn, ms, cleared: false });
		return id;
	};
	globalThis.clearInterval = (id) => {
		const timer = timers.get(id);
		if (timer) timer.cleared = true;
	};
	const activeTimers = (ms) => [...timers.values()].filter((timer) => !timer.cleared && timer.ms === ms);
	const runTimers = (ms) => { for (const timer of activeTimers(ms)) timer.fn(); };
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

	// Hook dispatcher shared by the live components.
	let currentInstance = null;
	let hookIndex = 0;
	let pendingEffects = [];
	const instances = new Map();
	const requireCurrent = () => {
		if (currentInstance === null) throw new Error("hook called outside a live component render");
		return currentInstance;
	};
	const useHook = (type, factory) => {
		const instance = requireCurrent();
		const index = hookIndex++;
		if (index >= instance.hooks.length) instance.hooks.push({ type, ...factory() });
		const hook = instance.hooks[index];
		if (hook.type !== type) throw new Error(`hook order mismatch at ${index}: ${hook.type} vs ${type}`);
		return hook;
	};
	fakeReact.useSyncExternalStore = (subscribe, getSnapshot) => {
		const instance = requireCurrent();
		const hook = useHook("sync", () => ({ subscribed: false, unsubscribe: null }));
		if (!hook.subscribed) {
			hook.subscribed = true;
			hook.unsubscribe = subscribe(() => { instance.dirty = true; });
		}
		return getSnapshot();
	};
	fakeReact.useState = (initial) => {
		const instance = requireCurrent();
		const hook = useHook("state", () => ({ value: typeof initial === "function" ? initial() : initial }));
		const setValue = (next) => {
			const value = typeof next === "function" ? next(hook.value) : next;
			if (Object.is(value, hook.value)) return;
			hook.value = value;
			instance.dirty = true;
		};
		return [hook.value, setValue];
	};
	fakeReact.useRef = (initial) => useHook("ref", () => ({ current: initial }));
	fakeReact.useEffect = (fn, deps) => {
		const hook = useHook("effect", () => ({ init: true, deps: undefined, cleanup: null }));
		pendingEffects.push({ hook, fn, deps });
	};

	function renderInstance(instance) {
		instance.dirty = false;
		hookIndex = 0;
		pendingEffects = [];
		const previous = currentInstance;
		currentInstance = instance;
		try {
			instance.tree = instance.component(instance.props);
		} finally {
			currentInstance = previous;
		}
		const effects = pendingEffects;
		pendingEffects = [];
		for (const { hook, fn, deps } of effects) {
			const changed = hook.init
				|| !deps
				|| !hook.deps
				|| deps.length !== hook.deps.length
				|| deps.some((value, index) => !Object.is(value, hook.deps[index]));
			if (!changed) continue;
			if (typeof hook.cleanup === "function") {
				try { hook.cleanup(); } catch { /* cleanup isolation */ }
			}
			hook.init = false;
			hook.deps = deps;
			const cleanup = fn();
			hook.cleanup = typeof cleanup === "function" ? cleanup : null;
		}
	}

	function mount(key, component, props) {
		const instance = { key, component, props, hooks: [], dirty: true, tree: null };
		instances.set(key, instance);
		renderInstance(instance);
		return instance;
	}

	function unmount(key) {
		const instance = instances.get(key);
		if (!instance) return;
		for (const hook of instance.hooks) {
			if (hook.type === "effect" && typeof hook.cleanup === "function") {
				try { hook.cleanup(); } catch { /* cleanup isolation */ }
				hook.cleanup = null;
			}
			if (hook.type === "sync" && typeof hook.unsubscribe === "function") {
				try { hook.unsubscribe(); } catch { /* */ }
				hook.unsubscribe = null;
			}
		}
		instances.delete(key);
	}

	async function flush() {
		let idle = 0;
		for (let attempt = 0; attempt < 80; attempt += 1) {
			await sleep(0);
			const dirty = [...instances.values()].filter((instance) => instance.dirty);
			if (dirty.length === 0) {
				idle += 1;
				if (idle >= 3) break;
				continue;
			}
			idle = 0;
			for (const instance of dirty) renderInstance(instance);
		}
	}

	function expand(node) {
		if (node === null || node === undefined || node === false) return node;
		if (Array.isArray(node)) return node.map(expand);
		if (typeof node !== "object") return node;
		if (typeof node.type === "function") {
			const previous = currentInstance;
			currentInstance = null;
			try {
				return expand(node.type(node.props));
			} finally {
				currentInstance = previous;
			}
		}
		if (node.type === fakeReact.Fragment) return expand(node.children);
		return { ...node, children: (node.children || []).map(expand) };
	}

	function treeOf(key) {
		const instance = instances.get(key);
		assert.ok(instance, `no mounted instance ${key}`);
		return expand(instance.tree);
	}

	function findNode(tree, predicate) {
		return nodesOf(tree).find(predicate);
	}
	function dataNode(tree, name, value) {
		return findNode(tree, (node) => node.props && Object.prototype.hasOwnProperty.call(node.props, name)
			&& (value === undefined || node.props[name] === value));
	}
	function attrOf(tree, name, value) {
		const node = dataNode(tree, name, value);
		return node && node.props ? node.props[name] : undefined;
	}
	function click(tree, name, value) {
		const node = dataNode(tree, name, value);
		assert.ok(node, `missing clickable ${name}`);
		assert.equal(typeof node.props.onClick, "function", `${name} must have onClick`);
		node.props.onClick();
	}
	function fireKey(key) {
		for (const fn of [...(windowListeners.get("keydown") || [])]) {
			fn({ key, stopPropagation() {}, isComposing: false });
		}
	}
	const fireClick = (node) => node.props.onClick();

	// ── mock Host + Remote ────────────────────────────────────────────────
	const clone = (value) => JSON.parse(JSON.stringify(value));
	const liveCandidates = candidates;
	let caseCounter = 0;
	function makeTargets(ids) {
		return ids.map((sessionId, index) => {
			const candidate = liveCandidates.find((item) => item.sessionId === sessionId);
			return {
				ref: String.fromCharCode(65 + index),
				sessionId,
				title: candidate ? candidate.title : sessionId,
				cwd: candidate ? candidate.cwd : "",
				workspace: candidate ? candidate.workspace : "",
				archived: false,
				running: candidate ? candidate.running : false,
				sent: 0,
			};
		});
	}
	function makeLiveCase({ id, status = "active", pending = null, agreement = null, targetIds = ["a"], audit = [] } = {}) {
		caseCounter += 1;
		return {
			id: id || `C-${caseCounter}`,
			superagentSessionId: "sa",
			superagentTitle: "Coordinator",
			objective: "Reconcile the freeze date",
			constraints: "No code changes",
			status,
			createdAt: Date.now() - 60_000,
			updatedAt: Date.now(),
			expiresAt: Date.now() + 7_200_000,
			budget: { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 },
			usage: { rounds: 1, messagesSent: 1, perTarget: Object.fromEntries(makeTargets(targetIds).map((target) => [target.ref, 0])) },
			targets: makeTargets(targetIds),
			proposals: [],
			currentProposalId: null,
			agreement,
			pending,
			audit,
		};
	}

	const liveWorkspaces = [
		{ id: "w1", title: "Default", path: "C:\\alpha" },
		{ id: "w2", title: "Other", path: "C:\\beta" },
	];
	const liveSelf = { sessionId: "sa", title: "Coordinator", isSuperagent: true, workspaceId: "w1", workspace: "Default", cwd: "C:\\alpha" };
	let hostState = { ok: true, self: liveSelf, role: "superagent", case: null, candidates: clone(liveCandidates), workspaces: liveWorkspaces };
	const calls = [];
	remoteService.state = async (request) => {
		calls.push({ method: "state", request: clone(request) });
		return clone(hostState);
	};
	remoteService.createCase = async (request) => {
		calls.push({ method: "createCase", request: clone(request) });
		if (hostState.case && (hostState.case.status === "active" || hostState.case.status === "awaiting_user")) {
			return { ok: false, error: "CASE_ACTIVE", message: "already active" };
		}
		const targetsForCase = makeTargets(request.targetSessionIds);
		const created = makeLiveCase({
			status: "awaiting_user",
			targetIds: request.targetSessionIds,
			proposals: [{
				id: "P-1", round: 1, text: "Freeze the interface on 11/18.", conditions: "Only bug fixes", hash: "prop-hash-1",
				createdAt: Date.now(), status: "open", sentTo: targetsForCase.map((target) => target.ref),
				responses: { A: { response: "accept", reason: "ok", evidence: "ACCEPT", at: Date.now() } },
			}],
			pending: { kind: "agreement", proposalId: "P-1", hash: "agreement-hash-1", summary: "Freeze the interface on 11/18." },
			audit: [{ ts: Date.now(), actor: "user", action: "createCase", details: `targets=${request.targetSessionIds.join(",")}` }],
		});
		created.objective = request.objective;
		created.constraints = request.constraints || "";
		hostState = { ...hostState, case: clone(created), candidates: [] };
		return { ok: true, case: clone(created) };
	};
	remoteService.approveAgreement = async (request) => {
		calls.push({ method: "approveAgreement", request: clone(request) });
		if (!hostState.case || hostState.case.status !== "awaiting_user" || hostState.case.pending?.hash !== request.hash) {
			return { ok: false, error: "HASH_MISMATCH", message: "stale hash" };
		}
		const updated = clone(hostState.case);
		updated.status = "confirmed";
		updated.agreement = {
			kind: "agreement", proposalId: updated.pending.proposalId, hash: updated.pending.hash,
			text: updated.pending.summary, conditions: "Only bug fixes", acceptedBy: ["A", "B"], createdAt: Date.now(),
			userDecision: { decision: "approved", at: Date.now() },
		};
		updated.pending = null;
		updated.audit.push({ ts: Date.now(), actor: "user", action: "approveAgreement", details: request.hash });
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.rejectAgreement = async (request) => {
		calls.push({ method: "rejectAgreement", request: clone(request) });
		if (!hostState.case || hostState.case.status !== "awaiting_user" || hostState.case.pending?.hash !== request.hash) {
			return { ok: false, error: "HASH_MISMATCH", message: "stale hash" };
		}
		const updated = clone(hostState.case);
		updated.status = "rejected";
		updated.pending = null;
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.revokeCase = async (request) => {
		calls.push({ method: "revokeCase", request: clone(request) });
		if (!hostState.case) return { ok: false, error: "CASE_NOT_FOUND" };
		const updated = clone(hostState.case);
		updated.status = "revoked";
		updated.pending = null;
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.decideCaseRequest = async (request) => {
		pushCall("decideCaseRequest", request);
		const pendingRequest = hostState.caseRequest;
		if (!pendingRequest || pendingRequest.id !== request.requestId) return { ok: false, error: "CASE_REQUEST_NOT_FOUND", message: "gone" };
		if (request.decision === "annotate" && !(request.annotation || "").trim()) {
			return { ok: false, error: "ANNOTATION_REQUIRED", message: "annotation required" };
		}
		if (request.decision === "approve") {
			const created = makeLiveCase({ status: "active", targetIds: ["a"] });
			created.objective = pendingRequest.objective;
			created.constraints = pendingRequest.constraints || "";
			hostState = { ...hostState, case: clone(created), caseRequest: null, candidates: [] };
			return { ok: true, decision: "approve", requestId: pendingRequest.id, case: clone(created) };
		}
		hostState = { ...hostState, caseRequest: null };
		return { ok: true, decision: request.decision, requestId: pendingRequest.id, ...(request.annotation ? { annotation: request.annotation } : {}) };
	};
	// v0.2 secretary Remote methods (same response shape: {ok, case}).
	const pushCall = (method, request) => { calls.push({ method, request: clone(request) }); };
	remoteService.pauseCase = async (request) => {
		pushCall("pauseCase", request);
		const updated = clone(hostState.case);
		updated.status = "paused";
		updated.pausedReason = "user";
		updated.pending = null;
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.resumeCase = async (request) => {
		pushCall("resumeCase", request);
		const updated = clone(hostState.case);
		updated.status = "active";
		updated.pausedReason = null;
		updated.pending = null;
		if (typeof request.answer === "string" && request.answer !== "") {
			updated.audit.push({ ts: Date.now(), actor: "user", action: "resumeCase", details: request.answer });
		}
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.requestChanges = async (request) => {
		pushCall("requestChanges", request);
		if (!hostState.case || hostState.case.status !== "awaiting_user" || hostState.case.pending?.hash !== request.hash) {
			return { ok: false, error: "HASH_MISMATCH", message: "stale hash" };
		}
		const updated = clone(hostState.case);
		updated.status = "active";
		updated.pending = null;
		const revision = Array.isArray(updated.revisions) ? updated.revisions.at(-1) : null;
		if (revision) revision.userDecision = { decision: "changes_requested", at: Date.now(), feedback: request.feedback };
		updated.feedback = [...(Array.isArray(updated.feedback) ? updated.feedback : []), { at: Date.now(), revision: revision ? revision.revision : 1, decision: "changes_requested", text: request.feedback }];
		updated.audit.push({ ts: Date.now(), actor: "user", action: "requestChanges", details: request.feedback });
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.addTargets = async (request) => {
		pushCall("addTargets", request);
		const updated = clone(hostState.case);
		for (const id of request.targetSessionIds || []) {
			const candidate = liveCandidates.find((item) => item.sessionId === id);
			updated.targets = [...(updated.targets || []), {
				ref: String.fromCharCode(65 + updated.targets.length),
				sessionId: id,
				title: candidate ? candidate.title : id,
				origin: "user",
				role: "target",
				workspace: candidate ? candidate.workspace : "",
				cwd: candidate ? candidate.cwd : "",
				archived: false,
				running: false,
				sent: 0,
			}];
		}
		updated.audit.push({ ts: Date.now(), actor: "user", action: "addTargets", details: request.targetSessionIds.join(",") });
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.removeParticipant = async (request) => {
		pushCall("removeParticipant", request);
		const updated = clone(hostState.case);
		updated.targets = (updated.targets || []).filter((target) => target.sessionId !== request.sessionId);
		updated.audit.push({ ts: Date.now(), actor: "user", action: "removeParticipant", details: request.sessionId });
		hostState = { ...hostState, case: updated };
		return { ok: true, case: clone(updated) };
	};
	remoteService.upgradeCase = async (request) => {
		pushCall("upgradeCase", request);
		const legacy = clone(hostState.case);
		const upgraded = secCase({
			id: legacy.id,
			objective: legacy.objective,
			constraints: legacy.constraints || "",
			status: "active",
			targets: (legacy.targets || []).map((target) => ({ ...target, origin: "user", role: "target" })),
			proposals: legacy.proposals || [],
			audit: legacy.audit || [],
		});
		hostState = { ...hostState, case: clone(upgraded) };
		return { ok: true, case: clone(upgraded) };
	};

	const liveT = (key) => (localeRegs[0].dictionaries.zh[key] ?? key);
	const overlay = overlayRegistration.component;
	const dock = dockRegistration.component;

	// ── scenario 1: form → create → approve → new delegation → revoke ─────
	async function scenarioSuperagent() {
		hostState = { ok: true, self: liveSelf, role: "superagent", case: null, candidates: clone(liveCandidates), workspaces: liveWorkspaces };
		mount("overlay", overlay, {});
		mount("dock", dock, { sessionId: "sa" });
		await flush();
		let tree = treeOf("dock");
		assert.ok(dataNode(tree, "data-sa-dock", "superagent"), "dock appears for a superagent session");
		click(tree, "data-sa-open");
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-form"), "panel opens on the form");
	assert.ok(textOf(tree).includes("已选 0/16 个用户会话"), "interpolated hint in live render");
		assert.equal(activeTimers(4000).length, 1, "overlay opens one 4s poll timer");

		let search = findNode(tree, (node) => node.type === "input" && node.props.type === "search");
		search.props.onChange({ target: { value: "beta" } });
		await flush();
		tree = treeOf("overlay");
		assert.equal(nodesOf(tree).filter((node) => node.props && node.props["data-sa-candidate"]).length, 1);
		search = findNode(tree, (node) => node.type === "input" && node.props.type === "search");
		search.props.onChange({ target: { value: "" } });
		await flush();

		tree = treeOf("overlay");
		const candidateA = findNode(tree, (node) => node.props && node.props["data-sa-candidate"] === "a");
		findNode(candidateA, (node) => node.type === "input" && node.props.type === "checkbox").props.onChange();
		await flush();
		tree = treeOf("overlay");
		findNode(tree, (node) => node.type === "textarea" && node.props.id === "sa-objective").props.onChange({ target: { value: "Reconcile the freeze date" } });
		await flush();
		tree = treeOf("overlay");
		findNode(tree, (node) => node.type === "textarea" && node.props.id === "sa-constraints").props.onChange({ target: { value: "No code changes" } });
		await flush();
		tree = treeOf("overlay");
		const createButton = dataNode(tree, "data-sa-create");
		assert.equal(createButton.props.disabled, false, "create enables with a target and objective");
		createButton.props.onClick();
		await flush();
		tree = treeOf("overlay");
		const createCall = calls.filter((call) => call.method === "createCase").at(-1);
		assert.ok(createCall, "createCase invoked");
		assert.deepEqual(createCall.request, {
			superagentSessionId: "sa",
			targetSessionIds: ["a"],
			objective: "Reconcile the freeze date",
			constraints: "No code changes",
			acceptanceCriteria: [],
			allowCreateSessions: true,
			workerPermission: "workspace-write",
			workerWorkspaceId: "w1",
		});
		assert.ok(dataNode(tree, "data-sa-case"), "case replaces the form after create");
		assert.ok(dataNode(tree, "data-sa-pending", "agreement"), "pending agreement shown");
		assert.ok(dataNode(tree, "data-sa-approve", "agreement"), "approve button shown to superagent");
		assert.ok(textOf(tree).includes("agreement-hash-1"));

		click(tree, "data-sa-approve", "agreement");
		await flush();
		const approveCall = calls.filter((call) => call.method === "approveAgreement").at(-1);
		assert.ok(approveCall, "approveAgreement invoked");
		assert.deepEqual(approveCall.request, { caseId: hostState.case.id, hash: "agreement-hash-1" });
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-new-case"), "terminal case offers a new delegation");
		assert.ok(!dataNode(tree, "data-sa-approve"), "approve button gone after confirmation");
		assert.ok(textOf(tree).includes("你已批准"));

		click(tree, "data-sa-new-case");
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-form"), "new delegation form opens from terminal state");
		assert.ok(dataNode(tree, "data-sa-back"), "form has a back button");
		click(tree, "data-sa-back");
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-case"), "back returns to the terminal case");
		assert.ok(dataNode(tree, "data-sa-new-case"), "terminal case still offers a new delegation");
		click(tree, "data-sa-new-case");
		await flush();
		tree = treeOf("overlay");
		const candidateA2 = findNode(tree, (node) => node.props && node.props["data-sa-candidate"] === "a");
		findNode(candidateA2, (node) => node.type === "input" && node.props.type === "checkbox").props.onChange();
		await flush();
		tree = treeOf("overlay");
		findNode(tree, (node) => node.type === "textarea" && node.props.id === "sa-objective").props.onChange({ target: { value: "Second delegation" } });
		await flush();
		tree = treeOf("overlay");
		dataNode(tree, "data-sa-create").props.onClick();
		await flush();
		tree = treeOf("overlay");
		const secondCreate = calls.filter((call) => call.method === "createCase").at(-1);
		assert.equal(secondCreate.request.objective, "Second delegation");
		assert.ok(dataNode(tree, "data-sa-case", hostState.case.id), "second case replaces the form");
		assert.ok(!dataNode(tree, "data-sa-form"), "form hidden after second create");
		assert.ok(dataNode(tree, "data-sa-pending", "agreement"), "second case is awaiting user");

		click(tree, "data-sa-revoke-request");
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-revoke-confirm-button"));
		assert.equal(calls.some((call) => call.method === "revokeCase"), false, "first revoke click must not call the Host");
		click(tree, "data-sa-revoke-confirm-button");
		await flush();
		tree = treeOf("overlay");
		assert.deepEqual(calls.filter((call) => call.method === "revokeCase").at(-1).request, { caseId: hostState.case.id });
		assert.ok(dataNode(tree, "data-sa-new-case"), "revoked case also offers a new delegation");
		assert.ok(textOf(tree).includes("本次委托已撤销"));

		fireKey("Escape");
		await flush();
		assert.equal(internal.getPanelState().open, false, "Escape closes the panel");
		assert.equal(activeTimers(4000).length, 0, "closing the overlay clears the 4s timer");
		unmount("overlay");
		unmount("dock");
	assert.equal(activeTimers(3000).length, 0, "unmounting the dock clears its 3s timer");
	}

	// ── scenario 2: target read-only, then case ends and panel closes ─────
	async function scenarioTarget() {
		hostState = {
			ok: true,
			self: { sessionId: "a", title: "Alpha", isSuperagent: false },
			role: "target",
			case: makeLiveCase({
				status: "awaiting_user",
				targetIds: ["a", "b"],
				pending: { kind: "agreement", proposalId: "P-1", hash: "target-hash", summary: "Proposed terms" },
			}),
			candidates: [],
		};
		mount("overlay", overlay, {});
		mount("dock", dock, { sessionId: "a" });
		await flush();
		let tree = treeOf("dock");
		assert.ok(dataNode(tree, "data-sa-dock", "target"), "target dock appears while the case is live");
		click(tree, "data-sa-open");
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-case"), "target sees the case");
		assert.ok(!dataNode(tree, "data-sa-approve"), "target has no approve button");
		assert.ok(!dataNode(tree, "data-sa-reject"), "target has no reject button");
		assert.ok(!dataNode(tree, "data-sa-revoke-request"), "target has no revoke button");
		assert.ok(!dataNode(tree, "data-sa-new-case"), "target has no new-case entry");
		assert.ok(textOf(tree).includes("等待用户确认"));
		assert.ok(textOf(tree).includes("target-hash"));

		const scrim = dataNode(tree, "data-sa-overlay");
		scrim.props.onMouseDown({ target: scrim, currentTarget: scrim });
		await flush();
		assert.equal(internal.getPanelState().open, false, "scrim click closes the panel");

		click(treeOf("dock"), "data-sa-open");
		await flush();
		hostState = { ok: true, self: { sessionId: "a", title: "Alpha", isSuperagent: false }, role: null, case: null, candidates: [] };
		runTimers(4000);
		await flush();
		assert.equal(internal.getPanelState().open, false, "target overlay closes when the case ends");
		assert.equal(dataNode(treeOf("dock"), "data-sa-dock"), undefined, "dock disappears when role becomes null");
	runTimers(3000);
		await flush();
		assert.equal(dataNode(treeOf("dock"), "data-sa-dock"), undefined, "dock stays hidden after the host poll");
		unmount("overlay");
		unmount("dock");
	}

	// ── scenario 2b: reject path ──────────────────────────────────────────
	async function scenarioReject() {
		hostState = {
			ok: true,
			self: { sessionId: "sa", title: "Coordinator", isSuperagent: true },
			role: "superagent",
			case: makeLiveCase({
				status: "awaiting_user",
				targetIds: ["a", "b"],
				pending: { kind: "agreement", proposalId: "P-1", hash: "reject-hash", summary: "Proposed terms" },
			}),
			candidates: clone(liveCandidates),
		};
		mount("overlay", overlay, {});
		mount("dock", dock, { sessionId: "sa" });
		await flush();
		click(treeOf("dock"), "data-sa-open");
		await flush();
		let tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-reject"), "reject button shown to superagent");
		fireClick(dataNode(tree, "data-sa-reject"));
		await flush();
		const rejectCall = calls.filter((call) => call.method === "rejectAgreement").at(-1);
		assert.ok(rejectCall, "rejectAgreement invoked");
		assert.equal(rejectCall.request.hash, "reject-hash");
		tree = treeOf("overlay");
		assert.ok(textOf(tree).includes("你已拒绝本次协议"));
		assert.ok(dataNode(tree, "data-sa-new-case"), "rejected case also offers a new delegation");
		unmount("overlay");
		unmount("dock");
	}

	// ── scenario 2b2: v0.2 secretary UI callbacks over the live harness ────
	async function scenarioSecretary() {
		const secId = "C-20261225-SEC1";
		const deliveryRev = clone(secDeliveryRevision);
		const base = secCase({ id: secId, targets: secTargets, revisions: [deliveryRev] });
		hostState = {
			ok: true,
			self: liveSelf,
			role: "superagent",
			case: clone(base),
			candidates: [{ sessionId: "d", title: "Delta", workspace: "w1", cwd: "C:\\delta", selectable: true, sameWorkspace: true, running: false, archived: false, blank: false }],
			workspaces: liveWorkspaces,
		};
		mount("overlay", overlay, {});
		internal.openPanel("sa");
		await flush();
		let tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-case-mode", "secretary"), "secretary panel renders");
		assert.equal(hasData(nodesOf(tree), "data-sa-budget"), false);

		// Pause -> paused card -> resume.
		click(tree, "data-sa-pause-case");
		await flush();
		let call = calls.at(-1);
		assert.deepEqual(call, { method: "pauseCase", request: { caseId: secId } });
		tree = treeOf("overlay");
		assert.equal(dataNode(tree, "data-sa-paused").props["data-sa-paused-reason"], "user");
		click(tree, "data-sa-resume");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "resumeCase", request: { caseId: secId } });
		tree = treeOf("overlay");
		assert.equal(dataNode(tree, "data-sa-case-mode", "secretary").props["data-sa-status"], "active");

		// Add a user session, then remove another.
		findNode(tree, (node) => node.props && node.props["data-sa-add-target-select"] !== undefined)
			.props.onChange({ target: { value: "d" } });
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-add-target");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "addTargets", request: { caseId: secId, targetSessionIds: ["d"] } });
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-target", "D"), "added participant appears in the list");
		click(tree, "data-sa-remove-target", "a");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "removeParticipant", request: { caseId: secId, sessionId: "a" } });
		tree = treeOf("overlay");
		assert.equal(dataNode(tree, "data-sa-target", "A"), undefined, "removed participant disappears");

		// Delivery: empty feedback cannot request changes; feedback + hash reach the Host.
		const delivery = clone(hostState.case);
		delivery.status = "awaiting_user";
		delivery.pending = { kind: "delivery", hash: "delivery-hash-1", revision: 1, summary: "Delivered the checklist and evidence" };
		delivery.revisions = [clone(deliveryRev)];
		delivery.revision = 1;
		hostState = { ...hostState, case: delivery };
		runTimers(4000);
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-pending", "delivery"));
		assert.equal(textOf(dataNode(tree, "data-sa-pending-hash")).trim(), "delivery-hash-1");
		const beforeChanges = calls.filter((item) => item.method === "requestChanges").length;
		click(tree, "data-sa-request-changes");
		await flush();
		tree = treeOf("overlay");
		assert.equal(calls.filter((item) => item.method === "requestChanges").length, beforeChanges, "empty feedback does not call the Host");
		assert.ok(textOf(tree).includes("退回修改需要填写反馈"));
		findNode(tree, (node) => node.props && node.props["data-sa-delivery-feedback"] !== undefined)
			.props.onChange({ target: { value: "Please add AC3 evidence" } });
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-request-changes");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "requestChanges", request: { caseId: secId, hash: "delivery-hash-1", feedback: "Please add AC3 evidence" } });
		tree = treeOf("overlay");
		assert.equal(dataNode(tree, "data-sa-case-mode", "secretary").props["data-sa-status"], "active");
		assert.equal(dataNode(tree, "data-sa-pending"), undefined, "request-changes returns to active");

		// Accept delivery (hash-bound approveAgreement).
		const delivery2 = clone(hostState.case);
		delivery2.status = "awaiting_user";
		delivery2.pending = { kind: "delivery", hash: "delivery-hash-2", revision: 1, summary: "Delivered again" };
		delivery2.revisions = [{ ...clone(deliveryRev), hash: "delivery-hash-2" }];
		hostState = { ...hostState, case: delivery2 };
		runTimers(4000);
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-accept-delivery");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "approveAgreement", request: { caseId: secId, hash: "delivery-hash-2" } });
		tree = treeOf("overlay");
		assert.ok(textOf(tree).includes("你已验收通过"));
		assert.ok(dataNode(tree, "data-sa-new-case"));

		// Reject delivery carries optional feedback.
		const delivery3 = clone(secCase({ id: "C-20261225-SEC2", targets: secTargets, revisions: [{ ...clone(deliveryRev), hash: "delivery-hash-3" }] }));
		delivery3.status = "awaiting_user";
		delivery3.pending = { kind: "delivery", hash: "delivery-hash-3", revision: 1, summary: "Third delivery" };
		hostState = { ...hostState, case: delivery3 };
		runTimers(4000);
		await flush();
		tree = treeOf("overlay");
		findNode(tree, (node) => node.props && node.props["data-sa-delivery-feedback"] !== undefined)
			.props.onChange({ target: { value: "Scope misses AC3" } });
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-reject-delivery");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "rejectAgreement", request: { caseId: "C-20261225-SEC2", hash: "delivery-hash-3", feedback: "Scope misses AC3" } });
		tree = treeOf("overlay");
		assert.ok(textOf(tree).includes("你已拒绝本次协议"));

		// Escalation: answer textarea + resumeCase.
		const escalation = secCase({
			id: "C-20261225-SEC3",
			status: "awaiting_user",
			pending: { kind: "escalation", question: "Which rollout order?", options: ["beta first", "stable first"], reason: "two options conflict" },
		});
		hostState = { ...hostState, case: escalation };
		runTimers(4000);
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-pending", "escalation"));
		findNode(tree, (node) => node.props && node.props["data-sa-pending-answer"] !== undefined)
			.props.onChange({ target: { value: "beta first" } });
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-resume");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "resumeCase", request: { caseId: "C-20261225-SEC3", answer: "beta first" } });
		tree = treeOf("overlay");
		assert.equal(dataNode(tree, "data-sa-case-mode", "secretary").props["data-sa-status"], "active");

		// Legacy case: budget/TTL + upgrade button; one click upgrades to secretary.
		const legacy = makeLiveCase({
			id: "C-LEGACY-9",
			status: "awaiting_user",
			targetIds: ["a"],
			pending: { kind: "agreement", proposalId: "P-1", hash: "legacy-hash", summary: "Legacy agreement" },
			audit: [],
		});
		hostState = { ok: true, self: liveSelf, role: "superagent", case: legacy, candidates: [], workspaces: liveWorkspaces };
		runTimers(4000);
		await flush();
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-case-mode", "legacy"));
		assert.ok(dataNode(tree, "data-sa-budget"), "legacy keeps its budget block");
		assert.ok(textOf(tree).includes("按新规则继续"));
		click(tree, "data-sa-upgrade-case");
		await flush();
		call = calls.at(-1);
		assert.deepEqual(call, { method: "upgradeCase", request: { caseId: "C-LEGACY-9" } });
		tree = treeOf("overlay");
		assert.ok(dataNode(tree, "data-sa-case-mode", "secretary"), "upgrade switches to the secretary panel");
		assert.equal(hasData(nodesOf(tree), "data-sa-budget"), false, "upgraded case drops the budget UI");
		unmount("overlay");
		internal.closePanel();
	}

	// ── scenario 2d: SA-initiated Case request auto-opens the approval modal ──
	async function scenarioCaseRequest() {
		const makeRequest = (id) => ({
			id, requestId: id, status: "pending", createdAt: Date.now(),
			superagentSessionId: "sa", sessionTitle: "Coordinator",
			objective: "只读盘点并列出风险", constraints: "不改文件",
			acceptanceCriteria: ["列出相关文件", "列出风险"],
			targets: [{ sessionId: "a", title: "Alpha", workspace: "Default" }],
			allowCreateSessions: false, workerPermission: "workspace-write",
			workerWorkspaceId: "w1", workerWorkspaceTitle: "Default",
			maxGoalRounds: 1000000, reason: "需要读取参考文件后继续",
		});
		internal.autoOpenedCaseRequests.delete("req-1");
		internal.autoOpenedCaseRequests.delete("req-2");
		hostState = { ok: true, self: liveSelf, role: "superagent", case: null, caseRequest: makeRequest("req-1"), candidates: clone(liveCandidates), workspaces: liveWorkspaces };
		mount("overlay", overlay, {});
		mount("dock", dock, { sessionId: "sa" });
		await flush();
		await flush();
		assert.equal(internal.getPanelState().open, true, "a pending Case request auto-opens the approval panel");
		let tree = treeOf("overlay");
		assert.equal(attrOf(tree, "data-sa-case-request"), "req-1", "request modal shows the request id");
		assert.ok(textOf(tree).includes("Superagent 请求发起 Case"));
		assert.ok(textOf(tree).includes("只读盘点并列出风险"));
		assert.ok(textOf(tree).includes("需要读取参考文件后继续"));
		assert.ok(textOf(tree).includes("Alpha"));
		assert.ok(dataNode(tree, "data-sa-case-request-approve"), "approve button");
		assert.ok(dataNode(tree, "data-sa-case-request-annotate"), "annotate button");
		assert.ok(dataNode(tree, "data-sa-case-request-reject"), "reject button");
		assert.equal(dataNode(tree, "data-sa-case-request", "req-1")?.props?.className.includes("sa-body"), true);
		let dockTree = treeOf("dock");
		assert.equal(attrOf(dockTree, "data-sa-attention"), "true", "dock shows approval attention");
		assert.equal(attrOf(dockTree, "data-sa-has-case-request"), "true");
		assert.ok(textOf(dockTree).includes("待你批示"));

		// Closing without deciding keeps the request pending and does not auto-reopen on the next poll.
		fireKey("Escape");
		await flush();
		assert.equal(internal.getPanelState().open, false, "Escape closes the request modal without deciding");
		runTimers(3000);
		await flush();
		assert.equal(internal.getPanelState().open, false, "same request is not auto-opened twice");
		assert.equal(attrOf(treeOf("dock"), "data-sa-attention"), "true", "dock still asks for approval");

		// Reopen from the dock; annotate without text is rejected client-side.
		click(treeOf("dock"), "data-sa-open");
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-case-request-annotate");
		await flush();
		tree = treeOf("overlay");
		assert.ok(textOf(tree).includes("选择「批注修改」时请填写批注。"), "annotation is required for annotate");
		assert.equal(calls.filter((call) => call.method === "decideCaseRequest").length, 0, "no Host decision without annotation");
		const annotationField = dataNode(tree, "data-sa-case-request-annotation");
		annotationField.props.onChange({ target: { value: "加上回滚方案" } });
		await flush();
		tree = treeOf("overlay");
		click(tree, "data-sa-case-request-annotate");
		await flush();
		const annotateCall = calls.filter((call) => call.method === "decideCaseRequest").at(-1);
		assert.deepEqual(annotateCall?.request, { requestId: "req-1", decision: "annotate", annotation: "加上回滚方案" });
		assert.equal(internal.getPanelState().open, false, "annotate closes the request modal");
		assert.equal(hostState.caseRequest, null);
		assert.equal(hostState.case, null, "annotate creates no Case");

		// A revised request gets a new id and auto-opens again; approve creates the Case.
		hostState = { ...hostState, caseRequest: makeRequest("req-2") };
		runTimers(3000);
		await flush();
		await flush();
		assert.equal(internal.getPanelState().open, true, "a new request id auto-opens again");
		tree = treeOf("overlay");
		click(tree, "data-sa-case-request-approve");
		await flush();
		const approveCall = calls.filter((call) => call.method === "decideCaseRequest").at(-1);
		assert.deepEqual(approveCall?.request, { requestId: "req-2", decision: "approve" });
		assert.equal(internal.getPanelState().open, false, "approve closes the request modal");
		assert.equal(hostState.case?.status, "active");
		assert.equal(hostState.caseRequest, null);
		unmount("overlay");
		unmount("dock");
	}

	// ── scenario 2c: shared marks drive trailing/leading/hover ────────────
	async function scenarioSidebarMarks() {
		let marksState = { sa: { isSuperagent: true, caseStatus: null, running: false, archived: false } };
		const marksCalls = [];
		remoteService.marks = async (request) => {
			marksCalls.push(request);
			return { ok: true, sessions: clone(marksState) };
		};
		mount("leading", leadingRegistration.component, { sessionId: "sa" });
		mount("tag", tagRegistration.component, { sessionId: "sa" });
		mount("hover", hoverRegistration.component, { sessionId: "sa" });
		await flush();
		assert.ok(marksCalls.length >= 1, "sidebar marks use the shared Remote poll");
		let tree = treeOf("tag");
		assert.ok(dataNode(tree, "data-sa-superagent-tag"), "idle Superagent row gets the compact star");
		assert.equal(attrOf(tree, "data-sa-live"), "false");
		assert.equal(attrOf(tree, "data-sa-state"), "idle");
		assert.ok(attrOf(tree, "title").includes("空闲"));
		assert.equal(textOf(tree), "", "trailing star has no visible text");
		assert.ok(dataNode(treeOf("leading"), "data-sa-superagent-leading"), "idle leading cell also gets the brand dot");
		assert.equal(attrOf(treeOf("leading"), "data-sa-live"), "false");
		let hover = treeOf("hover");
		assert.ok(dataNode(hover, "data-sa-superagent-hover"));
		assert.ok(textOf(hover).includes("Superagent 协调会话"));
		assert.ok(textOf(hover).includes("空闲"));

		// Active Case: both marks go live and the trailing aria/title says 协商中.
		marksState = { sa: { isSuperagent: true, caseStatus: "active", running: false, archived: false } };
		runTimers(8000);
		await flush();
		tree = treeOf("tag");
		assert.equal(attrOf(tree, "data-sa-live"), "true");
		assert.equal(attrOf(tree, "data-sa-state"), "working");
		assert.ok(attrOf(tree, "aria-label").includes("协商中"));
		assert.equal(attrOf(treeOf("leading"), "data-sa-live"), "true");
		assert.equal(attrOf(treeOf("leading"), "data-sa-state"), "working");
		hover = treeOf("hover");
		assert.equal(attrOf(hover, "data-sa-live"), "true");
		assert.ok(textOf(hover).includes("协商中"));

		// Archived outranks active/running: quiet trailing, no leading mark, hover says archived.
		marksState = { sa: { isSuperagent: true, caseStatus: "active", running: true, archived: true } };
		runTimers(8000);
		await flush();
		tree = treeOf("tag");
		assert.equal(attrOf(tree, "data-sa-live"), "false");
		assert.equal(attrOf(tree, "data-sa-state"), "archived");
		assert.ok(attrOf(tree, "title").includes("已归档"));
		assert.equal(dataNode(treeOf("leading"), "data-sa-superagent-leading"), undefined, "archived row has no leading mark");
		hover = treeOf("hover");
		assert.equal(attrOf(hover, "data-sa-live"), "false");
		assert.ok(textOf(hover).includes("已归档"));
		assert.ok(!textOf(hover).includes("协商中"));

		unmount("leading");
		unmount("tag");
		unmount("hover");
		assert.equal(activeTimers(8000).length, 0, "last mark unmount stops the shared 8s poll");
	}

	// ── scenario 3: apply with no remote is graceful ──────────────────────
	async function scenarioNoRemote() {
		globalThis.window.__ModuleLoader__.loaded = null;
		await import(`${pathToFileURL(clientPath).href}?noremote=${Date.now()}`);
		const localDefinition = globalThis.window.__ModuleLoader__.loaded;
		const localClient = localDefinition.factory((id) => {
			if (id === "react") return fakeReact;
			throw new Error(`unexpected require ${id}`);
		});
		const localSlots = [];
		const localLocale = {
			register(namespace, dictionaries) { localLocale.namespace = namespace; localLocale.dictionaries = dictionaries; return () => {}; },
			bind() { return (key) => localLocale.dictionaries?.zh?.[key] ?? key; },
		};
		const localCtx = {
			get(name) {
				if (name === "slots") return { inject(_slot, callback) { return callback(); }, register(definitionValue, component) { localSlots.push({ definition: definitionValue, component }); return () => {}; } };
				if (name === "locale") return localLocale;
				return undefined;
			},
			effect(fn) { fn(); return () => {}; },
		};
		await localClient.apply(localCtx);
		assert.equal(localSlots.length, 5, "no remote still registers all five slots");
		localClient._internal.openPanel("sa");
		mount("local-overlay", localSlots.find((entry) => entry.definition.name === "shell.overlay").component, {});
		await flush();
		const tree = treeOf("local-overlay");
		assert.ok(textOf(tree).includes("Superagent 服务不可用"), "no-remote overlay shows a clear error");
		assert.equal(typeof dataNode(tree, "data-sa-close").props.onClick, "function");
		unmount("local-overlay");
		localClient._internal.closePanel();
		assert.equal(activeTimers(4000).length, 0, "no-remote overlay timer cleaned up");
	}

	try {
		await scenarioSuperagent();
		await scenarioTarget();
		await scenarioReject();
		await scenarioSecretary();
		await scenarioCaseRequest();
		await scenarioSidebarMarks();
		await scenarioNoRemote();
		assert.deepEqual(windowListeners.get("keydown") || [], [], "all keydown listeners cleaned up");
	} finally {
		globalThis.setInterval = realSetInterval;
		globalThis.clearInterval = realClearInterval;
		for (const timer of timers.values()) timer.cleared = true;
	}
}

await runLiveComponentChecks();

console.log("client.smoke: OK");
console.log("  bundle: lib/client.js (window.__ModuleLoader__, React only, CSS tokens)");
	console.log("  remote: 1 contribution, 14 strict passthrough descriptors (state/marks/createCase/decideCaseRequest/approveAgreement/rejectAgreement/revokeCase/requestChanges/pauseCase/resumeCase/addTargets/removeParticipant/upgradeCase/createWorker)");
console.log("  slots: dock + overlay + sidebar.session.row.leading/trailing/hover (compact star + hover identity)");
console.log("  locale: zh/en key parity and required copy present");
console.log("  views: secretary form (acceptance/allow-create/workspace/permission), secretary panel (participants groups/add/remove/usage/goal), delivery/escalation/input_required/stalled/interrupted/paused pending, legacy budget/TTL/approval + upgrade, target/worker read-only, error/loading/no-access");
console.log("  tab: shared state model (working/awaiting/running → flow; paused/terminal/archived/idle → quiet); paused quiet; pending-aware copy; selected is static outline only");
console.log("  live: legacy create → approve → terminal → new delegation → revoke; reject; target read-only; secretary pause/resume, add/remove, delivery accept/request-changes/reject, escalation resume, legacy upgrade; marks live; no-remote");

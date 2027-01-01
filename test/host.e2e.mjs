#!/usr/bin/env node
/**
 * Isolated Host + real Web UI E2E for dsh-superagent-coordinator.
 *
 * Everything runs against a temporary DSH_HOME and a profile created from the
 * shipped `web` default profile; the user's desktop profile and ~/.dsh are never
 * touched. No model credentials are used: the target/coordinator Sessions are
 * created by sending one prompt and letting the turn fail with MISSING_CREDENTIAL
 * (the Sessions still exist and keep their preset). This is enough to exercise
 * the Superagent service, preset, client bundle, panel and Remote calls.
 *
 * What it covers:
 *   1. create isolated profile via `--from-default-profile web --dump-config`
 *   2. install this package with `tools/install-profile.mjs --strict`
 *   3. start the Host, capture logs; startup log lines are optional because this
 *      Host build has no ctx.logger, so tool registration is verified through the
 *      authenticated RPCs (agentPresets/list + pluginInventory/list) instead
 *   4. verify `agentPresets/list` (superagent, not broken), `pluginInventory/list`
 *      (superagent-tools active), Plugins page (2 components running), boot graph
 *      entry and client resource, and that the mode menu shows Superagent
 *   5. create a normal target Session and a Superagent coordinator Session
 *   6. open the dock/overlay, verify candidates come from Host state, create a Case
 *   7. verify the target's read-only panel (no approve/reject/revoke)
 *   8. revoke the Case; verify audit/state; verify `[data-sa-new-case]` returns to
 *      the candidate form; verify the target dock disappears
 *   9. stop and restart the Host with two PRE-SEEDED awaiting_user Cases in the
 *      temporary `$DSH_HOME/superagent/cases.json` (seeding is safe here; it is
 *      our throwaway home), then verify the pending UI:
 *        - coordinator A: wrong hash via RPC -> HASH_MISMATCH; UI error path when
 *          possible; then approve -> confirmed
 *        - target A: pending is read-only
 *        - coordinator B: reject -> rejected
 *        - target B: pending is read-only, dock disappears after rejection
 *  10. collect console errors/exceptions, screenshots, Host logs, RPC evidence
 *
 * Usage:
 *   node test/host.e2e.mjs [--keep] [--port <n>] [--home <dir>] [--results <dir>]
 *
 *   --keep       keep the temporary DSH_HOME (default: removed after success)
 *   --port <n>   base port (default: random 51300-51900; run B uses n+1)
 *   --home <dir> reuse/create an isolated DSH_HOME (must not be ~/.dsh)
 *   --results <dir> output directory for logs/screenshots/result.json
 *
 * This script needs a local DSH installation and a Chromium-based browser for
 * headless CDP; set DSH_NODE_EXECUTABLE, DSH_BIN and EDGE_PATH (see README /
 * tools/README.md).
 *   node test/host.e2e.mjs --port 51640 --results tmp/e2e
 *   node test/host.e2e.mjs --keep --port 51400
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdDecompressSync } from 'node:zlib';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
const PACKAGE_NAME = manifest.name;

const DSH_NODE = process.env.DSH_NODE_EXECUTABLE || '';
const DSH_BIN = process.env.DSH_BIN || '';
const EDGE = process.env.EDGE_PATH || '';
const DSH_VERSION = '0.3.0-rc.2';
const PROFILE_NAME = 'superagent-e2e';
const PROFILE_LABEL = 'Superagent 秘书';
const PROFILE_LABEL_EN = 'Superagent secretary';
const PROFILE_LABEL_ALIASES = [PROFILE_LABEL, PROFILE_LABEL_EN, 'Superagent 协调会话', 'Superagent coordinator'];
const TARGET_1 = 'E2E target';
const COORD_1 = 'E2E coordinator';
const TARGET_2 = 'E2E target 2';
const COORD_2 = 'E2E coordinator 2';
const COORD_3 = 'E2E coordinator 3';
const V02 = {
  target1: 'V02 target 1',
  target2: 'V02 target 2',
  d1: 'V02 delivery approve',
  d2: 'V02 delivery reject',
  esc: 'V02 escalation',
  input: 'V02 input required',
  stalled: 'V02 stalled',
  interrupted: 'V02 interrupted',
    legacyActive: 'V02 legacy active',
    legacyExpired: 'V02 legacy expired',
    reqApprove: 'V02 case request approve',
    reqReject: 'V02 case request reject',
    reqAnnotate: 'V02 case request annotate',
  };
const V02_SCREENSHOT_PREFIX = 'v02-';

function stampNow() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}
const STAMP = stampNow();

function parseArgs(argv) {
  const options = {
    keep: false, port: undefined, home: undefined, results: undefined, help: false, suite: 'all',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--keep') { options.keep = true; continue; }
    if (arg === '--legacy-only') { options.suite = 'legacy'; continue; }
    if (arg === '--v02-only') { options.suite = 'v02'; continue; }
    if (arg === '--port' || arg === '--home' || arg === '--results') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      if (arg === '--port') {
        const port = Number(value);
        if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('--port must be 1024-65534');
        options.port = port;
      } else if (arg === '--home') options.home = resolve(value);
      else options.results = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function usage() {
  process.stdout.write(`Usage: node test/host.e2e.mjs [--keep] [--port <n>] [--home <dir>] [--results <dir>] [--legacy-only | --v02-only]

Isolated DSH_HOME + Host + headless Edge E2E for ${PACKAGE_NAME}@${manifest.version}.
The desktop profile and ~/.dsh are never modified.
--legacy-only / --v02-only select the v0.1 regression flow or the v0.2 secretary flow.
`);
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`error: ${error.message}\n`);
  process.exit(2);
}
if (options.help) { usage(); process.exit(0); }
const missingEnv = [
  ['DSH_NODE_EXECUTABLE', DSH_NODE],
  ['DSH_BIN', DSH_BIN],
  ['EDGE_PATH', EDGE],
].filter(([, value]) => value === '').map(([name]) => name);
if (missingEnv.length > 0) {
  process.stderr.write(`error: set ${missingEnv.join(', ')} before running E2E\n`);
  process.stderr.write('Example:\n');
  process.stderr.write('  $env:DSH_NODE_EXECUTABLE = "<DSH executable>"\n');
  process.stderr.write('  $env:DSH_BIN = "<path-to>/dsh/lib/bin.js"\n');
  process.stderr.write('  $env:EDGE_PATH = "<msedge executable>"\n');
  process.exit(2);
}

const realDshHome = resolve(homedir(), '.dsh');
const tempHome = options.home ?? join(projectRoot, 'tmp', `e2e-home-${STAMP}`);
const resolvedTempHome = resolve(tempHome);
const resolvedUserHome = resolve(homedir());
if (
  resolvedTempHome === realDshHome
  || resolvedTempHome === resolvedUserHome
  || realDshHome.startsWith(`${resolvedTempHome}${sep}`)
  || resolvedUserHome.startsWith(`${resolvedTempHome}${sep}`)
) {
  process.stderr.write(`refusing unsafe --home ${tempHome}: it is or contains the user home or ~/.dsh\n`);
  process.exit(2);
}
const resultsDir = options.results ?? join(projectRoot, 'tmp', `e2e-results-${STAMP}`);
const screenshotsRoot = join(resultsDir, 'screenshots');
const legacyScreenshotsDir = join(screenshotsRoot, 'legacy');
let screenshotsDir = options.suite === 'legacy' ? screenshotsRoot : legacyScreenshotsDir;
const profileDir = join(tempHome, 'profiles', PROFILE_NAME);
const v02Home = join(projectRoot, 'tmp', `v02-e2e-home-${STAMP}`);
const v02ProfileDir = join(v02Home, 'profiles', PROFILE_NAME);
const edgeDirs = [];
let hostRun = null;
let page = null;
const startedAt = new Date().toISOString();
const checks = [];
const warnings = [];
const screenshots = [];
const tagDiags = [];
const notes = {};
let currentStage = 'startup';
let fatalError = null;

function addCheck(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? undefined : String(detail).slice(0, 2000) });
  if (!ok) throw new Error(`check failed: ${name}${detail === undefined ? '' : ` (${String(detail).slice(0, 800)})`}`);
  return true;
}
function softCheck(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? undefined : String(detail).slice(0, 2000) });
  return Boolean(ok);
}
function addWarning(message) {
  warnings.push(String(message));
}
function saveJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
function runSync(file, args, optionsForRun = {}) {
  return spawnSync(file, args, {
    encoding: 'utf8', windowsHide: true, timeout: 180000, ...optionsForRun,
  });
}
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function pollUntil(label, fn, timeoutMs = 20000, intervalMs = 350) {
  const started = Date.now();
  let last;
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn();
      lastError = undefined;
      if (last) return last;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`timeout waiting for ${label} after ${timeoutMs}ms; last=${JSON.stringify(last)}${lastError ? `; error=${lastError.message}` : ''}`);
}

// ── Host lifecycle ─────────────────────────────────────────────────────────

function hostLogsPath(label, kind) {
  return join(resultsDir, `${label}.${kind}.log`);
}

async function startHost(label, port, home = tempHome) {
  mkdirSync(resultsDir, { recursive: true });
  const env = {
    ...process.env,
    DSH_HOME: home,
    ELECTRON_RUN_AS_NODE: '1',
  };
  const child = spawn(DSH_NODE, [
    '--expose-internals', DSH_BIN,
    '--profile', PROFILE_NAME,
    '--no-open',
    '--port', String(port),
  ], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const run = {
    label, port, child, stdout: '', stderr: '', url: null, exited: false, exit: null,
    startedAt: Date.now(), home,
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    run.stdout += chunk;
    writeFileSync(hostLogsPath(label, 'out'), run.stdout, 'utf8');
  });
  child.stderr.on('data', (chunk) => {
    run.stderr += chunk;
    writeFileSync(hostLogsPath(label, 'err'), run.stderr, 'utf8');
  });
  child.on('exit', (code, signal) => {
    run.exited = true;
    run.exit = { code, signal };
  });
  writeFileSync(hostLogsPath(label, 'out'), '', 'utf8');
  writeFileSync(hostLogsPath(label, 'err'), '', 'utf8');

  const deadline = Date.now() + 70000;
  while (Date.now() < deadline) {
    const match = run.stdout.match(/dsh web:\s*(http:\/\/\S+)/);
    if (match !== null) { run.url = match[1]; break; }
    if (run.exited) {
      throw new Error(`Host ${label} exited before printing its URL (code=${run.exit?.code}); stderr=${run.stderr.slice(0, 1200)}`);
    }
    await sleep(250);
  }
  if (run.url === null) {
    throw new Error(`Host ${label} did not print a URL within 70s; stdin=${run.stdout.slice(-800)} stderr=${run.stderr.slice(-800)}`);
  }
  await sleep(2500);
  // HTTP readiness check through the token URL.
  let ready = false;
  for (let attempt = 0; attempt < 40 && !ready; attempt += 1) {
    try {
      const response = await fetch(run.url, { redirect: 'manual' });
      if (response.status < 500) ready = true;
    } catch { /* retry */ }
    if (!ready) await sleep(300);
  }
  if (!ready) throw new Error(`Host ${label} URL ${run.url} did not answer HTTP`);
  await sleep(1500);
  run.hostLogs = {
    serviceReady: /\[superagent\] service ready; state dir /.test(run.stdout + run.stderr),
    toolsRegistered: /\[superagent\] 7 coordinator tools registered in the superagent preset/.test(run.stdout + run.stderr),
    stderrNonEmpty: run.stderr.trim() !== '',
    stdoutTail: run.stdout.split(/\r?\n/).filter(Boolean).slice(-8),
    stderrTail: run.stderr.split(/\r?\n/).filter(Boolean).slice(-12),
  };
  return run;
}

function stopHost(run, label = run.label) {
  if (run === null) return;
  try {
    if (!run.exited) {
      spawnSync('taskkill', ['/PID', String(run.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  } catch { /* best effort */ }
  writeFileSync(hostLogsPath(label, 'out'), run.stdout, 'utf8');
  writeFileSync(hostLogsPath(label, 'err'), run.stderr, 'utf8');
}

async function waitForHostExit(run, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (!run.exited && Date.now() < deadline) await sleep(150);
}

// ── Browser / CDP ──────────────────────────────────────────────────────────

async function launchBrowser(url) {
  if (!existsSync(EDGE)) throw new Error(`Edge not found: ${EDGE} (set EDGE_PATH)`);
  const port = 9300 + Math.floor(Math.random() * 450);
  const profile = join(tmpdir(), `dsh-e2e-edge-${STAMP}-${port}`);
  edgeDirs.push(profile);
  mkdirSync(profile, { recursive: true });
  const child = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--remote-debugging-port=' + String(port),
    '--user-data-dir=' + profile, url,
  ], { stdio: 'ignore', windowsHide: true });

  let target;
  for (let attempt = 0; attempt < 100 && target === undefined; attempt += 1) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();
      target = list.find((entry) => entry.type === 'page' && entry.url.startsWith('http'));
    } catch { /* not up */ }
  }
  if (target === undefined) {
    try { child.kill(); } catch { /* */ }
    throw new Error('headless Edge did not expose a page target');
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', resolveOpen, { once: true });
    socket.addEventListener('error', rejectOpen, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const consoleErrors = [];
  const consoleWarnings = [];
  const exceptions = [];
  const logErrors = [];
  const networkRequests = [];
  const networkResponses = [];
  const marksBodies = [];
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error === undefined) entry.resolve(message.result);
      else entry.reject(new Error(JSON.stringify(message.error)));
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const text = (message.params.args ?? []).map((arg) => arg.value ?? arg.description ?? arg.type).join(' ');
      if (message.params.type === 'error' || message.params.type === 'assert') consoleErrors.push(text);
      else if (message.params.type === 'warning') consoleWarnings.push(text);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails ?? {};
      exceptions.push({
        text: String(details.exception?.description ?? details.text ?? 'exception').slice(0, 1500),
        url: details.url ?? null,
        line: details.lineNumber ?? null,
        column: details.columnNumber ?? null,
      });
    }
    if (message.method === 'Log.entryAdded') {
      const entry = message.params.entry ?? {};
      if (entry.level === 'error') logErrors.push({ text: String(entry.text ?? '').slice(0, 1500), url: entry.url ?? null });
    }
    if (message.method === 'Network.requestWillBeSent') {
      const request = message.params.request ?? {};
      if (/\/api\/superagent\//.test(request.url ?? '')) {
        networkRequests.push({
          requestId: message.params.requestId,
          url: request.url,
          method: request.method,
          postData: request.postData ?? null,
          ts: message.params.timestamp,
        });
      }
    }
    if (message.method === 'Network.responseReceived') {
      const response = message.params.response ?? {};
      if (/\/api\/superagent\//.test(response.url ?? '')) {
        const record = {
          requestId: message.params.requestId,
          url: response.url,
          status: response.status,
          mimeType: response.mimeType ?? null,
          ts: message.params.timestamp,
        };
        networkResponses.push(record);
        if (/\/api\/superagent\/marks(?:\?|$)/.test(response.url ?? '')) {
          void send('Network.getResponseBody', { requestId: message.params.requestId })
            .then((body) => {
              marksBodies.push({
                url: response.url,
                status: response.status,
                body: body?.body ?? null,
                base64Encoded: body?.base64Encoded === true,
              });
            })
            .catch(() => { /* body may be evicted; direct RPC below is authoritative */ });
        }
      }
    }
  });
  function send(method, params = {}) {
    nextId += 1;
    const id = nextId;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolveSend, rejectSend) => pending.set(id, { resolve: resolveSend, reject: rejectSend }));
  }
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) {
      throw new Error(`evaluate failed: ${response.exceptionDetails.text ?? 'unknown'} (${response.exceptionDetails.exception?.description ?? ''})`);
    }
    return response.result?.value;
  }
  async function waitFor(label, expression, timeoutMs = 25000, intervalMs = 400) {
    return pollUntil(label, () => evaluate(expression), timeoutMs, intervalMs);
  }
  async function clickText(text, exact = true) {
    return evaluate(`(() => {
      const wanted = ${JSON.stringify(text)};
      const exactOnly = ${exact ? 'true' : 'false'};
      const nodes = [...document.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], a, div[role="button"]')];
      const norm = (node) => (node.innerText || node.getAttribute('aria-label') || '').trim();
      const el = nodes.find((node) => exactOnly ? norm(node) === wanted : norm(node).includes(wanted));
      if (el === undefined) return { clicked: false, available: nodes.map(norm).filter(Boolean).slice(0, 80) };
      el.click();
      return { clicked: true, text: norm(el).slice(0, 120) };
    })()`);
  }
  async function clickSelector(selector) {
    return evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el === null) return { clicked: false }; el.click(); return { clicked: true, disabled: Boolean(el.disabled) }; })()`);
  }
  async function screenshot(name) {
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      const file = join(screenshotsDir, name.endsWith('.png') ? name : `${name}.png`);
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
      screenshots.push(file);
      return file;
    } catch (error) {
      addWarning(`screenshot ${name} failed: ${error.message}`);
      return null;
    }
  }
  async function screenshotSidebar(name) {
    try {
      const shot = await send('Page.captureScreenshot', {
        format: 'png', fromSurface: true,
        clip: { x: 0, y: 0, width: 300, height: 1000, scale: 1 },
      });
      const file = join(screenshotsDir, name.endsWith('.png') ? name : `${name}.png`);
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
      screenshots.push(file);
      return file;
    } catch (error) {
      addWarning(`sidebar screenshot ${name} failed: ${error.message}`);
      return null;
    }
  }
  async function navigate(targetUrl) {
    await send('Page.navigate', { url: targetUrl });
    await waitFor('app after navigation', `Boolean(window.__DSH_BOOT__ && document.body && document.body.innerText.length > 5)`, 25000);
    await sleep(2500);
  }
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  const browser = {
    child, socket, send, evaluate, waitFor, clickText, clickSelector, screenshot, screenshotSidebar, navigate,
    consoleErrors, consoleWarnings, exceptions, logErrors, networkRequests, networkResponses, marksBodies, url,
    async close() {
      try { socket.close(); } catch { /* */ }
      try { child.kill(); } catch { /* */ }
      await sleep(400);
    },
  };
  return browser;
}

// ── Page helpers ───────────────────────────────────────────────────────────

async function dismissOverlays() {
  const clickIf = async (labels) => {
    for (const label of labels) {
      const result = await page.clickText(label, true);
      if (result.clicked) return label;
    }
    return null;
  };
  const preview = await clickIf(['继续', 'Continue']);
  if (preview !== null) await sleep(800);
  const auth = await clickIf(['关闭', 'Close']);
  if (auth !== null) await sleep(800);
  await closeAuthModal();
  const open = await clickIf(['打开侧边栏', 'Open sidebar']);
  if (open !== null) await sleep(900);
  return { preview, auth, open };
}

async function isSidebarOpen() {
  return page.evaluate(`(() => {
    const el = [...document.querySelectorAll('button, [role="button"]')].find((node) => ['收起侧边栏', 'Collapse sidebar'].includes((node.innerText || node.getAttribute('aria-label') || '').trim()));
    return el !== undefined;
  })()`);
}

async function ensureSidebar() {
  if (!(await isSidebarOpen())) {
    let result = await page.clickText('打开侧边栏', true);
    if (!result.clicked) result = await page.clickText('Open sidebar', true);
    await sleep(900);
  }
  // DSH collapses long session lists behind an "展开其余 N 个会话" overflow
  // row. Expand every group so helpers that look up a specific session row by
  // title/id see all sessions, not just the most recent few.
  await expandSidebarOverflow();
}

/** Click DSH's "show N more sessions" overflow rows until none remain. */
async function expandSidebarOverflow(maxRounds = 12) {
  for (let round = 0; round < maxRounds; round += 1) {
    const expanded = await page.evaluate(`(() => {
      // The same button stays in the DOM after expanding and flips to
      // aria-expanded="true" ("收起"/collapse); clicking it again would
      // collapse the list. Only ever click a collapsed overflow row.
      const btn = document.querySelector('button[data-row-key^="overflow:"][aria-expanded="false"]');
      if (btn === null) return false;
      btn.click();
      return true;
    })()`);
    if (!expanded) return;
    await sleep(450);
  }
}

async function closeAuthIfOpen() {
  const result = await page.evaluate(`(() => {
    if (!/开始使用|Get started/i.test(document.body.innerText || '')) return false;
    const el = [...document.querySelectorAll('button, [role="button"]')].find((node) => ['关闭', 'Close'].includes((node.innerText || node.getAttribute('aria-label') || '').trim()));
    if (el === undefined) return false;
    el.click();
    return true;
  })()`);
  if (result) await sleep(700);
  return result;
}

/**
 * Close the DSH "Get started / sign in" onboarding dialog (shown on a fresh
 * profile without credentials). Its close button is an icon-only button named
 * by aria-label inside a role=dialog; clicking it directly is more reliable
 * than label matching against the whole page.
 */
async function closeAuthModal() {
  const info = await page.evaluate(`(() => {
    const body = document.body.innerText || '';
    const auth = /开始使用|Get started/i.test(body);
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    const target = dialogs.find((node) => /开始使用|Get started/i.test(node.innerText || '')) ?? null;
    const buttons = target === null ? [] : [...target.querySelectorAll('button')];
    const close = buttons.find((b) => ['关闭', 'Close'].includes((b.getAttribute('aria-label') || b.innerText || '').trim()))
      ?? buttons.find((b) => /close/i.test(String(b.className || '')));
    if (close) {
      close.click();
      return { auth, found: true, clicked: true, label: close.getAttribute('aria-label') || '', cls: String(close.className || '') };
    }
    return { auth, found: target !== null, clicked: false, dialogCount: dialogs.length, buttons: buttons.map((b) => (b.getAttribute('aria-label') || b.innerText || '').trim()).slice(0, 12) };
  })()`);
  if (info.clicked) await sleep(900);
  return info;
}

async function clickNewSession() {
  const result = await page.clickText('新建会话', true);
  if (result.clicked) { await sleep(1800); return; }
  const alt = await page.clickText('New session', true);
  if (!alt.clicked) throw new Error(`new-session button not found: ${JSON.stringify(result.available)}`);
  await sleep(1800);
}

async function sessionRows() {
  return page.evaluate(`(() => [...document.querySelectorAll('[role="treeitem"], [data-row-key^="session:"]')].map((node) => ({
    key: node.getAttribute('data-row-key') || '',
    text: (node.innerText || '').replace(/\\s+/g, ' ').trim(),
    selected: node.getAttribute('aria-selected'),
  })))()`);
}

async function waitForSessionRow(title, timeoutMs = 20000) {
  return pollUntil(`session row ${title}`, async () => {
    await ensureSidebar();
    const rows = await sessionRows();
    const row = rows.find((item) => item.text.includes(title));
    return row || null;
  }, timeoutMs, 500);
}

async function sessionIdOf(title) {
  const row = await waitForSessionRow(title);
  const match = row.key.match(/^session:(.+)$/);
  return match ? match[1] : null;
}

async function selectSession(title) {
  await closePanelIfOpen();
  const deadline = Date.now() + 15000;
  let last = { clicked: false, rows: [] };
  while (Date.now() < deadline) {
    await ensureSidebar();
    last = await page.evaluate(`(() => {
      const wanted = ${JSON.stringify(title)};
      const rows = [...document.querySelectorAll('[role="treeitem"], [data-row-key^="session:"]')];
      const row = rows.find((node) => (node.innerText || '').includes(wanted));
      if (row === undefined) return { clicked: false, rows: rows.map((node) => (node.innerText || '').replace(/\\s+/g, ' ').trim()) };
      row.click();
      return { clicked: true, key: row.getAttribute('data-row-key') };
    })()`);
    if (last.clicked) {
      await sleep(1700);
      return last.key;
    }
    await expandSidebarOverflow();
    await sleep(500);
  }
  throw new Error(`session row not found for ${title}: ${JSON.stringify(last.rows)}`);
}

async function selectSessionById(sessionId) {
  await closePanelIfOpen();
  const deadline = Date.now() + 15000;
  let last = { clicked: false, rows: [] };
  while (Date.now() < deadline) {
    await ensureSidebar();
    last = await page.evaluate(`(() => {
      const wanted = 'session:' + ${JSON.stringify(sessionId)};
      const rows = [...document.querySelectorAll('[role="treeitem"], [data-row-key^="session:"]')];
      const row = rows.find((node) => node.getAttribute('data-row-key') === wanted);
      if (row === undefined) return { clicked: false, rows: rows.map((node) => node.getAttribute('data-row-key')) };
      row.click();
      return { clicked: true, key: row.getAttribute('data-row-key') };
    })()`);
    if (last.clicked) {
      await sleep(1700);
      return last.key;
    }
    // The list may still be loading when the helper first runs (e.g. right
    // after a Host restart), so re-expand and retry before giving up.
    await expandSidebarOverflow();
    await sleep(500);
  }
  throw new Error(`session row not found for id ${sessionId}: ${JSON.stringify(last.rows)}`);
}

async function currentMode() {
  return page.evaluate(`(() => {
    const labels = ['标准模式','聊天模式','PTC 模式','极简模式','创造模式','Superagent'];
    const node = [...document.querySelectorAll('button, [role="button"]')].find((el) => labels.includes((el.innerText || el.getAttribute('aria-label') || '').trim()));
    return node ? (node.innerText || node.getAttribute('aria-label') || '').trim() : null;
  })()`);
}

async function ensureMode(label) {
  const before = await currentMode();
  if (before === label) return { changed: false, mode: label };
  if (before === null) throw new Error('composer mode button not found');
  await page.evaluate(`(() => {
    const labels = ['标准模式','聊天模式','PTC 模式','极简模式','创造模式','Superagent'];
    const node = [...document.querySelectorAll('button, [role="button"]')].find((el) => labels.includes((el.innerText || el.getAttribute('aria-label') || '').trim()));
    if (node) node.click();
  })()`);
  await sleep(900);
  const picked = await page.evaluate(`(() => {
    const wanted = ${JSON.stringify(label)};
    const nodes = [...document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="option"]')];
    const el = nodes.find((node) => {
      const text = (node.innerText || node.getAttribute('aria-label') || '').trim();
      return text === wanted || text.split('\\n')[0].trim() === wanted;
    });
    if (el === undefined) return { clicked: false, available: nodes.map((node) => (node.innerText || node.getAttribute('aria-label') || '').trim()).filter(Boolean).slice(0, 60) };
    el.click();
    return { clicked: true };
  })()`);
  if (!picked.clicked) throw new Error(`mode item ${label} not found: ${JSON.stringify(picked.available)}`);
  await sleep(1100);
  const after = await currentMode();
  if (after !== label) throw new Error(`mode did not become ${label}; current=${after}`);
  return { changed: true, from: before, mode: label };
}

async function closeModeMenu() {
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
  });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
  });
  await sleep(600);
}

async function sendPrompt(text) {
  await closeAuthIfOpen();
  const editable = await page.evaluate(`(() => {
    const el = document.querySelector('[contenteditable="true"]');
    if (el === null) return null;
    el.focus();
    const rect = el.getBoundingClientRect();
    return {
      x: Math.round(rect.left + Math.min(120, rect.width / 2)),
      y: Math.round(rect.top + Math.min(24, rect.height / 2)),
      editableCount: document.querySelectorAll('[contenteditable="true"]').length,
      placeholder: el.getAttribute('data-placeholder') || el.getAttribute('aria-placeholder') || '',
    };
  })()`);
  if (editable === null) throw new Error(`composer not found for prompt ${text}`);
  // The composer can lose focus after menu interactions; focus it with a real
  // pointer event and type through CDP's input pipeline (execCommand alone
  // no-ops when the document is unfocused).
  await page.send('Page.bringToFront');
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: editable.x, y: editable.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: editable.x, y: editable.y, button: 'left', clickCount: 1 });
  await sleep(200);
  await page.send('Input.insertText', { text });
  await sleep(300);
  let typed = await page.evaluate(`(() => {
    const el = document.querySelector('[contenteditable="true"]');
    if (el === null) return { typed: false };
    return {
      typed: true,
      text: el.innerText,
      editableCount: document.querySelectorAll('[contenteditable="true"]').length,
      placeholder: el.getAttribute('data-placeholder') || el.getAttribute('aria-placeholder') || '',
    };
  })()`);
  if (!String(typed.text ?? '').includes(text)) {
    // Fallback for environments where the input pipeline did not reach the editor.
    typed = await page.evaluate(`(() => {
      const el = document.querySelector('[contenteditable="true"]');
      if (el === null) return { typed: false };
      el.focus();
      document.execCommand('insertText', false, ${JSON.stringify(text)});
      return {
        typed: true,
        text: el.innerText,
        editableCount: document.querySelectorAll('[contenteditable="true"]').length,
        placeholder: el.getAttribute('data-placeholder') || el.getAttribute('aria-placeholder') || '',
      };
    })()`);
  }
  if (!typed.typed || !String(typed.text ?? '').includes(text)) {
    throw new Error(`composer not ready for prompt ${text}: ${JSON.stringify(typed)}`);
  }
  await sleep(500);
  const send = await page.clickText('发送消息', true);
  if (!send.clicked && !(await page.clickText('Send message', true)).clicked) {
    throw new Error(`send button not found: ${JSON.stringify(send.available)}`);
  }
  await sleep(900);
  const afterSend = await page.evaluate(`(() => ({
    title: document.title,
    rows: document.querySelectorAll('[role="treeitem"][data-row-key^="session:"]').length,
    composerText: (document.querySelector('[contenteditable="true"]')?.innerText || '').slice(0, 160),
    bodyTail: (document.body.innerText || '').slice(-500),
  }))()`);
  notes.lastSendDebug = { text, typed, send: { clicked: send.clicked, text: send.text }, afterSend };
  try {
    await page.waitFor(`turn ${text} settled`, `(() => {
      const body = document.body.innerText || '';
      return /MISSING_CREDENTIAL|no API key/.test(body) || document.title.startsWith(${JSON.stringify(text)});
    })()`, 30000);
  } catch (error) {
    await page.screenshot('99-send-timeout');
    throw new Error(`turn send failed for ${text}: ${error.message}; afterSend=${JSON.stringify(afterSend)}`);
  }
  await sleep(1500);
  const modelError = await page.evaluate(`/MISSING_CREDENTIAL|no API key/.test(document.body.innerText || '')`);
  return { modelError };
}

async function snapshot(label) {
  const data = await page.evaluate(`(() => {
    const lines = (document.body.innerText || '').split('\\n').map((line) => line.trim()).filter(Boolean);
    const node = (sel) => document.querySelector(sel);
    return {
      label: ${JSON.stringify(label)},
      title: document.title,
      mode: [...document.querySelectorAll('button, [role="button"]')]
        .map((el) => (el.innerText || el.getAttribute('aria-label') || '').trim())
        .find((text) => ['标准模式','聊天模式','PTC 模式','极简模式','创造模式','Superagent'].includes(text)) || null,
      dock: node('[data-sa-dock]')?.getAttribute('data-sa-dock') ?? null,
      overlay: node('[data-sa-overlay]') !== null,
      caseView: node('[data-sa-case]')?.getAttribute('data-sa-case') ?? null,
      form: node('[data-sa-form]') !== null,
      pending: node('[data-sa-pending]')?.getAttribute('data-sa-pending') ?? null,
      candidates: [...document.querySelectorAll('[data-sa-candidate]')].map((el) => ({
        id: el.getAttribute('data-sa-candidate'),
        text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
        disabled: el.getAttribute('data-disabled'),
      })),
      approve: node('[data-sa-approve]') !== null,
      reject: node('[data-sa-reject]') !== null,
      revokeRequest: node('[data-sa-revoke-request]') !== null,
      newCase: node('[data-sa-new-case]') !== null,
      errorText: [...document.querySelectorAll('.sa-error, [role="alert"]')].map((el) => (el.innerText || '').trim()).filter(Boolean).slice(0, 6),
      tail: lines.slice(-35),
    };
  })()`);
  return data;
}

async function openPanel() {
  await page.waitFor('superagent dock', `document.querySelector('[data-sa-open]') !== null`, 25000);
  const clicked = await page.evaluate(`(() => { const el = document.querySelector('[data-sa-open]'); if (!el) return false; el.click(); return true; })()`);
  if (!clicked) throw new Error('dock open button not found');
  await page.waitFor('superagent overlay', `document.querySelector('[data-sa-overlay]') !== null`, 15000);
  await sleep(1300);
}

async function closePanel() {
  const closed = await page.evaluate(`(() => { const el = document.querySelector('[data-sa-close]'); if (!el) return false; el.click(); return true; })()`);
  await sleep(900);
  return closed;
}

/** Close the Superagent overlay if open (it makes the sidebar behind it inert). */
async function closePanelIfOpen() {
  const open = await page.evaluate(`document.querySelector('[data-sa-overlay]') !== null`);
  if (!open) return false;
  await closePanel();
  const still = await page.evaluate(`document.querySelector('[data-sa-overlay]') !== null`);
  if (still) {
    await page.evaluate(`(() => { const el = document.querySelector('[data-sa-close]'); if (el) el.click(); return true; })()`);
    await sleep(800);
  }
  return true;
}

async function waitForDockAbsent(label) {
  await pollUntil(label, async () => {
    const present = await page.evaluate(`document.querySelector('[data-sa-dock]') !== null`);
    return present ? null : true;
  }, 20000, 500);
}

async function setField(selector, value) {
  const result = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (el === null) return { ok: false };
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value };
  })()`);
  if (!result.ok) throw new Error(`field not found: ${selector}`);
  return result;
}

async function rpc(method, request, wrapped = true) {
  const body = wrapped ? { request } : request;
  return page.evaluate(`(async () => {
    const response = await fetch('/api/${method}', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: crypto.randomUUID(),
        method: ${JSON.stringify(method)},
        payload: { args: ${JSON.stringify(body)} },
      }),
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  })()`);
}

// ── Sidebar Superagent tag diagnostics / assertions ────────────────────────

/**
 * Capture everything needed to explain a missing sidebar tag:
 * - each Session row's trailing slot outlet, items, our tag, aria-selected and
 *   computed animation/opacity;
 * - whether the app itself requested /api/superagent/marks (captured via
 *   Network before this helper issues its own direct RPC);
 * - the direct `superagent/marks` RPC response (unwrapped);
 * - whether our injected stylesheet reached the document.
 */
async function collectTagDiagnostics(label) {
  const appMarksRequests = page.networkRequests.filter((item) => /\/api\/superagent\/marks/.test(item.url));
  const appMarksResponses = page.networkResponses.filter((item) => /\/api\/superagent\/marks/.test(item.url));
  const appMarksBodies = page.marksBodies.slice();
  const dom = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[role="treeitem"][data-row-key^="session:"]')];
    const describe = (row) => {
      const tag = row.querySelector('[data-sa-superagent-tag]');
      const outlet = row.querySelector('[data-slot="sidebar.session.row.trailing"]');
      const items = outlet ? [...outlet.querySelectorAll('[data-slot-item]')] : [];
      const leading = row.querySelector('[data-sa-superagent-leading]');
      const leadingOutlet = row.querySelector('[data-slot="sidebar.session.row.leading"]');
      const rowStyle = getComputedStyle(row);
      const tagStyle = tag ? getComputedStyle(tag) : null;
      const leadingStyle = leading ? getComputedStyle(leading) : null;
      return {
        key: row.getAttribute('data-row-key'),
        title: (row.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
        ariaSelected: row.getAttribute('aria-selected'),
        hasOutlet: outlet !== null,
        outletHTML: outlet ? outlet.outerHTML.slice(0, 1200) : null,
        outletDisplay: outlet ? getComputedStyle(outlet).display : null,
        itemCount: items.length,
        items: items.map((item) => ({
          plugin: item.getAttribute('data-plugin'),
          text: (item.innerText || '').trim(),
          html: item.outerHTML.slice(0, 700),
        })),
        hasTag: tag !== null,
        tagHTML: tag ? tag.outerHTML.slice(0, 600) : null,
        tagText: tag ? (tag.innerText || '').trim() : null,
        tagAriaLabel: tag ? (tag.getAttribute('aria-label') || '') : null,
        tagTitle: tag ? (tag.getAttribute('title') || '') : null,
        tagRole: tag ? (tag.getAttribute('role') || '') : null,
        tagArchived: tag ? tag.getAttribute('data-sa-archived') : null,
        live: tag ? tag.getAttribute('data-sa-live') : null,
        state: tag ? tag.getAttribute('data-sa-state') : null,
        caseStatus: tag ? tag.getAttribute('data-sa-case-status') : null,
        mode: tag ? tag.getAttribute('data-sa-mode') : null,
        pendingKind: tag ? tag.getAttribute('data-sa-pending-kind') : null,
        pausedReason: tag ? tag.getAttribute('data-sa-paused-reason') : null,
        tagOpacity: tagStyle ? tagStyle.opacity : null,
        tagAnimation: tagStyle ? tagStyle.animationName : null,
        tagDisplay: tagStyle ? tagStyle.display : null,
        hasLeading: leading !== null,
        leadingOutlet: leadingOutlet !== null,
        leadingHTML: leading ? leading.outerHTML.slice(0, 500) : null,
        leadingLive: leading ? leading.getAttribute('data-sa-live') : null,
        leadingState: leading ? leading.getAttribute('data-sa-state') : null,
        leadingTitle: leading ? (leading.getAttribute('title') || '') : null,
        leadingAriaHidden: leading ? leading.getAttribute('aria-hidden') : null,
        leadingArchived: leading ? leading.getAttribute('data-sa-archived') : null,
        leadingOpacity: leadingStyle ? leadingStyle.opacity : null,
        leadingAnimation: leadingStyle ? leadingStyle.animationName : null,
        rowAnimation: rowStyle.animationName,
        rowOutline: rowStyle.outline ? rowStyle.outline.slice(0, 160) : null,
        rowOutlineStyle: rowStyle.outlineStyle,
        rowOutlineWidth: rowStyle.outlineWidth,
        rowBackgroundImage: rowStyle.backgroundImage ? rowStyle.backgroundImage.slice(0, 180) : null,
        rowBoxShadow: rowStyle.boxShadow ? rowStyle.boxShadow.slice(0, 180) : null,
        rowHTML: row.outerHTML.slice(0, 3000),
      };
    };
    const styleNodes = [...document.querySelectorAll('style')].filter((node) => (node.textContent || '').includes('sa-tabTag'));
    return {
      theme: {
        dark: document.body.hasAttribute('data-ds-dark-theme'),
        source: document.documentElement.dataset.dsThemeSource ?? null,
        colorScheme: getComputedStyle(document.documentElement).colorScheme ?? null,
      },
      rowCount: rows.length,
      rows: rows.map(describe),
      tagCount: document.querySelectorAll('[data-sa-superagent-tag]').length,
      outletCount: document.querySelectorAll('[data-slot="sidebar.session.row.trailing"]').length,
      slotItemCount: document.querySelectorAll('[data-slot="sidebar.session.row.trailing"] [data-slot-item]').length,
      ourItemCount: document.querySelectorAll('[data-slot="sidebar.session.row.trailing"] [data-slot-item][data-plugin="dsh-superagent-coordinator"]').length,
      allSlotItems: [...document.querySelectorAll('[data-slot="sidebar.session.row.trailing"] [data-slot-item]')].map((item) => ({
        plugin: item.getAttribute('data-plugin'),
        html: item.outerHTML.slice(0, 500),
      })),
      styleNodes: styleNodes.map((node) => ({
        length: (node.textContent || '').length,
        hasTagRule: /\\.sa-tabTag\\{/.test(node.textContent || ''),
        hasRowFlow: /sa-row-flow/.test(node.textContent || ''),
        hasTagFlow: /sa-tag-flow/.test(node.textContent || ''),
      })),
      resourceSuperagent: performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /superagent/.test(name)).slice(-12),
      bootEntries: (window.__DSH_BOOT__?.entries ?? []).filter((entry) => /superagent/.test(entry.id || '')).map((entry) => entry.id),
    };
  })()`);
  // Snapshot the app's own marks traffic before issuing our own diagnostic RPC.
  const beforeRpc = {
    requests: appMarksRequests,
    responses: appMarksResponses,
    bodies: appMarksBodies,
  };
  const marksProbe = await rpc('superagent/marks', {});
  const envelope = marksProbe.json?.result ?? null;
  const unwrapped = envelope?.value ?? envelope;
  const diag = {
    label,
    capturedAt: new Date().toISOString(),
    dom,
    appMarks: beforeRpc,
    marksRpc: { status: marksProbe.status, envelope, unwrapped },
    resourceMarks: dom.resourceSuperagent.filter((name) => /superagent\/marks/.test(name)),
  };
  tagDiags.push(diag);
  try { saveJson(join(resultsDir, 'tag-diagnostics.json'), tagDiags); } catch { /* best effort */ }
  return diag;
}

function tagDiagSummary(diag) {
  if (!diag) return null;
  return {
    rowCount: diag.dom?.rowCount,
    tagCount: diag.dom?.tagCount,
    outletCount: diag.dom?.outletCount,
    slotItemCount: diag.dom?.slotItemCount,
    ourItemCount: diag.dom?.ourItemCount,
    appMarksRequests: diag.appMarks?.requests?.length ?? 0,
    appMarksResponses: diag.appMarks?.responses?.length ?? 0,
    appMarksBodies: diag.appMarks?.bodies?.length ?? 0,
    resourceMarks: diag.resourceMarks,
    marksRpcError: diag.marksRpc?.unwrapped?.error ?? null,
    marksSessionIds: Object.keys(diag.marksRpc?.unwrapped?.sessions ?? {}),
    rows: (diag.dom?.rows ?? []).map((row) => ({
      key: row.key,
      selected: row.ariaSelected,
      hasOutlet: row.hasOutlet,
      items: row.items?.map((item) => item.plugin),
      hasTag: row.hasTag,
      live: row.live,
      state: row.state,
      hasLeading: row.hasLeading,
      leadingLive: row.leadingLive,
      caseStatus: row.caseStatus,
      opacity: row.tagOpacity,
      tagAnimation: row.tagAnimation,
      rowAnimation: row.rowAnimation,
      rowOutline: row.rowOutline,
      rowOutlineStyle: row.rowOutlineStyle,
    })),
    styleNodes: diag.dom?.styleNodes,
    bootEntries: diag.dom?.bootEntries,
  };
}

function rowTag(diag, sessionId) {
  return diag?.dom?.rows?.find((row) => row.key === `session:${sessionId}`) ?? null;
}

async function waitForRowTag(sessionId, label, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let seen = false;
  while (Date.now() < deadline) {
    seen = await page.evaluate(`(() => {
      const row = document.querySelector('[role="treeitem"][data-row-key="session:' + ${JSON.stringify(sessionId)} + '"]');
      return row !== null && row.querySelector('[data-sa-superagent-tag]') !== null;
    })()`);
    if (seen) break;
    await sleep(400);
  }
  // Give the browser one frame/poll tick so computed styles reflect :has()/selected.
  await sleep(500);
  return collectTagDiagnostics(label);
}

async function waitForRowTagState(sessionId, predicate, label, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const diag = await collectTagDiagnostics(`${label}-probe`);
    const row = rowTag(diag, sessionId);
    if (row !== null && predicate(row)) {
      return { diag, row };
    }
    await sleep(600);
  }
  const diag = await collectTagDiagnostics(`${label}-timeout`);
  return { diag, row: rowTag(diag, sessionId) };
}

async function readHoverCard() {
  return page.evaluate(`(() => {
    const cards = [...document.querySelectorAll('[data-sa-superagent-hover]')];
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const card = cards.find(visible) ?? cards[0] ?? null;
    const outlets = [...document.querySelectorAll('[data-slot="sidebar.session.row.hover"]')];
    return {
      cardCount: cards.length,
      outletCount: outlets.length,
      outletHTML: outlets[0] ? outlets[0].outerHTML.slice(0, 1600) : null,
      card: card ? {
        visible: visible(card),
        html: card.outerHTML.slice(0, 1400),
        text: (card.innerText || '').replace(/\\s+/g, ' ').trim(),
        ariaLabel: card.getAttribute('aria-label') || '',
        title: card.getAttribute('title') || '',
        role: card.getAttribute('role') || '',
        live: card.getAttribute('data-sa-live'),
        state: card.getAttribute('data-sa-state'),
        caseStatus: card.getAttribute('data-sa-case-status'),
        rect: (() => { const r = card.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
      } : null,
    };
  })()`);
}

/**
 * Hover a Session row with real CDP pointer events and read the DSH hover card
 * (which renders our `sidebar.session.row.hover` contribution). The DSH card
 * opens after an 800ms hover delay; try row center, leading/trailing marks, and
 * finally the row's right edge before giving up.
 */
async function hoverRowAndReadCard(sessionId, label) {
  await ensureSidebar();
  const positions = await page.evaluate(`(() => {
    const row = document.querySelector('[role="treeitem"][data-row-key="session:' + ${JSON.stringify(sessionId)} + '"]');
    if (row === null) return [];
    const r = row.getBoundingClientRect();
    const center = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) return null;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const points = [];
    const add = (point, name) => { if (point) points.push({ ...point, name }); };
    add({ x: r.x + Math.min(140, Math.max(50, r.width * 0.55)), y: r.y + r.height / 2 }, 'row-center');
    add(center(row.querySelector('[data-sa-superagent-leading]')), 'leading-mark');
    add(center(row.querySelector('[data-sa-superagent-tag]')), 'trailing-mark');
    add({ x: r.x + r.width - 22, y: r.y + r.height / 2 }, 'row-right');
    return points;
  })()`);
  if (positions.length === 0) throw new Error(`hover row not found for ${label}`);
  let last = { card: null, outletCount: 0, outletHTML: null, cardCount: 0 };
  for (const point of positions) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
    await sleep(250);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x + 2, y: point.y + 1, button: 'none', buttons: 0 });
    // DSH HoverCard openDelayMs is 800ms; allow a little margin.
    await sleep(1250);
    last = await readHoverCard();
    if (last.card !== null && last.card.visible) break;
  }
  return { ...last, point: positions.map((item) => item.name), label };
}

async function moveMouseAway() {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1200, y: 900, button: 'none', buttons: 0 });
  await sleep(450);
}

/**
 * Resize the DSH sidebar column to the user's real ~249px width (DSH's own
 * stored minimum is 264px, so this is a test-only grid override) and verify:
 * - the compact star frees enough room that our Session titles are not clipped;
 * - leading stars exist for Superagent rows and not for ordinary targets;
 * - the idle hover card still carries the full Superagent identity.
 * The original grid is restored afterwards.
 */
async function compact249LayoutCheck() {
  await moveMouseAway();
  const setup = await page.evaluate(`(() => {
    const sidebar = document.querySelector('[data-slot="sidebar"]');
    if (sidebar === null) return { ok: false, reason: 'no sidebar slot' };
    let col = sidebar;
    while (col !== null && col !== document.body && !/sidebarCol/.test(String(col.className || ''))) col = col.parentElement;
    if (col === null || col === document.body) return { ok: false, reason: 'no sidebarCol ancestor' };
    const frame = col.parentElement;
    if (frame === null) return { ok: false, reason: 'no frame' };
    const computed = getComputedStyle(frame).gridTemplateColumns;
    frame.setAttribute('data-e2e-orig-grid', frame.style.gridTemplateColumns || '');
    frame.setAttribute('data-e2e-orig-inline', frame.getAttribute('style') || '');
    const tracks = computed.split(' ').filter(Boolean);
    if (tracks.length < 2) return { ok: false, reason: 'unexpected grid tracks', computed };
    tracks[0] = '249px';
    frame.style.gridTemplateColumns = tracks.join(' ');
    // SidebarRoot keeps an inline width (280px); shrink it too so rows reflow to
    // the 249px column instead of being clipped at 280px.
    let root = document.querySelector('[role="treeitem"]');
    while (root !== null && root !== document.body) {
      const style = root.style;
      const width = root.getBoundingClientRect().width;
      if (style && style.width !== '' && width > 200 && width < 400) break;
      root = root.parentElement;
    }
    if (root === null || root === document.body) return { ok: false, reason: 'no sidebar root with inline width' };
    root.setAttribute('data-e2e-orig-root-width', root.style.width);
    root.style.width = '249px';
    return { ok: true, originalComputed: computed, rootOriginalWidth: root.getAttribute('data-e2e-orig-root-width') };
  })()`);
  if (!setup.ok) throw new Error(`could not resize sidebar to 249px: ${JSON.stringify(setup)}`);
  await sleep(1100);
  const metrics = await page.evaluate(`(() => {
    const sidebar = document.querySelector('[data-slot="sidebar"]');
    let col = sidebar;
    while (col !== null && col !== document.body && !/sidebarCol/.test(String(col.className || ''))) col = col.parentElement;
    const rows = [...document.querySelectorAll('[role="treeitem"][data-row-key^="session:"]')].map((row) => {
      const title = row.children[1];
      const inner = title ? title.firstElementChild : null;
      const range = document.createRange();
      if (inner !== null) range.selectNodeContents(inner);
      const textWidth = inner !== null ? Math.round(range.getBoundingClientRect().width) : 0;
      const tag = row.querySelector('[data-sa-superagent-tag]');
      const leading = row.querySelector('[data-sa-superagent-leading]');
      return {
        key: row.getAttribute('data-row-key'),
        title: (title?.innerText || '').replace(/\\s+/g, ' ').trim(),
        titleWidth: Math.round(title?.getBoundingClientRect().width ?? 0),
        titleClientWidth: title?.clientWidth ?? null,
        textWidth,
        truncated: title ? textWidth > title.clientWidth + 1 : null,
        hasTag: tag !== null,
        tagLive: tag ? tag.getAttribute('data-sa-live') : null,
        tagState: tag ? tag.getAttribute('data-sa-state') : null,
        hasLeading: leading !== null,
        leadingLive: leading ? leading.getAttribute('data-sa-live') : null,
        rect: (() => { const r = row.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
      };
    });
    let root = document.querySelector('[role="treeitem"]');
    while (root !== null && root !== document.body && !root.hasAttribute('data-e2e-orig-root-width')) root = root.parentElement;
    return {
      sidebarWidth: Math.round(col?.getBoundingClientRect().width ?? 0),
      rootWidth: root ? Math.round(root.getBoundingClientRect().width) : null,
      viewport: window.innerWidth,
      rows,
    };
  })()`);
  return {
    setup,
    metrics,
    async restore() {
      await page.evaluate(`(() => {
        const sidebar = document.querySelector('[data-slot="sidebar"]');
        let col = sidebar;
        while (col !== null && col !== document.body && !/sidebarCol/.test(String(col.className || ''))) col = col.parentElement;
        const frame = col?.parentElement;
        if (frame) {
          frame.style.gridTemplateColumns = frame.getAttribute('data-e2e-orig-grid') || '';
          frame.removeAttribute('data-e2e-orig-grid');
          frame.removeAttribute('data-e2e-orig-inline');
        }
        let root = document.querySelector('[role="treeitem"]');
        while (root !== null && root !== document.body && !root.hasAttribute('data-e2e-orig-root-width')) root = root.parentElement;
        if (root !== null && root !== document.body) {
          root.style.width = root.getAttribute('data-e2e-orig-root-width') || '';
          root.removeAttribute('data-e2e-orig-root-width');
        }
        return true;
      })()`);
      await sleep(800);
    },
  };
}

async function readCases() {
  const file = join(tempHome, 'superagent', 'cases.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

async function waitForCaseStatus(caseId, status, timeoutMs = 20000) {
  return pollUntil(`case ${caseId} status ${status}`, async () => {
    const data = await readCases();
    const value = data?.cases?.[caseId];
    return value?.status === status ? value : null;
  }, timeoutMs, 400);
}

// ── Setup: profile + install ───────────────────────────────────────────────

async function prepareProfileAndInstall() {
  mkdirSync(tempHome, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });
  mkdirSync(screenshotsDir, { recursive: true });

  // The real desktop profile is never touched: PROFILE_NAME is a custom
  // profile under the temporary DSH_HOME.
  if (existsSync(join(profileDir, 'package.json'))) {
    addWarning(`profile already existed under isolated home; reusing it: ${profileDir}`);
    notes.profileCreate = 'reused';
  } else {
    const create = runSync(DSH_NODE, [
      '--expose-internals', DSH_BIN,
      '--profile', PROFILE_NAME,
      '--from-default-profile', 'web',
      '--dump-config',
    ], { env: { ...process.env, DSH_HOME: tempHome, ELECTRON_RUN_AS_NODE: '1' } });
    writeFileSync(join(resultsDir, 'profile-create.out.log'), create.stdout ?? '', 'utf8');
    writeFileSync(join(resultsDir, 'profile-create.err.log'), create.stderr ?? '', 'utf8');
    addCheck('profile: created from default web profile', create.status === 0 && existsSync(join(profileDir, 'package.json')),
      `status=${create.status}; stderr=${(create.stderr ?? '').slice(0, 500)}`);
    notes.profileCreate = 'from-default-profile web';
  }

  const install = runSync(process.execPath, [
    join(projectRoot, 'tools', 'install-profile.mjs'),
    '--profile', profileDir,
    '--strict',
    '--json',
  ]);
  writeFileSync(join(resultsDir, 'install.out.log'), install.stdout ?? '', 'utf8');
  writeFileSync(join(resultsDir, 'install.err.log'), install.stderr ?? '', 'utf8');
  let installJson = null;
  try { installJson = JSON.parse(install.stdout); } catch { /* handled below */ }
  addCheck('install: strict install succeeded', install.status === 0 && installJson?.ok === true,
    `status=${install.status}; stdout=${(install.stdout ?? '').slice(0, 800)}; stderr=${(install.stderr ?? '').slice(0, 500)}`);
  saveJson(join(resultsDir, 'install.json'), installJson);

  const installedDir = join(profileDir, 'node_modules', ...PACKAGE_NAME.split('/'));
  for (const relative of ['lib/index.js', 'lib/tools.js', 'lib/client.js']) {
    const check = runSync(process.execPath, ['--check', join(installedDir, ...relative.split('/'))]);
    addCheck(`install: ${relative} syntax OK`, check.status === 0, check.stderr?.slice(0, 600));
  }
  const profileManifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
  const dependency = profileManifest.dependencies?.[PACKAGE_NAME] ?? '';
  addCheck('install: file: dependency points at profile-local copy',
    dependency.startsWith('file:') && dependency.includes('node_modules') && !dependency.startsWith('link:'),
    dependency);
  addCheck('install: bundle layer appended', (profileManifest.dsh?.profile?.bundles ?? []).includes(PACKAGE_NAME),
    JSON.stringify(profileManifest.dsh?.profile?.bundles ?? []));
  notes.profile = { dir: profileDir, dependency, bundles: profileManifest.dsh?.profile?.bundles ?? [], install: installJson };
}

// ── v0.2 environment / evidence helpers ────────────────────────────────────

async function prepareV02ProfileAndInstall() {
  mkdirSync(v02Home, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });
  mkdirSync(screenshotsRoot, { recursive: true });

  if (existsSync(join(v02ProfileDir, 'package.json'))) {
    addWarning(`v02 profile already existed under isolated home; reusing it: ${v02ProfileDir}`);
  } else {
    const create = runSync(DSH_NODE, [
      '--expose-internals', DSH_BIN,
      '--profile', PROFILE_NAME,
      '--from-default-profile', 'web',
      '--dump-config',
    ], { env: { ...process.env, DSH_HOME: v02Home, ELECTRON_RUN_AS_NODE: '1' } });
    writeFileSync(join(resultsDir, 'v02-profile-create.out.log'), create.stdout ?? '', 'utf8');
    writeFileSync(join(resultsDir, 'v02-profile-create.err.log'), create.stderr ?? '', 'utf8');
    addCheck('v02 profile: created from default web profile',
      create.status === 0 && existsSync(join(v02ProfileDir, 'package.json')),
      `status=${create.status}; stderr=${(create.stderr ?? '').slice(0, 500)}`);
  }

  const install = runSync(process.execPath, [
    join(projectRoot, 'tools', 'install-profile.mjs'),
    '--profile', v02ProfileDir,
    '--strict',
    '--json',
  ]);
  writeFileSync(join(resultsDir, 'v02-install.out.log'), install.stdout ?? '', 'utf8');
  writeFileSync(join(resultsDir, 'v02-install.err.log'), install.stderr ?? '', 'utf8');
  let installJson = null;
  try { installJson = JSON.parse(install.stdout); } catch { /* handled below */ }
  addCheck('v02 install: strict install succeeded', install.status === 0 && installJson?.ok === true,
    `status=${install.status}; stdout=${(install.stdout ?? '').slice(0, 800)}; stderr=${(install.stderr ?? '').slice(0, 500)}`);
  saveJson(join(resultsDir, 'v02-install.json'), installJson);

  const installedDir = join(v02ProfileDir, 'node_modules', ...PACKAGE_NAME.split('/'));
  for (const relative of ['lib/index.js', 'lib/tools.js', 'lib/client.js']) {
    const check = runSync(process.execPath, ['--check', join(installedDir, ...relative.split('/'))]);
    addCheck(`v02 install: ${relative} syntax OK`, check.status === 0, check.stderr?.slice(0, 600));
  }
  const profileManifest = JSON.parse(readFileSync(join(v02ProfileDir, 'package.json'), 'utf8'));
  const dependency = profileManifest.dependencies?.[PACKAGE_NAME] ?? '';
  addCheck('v02 install: file: dependency points at profile-local copy',
    dependency.startsWith('file:') && dependency.includes('node_modules') && !dependency.startsWith('link:'),
    dependency);
  addCheck('v02 install: bundle layer appended',
    (profileManifest.dsh?.profile?.bundles ?? []).includes(PACKAGE_NAME),
    JSON.stringify(profileManifest.dsh?.profile?.bundles ?? []));
  notes.v02Profile = { dir: v02ProfileDir, dependency, bundles: profileManifest.dsh?.profile?.bundles ?? [], install: installJson };
}

async function recordPageConsole(key) {
  if (page === null) return null;
  const data = {
    errors: page.consoleErrors,
    warnings: page.consoleWarnings.slice(0, 30),
    exceptions: page.exceptions,
    logErrors: page.logErrors,
  };
  notes[key] = data;
  return data;
}

async function closePageWithConsole(key) {
  await recordPageConsole(key);
  if (page !== null) {
    await page.close();
    page = null;
  }
}

async function readV02Cases() {
  const file = join(v02Home, 'superagent', 'cases.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

async function waitForV02Case(caseId, predicate, label, timeoutMs = 20000) {
  return pollUntil(label, async () => {
    const data = await readV02Cases();
    const value = data?.cases?.[caseId];
    return value !== undefined && predicate(value) ? value : null;
  }, timeoutMs, 400);
}

async function waitForV02Status(caseId, status, timeoutMs = 20000) {
  return waitForV02Case(caseId, (value) => value.status === status, `v02 case ${caseId} status ${status}`, timeoutMs);
}

function findSessionLogFile(home, sessionId) {
  const root = join(home, 'sessions');
  if (!existsSync(root)) return null;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true, recursive: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl.zstd')) continue;
    const full = join(entry.parentPath ?? entry.path ?? root, entry.name);
    if (full.includes(sessionId)) return full;
  }
  return null;
}

async function readSessionLog(home, sessionId) {
  const file = findSessionLogFile(home, sessionId);
  if (file === null) return { file: null, header: null, events: [], text: '' };
  try {
    // The JSONL backend appends one independent Zstandard frame per flush;
    // zstdDecompressSync decodes only the first frame, so split at the frame
    // magic and decode every frame.
    const buffer = readFileSync(file);
    const magic = Buffer.from('28b52ffd', 'hex');
    const positions = [];
    let cursor = -1;
    while ((cursor = buffer.indexOf(magic, cursor + 1)) !== -1) positions.push(cursor);
    let text = '';
    if (positions.length === 0) {
      text = zstdDecompressSync(buffer).toString('utf8');
    } else {
      positions.push(buffer.length);
      for (let index = 0; index < positions.length - 1; index += 1) {
        try {
          text += zstdDecompressSync(buffer.subarray(positions[index], positions[index + 1])).toString('utf8');
        } catch { /* skip a truncated tail frame */ }
      }
    }
    const records = text.split(/\r?\n/).filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
    const header = records.find((item) => item.type === 'session') ?? null;
    return { file, header, events: records.filter((item) => item.type !== 'session'), text };
  } catch (error) {
    return { file, header: null, events: [], text: '', error: String(error?.message ?? error) };
  }
}

function readSessionProjection(home, sessionId) {
  const file = join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

// ── v0.2 page helpers ──────────────────────────────────────────────────────

async function existsSelector(selector) {
  return page.evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`);
}

async function setFieldAny(selectors, value, optional = false) {
  for (const selector of selectors) {
    if (await existsSelector(selector)) {
      const result = await setField(selector, value);
      return result;
    }
  }
  if (optional) return null;
  throw new Error(`no field found for selectors ${selectors.join(', ')}`);
}

async function setPendingTextarea(value) {
  const result = await page.evaluate(`(() => {
    const pending = document.querySelector('[data-sa-pending]');
    const scope = pending ?? document.querySelector('[data-sa-overlay]');
    let el = document.querySelector('[data-sa-delivery-feedback], [data-sa-pending-answer]');
    if (el === null && scope !== null) el = scope.querySelector('textarea, input[type="text"]');
    if (el === null) return { ok: false, reason: 'no textarea' };
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: el.value };
  })()`);
  if (!result.ok) throw new Error(`pending textarea not found: ${JSON.stringify(result)}`);
  return result;
}

async function clickAndWaitV02Case(caseId, selector, predicate, label, timeoutMs = 20000) {
  const clicked = await clickSelectorNow(selector);
  if (!clicked.clicked) throw new Error(`${label}: action not clickable: ${JSON.stringify(clicked)}`);
  const value = await waitForV02Case(caseId, predicate, label, timeoutMs);
  await sleep(700);
  return value;
}

async function waitV02TagState(sessionId, predicate, label, timeoutMs = 12000) {
  return waitForRowTagState(sessionId, predicate, label, timeoutMs);
}

async function openV02CasePanel(sessionId, label) {
  await selectSessionById(sessionId);
  await page.waitFor(`${label} dock`, `document.querySelector('[data-sa-open]') !== null`, 20000);
  await openPanel();
  await page.waitFor(`${label} case view`, `document.querySelector('[data-sa-case]') !== null`, 15000);
  await sleep(500);
}

function v02HashErrorCode(result) {
  const candidates = [
    result?.value?.error?.code,
    result?.value?.code,
    result?.envelope?.error?.code,
    result?.gatewayError?.code,
  ].filter((item) => typeof item === 'string');
  const text = JSON.stringify(result);
  if (candidates.some((code) => /HASH/i.test(code)) || /HASH_MISMATCH|hash mismatch|hash.*不匹配/i.test(text)) return 'HASH_MISMATCH';
  return candidates[0] ?? null;
}

async function pendingTextareaExists() {
  return page.evaluate(`(() => {
    const pending = document.querySelector('[data-sa-pending]');
    const scope = pending ?? document.querySelector('[data-sa-overlay]');
    return scope !== null && scope.querySelector('textarea, input[type="text"]') !== null;
  })()`);
}

async function clickSelectorNow(selector) {
  const result = await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (el === null) return { clicked: false, exists: false };
    if (el.disabled === true) return { clicked: false, exists: true, disabled: true };
    el.click();
    return { clicked: true, exists: true, text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 120) };
  })()`);
  return result;
}

async function panelText() {
  return page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    if (overlay === null) return '';
    return overlay.innerText || '';
  })()`);
}

async function waitForPanel(pattern, timeoutMs = 15000, label = 'panel text') {
  return pollUntil(label, async () => {
    const text = await panelText();
    return pattern.test(text) ? text : null;
  }, timeoutMs, 500);
}

async function v02ConsoleCheck(key, label) {
  const data = await recordPageConsole(key);
  addCheck(`${label}: no console errors/exceptions/log errors`,
    data.errors.length === 0 && data.exceptions.length === 0 && data.logErrors.length === 0,
    JSON.stringify({ errors: data.errors.slice(0, 8), exceptions: data.exceptions.slice(0, 8), logErrors: data.logErrors.slice(0, 8), warnings: data.warnings.slice(0, 8) }));
  return data;
}

async function rpcValue(method, request, wrapped = true) {
  const response = await rpc(method, request, wrapped);
  const envelope = response.json?.result ?? null;
  const value = envelope?.value ?? envelope;
  return {
    status: response.status,
    envelope,
    value,
    gatewayError: envelope && envelope.ok === false && envelope.error !== undefined && value?.ok === undefined ? envelope.error : null,
  };
}

async function readPresetsReady(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const res = await rpc('agentPresets/list', {}, false);
      const presetList = res.json?.result?.value?.presets ?? [];
      const superagentPreset = presetList.find((item) => item.id === 'superagent');
      const workerPreset = presetList.find((item) => item.id === 'superagent-worker');
      last = { res, presetList, superagentPreset, workerPreset };
      if (superagentPreset !== undefined && superagentPreset.broken === undefined
        && workerPreset !== undefined && workerPreset.broken === undefined) return last;
    } catch { /* retry */ }
    await sleep(700);
  }
  return last ?? { res: { json: {} }, presetList: [], superagentPreset: undefined, workerPreset: undefined };
}

async function setAllowCreate(checked) {
  const result = await page.evaluate(`(() => {
    let input = document.querySelector('[data-sa-allow-create]');
    if (input !== null && !input.matches('input[type="checkbox"]')) input = input.querySelector('input[type="checkbox"]');
    if (input === null) {
      const labels = [...document.querySelectorAll('label')];
      const label = labels.find((el) => /允许.*自建|自建工作会话|allow.*create/i.test(el.innerText || ''));
      input = label ? label.querySelector('input[type="checkbox"]') : null;
    }
    if (input === null) return { ok: false, reason: 'no allow-create checkbox' };
    if (input.checked !== ${checked ? 'true' : 'false'}) input.click();
    return { ok: true, checked: input.checked };
  })()`);
  if (!result.ok || result.checked !== checked) throw new Error(`allow-create checkbox failed: ${JSON.stringify(result)}`);
  await sleep(500);
  return result;
}

async function selectWorkspace(preferredText) {
  const result = await page.evaluate(`(() => {
    let select = document.querySelector('[data-sa-worker-workspace]');
    if (select !== null && select.tagName !== 'SELECT') select = select.querySelector('select');
    if (select === null) return { ok: false, reason: 'no workspace select' };
    const options = [...select.options].filter((option) => option.value !== '');
    if (options.length === 0) return { ok: false, reason: 'no workspace options' };
    const wanted = ${JSON.stringify(preferredText ?? null)};
    const chosen = wanted !== null ? options.find((option) => (option.textContent || '').includes(wanted)) : null;
    const value = (chosen ?? options[0]).value;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, value);
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: select.value, text: (select.selectedOptions[0]?.textContent ?? '').trim(), options: options.map((option) => ({ value: option.value, text: (option.textContent || '').trim() })) };
  })()`);
  if (!result.ok) return result;
  await sleep(400);
  return result;
}

async function chooseWorkerPermission(permission = 'workspace-write') {
  const result = await page.evaluate(`(() => {
    const wanted = ${JSON.stringify(permission)};
    const scope = document.querySelector('[data-sa-worker-permission]');
    let input = null;
    for (const root of [scope, document].filter(Boolean)) {
      if (root.matches && root.matches('input[type="radio"]') && root.value === wanted) { input = root; break; }
      input = root.querySelector ? root.querySelector('input[type="radio"][value="' + wanted + '"]') : null;
      if (input !== null) break;
    }
    if (input !== null) {
      if (!input.checked) input.click();
      return { ok: true, kind: 'radio', checked: input.checked, value: input.value };
    }
    let select = scope;
    if (select !== null && select.tagName !== 'SELECT') select = select.querySelector('select');
    if (select !== null) {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, wanted);
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, kind: 'select', value: select.value };
    }
    return { ok: false, reason: 'no permission control' };
  })()`);
  if (!result.ok) throw new Error(`permission ${permission} not selectable: ${JSON.stringify(result)}`);
  await sleep(500);
  return result;
}

async function selectOptionByValue(selector, value) {
  const result = await page.evaluate(`(() => {
    let select = document.querySelector(${JSON.stringify(selector)});
    if (select !== null && select.tagName !== 'SELECT') select = select.querySelector('select');
    if (select === null) return { ok: false, reason: 'no select' };
    const options = [...select.options].map((option) => ({ value: option.value, text: (option.textContent || '').trim() }));
    if (!options.some((option) => option.value === ${JSON.stringify(value)})) return { ok: false, reason: 'value not found', options };
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, ${JSON.stringify(value)});
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, value: select.value, options };
  })()`);
  if (!result.ok) throw new Error(`select ${selector} value ${value} failed: ${JSON.stringify(result)}`);
  await sleep(500);
  return result;
}

async function clickCreateCaseButton() {
  const selector = (await existsSelector('[data-sa-create-case]')) ? '[data-sa-create-case]' : '[data-sa-create]';
  await page.waitFor('create-case enabled', `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el !== null && el.disabled === false; })()`, 10000);
  const before = await readV02Cases();
  const beforeIds = new Set(Object.keys(before?.cases ?? {}));
  const clicked = await clickSelectorNow(selector);
  if (!clicked.clicked) throw new Error(`create case button not clickable: ${JSON.stringify(clicked)}`);
  // Wait for a new Case to appear in cases.json (or existing case to change).
  const data = await pollUntil('v02 createCase persisted', async () => {
    const current = await readV02Cases();
    const ids = Object.keys(current?.cases ?? {});
    const fresh = ids.find((id) => !beforeIds.has(id));
    if (fresh !== undefined) return { id: fresh, caseValue: current.cases[fresh] };
    return null;
  }, 25000, 400);
  await sleep(900);
  return data;
}

async function createV02Target(title) {
  await clickNewSession();
  await ensureMode('标准模式');
  await sendPrompt(title);
  await waitForSessionRow(title);
  const id = await sessionIdOf(title);
  if (!id) throw new Error(`v02 target not created: ${title}`);
  notes.v02Targets = { ...(notes.v02Targets ?? {}), [title]: id };
  return id;
}

async function createV02Coordinator(title, key = title) {
  await clickNewSession();
  await ensureMode('Superagent');
  await sendPrompt(title);
  await waitForSessionRow(title);
  const id = await sessionIdOf(title);
  if (!id) throw new Error(`v02 coordinator not created: ${title}`);
  await page.waitFor(`coordinator dock ${title}`, `document.querySelector('[data-sa-dock="superagent"]') !== null`, 25000);
  notes.v02.coordinators[key] = id;
  return id;
}

async function selectCoordinatorAndOpenPanel(sessionId, label) {
  await selectSessionById(sessionId);
  await page.waitFor(`dock ${label}`, `document.querySelector('[data-sa-open]') !== null`, 20000);
  await openPanel();
}

async function fillSecretaryCaseForm(form) {
  await setFieldAny(['[data-sa-form-objective]', '#sa-objective'], form.objective);
  if (form.constraints !== undefined) {
    await setFieldAny(['#sa-constraints', '[data-sa-form-constraints]'], form.constraints, true);
  }
  if (form.acceptance !== undefined) {
    await setFieldAny(['[data-sa-form-acceptance]'], form.acceptance, form.acceptanceOptional === true);
  }
  await setAllowCreate(form.allowCreate !== false);
  let workspace = { ok: true, skipped: true };
  if (form.allowCreate !== false) {
    workspace = await selectWorkspace(form.workspaceText);
    if (!workspace.ok) throw new Error(`workspace selection failed: ${JSON.stringify(workspace)}`);
  }
  if (form.permission !== undefined) {
    await chooseWorkerPermission(form.permission);
  }
  if (form.targetIds !== undefined && form.targetIds.length > 0) {
    const chosen = await page.evaluate(`(() => {
      const wanted = ${JSON.stringify(form.targetIds)};
      const picked = [];
      for (const id of wanted) {
        const el = document.querySelector('[data-sa-candidate="' + id + '"]');
        if (el === null) continue;
        const input = el.querySelector('input[type="checkbox"]');
        if (input && !input.checked) input.click();
        picked.push(id);
      }
      return picked;
    })()`);
    if (chosen.length !== form.targetIds.length) throw new Error(`candidate selection failed: wanted=${JSON.stringify(form.targetIds)} picked=${JSON.stringify(chosen)}`);
    await sleep(600);
  }
  await sleep(700);
  return workspace;
}

async function createSecretaryCaseViaUI(form) {
  const workspace = await fillSecretaryCaseForm(form);
  const created = await clickCreateCaseButton();
  await page.waitFor('secretary case view', `document.querySelector('[data-sa-case]') !== null`, 15000);
  await sleep(1000);
  return { ...created, workspace };
}

function workerFactsFromCase(caseValue, refOrSessionId) {
  return (caseValue?.targets ?? []).find((target) => target.ref === refOrSessionId || target.sessionId === refOrSessionId) ?? null;
}

// ── Run A: interactive flow ────────────────────────────────────────────────

async function verifyPluginPageAndPresets() {
  // Preset registry and plugin inventory through the same authenticated RPC the UI uses.
  const ready = await readPresetsReady(30000);
  const presets = ready.res;
  const presetList = ready.presetList;
  const superagentPreset = ready.superagentPreset;
  const workerPreset = ready.workerPreset;
  addCheck('preset: agentPresets/list includes superagent', Boolean(superagentPreset), JSON.stringify(presets.json?.result ?? presets).slice(0, 1200));
  addCheck('preset: superagent is not broken', superagentPreset !== undefined && superagentPreset.broken === undefined,
    JSON.stringify(superagentPreset));
  addCheck('preset: superagent-worker registered and not broken', workerPreset !== undefined && workerPreset.broken === undefined,
    JSON.stringify(workerPreset));
  notes.presets = presetList;

  const inventory = await rpc('pluginInventory/list', {}, false);
  const inventoryResult = inventory.json?.result ?? {};
  const inventoryText = JSON.stringify(inventoryResult);
  const superagentPresetInventory = inventoryResult.value?.presets?.find?.((item) => item.id === 'superagent')
    ?? inventoryResult.value?.bundles?.find?.((item) => item.id === 'superagent')
    ?? null;
  const toolRowMatch = inventoryText.match(/\{"entryId":"superagent-tools"[^}]+\}/);
  addCheck('inventory: superagent-tools row active',
    /"entryId":"superagent-tools"[^}]*"moduleName":"dsh-superagent-coordinator\/tools"[^}]*"enabled":true[^}]*"fiberPhase":"active"/.test(inventoryText),
    toolRowMatch?.[0] ?? inventoryText.slice(0, 800));
  notes.inventory = { toolRow: toolRowMatch?.[0] ?? null, preset: superagentPresetInventory };

  // UI: Plugins page -> installed plugin -> 2 components running.
  const plugins = await page.clickText('插件', true);
  if (!plugins.clicked) await page.clickText('Plugins', true);
  await page.waitFor('plugin page', `document.body.innerText.includes('已安装插件') || document.body.innerText.includes('Installed plugins')`, 15000);
  await sleep(1200);
  let openCard = false;
  for (const label of PROFILE_LABEL_ALIASES) {
    if (openCard) break;
    openCard = (await page.clickText(label, true)).clicked;
  }
  if (!openCard) {
    openCard = await page.evaluate(`(() => {
      const wanted = ${JSON.stringify(PROFILE_LABEL_ALIASES)};
      const nodes = [...document.querySelectorAll('button, [role="button"], a, [role="listitem"]')];
      const el = nodes.find((node) => wanted.includes((node.innerText || '').trim()));
      if (el === undefined) return false;
      el.click();
      return true;
    })()`);
  }
  await sleep(2000);
  const pluginText = await page.evaluate(`document.body.innerText || ''`);
  addCheck('plugins page: detail opened', openCard, pluginText.slice(0, 600));
  addCheck('plugins page: all components running (2-3 after adding worker preset)',
    /共\s*([23])\s*个\s*·\s*\1\s*运行中|([23]) components?\s*·\s*\2 running/i.test(pluginText),
    pluginText.split('\n').filter((line) => /组件|运行中|component|running/i.test(line)).slice(0, 10).join(' | '));
  addCheck('plugins page: superagent-service, preset-superagent (and worker preset) rows',
    pluginText.includes('superagent-service') && pluginText.includes('preset-superagent')
      && /preset-superagent-worker|superagent-worker/.test(pluginText),
    pluginText.split('\n').filter((line) => /superagent|运行中|running/i.test(line)).slice(0, 12).join(' | '));
  await page.screenshot('01-plugin-active');
  notes.pluginPageText = pluginText.split('\n').filter((line) => /superagent|组件|运行中|Superagent|running/i.test(line)).slice(0, 40);

  // Reload the workspace page after the Plugins view.
  await page.navigate(page.url);
  await page.waitFor('app body', `Boolean(window.__DSH_BOOT__)`, 25000);
  await sleep(3000);
  await dismissOverlays();
  await ensureSidebar();
  const boot = await page.evaluate(`(() => {
    const entries = Array.isArray(window.__DSH_BOOT__?.entries) ? window.__DSH_BOOT__.entries : [];
    return {
      superagentEntries: entries.filter((entry) => /superagent/.test(entry.id || '')),
      resources: performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /superagent/.test(name)),
    };
  })()`);
  addCheck('boot: dsh-superagent-coordinator entry present',
    boot.superagentEntries.some((entry) => entry.id === PACKAGE_NAME), JSON.stringify(boot.superagentEntries));
  addCheck('boot: client resource loaded',
    boot.resources.some((name) => name.includes('dsh-superagent-coordinator/client.js')), JSON.stringify(boot.resources.slice(0, 6)));
  notes.boot = boot.superagentEntries;

  // Mode menu contains Superagent + description.
  // A DSH auth/model prompt can appear shortly after the first load on a
  // credential-less profile and cover the composer; dismiss it before opening
  // the mode menu, and retry once if the menu did not open.
  await dismissOverlays();
  await closeAuthModal();
  await ensureSidebar();
  await ensureMode('标准模式');
  let opened = false;
  let menuText = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await dismissOverlays();
    await closeAuthModal();
    opened = await page.evaluate(`(() => {
      const labels = ['标准模式','聊天模式','PTC 模式','极简模式','创造模式','Superagent'];
      const node = [...document.querySelectorAll('button, [role="button"]')].find((el) => labels.includes((el.innerText || el.getAttribute('aria-label') || '').trim()));
      if (node) node.click();
      return Boolean(node);
    })()`);
    await sleep(1000);
    menuText = await page.evaluate(`document.body.innerText || ''`);
    if (/Superagent\s*\n/.test(menuText)) break;
    await closeAuthModal();
  }
  addCheck('mode menu: Superagent entry', opened && /Superagent\s*\n/.test(menuText)
    && /(用户的秘书|user's secretary|secretary|接受长任务委托|自建工作会话|long-running)/i.test(menuText),
    menuText.slice(-900));
  await page.screenshot('02-mode-menu');
  await closeModeMenu();
  await ensureMode('标准模式');
}

async function runInteractiveFlow() {
  await dismissOverlays();
  await ensureSidebar();

  // Target 1.
  await ensureMode('标准模式');
  const targetSend = await sendPrompt(TARGET_1);
  const targetRow = await waitForSessionRow(TARGET_1);
  const targetId = await sessionIdOf(TARGET_1);
  addCheck('run A: target session created', Boolean(targetId) && targetRow.text.includes(TARGET_1), targetRow.text);
  notes.targetSend = targetSend;
  notes.target1 = { id: targetId, title: TARGET_1 };
  const targetState = await snapshot('target-ready');
  addCheck('run A: target has no dock before a Case', targetState.dock === null, JSON.stringify(targetState.dock));

  // Coordinator 1.
  await clickNewSession();
  await ensureMode('Superagent');
  const coordSend = await sendPrompt(COORD_1);
  const coordRow = await waitForSessionRow(COORD_1);
  const coordId = await sessionIdOf(COORD_1);
  addCheck('run A: coordinator session created', Boolean(coordId) && coordRow.text.includes(COORD_1), coordRow.text);
  notes.coordSend = coordSend;
  notes.coord1 = { id: coordId, title: COORD_1 };
  await page.waitFor('coordinator dock', `document.querySelector('[data-sa-dock="superagent"]') !== null`, 25000);
  await page.screenshot('03-coordinator-dock');

  // Sidebar tag: first appearance + marks/slot diagnostics. These checks are
  // deliberately placed before the panel flow so a missing tag reproduces at
  // the earliest point and leaves tag-diagnostics.json behind.
  await waitForRowTag(coordId, 'tag-after-coordinator');
  // The coordinator's initial no-credential turn can still be settling when
  // the tag first appears; the selected-idle assertion below must wait for the
  // Agent to actually become idle rather than sampling a transient "running".
  const idleTag = await waitForRowTagState(
    coordId,
    (row) => row.state === 'idle' && row.live === 'false',
    'tag-coordinator-idle',
    25000,
  );
  const tagDiagInitial = idleTag.diag;
  notes.tagFirst = tagDiagSummary(tagDiagInitial);
  const coordTagRow = rowTag(tagDiagInitial, coordId);
  const targetTagRow = rowTag(tagDiagInitial, targetId);
  const marksSessionsInitial = tagDiagInitial.marksRpc.unwrapped?.sessions ?? {};
  const marksOkInitial = tagDiagInitial.marksRpc.unwrapped?.ok === true;
  addCheck('sidebar tag: coordinator row renders [data-sa-superagent-tag]',
    coordTagRow?.hasTag === true,
    JSON.stringify(notes.tagFirst));
  addCheck('sidebar tag: trailing slot outlet + our registration reached the DOM',
    coordTagRow?.hasOutlet === true
      && (coordTagRow.items ?? []).some((item) => item.plugin === PACKAGE_NAME),
    JSON.stringify({ row: coordTagRow?.key, hasOutlet: coordTagRow?.hasOutlet, items: coordTagRow?.items, allSlotItems: tagDiagInitial.dom.allSlotItems }));
  addCheck('sidebar tag: page requested /api/superagent/marks',
    tagDiagInitial.appMarks.requests.length > 0 || tagDiagInitial.resourceMarks.length > 0,
    JSON.stringify({ network: tagDiagInitial.appMarks.requests, resource: tagDiagInitial.resourceMarks, resourceSuperagent: tagDiagInitial.dom.resourceSuperagent }));
  addCheck('sidebar tag: direct superagent/marks includes coordinator, no error',
    marksOkInitial && Object.prototype.hasOwnProperty.call(marksSessionsInitial, coordId),
    JSON.stringify({ ok: marksOkInitial, error: tagDiagInitial.marksRpc.unwrapped?.error ?? null, sessionKeys: Object.keys(marksSessionsInitial), mark: marksSessionsInitial[coordId] ?? null }));
  addCheck('sidebar tag: direct superagent/marks does not mark ordinary target',
    !Object.prototype.hasOwnProperty.call(marksSessionsInitial, targetId),
    JSON.stringify(Object.keys(marksSessionsInitial)));
  addCheck('sidebar tag: ordinary target row has no tag or leading mark',
    targetTagRow?.hasTag === false && targetTagRow.hasLeading === false, JSON.stringify(targetTagRow));
  addCheck('sidebar tag: selected idle coordinator is dim and not animated (selected is not active)',
    coordTagRow?.ariaSelected === 'true'
      && coordTagRow.live === 'false'
      && coordTagRow.state === 'idle'
      && coordTagRow.caseStatus === ''
      && coordTagRow.tagAnimation === 'none'
      && coordTagRow.rowAnimation === 'none'
      && Number(coordTagRow.tagOpacity) < 0.8
      && coordTagRow.rowOutlineStyle !== 'none',
    JSON.stringify({
      selected: coordTagRow?.ariaSelected,
      live: coordTagRow?.live,
      state: coordTagRow?.state,
      caseStatus: coordTagRow?.caseStatus,
      tagAnimation: coordTagRow?.tagAnimation,
      rowAnimation: coordTagRow?.rowAnimation,
      opacity: coordTagRow?.tagOpacity,
      rowOutline: coordTagRow?.rowOutline,
      rowOutlineStyle: coordTagRow?.rowOutlineStyle,
    }));
  addCheck('sidebar tag: exposes Superagent name/state via aria-label/title (not visible text)',
    coordTagRow?.tagAriaLabel !== null
      && /Superagent/.test(coordTagRow.tagAriaLabel)
      && /Superagent/.test(coordTagRow.tagTitle ?? '')
      && coordTagRow.tagAriaLabel === coordTagRow.tagTitle,
    JSON.stringify({ ariaLabel: coordTagRow?.tagAriaLabel, title: coordTagRow?.tagTitle, visibleText: coordTagRow?.tagText }));
  addCheck('sidebar tag: compact star has role=img and no visible text',
    coordTagRow?.tagRole === 'img' && coordTagRow.tagText === '' && coordTagRow.tagArchived === 'false',
    JSON.stringify({ role: coordTagRow?.tagRole, text: coordTagRow?.tagText, archived: coordTagRow?.tagArchived }));
  addCheck('sidebar tag: leading star is present, dim and static for an idle row',
    coordTagRow?.hasLeading === true
      && coordTagRow.leadingLive === 'false'
      && coordTagRow.leadingAnimation === 'none'
      && Number(coordTagRow.leadingOpacity) < 0.8
      && /Superagent/.test(coordTagRow.leadingTitle ?? ''),
    JSON.stringify({
      hasLeading: coordTagRow?.hasLeading,
      leadingTitle: coordTagRow?.leadingTitle,
      leadingLive: coordTagRow?.leadingLive,
      leadingOpacity: coordTagRow?.leadingOpacity,
      leadingAnimation: coordTagRow?.leadingAnimation,
      leadingHTML: coordTagRow?.leadingHTML,
    }));
  await page.screenshotSidebar('03b-sidebar-coordinator-idle');

  // Open panel; verify candidates from Host state and menu/placeholder fix.
  await openPanel();
  await page.waitFor('candidate list', `document.querySelectorAll('[data-sa-candidate]').length > 0`, 15000);
  const panel = await snapshot('panel-candidates');
  addCheck('panel: overlay and form visible', panel.overlay && panel.form, JSON.stringify({ overlay: panel.overlay, form: panel.form }));
  addCheck('panel: candidates include target from Host state', panel.candidates.some((candidate) => candidate.text.includes(TARGET_1)),
    JSON.stringify(panel.candidates));
  addCheck('panel: selectHint max interpolated (no {max})', !panel.tail.join('\n').includes('{max}'),
    panel.tail.filter((line) => line.includes('最多') || line.includes('{max}')).join(' | '));
  addCheck('panel: candidate list is not the stale/empty state', panel.candidates.length >= 1, String(panel.candidates.length));
  notes.panelCandidates = panel.candidates;
  await page.screenshot('04-panel-candidates');

  // Select target, fill objective/constraints, create Case.
  const selected = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('[data-sa-candidate]')].find((node) => (node.innerText || '').includes(${JSON.stringify(TARGET_1)}));
    if (el === undefined) return { ok: false };
    const input = el.querySelector('input[type="checkbox"]');
    if (input) input.click(); else el.click();
    return { ok: true, id: el.getAttribute('data-sa-candidate') };
  })()`);
  addCheck('panel: target candidate selected', selected.ok, JSON.stringify(selected));
  await sleep(800);
  await setField('#sa-objective', '协调 E2E 目标会话的职责边界与下一步');
  await setField('#sa-constraints', '不修改真实文件；不代替用户承诺');
  await sleep(900);
  const createReady = await page.evaluate(`(() => { const el = document.querySelector('[data-sa-create]'); return el === null ? null : { disabled: Boolean(el.disabled), text: (el.innerText || '').trim() }; })()`);
  addCheck('case: create button enabled', createReady !== null && createReady.disabled === false, JSON.stringify(createReady));
  await page.screenshot('05-panel-form-filled');
  const created = await page.evaluate(`(() => { const el = document.querySelector('[data-sa-create]'); el.click(); return true; })()`);
  await page.waitFor('case view', `document.querySelector('[data-sa-case]') !== null`, 20000);
  await sleep(1600);
  const caseView = await snapshot('case-created');
  addCheck('case: created and visible', created && caseView.caseView !== null, caseView.caseView);
  const casesAfterCreate = await readCases();
  const createdCase = casesAfterCreate?.cases?.[caseView.caseView] ?? null;
  addCheck('case: Host state persisted target + objective', createdCase?.status === 'active'
    && createdCase.targets.some((target) => target.sessionId === targetId)
    && createdCase.objective.includes('职责边界'), JSON.stringify({ status: createdCase?.status, targets: createdCase?.targets, objective: createdCase?.objective }));
  addCheck('case: audit has createCase', (createdCase?.audit ?? []).some((entry) => entry.action === 'createCase'),
    JSON.stringify((createdCase?.audit ?? []).map((entry) => entry.action)));
  notes.case1 = { id: caseView.caseView, status: createdCase?.status };
  await page.screenshot('06-case-created');

  // Active Case: the selected coordinator tag switches to live and the row
  // receives the aurora flow; an ordinary target still carries no tag.
  const activeTagState = await waitForRowTagState(
    coordId,
    (row) => row.live === 'true' && row.tagAnimation !== 'none' && row.rowAnimation !== 'none' && Number(row.tagOpacity) >= 0.99,
    'tag-active-case',
    15000,
  );
  notes.tagActive = tagDiagSummary(activeTagState.diag);
  addCheck('sidebar tag: active Case marks coordinator live + animates tag and row',
    activeTagState.row?.live === 'true'
      && ['working', 'running'].includes(activeTagState.row.state)
      && activeTagState.row.caseStatus === 'active'
      && activeTagState.row.tagAnimation !== 'none'
      && activeTagState.row.rowAnimation !== 'none'
      && Number(activeTagState.row.tagOpacity) >= 0.99,
    JSON.stringify({
      live: activeTagState.row?.live,
      state: activeTagState.row?.state,
      caseStatus: activeTagState.row?.caseStatus,
      selected: activeTagState.row?.ariaSelected,
      tagAnimation: activeTagState.row?.tagAnimation,
      rowAnimation: activeTagState.row?.rowAnimation,
      opacity: activeTagState.row?.tagOpacity,
      tag: tagDiagSummary(activeTagState.diag),
    }));
  await page.screenshotSidebar('06b-sidebar-active-case');

  // Target read-only view.
  await closePanel();
  await selectSession(TARGET_1);
  await page.waitFor('target dock after case', `document.querySelector('[data-sa-dock="target"]') !== null`, 20000);
  await openPanel();
  await page.waitFor('target case view', `document.querySelector('[data-sa-case]') !== null`, 15000);
  await sleep(900);
  const targetPanel = await snapshot('target-readonly');
  addCheck('target panel: read-only (no approve/reject/revoke)',
    targetPanel.approve === false && targetPanel.reject === false && targetPanel.revokeRequest === false,
    JSON.stringify({ approve: targetPanel.approve, reject: targetPanel.reject, revoke: targetPanel.revokeRequest }));
  const targetSelf = await page.evaluate(`(() => {
    const wanted = ${JSON.stringify(TARGET_1)};
    const section = document.querySelector('[data-sa-participants]');
    const rows = [...(section?.querySelectorAll('[data-sa-target]') ?? [])];
    const row = rows.find((node) => (node.innerText || '').includes(wanted));
    const text = row ? (row.innerText || '').split('\\n').map((line) => line.trim()).filter(Boolean) : [];
    return { found: Boolean(row), text, self: Boolean(row) && text.includes('你') };
  })()`);
  addCheck('target panel: shows case and marks this session as the target',
    targetPanel.caseView !== null && targetSelf.found && targetSelf.self,
    JSON.stringify({ targetSelf, tail: targetPanel.tail.slice(-10) }));
  await page.screenshot('07-target-readonly');
  notes.targetPanel = { caseView: targetPanel.caseView, tail: targetPanel.tail.slice(-10) };
  // Selecting the target leaves the coordinator unselected, but the active Case
  // must keep its row/tag flowing; the target row itself must stay untagged.
  const targetTagState = await waitForRowTagState(
    coordId,
    (row) => row.live === 'true' && row.ariaSelected === 'false' && row.tagAnimation !== 'none' && row.rowAnimation !== 'none',
    'tag-target-selected-case-active',
    15000,
  );
  const targetTagStateTarget = rowTag(targetTagState.diag, targetId);
  notes.tagTargetSelected = tagDiagSummary(targetTagState.diag);
  addCheck('sidebar tag: unselected coordinator still animates while Case is active',
    targetTagState.row?.ariaSelected === 'false'
      && targetTagState.row?.live === 'true'
      && ['working', 'running'].includes(targetTagState.row.state)
      && targetTagState.row.caseStatus === 'active'
      && targetTagState.row.tagAnimation !== 'none'
      && targetTagState.row.rowAnimation !== 'none',
    JSON.stringify({
      selected: targetTagState.row?.ariaSelected,
      live: targetTagState.row?.live,
      state: targetTagState.row?.state,
      caseStatus: targetTagState.row?.caseStatus,
      tagAnimation: targetTagState.row?.tagAnimation,
      rowAnimation: targetTagState.row?.rowAnimation,
      tag: tagDiagSummary(targetTagState.diag),
    }));
  addCheck('sidebar tag: ordinary target row stays untagged while Case is active',
    targetTagStateTarget?.hasTag === false && targetTagStateTarget.hasLeading === false,
    JSON.stringify(targetTagStateTarget));
  await page.screenshotSidebar('07b-sidebar-target-selected-case-active');
  await closePanel();

  // Revoke the Case.
  await selectSessionById(notes.coord1.id);
  await openPanel();
  await page.waitFor('coordinator case view', `document.querySelector('[data-sa-case]') !== null`, 15000);
  const revokeRequest = await page.evaluate(`(() => { const el = document.querySelector('[data-sa-revoke-request]'); if (!el) return false; el.click(); return true; })()`);
  addCheck('revoke: request button present', revokeRequest);
  await page.waitFor('revoke confirm', `document.querySelector('[data-sa-revoke-confirm-button]') !== null`, 10000);
  await page.screenshot('08-revoke-confirm');
  await page.evaluate(`(() => { document.querySelector('[data-sa-revoke-confirm-button]').click(); return true; })()`);
  const revokedCase = await waitForCaseStatus(notes.case1.id, 'revoked', 20000);
  await sleep(1500);
  addCheck('revoke: state revoked + audit', revokedCase.audit.some((entry) => entry.action === 'revokeCase' && entry.actor === 'user'),
    JSON.stringify(revokedCase.audit.map((entry) => `${entry.actor}:${entry.action}`)));
  await page.screenshot('09-revoked');

  // Selected terminal state: the row may keep its static selected outline, but
  // the tag must be dim with no animation (active is running/Case only).
  const revokedSelectedTagState = await waitForRowTagState(
    coordId,
    (row) => row.live === 'false' && row.ariaSelected === 'true' && row.tagAnimation === 'none' && row.rowAnimation === 'none' && Number(row.tagOpacity) < 0.8,
    'tag-revoked-selected-dim',
    15000,
  );
  notes.tagRevokedSelected = tagDiagSummary(revokedSelectedTagState.diag);
  addCheck('sidebar tag: selected terminal coordinator is dim/no-animation',
    revokedSelectedTagState.row?.ariaSelected === 'true'
      && revokedSelectedTagState.row.live === 'false'
      && revokedSelectedTagState.row.state === 'terminal'
      && revokedSelectedTagState.row.caseStatus === 'revoked'
      && revokedSelectedTagState.row.tagAnimation === 'none'
      && revokedSelectedTagState.row.rowAnimation === 'none'
      && Number(revokedSelectedTagState.row.tagOpacity) < 0.8
      && revokedSelectedTagState.row.rowOutlineStyle !== 'none',
    JSON.stringify({
      selected: revokedSelectedTagState.row?.ariaSelected,
      live: revokedSelectedTagState.row?.live,
      state: revokedSelectedTagState.row?.state,
      caseStatus: revokedSelectedTagState.row?.caseStatus,
      tagAnimation: revokedSelectedTagState.row?.tagAnimation,
      rowAnimation: revokedSelectedTagState.row?.rowAnimation,
      opacity: revokedSelectedTagState.row?.tagOpacity,
      rowOutline: revokedSelectedTagState.row?.rowOutline,
      rowOutlineStyle: revokedSelectedTagState.row?.rowOutlineStyle,
      tag: tagDiagSummary(revokedSelectedTagState.diag),
    }));
  await page.screenshotSidebar('09a-sidebar-revoked-selected-dim');

  // Hover card (`sidebar.session.row.hover`): full identity + current state even
  // though the trailing mark is now a compact, text-less star.
  // Close the panel first: its scrim intercepts pointer events over the sidebar.
  await closePanel();
  const terminalHover = await hoverRowAndReadCard(coordId, 'terminal-hover');
  notes.hoverTerminal = terminalHover;
  await page.screenshot('09c-hover-terminal');
  addCheck('sidebar hover card: full Superagent identity + revoked state on hover',
    terminalHover.card !== null
      && terminalHover.card.visible === true
      && terminalHover.card.role === 'group'
      && /Superagent/.test(`${terminalHover.card.ariaLabel} ${terminalHover.card.title} ${terminalHover.card.text}`)
      && /已撤销|revoked/i.test(`${terminalHover.card.text} ${terminalHover.card.title}`)
      && terminalHover.card.live === 'false'
      && terminalHover.card.state === 'terminal',
    JSON.stringify(terminalHover).slice(0, 1400));
  await moveMouseAway();
  await openPanel();
  await page.waitFor('coordinator case view after hover', `document.querySelector('[data-sa-case]') !== null`, 15000);

  // Terminal new-case UI (client-dev asked): returns to candidate form.
  await page.waitFor('new case button', `document.querySelector('[data-sa-new-case]') !== null`, 15000);
  await page.evaluate(`(() => { document.querySelector('[data-sa-new-case]').click(); return true; })()`);
  await page.waitFor('new case form', `document.querySelector('[data-sa-form]') !== null && document.querySelectorAll('[data-sa-candidate]').length > 0`, 15000);
  await sleep(900);
  const newCaseForm = await snapshot('new-case-form');
  addCheck('terminal: new-case form restores candidates', newCaseForm.form && newCaseForm.candidates.some((candidate) => candidate.text.includes(TARGET_1)),
    JSON.stringify(newCaseForm.candidates));
  await page.screenshot('10-new-case-form');
  await closePanel();

  // Target dock must hide once the Case ends (no waiting for the slow 15s poll).
  await selectSessionById(notes.target1.id);
  await waitForDockAbsent('target dock hidden after revoke');
  addCheck('target dock hidden after Case ends', true);

  // After revoke, with the target selected and the coordinator unselected, the
  // coordinator tag must fall back to the quiet dim state (no animations).
  const revokedTagState = await waitForRowTagState(
    coordId,
    (row) => row.live === 'false' && row.ariaSelected === 'false' && row.tagAnimation === 'none' && Number(row.tagOpacity) < 0.7,
    'tag-dim-after-revoke',
    15000,
  );
  const revokedTargetRow = rowTag(revokedTagState.diag, targetId);
  notes.tagRevoked = tagDiagSummary(revokedTagState.diag);
  addCheck('sidebar tag: revoked unselected coordinator returns to dim/no-animation state',
    revokedTagState.row?.ariaSelected === 'false'
      && revokedTagState.row?.live === 'false'
      && revokedTagState.row.state === 'terminal'
      && revokedTagState.row.caseStatus === 'revoked'
      && revokedTagState.row.tagAnimation === 'none'
      && revokedTagState.row.rowAnimation === 'none'
      && Number(revokedTagState.row.tagOpacity) < 0.7,
    JSON.stringify({
      selected: revokedTagState.row?.ariaSelected,
      live: revokedTagState.row?.live,
      state: revokedTagState.row?.state,
      caseStatus: revokedTagState.row?.caseStatus,
      tagAnimation: revokedTagState.row?.tagAnimation,
      rowAnimation: revokedTagState.row?.rowAnimation,
      opacity: revokedTagState.row?.tagOpacity,
      tag: tagDiagSummary(revokedTagState.diag),
    }));
  addCheck('sidebar tag: target row has no tag or leading mark after revoke',
    revokedTargetRow?.hasTag === false && revokedTargetRow.hasLeading === false, JSON.stringify(revokedTargetRow));
  await page.screenshotSidebar('09b-sidebar-revoked-dim');

  // Target 2 + coordinator 2 for the seeded pending tests.
  await clickNewSession();
  await ensureMode('标准模式');
  await sendPrompt(TARGET_2);
  await waitForSessionRow(TARGET_2);
  const target2Id = await sessionIdOf(TARGET_2);
  notes.target2 = { id: target2Id, title: TARGET_2 };
  await clickNewSession();
  await ensureMode('Superagent');
  await sendPrompt(COORD_2);
  await waitForSessionRow(COORD_2);
  const coord2Id = await sessionIdOf(COORD_2);
  notes.coord2 = { id: coord2Id, title: COORD_2 };
  await page.waitFor('coordinator 2 dock', `document.querySelector('[data-sa-dock="superagent"]') !== null`, 25000);
  addCheck('run A: second target/coordinator sessions created',
    Boolean(target2Id) && Boolean(coord2Id), JSON.stringify({ target2Id, coord2Id }));

  // A third Superagent Session with NO Case: after the Host restart it is a cold
  // Session whose mark can only come from the agentPreset projection, not from
  // Case fallback. Run B checks its tag before selecting anything.
  await clickNewSession();
  await ensureMode('Superagent');
  await sendPrompt(COORD_3);
  await waitForSessionRow(COORD_3);
  const coord3Id = await sessionIdOf(COORD_3);
  notes.coord3 = { id: coord3Id, title: COORD_3 };
  await page.waitFor('coordinator 3 dock', `document.querySelector('[data-sa-dock="superagent"]') !== null`, 25000);
  addCheck('run A: no-Case cold coordinator created', Boolean(coord3Id), JSON.stringify(notes.coord3));

  // Compact 249px sidebar: DSH's stored minimum is 264px, so override the grid
  // track for this measurement only, then restore it. The compact star must not
  // clip titles; leading stars exist for Superagent rows only; the idle hover
  // card still exposes the full identity at this width.
  const compact = await compact249LayoutCheck();
  notes.compact249 = compact.metrics;
  addCheck('compact 249px: sidebar column, root and rows measured at 249px',
    Math.abs(compact.metrics.sidebarWidth - 249) <= 2
      && compact.metrics.rootWidth === 249
      && compact.metrics.rows.length >= 5
      && compact.metrics.rows.every((row) => row.rect.w <= 249),
    JSON.stringify({ setup: compact.setup, sidebarWidth: compact.metrics.sidebarWidth, rootWidth: compact.metrics.rootWidth, viewport: compact.metrics.viewport, rowWidths: compact.metrics.rows.map((row) => row.rect.w) }));
  addCheck('compact 249px: all Session titles remain untruncated with compact trailing star',
    compact.metrics.rows.length >= 5
      && compact.metrics.rows.every((row) => row.truncated === false && row.textWidth > 0 && row.textWidth <= row.titleClientWidth + 1),
    JSON.stringify(compact.metrics.rows));
  const compactCoordIds = new Set([notes.coord1.id, notes.coord2.id, notes.coord3.id].map((id) => `session:${id}`));
  const compactTargetIds = new Set([notes.target1.id, notes.target2.id].map((id) => `session:${id}`));
  const compactCoordRows = compact.metrics.rows.filter((row) => compactCoordIds.has(row.key));
  const compactTargetRows = compact.metrics.rows.filter((row) => compactTargetIds.has(row.key));
  addCheck('compact 249px: Superagent rows keep leading stars; target rows stay untagged/unled',
    compactCoordRows.length === 3
      && compactCoordRows.every((row) => row.hasLeading === true && row.hasTag === true)
      && compactTargetRows.length === 2
      && compactTargetRows.every((row) => row.hasLeading === false && row.hasTag === false),
    JSON.stringify({ coordRows: compactCoordRows, targetRows: compactTargetRows }));
  await page.screenshotSidebar('12a-sidebar-249');
  const idleHover = await hoverRowAndReadCard(notes.coord3.id, 'compact-idle-hover');
  notes.hoverIdle = idleHover;
  await page.screenshot('12b-hover-idle-249');
  addCheck('sidebar hover card: idle coordinator shows full identity + idle state at 249px',
    idleHover.card !== null
      && idleHover.card.visible === true
      && idleHover.card.role === 'group'
      && /Superagent/.test(`${idleHover.card.ariaLabel} ${idleHover.card.title} ${idleHover.card.text}`)
      && /空闲|idle/i.test(`${idleHover.card.text} ${idleHover.card.title}`)
      && idleHover.card.live === 'false'
      && idleHover.card.state === 'idle',
    JSON.stringify(idleHover).slice(0, 1400));
  await moveMouseAway();
  await compact.restore();
  addCheck('compact 249px: sidebar grid restored after measurement', true);
}

// ── Seeded pending Cases for run B ─────────────────────────────────────────

function buildSeedCase({ id, superagent, target, hash, title }) {
  const now = Date.now();
  const text = `${title}：双方确认由 Superagent 记录本次协议，用户批准后才生效。`;
  const conditions = '不执行任何文件或外部动作；目标会话自己的审批仍然有效。';
  const proposal = {
    id: 'P-1', round: 1, text, conditions, hash: `proposal-${hash}`,
    createdAt: now - 2000, status: 'accepted', sentTo: ['A'],
    responses: { A: { response: 'accept', reason: 'seeded accept', evidence: 'ACCEPT P-1', replySeq: 1, at: now - 1000 } },
  };
  return {
    id,
    superagentSessionId: superagent.id,
    superagentTitle: superagent.title,
    objective: `${title}：验证待确认区、批准/拒绝与 hash 校验`,
    constraints: '仅隔离测试；不执行任何动作',
    status: 'awaiting_user',
    createdAt: now - 5000,
    updatedAt: now - 1000,
    expiresAt: now + 2 * 60 * 60 * 1000,
    budget: { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 },
    usage: { rounds: 1, messagesSent: 1, perTarget: { A: 1 } },
    targets: [{
      ref: 'A', sessionId: target.id, title: target.title, cwd: '', workspace: 'default-workspace', sent: 1, awaitAfterSeq: null,
    }],
    proposals: [proposal],
    currentProposalId: 'P-1',
    agreement: {
      kind: 'agreement', proposalId: 'P-1', hash, text, conditions, acceptedBy: ['A'],
      responses: proposal.responses, createdAt: now - 1000, userDecision: null,
    },
    pending: { kind: 'agreement', proposalId: 'P-1', hash, summary: text },
    audit: [
      { ts: now - 5000, actor: 'user', action: 'createCase', details: `seeded targets=A:${target.id}` },
      { ts: now - 4000, actor: 'superagent', action: 'propose', details: 'P-1 round=1 (seeded)' },
      { ts: now - 3000, actor: 'target', action: 'record:accept', details: `A:${target.id} proposal=P-1 (seeded)` },
      { ts: now - 1000, actor: 'superagent', action: 'finalize', details: `agreement; hash=${hash} (seeded)` },
    ],
  };
}

async function stopAndSeed() {
  const beforeStop = await readCases();
  saveJson(join(resultsDir, 'runA-state-cases.json'), beforeStop);
  if (page !== null) {
    notes.consoleA = {
      errors: page.consoleErrors,
      warnings: page.consoleWarnings.slice(0, 20),
      exceptions: page.exceptions,
      logErrors: page.logErrors,
    };
    await page.close();
    page = null;
  }
  addCheck('run A browser: no console errors', notes.consoleA.errors.length === 0, notes.consoleA.errors.slice(0, 6).join(' | '));
  addCheck('run A browser: no uncaught exceptions', notes.consoleA.exceptions.length === 0, JSON.stringify(notes.consoleA.exceptions.slice(0, 4)));
  stopHost(hostRun, 'hostA');
  await waitForHostExit(hostRun);
  hostRun = null;
  await sleep(800);

  const data = beforeStop ?? { version: 1, cases: {} };
  const seedSuffix = STAMP.replace(/[^0-9A-Za-z]/g, '');
  const seedAprId = `C-SEED-APR-${seedSuffix}`;
  const seedRejId = `C-SEED-REJ-${seedSuffix}`;
  const seedAprHash = `seed-apr-hash-${seedSuffix}`;
  const seedRejHash = `seed-rej-hash-${seedSuffix}`;
  const caseApr = buildSeedCase({
    id: seedAprId, superagent: notes.coord1, target: notes.target1, hash: seedAprHash,
    title: 'Seeded approve-path agreement',
  });
  const caseRej = buildSeedCase({
    id: seedRejId, superagent: notes.coord2, target: notes.target2, hash: seedRejHash,
    title: 'Seeded reject-path agreement',
  });
  data.cases[seedAprId] = caseApr;
  data.cases[seedRejId] = caseRej;
  // Recompute latest/ordering deterministically for both coordinators.
  const casesFile = join(tempHome, 'superagent', 'cases.json');
  writeFileSync(casesFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const auditFile = join(tempHome, 'superagent', 'audit.jsonl');
  for (const item of [caseApr, caseRej]) {
    for (const entry of item.audit) appendFileSync(auditFile, `${JSON.stringify({ caseId: item.id, ...entry })}\n`, 'utf8');
  }
  saveJson(join(resultsDir, 'seeded-cases.json'), { caseAprId: seedAprId, caseRejId: seedRejId, caseApr, caseRej });
  notes.seed = { caseAprId: seedAprId, caseRejId: seedRejId, caseAprHash: seedAprHash, caseRejHash: seedRejHash };
}

async function runSeededPendingFlow(port) {
  hostRun = await startHost('hostB', port);
  notes.hostUrlB = hostRun.url;
  const hostBLogs = hostRun.hostLogs;
  notes.hostLogsB = hostBLogs;
  if (!hostBLogs.serviceReady || !hostBLogs.toolsRegistered) {
    notes.hostLogsNote = notes.hostLogsNote ?? 'Host does not emit [superagent] startup logs (ctx.logger unavailable); using agentPresets/list + pluginInventory/list as evidence.';
  }
  page = await launchBrowser(hostRun.url);
  await page.waitFor('app', `Boolean(window.__DSH_BOOT__ && document.body.innerText.length > 5)`, 25000);
  await sleep(3000);
  await dismissOverlays();
  await ensureSidebar();
  const boot = await page.evaluate(`(() => {
    const entries = Array.isArray(window.__DSH_BOOT__?.entries) ? window.__DSH_BOOT__.entries : [];
    return entries.filter((entry) => /superagent/.test(entry.id || ''));
  })()`);
  addCheck('run B: client boot entry present after restart', boot.some((entry) => entry.id === PACKAGE_NAME), JSON.stringify(boot));

  // Cold, no-Case Superagent Session after Host restart: only the projection
  // can identify it (no live Agent / no Case fallback), so its tag proves the
  // sidebar marks path did not regress to header/Case-only detection.
  const coldTagState = await waitForRowTagState(
    notes.coord3.id,
    (row) => row.hasTag && row.live === 'false' && row.tagAnimation === 'none' && row.rowAnimation === 'none' && Number(row.tagOpacity) < 0.8,
    'tag-cold-no-case',
    15000,
  );
  const coldTagRow = coldTagState.row;
  const coldDiag = coldTagState.diag;
  const coldMarks = coldDiag.marksRpc.unwrapped?.sessions ?? {};
  addCheck('sidebar tag: cold no-Case coordinator tagged after restart (projection path)',
    coldTagRow?.hasTag === true
      && coldTagRow.live === 'false'
      && coldTagRow.state === 'idle'
      && coldTagRow.tagAnimation === 'none'
      && coldTagRow.rowAnimation === 'none'
      && Number(coldTagRow.tagOpacity) < 0.8
      && /Superagent/.test(coldTagRow.tagAriaLabel ?? ''),
    JSON.stringify({ tag: tagDiagSummary(coldDiag), coord3: coldTagRow }));
  addCheck('sidebar tag: cold no-Case mark + both seeded coordinators present, targets absent',
    coldMarks[notes.coord3.id]?.caseId === null
      && coldMarks[notes.coord3.id]?.isSuperagent === true
      && coldMarks[notes.coord1.id]?.caseStatus === 'awaiting_user'
      && coldMarks[notes.coord2.id]?.caseStatus === 'awaiting_user'
      && !Object.prototype.hasOwnProperty.call(coldMarks, notes.target1.id)
      && !Object.prototype.hasOwnProperty.call(coldMarks, notes.target2.id),
    JSON.stringify({ keys: Object.keys(coldMarks), coord3: coldMarks[notes.coord3.id] ?? null }));
  addCheck('sidebar tag: ordinary target rows have no tag after cold restart',
    rowTag(coldDiag, notes.target1.id)?.hasTag === false && rowTag(coldDiag, notes.target1.id)?.hasLeading === false
      && rowTag(coldDiag, notes.target2.id)?.hasTag === false && rowTag(coldDiag, notes.target2.id)?.hasLeading === false,
    JSON.stringify({
      target1: rowTag(coldDiag, notes.target1.id)?.hasTag,
      target2: rowTag(coldDiag, notes.target2.id)?.hasTag,
    }));
  addCheck('sidebar tag: cold idle coordinator leading star is present, dim and static',
    coldTagRow?.hasLeading === true
      && coldTagRow.leadingLive === 'false'
      && coldTagRow.leadingAnimation === 'none'
      && Number(coldTagRow.leadingOpacity) < 0.8
      && /Superagent/.test(coldTagRow.leadingTitle ?? ''),
    JSON.stringify({
      hasLeading: coldTagRow?.hasLeading,
      leadingTitle: coldTagRow?.leadingTitle,
      leadingLive: coldTagRow?.leadingLive,
      leadingOpacity: coldTagRow?.leadingOpacity,
      leadingAnimation: coldTagRow?.leadingAnimation,
      leadingHTML: coldTagRow?.leadingHTML,
    }));
  await page.screenshotSidebar('10c-sidebar-cold-no-case');

  // Coordinator A: pending agreement UI + wrong-hash RPC + approve.
  await selectSessionById(notes.coord1.id);
  await page.waitFor('coordinator A dock', `document.querySelector('[data-sa-dock="superagent"]') !== null`, 20000);
  await openPanel();
  await page.waitFor('pending UI', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  const pendingA = await snapshot('seeded-pending-a');
  addCheck('seeded A: pending section and approve/reject buttons',
    pendingA.pending === 'agreement' && pendingA.approve && pendingA.reject,
    JSON.stringify({ pending: pendingA.pending, approve: pendingA.approve, reject: pendingA.reject }));
  addCheck('seeded A: hash shown', pendingA.tail.some((line) => line.includes(notes.seed.caseAprHash)),
    pendingA.tail.filter((line) => /hash|Hash/i.test(line)).join(' | '));
  await page.screenshot('11-seeded-pending');
  const pendingTagState = await waitForRowTagState(
    notes.coord1.id,
    (row) => row.live === 'true' && row.ariaSelected === 'true' && row.tagAnimation !== 'none' && row.rowAnimation !== 'none',
    'tag-seeded-pending-a',
    15000,
  );
  const pendingTargetRow = rowTag(pendingTagState.diag, notes.target1.id);
  const seededMarks = pendingTagState.diag.marksRpc.unwrapped?.sessions ?? {};
  addCheck('sidebar tag: awaiting_user coordinator tag live + animated after Host restart',
    pendingTagState.row?.ariaSelected === 'true'
      && pendingTagState.row?.live === 'true'
      && pendingTagState.row.state === 'awaiting'
      && pendingTagState.row.tagAnimation !== 'none'
      && pendingTagState.row.rowAnimation !== 'none'
      && Number(pendingTagState.row.tagOpacity) >= 0.99,
    JSON.stringify({ tag: tagDiagSummary(pendingTagState.diag) }));
  addCheck('sidebar tag: marks RPC includes both seeded coordinators (and not their targets)',
    Object.prototype.hasOwnProperty.call(seededMarks, notes.coord1.id)
      && Object.prototype.hasOwnProperty.call(seededMarks, notes.coord2.id)
      && !Object.prototype.hasOwnProperty.call(seededMarks, notes.target1.id)
      && !Object.prototype.hasOwnProperty.call(seededMarks, notes.target2.id),
    JSON.stringify({ keys: Object.keys(seededMarks), coord1: seededMarks[notes.coord1.id] ?? null, coord2: seededMarks[notes.coord2.id] ?? null }));
  addCheck('sidebar tag: target rows stay untagged while awaiting_user',
    pendingTargetRow?.hasTag === false && pendingTargetRow.hasLeading === false, JSON.stringify(pendingTargetRow));
  await page.screenshotSidebar('11b-sidebar-seeded-pending');

  // Hover card for a live (awaiting_user) coordinator after the Host restart.
  // Close the panel first so the sidebar row receives the pointer events.
  await closePanel();
  const awaitingHover = await hoverRowAndReadCard(notes.coord1.id, 'awaiting-hover');
  notes.hoverAwaiting = awaitingHover;
  await page.screenshot('11c-hover-awaiting');
  addCheck('sidebar hover card: full identity + awaiting state, live on hover',
    awaitingHover.card !== null
      && awaitingHover.card.visible === true
      && awaitingHover.card.role === 'group'
      && /Superagent/.test(`${awaitingHover.card.ariaLabel} ${awaitingHover.card.title} ${awaitingHover.card.text}`)
      && /待确认|awaiting/i.test(`${awaitingHover.card.text} ${awaitingHover.card.title}`)
      && awaitingHover.card.live === 'true'
      && awaitingHover.card.state === 'awaiting',
    JSON.stringify(awaitingHover).slice(0, 1400));
  await moveMouseAway();

  // prefers-reduced-motion: motion stops, but live status stays highlighted.
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(700);
  const reducedDiag = await collectTagDiagnostics('reduced-motion-awaiting');
  const reducedRow = rowTag(reducedDiag, notes.coord1.id);
  notes.tagReducedMotion = tagDiagSummary(reducedDiag);
  addCheck('sidebar tag: reduced-motion disables animations but keeps live highlight',
    reducedRow?.live === 'true'
      && reducedRow.state === 'awaiting'
      && reducedRow.tagAnimation === 'none'
      && reducedRow.rowAnimation === 'none'
      && reducedRow.tagOpacity === '1',
    JSON.stringify({ row: reducedRow, tag: tagDiagSummary(reducedDiag) }));
  await page.screenshotSidebar('11d-sidebar-reduced-motion');
  await page.send('Emulation.setEmulatedMedia', { features: [] });
  await sleep(800);

  // Target A read-only pending view.
  await closePanel();
  await selectSessionById(notes.target1.id);
  await page.waitFor('target A dock', `document.querySelector('[data-sa-dock="target"]') !== null`, 20000);
  await openPanel();
  await page.waitFor('target A pending', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  const targetPendingA = await snapshot('target-pending-a');
  addCheck('seeded A: target pending is read-only (no approve/reject/revoke)',
    targetPendingA.approve === false && targetPendingA.reject === false && targetPendingA.revokeRequest === false,
    JSON.stringify({ approve: targetPendingA.approve, reject: targetPendingA.reject, revoke: targetPendingA.revokeRequest }));
  await page.screenshot('12-target-pending-readonly');
  await closePanel();

  // Direct RPC with a stale hash -> HASH_MISMATCH.
  await selectSessionById(notes.coord1.id);
  await openPanel();
  await page.waitFor('pending UI for hash check', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  const hashProbe = await rpc('superagent/approveAgreement', { caseId: notes.seed.caseAprId, hash: 'deadbeef' });
  // The gateway wraps the Remote result as {ok:true, value:<remote result>}.
  const hashEnvelope = hashProbe.json?.result ?? null;
  const hashResult = hashEnvelope?.value ?? hashEnvelope;
  addCheck('hash mismatch: Remote rejects stale hash', hashResult?.ok === false && hashResult?.error === 'HASH_MISMATCH',
    JSON.stringify(hashResult).slice(0, 800));
  notes.hashMismatchRpc = hashResult;
  const stillPending = await readCases();
  addCheck('hash mismatch: Case remains awaiting_user', stillPending?.cases?.[notes.seed.caseAprId]?.status === 'awaiting_user',
    stillPending?.cases?.[notes.seed.caseAprId]?.status);

  // Try the UI error path: tamper the approve request hash, click approve, expect
  // an alert, then restore fetch and approve for real. If the client does not use
  // window.fetch (or the alert appears differently), fall back gracefully.
  let uiErrorText = null;
  await page.evaluate(`(() => {
    window.__e2eOriginalFetch = window.fetch;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (url.includes('/api/superagent/approveAgreement') && init && typeof init.body === 'string') {
        try {
          const body = JSON.parse(init.body);
          if (body && body.payload && body.payload.args && body.payload.args.request) body.payload.args.request.hash = 'deadbeef';
          init = { ...init, body: JSON.stringify(body) };
        } catch { /* leave body unchanged */ }
      }
      return window.__e2eOriginalFetch(input, init);
    };
    return true;
  })()`);
  await page.evaluate(`(() => { const el = document.querySelector('[data-sa-approve]'); if (el) el.click(); return Boolean(el); })()`);
  try {
    await pollUntil('UI HASH_MISMATCH alert or confirmation', async () => {
      const state = await page.evaluate(`(() => ({
        alert: [...document.querySelectorAll('.sa-error, [role="alert"]')].map((el) => (el.innerText || '').trim()).filter(Boolean).join(' | '),
        approve: document.querySelector('[data-sa-approve]') !== null,
      }))()`);
      if (state.alert !== '') return { kind: 'alert', alert: state.alert };
      const data = await readCases();
      if (data?.cases?.[notes.seed.caseAprId]?.status === 'confirmed') return { kind: 'confirmed' };
      return null;
    }, 10000, 350).then((result) => {
      if (result.kind === 'alert') uiErrorText = result.alert;
      else notes.uiErrorPath = 'request succeeded despite tamper (fetch override not used by client)';
    });
  } catch (error) {
    notes.uiErrorPath = `no alert observed: ${error.message}`;
  }
  await page.evaluate(`(() => { if (window.__e2eOriginalFetch) window.fetch = window.__e2eOriginalFetch; return true; })()`);
  if (uiErrorText !== null) {
    addCheck('hash mismatch: UI surfaces error message', /协议已变化|agreement changed|HASH_MISMATCH/i.test(uiErrorText), uiErrorText);
    await page.screenshot('13-hash-mismatch-error');
    await sleep(900);
  } else {
    addWarning(`UI HASH_MISMATCH error path not observed: ${notes.uiErrorPath}`);
  }

  // Approve for real (unless the tampered request somehow succeeded).
  let confirmedData = await readCases();
  let confirmed = confirmedData?.cases?.[notes.seed.caseAprId] ?? null;
  if (confirmed?.status !== 'confirmed') {
    await page.waitFor('approve button enabled', `(() => { const el = document.querySelector('[data-sa-approve]'); return el !== null && el.disabled === false; })()`, 10000);
    await page.evaluate(`(() => { document.querySelector('[data-sa-approve]').click(); return true; })()`);
    confirmed = await waitForCaseStatus(notes.seed.caseAprId, 'confirmed', 20000);
  }
  addCheck('approve: Case confirmed + user approval audit',
    confirmed?.status === 'confirmed' && (confirmed?.audit ?? []).some((entry) => entry.action === 'approveAgreement' && entry.actor === 'user')
      && confirmed?.agreement?.userDecision?.decision === 'approved',
    JSON.stringify({ status: confirmed?.status, audit: (confirmed?.audit ?? []).map((entry) => `${entry.actor}:${entry.action}`), decision: confirmed?.agreement?.userDecision }));
  await sleep(1400);
  await page.screenshot('14-approved');

  // The coordinator stays selected after approval; selected terminal must be
  // calm (dim, no flow) with only the static selected outline.
  const approvedSelectedTagState = await waitForRowTagState(
    notes.coord1.id,
    (row) => row.live === 'false' && row.ariaSelected === 'true' && row.state === 'terminal'
      && row.caseStatus === 'confirmed' && row.tagAnimation === 'none' && row.rowAnimation === 'none'
      && Number(row.tagOpacity) < 0.8 && row.rowOutlineStyle !== 'none',
    'tag-approved-selected-dim',
    15000,
  );
  notes.tagApprovedSelected = tagDiagSummary(approvedSelectedTagState.diag);
  addCheck('sidebar tag: selected approved coordinator is dim/no-animation (static outline only)',
    approvedSelectedTagState.row?.ariaSelected === 'true'
      && approvedSelectedTagState.row.live === 'false'
      && approvedSelectedTagState.row.state === 'terminal'
      && approvedSelectedTagState.row.caseStatus === 'confirmed'
      && approvedSelectedTagState.row.tagAnimation === 'none'
      && approvedSelectedTagState.row.rowAnimation === 'none'
      && Number(approvedSelectedTagState.row.tagOpacity) < 0.8
      && approvedSelectedTagState.row.rowOutlineStyle !== 'none',
    JSON.stringify({ tag: tagDiagSummary(approvedSelectedTagState.diag), row: approvedSelectedTagState.row }));
  await page.screenshotSidebar('14b-sidebar-approved-selected-dim');

  // Target A dock should disappear after confirmation.
  await closePanel();
  await selectSessionById(notes.target1.id);
  await waitForDockAbsent('target A dock hidden after approval');
  addCheck('approved: target dock hidden', true);

  // Coordinator B: reject.
  await selectSessionById(notes.coord2.id);
  await page.waitFor('coordinator B dock', `document.querySelector('[data-sa-dock="superagent"]') !== null`, 20000);
  await openPanel();
  await page.waitFor('pending UI B', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  const pendingB = await snapshot('seeded-pending-b');
  addCheck('seeded B: pending UI + reject button', pendingB.pending === 'agreement' && pendingB.reject,
    JSON.stringify({ pending: pendingB.pending, reject: pendingB.reject }));
  await page.screenshot('15-seeded-pending-b');

  // Target B read-only pending view.
  await closePanel();
  await selectSessionById(notes.target2.id);
  await page.waitFor('target B dock', `document.querySelector('[data-sa-dock="target"]') !== null`, 20000);
  await openPanel();
  await page.waitFor('target B pending', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  const targetPendingB = await snapshot('target-pending-b');
  addCheck('seeded B: target pending is read-only', targetPendingB.approve === false && targetPendingB.reject === false,
    JSON.stringify({ approve: targetPendingB.approve, reject: targetPendingB.reject }));
  await closePanel();

  await selectSessionById(notes.coord2.id);
  await openPanel();
  await page.waitFor('pending UI B for reject', `document.querySelector('[data-sa-pending="agreement"]') !== null`, 15000);
  await page.evaluate(`(() => { const el = document.querySelector('[data-sa-reject]'); if (el) el.click(); return Boolean(el); })()`);
  const rejected = await waitForCaseStatus(notes.seed.caseRejId, 'rejected', 20000);
  addCheck('reject: Case rejected + user rejection audit',
    rejected.status === 'rejected' && rejected.audit.some((entry) => entry.action === 'rejectAgreement' && entry.actor === 'user')
      && rejected.agreement?.userDecision?.decision === 'rejected',
    JSON.stringify({ status: rejected.status, audit: rejected.audit.map((entry) => `${entry.actor}:${entry.action}`) }));
  await sleep(1400);
  await page.screenshot('16-rejected');

  // Same selected-terminal contract after rejection.
  const rejectedSelectedTagState = await waitForRowTagState(
    notes.coord2.id,
    (row) => row.live === 'false' && row.ariaSelected === 'true' && row.state === 'terminal'
      && row.caseStatus === 'rejected' && row.tagAnimation === 'none' && row.rowAnimation === 'none'
      && Number(row.tagOpacity) < 0.8 && row.rowOutlineStyle !== 'none',
    'tag-rejected-selected-dim',
    15000,
  );
  notes.tagRejectedSelected = tagDiagSummary(rejectedSelectedTagState.diag);
  addCheck('sidebar tag: selected rejected coordinator is dim/no-animation (static outline only)',
    rejectedSelectedTagState.row?.ariaSelected === 'true'
      && rejectedSelectedTagState.row.live === 'false'
      && rejectedSelectedTagState.row.state === 'terminal'
      && rejectedSelectedTagState.row.caseStatus === 'rejected'
      && rejectedSelectedTagState.row.tagAnimation === 'none'
      && rejectedSelectedTagState.row.rowAnimation === 'none'
      && Number(rejectedSelectedTagState.row.tagOpacity) < 0.8
      && rejectedSelectedTagState.row.rowOutlineStyle !== 'none',
    JSON.stringify({ tag: tagDiagSummary(rejectedSelectedTagState.diag), row: rejectedSelectedTagState.row }));
  await page.screenshotSidebar('16b-sidebar-rejected-selected-dim');

  await closePanel();
  await selectSessionById(notes.target2.id);
  await waitForDockAbsent('target B dock hidden after rejection');
  addCheck('rejected: target B dock hidden', true);

  // Final console / exception gates.
  const errors = page.consoleErrors;
  const exceptions = page.exceptions;
  const logErrors = page.logErrors;
  addCheck('browser: no console errors', errors.length === 0, errors.slice(0, 6).join(' | '));
  addCheck('browser: no uncaught exceptions', exceptions.length === 0, JSON.stringify(exceptions.slice(0, 4)));
  addCheck('browser: no log errors', logErrors.length === 0, JSON.stringify(logErrors.slice(0, 4)));
  notes.consoleB = { errors, warnings: page.consoleWarnings.slice(0, 20), exceptions, logErrors };
}

// ── v0.2 secretary-mode suite helpers ──────────────────────────────────────

function v02Audit(ts, actor, action, details) {
  return { ts, actor, action, details };
}

function v02PolicyFromCase(caseValue) {
  return {
    allowCreateSessions: true,
    workerPreset: 'superagent-worker',
    workerPermission: 'workspace-write',
    workerWorkspaceId: null,
    workerCwd: null,
    maxWorkers: 4,
    maxGoalRounds: 100,
    maxTargets: 4,
    ...(caseValue?.policy ?? {}),
  };
}

function buildV02DeliveryRevision(caseValue, index, variant) {
  const acceptance = Array.isArray(caseValue.acceptanceCriteria) ? caseValue.acceptanceCriteria : [];
  const criteria = acceptance.map((item, position) => {
    const partial = variant === 'partial' && position === acceptance.length - 1;
    return {
      id: item.id,
      text: item.text,
      status: partial ? 'partial' : 'met',
      evidence: partial
        ? [{ kind: 'note', note: `第 ${index} 次交付：${item.id} 仅有部分证据，待补充` }]
        : [{ kind: 'note', note: `第 ${index} 次交付：${item.id} 已核对通过（隔离测试证据）` }],
      note: partial ? '待补充证据' : '已满足',
    };
  });
  return {
    revision: index,
    at: Date.now() + index,
    summary: variant === 'final'
      ? '已补充 AC2 证据并完成全部验收项（v0.2 隔离测试交付）'
      : `交付清单 v${index}：完成主体清单并附证据（v0.2 隔离测试交付）`,
    criteria,
    artifacts: [{ kind: 'note', note: '交付清单.md（隔离测试示意，未写真实文件）' }],
    unresolved: variant === 'partial' ? ['AC2 需要补充可复核的证据'] : [],
    selfAssessment: variant === 'partial' ? '主体完成，第二项证据待补充' : '全部验收项已完成并有证据',
    partial: variant === 'partial',
    hash: `v02-delivery-${STAMP}-r${index}-${variant}`,
    userDecision: null,
  };
}

function v02SecretaryBase({ id, coordinatorId, coordinatorTitle, objective, policy, superagentCwd, now = Date.now() }) {
  return {
    id,
    caseVersion: 2,
    mode: 'secretary',
    superagentSessionId: coordinatorId,
    superagentTitle: coordinatorTitle,
    objective,
    constraints: '只做隔离测试；不修改真实文件、不代替用户承诺',
    status: 'awaiting_user',
    createdAt: now - 5000,
    updatedAt: now,
    expiresAt: null,
    budget: null,
    acceptanceCriteria: [],
    plan: '',
    planUpdatedAt: 0,
    progress: [],
    policy,
    workersCreated: 0,
    workerSeq: 0,
    goal: null,
    progressGoalRound: 0,
    lastProgressAt: 0,
    startupAttempts: 0,
    lastStartupAt: 0,
    pausedReason: null,
    revision: 0,
    revisions: [],
    feedback: [],
    userAnswers: [],
    pending: null,
    targets: [],
    proposals: [],
    currentProposalId: null,
    agreement: null,
    usage: { rounds: 0, messagesSent: 0, perTarget: {} },
    superagentCwd,
    audit: [],
    ...(id ? {} : {}),
  };
}

function buildV02PendingCase({ id, coordinatorId, coordinatorTitle, objective, pending, policy, superagentCwd, now = Date.now() }) {
  const base = v02SecretaryBase({ id, coordinatorId, coordinatorTitle, objective, policy, superagentCwd, now });
  base.pending = pending;
  base.audit = [
    v02Audit(now - 5000, 'user', 'createCase', `seeded ${pending.kind}`),
    v02Audit(now - 1000, 'superagent', 'seed', `pending=${pending.kind}`),
  ];
  return base;
}

async function seedV02Cases() {
  const data = await readV02Cases();
  if (data?.cases === undefined) throw new Error('v02 cases.json missing before seeding');
  const now = Date.now();
  const coord = notes.v02.coordinators;
  const targets = notes.v02.targets;
  const d1Case = data.cases[notes.v02.d1CaseId];
  const d2Case = data.cases[notes.v02.d2CaseId];
  if (d1Case === undefined || d2Case === undefined) throw new Error('v02 real secretary cases missing before seeding');
  saveJson(join(resultsDir, 'v02-runA-cases.json'), data);

  const auditAdds = [];
  const addAudit = (caseId, entry) => {
    auditAdds.push({ caseId, ...entry });
    return entry;
  };

  // D1: real active secretary Case (with W1) -> seeded awaiting delivery rev1.
  const d1Rev1 = buildV02DeliveryRevision(d1Case, 1, 'partial');
  d1Case.status = 'awaiting_user';
  d1Case.pending = { kind: 'delivery', revision: 1, hash: d1Rev1.hash, summary: d1Rev1.summary };
  d1Case.revisions = [d1Rev1];
  d1Case.revision = 1;
  d1Case.feedback = [];
  d1Case.userAnswers = [];
  d1Case.pausedReason = null;
  if (d1Case.goal) d1Case.goal = { ...d1Case.goal, phase: 'paused', activation: 'disarmed' };
  d1Case.audit.push(addAudit(d1Case.id, v02Audit(now - 1000, 'superagent', 'deliver', `revision=1 hash=${d1Rev1.hash} (seeded)`)));
  d1Case.updatedAt = now;

  // D2: real active secretary Case (danger worker W2) -> seeded awaiting delivery rev1.
  const d2Rev1 = buildV02DeliveryRevision(d2Case, 1, 'final');
  d2Case.status = 'awaiting_user';
  d2Case.pending = { kind: 'delivery', revision: 1, hash: d2Rev1.hash, summary: d2Rev1.summary };
  d2Case.revisions = [d2Rev1];
  d2Case.revision = 1;
  d2Case.feedback = [];
  d2Case.userAnswers = [];
  d2Case.pausedReason = null;
  if (d2Case.goal) d2Case.goal = { ...d2Case.goal, phase: 'paused', activation: 'disarmed' };
  d2Case.audit.push(addAudit(d2Case.id, v02Audit(now - 1000, 'superagent', 'deliver', `revision=1 hash=${d2Rev1.hash} (seeded)`)));
  d2Case.updatedAt = now;

  const policyBase = v02PolicyFromCase(d1Case);
  const superagentCwd = d1Case.superagentCwd ?? policyBase.workerCwd ?? '';
  const addSeed = (caseValue) => {
    data.cases[caseValue.id] = caseValue;
    for (const entry of caseValue.audit) auditAdds.push({ caseId: caseValue.id, ...entry });
  };

  // E1-E4: seeded awaiting_user pending kinds for resumeCase.
  const suffix = STAMP.replace(/[^0-9A-Za-z]/g, '');
  const escId = `C-V02-ESC-${suffix}`;
  const inputId = `C-V02-INPUT-${suffix}`;
  const stalledId = `C-V02-STALLED-${suffix}`;
  const interruptedId = `C-V02-INTERRUPTED-${suffix}`;
  addSeed(buildV02PendingCase({
    id: escId, coordinatorId: coord.esc, coordinatorTitle: V02.esc,
    objective: 'V02 秘书升级事项：范围需要你决定',
    pending: {
      kind: 'escalation',
      question: '是否允许把额外工作区纳入本次任务？',
      reason: '当前验收标准需要额外目录的只读检查',
      options: ['允许（仅隔离工作区）', '保持当前范围'],
    },
    policy: policyBase, superagentCwd, now,
  }));
  addSeed(buildV02PendingCase({
    id: inputId, coordinatorId: coord.input, coordinatorTitle: V02.input,
    objective: 'V02 秘书：目标会话等待用户审批/输入',
    pending: {
      kind: 'input_required',
      summary: '目标会话正在等待你处理审批或回复',
      reason: 'target input-required',
      targets: [{ ref: 'A', title: V02.target2 }],
    },
    policy: policyBase, superagentCwd, now,
  }));
  addSeed(buildV02PendingCase({
    id: stalledId, coordinatorId: coord.stalled, coordinatorTitle: V02.stalled,
    objective: 'V02 秘书：连续 3 轮无进展后暂停',
    pending: {
      kind: 'stalled',
      reason: 'no_progress',
      summary: '连续 3 个 goal 轮次没有进展，需要你决定是否继续',
    },
    policy: policyBase, superagentCwd, now,
  }));
  addSeed(buildV02PendingCase({
    id: interruptedId, coordinatorId: coord.interrupted, coordinatorTitle: V02.interrupted,
    objective: 'V02 秘书：启动恢复连续失败后暂停',
    pending: {
      kind: 'interrupted',
      reason: 'crash_loop',
      summary: '启动恢复连续 3 次无进展，已停止自动恢复，等待你继续',
    },
    policy: policyBase, superagentCwd, now,
  }));

  // L1/L2: legacy (v0.1) Cases without mode/caseVersion, old budget+TTL/proposals.
  const legacyBudget = { maxRounds: 3, maxMessages: 12, maxMessagesPerTarget: 5, messageMaxChars: 4000 };
  const legacyProposal = {
    id: 'P-1', round: 1, text: '旧提案：先各写一份清单，再合并差异', conditions: '不改动真实文件',
    hash: 'legacy-p1-hash', createdAt: now - 4000, status: 'accepted', sentTo: ['A'],
    responses: { A: { response: 'accept', reason: '旧证据接受', evidence: 'ACCEPT P-1', replySeq: 1, at: now - 3000 } },
  };
  const legacyBase = {
    superagentSessionId: coord.legacyActive,
    superagentTitle: V02.legacyActive,
    objective: 'V02 旧案：保留旧预算/过期与旧提案，验证按新规则继续',
    constraints: '旧案仅做升级验证',
    budget: legacyBudget,
    proposals: [legacyProposal],
    currentProposalId: 'P-1',
    agreement: null,
    pending: null,
    usage: { rounds: 1, messagesSent: 0, perTarget: { A: 0 } },
    targets: [{
      ref: 'A', sessionId: targets[V02.target1], title: V02.target1, cwd: policyBase.workerCwd ?? '',
      workspace: 'default-workspace', sent: 0, awaitAfterSeq: null,
    }],
    audit: [
      v02Audit(now - 6000, 'user', 'createCase', `targets=A:${targets[V02.target1]}; expires=${new Date(now + 3600000).toISOString()}`),
      v02Audit(now - 4000, 'superagent', 'propose', 'P-1 round=1 (legacy seeded)'),
      v02Audit(now - 3000, 'target', 'record:accept', 'A:P-1 (legacy seeded)'),
    ],
    createdAt: now - 6000, updatedAt: now - 3000,
  };
  const legacyActiveId = `C-V02-LEGACY-ACTIVE-${suffix}`;
  addSeed({
    id: legacyActiveId,
    ...legacyBase,
    status: 'active',
    expiresAt: now + 60 * 60 * 1000,
  });
  const legacyExpiredId = `C-V02-LEGACY-EXPIRED-${suffix}`;
  addSeed({
    id: legacyExpiredId,
    ...legacyBase,
    superagentSessionId: coord.legacyExpired,
    superagentTitle: V02.legacyExpired,
    objective: 'V02 旧案（已过期）：验证过期旧案按新规则继续',
    targets: [],
    usage: { rounds: 0, messagesSent: 0, perTarget: {} },
    proposals: [{ ...legacyProposal, sentTo: [], responses: {} }],
    audit: [
      v02Audit(now - 7200000, 'user', 'createCase', 'legacy expired seed'),
      v02Audit(now - 6000000, 'system', 'expire', `expiresAt=${new Date(now - 3600000).toISOString()} (seeded)`),
    ],
    status: 'expired',
    expiresAt: now - 60 * 60 * 1000,
    createdAt: now - 7200000, updatedAt: now - 6000000,
  });

  const casesFile = join(v02Home, 'superagent', 'cases.json');
  writeFileSync(casesFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  const auditFile = join(v02Home, 'superagent', 'audit.jsonl');
  mkdirSync(join(v02Home, 'superagent'), { recursive: true });
  for (const entry of auditAdds) appendFileSync(auditFile, `${JSON.stringify(entry)}\n`, 'utf8');

  notes.v02.seed = {
    d1: { caseId: d1Case.id, hash1: d1Rev1.hash, worker: notes.v02.workers?.w1 },
    d2: { caseId: d2Case.id, hash1: d2Rev1.hash, worker: notes.v02.workers?.w2 },
    escId, inputId, stalledId, interruptedId, legacyActiveId, legacyExpiredId,
    legacyProposalId: 'P-1',
    legacyAuditBefore: { active: [...legacyBase.audit], expired: [legacyBase.audit[0]] },
  };
  saveJson(join(resultsDir, 'v02-seeded-cases.json'), {
    caseIds: notes.v02.seed, cases: {
      [escId]: data.cases[escId], [inputId]: data.cases[inputId],
      [stalledId]: data.cases[stalledId], [interruptedId]: data.cases[interruptedId],
      [legacyActiveId]: data.cases[legacyActiveId], [legacyExpiredId]: data.cases[legacyExpiredId],
      [d1Case.id]: data.cases[d1Case.id], [d2Case.id]: data.cases[d2Case.id],
    },
  });
}

// ── v0.2 secretary-mode suite ─────────────────────────────────────────────

async function verifyV02BootAndPresets() {
  const ready = await readPresetsReady(30000);
  const presets = ready.res;
  const presetList = ready.presetList;
  const superagentPreset = ready.superagentPreset;
  const workerPreset = ready.workerPreset;
  notes.v02.presets = presetList.map((item) => ({ id: item.id, name: item.name, broken: item.broken }));
  addCheck('v02 preset: superagent + superagent-worker registered, neither broken',
    superagentPreset?.broken === undefined && workerPreset?.broken === undefined,
    JSON.stringify({ superagent: superagentPreset ?? null, worker: workerPreset ?? null }));

  const inventory = await rpc('pluginInventory/list', {}, false);
  const inventoryText = JSON.stringify(inventory.json?.result ?? {});
  const toolRow = inventoryText.match(/\{"entryId":"superagent-tools"[^}]+\}/)?.[0] ?? null;
  const workerRow = inventoryText.match(/\{"entryId":"preset-superagent-worker"[^}]+\}/)?.[0] ?? null;
  notes.v02.inventory = { toolRow, workerRow };
  addCheck('v02 inventory: superagent-tools row active',
    toolRow !== null && /"enabled":true/.test(toolRow) && /"fiberPhase":"active"/.test(toolRow),
    toolRow ?? inventoryText.slice(0, 800));
  addCheck('v02 inventory: worker preset row present with superagent-worker',
    inventoryText.includes('superagent-worker')
      && (workerRow === null || /"enabled":true/.test(workerRow)),
    workerRow ?? inventoryText.slice(0, 1200));

  const boot = await page.evaluate(`(() => {
    const entries = Array.isArray(window.__DSH_BOOT__?.entries) ? window.__DSH_BOOT__.entries : [];
    return {
      superagentEntries: entries.filter((entry) => /superagent/.test(entry.id || '')),
      resources: performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /superagent/.test(name)),
    };
  })()`);
  addCheck('v02 boot: bundle entry + client resource loaded',
    boot.superagentEntries.some((entry) => entry.id === PACKAGE_NAME)
      && boot.resources.some((name) => name.includes('dsh-superagent-coordinator/client.js')),
    JSON.stringify(boot));
  notes.v02.boot = boot.superagentEntries;

  // The DSH sign-in onboarding can appear on a fresh credential-less profile
  // and cover the composer. Close it and retry opening the mode menu once.
  await dismissOverlays();
  await closeAuthModal();
  await ensureSidebar();
  await ensureMode('标准模式');
  let opened = false;
  let menuText = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await dismissOverlays();
    await closeAuthModal();
    opened = await page.evaluate(`(() => {
      const labels = ['标准模式','聊天模式','PTC 模式','极简模式','创造模式','Superagent'];
      const node = [...document.querySelectorAll('button, [role="button"]')].find((el) => labels.includes((el.innerText || el.getAttribute('aria-label') || '').trim()));
      if (node) node.click();
      return Boolean(node);
    })()`);
    await sleep(1000);
    menuText = await page.evaluate(`document.body.innerText || ''`);
    if (/Superagent\s*\n/.test(menuText)) break;
    await closeAuthModal();
  }
  notes.v02.modeMenuText = menuText.slice(-1200);
  addCheck('v02 mode menu: Superagent secretary description present',
    opened && /Superagent\s*\n/.test(menuText)
      && /(秘书|secretary|自建工作会话|self-created work|work sessions)/i.test(menuText),
    menuText.slice(-900));
  await page.screenshot('v02-00-mode-menu');
  await closeModeMenu();
  await ensureMode('标准模式');
}

async function runV02PhaseA(port) {
  currentStage = 'v02 host A / secretary create + worker + pause';
  hostRun = await startHost('v02A', port, v02Home);
  notes.hostUrlV02A = hostRun.url;
  notes.v02.hostLogsA = hostRun.hostLogs;
  page = await launchBrowser(hostRun.url);
  page.consoleKey = 'consoleV02A';
  await page.waitFor('app', `Boolean(window.__DSH_BOOT__ && document.body.innerText.length > 5)`, 25000);
  await sleep(3000);
  await dismissOverlays();
  await ensureSidebar();

  await verifyV02BootAndPresets();

  // Two ordinary user targets: T1 for the legacy Case, T2 for add/remove in Phase B.
  await ensureMode('标准模式');
  const t1 = await createV02Target(V02.target1);
  const t2 = await createV02Target(V02.target2);
  notes.v02.targets = { [V02.target1]: t1, [V02.target2]: t2 };
  addCheck('v02 run A: ordinary target sessions created',
    Boolean(t1) && Boolean(t2) && t1 !== t2,
    JSON.stringify(notes.v02.targets));

  // Coordinators for E1-E4 and L1-L2, then D1/D2 last so their real Cases are
  // created and driven while the watchdog window is still fresh.
  await createV02Coordinator(V02.esc, 'esc');
  await createV02Coordinator(V02.input, 'input');
  await createV02Coordinator(V02.stalled, 'stalled');
  await createV02Coordinator(V02.interrupted, 'interrupted');
  await createV02Coordinator(V02.legacyActive, 'legacyActive');
  await createV02Coordinator(V02.legacyExpired, 'legacyExpired');
  addCheck('v02 run A: seeded-case coordinator sessions created',
    ['esc', 'input', 'stalled', 'interrupted', 'legacyActive', 'legacyExpired']
      .every((key) => typeof notes.v02.coordinators[key] === 'string'),
    JSON.stringify(notes.v02.coordinators));

  // v0.3 SA-initiated Case request sessions. They stay idle/no-Case in Phase A
  // and receive seeded pending requests before Phase C, so the approval modal
  // exercises the restart-persistence path (no in-memory tool waiter).
  await createV02Coordinator(V02.reqApprove, 'reqApprove');
  await createV02Coordinator(V02.reqReject, 'reqReject');
  await createV02Coordinator(V02.reqAnnotate, 'reqAnnotate');
  addCheck('v03 run A: Case-request coordinator sessions created (no Case yet)',
    ['reqApprove', 'reqReject', 'reqAnnotate'].every((key) => typeof notes.v02.coordinators[key] === 'string'),
    JSON.stringify({ reqApprove: notes.v02.coordinators.reqApprove, reqReject: notes.v02.coordinators.reqReject, reqAnnotate: notes.v02.coordinators.reqAnnotate }));

  // ── D1: real UI secretary Case with 0 targets + allowCreate + workspace-write.
  await createV02Coordinator(V02.d1, 'd1');
  const d1Id = notes.v02.coordinators.d1;
  await openPanel();
  await page.waitFor('secretary form', `document.querySelector('[data-sa-form]') !== null`, 15000);
  const d1Objective = 'V02 秘书：自建工作会话完成交付清单并给出证据';
  const d1Acceptance = '交付一个包含证据的验收清单\n记录未验证项并说明原因';
  await fillSecretaryCaseForm({
    objective: d1Objective,
    constraints: '只做隔离测试；不修改真实文件；不代替用户承诺',
    acceptance: d1Acceptance,
    allowCreate: true,
    permission: 'workspace-write',
  });
  const d1FormFacts = await page.evaluate(`(() => {
    const allow = document.querySelector('[data-sa-allow-create]');
    const allowInput = allow && allow.matches('input[type="checkbox"]') ? allow : allow?.querySelector('input[type="checkbox"]');
    const workspace = document.querySelector('[data-sa-worker-workspace]');
    const perm = document.querySelector('[data-sa-worker-permission]');
    const permissionSelect = perm && perm.tagName === 'SELECT' ? perm : perm?.querySelector('select');
    return {
      allowChecked: allowInput ? allowInput.checked : null,
      workspaceValue: workspace?.value ?? null,
      workspaceText: (workspace?.selectedOptions?.[0]?.textContent ?? '').trim(),
      permissionValue: permissionSelect?.value ?? null,
      candidateCount: document.querySelectorAll('[data-sa-candidate]').length,
      selectedCount: document.querySelectorAll('[data-sa-candidate] input[type="checkbox"]:checked').length,
      dangerWarning: document.querySelector('[data-sa-worker-danger-warning]') !== null,
    };
  })()`);
  notes.v02.d1Form = d1FormFacts;
  addCheck('v02 form (secretary): 0 targets selected, allowCreate on, workspace + permission chosen, no danger warning',
    d1FormFacts.allowChecked === true
      && d1FormFacts.selectedCount === 0
      && d1FormFacts.candidateCount >= 2
      && typeof d1FormFacts.workspaceValue === 'string' && d1FormFacts.workspaceValue !== ''
      && d1FormFacts.permissionValue === 'workspace-write'
      && d1FormFacts.dangerWarning === false,
    JSON.stringify(d1FormFacts));
  await page.screenshot('v02-01-form-secretary');

  // Create the Case through the real UI, then immediately create the owner
  // worker and pause the Case before any missing-credential goal turns can
  // trigger the 15s watchdog's stalled transition.
  const d1Created = await clickCreateCaseButton();
  const d1CaseId = d1Created.id;
  notes.v02.d1CaseId = d1CaseId;
  const w1Task = '阅读工作区，整理 V02 验收清单并给出证据，完成后回复 SA。';
  const w1Res = await rpcValue('superagent/createWorker', { caseId: d1CaseId, title: '交付清单整理', task: w1Task });
  const pauseRes = await rpcValue('superagent/pauseCase', { caseId: d1CaseId });
  const pausedCase = await waitForV02Status(d1CaseId, 'paused', 20000);
  notes.v02.d1Pause = { w1: w1Res, pause: pauseRes };
  addCheck('v02 pause: pauseCase RPC paused the real secretary Case (pausedReason=user)',
    pauseRes.value?.ok === true && pausedCase.status === 'paused' && pausedCase.pausedReason === 'user',
    JSON.stringify({ pause: pauseRes.value ?? pauseRes.envelope, status: pausedCase.status, pausedReason: pausedCase.pausedReason }));

  const pausedTagState = await waitV02TagState(
    d1Id,
    (row) => row.state === 'paused' && row.caseStatus === 'paused' && row.live === 'false'
      && row.tagAnimation === 'none' && row.rowAnimation === 'none' && Number(row.tagOpacity) < 0.8,
    'v02-tag-paused',
    15000,
  );
  notes.v02.d1PausedTag = tagDiagSummary(pausedTagState.diag);
  addCheck('v02 tag: paused Case is dim, no animation, state=paused, caseStatus=paused',
    pausedTagState.row?.state === 'paused'
      && pausedTagState.row.live === 'false'
      && pausedTagState.row.caseStatus === 'paused'
      && pausedTagState.row.tagAnimation === 'none'
      && pausedTagState.row.rowAnimation === 'none'
      && Number(pausedTagState.row.tagOpacity) < 0.8,
    JSON.stringify({
      state: pausedTagState.row?.state,
      live: pausedTagState.row?.live,
      caseStatus: pausedTagState.row?.caseStatus,
      pausedReason: pausedTagState.row?.pausedReason,
      tagAnimation: pausedTagState.row?.tagAnimation,
      rowAnimation: pausedTagState.row?.rowAnimation,
      tagOpacity: pausedTagState.row?.tagOpacity,
    }));

  await page.waitFor('v02 paused panel', `document.querySelector('[data-sa-paused]') !== null`, 15000);
  const pausedPanel = await panelText();
  notes.v02.d1PausedPanel = pausedPanel.slice(0, 1600);
  addCheck('v02 panel (paused): paused reason + resume button + no budget/expiry section',
    /已暂停|Paused/.test(pausedPanel)
      && /(你手动暂停|Paused by you|pausedReason)/.test(pausedPanel)
      && !(await existsSelector('[data-sa-budget]'))
      && (await existsSelector('[data-sa-resume]')),
    pausedPanel.slice(0, 900));
  await page.screenshot('v02-04-paused-panel');
  await page.screenshotSidebar('v02-04b-paused-sidebar');

  // ── v0.3 light-mode visual pass: paused idle row, then live selected row.
  // DSH marks light by the absence of body[data-ds-dark-theme]; with the
  // default "system" preference, CDP's prefers-color-scheme flips the palette.
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await sleep(900);
  const lightPausedDiag = await collectTagDiagnostics('v02-light-paused');
  const lightPausedRow = lightPausedDiag.dom.rows.find((row) => row.key === `session:${d1Id}`) ?? null;
  const lightPausedSurfaces = await page.evaluate(`(() => {
    const card = document.querySelector('.sa-card');
    const dock = document.querySelector('[data-sa-open]');
    const cardStyle = card ? getComputedStyle(card) : null;
    const dockStyle = dock ? getComputedStyle(dock) : null;
    return {
      themeDark: document.body.hasAttribute('data-ds-dark-theme'),
      themeSource: document.documentElement.dataset.dsThemeSource ?? null,
      cardBorderWidth: cardStyle ? cardStyle.borderTopWidth : null,
      cardBorderColor: cardStyle ? cardStyle.borderTopColor : null,
      cardShadow: cardStyle ? cardStyle.boxShadow : null,
      dockBorderColor: dockStyle ? dockStyle.borderTopColor : null,
      dockBackground: dockStyle ? dockStyle.backgroundColor : null,
    };
  })()`);
  notes.v02.lightPaused = { theme: lightPausedDiag.dom.theme, row: lightPausedRow, surfaces: lightPausedSurfaces };
  addCheck('v03 light: light palette active; paused idle tag dim (<.7), static, and panel/dock keep visible borders',
    lightPausedDiag.dom.theme?.dark === false
      && lightPausedRow !== null
      && lightPausedRow.ariaSelected === 'true'
      && lightPausedRow.tagAnimation === 'none'
      && lightPausedRow.rowAnimation === 'none'
      && Number(lightPausedRow.tagOpacity) < 0.7
      && lightPausedSurfaces.cardBorderWidth !== '0px'
      && lightPausedSurfaces.cardBorderColor !== 'rgba(0, 0, 0, 0)'
      && lightPausedSurfaces.cardShadow !== 'none'
      && lightPausedSurfaces.dockBorderColor !== 'rgba(0, 0, 0, 0)'
      && lightPausedSurfaces.dockBackground !== 'rgba(0, 0, 0, 0)',
    JSON.stringify({ theme: lightPausedDiag.dom.theme, pausedRow: lightPausedRow, surfaces: lightPausedSurfaces }));
  await page.screenshot('v02-04c-paused-light');
  await page.screenshotSidebar('v02-04d-paused-light-sidebar');

  // Resume via the real button: active + goal present + live tag again.
  const resumeClicked = await clickSelectorNow('[data-sa-resume]');
  addCheck('v02 resume: resume button clicked from paused panel', resumeClicked.clicked, JSON.stringify(resumeClicked));
  const resumedCase = await waitForV02Case(d1CaseId, (value) => value.status === 'active' && value.pending === null && value.pausedReason === null, 'v02 resumed active', 20000);
  await sleep(1000);
  const resumedTagState = await waitV02TagState(
    d1Id,
    (row) => row.live === 'true' && row.state === 'working' && row.caseStatus === 'active'
      && row.tagAnimation !== 'none' && row.rowAnimation !== 'none' && Number(row.tagOpacity) >= 0.99,
    'v02-tag-resumed',
    15000,
  );
  notes.v02.d1ResumedTag = tagDiagSummary(resumedTagState.diag);
  addCheck('v02 resume: Case active, goal present, live streaming tag restored',
    resumedCase.status === 'active'
      && resumedCase.goal !== null && resumedCase.pending === null
      && resumedTagState.row?.live === 'true'
      && resumedTagState.row.state === 'working'
      && resumedTagState.row.caseStatus === 'active'
      && resumedTagState.row.tagAnimation !== 'none'
      && resumedTagState.row.rowAnimation !== 'none',
    JSON.stringify({
      status: resumedCase.status,
      goal: resumedCase.goal,
      tag: {
        live: resumedTagState.row?.live,
        state: resumedTagState.row?.state,
        caseStatus: resumedTagState.row?.caseStatus,
        tagAnimation: resumedTagState.row?.tagAnimation,
        rowAnimation: resumedTagState.row?.rowAnimation,
      },
    }));
  const lightLiveDiag = await collectTagDiagnostics('v02-light-resumed');
  const lightLiveRow = lightLiveDiag.dom.rows.find((row) => row.key === `session:${d1Id}`) ?? null;
  notes.v02.lightLive = { theme: lightLiveDiag.dom.theme, row: lightLiveRow };
  addCheck('v03 light: live selected SA row keeps aurora wash, solid outline/bar and animations',
    lightLiveDiag.dom.theme?.dark === false
      && lightLiveRow !== null
      && lightLiveRow.live === 'true'
      && lightLiveRow.ariaSelected === 'true'
      && Number(lightLiveRow.tagOpacity) >= 0.99
      && lightLiveRow.tagAnimation !== 'none'
      && lightLiveRow.rowAnimation !== 'none'
      && lightLiveRow.rowOutlineStyle !== 'none'
      && lightLiveRow.rowBackgroundImage !== 'none'
      && /rgb|rgba/.test(lightLiveRow.rowBoxShadow ?? ''),
    JSON.stringify({ theme: lightLiveDiag.dom.theme, liveRow: lightLiveRow }));
  await page.screenshot('v02-05c-resumed-light');
  await page.screenshotSidebar('v02-05d-resumed-light-sidebar');
  // Restore the environment default (system) before the remaining dark pass.
  await page.send('Emulation.setEmulatedMedia', { features: [] });
  await sleep(700);
  await page.screenshot('v02-05-resumed-panel');
  await page.screenshotSidebar('v02-05b-resumed-sidebar');

  // UI creation evidence: secretary mode, acceptance criteria, no budget section,
  // goal phase/rounds, and the owner-created worker grouped under SA workers.
  await page.waitFor('v02 secretary UI after resume', `document.querySelector('[data-sa-case][data-sa-case-mode="secretary"]') !== null && document.querySelector('[data-sa-paused]') === null`, 15000);
  let activePanel = '';
  try { activePanel = await waitForPanel(/SA 自建工作会话|SA-created work sessions/, 15000, 'worker group text'); } catch { activePanel = await panelText(); }
  await sleep(600);
  activePanel = await panelText();
  const uiFacts = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const caseNode = document.querySelector('[data-sa-case]');
    const target = document.querySelector('[data-sa-target][data-sa-target-origin="sa"]');
    return {
      caseMode: caseNode?.getAttribute('data-sa-case-mode') ?? null,
      caseStatus: caseNode?.getAttribute('data-sa-status') ?? null,
      hasBudgetSection: overlay?.querySelector('[data-sa-budget]') !== null,
      hasGoalPhase: overlay?.querySelector('[data-sa-goal-phase]') !== null,
      goalPhase: overlay?.querySelector('[data-sa-goal-phase]')?.innerText?.trim() ?? null,
      goalRounds: overlay?.querySelector('[data-sa-goal-rounds]')?.innerText?.trim() ?? null,
      acceptanceCount: overlay?.querySelectorAll('[data-sa-acceptance-criterion]').length ?? 0,
      userGroup: overlay?.querySelector('[data-sa-target-group-block="user"]')?.innerText ?? '',
      saGroup: overlay?.querySelector('[data-sa-target-group-block="sa"]')?.innerText ?? '',
      workerTarget: target ? {
        ref: target.getAttribute('data-sa-target'),
        group: target.getAttribute('data-sa-target-group'),
        origin: target.getAttribute('data-sa-target-origin'),
        role: target.getAttribute('data-sa-target-role'),
        permission: target.getAttribute('data-sa-target-permission'),
        archived: target.getAttribute('data-sa-target-archived'),
        text: (target.innerText || '').trim(),
      } : null,
      addControl: overlay?.querySelector('[data-sa-add-target]') !== null,
    };
  })()`);
  notes.v02.d1UiFacts = uiFacts;
  addCheck('v02 panel (secretary): secretary mode, acceptance criteria, no budget section, goal usage present',
    uiFacts.caseMode === 'secretary'
      && uiFacts.caseStatus === 'active'
      && uiFacts.hasBudgetSection === false
      && uiFacts.acceptanceCount === 2
      && uiFacts.hasGoalPhase === true
      && /\/\s*100/.test(uiFacts.goalRounds ?? '')
      && activePanel.includes(d1Objective)
      && activePanel.includes('交付一个包含证据的验收清单'),
    JSON.stringify(uiFacts));
  addCheck('v02 panel: SA-created worker grouped under SA work sessions with title and permission',
    uiFacts.workerTarget !== null
      && uiFacts.workerTarget.group === 'sa'
      && uiFacts.workerTarget.origin === 'sa'
      && uiFacts.workerTarget.role === 'worker'
      && uiFacts.workerTarget.permission === 'workspace-write'
      && /\[SA\]/.test(uiFacts.workerTarget.text)
      && /SA 自建工作会话|SA-created work sessions/.test(uiFacts.saGroup),
    JSON.stringify({ saGroup: uiFacts.saGroup, workerTarget: uiFacts.workerTarget }));

  // Sidebar tag for active secretary Case during/after resume.
  const d1Case = (await readV02Cases()).cases[d1CaseId];
  const d1TargetsBefore = d1Case.targets ?? [];
  const w1Target = d1TargetsBefore.find((target) => target.origin === 'sa' || target.role === 'worker') ?? d1TargetsBefore[0] ?? null;
  const w1SessionId = w1Res.value?.worker?.sessionId ?? w1Target?.sessionId ?? null;
  const w1Header = w1Res.value?.worker ?? null;
  const w1Log = w1SessionId ? await readSessionLog(v02Home, w1SessionId) : { text: '', header: null, events: [] };
  const w1Proj = w1SessionId ? readSessionProjection(v02Home, w1SessionId) : null;
  const w1ProjText = w1Proj ? JSON.stringify(w1Proj) : '';
  const w1LogText = w1Log.text ?? '';
  notes.v02.workers = {
    ...(notes.v02.workers ?? {}),
    w1: {
      sessionId: w1SessionId,
      ref: w1Target?.ref ?? w1Res.value?.worker?.ref ?? null,
      title: w1Target?.title ?? w1Res.value?.worker?.title ?? null,
      permission: w1Target?.permission ?? w1Res.value?.worker?.permission ?? null,
      response: w1Res.value ?? w1Res.envelope,
      logHeader: w1Log.header,
      goalLogLines: null,
    },
  };
  addCheck('v02 createWorker: owner RPC created worker session, [SA] title, workspace-write permission + W1 participant',
    w1Res.value?.ok === true
      && w1Res.value?.worker?.sessionId !== undefined
      && /^\[SA\]/.test(String(w1Target?.title ?? w1Res.value?.worker?.title ?? ''))
      && w1Target?.origin === 'sa' && w1Target?.role === 'worker'
      && w1Target?.permission === 'workspace-write'
      && w1Target?.ref === 'W1'
      && w1Target?.archivedAt === undefined
      && d1Case.policy?.workerPermission === 'workspace-write'
      && d1Case.workersCreated >= 1,
    JSON.stringify({
      response: w1Res.value,
      target: w1Target,
      policy: d1Case.policy,
      workersCreated: d1Case.workersCreated,
      targets: d1TargetsBefore.map((target) => ({ ref: target.ref, origin: target.origin, role: target.role, permission: target.permission, title: target.title })),
    }));
  addCheck('v02 createWorker: worker preset superagent-worker, workspace matches policy, first followup + permission projection/log',
    w1Log.header?.agentPreset === 'superagent-worker'
      && /^\[SA\]/.test(String(w1Target?.title ?? ''))
      && (d1Case.policy?.workerWorkspaceId !== null && d1Case.policy?.workerWorkspaceId !== undefined
        ? (w1Target?.workspaceId === d1Case.policy.workerWorkspaceId || w1Target?.cwd === d1Case.policy.workerCwd)
        : true)
      && w1LogText.includes(w1Task)
      && /agent-message|followup/i.test(w1LogText)
      && /turn|round/i.test(w1LogText)
      && (w1ProjText.includes('workspace-write') || w1LogText.includes('workspace-write')),
    JSON.stringify({
      header: w1Log.header,
      workspaceMatch: { targetWorkspaceId: w1Target?.workspaceId, targetCwd: w1Target?.cwd, policy: d1Case.policy },
      propertyEvidence: { projHasPermission: w1ProjText.includes('workspace-write'), logHasPermission: w1LogText.includes('workspace-write') },
      taskInLog: w1LogText.includes(w1Task),
      task: w1Task,
      logTail: w1LogText.split(/\r?\n/).filter(Boolean).slice(-8).map((line) => line.slice(0, 300)),
    }));

  // Creation facts from cases.json + SA log evidence for the goal driver.
  const d1SaLog = await readSessionLog(v02Home, d1Id);
  const d1SaProj = readSessionProjection(v02Home, d1Id);
  const d1SaProjPreset = d1SaProj?.record?.rows?.agentPreset?.val ?? null;
  const d1SaText = d1SaLog.text ?? '';
  const d1SaLines = d1SaText.split(/\r?\n/).filter((line) => line.includes('V02 秘书') || /goal|round|turn/i.test(line));
  const toolNamesIn = (log) => [...new Set((log.events ?? [])
    .filter((event) => event.type === 'request/header')
    .flatMap((event) => (event.data?.header?.tools ?? []).map((tool) => tool?.name).filter((name) => typeof name === 'string')))];
  const w1ToolNames = toolNamesIn(w1Log);
  const saToolNames = toolNamesIn(d1SaLog);
  notes.v02.reportTool = { w1: w1ToolNames, sa: saToolNames };
  addCheck('v02 report tool: per-Agent superagent_report is visible to the worker and not to SA',
    w1ToolNames.includes('superagent_report')
      && saToolNames.includes('superagent_status')
      && saToolNames.includes('superagent_read')
      && !saToolNames.includes('superagent_report')
      && w1ToolNames.includes('apply_patch'),
    JSON.stringify({ worker: w1ToolNames, sa: saToolNames }));
  notes.v02.d1SaLog = {
    file: d1SaLog.file,
    header: d1SaLog.header,
    projectionPreset: d1SaProjPreset,
    matchedLines: d1SaLines.slice(0, 16).map((line) => line.slice(0, 500)),
    goalOrRound: d1SaLines.length,
  };
  addCheck('v02 createCase: mode=secretary, policy, goal id, acceptance criteria, no budget/expiresAt',
    d1Case.mode === 'secretary'
      && d1Case.caseVersion === 2
      && d1Case.budget === null
      && d1Case.expiresAt === null
      && d1Case.policy?.allowCreateSessions === true
      && d1Case.policy?.workerPreset === 'superagent-worker'
      && d1Case.policy?.workerPermission === 'workspace-write'
      && (d1Case.policy?.workerWorkspaceId !== null || Boolean(d1Case.policy?.workerCwd))
      && d1Case.goal !== null && typeof d1Case.goal?.id === 'string'
      && String(d1Case.goal?.objective ?? '').includes(d1Objective)
      && Array.isArray(d1Case.acceptanceCriteria) && d1Case.acceptanceCriteria.length === 2
      && d1Case.acceptanceCriteria.every((item) => item.source === 'user'),
    JSON.stringify({
      mode: d1Case.mode, caseVersion: d1Case.caseVersion, status: d1Case.status,
      budget: d1Case.budget, expiresAt: d1Case.expiresAt, policy: d1Case.policy,
      goal: d1Case.goal, acceptanceCriteria: d1Case.acceptanceCriteria,
      workersCreated: d1Case.workersCreated,
    }));
  addCheck('v02 SA log: goal source / turn start evidence after createCase (isolated, no credentials)',
    d1SaProjPreset === 'superagent'
      && d1SaText.includes('V02 秘书')
      && /goal/i.test(d1SaText)
      && /turn|round/i.test(d1SaText),
    JSON.stringify({
      file: d1SaLog.file,
      header: d1SaLog.header,
      projectionPreset: d1SaProjPreset,
      hasObjectiveText: d1SaText.includes('V02 秘书'),
      matchedLines: d1SaLines.slice(0, 10).map((line) => line.slice(0, 400)),
    }));

  // ── D2: danger-full-access form warning + owner worker W2.
  await createV02Coordinator(V02.d2, 'd2');
  const d2Id = notes.v02.coordinators.d2;
  await openPanel();
  await page.waitFor('secretary form d2', `document.querySelector('[data-sa-form]') !== null`, 15000);
  const d2Objective = 'V02 秘书：全权工作会话的交付验证';
  await fillSecretaryCaseForm({
    objective: d2Objective,
    constraints: '仅限隔离测试；验证危险权限警示与 worker 权限',
    acceptance: '验证 danger-full-access 授权与警示',
    allowCreate: true,
    permission: 'danger-full-access',
  });
  await sleep(700);
  const d2FormFacts = await page.evaluate(`(() => {
    const warning = document.querySelector('[data-sa-worker-danger-warning]');
    const perm = document.querySelector('[data-sa-worker-permission]');
    const permissionSelect = perm && perm.tagName === 'SELECT' ? perm : perm?.querySelector('select');
    return {
      permissionValue: permissionSelect?.value ?? null,
      warningPresent: warning !== null,
      warningText: (warning?.innerText || '').trim(),
      allowChecked: (() => { const a = document.querySelector('[data-sa-allow-create]'); const i = a && a.matches('input[type="checkbox"]') ? a : a?.querySelector('input[type="checkbox"]'); return i ? i.checked : null; })(),
      selectedCount: document.querySelectorAll('[data-sa-candidate] input[type="checkbox"]:checked').length,
    };
  })()`);
  notes.v02.d2Form = d2FormFacts;
  addCheck('v02 form (danger): warning banner + danger-full-access selected, 0 targets, allowCreate on',
    d2FormFacts.permissionValue === 'danger-full-access'
      && d2FormFacts.warningPresent === true
      && /(全权|完整权限|风险|任意|danger|full access|workspace)/i.test(d2FormFacts.warningText)
      && d2FormFacts.allowChecked === true
      && d2FormFacts.selectedCount === 0,
    JSON.stringify(d2FormFacts));
  await page.screenshot('v02-02-form-danger-warning');
  const d2Created = await clickCreateCaseButton();
  const d2CaseId = d2Created.id;
  notes.v02.d2CaseId = d2CaseId;
  const w2Task = '在隔离危险权限下完成 V02 危险权限验证并回报证据。';
  const w2Res = await rpcValue('superagent/createWorker', { caseId: d2CaseId, title: '危险权限验证', task: w2Task });
  notes.v02.d2Create = { w2: w2Res };
  await sleep(1200);
  let d2Panel = '';
  try { d2Panel = await waitForPanel(/SA 自建工作会话|SA-created work sessions/, 15000, 'd2 worker group'); } catch { d2Panel = await panelText(); }
  await sleep(500);
  d2Panel = await panelText();
  const d2Case = (await readV02Cases()).cases[d2CaseId];
  const w2Target = (d2Case.targets ?? []).find((target) => target.origin === 'sa' || target.role === 'worker') ?? null;
  const w2SessionId = w2Res.value?.worker?.sessionId ?? w2Target?.sessionId ?? null;
  const w2Log = w2SessionId ? await readSessionLog(v02Home, w2SessionId) : { text: '', header: null };
  const w2Proj = w2SessionId ? readSessionProjection(v02Home, w2SessionId) : null;
  const w2ProjText = w2Proj ? JSON.stringify(w2Proj) : '';
  notes.v02.workers = {
    ...(notes.v02.workers ?? {}),
    w2: {
      sessionId: w2SessionId,
      ref: w2Target?.ref ?? w2Res.value?.worker?.ref ?? null,
      title: w2Target?.title ?? w2Res.value?.worker?.title ?? null,
      permission: w2Target?.permission ?? w2Res.value?.worker?.permission ?? null,
      response: w2Res.value ?? w2Res.envelope,
      logHeader: w2Log.header,
    },
  };
  addCheck('v02 createWorker (danger): W2 created with danger-full-access + warnings persisted in Case policy/panel',
    w2Res.value?.ok === true
      && w2Target?.origin === 'sa' && w2Target?.role === 'worker'
      && w2Target?.permission === 'danger-full-access'
      && /^\[SA\]/.test(String(w2Target?.title ?? ''))
      && d2Case.policy?.workerPermission === 'danger-full-access'
      && d2Case.mode === 'secretary'
      && d2Case.budget === null && d2Case.expiresAt === null
      && /SA 自建工作会话|SA-created work sessions/.test(d2Panel)
      && /危险|全权|danger/i.test(d2Panel),
    JSON.stringify({ response: w2Res.value, target: w2Target, policy: d2Case.policy, panel: d2Panel.slice(0, 1200) }));
  addCheck('v02 createWorker (danger): worker preset + danger-full-access permission evidence in projection/log',
    w2Log.header?.agentPreset === 'superagent-worker'
      && w2Log.text.includes(w2Task)
      && (w2ProjText.includes('danger-full-access') || w2Log.text.includes('danger-full-access')),
    JSON.stringify({
      header: w2Log.header,
      taskInLog: w2Log.text.includes(w2Task),
      projHasDanger: w2ProjText.includes('danger-full-access'),
      logHasDanger: w2Log.text.includes('danger-full-access'),
      logTail: w2Log.text.split(/\r?\n/).filter(Boolean).slice(-6).map((line) => line.slice(0, 300)),
    }));
  await page.screenshot('v02-03-danger-worker-active');
  await page.screenshotSidebar('v02-03b-danger-active-sidebar');

  // Optional GoalBar inspection (recorded; asserted only if a GoalBar-like DOM exists).
  const goalBar = await page.evaluate(`(() => {
    const nodes = [...document.querySelectorAll('[data-goal-bar], [data-slot*="goal"], [class*="goalBar" i], [class*="goal-bar" i], [data-testid*="goal" i]')];
    return { count: nodes.length, text: nodes.map((node) => (node.innerText || '').trim()).filter(Boolean).slice(0, 6).join(' | ').slice(0, 600) };
  })()`);
  notes.v02.goalBar = goalBar;
  addCheck('v02 GoalBar: goal UI appears for the active secretary Case',
    goalBar.count > 0 && (goalBar.text.includes('V02') || /goal|目标|轮/i.test(goalBar.text)),
    JSON.stringify(goalBar));

  const consoleA = await v02ConsoleCheck('consoleV02A', 'v02 console (A)');
  await closePageWithConsole('consoleV02A');
  stopHost(hostRun, 'v02A');
  await waitForHostExit(hostRun);
  hostRun = null;
  notes.v02.consoleA = consoleA;
}

async function seedV02Rev2() {
  const data = await readV02Cases();
  if (data?.cases === undefined) throw new Error('v02 cases.json missing before rev2 seeding');
  const now = Date.now();
  const d1CaseId = notes.v02.d1CaseId;
  const d1Case = data.cases[d1CaseId];
  if (d1Case === undefined) throw new Error('v02 D1 Case missing before rev2 seeding');
  const rev2 = buildV02DeliveryRevision(d1Case, 2, 'final');
  d1Case.revisions = [...(d1Case.revisions ?? []), rev2];
  d1Case.revision = 2;
  d1Case.status = 'awaiting_user';
  d1Case.pending = { kind: 'delivery', revision: 2, hash: rev2.hash, summary: rev2.summary };
  d1Case.pausedReason = null;
  if (d1Case.goal) d1Case.goal = { ...d1Case.goal, phase: 'paused', activation: 'disarmed' };
  d1Case.audit.push(v02Audit(now, 'superagent', 'deliver', `revision=2 hash=${rev2.hash} (seeded re-delivery)`));
  d1Case.updatedAt = now;
  const casesFile = join(v02Home, 'superagent', 'cases.json');
  writeFileSync(casesFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  appendFileSync(join(v02Home, 'superagent', 'audit.jsonl'), `${JSON.stringify({ caseId: d1CaseId, ...d1Case.audit[d1Case.audit.length - 1] })}\n`, 'utf8');
  notes.v02.seedRev2 = { d1CaseId, hash2: rev2.hash, revision: 2 };
  saveJson(join(resultsDir, 'v02-seeded-rev2-cases.json'), {
    caseIds: { d1: d1CaseId, d2: notes.v02.d2CaseId, esc: notes.v02.seed.escId },
    case: d1Case,
  });

  // v0.3: pending SA-initiated Case requests, written while the Host is down
  // so the next phase opens with durable requests and no in-memory waiter.
  const suffix = STAMP.replace(/[^0-9A-Za-z]/g, '');
  const workspaceId = d1Case.workerWorkspaceId ?? d1Case.policy?.workerWorkspaceId ?? '';
  const workspaceTitle = d1Case.policy?.workerWorkspaceTitle ?? (workspaceId === '' ? null : workspaceId);
  const requestSpecs = [
    { key: 'reqApprove', decision: 'approve', objective: 'V03 申请批准：只读盘点并列出风险', reason: '需要读取文件并整理风险，请批准只读委托。' },
    { key: 'reqReject', decision: 'reject', objective: 'V03 申请拒绝：整理发布检查清单', reason: '需要检查发布配置并给出清单。' },
    { key: 'reqAnnotate', decision: 'annotate', objective: 'V03 申请批注：补充回滚验证', reason: '需要验证回滚步骤并记录证据。' },
  ];
  const requests = {};
  const requestNotes = {};
  for (const [index, spec] of requestSpecs.entries()) {
    const sessionId = notes.v02.coordinators[spec.key];
    const id = `CR-V02-${spec.key}-${suffix}`;
    const acceptanceCriteria = ['列出相关文件与风险', '给出下一步建议'];
    const constraints = '只读盘点；不修改真实文件；不代替用户承诺';
    const payload = {
      objective: spec.objective,
      constraints,
      acceptanceCriteria,
      targetSessionIds: [],
      allowCreateSessions: true,
      workerPermission: 'workspace-write',
      ...(workspaceId === '' ? {} : { workerWorkspaceId: workspaceId }),
      maxGoalRounds: 100,
    };
    requests[id] = {
      id,
      superagentSessionId: sessionId,
      sessionTitle: V02[spec.key],
      status: 'pending',
      createdAt: now + index + 1,
      payload,
      preview: {
        objective: spec.objective,
        constraints,
        acceptanceCriteria,
        targets: [],
        allowCreateSessions: true,
        workerPermission: 'workspace-write',
        workerWorkspaceId: workspaceId === '' ? null : workspaceId,
        workerWorkspaceTitle: workspaceTitle,
        maxGoalRounds: 100,
        reason: spec.reason,
      },
    };
    requestNotes[spec.key] = { id, sessionId, title: V02[spec.key], decision: spec.decision, objective: spec.objective };
  }
  const requestsFile = join(v02Home, 'superagent', 'case-requests.json');
  writeFileSync(requestsFile, `${JSON.stringify({ version: 1, requests }, null, 2)}\n`, 'utf8');
  notes.v02.requests = requestNotes;
  saveJson(join(resultsDir, 'v02-seeded-case-requests.json'), { requestNotes, requests });
}

async function resumeV02Pending({ caseId, sessionId, kind, key, answer, expected, screenshot, label }) {
  await openV02CasePanel(sessionId, `v02 ${key}`);
  await page.waitFor(`v02 pending ${kind}`, `document.querySelector('[data-sa-pending="${kind}"]') !== null`, 15000);
  await sleep(500);
  const pendingText = await panelText();
  const facts = await page.evaluate(`(() => {
    const pending = document.querySelector('[data-sa-pending]');
    const answerEl = pending?.querySelector('[data-sa-pending-answer]');
    const resume = pending?.querySelector('[data-sa-resume]');
    return {
      kind: pending?.getAttribute('data-sa-pending') ?? null,
      text: (pending?.innerText || '').slice(0, 1600),
      question: pending?.querySelector('[data-sa-escalation-question]')?.innerText?.trim() ?? null,
      options: [...(pending?.querySelectorAll('[data-sa-escalation-options] li') ?? [])].map((item) => (item.innerText || '').trim()),
      inputTargets: [...(pending?.querySelectorAll('[data-sa-input-target]') ?? [])].map((item) => (item.innerText || '').trim()),
      reason: pending?.querySelector('[data-sa-pending-reason]')?.innerText?.trim() ?? null,
      hasAnswer: answerEl !== null,
      hasResume: resume !== null,
    };
  })()`);
  notes.v02[`${key}Pending`] = facts;
  addCheck(`v02 pending ${key}: ${kind} section renders with ${expected} + answer + resume`,
    facts.kind === kind
      && facts.hasAnswer === true
      && facts.hasResume === true
      && expected.test(facts.text + ' ' + (facts.question ?? '') + ' ' + (facts.reason ?? '') + ' ' + facts.inputTargets.join(' '))
      && facts.text.length > 20,
    JSON.stringify({ facts, panelText: pendingText.slice(0, 800) }));
  if (screenshot) await page.screenshot(screenshot);

  const tagBefore = await waitV02TagState(
    sessionId,
    (row) => row.live === 'true' && row.state === 'awaiting' && row.caseStatus === 'awaiting_user' && row.tagAnimation !== 'none',
    `v02-tag-awaiting-${key}`,
    15000,
  );
  addCheck(`v02 tag ${key}: awaiting_user is live/streaming with state=awaiting`,
    tagBefore.row?.live === 'true'
      && tagBefore.row.state === 'awaiting'
      && tagBefore.row.caseStatus === 'awaiting_user'
      && tagBefore.row.tagAnimation !== 'none'
      && Number(tagBefore.row.tagOpacity) >= 0.99,
    JSON.stringify({
      state: tagBefore.row?.state,
      live: tagBefore.row?.live,
      caseStatus: tagBefore.row?.caseStatus,
      pendingKind: tagBefore.row?.pendingKind,
      tagAnimation: tagBefore.row?.tagAnimation,
      tagOpacity: tagBefore.row?.tagOpacity,
    }));

  if (answer !== undefined) await setPendingTextarea(answer);
  await sleep(400);
  const clicked = await clickSelectorNow('[data-sa-resume]');
  if (!clicked.clicked) throw new Error(`v02 ${key}: resume button not clickable: ${JSON.stringify(clicked)}`);
  const resumed = await waitForV02Case(
    caseId,
    (value) => value.status === 'active' && value.pending === null && value.goal !== null,
    `v02 ${key} resumed`,
    20000,
  );
  await sleep(900);
  const answerRow = answer === undefined
    ? null
    : (resumed.userAnswers ?? []).find((item) => item.pendingKind === kind && item.answer === answer) ?? null;
  addCheck(`v02 resume ${key}: active, pending cleared, goal present, answer persisted in userAnswers`,
    resumed.status === 'active'
      && resumed.pending === null
      && resumed.goal !== null
      && (answer === undefined || answerRow !== null)
      && (resumed.audit ?? []).some((entry) => entry.action === 'resumeCase'),
    JSON.stringify({
      status: resumed.status,
      pending: resumed.pending,
      goal: resumed.goal,
      answerRow,
      userAnswers: resumed.userAnswers,
      auditTail: (resumed.audit ?? []).slice(-5).map((entry) => `${entry.actor}:${entry.action}`),
    }));
  const resumedTag = await waitV02TagState(
    sessionId,
    (row) => row.live === 'true' && (row.state === 'working' || row.state === 'awaiting')
      && row.tagAnimation !== 'none' && Number(row.tagOpacity) >= 0.99,
    `v02-tag-resumed-${key}`,
    15000,
  );
  addCheck(`v02 tag ${key}: live streaming restored after resume`,
    resumedTag.row?.live === 'true'
      && (resumedTag.row.state === 'working' || resumedTag.row.state === 'awaiting')
      && resumedTag.row.tagAnimation !== 'none'
      && Number(resumedTag.row.tagOpacity) >= 0.99,
    JSON.stringify({
      state: resumedTag.row?.state,
      live: resumedTag.row?.live,
      caseStatus: resumedTag.row?.caseStatus,
      tagAnimation: resumedTag.row?.tagAnimation,
      rowAnimation: resumedTag.row?.rowAnimation,
      tagOpacity: resumedTag.row?.tagOpacity,
    }));
  return resumed;
}

async function runV02PhaseB(port) {
  currentStage = 'v02 host B / seeded delivery + pending + upgrade';
  hostRun = await startHost('v02B', port, v02Home);
  notes.hostUrlV02B = hostRun.url;
  page = await launchBrowser(hostRun.url);
  page.consoleKey = 'consoleV02B';
  await page.waitFor('app', `Boolean(window.__DSH_BOOT__ && document.body.innerText.length > 5)`, 25000);
  await sleep(3000);
  await dismissOverlays();
  await ensureSidebar();

  const d1CaseId = notes.v02.d1CaseId;
  const d2CaseId = notes.v02.d2CaseId;
  const d1Coord = notes.v02.coordinators.d1;
  const target2 = notes.v02.targets[V02.target2];

  // ── D1: seeded delivery rev1 -> wrong hashes -> requestChanges.
  await openV02CasePanel(d1Coord, 'v02 D1 delivery');
  await page.waitFor('v02 delivery pending', `document.querySelector('[data-sa-pending="delivery"]') !== null`, 20000);
  await sleep(600);
  const deliveryFacts = await page.evaluate(`(() => {
    const pending = document.querySelector('[data-sa-pending="delivery"]');
    const overlay = document.querySelector('[data-sa-overlay]');
    const criteria = [...(pending?.querySelectorAll('[data-sa-delivery-criterion]') ?? [])].map((item) => ({
      id: item.getAttribute('data-sa-delivery-criterion'),
      status: item.getAttribute('data-sa-criterion-status'),
      text: (item.innerText || '').trim(),
      evidence: [...(item.querySelectorAll('[data-sa-criterion-evidence] li') ?? [])].map((node) => (node.innerText || '').trim()),
    }));
    return {
      pendingKind: pending?.getAttribute('data-sa-pending') ?? null,
      hash: pending?.querySelector('[data-sa-pending-hash]')?.innerText?.trim() ?? null,
      revision: pending?.querySelector('[data-sa-delivery-revision]')?.innerText?.trim() ?? null,
      criteria,
      artifacts: (pending?.querySelector('[data-sa-delivery-artifacts]')?.innerText ?? '').trim().slice(0, 500),
      unresolved: (pending?.querySelector('[data-sa-delivery-unresolved]')?.innerText ?? '').trim().slice(0, 500),
      selfAssessment: (pending?.querySelector('[data-sa-delivery-self-assessment]')?.innerText ?? '').trim().slice(0, 500),
      hasFeedback: pending?.querySelector('[data-sa-delivery-feedback]') !== null,
      hasAccept: pending?.querySelector('[data-sa-accept-delivery]') !== null,
      hasRequest: pending?.querySelector('[data-sa-request-changes]') !== null,
      hasReject: pending?.querySelector('[data-sa-reject-delivery]') !== null,
      hasBudgetSection: overlay?.querySelector('[data-sa-budget]') !== null,
      hasPaused: overlay?.querySelector('[data-sa-paused]') !== null,
      panelText: (overlay?.innerText ?? '').slice(0, 2400),
    };
  })()`);
  notes.v02.deliveryRev1 = deliveryFacts;
  addCheck('v02 delivery rev1: renders revision/hash/criteria/evidence/artifacts/unresolved/self-assessment + feedback + 3 actions',
    deliveryFacts.pendingKind === 'delivery'
      && deliveryFacts.revision === '1'
      && deliveryFacts.hash === notes.v02.seed.d1.hash1
      && deliveryFacts.criteria.length === 2
      && deliveryFacts.criteria.some((item) => item.id === 'AC1' && item.status === 'met' && item.evidence.length > 0)
      && deliveryFacts.criteria.some((item) => item.id === 'AC2' && item.status === 'partial' && item.evidence.length > 0)
      && /交付清单\.md/.test(deliveryFacts.artifacts)
      && /AC2 需要补充/.test(deliveryFacts.unresolved)
      && /主体完成/.test(deliveryFacts.selfAssessment)
      && deliveryFacts.hasFeedback === true
      && deliveryFacts.hasAccept === true && deliveryFacts.hasRequest === true && deliveryFacts.hasReject === true
      && deliveryFacts.hasBudgetSection === false
      && /待你验收|交付验收/.test(deliveryFacts.panelText)
      && /第 1 次交付/.test(JSON.stringify(deliveryFacts.criteria)),
    JSON.stringify(deliveryFacts));
  const d1AwaitTag = await waitV02TagState(
    d1Coord,
    (row) => row.live === 'true' && row.state === 'awaiting' && row.caseStatus === 'awaiting_user'
      && row.pendingKind === 'delivery' && row.tagAnimation !== 'none',
    'v02-tag-delivery-awaiting',
    15000,
  );
  addCheck('v02 tag (delivery): awaiting_user + pendingKind=delivery is live/streaming',
    d1AwaitTag.row?.live === 'true'
      && d1AwaitTag.row.state === 'awaiting'
      && d1AwaitTag.row.pendingKind === 'delivery'
      && d1AwaitTag.row.tagAnimation !== 'none',
    JSON.stringify({
      state: d1AwaitTag.row?.state, live: d1AwaitTag.row?.live,
      caseStatus: d1AwaitTag.row?.caseStatus, pendingKind: d1AwaitTag.row?.pendingKind,
      tagAnimation: d1AwaitTag.row?.tagAnimation,
    }));
  await page.screenshot('v02-06-delivery-pending');

  const wrongReq = await rpcValue('superagent/requestChanges', { caseId: d1CaseId, hash: 'v02-wrong-hash', feedback: '错误 hash 应被拒绝' });
  const wrongApprove = await rpcValue('superagent/approveAgreement', { caseId: d1CaseId, hash: 'v02-wrong-hash' });
  const afterWrong = (await readV02Cases()).cases[d1CaseId];
  addCheck('v02 hash guard: wrong hash rejected for requestChanges and approveAgreement; delivery untouched',
    v02HashErrorCode(wrongReq) === 'HASH_MISMATCH'
      && v02HashErrorCode(wrongApprove) === 'HASH_MISMATCH'
      && afterWrong.status === 'awaiting_user'
      && afterWrong.pending?.kind === 'delivery'
      && afterWrong.pending?.revision === 1,
    JSON.stringify({
      requestChanges: wrongReq.value ?? wrongReq.envelope,
      approveAgreement: wrongApprove.value ?? wrongApprove.envelope,
      status: afterWrong.status,
      pending: afterWrong.pending,
    }));

  const changeFeedback = '请补充 AC2 的可复核证据，并在下一版说明未决项。';
  await setPendingTextarea(changeFeedback);
  await sleep(400);
  const reqClicked = await clickSelectorNow('[data-sa-request-changes]');
  if (!reqClicked.clicked) throw new Error(`requestChanges button not clickable: ${JSON.stringify(reqClicked)}`);
  const afterReq = await waitForV02Case(
    d1CaseId,
    (value) => value.status === 'active' && value.pending === null
      && (value.feedback ?? []).some((item) => item.decision === 'changes_requested' && item.text === changeFeedback),
    'v02 requestChanges active',
    20000,
  );
  await sleep(900);
  const feedbackRow = (afterReq.feedback ?? []).find((item) => item.decision === 'changes_requested' && item.text === changeFeedback) ?? null;
  const rev1Decision = afterReq.revisions?.[0]?.userDecision ?? null;
  const afterReqPanel = await panelText();
  addCheck('v02 requestChanges: active + feedback persisted + revision decision + goal present + audit',
    afterReq.status === 'active'
      && afterReq.pending === null
      && feedbackRow !== null && feedbackRow.revision === 1
      && rev1Decision?.decision === 'changes_requested'
      && rev1Decision?.feedback === changeFeedback
      && afterReq.goal !== null
      && (afterReq.audit ?? []).some((entry) => entry.action === 'requestChanges')
      && !/\[data-sa-pending/.test(afterReqPanel)
      && /秘书委托|验收标准|自建工作会话/.test(afterReqPanel),
    JSON.stringify({
      status: afterReq.status,
      pending: afterReq.pending,
      feedback: afterReq.feedback,
      rev1Decision,
      goal: afterReq.goal,
      auditTail: (afterReq.audit ?? []).slice(-6).map((entry) => `${entry.actor}:${entry.action}`),
      panel: afterReqPanel.slice(0, 1200),
    }));
  const afterReqTag = await waitV02TagState(
    d1Coord,
    (row) => row.live === 'true' && row.state === 'working' && row.caseStatus === 'active'
      && row.pendingKind === '' && row.tagAnimation !== 'none',
    'v02-tag-after-request-changes',
    15000,
  );
  addCheck('v02 tag (after requestChanges): back to active/working live, pendingKind cleared',
    afterReqTag.row?.live === 'true'
      && afterReqTag.row.state === 'working'
      && afterReqTag.row.caseStatus === 'active'
      && afterReqTag.row.pendingKind === ''
      && afterReqTag.row.tagAnimation !== 'none',
    JSON.stringify({
      state: afterReqTag.row?.state, live: afterReqTag.row?.live,
      caseStatus: afterReqTag.row?.caseStatus, pendingKind: afterReqTag.row?.pendingKind,
      tagAnimation: afterReqTag.row?.tagAnimation, rowAnimation: afterReqTag.row?.rowAnimation,
    }));
  await page.screenshot('v02-07-after-request-changes');

  // ── E1-E4 seeded awaiting_user pending kinds -> UI resume.
  const escCaseId = notes.v02.seed.escId;
  await resumeV02Pending({
    caseId: escCaseId, sessionId: notes.v02.coordinators.esc, kind: 'escalation', key: 'esc',
    answer: '允许，但仅限隔离工作区', expected: /额外工作区|需要你决定|保持当前范围/, screenshot: 'v02-08-escalation',
  });
  const inputCaseId = notes.v02.seed.inputId;
  await resumeV02Pending({
    caseId: inputCaseId, sessionId: notes.v02.coordinators.input, kind: 'input_required', key: 'input',
    answer: '已处理目标审批，请继续', expected: /等待处理的目标|V02 target 2|等待处理/,
  });
  const stalledCaseId = notes.v02.seed.stalledId;
  await resumeV02Pending({
    caseId: stalledCaseId, sessionId: notes.v02.coordinators.stalled, kind: 'stalled', key: 'stalled',
    answer: '继续推进，先完成已有清单', expected: /没有进展|已停滞|停滞原因/,
  });
  const interruptedCaseId = notes.v02.seed.interruptedId;
  await resumeV02Pending({
    caseId: interruptedCaseId, sessionId: notes.v02.coordinators.interrupted, kind: 'interrupted', key: 'interrupted',
    answer: '继续恢复推进', expected: /连续 3 次|已中断|中断/,
  });

  // ── L1: legacy active -> old budget/expiry + upgrade -> secretary.
  const legacyActiveId = notes.v02.seed.legacyActiveId;
  const l1Coord = notes.v02.coordinators.legacyActive;
  await openV02CasePanel(l1Coord, 'v02 L1 legacy active');
  await page.waitFor('v02 legacy budget', `document.querySelector('[data-sa-budget]') !== null`, 15000);
  await sleep(700);
  const legacyBefore = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const caseNode = document.querySelector('[data-sa-case]');
    return {
      modeAttr: caseNode?.getAttribute('data-sa-case-mode') ?? null,
      hasBudget: overlay?.querySelector('[data-sa-budget]') !== null,
      budgetText: (overlay?.querySelector('[data-sa-budget]')?.innerText ?? '').slice(0, 600),
      hasUpgrade: overlay?.querySelector('[data-sa-upgrade-case]') !== null,
      hasLegacySection: overlay?.querySelector('[data-sa-legacy-upgrade]') !== null,
      hasProposal: overlay?.querySelector('[data-sa-proposal]') !== null,
      panelText: (overlay?.innerText ?? '').slice(0, 2600),
    };
  })()`);
  notes.v02.legacyActiveBefore = legacyBefore;
  addCheck('v02 legacy active: old budget + legacy upgrade section + P-1 proposal rendered',
    legacyBefore.hasBudget === true
      && legacyBefore.hasUpgrade === true
      && legacyBefore.hasLegacySection === true
      && /预算|用量|rounds/i.test(legacyBefore.budgetText)
      && /旧提案|P-1|先各写一份清单/.test(legacyBefore.panelText)
      && /按新规则继续|Continue under new rules/.test(legacyBefore.panelText)
      && /到期|expires/i.test(legacyBefore.panelText),
    JSON.stringify(legacyBefore));
  await page.screenshot('v02-12-legacy-active-before');
  const upgrade1 = await rpcValue('superagent/state', { sessionId: l1Coord });
  const upgradeClicked = await clickSelectorNow('[data-sa-upgrade-case]');
  if (!upgradeClicked.clicked) throw new Error(`legacy upgrade button not clickable: ${JSON.stringify(upgradeClicked)}`);
  const l1Upgraded = await waitForV02Case(
    legacyActiveId,
    (value) => value.mode === 'secretary' && value.status === 'active' && value.goal !== null && value.caseVersion === 2,
    'v02 L1 upgraded',
    25000,
  );
  await sleep(1200);
  const l1After = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const caseNode = document.querySelector('[data-sa-case]');
    return {
      modeAttr: caseNode?.getAttribute('data-sa-case-mode') ?? null,
      hasBudget: overlay?.querySelector('[data-sa-budget]') !== null,
      hasUpgrade: overlay?.querySelector('[data-sa-upgrade-case]') !== null,
      hasGoalUsage: overlay?.querySelector('[data-sa-goal-phase]') !== null,
      panelText: (overlay?.innerText ?? '').slice(0, 1600),
    };
  })()`);
  notes.v02.legacyActiveAfter = l1After;
  const legacyProposalStill = (l1Upgraded.proposals ?? []).some((item) => item.id === 'P-1');
  const legacyAuditStill = (l1Upgraded.audit ?? []).some((entry) => entry.action === 'createCase')
    && (l1Upgraded.audit ?? []).some((entry) => entry.action === 'propose');
  addCheck('v02 legacy upgrade (active): mode=secretary, goal created, old P-1 + audit kept, budget/TTL cleared, UI switches',
    l1Upgraded.mode === 'secretary'
      && l1Upgraded.caseVersion === 2
      && l1Upgraded.status === 'active'
      && l1Upgraded.goal !== null
      && l1Upgraded.budget === null && l1Upgraded.expiresAt === null
      && l1Upgraded.pending === null
      && legacyProposalStill && legacyAuditStill
      && l1Upgraded.targets.some((target) => target.sessionId === notes.v02.targets[V02.target1])
      && l1After.modeAttr === 'secretary'
      && l1After.hasBudget === false
      && l1After.hasUpgrade === false
      && l1After.hasGoalUsage === true,
    JSON.stringify({
      upgraded: {
        mode: l1Upgraded.mode, caseVersion: l1Upgraded.caseVersion, status: l1Upgraded.status,
        goal: l1Upgraded.goal, budget: l1Upgraded.budget, expiresAt: l1Upgraded.expiresAt,
        proposals: (l1Upgraded.proposals ?? []).map((item) => item.id),
        audit: (l1Upgraded.audit ?? []).map((entry) => entry.action),
        targets: l1Upgraded.targets,
      },
      ui: l1After,
      stateBefore: upgrade1.value ?? upgrade1.envelope,
    }));
  await page.screenshot('v02-13-legacy-active-after');

  // ── L2: legacy expired -> upgrade.
  const legacyExpiredId = notes.v02.seed.legacyExpiredId;
  const l2Coord = notes.v02.coordinators.legacyExpired;
  await openV02CasePanel(l2Coord, 'v02 L2 legacy expired');
  await page.waitFor('v02 legacy expired budget', `document.querySelector('[data-sa-budget]') !== null`, 15000);
  await sleep(600);
  const expiredBefore = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    return {
      hasBudget: overlay?.querySelector('[data-sa-budget]') !== null,
      hasUpgrade: overlay?.querySelector('[data-sa-upgrade-case]') !== null,
      panelText: (overlay?.innerText ?? '').slice(0, 2400),
    };
  })()`);
  notes.v02.legacyExpiredBefore = expiredBefore;
  addCheck('v02 legacy expired: expiry + old budget + upgrade button rendered',
    expiredBefore.hasBudget === true
      && expiredBefore.hasUpgrade === true
      && /已过期|expired/i.test(expiredBefore.panelText)
      && /按新规则继续|Continue under new rules/.test(expiredBefore.panelText),
    JSON.stringify(expiredBefore));
  await page.screenshot('v02-14-legacy-expired-before');
  const upgrade2 = await clickSelectorNow('[data-sa-upgrade-case]');
  if (!upgrade2.clicked) throw new Error(`expired upgrade button not clickable: ${JSON.stringify(upgrade2)}`);
  const l2Upgraded = await waitForV02Case(
    legacyExpiredId,
    (value) => value.mode === 'secretary' && value.status === 'active' && value.goal !== null,
    'v02 L2 upgraded',
    25000,
  );
  await sleep(1000);
  addCheck('v02 legacy upgrade (expired): mode=secretary active + goal created + budget/TTL cleared + P-1 kept',
    l2Upgraded.mode === 'secretary'
      && l2Upgraded.status === 'active'
      && l2Upgraded.goal !== null
      && l2Upgraded.budget === null && l2Upgraded.expiresAt === null
      && (l2Upgraded.proposals ?? []).some((item) => item.id === 'P-1')
      && (l2Upgraded.audit ?? []).some((entry) => entry.action === 'createCase'),
    JSON.stringify({
      status: l2Upgraded.status, mode: l2Upgraded.mode, goal: l2Upgraded.goal,
      budget: l2Upgraded.budget, expiresAt: l2Upgraded.expiresAt,
      proposals: (l2Upgraded.proposals ?? []).map((item) => item.id),
      audit: (l2Upgraded.audit ?? []).map((entry) => entry.action),
    }));

  // ── addTargets / removeParticipant through the real owner UI on E1.
  await openV02CasePanel(notes.v02.coordinators.esc, 'v02 E1 add/remove');
  await page.waitFor('v02 add participant UI', `document.querySelector('[data-sa-add-target-select]') !== null`, 15000);
  await sleep(500);
  await selectOptionByValue('[data-sa-add-target-select]', target2);
  const addEnabled = await page.evaluate(`(() => {
    const button = document.querySelector('[data-sa-add-target]');
    return button === null ? null : { disabled: Boolean(button.disabled), text: (button.innerText || '').trim() };
  })()`);
  addCheck('v02 addTargets UI: add button enabled after selecting a candidate', addEnabled !== null && addEnabled.disabled === false, JSON.stringify(addEnabled));
  const addClicked = await clickSelectorNow('[data-sa-add-target]');
  if (!addClicked.clicked) throw new Error(`add target button not clickable: ${JSON.stringify(addClicked)}`);
  const afterAdd = await waitForV02Case(
    escCaseId,
    (value) => (value.targets ?? []).some((target) => target.sessionId === target2 && !target.removedAt),
    'v02 target added',
    20000,
  );
  await sleep(1000);
  const addedFacts = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const row = document.querySelector('[data-sa-target-session="${target2}"]');
    return {
      row: row ? {
        group: row.getAttribute('data-sa-target-group'), origin: row.getAttribute('data-sa-target-origin'),
        role: row.getAttribute('data-sa-target-role'), ref: row.getAttribute('data-sa-target'),
        text: (row.innerText || '').trim(),
      } : null,
      userGroup: overlay?.querySelector('[data-sa-target-group-block="user"]')?.innerText ?? '',
      removeButton: overlay?.querySelector('[data-sa-remove-target="${target2}"]') !== null,
      panelText: (overlay?.innerText ?? '').slice(0, 1600),
    };
  })()`);
  notes.v02.addTarget = addedFacts;
  const addedTarget = (afterAdd.targets ?? []).find((target) => target.sessionId === target2) ?? null;
  addCheck('v02 addTargets: owner UI added T2 as user participant + audit + panel row/remove button',
    addedTarget !== null
      && addedTarget.origin === 'user' && addedTarget.role === 'target'
      && /^[A-D]$/.test(String(addedTarget.ref))
      && (afterAdd.audit ?? []).some((entry) => entry.action === 'addTargets')
      && addedFacts.row !== null
      && addedFacts.row.group === 'user' && addedFacts.row.origin === 'user' && addedFacts.row.role === 'target'
      && addedFacts.row.text.includes(V02.target2)
      && addedFacts.removeButton === true,
    JSON.stringify({ addedTarget, auditTail: (afterAdd.audit ?? []).slice(-5).map((entry) => `${entry.actor}:${entry.action}`), ui: addedFacts }));
  await page.screenshot('v02-15-targets-added');
  const removeClicked = await clickSelectorNow(`[data-sa-remove-target="${target2}"]`);
  if (!removeClicked.clicked) throw new Error(`remove target button not clickable: ${JSON.stringify(removeClicked)}`);
  const afterRemove = await waitForV02Case(
    escCaseId,
    (value) => !(value.targets ?? []).some((target) => target.sessionId === target2 && !target.removedAt),
    'v02 target removed',
    20000,
  );
  await sleep(900);
  const t2StillPresent = await page.evaluate(`Boolean(document.querySelector('[role="treeitem"][data-row-key="session:${target2}"]'))`);
  addCheck('v02 removeParticipant: owner UI removed T2 from Case + audit + session kept',
    !(afterRemove.targets ?? []).some((target) => target.sessionId === target2 && !target.removedAt)
      && (afterRemove.audit ?? []).some((entry) => entry.action === 'removeParticipant')
      && t2StillPresent === true,
    JSON.stringify({
      targets: afterRemove.targets,
      auditTail: (afterRemove.audit ?? []).slice(-5).map((entry) => `${entry.actor}:${entry.action}`),
      t2StillPresent,
    }));

  const consoleB = await v02ConsoleCheck('consoleV02B', 'v02 console (B)');
  await closePageWithConsole('consoleV02B');
  stopHost(hostRun, 'v02B');
  await waitForHostExit(hostRun);
  hostRun = null;
  notes.v02.consoleB = consoleB;
}

async function runV02PhaseC(port) {
  currentStage = 'v02 host C / delivery rev2 approve + reject';
  hostRun = await startHost('v02C', port, v02Home);
  notes.hostUrlV02C = hostRun.url;
  page = await launchBrowser(hostRun.url);
  page.consoleKey = 'consoleV02C';
  await page.waitFor('app', `Boolean(window.__DSH_BOOT__ && document.body.innerText.length > 5)`, 25000);
  await sleep(3000);
  await dismissOverlays();
  await ensureSidebar();

  const d1CaseId = notes.v02.d1CaseId;
  const d2CaseId = notes.v02.d2CaseId;
  const d1Coord = notes.v02.coordinators.d1;
  const d2Coord = notes.v02.coordinators.d2;
  const w1 = notes.v02.workers?.w1 ?? null;
  const w2 = notes.v02.workers?.w2 ?? null;

  // ── D1 rev2 delivery -> approve -> confirmed + W1 archived.
  await openV02CasePanel(d1Coord, 'v02 D1 rev2');
  await page.waitFor('v02 delivery rev2', `document.querySelector('[data-sa-pending="delivery"]') !== null`, 20000);
  await sleep(600);
  const rev2Facts = await page.evaluate(`(() => {
    const pending = document.querySelector('[data-sa-pending="delivery"]');
    return {
      revision: pending?.querySelector('[data-sa-delivery-revision]')?.innerText?.trim() ?? null,
      hash: pending?.querySelector('[data-sa-pending-hash]')?.innerText?.trim() ?? null,
      criteria: [...(pending?.querySelectorAll('[data-sa-delivery-criterion]') ?? [])].map((item) => ({
        id: item.getAttribute('data-sa-delivery-criterion'),
        status: item.getAttribute('data-sa-criterion-status'),
        text: (item.innerText || '').trim(),
      })),
      text: (pending?.innerText || '').slice(0, 2000),
    };
  })()`);
  notes.v02.deliveryRev2 = rev2Facts;
  addCheck('v02 delivery rev2: revision 2 + both criteria met + new hash + final summary rendered',
    rev2Facts.revision === '2'
      && rev2Facts.hash === notes.v02.seedRev2.hash2
      && rev2Facts.criteria.length === 2
      && rev2Facts.criteria.every((item) => item.status === 'met')
      && /已补充 AC2 证据并完成全部验收项/.test(rev2Facts.text),
    JSON.stringify(rev2Facts));
  await page.screenshot('v02-16-delivery-rev2');
  const acceptClicked = await clickSelectorNow('[data-sa-accept-delivery]');
  if (!acceptClicked.clicked) throw new Error(`accept delivery button not clickable: ${JSON.stringify(acceptClicked)}`);
  const d1Confirmed = await waitForV02Case(
    d1CaseId,
    (value) => value.status === 'confirmed' && value.pending === null,
    'v02 D1 confirmed',
    25000,
  );
  await sleep(1500);
  const d1Final = (await readV02Cases()).cases[d1CaseId];
  const w1TargetFinal = (d1Final.targets ?? []).find((target) => target.ref === w1?.ref || target.sessionId === w1?.sessionId) ?? (d1Final.targets ?? [])[0];
  const d1UiFinal = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const row = document.querySelector('[data-sa-target][data-sa-target-origin="sa"]');
    return {
      panelText: (overlay?.innerText ?? '').slice(0, 1800),
      hasNewCase: overlay?.querySelector('[data-sa-new-case]') !== null,
      workerArchived: row?.getAttribute('data-sa-target-archived') ?? null,
      workerText: (row?.innerText || '').trim(),
      hasPending: overlay?.querySelector('[data-sa-pending]') !== null,
    };
  })()`);
  notes.v02.d1Final = {
    status: d1Final.status, revision: d1Final.revision,
    revisions: d1Final.revisions?.map((item) => ({ revision: item.revision, decision: item.userDecision?.decision ?? null })),
    feedbackCount: d1Final.feedback?.length ?? 0,
    goal: d1Final.goal, worker: w1TargetFinal, ui: d1UiFinal,
  };
  addCheck('v02 approve delivery: confirmed, revision 2 approved, feedback history kept, goal complete, audit',
    d1Final.status === 'confirmed'
      && d1Final.pending === null
      && d1Final.revision === 2
      && d1Final.revisions?.length === 2
      && d1Final.revisions[1]?.userDecision?.decision === 'approved'
      && (d1Final.feedback ?? []).some((item) => item.decision === 'changes_requested')
      && d1Final.goal?.phase === 'complete'
      && (d1Final.audit ?? []).some((entry) => entry.action === 'approveAgreement'),
    JSON.stringify(notes.v02.d1Final));
  addCheck('v02 approve delivery: SA worker W1 archived (archivedAt + UI archived badge) and session not deleted',
    w1TargetFinal?.archivedAt !== undefined && w1TargetFinal?.archivedAt !== null
      && Boolean(w1TargetFinal?.archivedAt)
      && w1?.sessionId !== undefined
      && existsSync(findSessionLogFile(v02Home, w1.sessionId) ?? '__missing__')
      && d1UiFinal.workerArchived === 'true'
      && /已归档|archived/i.test(d1UiFinal.workerText)
      && d1UiFinal.hasPending === false
      && d1UiFinal.hasNewCase === true,
    JSON.stringify({ worker: w1TargetFinal, ui: d1UiFinal, sessionLogExists: existsSync(findSessionLogFile(v02Home, w1.sessionId) ?? '__missing__') }));
  const d1FinalTag = await waitV02TagState(
    d1Coord,
    (row) => row.state === 'terminal' && row.live === 'false' && row.caseStatus === 'confirmed'
      && row.tagAnimation === 'none' && row.rowAnimation === 'none' && Number(row.tagOpacity) < 0.8,
    'v02-tag-confirmed',
    15000,
  );
  addCheck('v02 tag (confirmed): terminal, dim, no animation, hover state "已验收"',
    d1FinalTag.row?.state === 'terminal'
      && d1FinalTag.row.live === 'false'
      && d1FinalTag.row.caseStatus === 'confirmed'
      && d1FinalTag.row.tagAnimation === 'none'
      && d1FinalTag.row.rowAnimation === 'none'
      && Number(d1FinalTag.row.tagOpacity) < 0.8
      && /已验收|Accepted/.test(`${d1FinalTag.row.tagAriaLabel ?? ''} ${d1FinalTag.row.tagTitle ?? ''}`),
    JSON.stringify({
      state: d1FinalTag.row?.state, live: d1FinalTag.row?.live,
      caseStatus: d1FinalTag.row?.caseStatus,
      aria: d1FinalTag.row?.tagAriaLabel, title: d1FinalTag.row?.tagTitle,
      tagAnimation: d1FinalTag.row?.tagAnimation, rowAnimation: d1FinalTag.row?.rowAnimation,
      tagOpacity: d1FinalTag.row?.tagOpacity,
    }));
  await page.screenshot('v02-17-approved-archive');
  await page.screenshotSidebar('v02-17b-confirmed-sidebar');

  // ── D2 delivery -> reject -> rejected + W2 NOT archived.
  await openV02CasePanel(d2Coord, 'v02 D2 reject');
  await page.waitFor('v02 D2 delivery', `document.querySelector('[data-sa-pending="delivery"]') !== null`, 20000);
  await sleep(500);
  const rejectFeedback = '验收不通过：交付范围不符合约定（V02 拒绝路径）。';
  await setPendingTextarea(rejectFeedback);
  await sleep(400);
  const rejectClicked = await clickSelectorNow('[data-sa-reject-delivery]');
  if (!rejectClicked.clicked) throw new Error(`reject delivery button not clickable: ${JSON.stringify(rejectClicked)}`);
  const d2Rejected = await waitForV02Case(
    d2CaseId,
    (value) => value.status === 'rejected' && value.pending === null,
    'v02 D2 rejected',
    25000,
  );
  await sleep(1400);
  const d2Final = (await readV02Cases()).cases[d2CaseId];
  const w2TargetFinal = (d2Final.targets ?? []).find((target) => target.ref === w2?.ref || target.sessionId === w2?.sessionId) ?? (d2Final.targets ?? [])[0];
  const d2UiFinal = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    const row = document.querySelector('[data-sa-target][data-sa-target-origin="sa"]');
    return {
      panelText: (overlay?.innerText ?? '').slice(0, 1500),
      hasNewCase: overlay?.querySelector('[data-sa-new-case]') !== null,
      workerArchived: row?.getAttribute('data-sa-target-archived') ?? null,
      workerText: (row?.innerText || '').trim(),
      hasPending: overlay?.querySelector('[data-sa-pending]') !== null,
    };
  })()`);
  notes.v02.d2Final = {
    status: d2Final.status,
    feedback: d2Final.feedback,
    goal: d2Final.goal,
    worker: w2TargetFinal,
    ui: d2UiFinal,
  };
  addCheck('v02 reject delivery: rejected, pending cleared, reject feedback recorded, goal complete, audit',
    d2Final.status === 'rejected'
      && d2Final.pending === null
      && (d2Final.feedback ?? []).some((item) => item.decision === 'rejected' && item.text === rejectFeedback)
      && d2Final.goal !== null
      && d2Final.goal?.phase === 'complete'
      && (d2Final.audit ?? []).some((entry) => entry.action === 'rejectAgreement'),
    JSON.stringify(notes.v02.d2Final));
  addCheck('v02 reject delivery: worker W2 NOT archived (no archivedAt, UI archived=false, session kept)',
    w2TargetFinal !== undefined
      && (w2TargetFinal.archivedAt === undefined || w2TargetFinal.archivedAt === null)
      && d2UiFinal.workerArchived === 'false'
      && !/已归档|archived/i.test(d2UiFinal.workerText)
      && w2?.sessionId !== undefined
      && existsSync(findSessionLogFile(v02Home, w2.sessionId) ?? '__missing__')
      && d2UiFinal.hasPending === false
      && d2UiFinal.hasNewCase === true,
    JSON.stringify({ worker: w2TargetFinal, ui: d2UiFinal }));
  const d2FinalTag = await waitV02TagState(
    d2Coord,
    (row) => row.state === 'terminal' && row.live === 'false' && row.caseStatus === 'rejected'
      && row.tagAnimation === 'none' && row.rowAnimation === 'none' && Number(row.tagOpacity) < 0.8,
    'v02-tag-rejected',
    15000,
  );
  addCheck('v02 tag (rejected): terminal, dim, no animation, state text "已拒绝"',
    d2FinalTag.row?.state === 'terminal'
      && d2FinalTag.row.live === 'false'
      && d2FinalTag.row.caseStatus === 'rejected'
      && d2FinalTag.row.tagAnimation === 'none'
      && d2FinalTag.row.rowAnimation === 'none'
      && Number(d2FinalTag.row.tagOpacity) < 0.8
      && /已拒绝|Rejected/.test(`${d2FinalTag.row.tagAriaLabel ?? ''} ${d2FinalTag.row.tagTitle ?? ''}`),
    JSON.stringify({
      state: d2FinalTag.row?.state, live: d2FinalTag.row?.live,
      caseStatus: d2FinalTag.row?.caseStatus,
      aria: d2FinalTag.row?.tagAriaLabel, title: d2FinalTag.row?.tagTitle,
      tagAnimation: d2FinalTag.row?.tagAnimation, rowAnimation: d2FinalTag.row?.rowAnimation,
      tagOpacity: d2FinalTag.row?.tagOpacity,
    }));
  await page.screenshot('v02-18-rejected-no-archive');

  // ── v0.3: SA-initiated Case request modal (seeded pending requests, host restart) ──
  const readRequestsFile = () => {
    try {
      return JSON.parse(readFileSync(join(v02Home, 'superagent', 'case-requests.json'), 'utf8')).requests ?? {};
    } catch {
      return {};
    }
  };
  const waitRequestStatus = async (requestId, expected, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      last = readRequestsFile()[requestId];
      if (last?.status === expected) return last;
      await sleep(250);
    }
    throw new Error(`request ${requestId} did not become ${expected}: ${JSON.stringify(last)}`);
  };
  const waitCaseForSession = async (sessionId, timeoutMs = 20000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const data = await readV02Cases();
      const found = Object.values(data?.cases ?? {}).find((item) => item.superagentSessionId === sessionId);
      if (found !== undefined) return found;
      await sleep(300);
    }
    throw new Error(`no Case appeared for request session ${sessionId}`);
  };
  const setCaseRequestAnnotation = async (text) => {
    const ok = await page.evaluate(`(() => {
      const el = document.querySelector('[data-sa-case-request-annotation]');
      if (!el) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await sleep(300);
    return ok;
  };
  const openSeededRequest = async (request) => {
    await selectSessionById(request.sessionId);
    await page.waitFor(`case request ${request.id}`, `document.querySelector('[data-sa-case-request="${request.id}"]') !== null`, 20000);
    await sleep(700);
    return page.evaluate(`(() => {
      const root = document.querySelector('[data-sa-case-request]');
      const overlay = document.querySelector('[data-sa-overlay]');
      const dock = document.querySelector('[data-sa-open]');
      return {
        requestId: root?.getAttribute('data-sa-case-request') ?? null,
        title: overlay?.querySelector('#sa-panel-title')?.innerText?.trim() ?? '',
        text: (root?.innerText ?? '').slice(0, 2600),
        hasApprove: root?.querySelector('[data-sa-case-request-approve]') !== null,
        hasAnnotate: root?.querySelector('[data-sa-case-request-annotate]') !== null,
        hasReject: root?.querySelector('[data-sa-case-request-reject]') !== null,
        hasAnnotation: root?.querySelector('[data-sa-case-request-annotation]') !== null,
        dockAttention: dock?.getAttribute('data-sa-attention') ?? null,
        dockRequest: dock?.getAttribute('data-sa-has-case-request') ?? null,
        panelOpen: overlay !== null,
      };
    })()`);
  };

  const reqAnnotate = notes.v02.requests.reqAnnotate;
  let requestFacts = await openSeededRequest(reqAnnotate);
  notes.v02.requestAnnotateFacts = requestFacts;
  addCheck('v03 request modal: selecting the SA session auto-opens the approval modal (no live waiter after restart)',
    requestFacts.requestId === reqAnnotate.id
      && requestFacts.panelOpen === true
      && requestFacts.title.includes('Superagent 请求发起 Case')
      && requestFacts.hasApprove && requestFacts.hasAnnotate && requestFacts.hasReject && requestFacts.hasAnnotation
      && requestFacts.dockAttention === 'true' && requestFacts.dockRequest === 'true'
      && requestFacts.text.includes('V03 申请批注：补充回滚验证')
      && requestFacts.text.includes('需要验证回滚步骤并记录证据')
      && requestFacts.text.includes('未选择已有会话'),
    JSON.stringify(requestFacts));
  await page.screenshot('v03-01-request-modal-annotate');
  await clickSelectorNow('[data-sa-case-request-annotate]');
  await sleep(400);
  const emptyAnnotation = await page.evaluate(`(() => {
    const overlay = document.querySelector('[data-sa-overlay]');
    return { text: (overlay?.innerText ?? '').slice(0, 1600), stillOpen: overlay !== null };
  })()`);
  addCheck('v03 request modal: annotate without text is rejected client-side and stays open',
    emptyAnnotation.stillOpen === true && /请填写批注/.test(emptyAnnotation.text),
    JSON.stringify(emptyAnnotation));
  await setCaseRequestAnnotation('请补充回滚步骤和验证证据');
  await clickSelectorNow('[data-sa-case-request-annotate]');
  await page.waitFor('request modal closed after annotate', `document.querySelector('[data-sa-case-request]') === null`, 15000);
  const annotatedRecord = await waitRequestStatus(reqAnnotate.id, 'annotated');
  await sleep(500);
  const annotatedCases = await readV02Cases();
  const annotatedCase = Object.values(annotatedCases?.cases ?? {}).find((item) => item.superagentSessionId === reqAnnotate.sessionId);
  addCheck('v03 request modal: annotate records feedback for SA and creates no Case',
    annotatedRecord.status === 'annotated'
      && annotatedRecord.annotation === '请补充回滚步骤和验证证据'
      && annotatedCase === undefined,
    JSON.stringify({ annotatedRecord, annotatedCase: annotatedCase?.id ?? null }));
  await page.screenshot('v03-02-request-annotated');

  const reqReject = notes.v02.requests.reqReject;
  requestFacts = await openSeededRequest(reqReject);
  notes.v02.requestRejectFacts = requestFacts;
  addCheck('v03 request modal: reject request opens with all three decisions',
    requestFacts.requestId === reqReject.id && requestFacts.panelOpen === true
      && requestFacts.hasApprove && requestFacts.hasAnnotate && requestFacts.hasReject
      && requestFacts.text.includes('V03 申请拒绝：整理发布检查清单'),
    JSON.stringify(requestFacts));
  await setCaseRequestAnnotation('这个方向暂不启动');
  await clickSelectorNow('[data-sa-case-request-reject]');
  await page.waitFor('request modal closed after reject', `document.querySelector('[data-sa-case-request]') === null`, 15000);
  const rejectedRecord = await waitRequestStatus(reqReject.id, 'rejected');
  await sleep(500);
  const rejectedCases = await readV02Cases();
  const rejectedCase = Object.values(rejectedCases?.cases ?? {}).find((item) => item.superagentSessionId === reqReject.sessionId);
  addCheck('v03 request modal: reject records the user decision and creates no Case',
    rejectedRecord.status === 'rejected'
      && rejectedRecord.annotation === '这个方向暂不启动'
      && rejectedCase === undefined,
    JSON.stringify({ rejectedRecord, rejectedCase: rejectedCase?.id ?? null }));
  await page.screenshot('v03-03-request-rejected');

  const reqApprove = notes.v02.requests.reqApprove;
  requestFacts = await openSeededRequest(reqApprove);
  notes.v02.requestApproveFacts = requestFacts;
  addCheck('v03 request modal: approve request opens with all three decisions + proposal details',
    requestFacts.requestId === reqApprove.id && requestFacts.panelOpen === true
      && requestFacts.hasApprove && requestFacts.hasAnnotate && requestFacts.hasReject
      && requestFacts.text.includes('V03 申请批准：只读盘点并列出风险')
      && requestFacts.text.includes('需要读取文件并整理风险，请批准只读委托。')
      && requestFacts.text.includes('列出相关文件与风险')
      && requestFacts.dockAttention === 'true',
    JSON.stringify(requestFacts));
  await page.screenshot('v03-04-request-modal-approve');
  await clickSelectorNow('[data-sa-case-request-approve]');
  await page.waitFor('request modal closed after approve', `document.querySelector('[data-sa-case-request]') === null`, 15000);
  const approvedRecord = await waitRequestStatus(reqApprove.id, 'approved');
  const approvedCase = await waitCaseForSession(reqApprove.sessionId, 20000);
  await sleep(700);
  const approvedCaseFresh = (await readV02Cases()).cases[approvedCase.id] ?? approvedCase;
  addCheck('v03 request modal: approve creates an active secretary Case + DSH goal from the proposal',
    approvedRecord.status === 'approved'
      && approvedRecord.caseId === approvedCase.id
      && approvedCaseFresh.status === 'active'
      && approvedCaseFresh.mode === 'secretary'
      && approvedCaseFresh.objective === 'V03 申请批准：只读盘点并列出风险'
      && approvedCaseFresh.targets?.length === 0
      && approvedCaseFresh.policy?.allowCreateSessions === true
      && approvedCaseFresh.acceptanceCriteria?.length === 2
      && approvedCaseFresh.goal !== null
      && (approvedCaseFresh.audit ?? []).some((entry) => entry.action === 'createCase')
      && (approvedCaseFresh.audit ?? []).some((entry) => entry.action === 'goal-create'),
    JSON.stringify({
      approvedRecord, caseId: approvedCase.id, status: approvedCaseFresh.status,
      objective: approvedCaseFresh.objective, targets: approvedCaseFresh.targets?.length,
      allowCreate: approvedCaseFresh.policy?.allowCreateSessions,
      goal: approvedCaseFresh.goal, audit: (approvedCaseFresh.audit ?? []).slice(-5).map((entry) => `${entry.actor}:${entry.action}`),
    }));
  await page.screenshot('v03-05-request-approved-case');
  const revokeRequested = await rpcValue('superagent/revokeCase', { caseId: approvedCaseFresh.id });
  const revokedRequestCase = await waitForV02Case(
    approvedCaseFresh.id,
    (value) => value.status === 'revoked' && value.pending === null,
    'v03 request approved case revoked',
    20000,
  );
  addCheck('v03 request modal: approved Case can be revoked normally afterward',
    revokeRequested.value?.ok === true && revokedRequestCase.status === 'revoked',
    JSON.stringify({ revoke: revokeRequested.value ?? revokeRequested.envelope, status: revokedRequestCase.status }));

  const consoleC = await v02ConsoleCheck('consoleV02C', 'v02 console (C)');
  notes.v02.consoleC = consoleC;
}

async function runV02Suite() {
  const base = options.port !== undefined ? options.port + 100 : 51620;
  notes.v02 = {
    ports: { a: base, b: base + 1 },
    targets: {},
    coordinators: {},
    workers: {},
  };
  screenshotsDir = screenshotsRoot;
  mkdirSync(screenshotsDir, { recursive: true });
  currentStage = 'v02 prepare';
  await prepareV02ProfileAndInstall();
  notes.v02.homeDir = v02Home;
  notes.v02.profileDir = v02ProfileDir;
  await runV02PhaseA(base);
  await seedV02Cases();
  await runV02PhaseB(base + 1);
  await seedV02Rev2();
  await runV02PhaseC(base + 1);
}

// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  const suite = options.suite;
  if (suite !== 'v02') {
    screenshotsDir = suite === 'legacy' ? screenshotsRoot : legacyScreenshotsDir;
    mkdirSync(screenshotsDir, { recursive: true });
    currentStage = 'prepare';
    await prepareProfileAndInstall();

    currentStage = 'host A / interactive flow';
    const port = options.port ?? (51300 + Math.floor(Math.random() * 500));
    notes.port = { a: port, b: port + 1 };
    hostRun = await startHost('hostA', port);
    notes.hostUrlA = hostRun.url;
    notes.hostLogsA = hostRun.hostLogs;
    if (!hostRun.hostLogs.serviceReady || !hostRun.hostLogs.toolsRegistered) {
      notes.hostLogsNote = 'Host does not emit [superagent] startup logs (ctx.logger unavailable); using agentPresets/list + pluginInventory/list as evidence.';
    }
    page = await launchBrowser(hostRun.url);
    await page.waitFor('app', `Boolean(window.__DSH_BOOT__ && document.body.innerText.length > 5)`, 25000);
    await sleep(3000);
    await dismissOverlays();
    await ensureSidebar();

    await verifyPluginPageAndPresets();
    await runInteractiveFlow();

    currentStage = 'stop A / seed pending cases';
    await stopAndSeed();

    currentStage = 'host B / seeded pending flow';
    await runSeededPendingFlow(port + 1);

    if (suite === 'all') {
      currentStage = 'stop legacy host B before v02 suite';
      await closePageWithConsole('consoleB');
      if (hostRun !== null) {
        stopHost(hostRun, 'hostB');
        await waitForHostExit(hostRun);
        hostRun = null;
      }
    }
  }
  if (suite !== 'legacy') {
    await runV02Suite();
  }
}

try {
  mkdirSync(resultsDir, { recursive: true });
  await main();
} catch (error) {
  fatalError = error;
  if (page !== null) {
    try { await page.screenshot('99-failure'); } catch { /* */ }
  }
  try { addWarning(`failure at stage "${currentStage}": ${error.message}`); } catch { /* */ }
} finally {
  try {
    if (page !== null) {
      const key = page.consoleKey || 'consoleB';
      notes[key] = {
        errors: page.consoleErrors,
        warnings: page.consoleWarnings.slice(0, 30),
        exceptions: page.exceptions,
        logErrors: page.logErrors,
      };
      await page.close();
      page = null;
    }
  } catch { /* */ }
  try {
    if (hostRun !== null) {
      const label = hostRun.label || (currentStage.includes('host B') ? 'hostB' : 'hostA');
      stopHost(hostRun, label);
      await waitForHostExit(hostRun);
      hostRun = null;
    }
  } catch { /* */ }
  for (const dir of edgeDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
  }
  let homeKept = false;
  let v02HomeKept = false;
  if (options.keep) {
    homeKept = options.suite !== 'v02';
    v02HomeKept = options.suite !== 'legacy';
  } else {
    if (options.suite !== 'v02') {
      try {
        rmSync(tempHome, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      } catch (error) {
        homeKept = existsSync(tempHome);
        addWarning(`could not remove temporary DSH_HOME: ${error.message}`);
      }
    }
    if (options.suite !== 'legacy') {
      try {
        rmSync(v02Home, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      } catch (error) {
        v02HomeKept = existsSync(v02Home);
        addWarning(`could not remove temporary v02 DSH_HOME: ${error.message}`);
      }
    }
  }
  const result = {
    ok: fatalError === null,
    package: `${PACKAGE_NAME}@${manifest.version}`,
    dshVersion: DSH_VERSION,
    startedAt,
    finishedAt: new Date().toISOString(),
    stage: fatalError === null ? 'complete' : currentStage,
    error: fatalError === null ? null : String(fatalError.message ?? fatalError),
    hostUrl: notes.hostUrlA ?? null,
    hostUrls: {
      a: notes.hostUrlA ?? null,
      b: notes.hostUrlB ?? null,
      v02A: notes.hostUrlV02A ?? null,
      v02B: notes.hostUrlV02B ?? null,
      v02C: notes.hostUrlV02C ?? null,
    },
    ports: notes.port,
    v02Ports: notes.v02?.ports ?? null,
    profileDir,
    homeDir: tempHome,
    homeKept,
    v02ProfileDir,
    v02HomeDir: v02Home,
    v02HomeKept,
    resultsDir,
    screenshots,
    checks,
    warnings,
    notes,
    resultFile: join(resultsDir, 'result.json'),
  };
  try {
    saveJson(join(resultsDir, 'result.json'), result);
    writeFileSync(join(resultsDir, 'checks.txt'), checks.map((item) => `${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.detail ? ` :: ${item.detail}` : ''}`).join('\n') + '\n', 'utf8');
  } catch { /* */ }
  const passed = checks.filter((item) => item.ok).length;
  process.stdout.write(`\n${result.ok ? 'E2E PASS' : 'E2E FAIL'}: ${passed}/${checks.length} checks; warnings=${warnings.length}\n`);
  if (result.ok) {
    process.stdout.write(`host: http://127.0.0.1:${notes.port?.a} (run A), http://127.0.0.1:${notes.port?.b} (run B)\n`);
    if (notes.v02?.ports) process.stdout.write(`v02 host: http://127.0.0.1:${notes.v02.ports.a} (A), http://127.0.0.1:${notes.v02.ports.b} (B/C)\n`);
    process.stdout.write(`profile: ${profileDir}\n`);
    if (notes.v02) process.stdout.write(`v02 profile: ${v02ProfileDir}\n`);
  } else {
    process.stdout.write(`stage: ${currentStage}\nerror: ${result.error}\n`);
  }
  process.stdout.write(`results: ${resultsDir}\n`);
  process.stdout.write(`screenshots: ${screenshots.length} in ${screenshotsDir}\n`);
  if (homeKept) process.stdout.write(`isolated DSH_HOME kept: ${tempHome}\n`);
  if (v02HomeKept) process.stdout.write(`isolated v02 DSH_HOME kept: ${v02Home}\n`);
  for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
  process.exit(result.ok ? 0 : 1);
}

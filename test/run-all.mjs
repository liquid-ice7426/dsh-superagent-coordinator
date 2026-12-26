/**
 * Run all offline checks for dsh-superagent-coordinator.
 *
 * Host/tools tests import `@deepseek-ai/*` from the DSH runtime. Point this
 * runner at a DSH `node_modules` directory (the directory containing
 * `@deepseek-ai/cordis`):
 *
 *   node test/run-all.mjs "/path/to/dsh/node_modules"
 *   DSH_RUNTIME_NODE_MODULES="/path/to/dsh/node_modules" node test/run-all.mjs
 *
 * Alternatively, link/junction `./node_modules` to that directory yourself
 * (`node_modules/` is gitignored). If `./node_modules` is absent this script
 * creates a junction/symlink to the provided runtime.
 *
 * Pure checks that need no DSH runtime:
 *   node --test test/util.test.mjs
 *   node test/client.smoke.mjs
 */
import { existsSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');
const explicit = process.argv[2] ?? process.env.DSH_RUNTIME_NODE_MODULES ?? undefined;
const candidates = [
  explicit,
  join(projectRoot, 'node_modules', '@deepseek-ai', 'cordis'),
].filter(Boolean);

let runtime;
for (const candidate of candidates) {
  if (candidate === explicit && existsSync(join(candidate, '@deepseek-ai', 'cordis'))) {
    runtime = resolve(candidate);
    break;
  }
  if (existsSync(join(candidate, 'package.json')) || existsSync(join(candidate, 'lib'))) {
    runtime = resolve(candidate, '..', '..');
    break;
  }
}
if (runtime === undefined) {
  console.error('DSH runtime node_modules not found.');
  console.error('Pass the directory containing @deepseek-ai/cordis as argv[2] or DSH_RUNTIME_NODE_MODULES.');
  console.error('  node test/run-all.mjs "<path-to-dsh>/node_modules"');
  process.exit(2);
}

const shim = join(projectRoot, 'node_modules');
try {
  const current = statSync(shim);
  if (current.isDirectory()) {
    const entries = readdirSync(shim);
    if (!entries.includes('@deepseek-ai')) {
      console.error(`node_modules exists without @deepseek-ai; remove it or relink it to ${runtime}`);
      process.exit(2);
    }
  }
} catch {
  symlinkSync(runtime, shim, 'junction');
  console.log(`linked ${shim} -> ${runtime}`);
}

const suites = [
  ['util', ['--test', join(here, 'util.test.mjs')]],
  ['report', ['--test', join(here, 'report-tools.test.mjs')]],
  ['host', [join(here, 'host.integration.mjs')]],
];
if (existsSync(join(here, 'client.smoke.mjs'))) suites.push(['client', [join(here, 'client.smoke.mjs')]]);

let failed = 0;
for (const [name, args] of suites) {
  process.stdout.write(`\n=== ${name} ===\n`);
  const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: projectRoot });
  if (result.status !== 0) {
    failed += 1;
    console.error(`suite ${name} failed (exit ${result.status})`);
  }
}
if (failed > 0) process.exit(1);
console.log('\nall offline suites passed');

#!/usr/bin/env node
/**
 * Install dsh-superagent-coordinator into a DSH profile without the GUI.
 *
 * DSH resolves `@deepseek-ai/*` imports for a Host plugin only when the package
 * lives in the profile's own `node_modules`. This script therefore:
 *
 *   1. expands `package.json#files` (as npm pack would) and copies the package
 *      into `<profile>/node_modules/dsh-superagent-coordinator`;
 *   2. backs up the profile manifest and patch before changing anything;
 *   3. records a `file:` dependency pointing at the copied profile-local package
 *      (never a `link:` back to this checkout) and appends the bundle layer in
 *      `<profile>/package.json` (`dsh.profile.bundles`), without touching other
 *      plugins, dependencies, or the profile patch layer.
 *
 * Use `--profile <dir>` for an isolated profile. Without it the desktop profile
 * under `$DSH_HOME/profiles/desktop` (or `~/.dsh/profiles/desktop`) is targeted,
 * matching the sibling `dsh-session-toolkit` installer. The E2E runner always
 * passes an explicit isolated profile.
 *
 *   node tools/install-profile.mjs --profile <dir> [--dry-run] [--strict] [--json]
 *
 * Notes:
 * - `--strict` refuses to install when a required runtime/display file is
 *   missing (lib/index.js, lib/tools.js, lib/client.js, lib/report-tools.js, cordis.patch.yml,
 *   icon.svg, locale/{en,zh}.json). The E2E runner uses it.
 * - This is the controlled path for isolated tests. DSH's own equivalent is
 *   `dsh plugin --profile <name> add <path>` or plugin_manager.install_bundle;
 *   those run pnpm in the profile and require the profile name, not a directory.
 * - No file outside the chosen profile and this package's own files is changed.
 */
import fs from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestFile = join(projectRoot, 'package.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const packageName = manifest.name;
const args = process.argv.slice(2);

function usage(exitCode = 0) {
  const text = `Usage: node tools/install-profile.mjs [--profile <dir>] [--dry-run] [--strict] [--json]

Installs ${packageName}@${manifest.version} into a DSH profile.

Options:
  --profile <dir>  Profile directory (default: $DSH_HOME/profiles/desktop or ~/.dsh/profiles/desktop)
  --dry-run        Report what would change; write nothing
  --strict         Fail if required runtime/display files are missing
  --json           Print one machine-readable JSON result to stdout
  -h, --help       Show this help
`;
  if (exitCode === 0) process.stdout.write(text);
  else process.stderr.write(text);
  process.exit(exitCode);
}

function fail(code, message, extra = {}) {
  if (args.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: code, message, ...extra }, null, 2)}\n`);
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exit(2);
}

const options = { profile: undefined, dryRun: false, strict: false, json: false };
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--help' || arg === '-h') usage(0);
  if (arg === '--dry-run') { options.dryRun = true; continue; }
  if (arg === '--strict') { options.strict = true; continue; }
  if (arg === '--json') { options.json = true; continue; }
  if (arg === '--profile') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) fail('MISSING_PROFILE', '--profile needs a directory');
    options.profile = value;
    index += 1;
    continue;
  }
  fail('UNKNOWN_ARG', `unknown argument: ${arg}`);
}

const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
  ? resolve(process.env.DSH_HOME)
  : join(homedir(), '.dsh');
const profileDir = options.profile === undefined
  ? join(dshHome, 'profiles', 'desktop')
  : resolve(options.profile);
const profileManifestFile = join(profileDir, 'package.json');
const profilePatchFile = join(profileDir, 'cordis.patch.yml');
const nodeModulesDir = join(profileDir, 'node_modules');
const targetDir = join(nodeModulesDir, ...packageName.split('/'));

if (!fs.existsSync(profileManifestFile)) {
  fail('PROFILE_NOT_FOUND', `profile package.json not found: ${profileManifestFile}`);
}

let profileManifest;
try {
  profileManifest = JSON.parse(fs.readFileSync(profileManifestFile, 'utf8'));
} catch (error) {
  fail('PROFILE_MANIFEST_INVALID', `cannot parse ${profileManifestFile}: ${error.message}`);
}
if (profileManifest.dsh?.profile === undefined) {
  fail('NOT_A_DSH_PROFILE', `profile has no dsh.profile section: ${profileManifestFile}`);
}

const runtimeRequired = [
  'package.json',
  'cordis.patch.yml',
  'lib/index.js',
  'lib/session-io.js',
  'lib/store.js',
  'lib/report-tools.js',
  'lib/tools.js',
  'lib/client.js',
  'icon.svg',
  'locale/en.json',
  'locale/zh.json',
];
const optionalFiles = ['README.md', 'INSTALL.md', 'LICENSE'];

/**
 * Expand `package.json#files` to package-relative POSIX paths, the way npm pack
 * reads it. Plain entries are files or directories; `dir/*.ext` expands to
 * matching files. `package.json` is always included.
 */
function packagedFiles(pkg) {
  const found = new Set(['package.json']);
  const missingEntries = [];
  const warnings = [];
  for (const entry of Array.isArray(pkg.files) ? pkg.files : []) {
    const pattern = String(entry).trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (pattern === '') continue;
    if (!pattern.includes('*')) {
      if (fs.existsSync(join(projectRoot, ...pattern.split('/')))) found.add(pattern);
      else if (optionalFiles.includes(pattern)) warnings.push(`optional file not present: ${pattern}`);
      else missingEntries.push(pattern);
      continue;
    }
    const slash = pattern.lastIndexOf('/');
    const directory = slash < 0 ? '' : pattern.slice(0, slash);
    const mask = slash < 0 ? pattern : pattern.slice(slash + 1);
    const absolute = directory === '' ? projectRoot : join(projectRoot, ...directory.split('/'));
    if (!fs.existsSync(absolute)) {
      missingEntries.push(pattern);
      continue;
    }
    const matcher = new RegExp(`^${mask.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
    for (const child of fs.readdirSync(absolute, { withFileTypes: true })) {
      if (!child.isFile() || !matcher.test(child.name)) continue;
      found.add(directory === '' ? child.name : `${directory}/${child.name}`);
    }
  }
  return { files: [...found], missingEntries, warnings };
}

const { files, missingEntries, warnings: expansionWarnings } = packagedFiles(manifest);
const warnings = [
  ...expansionWarnings,
  ...missingEntries.map((entry) => `package.json#files entry not found: ${entry}`),
];
/**
 * True when `relativePath` is covered by a packaged entry: either the exact
 * file is listed, or one of its parent directories (e.g. `lib`) is listed and
 * copied recursively.
 */
function isPackaged(relativePath) {
  return files.some((entry) => entry === relativePath || relativePath.startsWith(`${entry}/`));
}
const missingRuntime = runtimeRequired.filter(
  (entry) => !fs.existsSync(join(projectRoot, ...entry.split('/'))) || !isPackaged(entry),
);
if (options.strict && missingRuntime.length > 0) {
  fail('RUNTIME_FILES_MISSING', `required files missing: ${missingRuntime.join(', ')}`, {
    missingRequired: missingRuntime,
    projectRoot,
  });
}

// Point the dependency at the profile-local copy, not at this checkout: the
// profile then owns exactly the files it loads, and later `pnpm install` does
// not replace them with a link back to the source tree.
const fileSpec = `file:${targetDir.split(sep).join('/')}`;
const bundlesBefore = Array.isArray(profileManifest.dsh?.profile?.bundles)
  ? [...profileManifest.dsh.profile.bundles]
  : [];
const bundles = [...bundlesBefore];
// Deduplicate only our own bundle, preserving the first occurrence and all other order.
let seenOwn = false;
for (let index = bundles.length - 1; index >= 0; index -= 1) {
  if (bundles[index] === packageName) {
    if (seenOwn) bundles.splice(index, 1);
    else seenOwn = true;
  }
}
const dependencyBefore = profileManifest.dependencies?.[packageName];
const needDependency = dependencyBefore !== fileSpec;
const needBundle = !bundles.includes(packageName);
if (needBundle) bundles.push(packageName);
const manifestChanged = needDependency || needBundle || bundles.length !== bundlesBefore.length;

const nextManifest = {
  ...profileManifest,
  dependencies: {
    ...(profileManifest.dependencies ?? {}),
    ...(needDependency ? { [packageName]: fileSpec } : {}),
  },
  dsh: {
    ...(profileManifest.dsh ?? {}),
    profile: {
      ...(profileManifest.dsh?.profile ?? {}),
      bundles,
    },
  },
};

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
function uniqueBackupPath(file) {
  let candidate = `${file}.bak-superagent-${stamp}`;
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = `${file}.bak-superagent-${stamp}-${counter}`;
    counter += 1;
  }
  return candidate;
}

const result = {
  ok: true,
  package: `${packageName}@${manifest.version}`,
  packageName,
  version: manifest.version,
  profileDir,
  installedDir: targetDir,
  fileSpec,
  dryRun: options.dryRun,
  strict: options.strict,
  files: files.length,
  copied: [],
  backups: [],
  changed: {
    dependency: needDependency,
    bundle: needBundle,
    manifest: manifestChanged,
    installedCopy: true,
  },
  dependencyBefore: dependencyBefore ?? null,
  dependencyAfter: fileSpec,
  bundlesBefore,
  bundlesAfter: bundles,
  missingRuntime,
  warnings,
};

if (options.strict && missingRuntime.length === 0 && warnings.length > 0) {
  // Optional/README warnings are fine; keep them in the result.
}

if (options.dryRun) {
  result.copied = files;
  result.installedDir = targetDir;
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    process.stdout.write(`dry-run: would install ${result.package} into ${targetDir}\n`);
    process.stdout.write(`profile: ${profileDir}\n`);
    process.stdout.write(`files: ${files.length}\n`);
    process.stdout.write(`dependency: ${needDependency ? `${dependencyBefore ?? '(none)'} -> ${fileSpec}` : 'unchanged'}\n`);
    process.stdout.write(`bundle: ${needBundle ? 'append' : 'unchanged'}\n`);
    for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
  }
  process.exit(0);
}

function backupFile(file) {
  if (!fs.existsSync(file)) return undefined;
  const target = uniqueBackupPath(file);
  fs.copyFileSync(file, target);
  result.backups.push(target);
  return target;
}

// Back up the profile manifest/patch before any write. The patch is not edited
// here, but keeping a copy makes an interrupted/manual recovery straightforward.
backupFile(profileManifestFile);
backupFile(profilePatchFile);

// Build the installed copy in a staging directory first, then swap it in.
fs.mkdirSync(nodeModulesDir, { recursive: true });
const stagingDir = join(nodeModulesDir, `.${packageName.replace(/[\\/]/g, '__')}.staging-${stamp}-${process.pid}`);
fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(stagingDir, { recursive: true });

try {
  for (const relativePath of files) {
    const source = join(projectRoot, ...relativePath.split('/'));
    const destination = join(stagingDir, ...relativePath.split('/'));
    fs.mkdirSync(dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true });
    result.copied.push(relativePath);
  }
  const stillMissing = runtimeRequired.filter((entry) => !fs.existsSync(join(stagingDir, ...entry.split('/'))));
  // Non-strict installs are allowed while the bundle is under construction
  // (for example before lib/client.js lands); --strict is the E2E gate.
  if (options.strict && stillMissing.length > 0) {
    throw new Error(`staged copy is missing required files: ${stillMissing.join(', ')}`);
  }
} catch (error) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fail('COPY_FAILED', error.message, { profileDir, backups: result.backups });
}

try {
  fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  fs.renameSync(stagingDir, targetDir);
} catch (error) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fail('INSTALL_COPY_FAILED', error.message, { profileDir, backups: result.backups });
}

if (manifestChanged) {
  try {
    fs.writeFileSync(profileManifestFile, `${JSON.stringify(nextManifest, undefined, 2)}\n`, 'utf8');
  } catch (error) {
    fail('MANIFEST_WRITE_FAILED', error.message, {
      profileDir,
      installedDir: targetDir,
      backups: result.backups,
      hint: 'the package copy is in place; restore package.json from a backup if needed',
    });
  }
}

result.ok = true;
result.backups = result.backups;

if (options.json) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  process.stdout.write(`installed ${result.package}\n`);
  process.stdout.write(`profile: ${profileDir}\n`);
  process.stdout.write(`package: ${targetDir} (${result.copied.length} entries)\n`);
  for (const backup of result.backups) process.stdout.write(`backup: ${backup}\n`);
  if (needDependency) process.stdout.write(`dependency: ${dependencyBefore ?? '(none)'} -> ${fileSpec}\n`);
  else process.stdout.write('dependency: unchanged\n');
  process.stdout.write(`bundle: ${needBundle ? 'appended' : 'unchanged'}\n`);
  for (const warning of warnings) process.stdout.write(`warning: ${warning}\n`);
  process.stdout.write('\nRestart the Host completely to load the bundle. Revert with: node tools/revert-profile.mjs --profile <dir>\n');
}

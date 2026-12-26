#!/usr/bin/env node
/**
 * Revert the profile install performed by `tools/install-profile.mjs`.
 *
 * Removes this package's dependency, bundle layer entry, and copied package
 * directory. Other dependencies, bundles, and the profile patch layer are left
 * untouched. Timestamped backups made by the installer are retained.
 *
 *   node tools/revert-profile.mjs [--profile <dir>] [--dry-run] [--json]
 *   node tools/revert-profile.mjs --profile <dir> --restore-backup <package.json.bak-superagent-...>
 *
 * `--restore-backup` copies an explicit pre-install manifest backup over the
 * current profile manifest and removes the installed copy; use it when a
 * manual restore is preferred over editing only our entries.
 */
import fs from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const projectRoot = resolve(join(import.meta.dirname, '..'));
const projectManifest = JSON.parse(fs.readFileSync(join(projectRoot, 'package.json'), 'utf8'));
const packageName = projectManifest.name;
const args = process.argv.slice(2);

function usage(exitCode = 0) {
  const text = `Usage: node tools/revert-profile.mjs [--profile <dir>] [--dry-run] [--json] [--restore-backup <file>]

Reverts ${packageName} from a DSH profile.

Options:
  --profile <dir>       Profile directory (default: $DSH_HOME/profiles/desktop or ~/.dsh/profiles/desktop)
  --restore-backup <f>  Copy this pre-install package.json backup over the profile manifest
  --dry-run             Report what would change; write nothing
  --json                Print one machine-readable JSON result to stdout
  -h, --help            Show this help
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

const options = { profile: undefined, dryRun: false, json: false, restoreBackup: undefined };
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === '--help' || arg === '-h') usage(0);
  if (arg === '--dry-run') { options.dryRun = true; continue; }
  if (arg === '--json') { options.json = true; continue; }
  if (arg === '--profile') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) fail('MISSING_PROFILE', '--profile needs a directory');
    options.profile = value;
    index += 1;
    continue;
  }
  if (arg === '--restore-backup') {
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--')) fail('MISSING_BACKUP', '--restore-backup needs a file');
    options.restoreBackup = resolve(value);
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

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
const backups = fs.existsSync(profileDir)
  ? fs.readdirSync(profileDir)
    .filter((name) => name.startsWith('package.json.bak-superagent-'))
    .sort()
    .map((name) => join(profileDir, name))
  : [];

const result = {
  ok: true,
  packageName,
  profileDir,
  installedDir: targetDir,
  dryRun: options.dryRun,
  changed: { manifest: false, installedCopy: false },
  backups,
  restoreBackup: options.restoreBackup ?? null,
  removed: {},
};

if (options.restoreBackup !== undefined) {
  if (!fs.existsSync(options.restoreBackup)) fail('BACKUP_NOT_FOUND', `backup not found: ${options.restoreBackup}`);
  let restored;
  try {
    restored = JSON.parse(fs.readFileSync(options.restoreBackup, 'utf8'));
  } catch (error) {
    fail('BACKUP_INVALID', `backup is not valid JSON: ${options.restoreBackup}: ${error.message}`);
  }
  if (restored === null || typeof restored !== 'object' || restored.dsh?.profile === undefined) {
    fail('BACKUP_INVALID', `backup is not a DSH profile manifest: ${options.restoreBackup}`);
  }
  result.changed.manifest = true;
  if (!options.dryRun) {
    const currentBackup = `${profileManifestFile}.bak-superagent-revert-${stamp}`;
    let candidate = currentBackup;
    let counter = 2;
    while (fs.existsSync(candidate)) {
      candidate = `${currentBackup}-${counter}`;
      counter += 1;
    }
    fs.copyFileSync(profileManifestFile, candidate);
    result.backups.push(candidate);
    fs.copyFileSync(options.restoreBackup, profileManifestFile);
  }
} else {
  const next = {
    ...profileManifest,
    dependencies: { ...(profileManifest.dependencies ?? {}) },
    dsh: {
      ...(profileManifest.dsh ?? {}),
      profile: {
        ...(profileManifest.dsh?.profile ?? {}),
        bundles: Array.isArray(profileManifest.dsh?.profile?.bundles)
          ? profileManifest.dsh.profile.bundles.filter((name) => name !== packageName)
          : [],
      },
    },
  };
  if (profileManifest.dependencies?.[packageName] !== undefined) {
    delete next.dependencies[packageName];
    result.removed.dependency = profileManifest.dependencies[packageName];
    result.changed.manifest = true;
  }
  if (
    Array.isArray(profileManifest.dsh?.profile?.bundles)
    && profileManifest.dsh.profile.bundles.includes(packageName)
  ) {
    result.removed.bundle = packageName;
    result.changed.manifest = true;
  }
  if (result.changed.manifest && !options.dryRun) {
    const backup = `${profileManifestFile}.bak-superagent-revert-${stamp}`;
    let candidate = backup;
    let counter = 2;
    while (fs.existsSync(candidate)) {
      candidate = `${backup}-${counter}`;
      counter += 1;
    }
    fs.copyFileSync(profileManifestFile, candidate);
    result.backups.push(candidate);
    fs.writeFileSync(profileManifestFile, `${JSON.stringify(next, undefined, 2)}\n`, 'utf8');
  }
}

if (fs.existsSync(targetDir)) {
  result.changed.installedCopy = true;
  if (!options.dryRun) {
    fs.rmSync(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

result.ok = true;
result.backups = [...new Set(result.backups)];

if (options.json) {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} else {
  if (options.dryRun) process.stdout.write('dry-run: ');
  process.stdout.write(
    result.changed.manifest || result.changed.installedCopy
      ? `reverted ${packageName} from ${profileDir}\n`
      : `${packageName} was not installed in ${profileDir}; nothing to do\n`,
  );
  if (result.removed.dependency !== undefined) process.stdout.write(`dependency removed: ${result.removed.dependency}\n`);
  if (result.removed.bundle !== undefined) process.stdout.write('bundle layer removed\n');
  if (result.changed.installedCopy) process.stdout.write(`package directory removed: ${targetDir}\n`);
  if (result.restoreBackup !== null) process.stdout.write(`manifest restored from: ${result.restoreBackup}\n`);
  if (result.backups.length > 0) process.stdout.write(`backups kept:\n${result.backups.map((file) => `  ${file}`).join('\n')}\n`);
  process.stdout.write('Restart the Host completely to unload the bundle.\n');
}

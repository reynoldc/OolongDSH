#!/usr/bin/env node
// Stage D: offline, disable-only migration. Never connects, boots, spawns, installs,
// creates a Workspace/binding, or restarts Desktop. Run with bundled Electron in
// ELECTRON_RUN_AS_NODE=1 mode so the installed runtime's YAML parser is available.
// CLI: --profile <absolute directory> --legacy-command <E-project BAT>
//      --legacy-cwd <E-project root> [--runtime <installed runtime directory>]
// Default: read-only dry-run. --prepare --backup <new absolute directory> creates
// a private snapshot. --apply --backup <directory> --expected-before <sha256>
// commits only the disabled scalar. --recover uses the same explicit arguments.
// Active desktop additionally requires --allow-active-profile for ANY write.
// Owner RPC `workspaceMcpSettings.save` supplies bindings separately; deletion RPC
// is `removeBinding`, not the reserved Cordis lifecycle name `remove`.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {createHash, randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const PROFILE_FILES = Object.freeze([
  'package.json', 'cordis.patch.yml', 'cordis.yml', 'pnpm-lock.yaml',
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock',
  '.pnpm-workspace-state-v1.json', '.pnpm-workspace-state.json',
  'node_modules/.modules.yaml', 'node_modules/.pnpm-workspace-state-v1.json',
  'node_modules/.pnpm-workspace-state.json', 'node_modules/.pnpm/lock.yaml',
  'workspace-mcp.settings.json',
]);
const PATCH = 'cordis.patch.yml';
const ID = 'mcp-ph-editor-portal';
const NAME = '@deepseek-ai/dsh-mcp-client';
const MAX_PATCH = 1024 * 1024, MAX_FILE = 16 * 1024 * 1024, MAX_TOTAL = 64 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const reject = code => { throw Object.assign(new Error(`Workspace MCP migration rejected (${code}).`), {code}); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
const same = (a, b) => key(path.resolve(a)) === key(path.resolve(b));

export function loadBundledYaml(runtime) {
  const directory = runtime ?? path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources', 'app.asar', 'dsh');
  if (!path.isAbsolute(directory)) reject('RUNTIME_REQUIRED');
  try {
    // No install, PATH fallback or repository-provided code. Only the runtime's
    // existing dependency is loaded; !!js is never registered or evaluated.
    const require = createRequire(path.join(directory, 'node_modules/@deepseek-ai/dsh/package.json'));
    const yaml = require('yaml');
    if (typeof yaml.parseDocument !== 'function' || typeof yaml.isMap !== 'function') reject('YAML_UNAVAILABLE');
    return yaml;
  } catch { reject('YAML_UNAVAILABLE'); }
}

function absolute(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) reject('ABSOLUTE_PATH_REQUIRED');
  return path.resolve(value);
}
function noLinks(value, missing = false) {
  let current = absolute(value);
  for (;;) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) reject('LINK_PATH');
    } catch (error) { if (!(missing && error.code === 'ENOENT')) throw error; }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}
function activeDirectories(options) {
  const active = [path.join(os.homedir(), '.dsh/profiles/desktop')];
  if (process.env.DSH_HOME) active.push(path.join(process.env.DSH_HOME, 'profiles/desktop'));
  if (options.activeProfileDir) active.push(absolute(options.activeProfileDir));
  return active;
}
function profile(options, writing = false) {
  const directory = absolute(options.profileDir);
  noLinks(directory);
  if (!fs.statSync(directory).isDirectory()) reject('PROFILE_REQUIRED');
  const real = fs.realpathSync.native(directory);
  const isActive = activeDirectories(options).some(item => same(item, directory) || same(item, real));
  if (writing && isActive && options.allowActiveProfile !== true) reject('ACTIVE_PROFILE_OPT_IN_REQUIRED');
  return {directory: real, isActive};
}
function readBytes(file, limit, optional = false) {
  noLinks(file, optional);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) reject('FILE_LIMIT_OR_TYPE');
    const bytes = fs.readFileSync(fd);
    if (bytes.length > limit || bytes.length !== stat.size) reject('FILE_DRIFT');
    return {bytes, hash: sha(bytes), mode: stat.mode & 0o777, size: bytes.length};
  } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined;
    throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function text(bytes) {
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
  catch { reject('INVALID_UTF8'); }
}
function capture(directory) {
  let total = 0;
  return PROFILE_FILES.map(relative => {
    const entry = readBytes(path.join(directory, relative), relative === PATCH ? MAX_PATCH : MAX_FILE, relative !== PATCH);
    total += entry?.size ?? 0;
    if (total > MAX_TOTAL) reject('SNAPSHOT_LIMIT');
    return {relative, existed: !!entry, ...entry};
  });
}
function legacy(options) {
  const command = options.legacyCommand, cwd = options.legacyCwd;
  // Exact user confirmation, not a scan or guessed D/E binding. The one supported
  // legacy launch shape is the original E-project local stable BAT with args:[].
  const win = value => typeof value === 'string' && path.win32.isAbsolute(value) && !/[\x00-\x1f\x7f]/.test(value);
  if (!win(command) || !win(cwd) || !/^E:[\\/]/i.test(cwd)) reject('LEGACY_CONFIRMATION_REQUIRED');
  const expected = path.win32.join(cwd, 'Plugins/PHEditorPortal/Tools/StartPHEditorPortalMCP.bat');
  const normalize = value => path.win32.normalize(value).toLowerCase();
  if (normalize(command) !== normalize(expected)) reject('LEGACY_CONFIRMATION_REQUIRED');
  return {command, cwd};
}

function buildPlan(bytes, confirmation, yaml) {
  const source = text(bytes);
  let doc;
  try {
    doc = yaml.parseDocument(source, {keepSourceTokens: true, prettyErrors: false, uniqueKeys: true, schema: 'core'});
  } catch { reject('MALFORMED_YAML'); }
  if (doc.errors.length || !yaml.isSeq(doc.contents)) reject('MALFORMED_YAML');
  let visited = 0;
  function walk(node, depth = 0) {
    if (!node) return;
    if (++visited > 20000 || depth > 64 || yaml.isAlias(node)) reject('YAML_LIMIT_OR_ALIAS');
    if (node.anchor) reject('YAML_ANCHOR');
    if (yaml.isMap(node)) for (const pair of node.items) { walk(pair.key, depth + 1); walk(pair.value, depth + 1); }
    if (yaml.isSeq(node)) for (const item of node.items) walk(item, depth + 1);
  }
  walk(doc.contents);
  const pair = (map, name) => map.items.find(item => yaml.isScalar(item.key) && !item.key.tag && item.key.value === name);
  const value = (map, name) => pair(map, name)?.value;
  const scalar = node => yaml.isScalar(node) && !node.tag ? node.value : undefined;
  const rows = [];
  for (const item of doc.contents.items) {
    if (!yaml.isMap(item)) reject('MALFORMED_PATCH');
    rows.push(item);
    const inserted = value(item, 'insert');
    if (inserted !== undefined) {
      if (!yaml.isSeq(inserted)) reject('MALFORMED_PATCH');
      for (const row of inserted.items) { if (!yaml.isMap(row)) reject('MALFORMED_PATCH'); rows.push(row); }
    }
  }
  const matches = rows.filter(row => yaml.isScalar(value(row, 'id')) && value(row, 'id').value === ID);
  if (matches.length !== 1) reject(matches.length ? 'DUPLICATE_LEGACY_ID' : 'LEGACY_UNMATCHED');
  const row = matches[0], config = value(row, 'config');
  if (scalar(value(row, 'id')) !== ID || scalar(value(row, 'name')) !== NAME || !yaml.isMap(config) ||
      scalar(value(config, 'serverName')) !== 'PHEditorPortal' || scalar(value(config, 'transport')) !== 'stdio' ||
      scalar(value(config, 'command')) !== confirmation.command || scalar(value(config, 'cwd')) !== confirmation.cwd ||
      !yaml.isSeq(value(config, 'args')) || value(config, 'args').items.length !== 0) reject('LEGACY_UNMATCHED');
  const disabled = value(row, 'disabled');
  if (disabled !== undefined && ![true, false].includes(scalar(disabled))) reject('AMBIGUOUS_DISABLED');
  if (scalar(disabled) === true) return {beforeHash: sha(bytes), afterHash: sha(bytes), after: bytes, alreadyDisabled: true};
  let start, end, replacement;
  if (disabled !== undefined) {
    [start, end] = disabled.range;
    replacement = 'true';
  } else {
    // Only block maps are supported for insertion. Preserve every existing byte,
    // comment, expression, unknown field and line ending; do not YAML.stringify.
    if (row.flow || !row.range) reject('UNSUPPORTED_ROW_LAYOUT');
    const idKey = pair(row, 'id').key;
    const idStart = idKey.range?.[0];
    if (!Number.isInteger(idStart)) reject('UNSUPPORTED_ROW_LAYOUT');
    const line = source.lastIndexOf('\n', idStart - 1) + 1;
    const prefix = source.slice(line, idStart);
    if (!/^ *-? *$/.test(prefix)) reject('UNSUPPORTED_ROW_LAYOUT');
    const indentation = ' '.repeat(prefix.length);
    // Insert before config at its own physical line, never after the row range
    // (which may include comments belonging to another plugin).
    const configKey = pair(row, 'config').key;
    const configStart = configKey.range?.[0];
    start = source.lastIndexOf('\n', configStart - 1) + 1;
    if (source.slice(start, configStart) !== indentation) reject('UNSUPPORTED_ROW_LAYOUT');
    end = start;
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    replacement = indentation + 'disabled: true' + eol;
  }
  if (![start, end].every(Number.isSafeInteger) || start < 0 || end < start || end > source.length) reject('UNSUPPORTED_ROW_LAYOUT');
  const afterText = source.slice(0, start) + replacement + source.slice(end);
  // TextDecoder removes the BOM; reattach it to preserve the original file bytes.
  const bom = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0);
  const after = Buffer.concat([bom, Buffer.from(afterText, 'utf8')]);
  return {beforeHash: sha(bytes), afterHash: sha(after), after, alreadyDisabled: false};
}
function status(mode, inspected) {
  return {mode, migration: 'disable-only', legacy: mode === 'applied' || inspected.plan.alreadyDisabled ? 'already-disabled' : 'exact-match',
    activeProfile: inspected.isActive, binding: 'not-created-use-owner-rpc', environment: 'redacted',
    otherProfileFiles: 'preserved', connection: 'not-attempted'};
}
function inspect(options, writing = false) {
  const context = profile(options, writing);
  const confirmation = legacy(options);
  const snapshots = capture(context.directory);
  const plan = buildPlan(snapshots.find(item => item.relative === PATCH).bytes, confirmation, options.yaml ?? loadBundledYaml(options.runtime));
  return {...context, confirmation, snapshots, plan};
}
export function dryRun(options) { return status('dry-run', inspect(options)); }

function writePrivate(file, bytes, mode = 0o600) {
  const fd = fs.openSync(file, 'wx', mode);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function lock(directory, operation) {
  const file = path.join(directory, '.workspace-mcp-migration.lock');
  let owned;
  try {
    writePrivate(file, JSON.stringify({version: 1, pid: process.pid}) + '\n');
    owned = fs.lstatSync(file);
  } catch (error) { if (error.code === 'EEXIST') reject('MIGRATION_LOCKED'); throw error; }
  try { return operation(); }
  finally {
    // Never delete a replaced/non-owned lock. A crash leaves a fail-closed lock
    // for manual inspection, not an automatic stale-lock takeover.
    const current = fs.lstatSync(file);
    if (current.dev === owned.dev && current.ino === owned.ino) fs.unlinkSync(file);
  }
}
function guard(directory, entries, patchHash) {
  // Read the changed patch LAST so large unrelated lock files do not widen the
  // patch's final hash-check-to-rename interval. Mode-only user changes matter.
  const ordered = [...entries.filter(entry => entry.relative !== PATCH), entries.find(entry => entry.relative === PATCH)];
  for (const entry of ordered) {
    const current = readBytes(path.join(directory, entry.relative), entry.relative === PATCH ? MAX_PATCH : MAX_FILE, true);
    const expected = entry.relative === PATCH ? patchHash : entry.hash;
    if (!!current !== entry.existed || current && (current.hash !== expected || current.mode !== entry.mode)) reject('PROFILE_HASH_DRIFT');
  }
}
function backupPath(options, directory, writing = false) {
  const destination = absolute(options.backupDir);
  noLinks(destination, true);
  if (writing && options.allowActiveProfile !== true && activeDirectories(options).some(active => {
    const relative = path.relative(active, destination);
    return relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  })) reject('ACTIVE_PROFILE_OPT_IN_REQUIRED');
  if (same(destination, directory) || PROFILE_FILES.some(relative => same(destination, path.join(directory, relative)))) reject('BACKUP_PATH');
  if (!fs.statSync(path.dirname(destination)).isDirectory()) reject('BACKUP_PARENT_REQUIRED');
  return destination;
}
export function prepare(options) {
  if (options.prepare !== true) reject('PREPARE_OPT_IN_REQUIRED');
  const context = profile(options, true);
  return lock(context.directory, () => {
    const inspected = inspect(options, true);
    if (inspected.plan.alreadyDisabled) reject('ALREADY_DISABLED');
    const destination = backupPath(options, inspected.directory, true);
    if (fs.existsSync(destination)) reject('BACKUP_EXISTS');
    const staging = destination + '.' + randomUUID() + '.tmp';
    fs.mkdirSync(staging, {mode: 0o700});
    let published = false;
    try {
      fs.mkdirSync(path.join(staging, 'files'), {mode: 0o700});
      for (const entry of inspected.snapshots) if (entry.existed) {
        const file = path.join(staging, 'files', entry.relative);
        fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
        writePrivate(file, entry.bytes);
      }
      writePrivate(path.join(staging, 'prepared.patch.yml'), inspected.plan.after);
      const manifest = {version: 1, kind: 'workspace-mcp-disable-only', profileDir: inspected.directory,
        legacy: inspected.confirmation, beforeHash: inspected.plan.beforeHash, afterHash: inspected.plan.afterHash,
        entries: inspected.snapshots.map(({bytes, ...entry}) => entry)};
      writePrivate(path.join(staging, 'snapshot.json'), JSON.stringify(manifest, null, 2) + '\n');
      guard(inspected.directory, inspected.snapshots, inspected.plan.beforeHash);
      if (fs.existsSync(destination)) reject('BACKUP_EXISTS');
      fs.renameSync(staging, destination); published = true;
      return {...status('prepared', inspected), backupCreated: true, profileChanged: false};
    } finally {
      if (!published && path.dirname(staging) === path.dirname(destination) && staging.startsWith(destination + '.')) fs.rmSync(staging, {recursive: true, force: true});
    }
  });
}

function readBackup(options, context) {
  const directory = backupPath(options, context.directory);
  noLinks(directory);
  let manifest;
  try { manifest = JSON.parse(text(readBytes(path.join(directory, 'snapshot.json'), MAX_PATCH).bytes)); }
  catch { reject('INVALID_BACKUP'); }
  if (!plain(manifest) || manifest.version !== 1 || manifest.kind !== 'workspace-mcp-disable-only' ||
      typeof manifest.profileDir !== 'string' || !same(manifest.profileDir, context.directory) ||
      !HASH.test(manifest.beforeHash) || !HASH.test(manifest.afterHash) || manifest.beforeHash === manifest.afterHash ||
      !Array.isArray(manifest.entries) || manifest.entries.length !== PROFILE_FILES.length ||
      !plain(manifest.legacy) || manifest.legacy.command !== options.legacyCommand || manifest.legacy.cwd !== options.legacyCwd ||
      options.expectedBefore !== manifest.beforeHash) reject('BACKUP_GUARD_REQUIRED');
  let total = 0;
  for (const [index, entry] of manifest.entries.entries()) {
    if (!plain(entry) || entry.relative !== PROFILE_FILES[index] || typeof entry.existed !== 'boolean' ||
        entry.existed && (!HASH.test(entry.hash) || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
          !Number.isSafeInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o777) ||
        !entry.existed && ['hash', 'size', 'mode'].some(field => entry[field] !== undefined)) reject('INVALID_BACKUP');
    const saved = readBytes(path.join(directory, 'files', entry.relative), entry.relative === PATCH ? MAX_PATCH : MAX_FILE, true);
    if (!!saved !== entry.existed || saved && (saved.hash !== entry.hash || saved.size !== entry.size)) reject('BACKUP_HASH_DRIFT');
    total += saved?.size ?? 0;
    if (total > MAX_TOTAL) reject('SNAPSHOT_LIMIT');
  }
  const patch = manifest.entries.find(entry => entry.relative === PATCH);
  if (!patch.existed || patch.hash !== manifest.beforeHash) reject('INVALID_BACKUP');
  const original = readBytes(path.join(directory, 'files', PATCH), MAX_PATCH).bytes;
  const plan = buildPlan(original, legacy(options), options.yaml ?? loadBundledYaml(options.runtime));
  const prepared = readBytes(path.join(directory, 'prepared.patch.yml'), MAX_PATCH).bytes;
  if (plan.afterHash !== manifest.afterHash || sha(prepared) !== manifest.afterHash || !prepared.equals(plan.after)) reject('BACKUP_HASH_DRIFT');
  return {manifest, original, prepared, plan};
}
function replacePatch(directory, entries, currentHash, next, mode) {
  const destination = path.join(directory, PATCH);
  const temporary = destination + '.' + randomUUID() + '.tmp';
  let owned = false;
  try {
    writePrivate(temporary, next, mode); owned = true;
    // Cooperative compare-and-swap: the exclusive migration lock prevents this
    // tool's concurrent writers. Full-file drift guards immediately precede the
    // atomic rename. Node has no OS CAS against non-cooperating editor writes;
    // the last-check-to-rename race cannot be claimed away. Run on a stopped
    // profile with no other settings writers. There is no automatic rollback.
    guard(directory, entries, currentHash);
    fs.renameSync(temporary, destination); owned = false;
    try { guard(directory, entries, sha(next)); }
    catch (error) { error.profileMayHaveChanged = true; throw error; }
  } finally { if (owned && path.dirname(temporary) === directory && temporary.startsWith(destination + '.')) fs.unlinkSync(temporary); }
}
function commit(options, restoring) {
  if (options[restoring ? 'recover' : 'apply'] !== true) reject(restoring ? 'RECOVER_OPT_IN_REQUIRED' : 'APPLY_OPT_IN_REQUIRED');
  const context = profile(options, true);
  legacy(options);
  return lock(context.directory, () => {
    const {manifest, original, prepared, plan} = readBackup(options, context);
    const currentHash = restoring ? manifest.afterHash : manifest.beforeHash;
    guard(context.directory, manifest.entries, currentHash);
    const patch = manifest.entries.find(entry => entry.relative === PATCH);
    replacePatch(context.directory, manifest.entries, currentHash, restoring ? original : prepared, patch.mode);
    return {...status(restoring ? 'recovered' : 'applied', {...context, plan}), profileChanged: true,
      ...(restoring ? {warning: 'restores-original-global-E-routing-risk-not-isolation'} : {})};
  });
}
export function applyMigration(options) { return commit(options, false); }
export function recover(options) { return commit(options, true); }

export function parseArguments(args) {
  const result = {}, values = new Map([['--profile', 'profileDir'], ['--runtime', 'runtime'], ['--backup', 'backupDir'],
    ['--legacy-command', 'legacyCommand'], ['--legacy-cwd', 'legacyCwd'], ['--expected-before', 'expectedBefore']]);
  const flags = new Map([['--dry-run', 'dryRun'], ['--prepare', 'prepare'], ['--apply', 'apply'],
    ['--recover', 'recover'], ['--allow-active-profile', 'allowActiveProfile']]);
  for (let index = 0; index < args.length; index++) {
    const argument = args[index], field = values.get(argument) ?? flags.get(argument);
    if (!field || Object.hasOwn(result, field)) reject('CLI_ARGUMENT');
    if (values.has(argument)) {
      if (!args[index + 1] || args[index + 1].startsWith('--')) reject('CLI_ARGUMENT');
      result[field] = args[++index];
    } else result[field] = true;
  }
  if (['dryRun', 'prepare', 'apply', 'recover'].filter(field => result[field]).length > 1) reject('CLI_MODE');
  return result;
}
if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = options.prepare ? prepare(options) : options.apply ? applyMigration(options) : options.recover ? recover(options) : dryRun(options);
    console.log(JSON.stringify(result));
  } catch (error) {
    // Parser/filesystem exception messages may contain user YAML, paths or env.
    // Emit a bounded allowlisted code, never the raw exception or stack.
    const code = typeof error.code === 'string' && /^[A-Z_]{1,64}$/.test(error.code) ? error.code : 'IO_FAILURE';
    console.error(JSON.stringify({status: 'rejected', code, environment: 'redacted', connection: 'not-attempted',
      ...(error.profileMayHaveChanged ? {profileMayHaveChanged: true, warning: 'inspect-profile-and-backup-no-automatic-rollback'} : {})}));
    process.exitCode = 1;
  }
}

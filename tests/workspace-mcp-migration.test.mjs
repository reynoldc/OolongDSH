import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PROFILE_FILES, loadBundledYaml, dryRun, prepare, applyMigration, recover, parseArguments} from '../scripts/migrate-workspace-mcp.mjs';

const self = fileURLToPath(import.meta.url);
const repo = path.resolve(path.dirname(self), '..');
const electron = process.env.OOLONG_TEST_ELECTRON ?? path.join(process.env.LOCALAPPDATA ?? '', 'Programs/DeepSeek Harness/DeepSeek Harness.exe');
const runtime = process.env.OOLONG_TEST_RUNTIME ?? path.join(path.dirname(electron), 'resources/app.asar/dsh');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Stock Node cannot read app.asar. Use the existing bundled Electron only as a
// Node interpreter (no profile boot/activation). Missing runtime is a visible
// skip, never an isolation/migration pass. All written paths are private temps.
if (!process.versions.electron) {
  test('migration fixture suite with real bundled YAML dependency', {skip: !fs.existsSync(electron), timeout: 60000}, () => {
    const environment = {...process.env, ELECTRON_RUN_AS_NODE: '1'};
    // A nested test runner must not inherit its parent's child-v8 IPC context.
    delete environment.NODE_TEST_CONTEXT;
    const result = spawnSync(electron, ['--test', '--test-reporter=tap', self], {cwd: repo, env: environment,
      encoding: 'utf8', timeout: 50000, maxBuffer: 4 * 1024 * 1024});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
    assert.match(result.stdout, /# fail 0/);
    assert.match(result.stdout, /strict recovery restores only the legacy patch/);
    console.log(result.stdout);
  });
} else {
  const yaml = loadBundledYaml(runtime);
  const command = 'E:\\ProjectH_MS\\Plugins\\PHEditorPortal\\Tools\\StartPHEditorPortalMCP.bat';
  const cwd = 'E:\\ProjectH_MS';
  const row = (overrides = {}) => [
    `    - id: ${overrides.id ?? 'mcp-ph-editor-portal'}`,
    `      name: '${overrides.name ?? '@deepseek-ai/dsh-mcp-client'}'`,
    ...(overrides.disabled === undefined ? [] : [`      disabled: ${overrides.disabled}`]),
    '      userUnknown: {preserve: [one, two]} # dirty user metadata',
    '      config:',
    `        transport: ${overrides.transport ?? 'stdio'}`,
    `        serverName: ${overrides.serverName ?? 'PHEditorPortal'}`,
    `        command: '${overrides.command ?? command}'`,
    `        args: ${overrides.args ?? '[]'}`,
    `        cwd: '${overrides.cwd ?? cwd}'`,
    '        env:',
    "          SECRET: 'fixture-secret-never-log'",
    "          PH_EDITOR_PORTAL_MCP_LAUNCH: '1'",
    '          PH_EDITOR_PORTAL_MODE: gateway',
  ].join('\n') + '\n';
  const foreign = [
    '# user dirty patch comment',
    '- id: foreign-user-plugin',
    "  name: '@private/another-mcp'",
    '  disabled: !!js "globalThis.__migrationEvaluated = true"',
    '  config:',
    '    serverName: PHEditorPortalOther',
    '    nested: {id: mcp-ph-editor-portal, untouched: yes}',
    "    env: {OTHER_SECRET: 'foreign-value-never-log'}",
  ].join('\n') + '\n';
  const document = overrides => foreign + '# global legacy insert\n- insert:\n' + row(overrides) + '# tail dirty comment\n- id: tail\n  disabled: false\n  unusual: [1, null, true]\n';
  function fixture(t, source = document()) {
    const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'oolong-migration-test-'));
    const profileDir = path.join(root, 'profile');
    fs.mkdirSync(profileDir);
    fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), source, {encoding: 'utf8', mode: 0o640});
    fs.writeFileSync(path.join(profileDir, 'package.json'), '{"dependencies":{"@private/dirty":"file:../mine"},"unknown":true}\n');
    fs.writeFileSync(path.join(profileDir, 'cordis.yml'), '# original untouched\n[]\n');
    fs.writeFileSync(path.join(profileDir, 'pnpm-lock.yaml'), '# locally dirty lock\nlockfileVersion: 9\n');
    fs.writeFileSync(path.join(profileDir, 'workspace-mcp.settings.json'), '{"version":1,"revision":7,"bindings":[],"unknown":"preserve"}\n');
    const options = {profileDir, backupDir: path.join(root, 'explicit-backup'), legacyCommand: command, legacyCwd: cwd, runtime, yaml};
    t.after(() => {
      // Only this literal, already resolved mkdtemp root can be removed.
      assert.equal(path.dirname(root), fs.realpathSync.native(os.tmpdir()));
      assert.ok(path.basename(root).startsWith('oolong-migration-test-'));
      fs.rmSync(root, {recursive: true, force: true});
    });
    return {root, options, patch: path.join(profileDir, 'cordis.patch.yml'), source};
  }
  function snapshot(directory) {
    const result = {};
    for (const relative of PROFILE_FILES) {
      const file = path.join(directory, relative);
      result[relative] = fs.existsSync(file) ? fs.readFileSync(file) : null;
    }
    return result;
  }
  const unchanged = (directory, original) => assert.deepEqual(snapshot(directory), original);
  const rejected = (fn, code) => assert.throws(fn, error => error.code === code);
  function prepared(options) {
    const before = snapshot(options.profileDir);
    const result = prepare({...options, prepare: true});
    assert.equal(result.profileChanged, false);
    unchanged(options.profileDir, before);
    const manifest = JSON.parse(fs.readFileSync(path.join(options.backupDir, 'snapshot.json'), 'utf8'));
    assert.equal(manifest.beforeHash, hash(before['cordis.patch.yml']));
    return {...options, expectedBefore: manifest.beforeHash, manifest};
  }

  test('default CLI mode is dry-run; opt-ins and argument ambiguity are explicit', () => {
    assert.deepEqual(parseArguments(['--profile', 'x']), {profileDir: 'x'});
    rejected(() => parseArguments(['--apply', '--dry-run']), 'CLI_MODE');
    rejected(() => parseArguments(['--apply', '--apply']), 'CLI_ARGUMENT');
    rejected(() => parseArguments(['--unknown']), 'CLI_ARGUMENT');
    rejected(() => parseArguments(['--profile', '--prepare']), 'CLI_ARGUMENT');
    rejected(() => parseArguments(['--env', 'secret']), 'CLI_ARGUMENT');
  });
  test('exact legacy match is read-only and redacted, with no expression evaluation', t => {
    const {options} = fixture(t), before = snapshot(options.profileDir);
    const result = dryRun(options);
    assert.equal(result.mode, 'dry-run');
    assert.equal(result.legacy, 'exact-match');
    assert.equal(result.binding, 'not-created-use-owner-rpc');
    assert.equal(result.connection, 'not-attempted');
    assert.equal(globalThis.__migrationEvaluated, undefined);
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret|foreign-value|ProjectH|SECRET|command|args|workspaceId/);
    unchanged(options.profileDir, before);
    assert.equal(fs.existsSync(options.backupDir), false);
    assert.deepEqual(fs.readdirSync(options.profileDir).sort(), Object.keys(before).filter(name => before[name] !== null).sort());
  });
  test('the actual CLI emits only redacted status and never boots a profile', t => {
    const {options} = fixture(t), before = snapshot(options.profileDir);
    const result = spawnSync(electron, [path.join(repo, 'scripts/migrate-workspace-mcp.mjs'), '--profile', options.profileDir,
      '--runtime', runtime, '--legacy-command', command, '--legacy-cwd', cwd], {
      cwd: repo, env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).mode, 'dry-run');
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-secret|foreign-value|ProjectH_MS|SECRET|__migrationEvaluated/);
    unchanged(options.profileDir, before);
  });
  test('exact id alone is insufficient: foreign name/server/command/cwd/transport/args remain unchanged', t => {
    for (const overrides of [{name: '@private/mcp'}, {serverName: 'PHEditorPortal2'}, {command: 'E:\\other.bat'},
      {cwd: 'D:\\ProjectH'}, {transport: 'http'}, {args: '[--unsafe]'}]) {
      const {options} = fixture(t, document(overrides)), before = snapshot(options.profileDir);
      rejected(() => dryRun(options), 'LEGACY_UNMATCHED');
      rejected(() => prepare({...options, prepare: true}), 'LEGACY_UNMATCHED');
      unchanged(options.profileDir, before);
      assert.equal(fs.existsSync(options.backupDir), false);
    }
  });
  test('unmatched and duplicate legacy ids fail closed, including mismatching duplicate rows', t => {
    for (const source of [document({id: 'other'}), document() + '- insert:\n' + row(),
      document() + '- insert:\n' + row({serverName: 'Other'})]) {
      const {options} = fixture(t, source), before = snapshot(options.profileDir);
      rejected(() => dryRun(options), source.includes('id: other') ? 'LEGACY_UNMATCHED' : 'DUPLICATE_LEGACY_ID');
      unchanged(options.profileDir, before);
    }
  });
  test('malformed YAML, duplicate keys, alias expansion and invalid UTF-8 reject without mutation', t => {
    for (const source of ['- insert: [\n', 'not: a-sequence\n', document().replace('        transport: stdio', '        transport: stdio\n        transport: http'),
      document() + '- id: &shared anchor\n  config: *shared\n', Buffer.from([0xff, 0xfe, 0x00])]) {
      const {options} = fixture(t, source), before = snapshot(options.profileDir);
      assert.throws(() => dryRun(options));
      unchanged(options.profileDir, before);
    }
  });
  test('tagged/expression disabled cannot be evaluated or silently overridden', t => {
    for (const disabled of ['!!js "false"', 'null', "'false'", '1']) {
      const {options} = fixture(t, document({disabled})), before = snapshot(options.profileDir);
      rejected(() => dryRun(options), 'AMBIGUOUS_DISABLED');
      unchanged(options.profileDir, before);
    }
  });
  test('explicit legacy command/cwd confirmation is required; no scan or E-to-D inference', t => {
    const {options} = fixture(t);
    for (const changed of [{legacyCommand: undefined}, {legacyCwd: undefined}, {legacyCwd: 'D:\\ProjectH'},
      {legacyCommand: 'E:\\ProjectH_MS\\other.bat'}, {legacyCommand: 'cmd.exe'}, {legacyCwd: 'relative'}]) {
      rejected(() => dryRun({...options, ...changed}), 'LEGACY_CONFIRMATION_REQUIRED');
    }
  });
  test('prepare is explicit and snapshots exact manifest, patch, locks, metadata and absent files', t => {
    const {options} = fixture(t), before = snapshot(options.profileDir);
    rejected(() => prepare(options), 'PREPARE_OPT_IN_REQUIRED');
    assert.equal(fs.existsSync(options.backupDir), false);
    const ready = prepared(options);
    assert.equal(ready.manifest.kind, 'workspace-mcp-disable-only');
    assert.deepEqual(ready.manifest.entries.map(entry => entry.relative), PROFILE_FILES);
    for (const entry of ready.manifest.entries) {
      const saved = path.join(options.backupDir, 'files', entry.relative);
      assert.equal(fs.existsSync(saved), entry.existed);
      if (entry.existed) assert.deepEqual(fs.readFileSync(saved), before[entry.relative]);
    }
    unchanged(options.profileDir, before);
    rejected(() => prepare({...options, prepare: true}), 'BACKUP_EXISTS');
    assert.equal(fs.existsSync(path.join(options.profileDir, '.workspace-mcp-migration.lock')), false);
  });
  test('apply requires explicit opt-in, prepared backup and exact before hash', t => {
    const {options} = fixture(t), ready = prepared(options), before = snapshot(options.profileDir);
    rejected(() => applyMigration(ready), 'APPLY_OPT_IN_REQUIRED');
    rejected(() => applyMigration({...ready, apply: true, expectedBefore: undefined}), 'BACKUP_GUARD_REQUIRED');
    rejected(() => applyMigration({...ready, apply: true, expectedBefore: '0'.repeat(64)}), 'BACKUP_GUARD_REQUIRED');
    unchanged(options.profileDir, before);
  });
  test('apply only inserts disabled:true on the precise row; foreign MCP, unknown fields and dirty bytes survive', t => {
    const {options, patch, source} = fixture(t), ready = prepared(options), before = snapshot(options.profileDir);
    const result = applyMigration({...ready, apply: true});
    assert.equal(result.mode, 'applied');
    const expected = source.replace('      config:\n', '      disabled: true\n      config:\n');
    assert.equal(fs.readFileSync(patch, 'utf8'), expected);
    const after = snapshot(options.profileDir);
    for (const relative of PROFILE_FILES) if (relative !== 'cordis.patch.yml') assert.deepEqual(after[relative], before[relative]);
    assert.equal(globalThis.__migrationEvaluated, undefined);
    assert.equal(dryRun(options).legacy, 'already-disabled');
    rejected(() => prepare({...options, prepare: true, backupDir: path.join(options.profileDir, 'other-backup')}), 'ALREADY_DISABLED');
    rejected(() => applyMigration({...ready, apply: true}), 'PROFILE_HASH_DRIFT');
  });
  test('existing false scalar with comment, CRLF and UTF-8 BOM changes no unrelated bytes', t => {
    const source = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(document({disabled: 'false # user comment'}).replaceAll('\n', '\r\n'))]);
    const {options, patch} = fixture(t, source), ready = prepared(options);
    applyMigration({...ready, apply: true});
    const expected = Buffer.from(source.toString('utf8').replace('disabled: false # user comment', 'disabled: true # user comment'));
    assert.deepEqual(fs.readFileSync(patch), expected);
  });
  test('direct root legacy rows are supported, but flow-row insertion fails closed', t => {
    const direct = row().split('\n').map(line => line.startsWith('    ') ? line.slice(4) : line).join('\n');
    const {options, patch} = fixture(t, direct), ready = prepared(options);
    applyMigration({...ready, apply: true});
    assert.equal(fs.readFileSync(patch, 'utf8'), direct.replace('  config:\n', '  disabled: true\n  config:\n'));
    const flow = yaml.stringify([{id: 'mcp-ph-editor-portal', name: '@deepseek-ai/dsh-mcp-client', config: {
      transport: 'stdio', serverName: 'PHEditorPortal', command, args: [], cwd,
    }}], {collectionStyle: 'flow'});
    const other = fixture(t, flow);
    rejected(() => dryRun(other.options), 'UNSUPPORTED_ROW_LAYOUT');
  });
  test('modified profile rejects apply, including non-target user dirty and new formerly-absent locks', t => {
    for (const relative of ['cordis.patch.yml', 'package.json', 'pnpm-lock.yaml', 'workspace-mcp.settings.json', 'package-lock.json']) {
      const {options, patch} = fixture(t), ready = prepared(options);
      const originalPatch = fs.readFileSync(patch);
      fs.appendFileSync(path.join(options.profileDir, relative), '\n# concurrent user dirty\n');
      const changed = snapshot(options.profileDir);
      rejected(() => applyMigration({...ready, apply: true}), 'PROFILE_HASH_DRIFT');
      unchanged(options.profileDir, changed);
      if (relative !== 'cordis.patch.yml') assert.deepEqual(fs.readFileSync(patch), originalPatch);
    }
  });
  test('drift during backup preparation is rejected before publication', t => {
    const {options, patch} = fixture(t), originalWrite = fs.writeFileSync;
    let changed = false;
    fs.writeFileSync = function (file, ...args) {
      const result = originalWrite.call(this, file, ...args);
      if (!changed && typeof args[0] === 'string' && args[0].includes('workspace-mcp-disable-only')) {
        changed = true;
        originalWrite(patch, '# external user edit\n' + document());
      }
      return result;
    };
    try { rejected(() => prepare({...options, prepare: true}), 'PROFILE_HASH_DRIFT'); }
    finally { fs.writeFileSync = originalWrite; }
    assert.equal(changed, true);
    assert.equal(fs.existsSync(options.backupDir), false);
    assert.ok(fs.readFileSync(patch, 'utf8').startsWith('# external user edit'));
    assert.deepEqual(fs.readdirSync(path.dirname(options.profileDir)), ['profile']);
  });
  test('apply rechecks hashes after staging, preserving a concurrent user edit', t => {
    const {options, patch} = fixture(t), ready = prepared(options), originalWrite = fs.writeFileSync;
    let changed = false;
    fs.writeFileSync = function (file, ...args) {
      const result = originalWrite.call(this, file, ...args);
      if (!changed && Buffer.isBuffer(args[0]) && args[0].toString('utf8').includes('      disabled: true')) {
        changed = true;
        originalWrite(patch, '# changed while staging apply\n' + document());
      }
      return result;
    };
    try { rejected(() => applyMigration({...ready, apply: true}), 'PROFILE_HASH_DRIFT'); }
    finally { fs.writeFileSync = originalWrite; }
    assert.equal(changed, true);
    assert.ok(fs.readFileSync(patch, 'utf8').startsWith('# changed while staging apply'));
    assert.equal(fs.readdirSync(options.profileDir).some(name => name.endsWith('.tmp') || name.endsWith('.lock')), false);
  });
  test('mode-only user changes reject rather than restore old permissions', t => {
    const {options, patch} = fixture(t), ready = prepared(options), originalMode = fs.statSync(patch).mode & 0o777;
    fs.chmodSync(patch, 0o400);
    try { rejected(() => applyMigration({...ready, apply: true}), 'PROFILE_HASH_DRIFT'); }
    finally { fs.chmodSync(patch, originalMode); }
  });
  test('backup preparation cannot write inside an active profile via an unrelated fixture', t => {
    const {options, root} = fixture(t), active = path.join(root, 'simulated-active');
    fs.mkdirSync(active);
    const guarded = {...options, activeProfileDir: active, backupDir: path.join(active, 'backup'), prepare: true};
    rejected(() => prepare(guarded), 'ACTIVE_PROFILE_OPT_IN_REQUIRED');
    assert.deepEqual(fs.readdirSync(active), []);
  });
  test('modified snapshots or prepared patch reject both commit and recovery', t => {
    for (const relative of ['files/cordis.patch.yml', 'files/package.json', 'prepared.patch.yml']) {
      const {options} = fixture(t), ready = prepared(options), before = snapshot(options.profileDir);
      fs.appendFileSync(path.join(options.backupDir, relative), '# tampered backup\n');
      rejected(() => applyMigration({...ready, apply: true}), 'BACKUP_HASH_DRIFT');
      unchanged(options.profileDir, before);
    }
  });
  test('backup metadata path traversal and arbitrary staged edits are rejected', t => {
    const {options} = fixture(t), ready = prepared(options), before = snapshot(options.profileDir);
    const manifestFile = path.join(options.backupDir, 'snapshot.json');
    const original = fs.readFileSync(manifestFile, 'utf8');
    const corrupted = JSON.parse(original);
    corrupted.entries[0].relative = '../outside';
    fs.writeFileSync(manifestFile, JSON.stringify(corrupted));
    rejected(() => applyMigration({...ready, apply: true}), 'INVALID_BACKUP');
    fs.writeFileSync(manifestFile, original);
    const stage = path.join(options.backupDir, 'prepared.patch.yml');
    const bytes = Buffer.from('# arbitrary alteration\n' + fs.readFileSync(stage, 'utf8'));
    fs.writeFileSync(stage, bytes);
    const forged = JSON.parse(original); forged.afterHash = hash(bytes);
    fs.writeFileSync(manifestFile, JSON.stringify(forged));
    rejected(() => applyMigration({...ready, apply: true}), 'BACKUP_HASH_DRIFT');
    unchanged(options.profileDir, before);
  });
  test('strict recovery restores only the legacy patch and warns original E routing is unsafe', t => {
    const {options} = fixture(t), before = snapshot(options.profileDir), ready = prepared(options);
    applyMigration({...ready, apply: true});
    rejected(() => recover(ready), 'RECOVER_OPT_IN_REQUIRED');
    rejected(() => recover({...ready, recover: true, expectedBefore: undefined}), 'BACKUP_GUARD_REQUIRED');
    const result = recover({...ready, recover: true});
    assert.equal(result.mode, 'recovered');
    assert.equal(result.warning, 'restores-original-global-E-routing-risk-not-isolation');
    unchanged(options.profileDir, before);
    rejected(() => recover({...ready, recover: true}), 'PROFILE_HASH_DRIFT');
  });
  test('recovery refuses all modified user data and tampered backups rather than force restoring', t => {
    for (const relative of ['cordis.patch.yml', 'package.json', 'workspace-mcp.settings.json']) {
      const {options} = fixture(t), ready = prepared(options);
      applyMigration({...ready, apply: true});
      fs.appendFileSync(path.join(options.profileDir, relative), '\n# newer user data\n');
      const changed = snapshot(options.profileDir);
      rejected(() => recover({...ready, recover: true}), 'PROFILE_HASH_DRIFT');
      unchanged(options.profileDir, changed);
    }
    const {options} = fixture(t), ready = prepared(options);
    applyMigration({...ready, apply: true});
    const changed = snapshot(options.profileDir);
    fs.appendFileSync(path.join(options.backupDir, 'files/cordis.patch.yml'), '# changed\n');
    rejected(() => recover({...ready, recover: true}), 'BACKUP_HASH_DRIFT');
    unchanged(options.profileDir, changed);
  });
  test('an active-profile write additionally requires allow-active-profile; fixture only', t => {
    const {options} = fixture(t), before = snapshot(options.profileDir), active = {...options, activeProfileDir: options.profileDir};
    assert.equal(dryRun(active).activeProfile, true);
    rejected(() => prepare({...active, prepare: true}), 'ACTIVE_PROFILE_OPT_IN_REQUIRED');
    unchanged(options.profileDir, before);
    const ready = prepared({...active, allowActiveProfile: true});
    rejected(() => applyMigration({...ready, allowActiveProfile: false, apply: true}), 'ACTIVE_PROFILE_OPT_IN_REQUIRED');
    applyMigration({...ready, apply: true});
    rejected(() => recover({...ready, allowActiveProfile: false, recover: true}), 'ACTIVE_PROFILE_OPT_IN_REQUIRED');
    recover({...ready, recover: true});
    unchanged(options.profileDir, before);
  });
  test('cooperative exclusive lock is not stolen, deleted or treated as stale', t => {
    const {options} = fixture(t), file = path.join(options.profileDir, '.workspace-mcp-migration.lock');
    fs.writeFileSync(file, 'unknown user-owned lock\n');
    rejected(() => prepare({...options, prepare: true}), 'MIGRATION_LOCKED');
    assert.equal(fs.readFileSync(file, 'utf8'), 'unknown user-owned lock\n');
    assert.equal(fs.existsSync(options.backupDir), false);
  });
  test('symlinks and hard-linked profile files fail closed without writing targets', t => {
    const {options, root} = fixture(t);
    const linked = path.join(root, 'linked-profile');
    fs.symlinkSync(options.profileDir, linked, process.platform === 'win32' ? 'junction' : 'dir');
    rejected(() => dryRun({...options, profileDir: linked}), 'LINK_PATH');
    const source = path.join(root, 'hardlinked-source.json');
    fs.writeFileSync(source, '{"preserve":true}\n');
    const target = path.join(options.profileDir, 'package.json');
    fs.unlinkSync(target); fs.linkSync(source, target);
    rejected(() => dryRun(options), 'LINK_PATH');
    assert.equal(fs.readFileSync(source, 'utf8'), '{"preserve":true}\n');
  });
  test('bounded patch and structure limits prevent unbounded YAML parsing', t => {
    const huge = fixture(t, '#'.repeat(1024 * 1024 + 1));
    rejected(() => dryRun(huge.options), 'FILE_LIMIT_OR_TYPE');
    const deep = fixture(t, document() + '- id: nested\n  unknown: ' + '['.repeat(70) + '0' + ']'.repeat(70) + '\n');
    rejected(() => dryRun(deep.options), 'YAML_LIMIT_OR_ALIAS');
  });
  test('CLI parser/IO failures redact malicious YAML and environment values', t => {
    const {options} = fixture(t, "- [fixture-secret-never-log: [\n");
    const result = spawnSync(electron, [path.join(repo, 'scripts/migrate-workspace-mcp.mjs'), '--profile', options.profileDir,
      '--runtime', runtime, '--legacy-command', command, '--legacy-cwd', cwd], {
      env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stderr).status, 'rejected');
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-secret|ProjectH_MS|SECRET|stack|YAMLParseError/);
  });
}

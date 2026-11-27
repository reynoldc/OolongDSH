// Run only with bundled Desktop Electron in ELECTRON_RUN_AS_NODE mode.
// Uses a private fixture home. No live profile, listener, session or model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [runtime] = process.argv.slice(2);
assert.ok(runtime, 'Usage: run-oolong-preset-startup.mjs <runtimeDir>');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oolong-lite-startup-'));
process.env.DSH_HOME = home;
process.env.DSH_TELEMETRY_DISABLED = '1';
const moduleUrl = name => pathToFileURL(path.join(runtime, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href;
let ctx;
const started = performance.now();
const timer = setTimeout(() => {
  console.error('LITE_STARTUP_TIMEOUT: Loader could not settle (possible initialization/scope cycle)');
  // A deadlocked Loader cannot be disposed reliably. The bounded parent test
  // owns and cleans the private fixture if this forced exit becomes necessary.
  process.exit(2);
}, 20000);
try {
  console.log('LITE_FIXTURE_HOME', home);
  const dir = path.join(home, 'profiles', 'fixture');
  const source = path.join(repo, 'bundles', 'oolong-preset');
  const copy = path.join(dir, 'node_modules', '@local', 'dsh-oolong-preset');
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(source, copy, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'lite-startup-fixture', private: true,
    dependencies: { '@local/dsh-oolong-preset': `file:${copy}` },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@local/dsh-oolong-preset'] } },
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'cordis.yml'), '[]\n', 'utf8');
  const anchor = path.join(runtime, 'node_modules', '@deepseek-ai', 'dsh', 'package.json');
  const boot = await import(moduleUrl('dsh-app-boot'));
  const profile = boot.loadProfileDirectory('dsh', dir, anchor);
  assert.deepEqual(profile.skippedBundles, []);
  const context = { name: 'fixture', dir, patchPath: profile.patchPath, installAnchor: anchor,
    startedBundles: profile.layers.map(layer => layer.packageName), cwd: repo, home, overlays: [], telemetryDisabledEnv: '1' };
  const resolution = await boot.createRuntimeResolution({ installAnchor: anchor, profile, home });
  const cmdline = await import(moduleUrl('dsh-cmdline'));
  const nonNetwork = ['webserver', 'web-runtime', 'connection', 'desktop-product-telemetry',
    'product-analytics', 'otel', 'session-telemetry-otel'];
  const patches = [...boot.readProfilePatches('dsh', context, profile),
    ...nonNetwork.map(id => ({ id, disabled: true }))];
  ctx = await boot.boot('dsh', path.join(dir, 'cordis.yml'), patches, async host => {
    host.provide('profileContext', context);
    const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(moduleUrl('dsh-launch-environment'));
    host.provide(DSH_LAUNCH_ENVIRONMENT_KEY, boot.loadLayeredEnv('dsh'));
    await host.plugin(boot.PluginPackages, { resolution });
    cmdline.provideCmdline(host, { args: ['--help'], exit() {}, ready: { onReady: () => () => {} } });
  });
  const inspectRegistry = ctx.cordisInspect;
  assert.ok(inspectRegistry.list().some(row => row.id === 'LiteDevDiagnostics'), 'Diagnostics did not register');
  const inspect = () => inspectRegistry.query('host', 'LiteDevDiagnostics', 'inspect', {}, undefined, new AbortController().signal);
  const roster = await ctx.agentPresets.list();
  for (const id of ['standard', 'lite-dev']) {
    const row = roster.find(row => row.id === id);
    assert.ok(row && !row.broken, `${id}: ${row?.broken}`);
  }
  // `ue` ships in the same bundle but needs @local/dsh-search-index and
  // @local/dsh-ue-tools, which this fixture deliberately omits. It must still
  // REGISTER (so both preset ids exist), and its failure must be about those
  // missing packages. A reference to a module path the runtime no longer exports
  // (the old `.../dsh-tool-subagent-control/list-agents`) would show up here too.
  const ue = roster.find(row => row.id === 'ue');
  assert.ok(ue, 'ue preset was not registered by the oolong-preset bundle');
  assert.ok(ue.broken, 'ue unexpectedly activated without search-index/ue-tools');
  assert.ok(!/list-agents/.test(ue.broken), `ue still references a removed runtime subpath: ${ue.broken}`);
  assert.ok(/dsh-search-index|dsh-ue-tools/.test(ue.broken), `ue failed for an unexpected reason: ${ue.broken}`);
  console.log('OOLONG_UE_BROKEN_AS_EXPECTED', JSON.stringify({ reason: ue.broken.split('\n')[0] }));
  console.log('LITE_STARTUP_READY', JSON.stringify({ elapsedMs: performance.now() - started, roster: roster.map(row => row.id) }));
  const result = await inspect();
  assert.deepEqual(result.standardUnchanged, { declaration: true, toolSchemas: true, genuiPrompt: true });
  assert.equal(result.baseline.runtime, 'first-successful-inspect');
  assert.equal(result.baseline.preInstallRuntimeCaptured, false);
  assert.equal(result.lite.scopedAndDescendantSchemasMatch, true);
  assert.equal(result.lite.assembledToolNamesMatch, true);
  assert.equal(result.lite.noCompulsoryUiText, true);
  assert.deepEqual(result.lite.forbiddenVisible, []);
  assert.deepEqual(result.compositionIsolation.map(row => row.leakedServices), [[], []]);
  for (const name of ['read', 'write', 'glob', 'grep', 'pwsh', 'subagent_fork', 'exit_plan_mode']) assert.ok(result.lite.tools.includes(name), name);
  console.log('LITE_STARTUP_INSPECT', JSON.stringify({ tools: result.lite.tools.length, baseline: result.baseline,
    descendantSchemasMatch: result.lite.scopedAndDescendantSchemasMatch, inspectRegistry: 'actual-host-service',
    note: 'Real Loader/presets/scopes; no listener, GUI, actual Agent, model, installed GenUI or live profile.' }));
  const repeated = await inspect();
  assert.deepEqual(repeated.standardUnchanged, result.standardUnchanged);
} finally {
  clearTimeout(timer);
  if (ctx) await ctx.fiber.dispose();
  if (ctx) assert.ok(!ctx.get('cordisInspect')?.list().some(row => row.id === 'LiteDevDiagnostics'), 'Diagnostics provider leaked after disposal');
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.ok(path.basename(home).startsWith('oolong-lite-startup-'));
  fs.rmSync(home, { recursive: true, force: true });
}

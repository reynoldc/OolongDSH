// Run under Desktop Electron Node with the real Cordis Context and a real worker thread.
// All files and caches live under a temporary DSH_HOME.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
const runtime = process.argv[2];
const packageRoot = process.argv[3] ?? path.join(process.cwd(), 'bundles/search-index');
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'oolong-symbol-svc-'));
process.env.DSH_HOME = home;
const url = relative => pathToFileURL(path.join(runtime, 'node_modules', relative)).href;
registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return next(specifier, {...context, parentURL: url('@deepseek-ai/dsh/package.json')});
  return next(specifier, context);
}});
let root, pass = 0;
const check = async (name, fn) => { try { await fn(); } catch (e) { console.log('FAIL', name, e?.stack ?? e); throw e; } pass++; console.log('PASS', name); };
try {
  const {Context} = await import('@deepseek-ai/cordis');
  const load = file => import(pathToFileURL(path.join(packageRoot, 'lib', file)).href);
  const {SubprocessLocal} = await import('@deepseek-ai/dsh-subprocess-local').catch(() => ({}));
  const policies = await load('policies.js');
  const {default: Index} = await load('service.js');
  const {default: Symbols} = await load('symbols/service.js');
  const workspace = path.join(home, 'proj'), other = path.join(home, 'other');
  const write = async (rel, body, base = workspace) => { const abs = path.join(base, rel); await fs.mkdir(path.dirname(abs), {recursive: true}); await fs.writeFile(abs, body); };
  await write('Source/A.h', 'class AActor : public UObject {};\nclass AHero : public AActor {};');
  await write('Source/B.h', 'class AVillain : public AActor {};');
  await write('Source/A.h', 'class AActor : public UObject {};\nclass AHero : public AActor {};', other);
  root = new Context();
  const subprocessModule = await import('@deepseek-ai/dsh-subprocess-local');
  await root.plugin(subprocessModule.default);
  await root.plugin(policies);
  await root.plugin(Index, {ttlMs: 100000, excludes: ['Saved']});
  await root.plugin(Symbols);
  const svc = root.symbolIndex;
  assert.ok(svc, 'symbolIndex service must be provided');
  const policy = (symbols) => ({extraRoots: [], excludes: ['Saved'], ttlMs: 100000, ...(symbols ? {symbols} : {})});
  const on = {enabled: true, provider: 'unreal', sourceDirs: [], callMacros: [], identMacros: []};
  const codeOf = async promise => { try { await promise; } catch (error) { return error.code; } return 'none'; };

  await check('disabled by default: nothing parsed, queries say so', async () => {
    assert.equal((await svc.status(workspace)).state, 'disabled');
    assert.equal(await codeOf(svc.withSnapshot(workspace, q => q.find({name: 'AActor'}))), 'symbol-index/disabled');
    assert.equal(await codeOf(svc.build(workspace)), 'symbol-index/disabled');
  });

  await check('enabled but unbuilt is not-ready, never an empty result', async () => {
    await root.searchIndexPolicies.update(workspace, policy(on), 0);
    assert.equal((await svc.status(workspace)).state, 'not-ready');
    assert.equal(await codeOf(svc.withSnapshot(workspace, q => q.find({name: 'AActor'}))), 'symbol-index/not-ready');
  });

  await check('manual build in a real worker thread commits a snapshot', async () => {
    const building = svc.build(workspace);
    const started = await svc.status(workspace);
    assert.equal(started.building, true);
    assert.equal(started.state, 'building');
    assert.ok(Number.isInteger(started.startedAt) && started.startedAt <= Date.now());
    assert.equal(started.progress.phase, 'discover');
    assert.ok(started.progress.elapsedMs >= 0);
    const wallClock = Date.now;
    try {
      Date.now = () => wallClock() - 3600000;
      const duringClockChange = await svc.status(workspace);
      assert.equal(duringClockChange.startedAt, started.startedAt);
      assert.ok(duringClockChange.progress.elapsedMs >= started.progress.elapsedMs, 'elapsed time must use a monotonic clock');
    } finally { Date.now = wallClock; }
    const result = await building;
    assert.equal(result.status, 'committed');
    assert.equal(result.stats.parsed, 2);
    const status = await svc.status(workspace);
    assert.equal(status.state, 'ready'); assert.equal(status.snapshot.symbols, 3);
    assert.equal(status.startedAt, null); assert.equal(status.progress, null);
    assert.equal(status.snapshot.lastPass.ms, result.stats.ms);
    assert.deepEqual([status.snapshot.lastPass.parsed, status.snapshot.lastPass.unchanged, status.snapshot.lastPass.removed], [2, 0, 0]);
    const {value} = await svc.withSnapshot(workspace, q => q.derived(q.find({name: 'AActor'}).rows[0].id));
    assert.deepEqual(value.rows.map(r => r.qname), ['AHero', 'AVillain']);
  });

  await check('observed edits mark stale but never start a parse; rebuild is incremental', async () => {
    await write('Source/C.h', 'class ANew : public AActor {};');
    root.emit('tools/result', {name: 'write', agent: {session: {cwd: workspace}}}, {isError: false});
    root.provide('workingDirectory', {get: () => workspace});
    svc.markChanged(workspace);
    let status = await svc.status(workspace);
    assert.equal(status.state, 'stale');
    assert.equal((await svc.withSnapshot(workspace, q => q.find({name: 'ANew'}))).value.total, 0, 'stale snapshot is served, flagged by status, not rebuilt behind the scenes');
    const result = await svc.build(workspace);
    assert.equal(result.stats.parsed, 1); assert.equal(result.stats.unchanged, 2);
    status = await svc.status(workspace);
    assert.equal(status.state, 'ready');
    assert.equal((await svc.withSnapshot(workspace, q => q.find({name: 'ANew'}))).value.total, 1);
  });

  const assertClean = (service = svc) => {
    const state = service.state(workspace);
    for (const key of ['building', 'worker', 'control', 'progress', 'startedAt', 'startedClock', 'terminating', 'abortReason'])
      assert.equal(state[key], undefined, `${key} must be cleared once the build settles`);
  };

  await check('immediate cancellation before worker startup settles and clears timing/control state', async () => {
    const before = (await svc.status(workspace)).snapshot.builtAt;
    const building = svc.build(workspace);
    assert.ok(svc.state(workspace).control, 'cancellation control must exist before async setup');
    assert.equal(await svc.cancel(workspace), true);
    assert.equal((await building).status, 'cancelled');
    assert.equal((await svc.status(workspace)).snapshot.builtAt, before);
    assert.equal((await svc.status(workspace)).lastError, null);
    assertClean();
  });

  await check('pre-aborted wait does not start a shared build', async () => {
    const controller = new AbortController();
    controller.abort(new Error('already left'));
    assert.throws(() => svc.build(workspace, controller.signal), /already left/);
    assertClean();
  });

  await check('worker creation failure clears state and the next real build succeeds', async () => {
    const original = svc.workerUrl;
    try {
      svc.workerUrl = new URL('https://invalid.local/worker.js');
      await assert.rejects(svc.build(workspace), /worker|protocol|scheme/i);
      assertClean();
      assert.ok((await svc.status(workspace)).lastError);
    } finally { svc.workerUrl = original; }
    assert.equal((await svc.build(workspace)).status, 'committed');
    assert.equal((await svc.status(workspace)).lastError, null);
    assertClean();
  });

  await check('timeout preserves its reason and clears transient state', async () => {
    const original = svc.buildTimeoutMs;
    try {
      svc.buildTimeoutMs = 1;
      await assert.rejects(svc.build(workspace), /exceeded 1 ms/);
      assert.match((await svc.status(workspace)).lastError, /exceeded 1 ms/);
      assertClean();
    } finally { svc.buildTimeoutMs = original; }
    assert.equal((await svc.build(workspace)).status, 'committed');
  });

  await check('changing the project type or macros marks the snapshot stale (config changed)', async () => {
    const current = root.searchIndexPolicies.get(workspace);
    await root.searchIndexPolicies.update(workspace, policy({...on, callMacros: ['MY_MACRO']}), current.revision);
    const status = await svc.status(workspace);
    assert.equal(status.state, 'stale'); assert.equal(status.snapshot.configChanged, true);
  });

  await check('workspaces are isolated: another workspace has its own policy and database', async () => {
    assert.equal((await svc.status(other)).state, 'disabled');
    await root.searchIndexPolicies.update(other, policy(on), 0);
    assert.equal((await svc.status(other)).state, 'not-ready', 'the first workspace snapshot must not be visible here');
    await svc.build(other);
    const {value} = await svc.withSnapshot(other, q => q.find({name: 'AVillain'}));
    assert.equal(value.total, 0, 'symbols from the first workspace must not leak');
    assert.equal((await svc.withSnapshot(other, q => q.find({name: 'AHero'}))).value.total, 1);
    assert.notEqual(path.basename(svc.constructor === Symbols ? (await import(pathToFileURL(path.join(packageRoot, 'lib/symbols/service.js')).href)).symbolDbFile(other) : ''),
      path.basename((await import(pathToFileURL(path.join(packageRoot, 'lib/symbols/service.js')).href)).symbolDbFile(workspace)));
  });

  await check('cancel stops a running build, keeps the previous snapshot, and a later build succeeds', async () => {
    for (let i = 0; i < 400; i++) await write(`Source/Many/F${i}.h`, `class AMany${i} : public AActor {}; `.repeat(20));
    const before = (await svc.status(workspace)).snapshot.builtAt;
    const running = svc.build(workspace).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal((await svc.status(workspace)).building, true);
    assert.equal(await svc.cancel(workspace), true);
    const outcome = await running;
    assert.ok(outcome.status === 'cancelled' || outcome instanceof Error, 'build ends as cancelled');
    const status = await svc.status(workspace);
    assert.equal(status.building, false);
    assert.equal(status.startedAt, null); assert.equal(status.progress, null);
    assertClean();
    if (outcome.status === 'cancelled') assert.equal(status.snapshot.builtAt, before, 'cancelled pass publishes nothing');
    assert.equal((await svc.withSnapshot(workspace, q => q.find({name: 'AHero'}))).value.total, 1, 'old snapshot still readable');
    assert.equal((await svc.build(workspace)).status, 'committed');
  });

  await check('a waiter that gives up does not cancel the shared build', async () => {
    await write('Source/Late.h', 'class ALate : public AActor {};');
    svc.markChanged(workspace);
    const controller = new AbortController();
    const waiting = svc.build(workspace, controller.signal);
    const second = svc.build(workspace);
    controller.abort(new Error('caller left'));
    await assert.rejects(waiting, /caller left/);
    assert.equal((await second).status, 'committed');
    assert.equal((await svc.withSnapshot(workspace, q => q.find({name: 'ALate'}))).value.total, 1);
  });

  await check('clear removes the database; status returns to not-ready', async () => {
    await svc.clear(workspace);
    assert.equal((await svc.status(workspace)).state, 'not-ready');
    assert.equal((await svc.status(other)).state, 'ready', 'clearing one workspace leaves the other alone');
  });

  await check('directory setup failure clears state and leaves a later build possible', async () => {
    const {symbolDir} = await load('symbols/service.js');
    const dir = symbolDir();
    assert.ok(path.resolve(dir).startsWith(path.resolve(home) + path.sep), 'fixture storage stays under isolated DSH_HOME');
    await fs.rm(dir, {recursive: true, force: true});
    await fs.writeFile(dir, 'not a directory');
    try {
      await assert.rejects(svc.build(workspace), /EEXIST|ENOTDIR/);
      assertClean();
      assert.ok((await svc.status(workspace)).lastError);
    } finally { await fs.rm(dir, {force: true}); }
    assert.equal((await svc.build(workspace)).status, 'committed');
    assertClean();
  });

  await check('disposal terminates a running worker without leaving the Host hanging', async () => {
    for (let i = 0; i < 300; i++) await write(`Source/Big/G${i}.h`, `class ABig${i} : public AActor {}; `.repeat(20));
    const running = svc.build(workspace).catch(error => error);
    await new Promise(resolve => setTimeout(resolve, 40));
    await root.fiber.dispose();
    root = undefined;
    const outcome = await running;
    assert.ok(outcome instanceof Error || outcome.status, 'build promise settles');
    assert.equal(svc.states.size, 0);
    // No retries: awaited disposal must already have released SQLite handles.
    const dir = path.join(home, 'storages', 'search-index', 'symbols');
    await fs.rm(dir, {recursive: true, force: true, maxRetries: 0});
  });
  await check('disposal before directory setup finishes cannot start an orphan worker', async () => {
    root = new Context();
    await root.plugin(subprocessModule.default);
    await root.plugin(policies);
    await root.plugin(Index, {ttlMs: 100000, excludes: ['Saved']});
    await root.plugin(Symbols);
    const service = root.symbolIndex;
    assert.equal(service.enabled(workspace), true);
    const running = service.build(workspace).catch(error => error);
    await root.fiber.dispose();
    root = undefined;
    const outcome = await running;
    assert.ok(outcome instanceof Error);
    assert.match(outcome.message, /disposed/);
    assert.equal(service.states.size, 0);
    await fs.rm(path.join(home, 'storages', 'search-index', 'symbols'), {recursive: true, force: true, maxRetries: 0});
  });
  console.log('SYMBOL_SERVICE_PASS', pass);
} finally {
  try { await root?.fiber.dispose(); } catch { /* already disposed */ }
  await fs.rm(home, {recursive: true, force: true});
}

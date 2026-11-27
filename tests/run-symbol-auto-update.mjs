// Real Desktop Electron + Cordis service Proxy + metadata/build Workers, temporary sources only.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
const runtime = process.argv[2], repo = process.cwd();
const bundleRoot = process.argv[3] ?? path.join(repo, 'bundles/search-index');
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'oolong-symbol-auto-'));
process.env.DSH_HOME = home;
registerHooks({resolve(specifier, context, next) {
  if (specifier.startsWith('@deepseek-ai/')) return next(specifier, {...context, parentURL: pathToFileURL(path.join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')).href});
  return next(specifier, context);
}});
let root, svc, pass = 0;
const check = async (name, fn) => { try { await fn(); console.log('PASS', name); pass++; } catch (error) { console.error('FAIL', name, error.stack); throw error; } };
const wait = async (fn, label = 'condition') => {
  const start = performance.now();
  while (performance.now() - start < 7000) { const result = await fn(); if (result) return result; await delay(10); }
  throw new Error('Timed out waiting for ' + label + ': ' + JSON.stringify(await svc.status(workspace)));
};
const workspace = path.join(home, 'project'), external = path.join(home, 'external');
const write = async (rel, body) => { const file = path.join(workspace, rel); await fs.mkdir(path.dirname(file), {recursive: true}); await fs.writeFile(file, body); };
const on = {enabled: true, autoUpdate: true, provider: 'cpp', sourceDirs: ['Source'], callMacros: [], identMacros: []};
const policy = (symbols = on, excludes = []) => ({extraRoots: [external], excludes, ttlMs: 300000, symbols});
const clean = (state = svc.state(workspace)) => {
  for (const field of ['pollTimer', 'debounceTimer', 'checkWorker', 'checking', 'pendingFingerprint', 'building', 'worker', 'control'])
    assert.equal(state[field], undefined, field + ' leaked');
};
try {
  const {Context} = await import('@deepseek-ai/cordis');
  const {default: Subprocess} = await import('@deepseek-ai/dsh-subprocess-local');
  const load = file => import(pathToFileURL(path.join(bundleRoot, 'lib', file)).href);
  const policies = await load('policies.js'), {default: Index} = await load('service.js'), {default: Symbols} = await load('symbols/service.js');
  const start = async () => {
    root = new Context(); await root.plugin(Subprocess); await root.plugin(policies); await root.plugin(Index, {excludes: []});
    await root.plugin(Symbols, {autoPollMs: 50, autoDebounceMs: 100}); svc = root.symbolIndex;
  };
  const save = async (symbols = on, excludes = []) => {
    await root.searchIndexPolicies.update(workspace, policy(symbols, excludes), root.searchIndexPolicies.get(workspace)?.revision ?? 0);
    await svc.reconcilePolicy(workspace);
  };
  const query = async name => (await svc.withSnapshot(workspace, q => q.find({name}))).value;
  const idle = () => wait(() => !svc.state(workspace).checking && !svc.state(workspace).building && !svc.state(workspace).pendingFingerprint && svc.state(workspace).auto.state === 'idle', 'idle');
  const fixture = new URL('./symbol-auto-fixture-worker.mjs', import.meta.url);
  const count = async () => { try { return (await fs.readFile(path.join(workspace, '.fixture-passes'), 'utf8')).trim().split('\n').length; } catch { return 0; } };
  await fs.mkdir(external); await fs.writeFile(path.join(external, 'Outside.h'), 'class Outside {};');
  await write('Source/A.h', 'class A {};'); await write('Source/B.h', 'class B {};');
  await write('Elsewhere/Hidden.h', 'class Hidden {};');
  await start();
  await check('default auto/off and no snapshot never launch a worker', async () => {
    assert.deepEqual((await svc.status(workspace)).autoUpdate, {enabled: false, state: 'off', lastCheckedAt: null, nextUpdateAt: null, lastError: null, pauseReason: null});
    await save(); await delay(200);
    const status = await svc.status(workspace);
    assert.equal(status.state, 'not-ready'); assert.equal(status.autoUpdate.state, 'waiting-first-build'); assert.equal(status.autoUpdate.enabled, true);
    clean();
  });
  await check('explicit first build then metadata checking leaves unchanged snapshot untouched', async () => {
    assert.equal((await svc.build(workspace)).stats.parsed, 2); await idle();
    const before = (await svc.status(workspace)).snapshot.builtAt;
    await delay(220);
    assert.equal((await svc.status(workspace)).snapshot.builtAt, before);
    await fs.writeFile(path.join(external, 'Outside.h'), 'class Outside {}; class ExtraRootMutation {};');
    await write('Elsewhere/Hidden.h', 'class Hidden {}; class OutsideSourceMutation {};');
    await delay(150); assert.equal((await svc.status(workspace)).snapshot.builtAt, before, 'outside source/extraRoots never trigger a build');
    assert.ok((await svc.status(workspace)).autoUpdate.lastCheckedAt > 0);
    assert.equal((await query('Outside')).total, 0); assert.equal((await query('Hidden')).total, 0);
    const checked = svc.state(workspace).auto.lastCheckedAt;
    root.provide('workingDirectory', {get: () => workspace});
    root.emit('tools/result', {name: 'pwsh', agent: {session: {cwd: workspace}}}, {isError: false});
    assert.equal(svc.state(workspace).auto.lastCheckedAt, checked); assert.equal(svc.state(workspace).changed, false);
    await write('Unrelated.txt', 'not source');
    root.emit('tools/result', {name: 'write', agent: {session: {cwd: workspace}}}, {isError: false});
    await idle(); assert.equal((await svc.status(workspace)).state, 'ready');
    assert.equal((await svc.status(workspace)).snapshot.builtAt, before);
  });
  await check('external modify/add/delete/rename refresh incrementally; unchanged files stay unchanged', async () => {
    await write('Source/A.h', 'class A {}; class AddedByModify {};');
    await wait(async () => (await query('AddedByModify')).total === 1, 'external modification');
    const modified = (await svc.status(workspace)).snapshot.lastPass;
    assert.deepEqual([modified.parsed, modified.unchanged], [1, 1]);
    await write('Source/C.h', 'class C {};');
    await wait(async () => (await query('C')).total === 1, 'external addition');
    await fs.rename(path.join(workspace, 'Source/C.h'), path.join(workspace, 'Source/Renamed.h'));
    await fs.rm(path.join(workspace, 'Source/B.h'));
    await wait(async () => (await query('C')).rows[0]?.file === 'Source/Renamed.h' && (await query('B')).total === 0, 'external rename/delete');
    const stats = (await svc.status(workspace)).snapshot.lastPass;
    assert.deepEqual([stats.parsed, stats.unchanged, stats.removed], [1, 1, 2]); await idle();
  });
  await check('disable stops checks; re-enable and restart detect offline changes without Settings', async () => {
    await save({...on, autoUpdate: false}); clean();
    const before = (await svc.status(workspace)).snapshot.builtAt;
    await write('Source/Offline.h', 'class Offline {};'); await delay(240);
    assert.equal((await svc.status(workspace)).snapshot.builtAt, before); assert.equal((await query('Offline')).total, 0);
    await save(); await wait(async () => (await query('Offline')).total === 1, 'reenable'); await idle();
    await root.fiber.dispose(); root = undefined;
    assert.equal(svc.states.size, 0);
    await write('Source/Restart.h', 'class Restart {};');
    await start(); // no status/read/settings reconciliation call required to restart monitoring
    await wait(() => svc.states.size > 0 && !!svc.state(workspace).checking, 'startup monitor');
    await wait(async () => (await query('Restart')).total === 1, 'offline restart'); await idle();
  });
  await check('sourceDirs/excludes stale independently from extraction and update via incremental scope', async () => {
    await save({...on, autoUpdate: false});
    await write('Second/Second.h', 'class Second {};');
    await write('Source/Excluded/E.h', 'class Excluded {};');
    await svc.build(workspace);
    const signature = svc.signatureFor(workspace);
    await save({...on, autoUpdate: false, sourceDirs: ['Source', 'Second']}, ['Excluded']);
    const stale = await svc.status(workspace); assert.equal(stale.state, 'stale'); assert.equal(stale.snapshot.configChanged, true);
    assert.equal(svc.signatureFor(workspace), signature);
    const result = await svc.build(workspace);
    assert.equal(result.stats.parsed, 1); assert.equal(result.stats.unchanged, 4); assert.equal(result.stats.removed, 1);
    assert.equal((await query('Excluded')).total, 0); assert.equal((await query('Second')).total, 1);
    await save({...on, sourceDirs: ['Source']});
    await wait(async () => (await query('Second')).total === 0, 'automatic scope narrowing'); await idle();
  });
  await check('policy changes stop an in-flight old-scope check before its callback can schedule', async () => {
    const original = svc.monitorWorkerUrl;
    svc.monitorWorkerUrl = new URL('./symbol-auto-monitor-worker.mjs', import.meta.url);
    svc.requestCheck(workspace); assert.ok(svc.state(workspace).checking);
    await save({...on, sourceDirs: ['Second']});
    await wait(async () => (await svc.status(workspace)).snapshot.sourceDirs.join() === 'Second', 'new-scope publication'); await idle();
    assert.equal((await query('A')).total, 0); assert.equal((await query('Second')).total, 1);
    svc.monitorWorkerUrl = original;
    await save(); await wait(async () => (await query('A')).total === 1, 'scope restoration'); await idle();
  });
  await check('failed check never builds or deletes and cancels an already pending batch', async () => {
    const original = svc.monitorWorkerUrl, before = (await svc.status(workspace)).snapshot.builtAt;
    svc.autoDebounceMs = 400;
    await write('Source/CheckError.h', 'class CheckError {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).auto.state === 'scheduled', 'error pending');
    svc.monitorWorkerUrl = new URL('https://invalid.local/monitor.js'); svc.requestCheck(workspace);
    await wait(() => !!svc.state(workspace).auto.lastError, 'metadata worker failure');
    await delay(500); assert.equal(svc.state(workspace).pendingFingerprint, undefined);
    assert.equal((await svc.status(workspace)).snapshot.builtAt, before); assert.equal((await query('A')).total, 1);
    svc.monitorWorkerUrl = original; svc.requestCheck(workspace);
    await wait(async () => (await query('CheckError')).total === 1, 'check failure recovery'); await idle();
  });
  await check('continuous changes debounce into one worker/build batch', async () => {
    svc.workerUrl = fixture; svc.autoDebounceMs = 250; svc.autoPollMs = 35;
    const before = await count();
    for (let i = 0; i < 5; i++) { await write('Source/Burst.h', `class Burst${i} {};`); svc.requestCheck(workspace); await delay(70); }
    await wait(async () => (await query('Burst4')).total === 1, 'debounced batch'); await idle();
    assert.equal(await count(), before + 1, 'one build covers all changes');
    await delay(300); assert.equal(await count(), before + 1);
  });
  await check('checking and updating serve old snapshots without waiting; caller abort preserves shared build', async () => {
    svc.requestCheck(workspace); assert.ok(svc.state(workspace).checking);
    const start = performance.now(); assert.equal((await query('A')).total, 1); assert.ok(performance.now() - start < 200);
    const caller = new AbortController(); const waiting = svc.build(workspace, caller.signal); const shared = svc.build(workspace);
    caller.abort(new Error('caller stopped waiting')); await assert.rejects(waiting, /caller stopped/);
    const live = await svc.status(workspace); assert.equal(live.state, 'updating'); assert.equal(live.autoUpdate.state, 'updating');
    assert.equal((await query('A')).total, 1); assert.equal((await shared).status, 'committed'); await idle();
  });
  await check('a change after commit but before Worker completion is caught by the mandatory followup check', async () => {
    await write('.fixture-mode', 'after');
    const before = await count(); await write('Source/Chase.h', 'class Chase1 {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture-after-commit', 'after-commit barrier');
    await write('Source/Chase.h', 'class Chase2 {};');
    await wait(async () => (await query('Chase2')).total === 1, 'followup build'); await idle();
    assert.equal(await count(), before + 2);
    await write('.fixture-mode', '');
  });
  await check('cancel pending returns true and suppresses only that fingerprint; different change resumes', async () => {
    svc.autoDebounceMs = 300;
    const before = await count(); await write('Source/Cancel.h', 'class CancelOne {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).auto.state === 'scheduled', 'pending cancel');
    assert.equal(await svc.cancel(workspace), true); assert.equal(svc.state(workspace).pendingFingerprint, undefined);
    await delay(600); assert.equal(await count(), before); assert.equal((await query('CancelOne')).total, 0);
    assert.equal((await svc.status(workspace)).autoUpdate.pauseReason, 'cancelled');
    await write('Source/Cancel.h', 'class CancelTwo {};'); svc.requestCheck(workspace);
    await wait(async () => (await query('CancelTwo')).total === 1, 'new fingerprint resumes'); await idle();
  });
  await check('cancel automatic running worker stays paused and toggle resumes identical batch', async () => {
    const before = await count(); await write('Source/Running.h', 'class Running {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'running cancel');
    assert.equal(await svc.cancel(workspace), true);
    await delay(650); assert.equal(await count(), before + 1); assert.equal((await query('Running')).total, 0);
    await save({...on, autoUpdate: false}); clean(); await save();
    await wait(async () => (await query('Running')).total === 1, 'toggle resume'); await idle();
  });
  await check('cancel manual running build pauses its newly changed batch without self-retry', async () => {
    const before = await count(); await write('Source/ManualCancel.h', 'class ManualCancel {};');
    const running = svc.build(workspace);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'manual cancel running');
    assert.equal(await svc.cancel(workspace), true); assert.equal((await running).status, 'cancelled');
    await delay(650); assert.equal(await count(), before + 1); assert.equal((await query('ManualCancel')).total, 0);
    await svc.build(workspace); await idle(); assert.equal((await query('ManualCancel')).total, 1);
  });
  await check('cancel unchanged checking establishes a baseline and the next different mutation resumes', async () => {
    const original = svc.monitorWorkerUrl;
    svc.monitorWorkerUrl = new URL('./symbol-auto-monitor-worker.mjs', import.meta.url);
    svc.requestCheck(workspace); assert.ok(svc.state(workspace).checking);
    assert.equal(await svc.cancel(workspace), true);
    await wait(() => svc.state(workspace).pauseNext === false && !!svc.state(workspace).suppressedFingerprint, 'cancel clean baseline');
    svc.monitorWorkerUrl = original;
    await write('Source/AfterCheckingCancel.h', 'class AfterCheckingCancel {};'); svc.requestCheck(workspace);
    await wait(async () => (await query('AfterCheckingCancel')).total === 1, 'new batch after checking cancel'); await idle();
  });
  await check('failed automatic batch does not loop; different batch and manual build recover', async () => {
    await write('.fixture-mode', 'fail'); const before = await count();
    await write('Source/Fail.h', 'class Failed1 {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).auto.pauseReason === 'failed', 'failure pause');
    await delay(650); assert.equal(await count(), before + 1); assert.match((await svc.status(workspace)).autoUpdate.lastError, /fixture automatic/);
    await write('.fixture-mode', ''); await write('Source/Fail.h', 'class Failed2 {};'); svc.requestCheck(workspace);
    await wait(async () => (await query('Failed2')).total === 1, 'failure new batch recovery'); await idle();
    await write('.fixture-mode', 'fail'); await write('Source/ManualRecover.h', 'class ManualRecover {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).auto.pauseReason === 'failed', 'second failure');
    await write('.fixture-mode', ''); await svc.build(workspace); await idle();
    assert.equal((await query('ManualRecover')).total, 1); assert.equal((await svc.status(workspace)).autoUpdate.pauseReason, null);
  });
  await check('auto disabled mid-automatic build waits cleanup but never cancels a manual build', async () => {
    await write('Source/Disable.h', 'class Disable {};'); svc.requestCheck(workspace);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'disable automatic');
    await save({...on, autoUpdate: false}); clean(); assert.equal((await query('Disable')).total, 0);
    await save(); await idle();
    const manual = svc.build(workspace); await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'disable manual');
    await save({...on, autoUpdate: false}); assert.ok(svc.state(workspace).building);
    assert.equal((await manual).status, 'committed'); clean();
    const disabledManual = svc.build(workspace);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'source-disabled manual');
    await save({...on, enabled: false}); assert.equal((await disabledManual).status, 'cancelled');
    await delay(100); clean(); assert.equal((await svc.status(workspace)).autoUpdate.state, 'off');
    await save(); await idle();
  });
  await check('clear stops checking/pending/build and never performs another first build', async () => {
    svc.requestCheck(workspace); await svc.clear(workspace); clean();
    assert.equal((await svc.status(workspace)).autoUpdate.state, 'waiting-first-build');
    const before = await count(); await write('Source/AfterClear.h', 'class AfterClear {};'); await delay(500);
    assert.equal(await count(), before); assert.equal((await svc.status(workspace)).state, 'not-ready');
    await svc.build(workspace); await idle(); assert.equal((await query('AfterClear')).total, 1);
  });
  await check('dispose joins metadata/build workers and frees all handles/timers', async () => {
    svc.requestCheck(workspace); const state = svc.state(workspace);
    await root.fiber.dispose(); root = undefined; clean(state); assert.equal(svc.states.size, 0);
    for (const field of ['checking', 'checkWorker', 'pollTimer', 'debounceTimer']) assert.equal(state[field], undefined);
    await start(); svc.workerUrl = fixture;
    const running = svc.build(workspace).catch(error => error);
    await wait(() => svc.state(workspace).progress?.phase === 'fixture', 'dispose active worker');
    await root.fiber.dispose(); root = undefined; await running; assert.equal(svc.states.size, 0);
    await fs.rm(path.join(home, 'storages/search-index/symbols'), {recursive: true, force: true, maxRetries: 0});
  });
  console.log('SYMBOL_AUTO_UPDATE_PASS', pass);
} finally { await root?.fiber.dispose(); await fs.rm(home, {recursive: true, force: true}); }

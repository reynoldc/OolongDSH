// Run under Desktop Electron Node:
//   $env:ELECTRON_RUN_AS_NODE=1; & "DeepSeek Harness.exe" --test test/symbol-index.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {createCppParser, PARSER_VERSION} from '../lib/symbols/cpp/parser.js';
import {extractSymbols} from '../lib/symbols/cpp/extract.js';
import {runIndex, configSignature} from '../lib/symbols/indexer.js';
import {SymbolQuery, boundOutput} from '../lib/symbols/query.js';
import fsSync from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {checkSources} from '../lib/symbols/monitor.js';
import {scopeSignature} from '../lib/symbols/scope.js';
import {discoverSources} from '../lib/symbols/discover.js';
import {getProvider} from '../lib/symbols/providers/index.js';

const files = {
  'Source/Game/Actor.h': `#pragma once
UCLASS()
class GAME_API AActor : public UObject { GENERATED_BODY()
public:
  UFUNCTION() virtual void Tick(float Dt);
  virtual void Hit(int A, int B);
};`,
  'Source/Game/Hero.h': `UCLASS(Blueprintable)
class GAME_API AHero : public AActor, public IDamageable {
  GENERATED_BODY()
public:
  virtual void Tick(float Dt) override;
  virtual void Hit(int A);
  UFUNCTION(BlueprintNativeEvent) void OnHurt(int D);
  void OnHurt_Implementation(int D);
};
class AHeroBoss : public AHero { virtual void Tick(float Dt) override; };`,
  'Source/Game/Damageable.h': `UINTERFACE(MinimalAPI) class UDamageable : public UInterface { GENERATED_BODY() };
class IDamageable { GENERATED_BODY() public: virtual void TakeDamage(int D) = 0; };`,
  'Source/Game/Dup1.h': 'namespace A { class FThing {}; } class FChildA : public A::FThing {};',
  'Source/Other/Dup2.h': 'namespace B { class FThing {}; } class FChildB : public FThing {};',
  'Source/Game/Gen.generated.h': 'class FShouldBeSkipped {};',
  'Source/Game/Mesh.pb.h': 'class FProto {};',
  'Intermediate/X.h': 'class FIgnored {};',
  'Source/Game/Note.txt': 'class FNotHeader {};',
};

async function fixture() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'sym-idx-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(workspace, rel);
    await fs.mkdir(path.dirname(abs), {recursive: true});
    await fs.writeFile(abs, body);
  }
  return {workspace, dbFile: path.join(workspace, 'sym.db')};
}

const options = {sourceDirs: [], excludes: [], callMacros: [], identMacros: []};
let parser;
test.before(async () => { parser = await createCppParser(); });
test.after(() => parser?.delete());

const run = (fx, extra = {}) => runIndex({workspace: fx.workspace, dbFile: fx.dbFile, providerId: 'unreal', options, parser,
  signature: configSignature('unreal', options, PARSER_VERSION), parserVersion: PARSER_VERSION, extract: extractSymbols, ...extra});
const withQuery = (fx, fn) => { const q = new SymbolQuery(fx.dbFile); try { return fn(q); } finally { q.close(); } };

test('metadata check does not read contents; detects missing dirs, touched skipped files and scope migration', async () => {
  const fx = await fixture();
  const job = {workspace: fx.workspace, dbFile: fx.dbFile, providerId: 'unreal', options, signature: configSignature('unreal', options, PARSER_VERSION)};
  try {
    run(fx);
    const original = fsSync.readFileSync;
    try {
      fsSync.readFileSync = () => { throw new Error('metadata checker must never read contents'); }; syncBuiltinESMExports();
      assert.equal(checkSources(job).changed, false);
    } finally { fsSync.readFileSync = original; syncBuiltinESMExports(); }
    const skipped = path.join(fx.workspace, 'Source/Game/Gen.generated.h');
    const now = new Date(Date.now() + 5000); await fs.utimes(skipped, now, now);
    assert.equal(checkSources(job).changed, true); run(fx);
    assert.equal(checkSources(job).changed, false, 'skipped metadata must be refreshed too');
    await fs.mkdir(path.join(fx.workspace, 'Plugins'));
    assert.equal(checkSources(job).changed, true, 'missing directory metadata alone invalidates coverage'); run(fx);
    assert.equal(checkSources(job).changed, false);
    const db = new DatabaseSync(fx.dbFile); db.exec("DELETE FROM meta WHERE key='scope_signature'"); db.close();
    assert.equal(checkSources(job).changed, true, 'legacy snapshot safely migrates');
    const migrated = run(fx); assert.equal(migrated.stats.parsed, 0); assert.equal(migrated.stats.unchanged, 5);
    withQuery(fx, q => assert.equal(q.meta.scope_signature, scopeSignature('unreal', options)));
    assert.equal(checkSources(job).changed, false);
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('scope changes incrementally add/remove while preserving extraction signature and unchanged parses', async () => {
  const fx = await fixture();
  try {
    run(fx);
    const next = {...options, sourceDirs: ['Source/Game'], excludes: []};
    assert.equal(configSignature('unreal', next, PARSER_VERSION), configSignature('unreal', options, PARSER_VERSION));
    assert.notEqual(scopeSignature('unreal', next), scopeSignature('unreal', options));
    const narrowed = run(fx, {options: next});
    assert.deepEqual([narrowed.stats.parsed, narrowed.stats.unchanged, narrowed.stats.removed], [0, 4, 1]);
    const restored = run(fx); assert.deepEqual([restored.stats.parsed, restored.stats.unchanged], [1, 4]);
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('configured symlink/junction roots and ancestors cannot escape; nested links are never followed', async () => {
  const fx = await fixture();
  try {
    await fs.mkdir(path.join(fx.workspace, 'Outside/Nested'), {recursive: true});
    await fs.writeFile(path.join(fx.workspace, 'Outside/Nested/Escape.h'), 'class Escape {};');
    await fs.symlink(path.join(fx.workspace, 'Outside'), path.join(fx.workspace, 'Source/Jump'), 'junction');
    const found = discoverSources(fx.workspace, getProvider('unreal'), options);
    assert.ok(!found.files.some(item => item.path.includes('Escape')));
    for (const sourceDirs of [['Source/Jump'], ['Source/Jump/Nested']]) {
      assert.throws(() => discoverSources(fx.workspace, getProvider('unreal'), {...options, sourceDirs}), /symbolic link/);
      assert.throws(() => run(fx, {options: {...options, sourceDirs}}), /symbolic link/);
    }
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('permission and incomplete scans fail without authorizing deletion or losing the snapshot', async () => {
  const fx = await fixture();
  try {
    run(fx); const before = withQuery(fx, q => q.meta.built_at);
    const original = fsSync.readdirSync;
    try {
      fsSync.readdirSync = (...args) => {
        if (String(args[0]).endsWith('Game')) { const error = new Error('permission fixture'); error.code = 'EACCES'; throw error; }
        return original(...args);
      }; syncBuiltinESMExports();
      const job = {workspace: fx.workspace, dbFile: fx.dbFile, providerId: 'unreal', options, signature: configSignature('unreal', options, PARSER_VERSION)};
      assert.throws(() => checkSources(job), /permission fixture/);
      assert.throws(() => run(fx), /permission fixture/);
    } finally { fsSync.readdirSync = original; syncBuiltinESMExports(); }
    withQuery(fx, q => { assert.equal(q.meta.built_at, before); assert.equal(q.coverage().files, 5); });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('full build indexes sources, skips generated/excluded dirs and records why', async () => {
  const fx = await fixture();
  try {
    const {status, stats} = run(fx);
    assert.equal(status, 'committed');
    assert.equal(stats.parsed, 5, 'only real headers in Source are parsed');
    assert.equal(stats.skipped, 2, '*.generated.h and *.pb.h are recorded as skipped');
    withQuery(fx, q => {
      assert.equal(q.find({name: 'FShouldBeSkipped'}).total, 0);
      assert.equal(q.find({name: 'FIgnored'}).total, 0, 'Intermediate is never entered');
      assert.equal(q.find({name: 'FNotHeader'}).total, 0);
      const cov = q.coverage();
      assert.equal(cov.skippedFiles, 2);
      assert.deepEqual(cov.sourceDirs, ['Source', 'Plugins']);
      assert.deepEqual(cov.missingDirs, ['Plugins'], 'a configured-but-missing directory is reported');
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('progress reports completed work and duration matches committed last_pass', async () => {
  const fx = await fixture();
  try {
    const progress = [];
    const result = run(fx, {onProgress: item => progress.push(item)});
    assert.deepEqual([...new Set(progress.map(item => item.phase))], ['discover', 'parse', 'commit']);
    assert.deepEqual(progress.at(-1), {phase: 'commit', done: 5, total: 5, symbols: result.stats.symbols,
      parsed: 5, elapsedMs: progress.at(-1).elapsedMs});
    assert.ok(progress.every((item, i) => Number.isInteger(item.elapsedMs) && item.elapsedMs >= 0 &&
      (!i || item.elapsedMs >= progress[i - 1].elapsedMs)));
    assert.ok(progress.filter(item => item.phase === 'parse').every(item => item.parsed === item.done), 'fresh pass reports files already parsed');
    assert.ok(result.stats.ms >= progress.at(-1).elapsedMs);
    withQuery(fx, q => assert.equal(JSON.parse(q.meta.last_pass).ms, result.stats.ms));
    const incremental = run(fx);
    withQuery(fx, q => {
      const pass = JSON.parse(q.meta.last_pass);
      assert.equal(pass.ms, incremental.stats.ms);
      assert.deepEqual([pass.parsed, pass.unchanged, pass.removed], [0, 5, 0]);
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('real worker preserves phase switches on a fast/unchanged/empty pass', async () => {
  const fx = await fixture();
  const workerPass = async () => {
    const worker = new Worker(new URL('../lib/symbols/worker.js', import.meta.url));
    const progress = [];
    try {
      const result = await new Promise((resolve, reject) => {
        worker.on('message', message => {
          if (message.type === 'progress') progress.push(message.progress);
          else if (message.type === 'done') resolve(message);
          else if (message.type === 'error') reject(new Error(message.message));
        });
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error(`Worker exited ${code} before done`)));
        worker.postMessage({type: 'run', control: new SharedArrayBuffer(4), job: {workspace: fx.workspace,
          dbFile: fx.dbFile, providerId: 'unreal', options, signature: configSignature('unreal', options, PARSER_VERSION)}});
      });
      assert.equal(result.status, 'committed');
      assert.deepEqual(progress.map(item => item.phase), ['discover', 'parse', 'commit'], 'same-phase messages are throttled, stage changes never are');
      assert.equal(progress.at(-1).done, progress.at(-1).total);
      assert.equal(progress.at(-1).parsed, result.stats.parsed);
      return result;
    } finally { await worker.terminate(); }
  };
  try {
    assert.equal((await workerPass()).stats.parsed, 5);
    assert.equal((await workerPass()).stats.unchanged, 5);
    await fs.rm(path.join(fx.workspace, 'Source'), {recursive: true});
    const empty = await workerPass();
    assert.equal(empty.stats.parsed, 0);
    assert.equal(empty.stats.removed, 7);
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('initialization failure and cancelled empty discovery release database handles', async () => {
  const fx = await fixture();
  try {
    const bad = new DatabaseSync(fx.dbFile);
    bad.exec('CREATE TABLE meta (wrong TEXT)');
    bad.close();
    assert.throws(() => run(fx), /schema_version|column|key/);
    await fs.rm(fx.dbFile, {force: true}); // no retry: failing setup must close its handle
    const result = run(fx, {options: {...options, sourceDirs: ['Missing']}, isCancelled: () => true});
    assert.equal(result.status, 'cancelled');
    assert.ok(Number.isInteger(result.stats.ms) && result.stats.ms >= 0);
    withQuery(fx, q => assert.equal(q.meta.built_at, undefined, 'pre-cancelled pass cannot publish even with no files'));
    await fs.rm(fx.dbFile, {force: true});
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('derived walks the inheritance graph and reports external and ambiguous parents', async () => {
  const fx = await fixture();
  try {
    run(fx);
    withQuery(fx, q => {
      const actor = q.find({name: 'AActor'}).rows[0];
      const direct = q.derived(actor.id, {depth: 1});
      assert.deepEqual(direct.rows.map(r => r.qname), ['AHero']);
      const deep = q.derived(actor.id, {depth: 6});
      assert.deepEqual(deep.rows.map(r => [r.qname, r.level]), [['AHero', 1], ['AHeroBoss', 2]]);
      // AActor's own parent UObject is not in the index: external, never silently dropped.
      const up = q.bases(actor.id);
      assert.equal(up.rows[0].state, 'external');
      assert.equal(q.bases(q.find({name: 'AHero'}).rows[0].id).rows.find(r => r.base.includes('AActor')).state, 'resolved');
      // Two FThing in different namespaces: the unqualified child is ambiguous, the qualified one resolves.
      assert.equal(q.find({name: 'FThing'}).total, 2);
      const a = q.find({name: 'A::FThing'}).rows[0];
      const viaA = q.derived(a.id).rows;
      assert.deepEqual(viaA.map(r => [r.qname, r.certainty]), [['FChildA', 'resolved'], ['FChildB', 'ambiguous']]);
      assert.equal(q.derived(a.id).ambiguousCount, 1);
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('tags, interfaces and override candidates carry evidence', async () => {
  const fx = await fixture();
  try {
    run(fx);
    withQuery(fx, q => {
      assert.deepEqual(q.find({tag: 'UCLASS:Blueprintable'}).rows.map(r => r.qname), ['AHero']);
      assert.deepEqual(q.find({tag: 'UINTERFACE'}).rows.map(r => r.qname), ['UDamageable']);
      const iface = q.find({name: 'IDamageable'}).rows[0];
      const info = q.interfaces(iface.id);
      assert.equal(info.pair[0].qname, 'UDamageable');
      assert.equal(info.pair[0].confirmedUinterface, true);
      assert.deepEqual(info.implementers.map(r => r.qname), ['AHero']);
      const actor = q.find({name: 'AActor'}).rows[0];
      const tick = q.overrides(actor.id, {methodName: 'Tick'});
      assert.deepEqual(tick.rows.map(r => [r.class, r.confidence]), [['AHero', 'high'], ['AHeroBoss', 'high']]);
      // Hit(int,int) vs Hit(int): arity differs, so it is NOT offered as an override candidate.
      assert.equal(q.overrides(actor.id, {methodName: 'Hit'}).rows.length, 0);
      const hero = q.find({name: 'AHero'}).rows[0];
      assert.match(q.overrides(hero.id, {methodName: 'OnHurt'}).note, /does not prove/);
      assert.equal(q.methods(hero.id, {tag: 'UFUNCTION:BlueprintNativeEvent'}).rows[0].name, 'OnHurt');
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('incremental pass: unchanged skipped, edit/delete/rename applied, touch without change not re-parsed', async () => {
  const fx = await fixture();
  try {
    run(fx);
    let pass = run(fx);
    assert.equal(pass.stats.parsed, 0); assert.equal(pass.stats.unchanged, 5);

    const hero = path.join(fx.workspace, 'Source/Game/Hero.h');
    const now = new Date(Date.now() + 5000);
    await fs.utimes(hero, now, now); // same bytes, new mtime
    pass = run(fx);
    assert.equal(pass.stats.parsed, 0, 'identical content is detected by hash');

    await fs.writeFile(hero, files['Source/Game/Hero.h'] + '\nclass AHeroNew : public AActor {};\n');
    pass = run(fx);
    assert.equal(pass.stats.parsed, 1);
    withQuery(fx, q => assert.ok(q.find({name: 'AHeroNew'}).total === 1));

    await fs.rename(path.join(fx.workspace, 'Source/Game/Dup1.h'), path.join(fx.workspace, 'Source/Game/Dup1Renamed.h'));
    await fs.rm(path.join(fx.workspace, 'Source/Other/Dup2.h'));
    pass = run(fx);
    assert.equal(pass.stats.removed, 2); assert.equal(pass.stats.parsed, 1, 'renamed file is parsed under its new path');
    withQuery(fx, q => {
      assert.equal(q.find({name: 'FThing'}).total, 1, 'the deleted file left no stale symbols behind');
      assert.equal(q.find({name: 'FChildB'}).total, 0);
      assert.equal(q.find({name: 'FChildA'}).rows[0].file, 'Source/Game/Dup1Renamed.h');
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('changing macro configuration forces a full re-parse', async () => {
  const fx = await fixture();
  try {
    run(fx);
    const next = {...options, callMacros: ['MY_MACRO']};
    const pass = runIndex({workspace: fx.workspace, dbFile: fx.dbFile, providerId: 'unreal', options: next, parser,
      signature: configSignature('unreal', next, PARSER_VERSION), parserVersion: PARSER_VERSION, extract: extractSymbols});
    assert.equal(pass.stats.parsed, 5);
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('cancelling mid-build rolls back and leaves the previous snapshot readable', async () => {
  const fx = await fixture();
  try {
    run(fx);
    const before = withQuery(fx, q => q.coverage().builtAt);
    await fs.writeFile(path.join(fx.workspace, 'Source/Game/Extra.h'), 'class FExtra {};');
    let polls = 0;
    const result = run(fx, {isCancelled: () => ++polls > 2});
    assert.equal(result.status, 'cancelled');
    withQuery(fx, q => {
      assert.equal(q.coverage().builtAt, before, 'cancelled pass must not publish');
      assert.equal(q.find({name: 'FExtra'}).total, 0);
      assert.equal(q.find({name: 'AHero'}).total, 1, 'previous snapshot intact');
    });
    assert.equal(run(fx).status, 'committed');
    withQuery(fx, q => assert.equal(q.find({name: 'FExtra'}).total, 1));
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('queries are bounded: limits, depth and inline byte budget', async () => {
  const fx = await fixture();
  try {
    const many = Array.from({length: 260}, (_, i) => `class AKid${i} : public AActor {};`).join('\n');
    await fs.writeFile(path.join(fx.workspace, 'Source/Game/Kids.h'), many);
    run(fx);
    withQuery(fx, q => {
      const actor = q.find({name: 'AActor'}).rows[0];
      const page = q.derived(actor.id, {limit: 5000});
      assert.equal(page.rows.length, 200, 'limit is clamped to the maximum');
      assert.equal(page.truncated, true); assert.ok(page.total > 200);
      assert.equal(q.derived(actor.id, {limit: 10, offset: 10}).rows.length, 10);
      assert.equal(q.derived(actor.id, {depth: 99}).depthLimit, 6);
      const bounded = boundOutput({rows: page.rows, total: page.total}, 4000);
      assert.ok(bounded.bytes <= 4000 && bounded.payload.truncated === true && bounded.trimmed > 0);
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

test('files with parse errors are counted, not hidden', async () => {
  const fx = await fixture();
  try {
    await fs.writeFile(path.join(fx.workspace, 'Source/Game/Broken.h'), 'class FBroken : public { int ;\nclass FStill : public FOk {};');
    run(fx);
    withQuery(fx, q => {
      assert.ok(q.coverage().filesWithParseErrors >= 1);
      assert.equal(q.find({name: 'FStill'}).rows[0].fileHasParseErrors, true);
    });
  } finally { await fs.rm(fx.workspace, {recursive: true, force: true}); }
});

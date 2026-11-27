/**
 * `symbolIndex` host service.
 *
 * Lifecycle per workspace:
 *   disabled  -> policy.symbols.enabled is false (nothing is ever parsed)
 *   not-ready -> enabled, no database yet (a query says so; it is NOT "no results")
 *   building  -> a worker pass is running (first build: no snapshot to serve yet)
 *   ready     -> a committed snapshot exists
 *   stale     -> ready, but files or configuration changed since the build
 *
 * First builds are manual. Optional worker-only metadata polling can refresh a
 * committed snapshot; mutations only mark stale/request a check. A query never waits for a build
 * and never starts one; callers cancel their own wait, not the shared build.
 *
 * @module @local/dsh-search-index/symbols/service
 */
import {Service} from '@deepseek-ai/cordis';
import {Worker} from 'node:worker_threads';
import {existsSync} from 'node:fs';
import {mkdir, rm, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {domainDir, workspaceHash} from '../store.js';
import {normalizeRoot, rootKey} from '../root-policy.js';
import {waitFor} from '../async.js';
import {getProvider} from './providers/index.js';
import {configSignature} from './indexer.js';
import {scopeSignature} from './scope.js';
import {PARSER_VERSION} from './cpp/parser.js';
import {SymbolQuery} from './query.js';
import {DEFAULT_SYMBOLS} from '../policies.js';

const WORKER_URL = new URL('./worker.js', import.meta.url);
const MONITOR_URL = new URL('./monitor-worker.js', import.meta.url);
const MUTATING_TOOLS = ['write', 'edit']; // read-only shell results are not evidence of mutation

export const symbolDir = () => join(domainDir(), 'symbols');
export const symbolDbFile = workspace => join(symbolDir(), `${workspaceHash(workspace)}.sqlite`);

export class SymbolIndexService extends Service {
  static inject = ['searchIndexPolicies', 'searchIndex'];
  states = new Map();
  stopped = false;

  constructor(ctx, config = {}) {
    super(ctx, 'symbolIndex');
    this.buildTimeoutMs = config.buildTimeoutMs ?? 30 * 60 * 1000;
    this.workerUrl = config.workerUrl ?? WORKER_URL;
    this.monitorWorkerUrl = config.monitorWorkerUrl ?? MONITOR_URL;
    this.autoPollMs = config.autoPollMs ?? 30000;
    this.autoDebounceMs = config.autoDebounceMs ?? 2000;
    ctx.effect(() => async () => {
      this.stopped = true;
      const pending = [];
      for (const state of this.states.values()) {
        pending.push(this.stopAuto(state));
        if (state.reconciling) pending.push(state.reconciling);
        this.abortBuild(state, new Error('Symbol index service disposed'));
        if (state.building) pending.push(state.building.catch(() => {}));
      }
      await Promise.all(pending);
      this.states.clear();
    }, 'symbol-index.lifecycle');
    ctx.on('tools/result', (exec, result) => {
      if (!MUTATING_TOOLS.includes(exec.name)) return;
      if (result?.isError) return;
      const current = exec.agent ? ctx.get('workingDirectory')?.get(exec.agent.session) ?? exec.agent.session?.cwd : undefined;
      if (current) this.markChanged(current);
    });
    // Policies are loaded before this injected service; opening Settings is not required.
    queueMicrotask(() => {
      if (this.stopped) return;
      for (const workspace of ctx.searchIndexPolicies.list()) this.reconcilePolicy(workspace).catch(() => {});
    });
  }

  state(workspace) {
    if (this.stopped) throw new Error('Symbol index service disposed');
    const key = rootKey(workspace);
    let state = this.states.get(key);
    if (!state) {
      state = {workspace: normalizeRoot(workspace), changed: false, revision: 0, epoch: 0,
        auto: {enabled: false, state: 'off', lastCheckedAt: null, nextUpdateAt: null, lastError: null, pauseReason: null}};
      this.states.set(key, state);
    }
    return state;
  }

  policy(workspace) {
    const symbols = this.ctx.searchIndex.policyFor(workspace).symbols ?? DEFAULT_SYMBOLS;
    return {...DEFAULT_SYMBOLS, ...symbols};
  }
  enabled(workspace) { const p = this.policy(workspace); return p.enabled && !!p.provider && !!getProvider(p.provider); }

  signatureFor(workspace) {
    const p = this.policy(workspace);
    return configSignature(p.provider, {callMacros: p.callMacros, identMacros: p.identMacros}, PARSER_VERSION);
  }

  scopeFor(workspace) {
    const p = this.policy(workspace);
    return scopeSignature(p.provider, {sourceDirs: p.sourceDirs, excludes: [...this.ctx.searchIndex.excludesFor(workspace)]});
  }

  hasSnapshot(state) {
    if (!existsSync(symbolDbFile(state.workspace))) return false;
    let query;
    try { query = new SymbolQuery(symbolDbFile(state.workspace)); return !!query.meta.built_at; }
    catch { return false; } finally { query?.close(); }
  }

  autoActive(state) { return !this.stopped && !state.clearing && state.auto.enabled && this.enabled(state.workspace); }

  clearPending(state) {
    clearTimeout(state.debounceTimer); state.debounceTimer = undefined;
    state.pendingFingerprint = undefined; state.auto.nextUpdateAt = null;
  }

  stopCheck = (state) => {
    const checking = state.checking;
    const worker = state.checkWorker;
    return Promise.all([worker?.terminate().catch(() => {}), checking?.catch(() => {})]);
  }

  stopAuto = (state) => {
    state.epoch++;
    clearTimeout(state.pollTimer); state.pollTimer = undefined;
    this.clearPending(state); state.checkAgain = false;
    return this.stopCheck(state);
  }

  /** Called after policy persistence; invalidates old callbacks synchronously, waits for old worker cleanup. */
  reconcilePolicy(workspace) {
    const state = this.state(workspace), policy = this.policy(workspace);
    const key = JSON.stringify([policy.enabled, policy.autoUpdate, policy.provider,
      policy.provider ? this.signatureFor(workspace) : null, policy.provider ? this.scopeFor(workspace) : null]);
    if (state.policyKey === key) return state.reconciling ?? Promise.resolve();
    state.policyKey = key;
    const cleanup = this.stopAuto(state), epoch = state.epoch;
    state.auto.enabled = !!policy.autoUpdate;
    state.auto.lastError = null; state.auto.pauseReason = null;
    state.suppressedFingerprint = undefined; state.pauseNext = false;
    state.auto.state = this.autoActive(state) ? this.hasSnapshot(state) ? 'idle' : 'waiting-first-build' : 'off';
    const stopBuild = !this.enabled(workspace) || (!this.autoActive(state) && state.buildOrigin === 'auto');
    if (stopBuild && state.building) this.abortBuild(state, undefined);
    const operation = (async () => {
      await cleanup;
      if (stopBuild) await state.building?.catch(() => {});
    })().finally(() => {
      if (state.reconciling === operation) state.reconciling = undefined;
      if (!this.stopped && state.epoch === epoch && this.autoActive(state)) this.requestCheck(workspace);
    });
    state.reconciling = operation;
    return operation;
  }

  pollLater(state) {
    if (!this.autoActive(state) || !this.hasSnapshot(state)) return;
    clearTimeout(state.pollTimer);
    const epoch = state.epoch;
    state.pollTimer = setTimeout(() => {
      state.pollTimer = undefined;
      if (epoch === state.epoch && this.autoActive(state)) this.requestCheck(state.workspace);
    }, this.autoPollMs);
    state.pollTimer.unref?.();
  }

  /** Mutations may advance a metadata check, but never force parsing an unchanged batch. */
  markChanged(workspace) {
    const state = this.state(workspace); state.changed = true; state.revision++;
    this.requestCheck(workspace);
  }

  requestCheck(workspace) {
    const state = this.state(workspace);
    if (!this.autoActive(state)) return;
    if (state.reconciling) { state.checkAgain = true; return; }
    if (state.building || state.checking) { state.checkAgain = true; return; }
    if (!this.hasSnapshot(state)) { state.auto.state = 'waiting-first-build'; return; }
    clearTimeout(state.pollTimer); state.pollTimer = undefined;
    state.checkAgain = false;
    const epoch = state.epoch, revision = state.revision, p = this.policy(workspace);
    state.auto.state = 'checking';
    const operation = (async () => {
      let worker;
      try {
        worker = new Worker(this.monitorWorkerUrl); state.checkWorker = worker;
        const result = await new Promise((resolve, reject) => {
          worker.once('message', message => message.type === 'error' ? reject(new Error(message.message)) : resolve(message));
          worker.once('error', reject);
          worker.once('exit', code => reject(new Error(`Symbol monitor exited (${code}) before finishing`)));
          worker.postMessage({job: {workspace: state.workspace, dbFile: symbolDbFile(workspace), providerId: p.provider,
            signature: this.signatureFor(workspace), options: {sourceDirs: p.sourceDirs, excludes: [...this.ctx.searchIndex.excludesFor(workspace)]}}});
        });
        if (epoch !== state.epoch || !this.autoActive(state)) return;
        state.auto.lastCheckedAt = Date.now();
        if (!state.auto.pauseReason) state.auto.lastError = null;
        if (!result.snapshot) { state.auto.state = 'waiting-first-build'; return; }
        state.lastFingerprint = result.fingerprint;
        if (!result.changed) {
          if (state.revision === revision) state.changed = false;
          if (state.pauseNext) { state.suppressedFingerprint = result.fingerprint; state.pauseNext = false; }
          this.clearPending(state);
          state.auto.state = state.auto.pauseReason ? 'paused' : 'idle';
          return;
        }
        state.changed = true;
        if (state.pauseNext) { state.suppressedFingerprint = result.fingerprint; state.pauseNext = false; }
        if (state.suppressedFingerprint === result.fingerprint) { state.auto.state = 'paused'; return; }
        state.suppressedFingerprint = undefined; state.auto.pauseReason = null;
        if (state.pendingFingerprint !== result.fingerprint) {
          this.clearPending(state);
          state.pendingFingerprint = result.fingerprint;
          state.auto.nextUpdateAt = Date.now() + this.autoDebounceMs;
          state.debounceTimer = setTimeout(() => {
            state.debounceTimer = undefined;
            if (epoch !== state.epoch || !this.autoActive(state)) return;
            if (state.checking) { state.checking.finally(() => this.runAuto(state, epoch)).catch(() => {}); }
            else this.runAuto(state, epoch);
          }, this.autoDebounceMs);
          state.debounceTimer.unref?.();
        }
        state.auto.state = 'scheduled';
      } catch (error) {
        if (epoch === state.epoch && this.autoActive(state)) {
          // An incomplete scan cannot authorize a deletion pass, including a previously scheduled pass.
          this.clearPending(state); state.auto.lastError = String(error.message ?? error);
          state.auto.state = state.auto.pauseReason ? 'paused' : 'idle';
        }
      } finally { await worker?.terminate().catch(() => {}); }
    })().finally(() => {
      if (state.checking === operation) { state.checking = undefined; state.checkWorker = undefined; }
      if (epoch !== state.epoch || !this.autoActive(state)) return;
      if (state.checkAgain) this.requestCheck(workspace); else this.pollLater(state);
    });
    state.checking = operation; operation.catch(() => {});
  }

  runAuto(state, epoch) {
    if (epoch !== state.epoch || !this.autoActive(state) || state.building || !state.pendingFingerprint) return;
    const fingerprint = state.pendingFingerprint;
    this.clearPending(state); state.buildFingerprint = fingerprint;
    this.startBuild(state.workspace, undefined, 'auto').catch(() => {});
  }

  /**
   * Ask the worker to stop. It polls the control word between files, rolls back
   * and closes its database itself. Only if it has not exited after a grace
   * period is it terminated hard (a hard stop mid-transaction is recoverable
   * because SQLite rolls back from the WAL on the next open).
   */
  // Bound field: Cordis invokes service methods through a Proxy (private-brand
  // methods fail there); lifecycle and timeout cancellation share this helper.
  abortBuild = (state, reason, graceMs = 2000) => {
    if (state.control) Atomics.store(state.control, 0, 1);
    const worker = state.worker;
    if (worker && !state.terminating) {
      state.terminating = setTimeout(() => { worker.terminate().catch(() => {}); }, graceMs);
      state.terminating.unref?.();
    }
    state.abortReason ??= reason; // an explicit cancel must not hide an earlier timeout/disposal error
  }

  /** Snapshot description without opening a worker. */
  async status(workspace) {
    const state = this.state(workspace);
    this.reconcilePolicy(workspace).catch(() => {}); // status never waits for a metadata/build worker
    const policy = this.policy(workspace);
    const file = symbolDbFile(workspace);
    const base = {workspace: state.workspace, enabled: this.enabled(workspace), provider: policy.provider || null, building: !!state.building,
      progress: state.progress ? {...state.progress, elapsedMs: state.startedClock != null ? Math.max(0, Math.round(performance.now() - state.startedClock)) : state.progress.elapsedMs} : null,
      startedAt: state.startedAt ?? null, lastError: state.lastError ?? null, autoUpdate: {...state.auto}};
    if (!base.enabled) return {...base, state: 'disabled'};
    let query;
    if (existsSync(file)) {
      try { query = new SymbolQuery(file); } catch (error) { return {...base, state: 'not-ready', lastError: String(error.message ?? error)}; }
    }
    if (!query) return {...base, state: state.building ? 'building' : 'not-ready'};
    try {
      const meta = query.meta;
      if (!meta.built_at) return {...base, state: state.building ? 'building' : 'not-ready'};
      const configChanged = meta.signature !== this.signatureFor(workspace) || meta.scope_signature !== this.scopeFor(workspace);
      const stale = state.changed || configChanged;
      return {...base, state: state.building ? 'updating' : stale ? 'stale' : 'ready', snapshot: {builtAt: meta.built_at, ...query.coverage(),
        lastPass: JSON.parse(meta.last_pass ?? '{}'), configChanged}};
    } finally { query.close(); }
  }

  /**
   * Run `fn(query)` against the committed snapshot. Throws a coded error when
   * the index is disabled or has never been built, so callers can distinguish
   * "not ready" from an empty result.
   */
  async withSnapshot(workspace, fn, signal) {
    signal?.throwIfAborted();
    const status = await this.status(workspace);
    if (status.state === 'disabled') throw coded('symbol-index/disabled', 'The source symbol index is not enabled for this workspace. Enable it in Settings > Search index and choose a project type.');
    if (status.state === 'not-ready' || (status.state === 'building' && !status.snapshot)) {
      throw coded('symbol-index/not-ready', status.state === 'building' ? 'The first symbol index build is still running. This is not an empty result; retry when it finishes.'
        : 'The symbol index has not been built yet. Build it from Settings > Search index (or symbol_index action=build). This is not an empty result.');
    }
    const query = new SymbolQuery(symbolDbFile(workspace));
    try { return {value: await fn(query), status}; } finally { query.close(); }
  }

  /** Start (or join) the manual build. Resolves when the pass commits or is cancelled. */
  build(workspace, signal) {
    signal?.throwIfAborted();
    const state = this.state(workspace);
    state.suppressedFingerprint = undefined; state.pauseNext = false;
    state.auto.pauseReason = null; state.auto.lastError = null;
    this.clearPending(state);
    return this.startBuild(workspace, signal, 'manual');
  }

  startBuild(workspace, signal, origin) {
    signal?.throwIfAborted();
    const state = this.state(workspace);
    if (!this.enabled(workspace)) return Promise.reject(coded('symbol-index/disabled', 'The source symbol index is not enabled for this workspace.'));
    if (state.clearing) return Promise.reject(coded('symbol-index/clearing', 'The source symbol index is being cleared.'));
    if (state.building) return waitFor(state.building, signal);
    // Publish the shared build immediately, but wait for any metadata worker to release SQLite before starting its worker.
    state.epoch++;
    const checking = this.stopCheck(state);
    clearTimeout(state.pollTimer); state.pollTimer = undefined;
    const policy = this.policy(workspace);
    const provider = getProvider(policy.provider);
    state.buildOrigin = origin;
    if (this.autoActive(state)) { state.auto.state = 'updating'; state.auto.lastError = null; }
    const revision = state.revision;
    const control = new Int32Array(new SharedArrayBuffer(4));
    const excludes = [...this.ctx.searchIndex.excludesFor(workspace)];
    const job = {workspace: state.workspace, dbFile: symbolDbFile(workspace), providerId: provider.id,
      options: {sourceDirs: policy.sourceDirs, excludes, callMacros: policy.callMacros, identMacros: policy.identMacros},
      signature: this.signatureFor(workspace)};
    // Publish state before the first await: cancel/dispose may race directory setup.
    state.lastError = undefined;
    state.startedAt = Date.now();
    state.startedClock = performance.now();
    state.progress = {phase: 'discover', done: 0, total: 0, symbols: 0, parsed: 0, elapsedMs: 0};
    state.control = control;
    const operation = (async () => {
      let worker;
      const timer = setTimeout(() => this.abortBuild(state, new Error(`Symbol index build exceeded ${this.buildTimeoutMs} ms`)), this.buildTimeoutMs);
      try {
        await checking;
        await mkdir(symbolDir(), {recursive: true});
        if (Atomics.load(control, 0)) {
          if (state.abortReason) throw state.abortReason;
          return {status: 'cancelled', stats: {ms: Math.max(0, Math.round(performance.now() - state.startedClock))}};
        }
        worker = new Worker(this.workerUrl);
        state.worker = worker;
        return await new Promise((resolve, reject) => {
          worker.on('message', message => {
            if (message.type === 'progress') state.progress = message.progress;
            else if (message.type === 'done') state.abortReason ? reject(state.abortReason) : resolve(message);
            else if (message.type === 'error') reject(state.abortReason ?? new Error(message.message));
          });
          worker.once('error', error => reject(state.abortReason ?? error));
          worker.once('exit', code => reject(state.abortReason ?? new Error(`Symbol worker exited (${code}) before finishing`)));
          worker.postMessage({type: 'run', job, control: control.buffer});
        });
      } finally {
        clearTimeout(timer);
        clearTimeout(state.terminating);
        state.terminating = undefined;
        // Awaited: the worker owns the SQLite handle, and the file must be releasable once we return.
        await worker?.terminate().catch(() => {});
        state.abortReason = undefined;
      }
    })();
    const settled = operation.then(result => {
      if (result.status === 'committed') state.changed = state.revision !== revision;
      else if (this.autoActive(state)) {
        state.auto.pauseReason = 'cancelled';
        state.suppressedFingerprint = state.buildFingerprint ?? state.suppressedFingerprint;
        state.pauseNext = !state.suppressedFingerprint;
      }
      return {status: result.status, stats: result.stats, rssMB: result.rssMB};
    }, error => {
      state.lastError = String(error.message ?? error);
      if (this.autoActive(state)) {
        state.auto.lastError = state.lastError; state.auto.pauseReason = 'failed';
        state.suppressedFingerprint = state.buildFingerprint ?? state.suppressedFingerprint;
        state.pauseNext = !state.suppressedFingerprint;
      }
      throw error;
    })
      .finally(() => { if (state.building === settled) {
        state.building = undefined; state.worker = undefined; state.control = undefined;
        state.progress = undefined; state.startedAt = undefined; state.startedClock = undefined;
        state.buildOrigin = undefined; state.buildFingerprint = undefined;
        if (this.autoActive(state)) {
          state.auto.state = state.auto.pauseReason ? 'paused' : this.hasSnapshot(state) ? 'idle' : 'waiting-first-build';
          // Always check after completion: external changes during discovery/parsing may not emit a tool event.
          this.requestCheck(workspace);
        }
      } });
    settled.catch(() => {}); // a handled base promise even if every waiter gives up
    state.building = settled;
    return waitFor(settled, signal);
  }

  /** Explicit cancel; the previous snapshot stays. */
  async cancel(workspace) {
    const state = this.state(workspace);
    const active = !!(state.building || state.pendingFingerprint || state.checking);
    if (!active) return false;
    const fingerprint = state.pendingFingerprint ?? state.buildFingerprint ?? (state.building || state.checking ? undefined : state.lastFingerprint);
    const cleanup = this.stopAuto(state);
    if (this.autoActive(state)) {
      state.auto.pauseReason = 'cancelled'; state.auto.state = 'paused';
      state.suppressedFingerprint = fingerprint; state.pauseNext = !fingerprint;
    }
    if (state.building) this.abortBuild(state, undefined);
    await cleanup;
    await state.building?.catch(() => {});
    if (this.autoActive(state)) this.pollLater(state);
    return true;
  }

  /** Delete the database and its WAL files for one workspace. */
  async clear(workspace) {
    const state = this.state(workspace);
    state.clearing = true;
    try {
      await this.stopAuto(state);
      await state.reconciling;
      if (state.building) { this.abortBuild(state, undefined); await state.building.catch(() => {}); }
      const file = symbolDbFile(workspace);
      for (const suffix of ['', '-wal', '-shm']) await rm(file + suffix, {force: true});
      state.changed = false; state.lastError = undefined;
      state.suppressedFingerprint = undefined; state.pauseNext = false;
      state.auto.pauseReason = null; state.auto.lastError = null;
      state.auto.state = state.auto.enabled && this.enabled(workspace) ? 'waiting-first-build' : 'off';
    } finally { state.clearing = false; }
  }

  async sizeBytes(workspace) {
    const file = symbolDbFile(workspace);
    let total = 0;
    for (const suffix of ['', '-wal']) { try { total += (await stat(file + suffix)).size; } catch { /* absent */ } }
    return total;
  }
}

function coded(code, message) { const error = new Error(message); error.code = code; return error; }

export default SymbolIndexService;

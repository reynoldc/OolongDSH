/**
 * `symbol_query` and `symbol_index`: agent-facing half of the source symbol index.
 *
 * Both are registered in the same scopes as `glob`/`grep` (standard / UE presets),
 * never globally. A workspace with the index disabled still sees the tools; they
 * answer with an explicit "not enabled" error rather than an empty result.
 *
 * @module @local/dsh-search-index/symbols/tool
 */
import {LIMITS, boundOutput} from './query.js';
import {resolve,isAbsolute} from 'node:path';
import {markSearch} from '../analytics-evidence.js';
import {normalizeRoot,rootKey} from '../root-policy.js';
import {isInsideRoot} from '../pattern.js';

/** Scope of the OPEN query database, not current policy or returned candidates.
 * Missing/non-directory roots were captured by discovery in this same snapshot.
 */
function snapshotScope(workspace,coverage){
  const missing=new Set((coverage.missingDirs??[]).filter(value=>typeof value==='string').map(value=>rootKey(resolve(workspace,value))));
  return (coverage.sourceDirs??[]).filter(value=>typeof value==='string'&&value.length>0&&value.length<=260&&!/[\x00-\x1f*?{}\[\]!]/.test(value)&&!isAbsolute(value)&&!value.split(/[\\/]+/).some(part=>part==='..'))
    .map(value=>normalizeRoot(resolve(workspace,value))).filter(path=>isInsideRoot(path,workspace)&&!missing.has(rootKey(path)));
}
const queryTotal=data=>Number.isSafeInteger(data.total)&&data.total>=0?data.total:Array.isArray(data.rows)?data.rows.length:undefined;

const defineToolFrom = async () => (await import('@deepseek-ai/dsh-tools')).defineTool;

const QUERY_ACTIONS = ['find', 'bases', 'derived', 'interfaces', 'methods', 'overrides'];

const fmtSym = s => `${s.qname} [${s.kind}] ${s.file}:${s.line}${s.condition ? ` (#if ${s.condition})` : ''}${s.template ? ' template' : ''}${s.fileHasParseErrors ? ' (file has parse errors)' : ''}`;

/** Compact, reproducible text for the model. Structured data stays in the tool result. */
export function renderQuery(result) {
  const lines = [];
  const status = result.status;
  const head = [`index: ${status.state}${status.snapshot ? ` (built ${status.snapshot.builtAt}, ${status.snapshot.files} files, ${status.snapshot.symbols} symbols)` : ''}`];
  if (status.state === 'stale') head.push('NOTE: files or settings changed since the last build; results may be outdated. Verify locations in the source.');
  if (status.state === 'updating') head.push('NOTE: a rebuild is running; this answer comes from the previous snapshot.');
  const cov = status.snapshot;
  if (cov && (cov.filesWithParseErrors || cov.skippedFiles || cov.missingDirs?.length)) {
    head.push(`coverage: ${cov.filesWithParseErrors} files with parse errors, ${cov.skippedFiles} skipped${cov.missingDirs?.length ? `, missing dirs: ${cov.missingDirs.join(', ')}` : ''}`);
  }
  lines.push(...head, '');
  const p = result.data;
  switch (result.action) {
    case 'find':
      lines.push(`${p.total} symbol(s)${p.total > 1 && p.rows.length > 1 && !p.rows.every(r => r.qname === p.rows[0].qname) ? ' - several candidates, pick one by qname/file' : ''}:`, ...p.rows.map(fmtSym));
      break;
    case 'bases':
      lines.push(`bases of ${p.target}:`);
      for (const r of p.rows) lines.push(`${'  '.repeat(r.level - 1)}- ${r.base} (${r.access ?? '?'}) -> ${r.state}${r.candidates.map(c => ` ${fmtSym(c)}`).join(';')}`);
      if (!p.rows.length) lines.push('(no base clause)');
      break;
    case 'derived':
      lines.push(`${p.total} derived from ${p.target.qname} (depth<=${p.depthLimit})${p.ambiguousCount ? `, ${p.ambiguousCount} via an ambiguous parent name` : ''}:`,
        ...p.rows.map(r => `L${r.level} ${fmtSym(r)} via ${r.via}${r.certainty === 'ambiguous' ? ' [ambiguous parent]' : ''}`));
      break;
    case 'interfaces':
      lines.push(`${p.target.qname}: ${p.uinterface ? 'UINTERFACE-backed' : 'no UINTERFACE evidence'}`,
        ...p.pair.map(x => `pair candidate: ${fmtSym(x)} UINTERFACE=${x.confirmedUinterface}`),
        `${p.total} implementer(s):`, ...p.implementers.map(fmtSym), p.note);
      break;
    case 'methods':
      lines.push(`${p.total} member(s) of ${p.target}:`, ...p.rows.map(m => `L${m.line} ${m.signature}${m.tags.length ? ' ' + m.tags.map(t => t.kind).join('+') : ''}${m.override ? ' [override]' : m.virtual ? ' [virtual]' : ''}${m.condition ? ` (#if ${m.condition})` : ''}`));
      break;
    case 'overrides':
      lines.push(`declared: ${p.declaredIn ? `${p.declaredIn.signature} (L${p.declaredIn.line})` : 'not found on the target class'}`,
        `${p.total} candidate(s):`, ...p.rows.map(r => `${r.confidence.toUpperCase()} ${r.class} ${r.file}:${r.line}  ${r.signature}  [${r.evidence.join(', ')}]${r.certainty === 'ambiguous' ? ' [ambiguous parent]' : ''}`), p.note);
      break;
    default: break;
  }
  if (p.truncated || p.outputTrimmed) lines.push('', `(truncated: ${p.outputTrimmed ? `${p.outputTrimmed} rows trimmed for size; ` : ''}use offset/limit to page. This is not the complete set.)`);
  return lines.join('\n');
}

export function describeStatus(status) {
  const lines = [`Workspace: ${status.workspace}`, `State: ${status.state}`];
  if (status.provider) lines.push(`Project type: ${status.provider}`);
  if (status.state === 'disabled') lines.push('The source symbol index is off. Enable it in Settings > Search index and choose a project type.');
  if (status.state === 'not-ready') lines.push('Enabled but never built. Run symbol_index action=build (can take about a minute on a large project).');
  const s = status.snapshot;
  if (s) {
    lines.push(`Built: ${s.builtAt}`, `Dirs: ${s.sourceDirs.join(', ')}${s.missingDirs.length ? `  (missing: ${s.missingDirs.join(', ')})` : ''}`,
      `Files parsed: ${s.files}; skipped: ${s.skippedFiles}; failed: ${s.failedFiles}; with parse errors: ${s.filesWithParseErrors}`, `Symbols: ${s.symbols}`);
    if (s.configChanged) lines.push('Settings changed since the build: rebuild to apply them.');
  }
  if (status.building) lines.push(`Build running${status.progress ? `: ${status.progress.done}/${status.progress.total} files` : ''}.`);
  if (status.lastError) lines.push(`Last error: ${status.lastError}`);
  return lines.join('\n');
}

export async function applySymbolTools(ctx) {
  const defineTool = await defineToolFrom();
  const workdirOf = async exec => (exec.agent === undefined ? process.cwd() : await ctx.workingDirectory.ensure(exec.agent, exec.signal));
  const svc = () => {
    const service = ctx.get('symbolIndex');
    if (!service) throw new Error('The symbol index service is not loaded in this Host.');
    return service;
  };

  ctx.tools.register(defineTool({
    name: 'symbol_query',
    description:
      'For C++/Unreal class/struct/enum location in unknown files and structural relationships, use this syntax-level index before project-wide grep. ' +
      'Read returned file:line in the source before analysis or edits; known files can be read directly. ' +
      'Use grep for function bodies, call sites, strings, logs or content outside index coverage, without repeating queries for already located unchanged targets. Actions: ' +
      '`find` (symbol by short or qualified name, optionally filtered by kind/namespace/tag such as UCLASS:Blueprintable); ' +
      '`bases` (parents, with resolved/external/ambiguous state); `derived` (direct and indirect subclasses); ' +
      '`interfaces` (UINTERFACE/I-class pairing and implementers); `methods` (member declarations); ' +
      '`overrides` (candidate overriding methods in derived classes, with evidence and confidence). ' +
      'For every action except `find`, pass `symbol` as a qualified name; if several symbols share a name the call returns the candidates to pick from (use `file` to choose). ' +
      'Results are syntactic candidates, not compiler-verified: they name the source file and line to read next. ' +
      'On `disabled`/`not-ready`, explain and fall back to glob/grep; build only on user request. ' +
      'Missing, unresolved or ambiguous results allow scoped fallback; no match applies only to indexed directories. ' +
      '`stale`/`updating` results can locate candidates but require current-source verification. Use `symbol_index` to inspect or explicitly build it.',
    parameters: {
      action: {type: 'string', required: true, enum: QUERY_ACTIONS, description: 'Which query to run.'},
      symbol: {type: 'string', description: 'Class/struct/enum name (qualified for disambiguation). Required by every action except find, where it is the search name.'},
      file: {type: 'string', description: 'Workspace-relative file to choose between same-named symbols.'},
      method: {type: 'string', description: 'Method name; required by `overrides`, optional filter for `methods`.'},
      kind: {type: 'string', enum: ['class', 'struct', 'enum'], description: 'find: restrict by symbol kind.'},
      namespace: {type: 'string', description: 'find: restrict to a namespace (prefix match).'},
      tag: {type: 'string', description: 'Reflection macro filter, e.g. `UCLASS`, `UCLASS:Blueprintable`, `UINTERFACE`, `UFUNCTION:BlueprintCallable`.'},
      depth: {type: 'number', description: `bases/derived/overrides inheritance depth, 1-${LIMITS.maxDepth}. Default 1.`},
      limit: {type: 'number', description: `Rows to return, 1-${LIMITS.maxLimit}. Default ${LIMITS.defaultLimit}.`},
      offset: {type: 'number', description: 'Rows to skip, for paging.'},
    },
    timeoutMs: 30_000,
    isConcurrencySafe: () => true,
    output: {
      schema: {type: 'object', additionalProperties: false, properties: {
        action: {type: 'string', required: true}, text: {type: 'string', required: true}, state: {type: 'string', required: true},
        total: {type: 'number'}, truncated: {type: 'boolean'}, candidates: {type: 'array', items: {type: 'string'}},
      }},
      render: (_args, value) => [{type: 'text', text: value.text}],
    },
    async execute(args, exec) {
      if (!QUERY_ACTIONS.includes(args.action)) throw new Error(`action must be one of ${QUERY_ACTIONS.join(', ')}`);
      const workdir = await workdirOf(exec);
      markSearch(exec,{workspace:workdir});
      let out;
      try { out = await svc().withSnapshot(workdir, q => {
        // Only entering this callback proves a snapshot query. Even a later
        // validation failure/cancellation retains intent, not successful usage.
        markSearch(exec,{source:'symbols'});
        const coverage=q.coverage();
        markSearch(exec,{scopePaths:snapshotScope(workdir,coverage),symbolProvider:coverage.provider,snapshotBuiltAt:coverage.builtAt});
        const common = {limit: args.limit, offset: args.offset, depth: args.depth};
        if (args.action === 'find') {
          if (!args.symbol && !args.tag && !args.kind && !args.namespace) throw new Error('find needs symbol, tag, kind or namespace');
          return {data: q.find({name: args.symbol, kind: args.kind, namespace: args.namespace, tag: args.tag, ...common})};
        }
        if (!args.symbol) throw new Error(`${args.action} needs a symbol`);
        const found = q.find({name: args.symbol, limit: LIMITS.maxCandidates}).rows.filter(r => !args.file || r.file === args.file.replace(/\\/g, '/'));
        const unique = new Map(found.map(r => [`${r.qname}@${r.file}`, r]));
        const choices = [...unique.values()];
        if (choices.length === 0) return {missing: true};
        if (choices.length > 1) return {ambiguous: choices};
        const target = choices[0];
        if (args.action === 'bases') return {data: {target: target.qname, ...q.bases(target.id, common)}};
        if (args.action === 'derived') return {data: q.derived(target.id, common)};
        if (args.action === 'interfaces') return {data: q.interfaces(target.id, common)};
        if (args.action === 'methods') return {data: {target: target.qname, ...q.methods(target.id, {name: args.method, tag: args.tag, ...common})}};
        if (!args.method) throw new Error('overrides needs `method`');
        return {data: q.overrides(target.id, {methodName: args.method, limit: args.limit, depth: args.depth})};
      }, exec.signal); } catch(error) {
        // Coded service failures are explicit evidence; rendered error prose is
        // never parsed to infer index use, state or arbitrary failure reasons.
        const state={'symbol-index/disabled':'disabled','symbol-index/not-ready':'not-ready'}[error?.code];
        if(state)markSearch(exec,{symbolState:state,reason:error.code});
        throw error;
      }
      const {value, status} = out;
      markSearch(exec,{symbolState:status.state});
      if(value.missing)markSearch(exec,{total:0});
      if (value.missing) return {action: args.action, state: status.state, total: 0, text: `index: ${status.state}\n\nNo symbol named "${args.symbol}" in the index. This is a negative result for the indexed directories only; check coverage with symbol_index action=status.`};
      if (value.ambiguous) {
        const list = value.ambiguous.map(fmtSym);
        markSearch(exec,{total:list.length});
        return {action: args.action, state: status.state, total: list.length, candidates: list, text: `index: ${status.state}\n\n"${args.symbol}" matches ${list.length} symbols. Repeat the call with a qualified name or file:\n${list.join('\n')}`};
      }
      // Preserve each action's existing total (including its truncation/count
      // semantics). bases has no total: count its rows before output-size trim.
      const total=queryTotal(value.data);
      const bounded = boundOutput({...value.data,...(total!==undefined?{total}:{})});
      markSearch(exec,{total});
      const text = renderQuery({action: args.action, status, data: bounded.payload});
      return {action: args.action, state: status.state, total, truncated: !!bounded.payload.truncated, text};
    },
  }));

  ctx.tools.register(defineTool({
    name: 'symbol_index',
    description:
      'Inspect or manage the source symbol index behind `symbol_query`. `status` reports state (disabled / not-ready / building / ready / stale / updating) and coverage. ' +
      '`build` parses the configured source directories in a background worker and commits a new snapshot (incremental when a snapshot exists). It never starts by itself. ' +
      '`cancel` stops a running build and keeps the previous snapshot. `clear` deletes the index data (not source files). Enabling the index and choosing the project type is done in Settings > Search index.',
    parameters: {
      action: {type: 'string', required: true, enum: ['status', 'build', 'cancel', 'clear'], description: 'What to do.'},
    },
    timeoutMs: 30 * 60 * 1000,
    output: {
      schema: {type: 'object', additionalProperties: false, properties: {action: {type: 'string', required: true}, text: {type: 'string', required: true}, state: {type: 'string'}}},
      render: (_args, value) => [{type: 'text', text: value.text}],
    },
    async execute(args, exec) {
      const workdir = await workdirOf(exec);
      markSearch(exec,{workspace:workdir,source:'live'});
      const service = svc();
      if (args.action === 'status') { const s = await service.status(workdir); markSearch(exec,{symbolState:s.state,symbolProvider:s.provider}); return {action: 'status', state: s.state, text: describeStatus(s)}; }
      if (args.action === 'cancel') { const done = await service.cancel(workdir); return {action: 'cancel', text: done ? 'Build cancelled; the previous snapshot is unchanged.' : 'No build is running.'}; }
      if (args.action === 'clear') { await service.clear(workdir); return {action: 'clear', text: `Removed the symbol index data for ${workdir}. Source files were not touched.`}; }
      const result = await service.build(workdir, exec.signal);
      const s = result.stats;
      const status = await service.status(workdir);
      markSearch(exec,{symbolState:status.state,symbolProvider:status.provider});
      const text = result.status === 'cancelled'
        ? 'Build was cancelled; the previous snapshot is unchanged.'
        : `Built the symbol index: ${s.parsed} parsed, ${s.unchanged} unchanged, ${s.removed} removed, ${s.skipped} skipped, ${s.failed} failed, ${s.withErrors} with parse errors, in ${s.ms} ms.\n\n${describeStatus(status)}`;
      return {action: 'build', state: status.state, text};
    },
  }));
}

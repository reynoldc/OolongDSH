import {Service} from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import {basename} from 'node:path';
import {performance} from 'node:perf_hooks';
import {configuredRoots,configurationMatches,normalizeRoot,rootKey} from './root-policy.js';
import {prepareQuery,queryBuffer} from './query.js';
import {buildIndex,readMeta,readSnapshot,removeIndex,isStale,DEFAULT_EXCLUDES,DEFAULT_TTL_MS} from './store.js';
import {waitFor} from './async.js';

export const Config=z.object({
  ttlMs:z.number().step(1).min(1).default(DEFAULT_TTL_MS),
  buildTimeoutMs:z.number().step(1).min(1).default(180000),
  excludes:z.array(z.string()).default([...DEFAULT_EXCLUDES]),
  extraRoots:z.array(z.string()).default([]),
  workspaces:z.array(z.object({path:z.string().required(),extraRoots:z.array(z.string()).default([])})).default([]),
});

/** Shared snapshot lifecycle. TTL and observed mutations refresh BEFORE reply. */
export class SearchIndexService extends Service {
  static Config=Config;
  static inject=['subprocess','searchIndexPolicies'];
  states=new Map();
  stopped=false;
  constructor(ctx,config={}){
    super(ctx,'searchIndex');
    this.ttlMs=config.ttlMs??DEFAULT_TTL_MS;
    this.buildTimeoutMs=config.buildTimeoutMs??180000;
    this.excludes=config.excludes??DEFAULT_EXCLUDES;
    this.extraRoots=config.extraRoots??[];
    this.workspaces=config.workspaces??[];
    ctx.effect(()=>async()=>{
      this.stopped=true;
      const tasks=[];
      for(const state of this.states.values()){state.controller?.abort(new Error('Index service disposed'));if(state.building)tasks.push(state.building.catch(()=>{}));}
      await Promise.all(tasks);
      this.states.clear();
    },'search-index.lifecycle');
    ctx.on('tools/result',(exec,result)=>{
      if(!['write','edit','pwsh','bash','terminal_send'].includes(exec.name))return;
      // Failed/cancelled shells may already have changed files; invalidation is
      // conservative and does not infer 'no side effects' from isError.
      const workspace=exec.agent?.session?.cwd;
      // workingDirectory.get is the current-session projection; header.cwd is
      // creation-time and must not silently override a changed directory.
      const current=exec.agent ? ctx.get('workingDirectory')?.get(exec.agent.session) : workspace;
      if(current)this.invalidate(current);
    });
  }
  defaultPolicy(workspace){return {extraRoots:configuredRoots(workspace,this.extraRoots,this.workspaces).slice(1),excludes:[...this.excludes],ttlMs:this.ttlMs};}
  policyFor(workspace){return this.ctx.searchIndexPolicies.get(workspace)?.policy??this.defaultPolicy(workspace);}
  rootsFor(workspace){return configuredRoots(workspace,this.policyFor(workspace).extraRoots,[]);}
  excludesFor(workspace){return this.policyFor(workspace).excludes;}
  state(workspace){
    if(this.stopped)throw new Error('Index service disposed');
    const key=rootKey(workspace);
    let state=this.states.get(key);
    if(!state){state={workspace:normalizeRoot(workspace),revision:0,dirty:false};this.states.set(key,state);}
    return state;
  }
  async rebuild(state,signal){
    signal?.throwIfAborted();
    if(state.clearing)await waitFor(state.clearing,signal);
    if(state.building)return waitFor(state.building,signal);
    const revision=state.revision;
    const roots=this.rootsFor(state.workspace),excludes=[...this.excludesFor(state.workspace)];
    const controller=new AbortController();
    state.controller=controller;
    // Shared work owns its cancellation. Individual queries can stop waiting,
    // but do not kill a rebuild needed by another caller. A deadline/disposal/
    // explicit clear cancels the operation itself.
    const operation=(async()=>{
      await buildIndex({workspace:state.workspace,roots,excludes,signal:controller.signal,
        subprocess:this.ctx.subprocess,timeoutMs:this.buildTimeoutMs});
      const snapshot=await readSnapshot(state.workspace);
      if(!snapshot)throw new Error('Committed snapshot is missing or incomplete');
      state.meta=snapshot.meta;
      state.dirty=state.revision!==revision;
      return snapshot;
    })();
    state.building=operation;
    const settled=operation.finally(()=>{
      if(state.building===operation){state.building=undefined;state.controller=undefined;}
    });
    // Maintain a handled base promise even if every waiting caller cancels.
    settled.catch(()=>{});
    return waitFor(settled,signal);
  }
  async ensure(workspace,signal){
    const state=this.state(workspace);
    // `rebuilt` is reported to callers so a slow reply can be attributed to
    // publishing a snapshot rather than to the path match itself.
    let rebuilt=false;
    for(let attempt=0;attempt<3;attempt++){
      signal?.throwIfAborted();
      if(state.clearing)await waitFor(state.clearing,signal);
      if(state.building){rebuilt=true;await waitFor(state.building,signal);}
      let snapshot=await readSnapshot(state.workspace);
      if(state.dirty || !snapshot || !configurationMatches(snapshot.meta,this.rootsFor(workspace),this.excludesFor(workspace)) || isStale(snapshot.meta,this.policyFor(workspace).ttlMs)){
        snapshot=await this.rebuild(state,signal);
        rebuilt=true;
      }
      if(!state.dirty && configurationMatches(snapshot.meta,this.rootsFor(workspace),this.excludesFor(workspace))){
        state.meta=snapshot.meta;
        return {...snapshot,workspace:state.workspace,rebuilt};
      }
    }
    throw new Error('Workspace changed repeatedly during index rebuild; retry or use source=scan');
  }
  async query(workspace,pattern,options={}){
    const query=prepareQuery(pattern); // unsupported syntax must fail before build
    // Split the reply: `waitMs` is snapshot read/refresh/queued shared build,
    // `matchMs` is the in-memory path match. Both include no model time.
    const started=performance.now();
    const snapshot=await this.ensure(workspace,options.signal);
    options.signal?.throwIfAborted();
    const readyAt=performance.now();
    const result=queryBuffer(snapshot.buffer,snapshot.meta.roots,query,{path:options.path,limit:options.limit,signal:options.signal});
    const finishedAt=performance.now();
    const ms=value=>Math.max(0,Math.round(value));
    return {...result,meta:snapshot.meta,timing:{waitMs:ms(readyAt-started),matchMs:ms(finishedAt-readyAt),rebuilt:snapshot.rebuilt===true}};
  }
  invalidate(workspace){const state=this.state(workspace);state.revision++;state.dirty=true;}
  async rebuildNow(workspace,signal){
    const state=this.state(workspace);
    this.invalidate(workspace);
    return (await this.ensure(workspace,signal)).meta;
  }
  async clear(workspace){
    const state=this.state(workspace);
    if(state.clearing)return state.clearing;
    state.revision++;
    state.controller?.abort(new Error('Index cleared'));
    const operation=(async()=>{
      await state.building?.catch(()=>{});
      await removeIndex(state.workspace);
      state.meta=undefined;state.dirty=false;
    })();
    state.clearing=operation;
    try{await operation;}finally{state.clearing=undefined;}
  }
  async cancelBuild(workspace){
    const state=this.state(workspace);
    state.controller?.abort(new Error('Index rebuild cancelled by settings page'));
    await state.building?.catch(()=>{});
    state.dirty=true;
  }
  async stat(workspace){
    const state=this.state(workspace),meta=await readMeta(state.workspace);
    return {workspace:state.workspace,name:basename(state.workspace),roots:this.rootsFor(workspace),meta,indexed:!!meta,
      stale:!!meta&&(state.dirty||isStale(meta,this.policyFor(workspace).ttlMs)),dirty:state.dirty,building:!!state.building,
      configurationMatches:configurationMatches(meta,this.rootsFor(workspace),this.excludesFor(workspace))};
  }
}
export default SearchIndexService;

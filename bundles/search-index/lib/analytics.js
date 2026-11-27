import {Service} from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {domainDir} from './store.js';
import {AnalyticsStore,ACCESS_TOOLS,makeRecord} from './analytics-core.js';
import {takeSearch} from './analytics-evidence.js';

export const Config=z.object({maxSessions:z.number().step(1).min(1).max(256).default(64),maxRecordsPerSession:z.number().step(1).min(1).max(2000).default(500),
  maxBytes:z.number().step(1).min(4096).max(64*1024*1024).default(16*1024*1024),maxAgeMs:z.number().step(1).min(1000).default(30*86400000)});

/** Host observer. No rewriting ToolResults, no tool catalog changes, no old log replay. */
export class SearchIndexAnalyticsStore extends Service{
  static inject=['workingDirectory','searchIndex'];
  static Config=Config;
  captures=new WeakMap();
  observed=new WeakSet();
  timer=null;
  stopped=false;
  constructor(ctx,config={}){
    super(ctx,'searchIndexAnalyticsStore');
    this.store=new AnalyticsStore(join(domainDir(),'analytics.json'),config);
    this.ready=this.store.load();
    ctx.on('tools/pre-execute',(exec,next)=>{
      this.capture(exec);
      return next();
    },{prepend:true});
    ctx.on('tools/result',(exec,result)=>this.record(exec,result));
    ctx.effect(()=>async()=>{
      this.stopped=true;if(this.timer){clearTimeout(this.timer);this.timer=null;}
      await this.ready;
      try{await this.store.save();}catch{this.ctx.logger.warn('search-index analytics: metadata persistence failed during disposal');}
    },'search-index.analytics');
  }
  capture(exec){
    if(!ACCESS_TOOLS.has(exec.name)||!exec.agent?.session||this.captures.has(exec))return;
    try{const workspace=this.ctx.workingDirectory.get(exec.agent.session);
      const scope=['symbol_query','symbol_index'].includes(exec.name)?{}:{roots:[...this.ctx.searchIndex.rootsFor(workspace)],excludes:[...this.ctx.searchIndex.excludesFor(workspace)]};
      this.captures.set(exec,{at:Date.now(),start:performance.now(),workspace,...scope});
    }catch{this.ctx.logger.warn('search-index analytics: could not capture tool scope');}
  }
  record(exec,result){
    if(!ACCESS_TOOLS.has(exec.name)||!exec.agent?.session||this.observed.has(exec))return;
    this.observed.add(exec);
    const captured=this.captures.get(exec);this.captures.delete(exec);
    const evidence=takeSearch(exec)??{};
    // Capture the final observer time synchronously. tools/result is isolated
    // and fire-and-observe: it does not await our persistence. This monotonic
    // measurement includes pre-policy, approval, queue and post-policy time,
    // not LLM thinking or exclusive query CPU. Calls without pre-execute (e.g.
    // cancelled before preparation) have unknown duration, not fabricated zero.
    const durationMs=captured?Math.max(0,performance.now()-captured.start):null;
    let fallback=captured;
    if(!fallback){try{const workspace=this.ctx.workingDirectory.get(exec.agent.session);
      const scope=['symbol_query','symbol_index'].includes(exec.name)?{}:{roots:[...this.ctx.searchIndex.rootsFor(workspace)],excludes:[...this.ctx.searchIndex.excludesFor(workspace)]};
      fallback={workspace,...scope};}catch{return;}}
    const record=makeRecord(exec,result,{...fallback,durationMs},evidence);
    if(!record)return;
    return this.ready.then(()=>{
      if(this.stopped)return;
      this.store.add(record);this.scheduleSave();
    }).catch(()=>this.ctx.logger.warn('search-index analytics: metadata observation failed'));
  }
  scheduleSave(){
    if(this.timer||this.stopped)return;
    this.timer=setTimeout(()=>{this.timer=null;this.store.save().catch(()=>this.ctx.logger.warn('search-index analytics: metadata persistence failed'));},250);
    this.timer.unref?.();
  }
  async read(sessionId,limit=200,signal){await this.ready;signal?.throwIfAborted();return this.store.read(sessionId,limit);}
}
export default SearchIndexAnalyticsStore;

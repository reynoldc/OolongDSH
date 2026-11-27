import {dirname,resolve,isAbsolute,join} from 'node:path';
import {readFile,stat,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {normalizeRoot,rootKey} from './root-policy.js';
import {isInsideRoot} from './pattern.js';
import {aggregateOutsideDirectories} from './outside-directories.js';

export const ANALYTICS_VERSION=1;
export const DEFAULT_ANALYTICS_LIMITS=Object.freeze({maxSessions:64,maxRecordsPerSession:500,maxBytes:16*1024*1024,maxAgeMs:30*86400000});
export const ACCESS_TOOLS=new Set(['read','edit','write','glob','grep','log_evidence','symbol_query','symbol_index']);
export const SEARCH_TOOLS=new Set(['glob','grep','log_evidence','symbol_query']);
const SOURCES=new Set(['index','scan','live','unknown','symbols']);
const SYMBOL_TOOLS=new Set(['symbol_query','symbol_index']);
const SYMBOL_ACTIONS=Object.freeze({symbol_query:new Set(['find','bases','derived','interfaces','methods','overrides']),symbol_index:new Set(['status','build','cancel','clear'])});
const SYMBOL_STATES=new Set(['disabled','not-ready','building','ready','stale','updating']);
const REASONS=new Set(['forced-scan','outside-roots','excluded-directory','file-scope','unsupported-pattern','content-search','symbol-index/disabled','symbol-index/not-ready']);
const SYMBOL_SELECTORS=Object.freeze({symbol:256,kind:64,namespace:256,tag:256,method:256});
const COVERAGE=new Set(['indexed-root','outside-roots','excluded-directory','unknown']);
const clean=(value,max=4096)=>typeof value==='string'&&value.length>0&&!/[\x00-\x1f]/.test(value)?value.slice(0,max):undefined;
const time=value=>Number.isFinite(value)&&value>=0?value:null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
function paths(values){if(!Array.isArray(values))return [];const unique=new Map();for(const value of values.slice(0,34)){const valid=clean(value);if(valid&&isAbsolute(valid)){const normalized=normalizeRoot(valid);unique.set(rootKey(normalized),normalized);}}return [...unique.values()];}

/** Classify the explicitly requested scope under the policy captured for this call. */
export function classifyScope(target,roots,excludes,{file=false}={}){
  const inspected=file?dirname(target):target;
  const containing=roots.filter(root=>isInsideRoot(inspected,root)).sort((a,b)=>b.length-a.length);
  if(!containing.length)return roots.length?'outside-roots':'unknown';
  const remainder=inspected.slice(containing[0].length).split(/[\\/]+/).filter(Boolean);
  const names=new Set(excludes.map(value=>process.platform==='win32'?value.toLowerCase():value));
  return remainder.some(value=>names.has(process.platform==='win32'?value.toLowerCase():value))?'excluded-directory':'indexed-root';
}

/** Arguments are selectors only: never persist file text, replacements, log lines or shell commands. */
export function makeRecord(exec,result,captured={},evidence={},now=Date.now()){
  const sessionId=clean(exec.agent?.session?.id,256);
  const callId=clean(exec.callId,256);
  if(!sessionId||!callId||!ACCESS_TOOLS.has(exec.name))return null;
  const args=exec.arguments??{};
  const workspaceValue=clean(evidence.workspace)??clean(captured.workspace);
  if(!workspaceValue||!isAbsolute(workspaceValue))return null;
  const workspace=normalizeRoot(workspaceValue);
  const roots=paths(evidence.roots??captured.roots);
  const excludes=Array.isArray(evidence.excludes??captured.excludes)?(evidence.excludes??captured.excludes).slice(0,64).filter(value=>clean(value,128)).map(value=>value.slice(0,128)):[];
  const fileTool=['read','edit','write','log_evidence'].includes(exec.name);
  const file=fileTool||evidence.reason==='file-scope'||(exec.name==='grep'&&evidence.scopeIsFile===true);
  const explicit=fileTool?clean(args.file_path):clean(args.path);
  const symbolTool=SYMBOL_TOOLS.has(exec.name),symbolQuery=exec.name==='symbol_query';
  // Symbol scopes come only from the database opened by withSnapshot, not the
  // path-index roots, current settings, args.file or candidate result files.
  const snapshotQuery=symbolQuery&&evidence.source==='symbols';
  let scopePaths=symbolTool?(snapshotQuery?paths(evidence.scopePaths).filter(path=>isInsideRoot(path,workspace)):[]):paths(evidence.scopePaths);
  const knownSymbolScope=snapshotQuery&&scopePaths.length>0;
  if(!scopePaths.length){if(explicit&&!symbolTool)scopePaths=[normalizeRoot(resolve(workspace,explicit))];else if(!file)scopePaths=[workspace];}
  if(!scopePaths.length)return null;
  let source=SOURCES.has(evidence.source)?evidence.source:'unknown';
  if(symbolQuery)source=snapshotQuery?'symbols':'unknown';
  else if(exec.name==='symbol_index'||exec.name==='grep'||fileTool)source='live';
  // Path-index execution is exclusive to glob; symbols requires query evidence.
  else if(source==='symbols')source='unknown';
  if(exec.name!=='glob'&&source==='index')source='live';
  const errorInfo=result?.error?.info??result?.error;
  const status=['ABORTED','ABORTED_BEFORE_DISPATCH'].includes(errorInfo?.code)||errorInfo?.name==='AbortError'?'cancelled':result?.isError?'error':'success';
  const total=status==='success'?count(evidence.total):null;
  const durationMs=time(captured.durationMs);
  const coverage=scopePaths.map(path=>({path,kind:symbolTool?(knownSymbolScope?'indexed-root':'unknown'):classifyScope(path,roots,excludes,{file})}));
  const directories=paths(scopePaths.map(path=>file?dirname(path):path));
  const pattern=['glob','grep'].includes(exec.name)?clean(args.pattern,256):undefined;
  const include=exec.name==='grep'?clean(args.include,256):undefined;
  const metadata={};
  if(symbolTool){if(SYMBOL_ACTIONS[exec.name].has(args.action))metadata.action=args.action;
    if(SYMBOL_STATES.has(evidence.symbolState))metadata.symbolState=evidence.symbolState;
    const provider=clean(evidence.symbolProvider,40);if(provider)metadata.symbolProvider=provider;}
  if(symbolQuery)for(const [key,max]of Object.entries(SYMBOL_SELECTORS)){const selector=clean(args[key],max);if(selector)metadata[key]=selector;}
  // Index timing is exclusive to a successful path-index glob execution. It is
  // never inferred for scans, grep, symbols or unknown-source calls, and a
  // failed/cancelled call has no complete pair to report.
  if(exec.name==='glob'&&source==='index'&&status==='success'){
    const wait=count(evidence.indexWaitMs),match=count(evidence.indexMatchMs);
    if(wait!==null&&match!==null){metadata.indexWaitMs=wait;metadata.indexMatchMs=match;metadata.indexRebuilt=evidence.indexRebuilt===true;}
  }
  return {id:randomUUID(),callId,rootCallId:clean(exec.rootCallId,256)??callId,sessionId,tool:exec.name,
    at:time(captured.at)??now,workspace,scopePaths,directories,source,reason:REASONS.has(evidence.reason)?evidence.reason:null,total,status,durationMs,coverage,
    ...metadata,...(pattern?{pattern}:{}),...(include?{include}:{}),...(clean(evidence.snapshotBuiltAt,64)?{snapshotBuiltAt:evidence.snapshotBuiltAt.slice(0,64)}:{})};
}

/** Strict persisted metadata parser prevents arbitrary saved properties leaking through RPC. */
export function validateRecord(value){
  if(!value||typeof value!=='object'||!ACCESS_TOOLS.has(value.tool)||!SOURCES.has(value.source)||!['success','error','cancelled'].includes(value.status))throw new Error('Invalid analytics record');
  for(const key of ['id','callId','rootCallId','sessionId'])if(!clean(value[key],256)||value[key].length>256)throw new Error('Invalid analytics identity');
  if(time(value.at)===null||!clean(value.workspace)||!isAbsolute(value.workspace)||!Array.isArray(value.scopePaths)||value.scopePaths.length>34)throw new Error('Invalid analytics scope');
  if(time(value.durationMs)===null&&value.durationMs!==null)throw new Error('Invalid analytics duration');
  if(count(value.total)===null&&value.total!==null)throw new Error('Invalid analytics result count');
  const scopePaths=paths(value.scopePaths),directories=paths(value.directories);
  if(!scopePaths.length||scopePaths.length!==value.scopePaths.length||directories.length>34||!Array.isArray(value.coverage)||value.coverage.length!==scopePaths.length)throw new Error('Invalid analytics paths');
  const coverage=value.coverage.map((item,index)=>{if(!item||item.path!==scopePaths[index]||!COVERAGE.has(item.kind))throw new Error('Invalid analytics coverage');return {path:scopePaths[index],kind:item.kind};});
  const record={id:value.id,callId:value.callId,rootCallId:value.rootCallId,sessionId:value.sessionId,tool:value.tool,at:value.at,
    workspace:normalizeRoot(value.workspace),scopePaths,directories,
    source:value.tool==='symbol_query'?(value.source==='symbols'?'symbols':'unknown'):value.tool==='glob'?(value.source==='symbols'?'unknown':value.source):'live',reason:REASONS.has(value.reason)?value.reason:null,
    total:value.status==='success'?value.total:null,status:value.status,durationMs:value.durationMs,coverage};
  for(const key of ['pattern','include','snapshotBuiltAt']){const safe=clean(value[key],key==='snapshotBuiltAt'?64:256);if(safe)record[key]=safe;}
  // Index timing is a pair on successful path-index glob rows only. A lone or
  // partial pair is dropped rather than presented as a measured split.
  if(record.tool==='glob'&&record.source==='index'&&record.status==='success'&&count(value.indexWaitMs)!==null&&count(value.indexMatchMs)!==null){
    record.indexWaitMs=value.indexWaitMs;record.indexMatchMs=value.indexMatchMs;record.indexRebuilt=value.indexRebuilt===true;
  }
  if(SYMBOL_TOOLS.has(value.tool)){if(SYMBOL_ACTIONS[value.tool].has(value.action))record.action=value.action;
    if(SYMBOL_STATES.has(value.symbolState))record.symbolState=value.symbolState;
    const provider=clean(value.symbolProvider,40);if(provider)record.symbolProvider=provider;}
  if(value.tool==='symbol_query')for(const [key,max]of Object.entries(SYMBOL_SELECTORS)){const selector=clean(value[key],max);if(selector)record[key]=selector;}
  return record;
}

export function summarize(records){
  const summary={accessCalls:records.length,searchCalls:0,globCalls:0,successfulGlobCalls:0,grepCalls:0,indexCalls:0,scanCalls:0,liveCalls:0,unknownCalls:0,indexResultCalls:0,zeroResultCalls:0,
    symbolQueryCalls:0,symbolIndexCalls:0,symbolsCalls:0,symbolsResultCalls:0,symbolsZeroResultCalls:0,symbolFailedCalls:0,symbolCancelledCalls:0,symbolDurationMs:0,symbolTimedCalls:0,
    // Path-index timing is a separate split (snapshot wait vs path match) and is
    // summed only from successful index rows that actually reported it.
    indexTimedCalls:0,indexWaitMs:0,indexMatchMs:0,indexRebuiltCalls:0,indexMatchMaxMs:0,
    failedCalls:0,cancelledCalls:0,outsideRootCalls:0,excludedDirectoryCalls:0,toolDurationMs:0,searchDurationMs:0,timedCalls:0,indexRate:null};
  const directories=new Map();
  for(const record of records){
    const searching=SEARCH_TOOLS.has(record.tool);
    if(searching){summary.searchCalls++;if(record.source==='unknown')summary.unknownCalls++;else if(record.status==='success'&&Object.hasOwn(summary,record.source+'Calls'))summary[record.source+'Calls']++;
      if(record.tool==='glob'){summary.globCalls++;if(record.status==='success')summary.successfulGlobCalls++;}if(record.tool==='grep')summary.grepCalls++;
      if(record.status==='success'&&record.total===0)summary.zeroResultCalls++;if(record.tool==='glob'&&record.status==='success'&&record.source==='index'&&record.total>0)summary.indexResultCalls++;}
    if(record.tool==='symbol_query'){summary.symbolQueryCalls++;
      if(record.status==='error')summary.symbolFailedCalls++;if(record.status==='cancelled')summary.symbolCancelledCalls++;
      if(record.status==='success'&&record.source==='symbols'){if(record.total>0)summary.symbolsResultCalls++;if(record.total===0)summary.symbolsZeroResultCalls++;}
      if(record.durationMs!==null){summary.symbolDurationMs+=record.durationMs;summary.symbolTimedCalls++;}}
    if(record.tool==='symbol_index')summary.symbolIndexCalls++;
    if(record.tool==='glob'&&record.status==='success'&&record.source==='index'&&count(record.indexWaitMs)!==null&&count(record.indexMatchMs)!==null){
      summary.indexTimedCalls++;summary.indexWaitMs+=record.indexWaitMs;summary.indexMatchMs+=record.indexMatchMs;
      summary.indexMatchMaxMs=Math.max(summary.indexMatchMaxMs,record.indexMatchMs);
      if(record.indexRebuilt===true)summary.indexRebuiltCalls++;
    }
    if(record.status==='error')summary.failedCalls++;if(record.status==='cancelled')summary.cancelledCalls++;
    const outside=record.coverage.some(value=>value.kind==='outside-roots'),excluded=record.coverage.some(value=>value.kind==='excluded-directory');
    if(outside)summary.outsideRootCalls++;if(excluded)summary.excludedDirectoryCalls++;
    if(record.durationMs!==null){summary.timedCalls++;summary.toolDurationMs+=record.durationMs;if(searching)summary.searchDurationMs+=record.durationMs;}
    for(const path of record.directories){let entry=directories.get(rootKey(path));if(!entry){entry={path,calls:0,searchCalls:0,outsideRootCalls:0,excludedDirectoryCalls:0,durationMs:0,lastAt:0};directories.set(rootKey(path),entry);}
      entry.calls++;if(searching)entry.searchCalls++;
      // One multi-root call contributes only to each actual explicit scope, not
      // to unrelated roots or every candidate file in the result.
      const matching=record.coverage.filter(item=>rootKey(item.path)===rootKey(path)||rootKey(dirname(item.path))===rootKey(path));
      if(matching.some(item=>item.kind==='outside-roots'))entry.outsideRootCalls++;if(matching.some(item=>item.kind==='excluded-directory'))entry.excludedDirectoryCalls++;
      entry.durationMs+=record.durationMs??0;entry.lastAt=Math.max(entry.lastAt,record.at);
    }
  }
  // Rate is successful KNOWN-source glob executions only. Unknown official
  // globs are shown separately, never silently counted as index misses.
  // Failed/cancelled attempts may retain source=index branch intent, but are
  // not successful executions. Zero-result successes still count. No grep hits.
  const knownGlobCalls=records.filter(record=>record.tool==='glob'&&record.status==='success'&&['index','scan'].includes(record.source)).length;
  summary.indexRate=knownGlobCalls?summary.indexCalls/knownGlobCalls:null;
  return {summary,directories:[...directories.values()].sort((a,b)=>b.calls-a.calls||b.lastAt-a.lastAt||a.path.localeCompare(b.path)).slice(0,200)};
}

/** Bounded, versioned local metadata window. Never scan/backfill Session logs. */
export class AnalyticsStore{
  constructor(file,limits={},clock=Date.now){this.file=file;this.limits={...DEFAULT_ANALYTICS_LIMITS,...limits};for(const [key,value]of Object.entries(this.limits))if(!Number.isSafeInteger(value)||value<1)throw new Error('Invalid analytics limit '+key);
    this.clock=clock;this.collectionStartedAt=clock();this.symbolsCollectionStartedAt=this.collectionStartedAt;this.sessions=new Map();this.tail=Promise.resolve();this.persistenceError=null;this.droppedSessions=0;
    // Conservative envelope accounting; each record is serialized once on
    // admission, not the entire metadata document after every search.
    this.bytes=1024;this.recordBytes=new WeakMap();}
  sizeOf(record){let bytes=this.recordBytes.get(record);if(bytes===undefined){bytes=Buffer.byteLength(JSON.stringify(record))+1;this.recordBytes.set(record,bytes);}return bytes;}
  removeSession(state){this.sessions.delete(state.sessionId);this.bytes-=1024+state.records.reduce((total,record)=>total+this.sizeOf(record),0);this.droppedSessions++;}
  async load(){
    try{if((await stat(this.file)).size>this.limits.maxBytes)throw new Error('Analytics document exceeds byte cap');
      const text=await readFile(this.file,'utf8');if(Buffer.byteLength(text)>this.limits.maxBytes)throw new Error('Analytics document exceeds byte cap');
      const doc=JSON.parse(text);if(doc.version!==1||time(doc.collectionStartedAt)===null||!Array.isArray(doc.sessions)||doc.sessions.length>this.limits.maxSessions)throw new Error('Unsupported analytics document');
      const sessions=new Map();for(const entry of doc.sessions){if(!clean(entry.sessionId,256)||!Array.isArray(entry.records)||entry.records.length>this.limits.maxRecordsPerSession||count(entry.droppedRecords)===null)throw new Error('Invalid analytics session');
        const records=entry.records.map(validateRecord);if(records.some(record=>record.sessionId!==entry.sessionId)||sessions.has(entry.sessionId))throw new Error('Invalid analytics ownership');
        sessions.set(entry.sessionId,{sessionId:entry.sessionId,droppedRecords:entry.droppedRecords,records});}
      if(doc.symbolsCollectionStartedAt!==undefined&&time(doc.symbolsCollectionStartedAt)===null)throw new Error('Invalid symbol analytics collection start');
      // v1 sessions remain readable. Older hosts never collected source-query
      // evidence: mark the upgrade time, never backfill their historical calls.
      this.symbolsCollectionStartedAt=doc.symbolsCollectionStartedAt??this.clock();
      this.collectionStartedAt=doc.collectionStartedAt;this.sessions=sessions;this.droppedSessions=count(doc.droppedSessions)??0;
      this.bytes=1024+[...sessions.values()].reduce((total,state)=>total+1024+state.records.reduce((sum,record)=>sum+this.sizeOf(record),0),0);this.trim();
    }catch(error){if(error.code!=='ENOENT')this.persistenceError='Saved analytics could not be loaded; this collection starts anew.';}
    return this;
  }
  document(){return {version:1,collectionStartedAt:this.collectionStartedAt,symbolsCollectionStartedAt:this.symbolsCollectionStartedAt,droppedSessions:this.droppedSessions,sessions:[...this.sessions.values()]};}
  trim(){
    const cutoff=this.clock()-this.limits.maxAgeMs;
    for(const state of this.sessions.values()){const removed=state.records.filter(record=>record.at<cutoff),fresh=state.records.filter(record=>record.at>=cutoff);
      if(fresh.length>this.limits.maxRecordsPerSession)removed.push(...fresh.splice(0,fresh.length-this.limits.maxRecordsPerSession));
      this.bytes-=removed.reduce((total,record)=>total+this.sizeOf(record),0);state.droppedRecords+=removed.length;state.records=fresh;}
    const oldest=()=>[...this.sessions.values()].sort((a,b)=>(a.records.at(-1)?.at??0)-(b.records.at(-1)?.at??0))[0];
    while(this.sessions.size>this.limits.maxSessions)this.removeSession(oldest());
    while(this.bytes>this.limits.maxBytes&&this.sessions.size){const state=oldest();if(state.records.length){this.bytes-=this.sizeOf(state.records.shift());state.droppedRecords++;}else this.removeSession(state);}
  }
  add(record){
    record=validateRecord(record);let state=this.sessions.get(record.sessionId);
    if(!state){state={sessionId:record.sessionId,droppedRecords:0,records:[]};this.sessions.set(record.sessionId,state);this.bytes+=1024;}
    if(state.records.some(existing=>existing.callId===record.callId&&existing.rootCallId===record.rootCallId))return false;
    state.records.push(record);this.bytes+=this.sizeOf(record);state.records.sort((a,b)=>a.at-b.at);this.trim();return true;
  }
  read(sessionId,limit=200){
    this.trim();const state=this.sessions.get(sessionId),records=state?.records??[];
    return {version:1,sessionId,collectionStartedAt:this.collectionStartedAt,symbolsCollectionStartedAt:this.symbolsCollectionStartedAt,windowStartedAt:records.length?records[0].at:null,updatedAt:records.length?records.at(-1).at:null,
      retainedRecords:records.length,droppedRecords:state?.droppedRecords??0,truncated:!!state?.droppedRecords||this.droppedSessions>0,persistenceError:this.persistenceError,
      limit,...summarize(records),...aggregateOutsideDirectories(records),records:records.slice(-limit).reverse()};
  }
  save(){const operation=this.tail.catch(()=>{}).then(async()=>{
    const text=JSON.stringify(this.document());if(Buffer.byteLength(text)>this.limits.maxBytes)throw new Error('Analytics capacity exceeded');
    await mkdir(dirname(this.file),{recursive:true});const temporary=join(dirname(this.file),'.analytics-'+randomUUID()+'.tmp');
    try{await writeFile(temporary,text,{encoding:'utf8',flag:'wx'});await rename(temporary,this.file);this.persistenceError=null;}
    finally{await rm(temporary,{force:true});}
  }).catch(error=>{this.persistenceError='Analytics metadata persistence failed; current window is in memory only.';throw error;});this.tail=operation;return operation;}
}

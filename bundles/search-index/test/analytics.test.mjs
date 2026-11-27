import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AnalyticsStore,makeRecord,classifyScope,summarize,validateRecord,ACCESS_TOOLS,SEARCH_TOOLS} from '../lib/analytics-core.js';
import {markSearch,takeSearch} from '../lib/analytics-evidence.js';

const workspace=path.resolve('fixture-workspace'),outside=path.resolve('outside'),engine=path.resolve('fixture-engine');
const normalize=value=>value.replaceAll('\\','/');
const captured={workspace,roots:[workspace,engine],excludes:['Saved','.git'],durationMs:7,at:1000};
const exec=(name,args={},session='one',callId='call')=>({name,callId,agent:{session:{id:session}},arguments:args});
const record=(name,args={},evidence={},result={isError:false},session='one',callId='call')=>makeRecord(exec(name,args,session,callId),result,captured,evidence,1000);

test('indexed zero, failure, cancellation and unknown glob cannot be conflated',()=>{
  const zero=record('glob',{pattern:'*.h'},{source:'index',total:0});
  const failed=record('glob',{pattern:'*.h'},{source:'index',total:99},{isError:true,error:{info:{name:'Error',code:'FAIL'}}});
  const cancelled=record('glob',{pattern:'*.h'},{source:'index',total:5},{isError:true,error:{info:{name:'AbortError',code:'ABORTED_BEFORE_DISPATCH'}}});
  const unknown=record('glob',{pattern:'*.h'},{},{isError:false,value:{source:'index',total:20},content:[{text:'index hit'}]});
  const scan=record('glob',{pattern:'*.h'},{source:'scan',total:1,reason:'forced-scan'});
  assert.equal(zero.total,0);assert.equal(failed.total,null);assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.total,null);assert.equal(unknown.source,'unknown');
  const {summary}=summarize([zero,failed,cancelled,unknown,scan]);
  assert.equal(summary.indexCalls,1);assert.equal(summary.indexResultCalls,0);assert.equal(summary.zeroResultCalls,1);assert.equal(summary.failedCalls,1);assert.equal(summary.cancelledCalls,1);
  assert.equal(summary.unknownCalls,1);assert.equal(summary.indexRate,.5);assert.equal(summary.successfulGlobCalls,3);
});

test('grep and log evidence are live; read/edit/write retain no file text or replacements',()=>{
  const grep=record('grep',{pattern:'needle',include:'*.h'},{source:'index',total:2});assert.equal(grep.source,'live');
  const log=record('log_evidence',{file_path:'Saved/log.txt',contains:['PRIVATE'],objects:['SECRET']},{source:'index'});assert.equal(log.source,'live');
  const edit=record('edit',{file_path:'Source/A.h',old_string:'PRIVATE OLD TEXT',new_string:'SECRET NEW TEXT'});
  assert.deepEqual(edit.directories,[normalize(path.join(workspace,'Source'))]);assert.equal(edit.coverage[0].kind,'indexed-root');
  assert.ok(!JSON.stringify([edit,log]).includes('PRIVATE'));assert.ok(!JSON.stringify([edit,log]).includes('SECRET'));
  assert.equal(makeRecord(exec('pwsh',{command:'Get-Content secret'}),{},captured),null);
});

test('captured scopes classify outside roots, excludes, root boundaries and file basename correctly',()=>{
  assert.equal(classifyScope(path.join(outside,'A.h'),[workspace],['Saved'],{file:true}),'outside-roots');
  assert.equal(classifyScope(path.join(workspace,'Saved','A.h'),[workspace],['Saved'],{file:true}),'excluded-directory');
  assert.equal(classifyScope(path.join(workspace,'Saved'),[workspace],['Saved'],{file:true}),'indexed-root','file basename is not an excluded directory');
  assert.equal(classifyScope(workspace+'2',[workspace],[]),'outside-roots');
  const fileGlob=record('glob',{pattern:'*.h',path:'Source/A.h'},{source:'scan',reason:'file-scope',total:1});
  const fileGrep=record('grep',{pattern:'x',path:'Source/Saved'},{source:'live',scopeIsFile:true,reason:'content-search',total:1});
  assert.deepEqual(fileGrep.directories,[normalize(path.join(workspace,'Source'))]);assert.equal(fileGrep.coverage[0].kind,'indexed-root','explicit filename Saved is not an excluded directory');
  assert.equal(fileGlob.source,'scan');assert.deepEqual(fileGlob.directories,[normalize(path.join(workspace,'Source'))]);
  const rootCalledSaved=path.join(workspace,'Saved');assert.equal(classifyScope(path.join(rootCalledSaved,'Source'),[rootCalledSaved],['Saved']),'indexed-root');
  const scoped=record('glob',{pattern:'*.h'},{source:'index',scopePaths:[workspace,engine],total:20});
  assert.deepEqual(scoped.scopePaths,[normalize(workspace),normalize(engine)]);assert.equal(summarize([scoped]).directories.length,2);
  assert.equal(summarize([scoped]).summary.accessCalls,1,'candidate paths are not accesses');
});

test('private branch evidence merges once with immutable exec identity',()=>{
  const execution=Object.freeze(exec('glob'));
  markSearch(execution,{source:'scan',reason:'unsupported-pattern'});markSearch(execution,{total:0});
  assert.deepEqual(takeSearch(execution),{source:'scan',reason:'unsupported-pattern',total:0});assert.equal(takeSearch(execution),undefined);
});

test('path-index wait/match timing is stored only for successful index globs and aggregated separately',()=>{
  const fast=record('glob',{pattern:'*.h'},{source:'index',total:3,indexWaitMs:4,indexMatchMs:6,indexRebuilt:false});
  const rebuilt=record('glob',{pattern:'*.h'},{source:'index',total:1,indexWaitMs:900,indexMatchMs:8,indexRebuilt:true},{},'one','rebuilt');
  const zero=record('glob',{pattern:'none-*'},{source:'index',total:0,indexWaitMs:2,indexMatchMs:1,indexRebuilt:false},{},'one','zero');
  assert.equal(fast.indexWaitMs,4);assert.equal(fast.indexMatchMs,6);assert.equal(fast.indexRebuilt,false);
  // Any other branch never borrows index timing, even if evidence is smeared in.
  for(const [name,evidence] of [
    ['glob',{source:'scan',total:1,indexWaitMs:5,indexMatchMs:5}],
    ['grep',{source:'live',reason:'content-search',total:1,indexWaitMs:5,indexMatchMs:5}],
    ['symbol_query',{source:'symbols',total:1,indexWaitMs:5,indexMatchMs:5}],
    ['read',{indexWaitMs:5,indexMatchMs:5}]]){
    const row=record(name,name==='read'?{file_path:'A.h'}:{pattern:'x'},evidence);assert.equal(row.indexWaitMs,undefined,name);assert.equal(row.indexMatchMs,undefined,name);
  }
  const failed=record('glob',{pattern:'*.h'},{source:'index',indexWaitMs:5,indexMatchMs:5},{isError:true,error:{info:{code:'FAIL'}}},'one','failed');
  assert.equal(failed.indexWaitMs,undefined,'a failed call has no completed match to report');
  // A lone or non-integer half is dropped instead of published as a split.
  assert.equal(record('glob',{pattern:'*.h'},{source:'index',indexWaitMs:5},{}).indexWaitMs,undefined);
  assert.equal(record('glob',{pattern:'*.h'},{source:'index',indexWaitMs:5.5,indexMatchMs:1},{}).indexWaitMs,undefined);
  const {summary}=summarize([fast,rebuilt,zero,failed]);
  assert.equal(summary.indexCalls,3);assert.equal(summary.indexTimedCalls,3);
  assert.equal(summary.indexWaitMs,906);assert.equal(summary.indexMatchMs,15);
  assert.equal(summary.indexMatchMaxMs,8);assert.equal(summary.indexRebuiltCalls,1);
  assert.equal(summary.indexResultCalls,2,'zero-result index queries still count as index use');
  assert.equal(summary.indexRate,1,'timing never changes the successful-glob index rate');
  // Older rows without the pair contribute nothing and are not shown as 0 ms.
  const legacy={...fast};delete legacy.indexWaitMs;delete legacy.indexMatchMs;delete legacy.indexRebuilt;
  const older=summarize([legacy]).summary;
  assert.equal(older.indexTimedCalls,0);assert.equal(older.indexWaitMs,0);assert.equal(older.indexMatchMs,0);assert.equal(older.indexMatchMaxMs,0);
  // Persisted parsing keeps the pair only on valid records and stays whitelisted.
  const parsed=validateRecord({...fast,indexText:'PRIVATE',indexWaitMs:4,indexMatchMs:6});
  assert.deepEqual([parsed.indexWaitMs,parsed.indexMatchMs,parsed.indexRebuilt],[4,6,false]);
  assert.ok(!JSON.stringify(parsed).includes('PRIVATE'));
  const partial={...fast};delete partial.indexMatchMs;
  const trimmed=validateRecord(partial);assert.equal(trimmed.indexMatchMs,undefined);assert.equal(trimmed.indexWaitMs,undefined);
  const wrongTool=validateRecord({...fast,tool:'grep',source:'live'});assert.equal(wrongTool.indexWaitMs,undefined);
  const cancelled=validateRecord({...fast,status:'cancelled'});assert.equal(cancelled.indexWaitMs,undefined);
});

async function fixture(t,limits={}){const directory=await mkdtemp(path.join(tmpdir(),'oolong-analytics-core-'));t.after(async()=>{assert.equal(path.dirname(directory),path.resolve(tmpdir()));assert.ok(path.basename(directory).startsWith('oolong-analytics-core-'));await rm(directory,{recursive:true,force:true});});return new AnalyticsStore(path.join(directory,'analytics.json'),limits,()=>1000);}

test('bounded persisted window roundtrips, isolates sessions, deduplicates and strips unexpected fields',async t=>{
  const store=await fixture(t,{maxRecordsPerSession:2});await store.load();
  const first=record('glob',{}, {source:'index',total:0});first.extraContent='PRIVATE';assert.ok(store.add(first));assert.equal(store.add(first),false);
  assert.equal(store.add(record('glob',{}, {source:'index',total:0})),false,'same logical call replay uses a new record id but is not double counted');
  store.add(record('read',{file_path:'A.h'},{},{},'one','read'));store.add(record('grep',{pattern:'x'},{total:1},{},'one','grep'));
  store.add(record('glob',{}, {source:'scan',total:1},{},'two','two'));
  assert.equal(store.read('one').retainedRecords,2);assert.equal(store.read('one').droppedRecords,1);assert.equal(store.read('two').retainedRecords,1);
  assert.equal(store.read('old-session').retainedRecords,0);assert.equal(store.read('one',1).records.length,1);assert.equal(store.read('one',1).summary.accessCalls,2);
  await store.save();const text=await readFile(store.file,'utf8');assert.ok(!text.includes('PRIVATE'));
  const reopened=new AnalyticsStore(store.file,{maxRecordsPerSession:2},()=>1000);await reopened.load();assert.deepEqual(reopened.read('one'),store.read('one'));
});

test('session, byte and age caps are explicit; corrupt/oversized saved data never leaks',async t=>{
  const store=await fixture(t,{maxSessions:1,maxBytes:4096,maxAgeMs:100});
  const first=record('read',{file_path:'A.h'},{},{},'one');first.at=800;store.add(first);assert.equal(store.read('one').retainedRecords,0);assert.equal(store.read('one').truncated,true);
  store.add(record('read',{file_path:'B.h'},{},{},'two'));assert.equal(store.sessions.size,1);assert.equal(store.read('one').truncated,true);
  for(let i=0;i<30;i++)store.add(record('glob',{pattern:'x'.repeat(256)},{source:'index',total:0},{},'two','c'+i));
  await store.save();assert.ok(Buffer.byteLength(await readFile(store.file,'utf8'))<=4096);assert.ok(store.read('two').droppedRecords>0);
  await writeFile(store.file,'{"version":1,"sessions":[{"sessionId":"two","records":[{"fileContent":"SECRET"}]}]}');
  const corrupt=new AnalyticsStore(store.file,{maxBytes:4096},()=>2000);await corrupt.load();assert.equal(corrupt.read('two').retainedRecords,0);assert.ok(corrupt.read('two').persistenceError);assert.ok(!JSON.stringify(corrupt.read('two')).includes('SECRET'));
  await writeFile(store.file,'x'.repeat(5000));const oversized=new AnalyticsStore(store.file,{maxBytes:4096},()=>3000);await oversized.load();assert.ok(oversized.persistenceError);
});

test('save failure remains observable without inventing persisted success',async t=>{
  const store=await fixture(t);await mkdir(store.file);store.add(record('read',{file_path:'A.h'}));
  await assert.rejects(store.save());assert.ok(store.read('one').persistenceError);assert.equal(store.read('one').retainedRecords,1);
});

const symbolEvidence={source:'symbols',scopePaths:[path.join(workspace,'Source')],snapshotBuiltAt:'2026-11-11T00:00:00Z',symbolState:'ready',symbolProvider:'unreal',total:1};
test('symbol queries require execution evidence; file selectors and path roots never prove coverage',()=>{
  assert.ok(ACCESS_TOOLS.has('symbol_query'));assert.ok(ACCESS_TOOLS.has('symbol_index'));assert.ok(SEARCH_TOOLS.has('symbol_query'));assert.ok(!SEARCH_TOOLS.has('symbol_index'));
  const args={action:'bases',symbol:'AHero',file:'Source/Hero.h'};
  const known=record('symbol_query',args,{...symbolEvidence,scopePaths:[path.join(workspace,'Source'),engine]});
  assert.equal(known.source,'symbols');assert.deepEqual(known.scopePaths,[normalize(path.join(workspace,'Source'))]);assert.equal(known.coverage[0].kind,'indexed-root');assert.equal(known.file,undefined);
  const noEvidence=record('symbol_query',args,{source:'index',roots:[workspace,engine],scopePaths:[engine]},{isError:false,value:{source:'symbols',total:9,state:'ready'},content:[{text:'snapshot used'}]});
  assert.equal(noEvidence.source,'unknown');assert.equal(noEvidence.total,null);assert.deepEqual(noEvidence.scopePaths,[normalize(workspace)]);assert.equal(noEvidence.coverage[0].kind,'unknown');assert.equal(noEvidence.symbolState,undefined);
  const empty=record('symbol_query',args,{...symbolEvidence,scopePaths:[]});assert.equal(empty.source,'symbols');assert.equal(empty.coverage[0].kind,'unknown');assert.deepEqual(empty.scopePaths,[normalize(workspace)]);
  const manage=record('symbol_index',{action:'status'},{...symbolEvidence});assert.equal(manage.source,'live');assert.equal(manage.action,'status');assert.deepEqual(manage.scopePaths,[normalize(workspace)]);assert.equal(manage.coverage[0].kind,'unknown');
});

test('symbol selector metadata is bounded and whitelisted without source, result text or candidate lists',()=>{
  const selectors={action:'find',symbol:'S'.repeat(300),kind:'K'.repeat(100),namespace:'N'.repeat(300),tag:'T'.repeat(300),method:'M'.repeat(300),file:'SECRET CANDIDATE FILE',pattern:'SECRET PATTERN',source:'SECRET SOURCE'};
  const row=record('symbol_query',selectors,{...symbolEvidence,symbolProvider:'P'.repeat(60),resultText:'PRIVATE',candidates:['SECRET'],symbolState:'ready',reason:'arbitrary PRIVATE error'}, {isError:false,value:{text:'PRIVATE SOURCE',candidates:['SECRET']}});
  row.sourceText='PRIVATE';row.text='PRIVATE';row.candidates=['SECRET'];
  const parsed=validateRecord(row);
  assert.equal(parsed.source,'symbols');for(const key of ['symbol','namespace','tag','method'])assert.equal(parsed[key].length,256);assert.equal(parsed.kind.length,64);assert.equal(parsed.symbolProvider.length,40);
  assert.equal(parsed.action,'find');assert.equal(parsed.reason,null);assert.ok(!JSON.stringify(parsed).includes('PRIVATE'));assert.ok(!JSON.stringify(parsed).includes('SECRET'));
  assert.equal(parsed.pattern,undefined);assert.equal(parsed.file,undefined);
  for(const state of ['disabled','not-ready','building','ready','stale','updating'])assert.equal(validateRecord(record('symbol_query',{}, {...symbolEvidence,symbolState:state})).symbolState,state);
  assert.equal(validateRecord(record('symbol_query',{}, {...symbolEvidence,symbolState:'PRIVATE'})).symbolState,undefined);
  for(const [tool,action]of [['symbol_query','PRIVATE'],['symbol_query','build'],['symbol_index','find']]){
    const invalid=record(tool,{action}, {},{isError:true});assert.equal(invalid.action,undefined);assert.equal(validateRecord({...invalid,action}).action,undefined);
  }
});

test('symbol summaries distinguish success, negative, failure, cancellation, unknown and management without affecting path rate',()=>{
  const good=record('symbol_query',{action:'find'},symbolEvidence);
  const zero=record('symbol_query',{action:'find'},{...symbolEvidence,total:0});
  const ambiguous=record('symbol_query',{action:'derived'},{...symbolEvidence,total:2});
  const failed=record('symbol_query',{action:'overrides'},symbolEvidence,{isError:true,error:{info:{code:'FAIL'}}});
  const cancelled=record('symbol_query',{action:'find'},symbolEvidence,{isError:true,error:{info:{code:'ABORTED'}}});
  const disabled=record('symbol_query',{action:'find'},{symbolState:'disabled',reason:'symbol-index/disabled'},{isError:true});
  const before=makeRecord(exec('symbol_query'),{isError:true,error:{info:{code:'ABORTED_BEFORE_DISPATCH'}}},{workspace},{},1000);
  const unknown=record('symbol_query',{action:'find'});
  const management=record('symbol_index',{action:'build'},{source:'live'}, {isError:true});
  const {summary}=summarize([good,zero,ambiguous,failed,cancelled,disabled,before,unknown,management]);
  assert.equal(summary.accessCalls,9);assert.equal(summary.searchCalls,8);assert.equal(summary.symbolQueryCalls,8);assert.equal(summary.symbolIndexCalls,1);
  assert.equal(summary.symbolsCalls,3);assert.equal(summary.symbolsResultCalls,2);assert.equal(summary.symbolsZeroResultCalls,1);assert.equal(summary.symbolFailedCalls,2);assert.equal(summary.symbolCancelledCalls,2);
  assert.equal(summary.symbolDurationMs,49);assert.equal(summary.symbolTimedCalls,7);assert.equal(summary.searchDurationMs,49);assert.equal(summary.toolDurationMs,56);assert.equal(summary.unknownCalls,3);
  assert.equal(summary.indexCalls,0);assert.equal(summary.indexRate,null);assert.equal(failed.total,null);assert.equal(cancelled.source,'symbols');assert.equal(cancelled.total,null);assert.equal(before.durationMs,null);
  const pathRows=[record('glob',{}, {source:'index',total:1}),record('glob',{}, {source:'scan',total:0})];
  const pathOnly=summarize(pathRows).summary,mixed=summarize([...pathRows,good,zero,failed,cancelled,management]).summary;
  assert.equal(mixed.indexCalls,pathOnly.indexCalls);assert.equal(mixed.indexRate,pathOnly.indexRate);assert.equal(mixed.indexRate,.5);assert.equal(mixed.scanCalls,pathOnly.scanCalls);
  assert.equal(mixed.symbolsCalls,2);assert.equal(mixed.zeroResultCalls,2);assert.equal(mixed.liveCalls,0,'management is access, not search');
});

test('v1 symbol records roundtrip in isolated sessions and preserve source rather than coercing symbols to live',async t=>{
  const store=await fixture(t);await store.load();assert.equal(store.symbolsCollectionStartedAt,1000);
  const first=record('symbol_query',{action:'bases',symbol:'AHero'},symbolEvidence);first.text='PRIVATE';first.candidates=['SECRET'];store.add(first);
  store.add(record('symbol_query',{action:'find',symbol:'ANope'},{...symbolEvidence,total:0},{},'two','two'));
  store.add(record('symbol_index',{action:'status'},{source:'live'},{},'one','manage'));
  await store.save();const reopened=new AnalyticsStore(store.file,{},()=>2000);await reopened.load();
  assert.equal(reopened.read('one').symbolsCollectionStartedAt,1000);assert.equal(reopened.read('one').summary.symbolsCalls,1);assert.equal(reopened.read('two').summary.symbolsZeroResultCalls,1);
  assert.ok(reopened.read('one').records.every(row=>row.sessionId==='one'));assert.equal(reopened.read('one').records.find(row=>row.tool==='symbol_query').source,'symbols');
  assert.equal(reopened.read('old-session').summary.symbolQueryCalls,0);assert.ok(!JSON.stringify(reopened.document()).includes('PRIVATE'));assert.ok(!JSON.stringify(reopened.document()).includes('SECRET'));
});

test('older v1 documents get an upgrade start time at load without backfilling old sessions',async t=>{
  const store=await fixture(t);store.add(record('glob',{}, {source:'index',total:1}));
  const legacy=store.document();delete legacy.symbolsCollectionStartedAt;await writeFile(store.file,JSON.stringify(legacy),'utf8');
  let now=2000;const upgraded=new AnalyticsStore(store.file,{},()=>now);now=3000;await upgraded.load();
  assert.equal(upgraded.collectionStartedAt,1000);assert.equal(upgraded.symbolsCollectionStartedAt,3000);assert.equal(upgraded.read('one').summary.symbolQueryCalls,0);assert.equal(upgraded.read('one').retainedRecords,1);
  await upgraded.save();const newer=new AnalyticsStore(store.file,{},()=>4000);await newer.load();assert.equal(newer.symbolsCollectionStartedAt,3000);
  const invalid=newer.document();invalid.symbolsCollectionStartedAt='SECRET';await writeFile(store.file,JSON.stringify(invalid),'utf8');
  const corrupt=new AnalyticsStore(store.file,{},()=>5000);await corrupt.load();assert.ok(corrupt.persistenceError);assert.equal(corrupt.read('one').retainedRecords,0);assert.equal(corrupt.symbolsCollectionStartedAt,5000);
});

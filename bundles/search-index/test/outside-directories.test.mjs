import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {AnalyticsStore,makeRecord} from '../lib/analytics-core.js';
import {aggregateOutsideDirectories,outsideDirectoryScopes,outsideDirectoryStatus,isBroadRoot} from '../lib/outside-directories.js';
import {normalizeRoot} from '../lib/root-policy.js';

const workspace=normalizeRoot(path.resolve('outside-test-workspace')),outside=normalizeRoot(path.resolve('outside-test-external'));
let id=0;
function record(changes={}){
  const {workspace:scope=workspace,path:directory=outside,durationMs=7,at=1000,...overrides}=changes;
  const exec={name:'glob',callId:'outside-'+(++id),agent:{session:{id:'one'}},arguments:{path:directory,pattern:'*.h'}};
  return {...makeRecord(exec,{isError:false},{workspace:scope,roots:[scope],excludes:[],durationMs,at},{source:'scan',reason:'outside-roots',total:0}),...overrides};
}
const status=(target,changes={})=>outsideDirectoryStatus({workspace,path:target,roots:[workspace],excludes:['Saved','.git'],extraRoots:[],...changes});

test('outside eligibility requires every successful glob fallback evidence selector and exact directory coverage',()=>{
  const good=record();assert.deepEqual(outsideDirectoryScopes(good),[outside]);
  const ineligible=[{tool:'read'},{tool:'grep'},{source:'index'},{source:'live'},{source:'unknown'},{reason:'forced-scan'},{reason:'unsupported-pattern'},{reason:'file-scope'},{status:'error'},{status:'cancelled'},
    {coverage:[{path:outside,kind:'indexed-root'}]},{coverage:[{path:outside,kind:'unknown'}]},
    {coverage:[{path:path.join(outside,'file.h'),kind:'outside-roots'}]},
    {directories:[path.join(outside,'child')]},{scopePaths:[path.join(outside,'child')]}];
  for(const change of ineligible)assert.deepEqual(outsideDirectoryScopes({...good,...change}),[],JSON.stringify(change));
  assert.deepEqual(outsideDirectoryScopes({...good,directories:[outside,outside]}),[outside],'a call is counted once per scope');
  assert.equal(aggregateOutsideDirectories(ineligible.map(change=>({...good,...change}))).outsideDirectories.length,0);
});

test('ranking isolates workspace+directory and never fabricates missing elapsed time',()=>{
  const second=normalizeRoot(path.resolve('outside-test-workspace-two'));
  const values=[record({durationMs:null}),record({durationMs:0,at:1100}),record({durationMs:3,at:1050}),record({workspace:second,durationMs:null})];
  const {outsideDirectories, outsideDirectoriesTruncated}=aggregateOutsideDirectories(values);
  assert.equal(outsideDirectoriesTruncated,false);
  assert.deepEqual(outsideDirectories,[{workspace,path:outside,calls:3,durationMs:3,timedCalls:2,lastAt:1100},{workspace:second,path:outside,calls:1,durationMs:null,timedCalls:0,lastAt:1000}]);
  assert.equal(aggregateOutsideDirectories([record({durationMs:null})]).outsideDirectories[0].durationMs,null);
});

test('multi-scope calls use only their matching outside directory and full elapsed per scope, not apportioned scan time',()=>{
  const other=normalizeRoot(path.resolve('outside-test-external-two'));
  const value=record({scopePaths:[outside,other,workspace],directories:[outside,other,workspace],coverage:[{path:outside,kind:'outside-roots'},{path:other,kind:'outside-roots'},{path:workspace,kind:'indexed-root'}]});
  const {outsideDirectories}=aggregateOutsideDirectories([value]);
  assert.equal(outsideDirectories.length,2);assert.ok(outsideDirectories.every(row=>row.calls===1&&row.durationMs===7&&row.timedCalls===1));
});

test('ranking applies calls, timed elapsed and lastAt tie breaks, including null vs measured zero',()=>{
  const values=[record({path:outside+'-null',durationMs:null,at:1200}),record({path:outside+'-zero',durationMs:0,at:1000}),record({path:outside+'-older',durationMs:2,at:900}),record({path:outside+'-newer',durationMs:2,at:1100}),record({path:outside+'-many',durationMs:null}),record({path:outside+'-many',durationMs:null})];
  assert.deepEqual(aggregateOutsideDirectories(values).outsideDirectories.map(row=>row.path),['-many','-newer','-older','-zero','-null'].map(suffix=>outside+suffix));
});

test('store ranking uses the complete retained session window even when read limit is one',()=>{
  const store=new AnalyticsStore(path.join(workspace,'unused-analytics.json'),{maxRecordsPerSession:500},()=>2000);
  for(let i=0;i<240;i++)store.add(record());
  store.add(record({path:outside+'-latest'}));
  const read=store.read('one',1);assert.equal(read.records.length,1);assert.equal(read.retainedRecords,241);
  assert.equal(read.outsideDirectories[0].path,outside);assert.equal(read.outsideDirectories[0].calls,240);
  assert.deepEqual(store.read('other').outsideDirectories,[]);assert.equal(store.read('other').outsideDirectoriesTruncated,false);
});

test('top 50 and truncation are computed before pagination over all eligible directory groups',()=>{
  const store=new AnalyticsStore(path.join(workspace,'unused-analytics.json'),{},()=>2000);
  for(let i=0;i<51;i++)store.add(record({path:outside+'-'+i,durationMs:i}));
  const read=store.read('one',1);assert.equal(read.outsideDirectories.length,50);assert.equal(read.outsideDirectoriesTruncated,true);
  assert.equal(read.outsideDirectories[0].path,outside+'-50');assert.equal(read.outsideDirectories.at(-1).path,outside+'-1');
  assert.equal(aggregateOutsideDirectories(Array.from({length:50},(_,i)=>record({path:outside+'-'+i}))).outsideDirectoriesTruncated,false);
});

test('ranking reflects retention drops rather than historical backfill and preserves records',()=>{
  const store=new AnalyticsStore(path.join(workspace,'unused-analytics.json'),{maxRecordsPerSession:2},()=>2000);
  const older=record({path:outside+'-old'}),good=record();store.add(older);store.add(good);store.add(record({source:'index'}));
  const before=JSON.stringify(store.document()),read=store.read('one',1);
  assert.equal(read.droppedRecords,1);assert.equal(read.outsideDirectories.length,1);assert.equal(read.outsideDirectories[0].calls,1);
  assert.equal(JSON.stringify(store.document()),before,'aggregation cannot rewrite historical coverage');
});

test('current pure status handles coverage boundaries, exclusions, nested root bypass and external ancestors',()=>{
  assert.equal(status(outside),'available');assert.equal(status(workspace),'covered');assert.equal(status(path.join(workspace,'Source')),'covered');
  assert.equal(status(workspace+'-sibling'),'available');
  const nested=normalizeRoot(path.join(workspace,'Saved','Child'));
  assert.equal(status(nested,{roots:[workspace,nested]}),'excluded','deepest root must not reset excluded ancestry');
  assert.equal(status(path.join(outside,'Saved','Child')),'excluded');assert.equal(status(path.join(outside,'Saved')),'excluded');
  assert.equal(status(path.join(outside,'Saved','Child'),{roots:[workspace,path.join(outside,'Saved')]}),'excluded','an external extra root cannot bypass its excluded basename');
  assert.equal(status(path.join(workspace,'Source','Saved')),'excluded');
  if(process.platform==='win32'){
    assert.equal(status(workspace.toUpperCase()),'covered');
    assert.equal(status(path.join(outside,'sAvEd','Child')),'excluded');
  }
});

test('root limit uses 32 extra-root slots and covered/excluded/broad statuses take precedence',()=>{
  const extras=Array.from({length:32},(_,i)=>outside+'-root-'+i);
  assert.equal(status(outside,{extraRoots:extras}),'root-limit');assert.equal(status(outside,{extraRoots:extras.slice(0,31)}),'available');
  assert.equal(status(workspace,{extraRoots:extras}),'covered');assert.equal(status(path.join(outside,'Saved'),{extraRoots:extras}),'excluded');
  const volume=path.parse(workspace).root;assert.equal(isBroadRoot(volume),true);assert.equal(status(volume,{extraRoots:extras}),'broad-root');
  if(process.platform==='win32')assert.equal(isBroadRoot('\\\\server\\share\\'),true);
});

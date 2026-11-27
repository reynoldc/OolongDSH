import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// No installation, actual profile, temporary files, or Cordis runtime needed.
// Resolve ONLY the production module's six imports to fake module namespaces.
// The source under test is imported as-is, not rewritten or reimplemented.
const sourceUrl=new URL('../bundles/search-index/lib/standard.js',import.meta.url);
const GATE='oolongPresetTransform';
const PRESET='@deepseek-ai/dsh-agent-preset';
const OFFICIAL='@deepseek-ai/dsh-tool-fs-search';
const LOCAL='@local/dsh-search-index';
let serial=0;
const moduleUrl=(source,type='text/javascript')=>`data:${type};base64,${Buffer.from(source).toString('base64')}`;

async function load(options={}){
  const sources=new Map([
    ['@deepseek-ai/cordis',moduleUrl(`
      export class Service { constructor(ctx,name){this.ctx=ctx;this.name=name;ctx.reflect.provide(name,this);} }
      export class Fiber { ${options.missingFiberContract?'':options.resolveConfigOnly?'resolveConfig(){}':'_resolveConfig(){}'} }
      export class EventsService { ${options.missingWaterfall?'':'waterfall(){}'} }
    `)],
    ['@deepseek-ai/cordis-plugin-loader',moduleUrl('export class EntryGroup { static key=Symbol.for("cordis.group"); }')],
    [PRESET,moduleUrl(`export default class AgentPreset {
      static [Symbol.for('cordis.group')]=${!options.missingGroupMarker};
      static Config={dict:${options.missingPluginsSchema?'{}':'{plugins:{}}'}};
    }`)],
    ...[
      ['@deepseek-ai/cordis','4.0.5',options.cordisVersion],
      ['@deepseek-ai/cordis-plugin-loader','1.0.6',options.loaderVersion],
      [PRESET,'0.2.1-rc.3',options.presetVersion],
    ].map(([name,version,override])=>[`${name}/package.json`,moduleUrl(
      JSON.stringify({name,version:override??version}),'application/json')]),
  ]);
  const hooks=registerHooks({resolve(specifier,context,nextResolve){
    if(sources.has(specifier))return {url:sources.get(specifier),shortCircuit:true};
    return nextResolve(specifier,context);
  }});
  try{
    const module=await import(`${sourceUrl.href}?fake=${++serial}`);
    const {default:AgentPreset}=await import(PRESET);
    const {Service}=await import('@deepseek-ai/cordis');
    return {module,Plugin:module.default,AgentPreset,Service};
  }finally{hooks.deregister();}
}

function baseline(){
  return {id:'standard',name:'User standard',description:'preserve description',order:1,
    extra:{nested:[1,{keep:true}]},plugins:[
      {id:'persona',name:'@deepseek-ai/dsh-persona',config:{prefix:'user prefix'}},
      {id:'tool-pwsh',name:'@deepseek-ai/dsh-tool-pwsh',disabled:{__jsExpr:"process.platform !== 'win32'"}},
      {id:'tool-fs-search',name:OFFICIAL,config:{sampleOverCapGlobResults:false},
        disabled:{__jsExpr:'ctx.profileContext.customSearchDisabled'},inject:['userService'],
        isolate:{tools:true},intercept:{tools:{userFlag:true}},userMetadata:{keep:'yes'}},
      {id:'delegation',name:'cordis:group',group:true,config:[{id:'subagent',name:'user:subagent',config:{depth:3}}]},
      {id:'custom',name:'user:custom',config:{unknown:['keep',123]}},
    ]};
}
function fixture(loaded,{config=baseline(),entryOptions={},fiber={},entries,missingEntries=false,brokenEntries=false}={}){
  const warnings=[],provided=new Map(),listeners=[];
  const entry={options:{id:'preset-standard',name:PRESET,inject:[GATE],config,...entryOptions}};
  const owner={entry,runtime:{callback:loaded.AgentPreset},inject:{[GATE]:null},
    parent:{fiber:{}},state:0,...fiber};
  entry.fiber=owner;
  const loader={
    *entries(){if(brokenEntries)throw new Error('unknown Loader entries API');yield* entries??[entry];},
    update(){assert.fail('must not update the Loader');},
    create(){assert.fail('must not create Loader entries');},
    write(){assert.fail('must not persist configuration');},
  };
  if(missingEntries)delete loader.entries;
  const ctx={loader,reflect:{provide(name,value){provided.set(name,value);}},
    logger:{warn(message){warnings.push(message);}},
    on(name,listener,options){listeners.push({name,listener,options});return ()=>{};},
    agentPresets:{register(){assert.fail('must not register/overwrite a preset');}},
  };
  const service=new loaded.Plugin(ctx);
  assert.equal(provided.get(GATE),service,'gate is provided even on a compatibility failure');
  assert.equal(listeners.length,1);
  assert.equal(listeners[0].name,'internal/config');
  assert.deepEqual(listeners[0].options,{global:true,prepend:true});
  function run(raw=config,resolved=raw,thisArg=owner){
    let calls=0;
    const result=listeners[0].listener.call(thisArg,raw,function(...args){
      calls++;
      assert.deepEqual(args,[],'Cordis next() has no replacement arguments');
      return resolved;
    });
    assert.equal(calls,1);
    return result;
  }
  // Cordis 4.1.x: internal/config dispatches (fiber, next) with no `this` binding.
  function runFiberArg(raw=config,resolved=raw,thisArg=undefined){
    let calls=0;
    const result=listeners[0].listener.call(thisArg,owner,function(...args){
      calls++;
      assert.deepEqual(args,[],'Cordis next() has no replacement arguments');
      return resolved;
    });
    assert.equal(calls,1);
    return result;
  }
  return {ctx,service,entry,owner,warnings,run,runFiberArg,listener:listeners[0].listener,config};
}
function freezeDeep(value){
  if(value && typeof value==='object'){
    for(const child of Object.values(value))freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

const supported=await load();
const fake4_1=()=>load({resolveConfigOnly:true,cordisVersion:'4.1.0',loaderVersion:'1.1.0',presetVersion:'0.2.2-rc.5'});

test('exports only a default Host Service class with a Loader dependency',()=>{
  assert.deepEqual(Object.keys(supported.module),['default']);
  assert.ok(supported.Plugin.prototype instanceof supported.Service);
  assert.deepEqual(supported.Plugin.inject,['loader']);
});

test('replaces the unique official row without changing raw config or any other field/row',()=>{
  const raw=freezeDeep(baseline()),snapshot=structuredClone(raw);
  const f=fixture(supported,{config:raw});
  assert.equal(f.service.status.applied,false,'not applied until internal/config fires');
  const result=f.run();
  const expected=structuredClone(snapshot);
  expected.plugins[2].name=LOCAL;
  delete expected.plugins[2].config;
  assert.deepEqual(result,expected);
  assert.deepEqual(raw,snapshot);
  assert.notEqual(result,raw);
  assert.notEqual(result.plugins,raw.plugins);
  for(const i of [0,1,3,4])assert.equal(result.plugins[i],raw.plugins[i]);
  assert.equal(result.plugins[2].disabled,raw.plugins[2].disabled,'do not evaluate disabled expressions');
  assert.equal(f.entry.options.config,raw,'do not overwrite the Loader raw options');
  assert.equal(f.service.status.applied,true);
  assert.match(f.service.status.reason,/Replaced/);
  assert.deepEqual(f.warnings,[]);
  assert.ok(Object.isFrozen(f.service.status));
  const shadow=new Proxy(f.service,{});
  assert.equal(shadow.status,f.service.status,'Cordis shadow/proxy receivers must not fail private-field brand checks');
  assert.throws(()=>{shadow.status={applied:false,reason:'external overwrite'};},TypeError);
});

// Cordis 4.1.0 renamed Fiber._resolveConfig to Fiber.resolveConfig and moved the
// Fiber from `this` to the first listener argument. Both lines must transform.
test('Cordis 4.1.x fiber-argument dispatch and resolveConfig still transform standard',async()=>{
  const loaded=await fake4_1();
  const raw=freezeDeep(baseline()),snapshot=structuredClone(raw);
  const f=fixture(loaded,{config:raw});
  assert.equal(f.service.status.applied,false,'compat check must pass for the 4.1.x contract');
  const result=f.runFiberArg(raw);
  const expected=structuredClone(snapshot);
  expected.plugins[2].name=LOCAL;
  delete expected.plugins[2].config;
  assert.deepEqual(result,expected);
  assert.deepEqual(raw,snapshot);
  assert.equal(f.service.status.applied,true);
  assert.match(f.service.status.reason,/Replaced/);
  assert.deepEqual(f.warnings,[]);
  // The no-`this` shape must not silently skip: an unrelated entry stays intact.
  const other=fixture(loaded,{config:raw,entryOptions:{id:'preset-other'}});
  assert.equal(other.runFiberArg(raw),raw);
  assert.equal(other.service.status.applied,false);
});

test('uses and preserves the inner continuation result, including other transforms',()=>{  const raw=freezeDeep(baseline());
  const resolved={...raw,description:'inner transform description',additional:'keep',
    plugins:[...raw.plugins,{id:'inner',name:'user:inner'}]};
  const f=fixture(supported,{config:raw});
  const result=f.run(raw,resolved);
  const expected={...resolved,plugins:resolved.plugins.map(row=>row.id==='tool-fs-search'
    ? Object.fromEntries(Object.entries({...row,name:LOCAL}).filter(([key])=>key!=='config')) : row)};
  assert.deepEqual(result,expected);
  assert.equal(result.plugins.at(-1),resolved.plugins.at(-1));
  assert.deepEqual(raw,baseline());
});

test('keeps true/false/absent and !!js disabled values and all other row metadata',()=>{
  for(const disabled of [undefined,true,false,{__jsExpr:'throw new Error("do not evaluate")'}]){
    const config=baseline();
    if(disabled===undefined)delete config.plugins[2].disabled;
    else config.plugins[2].disabled=disabled;
    const f=fixture(supported,{config:freezeDeep(config)}),result=f.run();
    assert.equal(result.plugins[2].disabled,disabled);
    assert.equal(Object.hasOwn(result.plugins[2],'disabled'),disabled!==undefined);
    assert.equal(f.service.status.applied,true);
  }
});

test('accepts no/empty/null official config but never forwards the sample setting',()=>{
  for(const configValue of [undefined,{},null,{sampleOverCapGlobResults:true}]){
    const config=baseline();
    if(configValue===undefined)delete config.plugins[2].config;
    else config.plugins[2].config=configValue;
    const f=fixture(supported,{config:freezeDeep(config)}),result=f.run();
    assert.equal(Object.hasOwn(result.plugins[2],'config'),false);
    assert.equal(f.service.status.applied,true);
  }
});

test('an already-local search row is idempotent and retains its own configuration',()=>{
  const config=baseline();
  config.plugins[2].name=LOCAL;
  config.plugins[2].config={glob:true,grepMaxMatches:123,management:false};
  const f=fixture(supported,{config:freezeDeep(config)});
  assert.equal(f.run(),config);
  assert.equal(f.service.status.applied,true);
  assert.match(f.service.status.reason,/already uses/);
  assert.deepEqual(f.warnings,[]);
});

test('unrelated UE/preset/inline events are exact passthroughs and do not change status',()=>{
  const f=fixture(supported);
  const initialStatus=f.service.status;
  const ue=freezeDeep({id:'ue',plugins:[{id:'tool-fs-search',name:OFFICIAL}]}),sentinel={result:'exact next value'};
  const unrelated={...f.owner,entry:{options:{id:'preset-ue',name:PRESET}}};
  assert.equal(f.run(ue,sentinel,unrelated),sentinel);
  assert.equal(f.run(ue,sentinel,null),sentinel);
  assert.equal(f.service.status,initialStatus);
  f.run();
  const appliedStatus=f.service.status;
  const child={...f.owner,parent:{fiber:{entry:f.entry}}};
  assert.equal(f.run(ue,sentinel,child),sentinel,'inline children inherit entry but are not the preset owner');
  assert.equal(f.service.status,appliedStatus);
});

test('custom or structurally changed search baselines warn and leave standard intact',()=>{
  const cases=[
    ['missing row',config=>config.plugins.splice(2,1),/exactly one.*found 0/],
    ['duplicate row',config=>config.plugins.push({...config.plugins[2]}),/exactly one.*found 2/],
    ['changed id',config=>config.plugins[2].id='search-v2',/exactly one.*found 0/],
    ['custom module',config=>config.plugins[2].name='user:search',/Custom search module retained/],
    ['unknown config key',config=>config.plugins[2].config.limit=5,/Unknown official search config retained/],
    ['non-object config',config=>config.plugins[2].config=['custom'],/Unknown official search config retained/],
    ['non-record row',config=>config.plugins[2]=Object.assign([],{id:'tool-fs-search',name:OFFICIAL}),/is not a plugin record/],
    ['missing plugins',config=>delete config.plugins,/config.plugins is not an array/],
  ];
  for(const [name,change,reason] of cases){
    const config=baseline();change(config);
    const snapshot=structuredClone(config),f=fixture(supported,{config:freezeDeep(config)});
    assert.equal(f.run(),config,name);
    assert.deepEqual(config,snapshot,name);
    assert.equal(f.service.status.applied,false,name);
    assert.match(f.service.status.reason,reason,name);
    assert.equal(f.warnings.length,1,name);
    assert.match(f.warnings[0],/standard config left unchanged/,name);
  }
});

test('wrong preset module/config id/runtime callback/gate are fail-open with explicit reasons',()=>{
  const cases=[
    [{entryOptions:{name:'user:preset'}},/Baseline module mismatch/],
    [{fiber:{runtime:{callback:class CustomPreset {}}}},/Baseline module mismatch/],
    [{entryOptions:{inject:[]}},/Missing top-level/],
    [{fiber:{inject:{}}},/Missing top-level/],
    [{config:{...baseline(),id:'custom'}},/Baseline config id mismatch/],
  ];
  for(const [options,reason] of cases){
    const f=fixture(supported,options),snapshot=structuredClone(f.config);
    assert.equal(f.run(),f.config);
    assert.deepEqual(f.config,snapshot);
    assert.equal(f.service.status.applied,false);
    assert.match(f.service.status.reason,reason);
    assert.ok(f.warnings.length>=1);
  }
  const f=fixture(supported);
  const resolved={...f.config,id:'custom'};
  assert.equal(f.run(f.config,resolved),resolved);
  assert.match(f.service.status.reason,/Baseline config id mismatch/);
});

test('supports Loader object-map inject declarations as well as array declarations',()=>{
  const f=fixture(supported,{entryOptions:{inject:{[GATE]:{}}}});
  assert.equal(f.run().plugins[2].name,LOCAL);
  assert.equal(f.service.status.applied,true);
});

test('missing/renamed/ambiguous preset-standard entries are diagnosed without being created',()=>{
  for(const entries of [[],[{options:{id:'renamed',name:PRESET,config:baseline()}}],
    [{options:{id:'preset-standard'}},{options:{id:'preset-standard'}}]]){
    const f=fixture(supported,{entries});
    assert.equal(f.service.status.applied,false);
    assert.match(f.service.status.reason,/missing, renamed, or ambiguous/);
    assert.equal(f.warnings.length,1);
  }
  const f=fixture(supported,{entryOptions:{id:'renamed'}});
  assert.equal(f.run(),f.config);
  assert.match(f.service.status.reason,/missing, renamed, or ambiguous/);
});

test('already activating/loaded/failed presets are never retrofitted or restarted',()=>{
  for(const fiber of [{state:1},{state:2,config:baseline()},{state:3},{state:4},{state:0,inertia:Promise.resolve()}]){
    const f=fixture(supported,{fiber:{...fiber,restart(){assert.fail('must not restart a loaded preset');}}});
    const rawSnapshot=structuredClone(f.config);
    assert.equal(f.run(),f.config);
    assert.deepEqual(f.config,rawSnapshot);
    assert.equal(f.service.status.applied,false);
    assert.match(f.service.status.reason,/already activating or loaded/);
    assert.equal(f.warnings.length,1,'do not repeatedly warn for identical reason');
  }
});

test('version drift and capability drift warn/skip but still provide a ready gate',async()=>{
  const cases=[
    [{cordisVersion:'4.0.6'},/cordis@4.0.6; expected 4\.0\.5 \| 4\.1\.0/],
    [{loaderVersion:'1.0.7'},/cordis-plugin-loader@1.0.7; expected 1\.0\.6 \| 1\.1\.0/],
    [{presetVersion:'0.2.1'},/dsh-agent-preset@0\.2\.1; expected 0\.2\.1-rc\.\* \| 0\.2\.2-rc\.\*/],
    [{missingFiberContract:true},/Unsupported Cordis\/Loader\/AgentPreset/],
    [{missingWaterfall:true},/Unsupported Cordis\/Loader\/AgentPreset/],
    [{missingGroupMarker:true},/Unsupported Cordis\/Loader\/AgentPreset/],
    [{missingPluginsSchema:true},/Unsupported Cordis\/Loader\/AgentPreset/],
  ];
  for(const [options,reason] of cases){
    const loaded=await load(options),f=fixture(loaded);
    assert.equal(f.run(),f.config);
    assert.equal(f.service.status.applied,false);
    assert.match(f.service.status.reason,reason);
    assert.equal(f.warnings.length,1);
  }
  const f=fixture(supported,{missingEntries:true});
  assert.equal(f.run(),f.config);
  assert.match(f.service.status.reason,/Unsupported Cordis\/Loader\/AgentPreset/);
  const broken=fixture(supported,{brokenEntries:true});
  assert.equal(broken.run(),broken.config);
  assert.match(broken.service.status.reason,/Cannot inspect initial Loader entries/);
  assert.equal(broken.warnings.length,1);
});

test('symbol or non-enumerable unknown official config is not silently discarded',()=>{
  for(const key of ['hiddenCustom',Symbol('custom')]){
    const config=baseline();
    Object.defineProperty(config.plugins[2].config,key,{value:123,enumerable:false});
    const f=fixture(supported,{config:freezeDeep(config)});
    assert.equal(f.run(),config);
    assert.equal(config.plugins[2].config[key],123);
    assert.match(f.service.status.reason,/Unknown official search config retained/);
  }
});

test('the original continuation error is propagated, never replaced or swallowed',()=>{
  const f=fixture(supported),failure=new Error('inner Loader error');
  let calls=0;
  assert.throws(()=>f.listener.call(f.owner,f.config,()=>{calls++;throw failure;}),error=>error===failure);
  assert.equal(calls,1);
  assert.equal(f.service.status.applied,false);
  assert.deepEqual(f.warnings,[]);
});

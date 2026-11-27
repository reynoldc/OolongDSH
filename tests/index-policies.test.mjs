import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {IndexPolicies,validatePolicy,validateSymbols} from '../bundles/search-index/lib/policies.js';

const policy=()=>({extraRoots:[path.resolve('engine')],excludes:['Saved','.git'],ttlMs:300000});
test('policy storage preserves workspace isolation, revisions and Unicode',async()=>{
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-index-policies-'));
  try{
    const file=path.join(home,'nested','settings.json'),store=new IndexPolicies(file);
    await store.load();
    const first=path.join(home,'项目甲'),second=path.join(home,'项目乙');
    await store.update(first,policy(),0);await store.update(second,{...policy(),extraRoots:[]},0);
    assert.equal(store.get(first).revision,1);assert.equal(store.get(second).policy.extraRoots.length,0);
    const reopened=new IndexPolicies(file);await reopened.load();assert.deepEqual(reopened.get(first),store.get(first));
    const races=await Promise.allSettled([store.update(first,policy(),1),store.update(first,policy(),1)]);
    assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(races.find(r=>r.status==='rejected').reason.code,'INDEX_SETTINGS_CONFLICT');
    assert.ok(!(await fs.readdir(path.dirname(file))).some(n=>n.endsWith('.tmp')));
  }finally{await fs.rm(home,{recursive:true,force:true});}
});
test('symbol policy is optional, off by default and validated',()=>{
  const off={enabled:false,autoUpdate:false,provider:'',sourceDirs:[],callMacros:[],identMacros:[]};
  assert.equal(validatePolicy(policy()).symbols,undefined,'legacy policies stay unchanged');
  assert.deepEqual(validateSymbols(undefined),off);
  const ok=validateSymbols({enabled:true,provider:'unreal',sourceDirs:['Source','./Plugins/','Source'],callMacros:['J3_INIT_VALUE'],identMacros:[]});
  assert.deepEqual(ok.sourceDirs,['Source','Plugins']);
  assert.equal(ok.autoUpdate,false,'legacy symbol policies normalize the optional switch');
  assert.equal(validateSymbols({...ok,autoUpdate:true}).autoUpdate,true);
  for(const autoUpdate of [null,0,1,'true',{},[]])assert.throws(()=>validateSymbols({...ok,autoUpdate}),/autoUpdate.*boolean/);
  assert.deepEqual(validatePolicy({...policy(),symbols:off}).symbols,off);
  assert.throws(()=>validateSymbols({...off,enabled:true}),/project type/);
  assert.throws(()=>validateSymbols({...off,provider:'godot'}),/Unknown/);
  for(const dir of ['../x','/abs','C:/x','a/../b','a/*',''])assert.throws(()=>validateSymbols({...off,provider:'unreal',sourceDirs:[dir]}),undefined,dir);
  for(const macro of ['1BAD','a b','x(y)'])assert.throws(()=>validateSymbols({...off,provider:'unreal',callMacros:[macro]}));
});
test('policy validation refuses relative paths, glob exclusions and invalid TTL',()=>{
  assert.throws(()=>validatePolicy({...policy(),extraRoots:['relative/engine']}));
  for(const name of ['../Saved','*','a/b','!Saved','a\n'])assert.throws(()=>validatePolicy({...policy(),excludes:[name]}));
  for(const ttlMs of [0,999,86400001,1000.5,Infinity])assert.throws(()=>validatePolicy({...policy(),ttlMs}));
  assert.deepEqual(validatePolicy({...policy(),extraRoots:[],excludes:[]}),{extraRoots:[],excludes:[],ttlMs:300000});
});

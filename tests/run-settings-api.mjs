import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import vm from 'node:vm';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd();
const packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-settings-api-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier==='zod')return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx;
let client;
const controllers=[];
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {default:Subprocess}=await import('@deepseek-ai/dsh-subprocess-local');
  const {default:Typert}=await import('@deepseek-ai/dsh-typert-registry');
  const {remoteMethods}=await import('@deepseek-ai/dsh-typert-protocol');
  const load=file=>import(pathToFileURL(path.join(packageRoot,'lib',file)).href);
  const policies=await load('policies.js'),{default:Index}=await load('service.js'),{default:Api}=await load('settings-api.js');
  const workspace=path.join(home,'workspace'),engine=path.join(home,'engine'),other=path.join(home,'other');
  await fs.mkdir(workspace);await fs.mkdir(engine);await fs.mkdir(other);
  await fs.writeFile(path.join(workspace,'A.h'),'hello\n');await fs.writeFile(path.join(engine,'Engine.h'),'hello\n');
  ctx=new Context();ctx.provide('profileContext',{cwd:workspace});
  await ctx.plugin(Subprocess);await ctx.plugin(Typert);await ctx.plugin(policies);await ctx.plugin(Index,{extraRoots:[],ttlMs:300000,excludes:['Saved']});await ctx.plugin(Api);
  const {TypertGatewayService}=await import('@deepseek-ai/dsh-api-gateway');
  ctx.provide('remoteAccess',{decide:()=>({kind:'allow'})});
  await ctx.plugin(TypertGatewayService,{});
  const peer={principal:{kind:'owner'},signal:new AbortController().signal};
  const rpc=(method,request,caller=peer)=>ctx.typertGateway.invokeRpc('searchIndexSettings/'+method,{args:{request}},new AbortController().signal,caller);
  assert.equal((await rpc('read',{})).ok,true);
  assert.equal((await rpc('read',{workspace:'relative'})).ok,false);
  assert.equal((await rpc('read',{}, {principal:{kind:'member'},signal:new AbortController().signal})).error.code,'gateway/forbidden');
  const api=ctx.searchIndexSettings;
  const before=await api.read({});assert.equal(before.workspace.replaceAll('\\','/'),workspace.replaceAll('\\','/'));
  assert.equal(before.revision,0);assert.equal(before.indexed,false);
  const policy={extraRoots:[engine],excludes:['Saved','.git'],ttlMs:10000};
  const saved=await api.save({workspace,expectedRevision:0,policy});assert.equal(saved.revision,1);assert.equal(saved.roots.length,2);
  assert.deepEqual(ctx.searchIndex.policyFor(other).extraRoots,[],'workspace override leaked elsewhere');
  await assert.rejects(api.save({workspace,expectedRevision:0,policy}),error=>error.code==='index-settings/conflict');
  assert.equal(ctx.typert.local.get('searchIndexSettings/save').parameters[0].codec.create().safeParse({workspace,policy,expectedRevision:0,extra:true}).success,false);
  const rebuilt=await api.rebuild({workspace},new AbortController().signal);assert.equal(rebuilt.indexed,true);assert.equal(rebuilt.indexedRoots.length,2);
  assert.equal((await ctx.searchIndex.query(workspace,'Engine.h')).total,1);
  const replacement=await api.save({workspace,expectedRevision:1,policy:{...policy,extraRoots:[]}});assert.equal(replacement.configurationMatches,false);
  assert.equal((await ctx.searchIndex.query(workspace,'Engine.h')).total,0);
  assert.equal((await api.read({workspace})).configurationMatches,true);
  const reopened=new policies.IndexPolicies(ctx.searchIndexPolicies.file);await reopened.load();assert.equal(reopened.get(workspace).revision,2);
  const unauthorized=ctx.extend({invocation:{peer:{principal:{kind:'member'}}}}).get('searchIndexSettings');
  await assert.rejects(unauthorized.read({workspace}),error=>error.code==='gateway/forbidden');
  await assert.rejects(api.read({workspace:'relative/path'}),error=>error.code==='gateway/bad-request');
  const markers=remoteMethods(api).map(m=>m.method).sort();assert.deepEqual(markers,['cancel','clear','read','rebuild','save']);
  const cleared=await api.clear({workspace});assert.equal(cleared.indexed,false);
  await ctx.typert.local.get('searchIndexSettings/read').result.create().parseAsync(await api.read({workspace}));
  // Exercise the actual ClientRemoteService, not a fake namespace: plain
  // typert.remotes.register cannot create a remote service; $mount must do it.
  client=new Context();await client.plugin(Typert);
  client.provide('connection',{interactions:'none',rpc:{open(){},call:async(_prefix,endpoint,payload,signal)=>ctx.typertGateway.invokeRpc(endpoint,JSON.parse(JSON.stringify(payload)),signal,peer)}});
  const ClientGateway=await import('@deepseek-ai/dsh-api-gateway/client');await client.plugin(ClientGateway);
  const localeDictionaries={};client.provide('locale',{bind:ns=>key=>localeDictionaries[ns]?.zh?.[key]??key,
    register:(ns,dictionaries)=>{localeDictionaries[ns]=dictionaries;return ()=>{};}});
  const pages=[];client.provide('slots',{inject:(_name,callback)=>callback(),register:(options,component)=>{pages.push({options,component});return ()=>{};}});
  const {z}=await import('zod');
  let clientExports;
  const sandbox={window:{__ModuleLoader__:{load:registration=>{clientExports=registration.factory(specifier=>{
    if(specifier==='zod')return {z};if(specifier==='react')return {createElement(){}};throw new Error('unexpected client require '+specifier);});}}},
    AbortController,setInterval,clearInterval,setTimeout,clearTimeout,console};
  vm.runInNewContext(await fs.readFile(path.join(packageRoot,'lib/client.js'),'utf8'),sandbox);
  await client.plugin(clientExports);
  assert.ok(client.get('remote.searchIndexSettings'),'actual Client Remote namespace was not mounted');
  assert.equal(pages.length,1);assert.equal(pages[0].options.name,'settings.section');assert.equal(pages[0].options.id,'search-index');
  const controller=pages[0].options.inject().controller;controllers.push(controller);
  await controller.refresh();assert.ok(controller.getSnapshot().view,'client-to-gateway read failed');
  controller.edit('ttlSeconds','15');assert.equal(await controller.save(),true,'client save failed');
  assert.equal((await api.read({workspace})).policy.ttlMs,15000);
  console.log('PASS actual client namespace: $mount, settings.section registration, client controller read/save through real Typert gateway');
  console.log('PASS settings API: save/read/rebuild/clear, optimistic revision, persisted policy, workspace isolation, owner restriction, codecs and Remote markers');
}finally{for(const controller of controllers)controller.dispose();await client?.fiber.dispose();await ctx?.fiber.dispose();hooks.deregister();if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;await fs.rm(home,{recursive:true,force:true});}

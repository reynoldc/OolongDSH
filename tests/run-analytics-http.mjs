// Desktop's real HTTP WebServer + Connection RPC adapter + Typert gateway.
// Only loopback port 0, a disposable metadata home, and in-memory test auth.
// No GUI, installed profiles, or existing credentials are opened or changed.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const runtime=process.argv[2],repo=process.cwd(),packageRoot=process.argv[3]??path.join(repo,'bundles/search-index');
assert.ok(runtime,'Desktop runtime path is required');
const home=await fs.mkdtemp(path.join(os.tmpdir(),'oolong-analytics-http-'));
const oldHome=process.env.DSH_HOME;process.env.DSH_HOME=home;
const hooks=registerHooks({resolve(specifier,context,next){if(specifier.startsWith('@deepseek-ai/')||specifier==='zod')return next(specifier,{...context,parentURL:pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href});return next(specifier,context);}});
let ctx,client;
try{
  const {Context}=await import('@deepseek-ai/cordis');
  const {default:WebServer}=await import('@deepseek-ai/dsh-host-webserver');
  const Connection=await import('@deepseek-ai/dsh-client-connection');
  const {installConnection}=await import('@deepseek-ai/dsh-client-connection/client');
  const {default:Typert}=await import('@deepseek-ai/dsh-typert-registry');
  const {TypertGatewayService}=await import('@deepseek-ai/dsh-api-gateway');
  const load=file=>import(pathToFileURL(path.join(packageRoot,'lib',file)).href);
  const {default:Analytics}=await load('analytics.js'),{default:Api}=await load('analytics-api.js');
  const workspace=path.join(home,'workspace');await fs.mkdir(workspace);
  ctx=new Context();
  // A parent plugin's await() settles its own transition, not necessarily all
  // newly spawned ctx.inject child fibers. Drain actual Cordis lifecycle work;
  // never sleep or retry HTTP to mask an unready or unclaimed endpoint.
  async function settleLifecycle(){
    for(let round=0;round<20;round++){
      const fibers=[...ctx.registry.values()].flatMap(runtime=>[...runtime.fibers]);
      await Promise.all(fibers.map(fiber=>fiber.await()));
      const current=[...ctx.registry.values()].flatMap(runtime=>[...runtime.fibers]);
      if(current.every(fiber=>!fiber.inertia&&fibers.includes(fiber)))return;
    }
    assert.fail('Cordis plugin lifecycle did not settle');
  }
  // BrowserAuth itself generates its signing secret into this memory provider.
  // This is NOT the installed credentials service and never reads user secrets.
  const credentialRecords=new Map();
  ctx.provide('credentials',{async modifyRecord(key,update){const next=await update(credentialRecords.get(key));if(next!==undefined)credentialRecords.set(key,next);return credentialRecords.get(key);}});
  ctx.provide('workingDirectory',{get:()=>workspace});
  ctx.provide('searchIndex',{rootsFor:()=>[workspace],excludesFor:()=>[]});
  // Deliberately permissive access fixture: the service's owner-only guard must
  // still deny a real member Peer. No installed grants or session data are used.
  ctx.provide('remoteAccess',{decide:()=>({kind:'allow'})});
  const webFiber=ctx.plugin(WebServer,{host:'127.0.0.1',port:0,compression:'none'});await webFiber;
  let connectionFiber=ctx.plugin(Connection,{});await connectionFiber;
  await ctx.plugin(Typert);
  let apiFiber;
  let gatewayFiber=ctx.plugin(TypertGatewayService,{});await gatewayFiber;await settleLifecycle();
  const origin=ctx.webServer.getOrigin(),port=ctx.webServer.port;
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);assert.ok(port>0);
  // Only the token-to-cookie exchange is mounted at root, not a replacement GUI.
  const removeRoot=ctx.webServer.register({kind:'exact',path:'/',handler:(req,res)=>{if(ctx.connection.authorizeIndex(req,res)){res.writeHead(204);res.end();}}});
  let serial=0;
  function request(endpoint,body,options={}){
    const url=new URL(endpoint,origin),headers={...(options.cookie?{cookie:options.cookie}:{}),...(options.headers??{})};
    if(body!==undefined&&!Object.hasOwn(headers,'content-type'))headers['content-type']='application/json';
    const text=body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body);
    return new Promise((resolve,reject)=>{
      const req=http.request(url,{method:options.method??(body===undefined?'GET':'POST'),headers,agent:false},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);res.on('end',()=>{const text=Buffer.concat(chunks).toString('utf8');let json;try{json=JSON.parse(text);}catch{}resolve({status:res.statusCode,headers:res.headers,text,json});});});
      req.setTimeout(5000,()=>req.destroy(new Error('isolated analytics HTTP request timed out')));req.on('error',reject);req.end(text);
    });
  }
  function envelope(input,method='searchIndexAnalytics/read'){return {type:'client-request',rpcId:'analytics-http-'+(++serial),method,payload:{args:{request:input}}};}
  const post=(input,options={})=>request('/api/searchIndexAnalytics/read',envelope(input),options);
  const exchange=await request(ctx.connection.authenticatedUrl(origin+'/'));
  assert.equal(exchange.status,303);assert.equal(exchange.headers.location,'./');
  const ownerCookie=exchange.headers['set-cookie'][0].split(';',1)[0];
  assert.equal(credentialRecords.size,1,'auth secret must exist only in test memory');
  const beforeMount=await post({sessionId:'http-fixture'},{cookie:ownerCookie});
  assert.equal(beforeMount.status,404,'gateway without Analytics API should not claim endpoint');
  console.log('HTTP_UNMOUNTED_PASS authenticated404 before Analytics store/API mounting');
  await ctx.plugin(Analytics);
  assert.equal(path.dirname(ctx.searchIndexAnalyticsStore.store.file),path.join(home,'storages','search-index'),'analytics metadata escaped test home');
  apiFiber=ctx.plugin(Api);await apiFiber;await settleLifecycle();
  assert.equal(apiFiber.state,2,'Analytics API fiber did not reach loaded state');
  assert.ok(ctx.get('searchIndexAnalytics'),'Analytics API service was not provided');
  assert.ok(ctx.typert.local.get('searchIndexAnalytics/read'),'Analytics strict descriptor was not registered');
  assert.equal(ctx.typertGateway.claimsEndpoint('searchIndexAnalytics/read'),true,'mounted Analytics endpoint is unclaimed');
  const read=await post({sessionId:'http-fixture'},{cookie:ownerCookie});
  assert.equal(read.status,200,read.text);assert.equal(read.json.type,'server-response');
  assert.equal(read.json.result.ok,true,read.text);assert.equal(read.json.result.value.sessionId,'http-fixture');
  assert.equal(read.json.result.value.retainedRecords,0);assert.ok(read.json.result.value.collectionStartedAt);
  console.log('HTTP_OWNER_PASS POST /api/searchIndexAnalytics/read HTTP200 real response envelope');
  // Also use the shipped Client Connection serializer/correlation parser over
  // a real TCP request. Only the fetch origin and cookie are test overrides.
  client=new Context();
  installConnection(client,{transport:{fetch:async(input,init)=>{const res=await request('/'+String(input),init.body,{method:init.method,cookie:ownerCookie,headers:init.headers});return new Response(res.text,{status:res.status,headers:res.headers});}}});
  const clientReply=await client.connection.rpc.call('/api','searchIndexAnalytics/read',{args:{request:{sessionId:'client-http-fixture'}}},new AbortController().signal);
  assert.equal(clientReply.ok,true);assert.equal(clientReply.value.sessionId,'client-http-fixture');
  const missing=await post({sessionId:'http-fixture'});assert.equal(missing.status,401);assert.equal(missing.text,'unauthorized');
  const forged=await post({sessionId:'http-fixture'},{cookie:ownerCookie+'-invalid'});assert.equal(forged.status,401);
  const crossOrigin=await post({sessionId:'http-fixture'},{cookie:ownerCookie,headers:{origin:'http://evil.invalid'}});assert.equal(crossOrigin.status,403);
  console.log('HTTP_AUTH_PASS missing/forged401 and untrusted-origin403 before gateway');
  // The release's /connect creates owner operators only. After a genuine
  // signed-cookie exchange, replace this isolated admission record with an
  // actual member Peer. This tests the member service boundary, not an external
  // member login feature that this Desktop version does not expose.
  const connected=await request(ctx.connection.authenticatedUrl(origin+'/connect'));
  assert.equal(connected.status,302);
  const apiCookie=connected.headers['set-cookie'][0].split(';',1)[0];
  assert.equal(ctx.connection.peers.size,1);
  const [admittedId,ownerRecord]=[...ctx.connection.peers][0];
  const memberPeer=ctx.connection.createPeer({principal:{kind:'member'},interactions:'none'});
  ctx.connection.peers.set(admittedId,{peer:memberPeer,ownsSocket:false});await ownerRecord.peer.dispose();
  const member=await post({sessionId:'http-fixture'},{cookie:apiCookie});
  assert.equal(member.status,200,member.text);assert.equal(member.json.result.ok,false);assert.equal(member.json.result.error.code,'gateway/forbidden');
  assert.ok(!member.text.includes('collectionStartedAt'),'member response leaked analytics view');
  console.log('HTTP_MEMBER_PASS admitted real member Peer forbidden in HTTP200 RPC envelope');
  for(const invalid of [{sessionId:'../escape'},{sessionId:''},{sessionId:'http-fixture',limit:0},{sessionId:'http-fixture',limit:201},{sessionId:'http-fixture',limit:1.5},{sessionId:'http-fixture',unexpected:true}]){
    const res=await post(invalid,{cookie:ownerCookie});assert.equal(res.status,200,res.text);assert.equal(res.json.result.ok,false,res.text);assert.equal(res.json.result.error.code,'gateway/input-invalid',res.text);
  }
  const mismatch=await request('/api/searchIndexAnalytics/read',envelope({sessionId:'http-fixture'},'other/read'),{cookie:ownerCookie});
  assert.equal(mismatch.status,200);assert.equal(mismatch.json.result.error.code,'gateway/bad-request');
  const bare=await request('/api/searchIndexAnalytics/read',{args:{request:{sessionId:'http-fixture'}}},{cookie:ownerCookie});
  assert.equal(bare.status,200);assert.equal(bare.json.result.error.code,'gateway/bad-request');
  assert.equal((await request('/api/searchIndexAnalytics/read','{invalid',{cookie:ownerCookie})).status,400);
  assert.equal((await request('/api/searchIndexAnalytics/read','{}',{cookie:ownerCookie,headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await request('/api/searchIndexAnalytics/read',undefined,{cookie:ownerCookie})).status,404);
  assert.equal((await request('/api/noSuchAnalytics/read',envelope({sessionId:'http-fixture'},'noSuchAnalytics/read'),{cookie:ownerCookie})).status,404);
  console.log('HTTP_INPUT_PASS strict identity/limit/unknown fields, envelope, JSON and content type');
  // Endpoint ownership is live, not a hardcoded route. A never-mounted API
  // returned404 above. Withdrawn definitions intentionally retain a gateway
  // tombstone (HTTP200 definition-unavailable), forbidding SRC fallback.
  await apiFiber.dispose();
  const disposedApi=await post({sessionId:'http-fixture'},{cookie:ownerCookie});
  assert.equal(disposedApi.status,200,'seen endpoints remain claimed by gateway');
  assert.equal(disposedApi.json.result.ok,false,'disposed endpoint remained callable');
  assert.equal(disposedApi.json.result.error.code,'gateway/definition-unavailable');
  apiFiber=ctx.plugin(Api);await apiFiber;await settleLifecycle();
  assert.equal(ctx.typertGateway.claimsEndpoint('searchIndexAnalytics/read'),true);
  assert.equal((await post({sessionId:'http-fixture'},{cookie:ownerCookie})).json.result.ok,true);
  await gatewayFiber.dispose();
  assert.equal((await post({sessionId:'http-fixture'},{cookie:ownerCookie})).status,404,'disposed gateway interceptor remained active');
  gatewayFiber=ctx.plugin(TypertGatewayService,{});await gatewayFiber;await settleLifecycle();
  assert.equal(ctx.typertGateway.claimsEndpoint('searchIndexAnalytics/read'),true);
  assert.equal((await post({sessionId:'http-fixture'},{cookie:ownerCookie})).json.result.ok,true);
  await connectionFiber.dispose();
  assert.equal(memberPeer.signal.aborted,true,'member Peer survived Connection disposal');
  assert.equal((await post({sessionId:'http-fixture'},{cookie:ownerCookie})).status,404,'disposed /api transport remained mounted');
  connectionFiber=ctx.plugin(Connection,{});await connectionFiber;await settleLifecycle();
  assert.equal(ctx.typertGateway.claimsEndpoint('searchIndexAnalytics/read'),true);
  assert.equal((await post({sessionId:'http-fixture'},{cookie:ownerCookie})).json.result.ok,true,'same test owner cookie failed Connection reactivation');
  assert.equal((await post({sessionId:'http-fixture'},{cookie:apiCookie})).status,401,'disposed API operator was revived by its old credential');
  removeRoot();await client.fiber.dispose();client=undefined;await ctx.fiber.dispose();ctx=undefined;
  await new Promise((resolve,reject)=>{const socket=net.connect({host:'127.0.0.1',port});socket.setTimeout(1000,()=>{socket.destroy();reject(new Error('disposed test listener timed out'));});socket.on('connect',()=>{socket.destroy();reject(new Error('disposed test listener still accepts TCP'));});socket.on('error',error=>{assert.equal(error.code,'ECONNREFUSED');resolve();});});
  console.log('HTTP_LIFECYCLE_PASS API withdrawal definition-unavailable200; gateway/Connection disposal404 and reactivation200; Peer revoked401; listener closed');
  console.log('ANALYTICS_HTTP_PASS genuine Desktop0.2.1-rc.5 TCP HTTP WebServer+Connection+Gateway; no installed profile or credentials touched');
}finally{
  await client?.fiber.dispose();await ctx?.fiber.dispose();hooks.deregister();
  if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;
  assert.equal(path.dirname(home),path.resolve(os.tmpdir()));assert.ok(path.basename(home).startsWith('oolong-analytics-http-'));
  await fs.rm(home,{recursive:true,force:true});
}

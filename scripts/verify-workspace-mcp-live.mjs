// Explicit opt-in only: local BAT processes, catalog/schema/bridge_ping, never Editor lifecycle/business calls.
import path from 'node:path';
import fs from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const argv=process.argv.slice(2),runtime=argv.shift(),diagnosticTimeout=argv.at(-1)==='--diagnostic-bridge-budget';if(diagnosticTimeout)argv.pop();
if(!runtime||!path.isAbsolute(runtime)||argv.length!==2||!argv.every(path.isAbsolute))throw new Error('Usage: bundled Electron verify-workspace-mcp-live.mjs <runtime> <approved-D-root> <approved-E-root> [--diagnostic-bridge-budget]');
const anchor=pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh/package.json')).href;
const hooks=registerHooks({resolve(specifier,context,next){return specifier.startsWith('@modelcontextprotocol/')?next(specifier,{...context,parentURL:anchor}):next(specifier,context);}});
const {createSdkConnection,discover}=await import('../bundles/workspace-mcp/lib/connection.js');
const {createPhepValidator}=await import('../bundles/workspace-mcp/lib/phep.js');
const receipt={kind:diagnosticTimeout?'diagnostic-extended-bridge-budget':'authorized-read-only-adapter-proof',started:new Date().toISOString(),node:process.versions.node,electron:process.versions.electron,projects:[],...(diagnosticTimeout?{productionTimeoutUnchanged:true,diagnosticBridgeTimeoutMs:60000}:{}),limits:['No active profile, Workspace binding, Editor lifecycle, PIE or UE business calls','Live adapter identity proof is not service-side atomic write authorization']};
try{
  for(const root of argv){
    const calls=[],result={workspacePath:await fs.realpath(root),status:'unavailable',calls};let connection;
    try{
      const validator=createPhepValidator(),binding=await validator.prepare({workspacePath:result.workspacePath,cwd:result.workspacePath,command:path.join(result.workspacePath,'Plugins/PHEditorPortal/Tools/StartPHEditorPortalMCP.bat'),args:[],env:{},serverName:'PHEditorPortal',validator:'phep',identityMode:'strict'});
      const signal=AbortSignal.timeout(120000);
      connection=await createSdkConnection(binding,{signal,timeout:15000});result.gatewayPid=connection.pid;
      const raw=connection.rawRequest.bind(connection);
      connection.rawRequest=(method,params={},options={})=>{
        if(!['tools/list','resources/list','resources/templates/list'].includes(method)&&!(method==='tools/call'&&(params.name==='list_tools'&&params.arguments?.domain==='editor'&&params.arguments?.query==='bridge_ping'||params.name==='describe_tool'&&params.arguments?.tool_name==='bridge_ping'||params.name==='editor_tools'&&params.arguments?.op==='bridge_ping'&&Object.keys(params.arguments?.params??{}).length===0)))throw new Error('LIVE_PROBE_ALLOWLIST');
        const call={method,started:new Date().toISOString(),...method==='tools/call'?{name:params.name,arguments:params.arguments}:{params}};calls.push(call);const started=performance.now();if(diagnosticTimeout&&method==='tools/call'&&params.name==='editor_tools')options={...options,timeout:60000};return raw(method,params,options).then(response=>{call.elapsedMs=Math.round(performance.now()-started);if(method==='tools/call'&&params.name==='editor_tools'){let envelope=response.structuredContent;if(!envelope&&response.content?.[0]?.type==='text'){try{envelope=JSON.parse(response.content[0].text);}catch{}}result.pingStatus={isError:response.isError,ok:envelope?.ok,errorCode:envelope?.error?.code,message:envelope?.error?.message};}return response;},error=>{call.elapsedMs=Math.round(performance.now()-started);call.errorCode=error.code;if(method==='tools/call'&&params.name==='editor_tools')result.pingTransportError={code:error.code,message:String(error.message??'').slice(0,1024)};throw error;});
      };
      const catalog=await discover(connection,{signal});result.catalog={tools:catalog.tools.map(t=>t.name),resources:catalog.resources.length,templates:catalog.templates.length,fingerprint:createHash('sha256').update(JSON.stringify(catalog)).digest('hex')};
      const identity=await validator.initialize(connection,binding,signal);
      await validator.beforeRequest(connection,binding,'tools/call',{name:'editor_tools',arguments:{op:'bridge_ping',params:{}}},identity,signal);
      result.identity=identity;result.status='verified';
    }catch(error){result.errorCode=error.code??'LIVE_PROBE_FAILED';}
    finally{await connection?.close();result.connectionClosed=connection?.closed??true;}
    receipt.projects.push(result);
  }
}finally{hooks.deregister();}
receipt.status=receipt.projects.length===2&&receipt.projects.every(p=>p.status==='verified')?'pass':'incomplete';
console.log('WORKSPACE_MCP_LIVE_REPORT '+JSON.stringify(receipt));
if(receipt.status!=='pass')process.exitCode=2;

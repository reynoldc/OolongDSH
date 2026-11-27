import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const electron=process.env.OOLONG_TEST_ELECTRON ?? path.join(process.env.LOCALAPPDATA ?? '', 'Programs','DeepSeek Harness','DeepSeek Harness.exe');
const runtime=path.join(path.dirname(electron),'resources','app.asar','dsh');

test('actual Desktop Loader activates the UE source snapshot', {skip:!fs.existsSync(electron),timeout:60000},()=>{
  const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'oolong-bootstrap-fixture-'));
  try {
    // Only a fixture profile is used. No actual Desktop profile is read or written.
    fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:'diagnostic-profile',private:true,
      dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
    fs.writeFileSync(path.join(fixture,'cordis.patch.yml'),'[]\n');
    fs.writeFileSync(path.join(fixture,'cordis.yml'),'[]\n');
    const settingsText=JSON.stringify({version:1,revision:7,bindings:[{id:'snapshot-only',workspaceId:'not-live',workspacePath:fixture,
      serverName:'DormantFixture',command:process.execPath,args:['--must-not-launch'],cwd:fixture,env:{TOKEN:'SNAPSHOT_SECRET'},enabled:true,identityMode:'unverified',revision:7}]});
    fs.writeFileSync(path.join(fixture,'workspace-mcp.settings.json'),settingsText,'utf8');
    const staleTarget=path.join(fixture,'stale-target');
    const staleLink=path.join(fixture,'node_modules','@local','dsh-unreferenced-old-plugin');
    fs.mkdirSync(staleTarget);fs.mkdirSync(path.dirname(staleLink),{recursive:true});
    fs.symlinkSync(staleTarget,staleLink,'junction');
    assert.equal(path.dirname(staleTarget),fixture);fs.rmdirSync(staleTarget);
    const result=spawnSync(electron,['--expose-internals',path.join(repo,'scripts','diagnose-runtime.mjs'),runtime,fixture,'--activate','--source'],{
      cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:55000,maxBuffer:2*1024*1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    const line=result.stdout.split('\n').find(l=>l.startsWith('ACTUAL_ROSTER '));
    assert.ok(line,'Registry output missing');
    const ue=JSON.parse(line.slice('ACTUAL_ROSTER '.length)).find(p=>p.id==='ue');
    assert.ok(ue);
    assert.equal(ue.broken,undefined);
    const toolLine=result.stdout.split('\n').find(l=>l.startsWith('UE_TOOL_CHECK '));
    const {names}=JSON.parse(toolLine.slice('UE_TOOL_CHECK '.length));
    for(const name of ['glob','grep','search_index','symbol_query','symbol_index','ue_export_asset','wait_agents','exit_plan_mode'])assert.ok(names.includes(name),name);
    const retrieval=result.stdout.split('\n').filter(line=>line.startsWith('SYMBOL_RETRIEVAL_RULES_CHECK '))
      .map(line=>JSON.parse(line.slice('SYMBOL_RETRIEVAL_RULES_CHECK '.length)));
    assert.deepEqual(retrieval.map(row=>row.preset).sort(),['standard','ue']);
    for(const row of retrieval){assert.equal(row.scopedPrompt,true);assert.equal(row.wireDescriptions,true);assert.equal(row.hardGate,false);}
    assert.ok(!names.includes('workflow'));
    const row=prefix=>JSON.parse(result.stdout.split('\n').find(line=>line.startsWith(prefix+' ')).slice(prefix.length+1));
    assert.equal(row('BUNDLE_CHECK_PLAN').workspaceMcp,true);
    const api=row('WORKSPACE_MCP_API_CHECK');
    assert.equal(api.revision,7);assert.equal(api.bindings,1);assert.equal(api.ownerOnly,true);assert.equal(api.rpc,true);assert.equal(api.environmentRedacted,true);assert.equal(api.privateProfile,true);
    assert.deepEqual(Object.fromEntries(Object.entries(row('WORKSPACE_MCP_DORMANT_CHECK')).filter(([key])=>key!=='note')),
      {state:'dormant',connections:0,pending:0,owners:0,requests:0,agents:0});
    assert.equal(row('WORKSPACE_MCP_CLIENT_GRAPH_CHECK').id,'@local/dsh-workspace-mcp');
    assert.ok(!result.stdout.includes('SNAPSHOT_SECRET')&&!result.stderr.includes('SNAPSHOT_SECRET'),'Diagnostic output must not expose environment values');
    assert.equal(fs.readFileSync(path.join(fixture,'workspace-mcp.settings.json'),'utf8'),settingsText,'Diagnostic must preserve machine-local settings bytes');
    // A true read-only source preflight must leave this fixture configuration alone.
    assert.equal(fs.readFileSync(path.join(fixture,'cordis.patch.yml'),'utf8'),'[]\n');
    assert.match(result.stdout,/SNAPSHOT_IGNORED_UNREFERENCED_DANGLING_LINK @local\/dsh-unreferenced-old-plugin/);
    assert.ok(fs.lstatSync(staleLink).isSymbolicLink(),'read-only preflight must preserve dangling live links');
    // A manifest-referenced missing package must never be ignored.
    const manifestPath=path.join(fixture,'package.json');
    const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    manifest.dependencies['@local/dsh-unreferenced-old-plugin']='file:'+staleTarget;
    fs.writeFileSync(manifestPath,JSON.stringify(manifest));
    const missing=spawnSync(electron,['--expose-internals',path.join(repo,'scripts','diagnose-runtime.mjs'),runtime,fixture,'--activate','--source'],{
      cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:20000,maxBuffer:2*1024*1024,
    });
    assert.ifError(missing.error);assert.notEqual(missing.status,0);
    assert.match(missing.stdout+'\n'+missing.stderr,/Required profile dependency is missing/);
  } finally {fs.rmSync(fixture,{recursive:true,force:true});}
});

function diagnosticFixture(){
  const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'oolong-conditional-fixture-'));
  fs.writeFileSync(path.join(fixture,'package.json'),JSON.stringify({name:'conditional-profile',private:true,
    dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}),'utf8');
  fs.writeFileSync(path.join(fixture,'cordis.patch.yml'),'[]\n','utf8');
  fs.writeFileSync(path.join(fixture,'cordis.yml'),'[]\n','utf8');
  return fixture;
}
function runDiagnostic(fixture,args=[]){
  return spawnSync(electron,['--expose-internals',path.join(repo,'scripts/diagnose-runtime.mjs'),runtime,fixture,'--activate',...args],
    {cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:55000,maxBuffer:2*1024*1024});
}

test('workspace MCP-only source snapshot does not require unrelated bundles', {skip:!fs.existsSync(electron),timeout:60000},()=>{
  const fixture=diagnosticFixture();
  try{
    const result=runDiagnostic(fixture,['--source','--source-packages=@local/dsh-workspace-mcp','--selected-packages=@local/dsh-workspace-mcp']);
    assert.ifError(result.error);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    const plan=JSON.parse(result.stdout.split('\n').find(line=>line.startsWith('BUNDLE_CHECK_PLAN ')).slice('BUNDLE_CHECK_PLAN '.length));
    assert.deepEqual(plan.actual,['@local/dsh-workspace-mcp']);assert.equal(plan.search,false);assert.equal(plan.uePreset,false);
    assert.match(result.stdout,/WORKSPACE_MCP_API_CHECK /);assert.match(result.stdout,/WORKSPACE_MCP_DORMANT_CHECK /);assert.match(result.stdout,/WORKSPACE_MCP_CLIENT_GRAPH_CHECK /);
    assert.ok(!result.stdout.includes('UE_TOOL_CHECK ')&&!result.stdout.includes('SETTINGS_API_CHECK '),'No unrelated UE/index assertions should run');
    assert.equal(fs.existsSync(path.join(fixture,'workspace-mcp.settings.json')),false,'A dormant read must not create live settings');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture,'package.json'),'utf8')).dependencies,{});
  }finally{fs.rmSync(fixture,{recursive:true,force:true});}
});

test('actual installed profile without the fourth bundle skips only workspace MCP checks', {skip:!fs.existsSync(electron),timeout:60000},()=>{
  const fixture=diagnosticFixture();
  try{
    const catalog=JSON.parse(fs.readFileSync(path.join(repo,'scripts/bundles.json'),'utf8'));
    const oldBundles=catalog.filter(bundle=>bundle.name!=='@local/dsh-workspace-mcp');
    const manifestPath=path.join(fixture,'package.json');const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    for(const bundle of oldBundles){
      const target=path.join(fixture,'node_modules',bundle.name);
      fs.cpSync(path.join(repo,bundle.path),target,{recursive:true,filter:src=>!src.split(path.sep).includes('node_modules')});
      manifest.dependencies[bundle.name]='0.1.0';manifest.dsh.profile.bundles.push(bundle.name);
    }
    fs.writeFileSync(manifestPath,JSON.stringify(manifest),'utf8');
    const bytes=fs.readFileSync(manifestPath,'utf8');
    const result=runDiagnostic(fixture);
    assert.ifError(result.error);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
    assert.match(result.stdout,/WORKSPACE_MCP_CHECK_SKIPPED .*bundle-not-in-actual-profile/);
    assert.ok(!result.stdout.includes('WORKSPACE_MCP_API_CHECK ')&&!result.stdout.includes('WORKSPACE_MCP_DORMANT_CHECK '));
    assert.match(result.stdout,/UE_TOOL_CHECK /);assert.match(result.stdout,/SETTINGS_CLIENT_GRAPH_CHECK /);
    assert.equal(fs.readFileSync(manifestPath,'utf8'),bytes);
    // An explicit request remains fail-closed even if default observation skips it.
    const required=runDiagnostic(fixture,['--selected-packages=@local/dsh-workspace-mcp']);
    assert.ifError(required.error);assert.notEqual(required.status,0);assert.match(required.stdout+'\n'+required.stderr,/Missing bundle layer: @local\/dsh-workspace-mcp/);
  }finally{fs.rmSync(fixture,{recursive:true,force:true});}
});

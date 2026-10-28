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
    for(const name of ['glob','grep','search_index','ue_export_asset','wait_agents','exit_plan_mode'])assert.ok(names.includes(name),name);
    assert.ok(!names.includes('workflow'));
    const beautifulLine=result.stdout.split('\n').find(l=>l.startsWith('BEAUTIFUL_TALK_CLIENT_GRAPH_CHECK '));
    assert.ok(beautifulLine, 'Beautiful Talk missing from actual Client graph check');
    assert.equal(JSON.parse(beautifulLine.slice('BEAUTIFUL_TALK_CLIENT_GRAPH_CHECK '.length)).id,'@local/dsh-beautiful-talk');
    // A true read-only source preflight must leave this fixture configuration alone.
    assert.equal(fs.readFileSync(path.join(fixture,'cordis.patch.yml'),'utf8'),'[]\n');
    assert.ok(!fs.existsSync(path.join(fixture,'node_modules')));
  } finally {fs.rmSync(fixture,{recursive:true,force:true});}
});

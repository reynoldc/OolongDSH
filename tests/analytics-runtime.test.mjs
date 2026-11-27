import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const electron=process.env.OOLONG_TEST_ELECTRON??path.join(process.env.LOCALAPPDATA??'','Programs','DeepSeek Harness','DeepSeek Harness.exe');
test('analytics observes actual ToolRuntime evidence and owner-only gateway in isolated metadata',{skip:!fs.existsSync(electron),timeout:60000},()=>{
  const result=spawnSync(electron,['--expose-internals',path.join(repo,'tests','run-analytics-runtime.mjs'),path.join(path.dirname(electron),'resources','app.asar','dsh')],{
    cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:55000,maxBuffer:2*1024*1024,
  });
  assert.ifError(result.error);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.match(result.stdout,/ANALYTICS_RUNTIME_PASS actual ToolRuntime evidence/);
});

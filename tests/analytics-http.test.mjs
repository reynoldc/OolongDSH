import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const electron=process.env.OOLONG_TEST_ELECTRON??path.join(process.env.LOCALAPPDATA??'','Programs','DeepSeek Harness','DeepSeek Harness.exe');
const runtime=process.env.OOLONG_TEST_RUNTIME??path.join(path.dirname(electron),'resources','app.asar','dsh');
test('analytics serves genuine authenticated HTTP via Desktop Connection and dynamic gateway lifecycle',{skip:!fs.existsSync(electron),timeout:45000},()=>{
  const result=spawnSync(electron,['--expose-internals',path.join(repo,'tests','run-analytics-http.mjs'),runtime],{
    cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:40000,maxBuffer:2*1024*1024,
  });
  assert.ifError(result.error);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  for(const marker of ['HTTP_UNMOUNTED_PASS','HTTP_OWNER_PASS','HTTP_AUTH_PASS','HTTP_MEMBER_PASS','HTTP_INPUT_PASS','HTTP_LIFECYCLE_PASS','ANALYTICS_HTTP_PASS'])assert.match(result.stdout,new RegExp(marker));
});

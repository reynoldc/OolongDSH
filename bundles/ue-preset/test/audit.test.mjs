// Declaration smoke only. Actual tools/schema bytes are measured by the
// Electron Loader tests, not inferred from hardcoded historical row counts.
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
test('UE declaration retains intended feature boundaries and speed guidance',()=>{
  const patch=readFileSync(new URL('../cordis.patch.yml',import.meta.url),'utf8');
  for(const module of ['@local/dsh-search-index','@local/dsh-ue-tools/wait-agents','@local/dsh-ue-tools/export-asset','@deepseek-ai/dsh-plan-mode'])assert.ok(patch.includes(`name: '${module}'`));
  for(const module of ['@deepseek-ai/dsh-tool-workflow','@deepseek-ai/dsh-workflow-ptc','@deepseek-ai/dsh-tool-schedule'])assert.ok(!patch.includes(`name: '${module}'`));
  assert.ok(patch.includes('log_evidence'));assert.ok(patch.includes('todo state transitions'));assert.ok(patch.includes('new-file consent'));
  assert.ok(!patch.includes('D:\\ProjectH\\EngineSource'),'generic persona leaked ProjectH-specific path');
});

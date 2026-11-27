import {test} from 'node:test';
import assert from 'node:assert/strict';
import {markSearch,takeSearch} from '../bundles/search-index/lib/analytics-evidence.js';

test('private search evidence merges by exec identity and survives frozen ToolRuntime exec',()=>{
  const exec={},other={};
  markSearch(exec,{source:'index',roots:['D:/Fixture']});
  Object.freeze(exec);
  markSearch(exec,{total:0,snapshotBuiltAt:'2026-11-09T00:00:00Z'});
  markSearch(other,{source:'scan',reason:'forced-scan'});
  assert.deepEqual(takeSearch(exec),{source:'index',roots:['D:/Fixture'],total:0,snapshotBuiltAt:'2026-11-09T00:00:00Z'});
  assert.equal(takeSearch(exec),undefined);
  assert.deepEqual(takeSearch(other),{source:'scan',reason:'forced-scan'});
});

test('missing tool execution identity does not alter execution or fabricate evidence',()=>{
  markSearch(undefined,{source:'index'});markSearch(null,{source:'scan'});
  assert.equal(takeSearch({}),undefined);
});

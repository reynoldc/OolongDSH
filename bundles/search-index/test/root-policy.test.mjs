import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {configuredRoots, configurationMatches, queryScope, normalizeRoot} from '../lib/root-policy.js';
import {prepareQuery, queryBuffer} from '../lib/query.js';
import {describe} from '../lib/tool.js';

const project=normalizeRoot(path.resolve('fixture-project'));
const engine=normalizeRoot(path.resolve('fixture-engine'));
const roots=[project,engine];
const text=`${project}/Source/PHCore/Common/PHLog.h\n${engine}/Build/Build.version\n${engine}/Plugins/GAS/Private/GameplayEffect.cpp\n`;

test('omitting path searches workspace plus extra roots; explicit workspace does not',()=>{
  for(const pattern of ['**/Build.version','**/GameplayEffect.cpp']) {
    assert.equal(queryBuffer(Buffer.from(text),roots,prepareQuery(pattern),{path:queryScope(undefined,project)}).total,1);
    assert.equal(queryBuffer(Buffer.from(text),roots,prepareQuery(pattern),{path:queryScope('.',project)}).total,0);
  }
});

test('explicit search directory is the pattern anchor',()=>{
  const result=queryBuffer(Buffer.from(text),roots,prepareQuery('Common/*.h'),{path:project+'/Source/PHCore'});
  assert.equal(result.total,1);
  assert.ok(result.rows[0].absolute.endsWith('/Common/PHLog.h'));
});

test('extra roots are configured only for their workspace and deduplicated',()=>{
  const config=[{path:project,extraRoots:[engine,engine]}];
  assert.deepEqual(configuredRoots(project,[],config),roots);
  const other=normalizeRoot(path.resolve('other-workspace'));
  assert.deepEqual(configuredRoots(other,[],config),[other]);
});

test('adding an engine root invalidates a workspace-only index',()=>{
  const meta={roots:[project],excludes:['.git']};
  assert.equal(configurationMatches(meta,roots,['.git']),false);
  assert.equal(configurationMatches(meta,[project],['.git']),true);
  assert.equal(configurationMatches(meta,[project],['.git','Saved']),false);
});

test('missing requested roots do not cause endless config rebuilds',()=>{
  const meta={roots:[project],requestedRoots:roots,missingRoots:[engine],excludes:['.git']};
  assert.equal(configurationMatches(meta,roots,['.git']),true);
});

test('status reports configured/indexed roots and absolute build time',()=>{
  const out=describe({workspace:project,roots,indexed:true,configurationMatches:false,
    meta:{roots:[project],fileCount:3,bytes:123,builtAt:'2026-10-27T09:44:16.179Z',buildMs:20}});
  assert.ok(out.includes('Configured roots:\n  '+project+'\n  '+engine));
  assert.ok(out.includes('Indexed roots:\n  '+project));
  assert.ok(out.includes('2026-10-27T09:44:16.179Z'));
  assert.ok(out.includes('Configuration changed'));
});

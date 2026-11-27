import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = process.env.OOLONG_TEST_ELECTRON ?? path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
const runtime = process.env.OOLONG_TEST_RUNTIME ?? path.join(path.dirname(electron), 'resources', 'app.asar', 'dsh');

// A missing Desktop is not an isolation pass. A skip is explicitly visible.
test('Stage A actual Desktop Agent scopes and stdio MCP isolation', { skip: !fs.existsSync(electron), timeout: 90000 }, () => {
  const result = spawnSync(electron, ['--expose-internals', path.join(repo, 'tests/run-workspace-mcp-probe.mjs'), runtime], {
    cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 80000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + '\n' + result.stderr);
  assert.match(result.stdout, /WORKSPACE_MCP_RUNTIME_PASS/);
  const reports = result.stdout.split('\n').filter(line => line.startsWith('WORKSPACE_MCP_REPORT '));
  assert.equal(reports.length, 1);
  const report = JSON.parse(reports[0].slice('WORKSPACE_MCP_REPORT '.length));
  assert.equal(report.status, 'pass');
  assert.equal(report.llmCalls, 0);
  assert.ok(report.electron, 'Must execute under actual Desktop Electron, not stock Node');
  const required = ['real-agents-shared-generation', 'captured-callback-owner-guard', 'full-model-catalog-isolation', 'resources-cursors-and-foreign-rejection',
    'errors-and-cancellation', 'cwd-is-not-authorization', 'preset-switch-overlay-gate', 'owner-unload-and-reattach',
    'retired-generation-leases', 'real-agent-teardown', 'real-factory-setup-rollback', 'complete-wire-and-write-sets'];
  assert.deepEqual(report.checks.map(check => check.name).sort(), required.sort());
  assert.equal(Object.keys(report.hashes).length, 8);
  for (const hash of Object.values(report.hashes)) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(Object.keys(report.assemblies).length, 3);
  assert.equal(report.logs.length, 7);
  const allCalls = [], writes = [];
  let cancellations = 0;
  for (const log of report.logs) {
    assert.equal(log.closed, true);
    assert.ok(log.rows.length > 0);
    assert.equal(log.rows[0].event, 'start');
    assert.equal(log.rows.at(-1).event, 'exit');
    assert.equal(log.rows.at(-1).pendingCount, 0);
    assert.deepEqual(log.processGroups.map(group => group.pid).sort(), [...new Set(log.rows.map(row => row.pid))].sort());
    assert.equal(log.processGroups.filter(group => group.main && group.pid === log.mainPid).length, 1);
    for (const group of log.processGroups) {
      assert.equal(group.exited, true);
      const rows = log.rows.filter(row => row.pid === group.pid);
      assert.deepEqual(rows.map(row => row.seq), rows.map((_row, index) => index + 1));
      assert.equal(rows[0].event, 'start');
      if (group.main) { assert.equal(rows.at(-1).event, 'exit'); assert.equal(rows.at(-1).pendingCount, 0); }
      else {
        assert.ok(rows.every(row => ['start', 'request', 'response', 'exit'].includes(row.event)));
        assert.ok(rows.filter(row => row.event === 'request').every(row => row.method === 'server/discover'));
      }
    }
    for (const row of log.rows) {
      assert.equal(row.target, log.target);
      assert.ok(!Number.isNaN(Date.parse(row.time)));
      if (row.event === 'cancel') cancellations++;
      if (row.event === 'call') {
        const tag = row.params.arguments.tag;
        allCalls.push({ target: log.target, tag });
        const responses = log.rows.filter(item => item.pid === row.pid && item.id === row.id && item.event === 'response');
        assert.equal(responses.length, 1);
        if (tag.includes('foreign-arg')) {
          assert.ok(responses[0].message?.error);
          assert.ok(!log.rows.some(item => item.pid === row.pid && item.id === row.id && item.event === 'dispatch' && item.status === 'dispatched'));
        }
        if (responses[0].suppressed) assert.ok(log.rows.some(item => item.pid === row.pid && item.id === row.id && item.event === 'cancel'));
      }
      if (row.event === 'dispatch' && row.status === 'dispatched' && row.operation === 'write') {
        const call = log.rows.find(item => item.event === 'call' && item.pid === row.pid && item.id === row.id);
        assert.ok(call);
        writes.push(`${log.target}:${call.params.arguments.tag}`);
      }
    }
    for (const method of ['initialize', 'tools/list', 'resources/list', 'resources/templates/list']) {
      assert.ok(log.rows.some(row => row.method === method), `${log.id} missing ${method}`);
    }
    for (const method of ['tools/list', 'resources/list', 'resources/templates/list']) {
      const listed = log.rows.filter(row => row.event === 'list' && row.method === method);
      assert.ok(listed.some(row => row.params.cursor === undefined), `${log.id} missing first page ${method}`);
      assert.ok(listed.some(row => typeof row.params.cursor === 'string'), `${log.id} missing second page ${method}`);
    }
  }
  const expected = report.executions.filter(exec => exec.name.startsWith('mcp__WorkspaceFixture__') && !exec.args.tag?.includes('foreign-name') && !exec.args.tag?.includes('pre-cancel'));
  assert.deepEqual(allCalls.map(call => `${call.target}:${call.tag}`).sort(), expected.map(exec => `${exec.target}:${exec.args.tag}`).sort());
  assert.equal(allCalls.length, 21);
  assert.deepEqual(writes.sort(), ['A:a-write', 'B:b-write']);
  assert.equal(report.logs.reduce((total, log) => total + log.rows.at(-1).writeCount, 0), 2);
  assert.ok(cancellations >= 3, 'Explicit cancellation, plugin unload and Agent disposal must all reach SDK');
  assert.ok(report.executions.some(exec => exec.args.tag === 'a-tool-error' && exec.isError));
  assert.ok(report.limits.some(limit => limit.includes('not production')));
  console.log('WORKSPACE_MCP_VERIFIED ' + JSON.stringify({ electron: report.electron, node: report.node,
    checks: report.checks, connections: report.logs.length, wireCalls: allCalls.length, writes, cancellations }));
});

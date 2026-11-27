import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = process.env.OOLONG_TEST_ELECTRON ?? path.join(process.env.LOCALAPPDATA ?? '',
  'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe');
const runtime = path.join(path.dirname(electron), 'resources', 'app.asar', 'dsh');

test('Desktop Loader boots enabled lite-dev diagnostics before first inspect', {
  skip: !fs.existsSync(electron), timeout: 30000,
}, () => {
  const result = spawnSync(electron, ['--expose-internals', path.join(repo, 'tests', 'run-oolong-preset-startup.mjs'), runtime], {
    cwd: repo, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 25000, maxBuffer: 1024 * 1024,
  });
  const output = result.stdout + '\n' + result.stderr;
  const fixtureLine = result.stdout.split('\n').find(line => line.startsWith('LITE_FIXTURE_HOME '));
  try {
    assert.ifError(result.error);
    assert.equal(result.status, 0, output);
    assert.match(output, /LITE_STARTUP_READY /);
    assert.match(output, /LITE_STARTUP_INSPECT /);
  } finally {
    // The worker cleans normal runs. A timed-out worker still has a strictly
    // verified private fixture path; never derive a cleanup from live profile.
    if (fixtureLine) {
      const home = path.resolve(fixtureLine.slice('LITE_FIXTURE_HOME '.length).trim());
      assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
      assert.ok(path.basename(home).startsWith('oolong-lite-startup-'));
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

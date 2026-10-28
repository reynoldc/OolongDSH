/**
 * Parity check against ripgrep on the real workspace.
 *
 * The contract under test is set equality, not order: the index answers in
 * root-priority + path order while ripgrep answers in directory order, and that
 * difference is the documented, accepted trade-off. What must NOT differ is
 * which paths are found.
 *
 * Skips itself when the reference workspace is absent so the suite stays usable
 * on another machine.
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {before,after} from 'node:test';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { toPosix } from '../lib/pattern.js';
import { prepareQuery, queryBuffer, readIndex } from '../lib/query.js';
import { buildArgv, buildIndex, DEFAULT_EXCLUDES, indexFiles, resolveRipgrep } from '../lib/store.js';

const run = promisify(execFile);
const WORKSPACE = 'D:\\ProjectH';
const available = process.env.OOLONG_REFERENCE_TESTS==='1' && existsSync(WORKSPACE);
let fixtureHome;
const oldHome=process.env.DSH_HOME;
before(async()=>{if(available){fixtureHome=await mkdtemp(join(tmpdir(),'oolong-reference-parity-'));process.env.DSH_HOME=fixtureHome;}});
after(async()=>{if(fixtureHome){if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;await rm(fixtureHome,{recursive:true,force:true});}});

/** Patterns drawn from the nine the agent actually used in 39 real sessions. */
const PATTERNS = [
  '**/PHLog.h',
  '*.uproject',
  '**/AGENTS.md',
  '**/Build.version',
  '**/Monster/**/*.umap',
  '*.Build.cs',
  '**/PHAIMonsterBase.cpp',
  '**/BP_AIProjectile*.uasset',
  '**/ClearSectorTeleport*',
];

/**
 * Run ripgrep itself for the same pattern, excluding the same directories.
 * @param {string} binary - rg path.
 * @param {string} pattern - glob pattern.
 * @returns {Promise<Set<string>>} absolute paths, `/`-separated.
 */
async function ripgrepSet(binary, pattern) {
  const argv = buildArgv([WORKSPACE], DEFAULT_EXCLUDES, [`--glob=${pattern}`]);
  try {
    const { stdout } = await run(binary, argv, { maxBuffer: 256 * 1024 * 1024 });
    return new Set(
      stdout
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => toPosix(line)),
    );
  } catch (error) {
    // ripgrep uses exit 1 for "no matches", which execFile reports as a failure.
    if (error.code === 1) return new Set();
    throw error;
  }
}

test('index build and match set agree with ripgrep', { skip: !available }, async () => {
  const binary = await resolveRipgrep();
  const built = await buildIndex({
    workspace: WORKSPACE,
    roots: [toPosix(WORKSPACE)],
    excludes: DEFAULT_EXCLUDES,
  });
  assert.ok(built.meta.fileCount > 1000, `expected a populated index, got ${built.meta.fileCount}`);

  const buffer = await readIndex(built.paths);
  assert.ok(buffer !== undefined);
  const roots = [toPosix(WORKSPACE)];

  for (const pattern of PATTERNS) {
    const indexed = new Set(
      queryBuffer(buffer, roots, prepareQuery(pattern)).rows.map((row) => row.absolute),
    );
    const scanned = await ripgrepSet(binary, pattern);
    const missing = [...scanned].filter((path) => !indexed.has(path));
    const extra = [...indexed].filter((path) => !scanned.has(path));
    assert.deepEqual(missing, [], `${pattern}: index missed paths ripgrep found`);
    assert.deepEqual(extra, [], `${pattern}: index invented paths ripgrep did not find`);
  }
});

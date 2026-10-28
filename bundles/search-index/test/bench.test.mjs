/**
 * Benchmark the real index against ripgrep on the reference workspace.
 *
 * Not a correctness test: parity.test.mjs owns that. This reports the numbers
 * the design note quotes, so a regression in either direction is visible.
 */

import { existsSync } from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {before,after} from 'node:test';
import { test } from 'node:test';
import { toPosix } from '../lib/pattern.js';
import { prepareQuery, queryBuffer, readIndex } from '../lib/query.js';
import { buildIndex, DEFAULT_EXCLUDES, indexFiles, isStale, readMeta } from '../lib/store.js';

const WORKSPACE = 'D:\\ProjectH';
const ENGINE = 'D:\\EngineSource\\Engine';
const available = process.env.OOLONG_REFERENCE_TESTS==='1' && existsSync(WORKSPACE);
let fixtureHome;
const oldHome=process.env.DSH_HOME;
before(async()=>{if(available){fixtureHome=await mkdtemp(join(tmpdir(),'oolong-reference-bench-'));process.env.DSH_HOME=fixtureHome;}});
after(async()=>{if(fixtureHome){if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;await rm(fixtureHome,{recursive:true,force:true});}});

const PATTERNS = ['**/PHLog.h', '**/AGENTS.md', '**/BP_AIProjectile*.uasset', '**/Monster/**/*.umap'];

test('report index timings', { skip: !available }, async (t) => {
  const startedAt = Date.now();
  const built = await buildIndex({
    workspace: WORKSPACE,
    roots: [toPosix(WORKSPACE), toPosix(ENGINE)],
    excludes: DEFAULT_EXCLUDES,
  });
  const buildMs = Date.now() - startedAt;

  const readStarted = Date.now();
  const buffer = await readIndex(built.paths);
  const readMs = Date.now() - readStarted;
  const roots = [toPosix(WORKSPACE), toPosix(ENGINE)];

  t.diagnostic(
    `build: ${String(buildMs)} ms for ${String(built.meta.fileCount)} paths ` +
      `(${(built.meta.bytes / 1048576).toFixed(1)} MB)`,
  );
  t.diagnostic(`read: ${String(readMs)} ms`);

  for (const pattern of PATTERNS) {
    const queryStarted = Date.now();
    const result = queryBuffer(buffer, roots, prepareQuery(pattern));
    const queryMs = Date.now() - queryStarted;
    const projectRows = result.rows.filter((row) => row.root === 0).length;
    t.diagnostic(
      `${pattern.padEnd(30)} ${String(queryMs).padStart(4)} ms  ` +
        `total=${String(result.total).padStart(5)} project=${String(projectRows).padStart(5)}`,
    );
  }

  // The broad pattern is where root-priority ranking earns its keep: a pure
  // path sort over this root set returns zero project files in the first page.
  const broad = queryBuffer(buffer, roots, prepareQuery('**/*.h'), { limit: 100 });
  const broadProject = broad.rows.filter((row) => row.root === 0).length;
  t.diagnostic(
    `**/*.h first page: ${String(broadProject)}/${String(broad.rows.length)} rows from the workspace ` +
      `(total ${String(broad.total)})`,
  );

  const meta = await readMeta(WORKSPACE);
  t.diagnostic(`stale after build: ${String(isStale(meta, 300_000))}`);
});

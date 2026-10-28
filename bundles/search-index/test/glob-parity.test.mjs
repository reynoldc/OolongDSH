/** Real rg parity over a throwaway tree only; never touches a project/profile. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { globMatcher, literalToken, toPosix } from '../lib/pattern.js';
import { prepareQuery, queryBuffer } from '../lib/query.js';

const RG = process.env.DSH_TEST_RG ?? 'C:\\Users\\reynoldchen\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar.unpacked\\dsh\\node_modules\\@vscode\\ripgrep-win32-x64\\bin\\rg.exe';
const FILES = [
  'a.h', 'b.h', 'Z.h', 'ab.h', 'axxb.h', 'aZZb.h', 'a.cpp', 'Game.uproject',
  '.h', '.hidden.h', '[.h', '].h', '-.h', '!.h', 'é.h', '😀.h', 'Read Me.txt',
  'PHLog.h', 'thing.cpp', 'thing.hpp', 'thing.c', 'NoExtension', 'prefix.cpp',
  'Source/Main.cpp', 'Source/Main.h', 'Source/PHCore/PHLog.h',
  'Source/PHCore/PHCore.Build.cs', 'Source/PHCore/ARange.h', 'Source/Sub/Z.h',
  'Source/Sub/ABC.h', 'Source/Sub/a.h', 'Source/Sub/NoExtension',
  'Tools/Source/Main.h', 'Tools/PHLog.h', 'Tools/a.h', 'Tools/thing.cpp',
  'src/x.h', 'src/deep/y.h', 'a/b.h', 'a/b/c.h', 'a/x/b.h',
  'foo/bar.h', 'foo/deep/bar.h', 'foo.txt/x.h', 'nested/foo/bar.h',
  'Content/Monster/M.umap', 'Content/Monster/A/B/M.umap',
  'Content/Monster/A/M.uasset', 'Content/Monster/BP_AIProjectile_C.uasset',
  'Extra/Source/Other.cpp', 'Extra/Source/Other.h', 'Extra/Z.h',
  'node_modules/pkg/keep.h', '.hidden/keep.h',
];

const PATTERNS = [
  // Basename, case, scope anchors, literal punctuation and UTF-8 byte wildcards.
  '*', '**', '**/*', '**/*.*', '*.h', '*.cpp', '*.Build.cs', '*.uproject',
  'PHLog.h', 'phlog.h', '**/PHLog.h', '**/PHLOG.H', 'Read Me.txt', 'NoExtension',
  'é.h', '😀.h', '?.h', '??.h', '????.h', '?*.h', '.*', '.hidden.h',
  'Source/*.h', 'Source/**/*.h', '/Source/*.h', '/a.h', '/**/a.h',
  '**/Source/*.h', './*.h', 'Source//*.h', 'Source/', 'Source',
  // Only a full, exactly two-star segment is recursive.
  'a/**', 'a/**/b.h', 'a/**b.h', 'a**b.h', 'a***b.h', '***/*.h',
  'foo/**', 'foo/**/bar.h', 'foo/***/bar.h', 'foo**/bar.h', '**/**', '/**',
  '**/Monster/**/*.umap', '**/BP_AIProjectile*.uasset',
  // Common braces: empty alternatives follow rg, not shell expansion.
  '*.{cpp,h}', '**/*.{cpp,h,hpp}', '{a,b}.h', '{a}.h', '{}.h', '{,a}.h',
  '{a,}.h', '{a,,b}.h', 'a{,b}.h', '{Source,src}/**/*.h',
  '{a.h,Source/Main.h}', '**/{PHLog,Main}.h', '*.{cpp,h}.{bak,tmp}',
  // ASCII ranges, negation, escaped punctuation via classes, literal hyphens.
  '[A-Z].h', '[a-z].h', '[!a].h', '[^a].h', '[a-c].h', '[A-Z]*.h',
  '[!A-Z]*.h', 'a[b].h', 'a[!x]b.h', '[a-].h', '[-a].h', '[]].h',
  '[[]*.h', '[!]].h', '[a-zA-Z].h', '[a-z-].h', '[--0].h', '[a/b].h',
  '[{}].h', 'Source/[!a-z]*/[A-Z]*.h',
];

function runRg(scope, pattern) {
  const args = ['--files', '--hidden', '--no-ignore'];
  if (pattern !== undefined) args.push('--glob', pattern);
  args.push(scope);
  const result = spawnSync(RG, args, { cwd: scope, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  return result;
}

function lines(result) {
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  return result.stdout.split(/\r?\n/).filter(Boolean).map(toPosix);
}

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-glob-parity-'));
  t.after(async () => {
    // Verify the exact deletion target is the temporary fixture we created.
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('dsh-glob-parity-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const file of FILES) {
    const absolute = path.join(root, ...file.split('/'));
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, 'fixture\n');
  }
  return root;
}

const sorted = (values) => [...new Set(values)].sort();

function assertParity(buffer, roots, pattern, scope) {
  const scanned = lines(runRg(scope, pattern));
  const options = roots.length === 1 && toPosix(scope) === roots[0] ? {} : { path: scope };
  const prepared = prepareQuery(pattern);
  const indexed = queryBuffer(buffer, roots, prepared, options).rows.map((row) => row.absolute);
  assert.deepEqual(sorted(indexed), sorted(scanned), `pattern ${JSON.stringify(pattern)}, scope ${scope}`);
  for (const absolute of scanned) {
    assert.ok(Buffer.from(absolute).includes(Buffer.from(literalToken(pattern))),
      `${pattern}: literalToken must not exclude ${absolute}`);
  }
  // Also test without the literal shortcut so matching and filtering cannot
  // hide an error in each other.
  const unfiltered = queryBuffer(buffer, roots, { matcher: prepared.matcher, literal: '' }, options);
  assert.deepEqual(sorted(unfiltered.rows.map((row) => row.absolute)), sorted(scanned), pattern);
}

test(`temporary fixture: ${PATTERNS.length} indexed globs agree with real rg --files --glob (${FILES.length} files)`, { skip: !existsSync(RG) }, async (t) => {
  const root = await fixture(t);
  const rootPosix = toPosix(root);
  const files = lines(runRg(root));
  assert.equal(files.length, FILES.length);
  // Old/native separators, CRLF, blank lines and an unterminated last line.
  const buffer = Buffer.from(`${files.slice(0, -1).join('\r\n')}\r\n\r\n${files.at(-1)}`);
  for (const pattern of PATTERNS) assertParity(buffer, [rootPosix], pattern, root);
});

test('temporary fixture: explicit scope uses scope-relative patterns and Windows identity', { skip: !existsSync(RG) }, async (t) => {
  const root = await fixture(t);
  const files = lines(runRg(root));
  const buffer = Buffer.from(`${files.join('\n')}\n`);
  const roots = [toPosix(root)];
  const scope = path.join(root, 'Source');
  for (const pattern of ['*.h', '*.cpp', '*.Build.cs', 'PHCore/*.h', '/PHCore/*.h',
    'Source/**/*.h', '**/*.{cpp,h}', '[A-Z]*.h', 'Sub/?.h', '**']) {
    assertParity(buffer, roots, pattern, scope);
  }
  if (process.platform === 'win32') {
    const expected = queryBuffer(buffer, roots, prepareQuery('PHCore/*.h'), { path: scope });
    const mixedCase = queryBuffer(buffer, roots.map((value) => value.toUpperCase()),
      prepareQuery('PHCore/*.h'), { path: scope.toUpperCase().replaceAll('\\', '/') + '/' });
    assert.deepEqual(mixedCase.rows, expected.rows);
  }
});

test('temporary fixture: overlapping roots are individually relative, deduped and ranked', { skip: !existsSync(RG) }, async (t) => {
  const root = await fixture(t);
  const nested = path.join(root, 'Source');
  const extra = path.join(root, 'Extra');
  const roots = [root, nested, extra].map(toPosix);
  const indexedFiles = [...lines(runRg(root)), ...lines(runRg(nested)), ...lines(runRg(extra))];
  const buffer = Buffer.from(`${indexedFiles.join('\n')}\n`);
  for (const pattern of ['PHCore/*.h', 'Source/*.h', '**/*.{h,cpp}', '[A-Z].h', '**']) {
    const expected = sorted([root, nested, extra].flatMap((scope) => lines(runRg(scope, pattern))));
    const result = queryBuffer(buffer, roots, prepareQuery(pattern));
    assert.deepEqual(sorted(result.rows.map((row) => row.absolute)), expected, pattern);
    assert.equal(result.total, expected.length, `${pattern}: duplicate overlapping-root paths`);
    assert.ok(result.rows.every((row) => row.root === 0), 'first containing root owns ranking');
    const capped = queryBuffer(buffer, roots, prepareQuery(pattern), { limit: 2 });
    assert.equal(capped.total, expected.length);
    assert.deepEqual(capped.rows, result.rows.slice(0, 2));
  }
});

test('temporary fixture: unsupported and invalid patterns explicitly require scan', { skip: !existsSync(RG) }, async (t) => {
  const root = await fixture(t);
  const unsupported = ['{a,{b,Z}}.h', '!*.h', '!!*.h', '\\*.h', '[[:alpha:]].h',
    '[é].h', '{**/a.h,b.h}', '[a-b-c].h', '[a-b-d].h'];
  const invalid = ['[z-a].h', '[abc.h', '[!].h', '[].h', '{a,b', 'a,b}.h'];
  for (const pattern of [...unsupported, ...invalid]) {
    assert.throws(() => prepareQuery(pattern), (error) => error.code === 'ERR_GLOB_SCAN_REQUIRED'
      && /requires a ripgrep scan/.test(error.message), pattern);
    assert.throws(() => globMatcher(pattern), { code: 'ERR_GLOB_SCAN_REQUIRED' });
    assert.equal(literalToken(pattern), '', `${pattern}: no unsafe prefilter`);
    const scanned = runRg(root, pattern);
    if (invalid.includes(pattern)) {
      assert.equal(scanned.status, 2, `${pattern}: rg must diagnose invalid syntax`);
      assert.match(scanned.stderr, /error parsing glob/);
    } else {
      assert.ok(scanned.status === 0 || scanned.status === 1, scanned.stderr);
    }
  }
});

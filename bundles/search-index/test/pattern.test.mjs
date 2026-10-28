/**
 * Standalone checks for the pure pattern/query layers. Run with `node --test`.
 *
 * These deliberately avoid cordis and the Harness runtime so the matching
 * semantics can be verified without launching a plugin host.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  globMatcher, globToRegExp, isInsideRoot, literalToken, normalizeRoot,
  pathKey, rankRows, splitRoot, testPath, toPosix,
} from '../lib/pattern.js';
import { prepareQuery, queryBuffer } from '../lib/query.js';

const matcher = (pattern) => globMatcher(pattern);
const match = (pattern, absolute, root = 'D:/ProjectH') => {
  const normalized = toPosix(absolute);
  const split = splitRoot(normalized, [root]);
  assert.ok(split !== undefined, `expected ${absolute} inside ${root}`);
  return testPath(matcher(pattern), normalized, split.relative);
};

test('basename patterns match at any depth', () => {
  assert.equal(match('**/PHLog.h', 'D:/ProjectH/Source/PHCore/Common/PHLog.h'), true);
  assert.equal(match('PHLog.h', 'D:/ProjectH/Source/PHCore/Common/PHLog.h'), true);
  assert.equal(match('**/PHLog.h', 'D:/ProjectH/Source/PHCore/Common/PHLog.hx'), false);
});

test('case sensitivity matches ripgrep on Windows', () => {
  assert.equal(match('**/PHLog.h', 'D:/ProjectH/Source/PHLog.h'), true);
  assert.equal(match('**/phlog.h', 'D:/ProjectH/Source/PHLog.h'), false);
  assert.equal(match('**/PHLOG.H', 'D:/ProjectH/Source/PHLog.h'), false);
});

test('double star does not cross into a file name', () => {
  assert.equal(match('**/Monster/**/*.umap', 'D:/ProjectH/Content/Monster/A/B/M.umap'), true);
  assert.equal(match('**/Monster/**/*.umap', 'D:/ProjectH/Content/Monster/M.umap'), true);
  assert.equal(match('**/Monster/**/*.umap', 'D:/ProjectH/Content/Monster/A/M.uasset'), false);
});

test('patterns without a slash match basenames at any depth', () => {
  assert.equal(match('*.uproject', 'D:/ProjectH/Game.uproject'), true);
  assert.equal(match('*.uproject', 'D:/ProjectH/Templates/TP/TP.uproject'), true);
  assert.equal(match('*.Build.cs', 'D:/ProjectH/Source/PHCore/PHCore.Build.cs'), true);
});

test('relative patterns anchor to the index root', () => {
  assert.equal(match('Source/**/*.h', 'D:/ProjectH/Source/PHCore/PHLog.h'), true);
  assert.equal(match('Source/**/*.h', 'D:/ProjectH/Tools/PHLog.h'), false);
});

test('literalToken picks the longest wildcard-free run', () => {
  assert.equal(literalToken('**/PHLog.h'), 'PHLog.h');
  assert.equal(literalToken('**/BP_AIProjectile*.uasset'), 'BP_AIProjectile');
  assert.equal(literalToken('**/Monster/**/*.umap'), 'Monster');
  assert.equal(literalToken('**/*'), '');
  assert.equal(literalToken('**/*.*'), '.');
});

test('ranking puts the workspace root ahead of extra roots', () => {
  const rows = [
    { absolute: 'D:/EngineSource/Engine/A.h', root: 1 },
    { absolute: 'D:/ProjectH/Source/Z.h', root: 0 },
    { absolute: 'D:/ProjectH/Content/B.h', root: 0 },
  ];
  const ranked = rankRows(rows);
  assert.deepEqual(
    ranked.map((row) => row.absolute),
    ['D:/ProjectH/Content/B.h', 'D:/ProjectH/Source/Z.h', 'D:/EngineSource/Engine/A.h'],
  );
});

test('queryBuffer applies the pattern and honours a path scope', () => {
  const index = [
    'D:/ProjectH/Source/PHCore/PHLog.h',
    'D:/ProjectH/Content/Monster/BP_AIProjectile_C.uasset',
    'D:/EngineSource/Engine/Source/Runtime/Core/Public/Misc/Paths.h',
    'D:/ProjectH/Tools/PHLog.h',
  ].join('\n');
  const buffer = Buffer.from(`${index}\n`, 'utf8');
  const roots = ['D:/ProjectH', 'D:/EngineSource'];

  const all = queryBuffer(buffer, roots, prepareQuery('**/PHLog.h'));
  assert.equal(all.total, 2);
  assert.equal(all.rows[0].absolute, 'D:/ProjectH/Source/PHCore/PHLog.h');
  assert.equal(all.rows[0].relative, 'Source/PHCore/PHLog.h');

  const scoped = queryBuffer(buffer, roots, prepareQuery('**/PHLog.h'), {
    path: 'D:/ProjectH/Tools',
  });
  assert.equal(scoped.total, 1);
  assert.equal(scoped.rows[0].absolute, 'D:/ProjectH/Tools/PHLog.h');
});

test('queryBuffer ranks project rows ahead of engine rows for a broad pattern', () => {
  const lines = [];
  for (let index = 0; index < 40; index += 1) {
    lines.push(`D:/EngineSource/Engine/Source/A${String(index).padStart(3, '0')}.h`);
  }
  lines.push('D:/ProjectH/Source/Only.h');
  const buffer = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  const result = queryBuffer(buffer, ['D:/ProjectH', 'D:/EngineSource'], prepareQuery('**/*.h'), {
    limit: 10,
  });
  assert.equal(result.rows.length, 10);
  assert.equal(result.rows[0].absolute, 'D:/ProjectH/Source/Only.h');
  assert.equal(result.total, 41);
});

test('an empty literal still matches every indexed line', () => {
  const buffer = Buffer.from('D:/ProjectH/A.h\nD:/ProjectH/B.cpp\n', 'utf8');
  const result = queryBuffer(buffer, ['D:/ProjectH'], prepareQuery('**/*.*'));
  assert.equal(result.total, 2);
});

test('braces and classes contribute no unsafe literal prefilter', () => {
  assert.equal(literalToken('**/[A-Z]'), '');
  assert.equal(literalToken('**/*.{cpp,h}'), '.');
  assert.equal(literalToken('**/{cpp,h}'), '');
  assert.equal(literalToken('[!abc]*'), '');
  assert.equal(literalToken('**/prefix{cpp,h}Suffix'), 'prefix');
  assert.equal(literalToken('**/[A-Z]*.cpp'), '.cpp');
  assert.equal(literalToken('{LongButOptional,h}/ok'), 'ok');
  const buffer = Buffer.from('D:/ProjectH/Source/A\nD:/ProjectH/Source/Z\nD:/ProjectH/x.h\nD:/ProjectH/x.cpp\n');
  assert.equal(queryBuffer(buffer, ['D:/ProjectH'], prepareQuery('[A-Z]')).total, 2);
  assert.equal(queryBuffer(buffer, ['D:/ProjectH'], prepareQuery('*.{cpp,h}')).total, 2);
});

test('common braces, ranges and both character-class negations match', () => {
  assert.equal(match('*.{cpp,h}', 'D:/ProjectH/Source/A.h'), true);
  assert.equal(match('*.{cpp,h}', 'D:/ProjectH/Source/A.hpp'), false);
  assert.equal(match('[A-Z]*.h', 'D:/ProjectH/Source/ABC.h'), true);
  assert.equal(match('[a-z]*.h', 'D:/ProjectH/Source/ABC.h'), false);
  assert.equal(match('[!A-Z].h', 'D:/ProjectH/Source/a.h'), true);
  assert.equal(match('[^A-Z].h', 'D:/ProjectH/Source/Z.h'), false);
  assert.equal(match('[]].h', 'D:/ProjectH/].h'), true);
  assert.equal(match('[[]*.h', 'D:/ProjectH/[Bracket.h'), true);
});

test('only a whole exactly-two-star segment is recursive', () => {
  assert.equal(match('a/**/b.h', 'D:/ProjectH/a/b.h'), true);
  assert.equal(match('a/**/b.h', 'D:/ProjectH/a/x/y/b.h'), true);
  assert.equal(match('a/**b.h', 'D:/ProjectH/a/x/b.h'), false);
  assert.equal(match('a**b.h', 'D:/ProjectH/a/b.h'), false);
  assert.equal(match('a**b.h', 'D:/ProjectH/axxb.h'), true);
  assert.equal(match('a/***/b.h', 'D:/ProjectH/a/b.h'), false);
  assert.equal(match('a/***/b.h', 'D:/ProjectH/a/x/b.h'), true);
  assert.equal(match('a/***/b.h', 'D:/ProjectH/a/x/y/b.h'), false);
});

test('globToRegExp keeps RegExp interface and rg UTF-8 byte wildcard behavior', () => {
  assert.ok(globToRegExp('*.h') instanceof RegExp);
  assert.equal(globToRegExp('?.h').test('é.h'), false);
  assert.equal(globToRegExp('??.h').test('é.h'), true);
  assert.equal(globToRegExp('????.h').test('😀.h'), true);
  assert.equal(globToRegExp('😀.h').test('😀.h'), true);
  assert.equal(globToRegExp('*.h').test('Source/é.h'), true);
});

test('unsupported and invalid syntax is explicit scan-required, not an empty matcher', () => {
  for (const pattern of ['[A-Z', '[z-a]', '{a,b', 'a}', '{a,{b,c}}', '!*.h',
    '\\*.h', '[é]', '[[:alpha:]]', '[a-b-c]', '', 'a\nb']) {
    assert.throws(() => prepareQuery(pattern), { code: 'ERR_GLOB_SCAN_REQUIRED' }, pattern);
    assert.equal(literalToken(pattern), '');
  }
});

test('root containment is case-insensitive only for Windows paths and honors boundaries', () => {
  assert.equal(isInsideRoot('d:/PROJECT/Source/A.h', 'D:/project/'), true);
  assert.equal(isInsideRoot('D:/Project2/A.h', 'D:/Project'), false);
  assert.equal(isInsideRoot('//SERVER/Share/A.h', '//server/share'), true);
  assert.equal(isInsideRoot('/tmp/Project/A.h', '/tmp/project'), false);
  assert.equal(pathKey('D:\\Project\\A.h'), 'd:/project/a.h');
  assert.deepEqual(splitRoot('d:/PROJECT/Source/A.h', ['D:\\project\\']),
    { root: 0, relative: 'Source/A.h' });
});

test('drive-root and POSIX-root normalization never lose their separator', () => {
  assert.equal(normalizeRoot('D:\\'), 'D:/');
  assert.equal(normalizeRoot('d:///'), 'd:/');
  assert.equal(normalizeRoot('/'), '/');
  assert.equal(isInsideRoot('d:/Source/A.h', 'D:/'), true);
  assert.deepEqual(splitRoot('d:/Source/A.h', ['D:/']), { root: 0, relative: 'Source/A.h' });
  const result = queryBuffer(Buffer.from('d:\\Source\\A.h\nd:\\Source\\B.cpp\n'),
    ['D:\\'], prepareQuery('Source/*.h'), { path: 'D:\\' });
  assert.equal(result.total, 1);
  assert.equal(result.rows[0].relative, 'Source/A.h');
});

test('explicit path uses scope-relative patterns with no absolute fallback', () => {
  const buffer = Buffer.from('D:/ProjectH/Source/PHCore/A.h\nD:/ProjectH/SourceSibling/PHCore/B.h\n');
  const roots = ['D:/ProjectH'];
  assert.equal(queryBuffer(buffer, roots, prepareQuery('PHCore/*.h'),
    { path: 'd:\\projecth\\source\\' }).total, 1);
  assert.equal(queryBuffer(buffer, roots, prepareQuery('Source/**/*.h'),
    { path: 'D:/ProjectH/Source' }).total, 0);
  assert.equal(queryBuffer(buffer, roots, prepareQuery('/PHCore/*.h'),
    { path: 'D:/ProjectH/Source' }).total, 1);
  assert.equal(testPath(globMatcher('D:/ProjectH/Source/**/*.h'),
    'D:/ProjectH/Source/PHCore/A.h', 'Source/PHCore/A.h'), false);
});

test('each overlapping index root is a pattern scope while first root owns rank', () => {
  const buffer = Buffer.from('D:/ProjectH/Source/PHCore/A.h\nD:/ProjectH/Source/PHCore/A.h\n'
    + 'd:\\PROJECTH\\Source\\PHCore\\A.h\nD:/Engine/PHCore/B.h\n');
  const roots = ['D:/ProjectH', 'D:/ProjectH/Source', 'D:/Engine'];
  const result = queryBuffer(buffer, roots, prepareQuery('PHCore/*.h'));
  assert.equal(result.total, 2);
  assert.deepEqual(result.rows.map((row) => row.root), [0, 2]);
  assert.equal(result.rows[0].relative, 'Source/PHCore/A.h');
  assert.equal(queryBuffer(buffer, roots, prepareQuery('**'), { limit: 1 }).total, 2);
});

test('tokenless scanning decodes one line at a time including CRLF and final line', () => {
  const buffer = Buffer.from('\r\nD:\\ProjectH\\A.h\r\nD:/ProjectH/B.cpp');
  const original = buffer.toString.bind(buffer);
  let decoded = 0;
  buffer.toString = (encoding, start, end) => {
    assert.equal(encoding, 'utf8');
    assert.equal(typeof start, 'number', 'must not decode whole buffer');
    assert.equal(typeof end, 'number', 'must not decode whole buffer');
    assert.ok(end - start < buffer.length);
    decoded += 1;
    return original(encoding, start, end);
  };
  const result = queryBuffer(buffer, ['D:/ProjectH'], prepareQuery('**'));
  assert.equal(result.total, 2);
  assert.equal(decoded, 2);
  assert.equal(result.rows[0].absolute, 'D:/ProjectH/A.h');
});

test('query cancellation is checked at entry', () => {
  const controller = new AbortController();
  const reason = new Error('cancel fixture query');
  controller.abort(reason);
  assert.throws(() => queryBuffer(Buffer.from('D:/ProjectH/A.h\n'), ['D:/ProjectH'],
    prepareQuery('**'), { signal: controller.signal }), (error) => error === reason);
});

test('query cancellation is rechecked periodically in literal and tokenless loops', () => {
  const buffer = Buffer.from(Array.from({ length: 2500 }, (_, index) => `D:/ProjectH/A${index}.h\n`).join(''));
  for (const prepared of [prepareQuery('**'), prepareQuery('*.h')]) {
    let checks = 0;
    const signal = { get aborted() { return ++checks >= 3; } };
    assert.throws(() => queryBuffer(buffer, ['D:/ProjectH'], prepared, { signal }), { name: 'AbortError' });
    assert.equal(checks, 3, 'must observe cancellation during the loop, not only after it');
  }
});

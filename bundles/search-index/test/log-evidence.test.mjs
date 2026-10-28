import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeLog, parseTimestamp, formatLogSummary } from '../lib/log-core.js';

// All fixtures are temporary strings/async generators. No files, profiles,
// installation, runtime caches or real project data are touched by this suite.
async function* chunks(...parts) { yield* parts; }
const time = '[2026.10.27-20.22.04:930]';
const wall = '2026-10-27T20:22:04.930';
const line = (text = '', timestamp = time) => `${timestamp}[ 987] ${text}`;
const stringChunks = async function* (text, size = 7) {
  for (let offset = 0; offset < text.length; offset += size) yield text.slice(offset, offset + size);
};

for (const [label, input, expected] of [
  ['UE wall', time, wall],
  ['ISO wall', wall, wall],
  ['leap day 2000', '2000-02-29T00:00:00.000', '2000-02-29T00:00:00.000'],
  ['leap day 2024', '[2024.02.29-23.59.59:999]', '2024-02-29T23:59:59.999'],
  ['year one', '0001-01-01T00:00:00.000', '0001-01-01T00:00:00.000'],
  ['not leap 1900', '1900-02-29T00:00:00.000', null],
  ['not leap 2026', '[2026.02.29-20.22.04:930]', null],
  ['invalid April 31', '2026-04-31T20:22:04.930', null],
  ['invalid month', '2026-13-01T20:22:04.930', null],
  ['invalid day zero', '2026-01-00T20:22:04.930', null],
  ['invalid year zero', '0000-01-01T20:22:04.930', null],
  ['invalid hour', '2026-10-27T24:22:04.930', null],
  ['invalid minute', '2026-10-27T20:60:04.930', null],
  ['invalid second', '2026-10-27T20:22:60.930', null],
  ['timezone Z rejected', `${wall}Z`, null],
  ['timezone offset rejected', `${wall}+08:00`, null],
  ['short fraction rejected', '2026-10-27T20:22:04.93', null],
  ['extra fraction rejected', '2026-10-27T20:22:04.9300', null],
  ['space not T rejected', '2026-10-27 20:22:04.930', null],
  ['number rejected', 1793103724930, null],
  ['missing rejected', undefined, null],
]) {
  test(`strict timestamp: ${label}`, () => assert.equal(parseTimestamp(input), expected));
}

test('multi-chunk Unicode, split surrogate and CRLF produce exact physical source lines', async () => {
  const source = `\uFEFF${line('Frame=12 Actor=角色😀事件 Sample')}\r\n` +
    '  continuation Sample Actor=角色😀\r\n' +
    `${wall} OnRep Frame:13 Actor:角色😀\r\n`;
  const summary = await summarizeLog(stringChunks(source, 1), { contains: ['Sample', 'OnRep'], objects: ['角色😀'], groupBy: ['Frame', 'Actor'] });
  assert.equal(summary.scannedLines, 3);
  assert.equal(summary.windowLines, 2);
  assert.equal(summary.matchedLines, 2);
  assert.equal(summary.unknownTimestampLines, 1);
  assert.equal(summary.excludedUnknownTimestampLines, 1);
  assert.deepEqual(summary.matchedLineRanges, [{ start: 1, end: 1 }, { start: 3, end: 3 }]);
  assert.equal(summary.examples[0].text, `\uFEFF${line('Frame=12 Actor=角色😀事件 Sample')}`);
  assert.equal(summary.examples[1].line, 3);
  assert.deepEqual(summary.counts.groups.map(group => group.fields), [
    [{ name: 'Frame', value: '12' }, { name: 'Actor', value: '角色😀事件' }],
    [{ name: 'Frame', value: '13' }, { name: 'Actor', value: '角色😀' }],
  ]);
});

test('inclusive walltime window, strict malformed prefixes and no inherited continuation timestamps', async () => {
  const summary = await summarizeLog(chunks([
    line('before', '[2026.10.27-20.22.04:929]'),
    line('boundary UE'),
    `${wall} boundary ISO`,
    line('after', '[2026.10.27-20.22.04:931]'),
    line('impossible', '[2026.02.30-20.22.04:930]'),
    `${wall}Z timezone not known`,
    'stack continuation',
    '',
    `prefix ${line('not start')}`,
  ].join('\n')), { start: time, end: wall });
  assert.equal(summary.scannedLines, 9);
  assert.equal(summary.windowLines, 2);
  assert.equal(summary.matchedLines, 2);
  assert.equal(summary.unknownTimestampLines, 5);
  assert.deepEqual(summary.matchedLineRanges, [{ start: 2, end: 3 }]);
  assert.equal(summary.firstMatch.timestamp, wall);
  assert.equal(summary.lastMatch.timestamp, wall);
});

test('calendar ordering is literal Gregorian walltime, not lexicographic mixed syntax or timezone guessed', async () => {
  const summary = await summarizeLog(chunks(`${line('match', '[2000.02.29-00.00.00:000]')}\n`), {
    start: '2000-02-28T23:59:59.999', end: '[2000.03.01-00.00.00:000]',
  });
  assert.equal(summary.matchedLines, 1);
  await assert.rejects(summarizeLog(chunks(''), { start: wall, end: '[2026.10.27-20.22.04:929]' }), /start must not be after end/);
  for (const value of ['2026-02-30T00:00:00.000', `${wall}Z`, `${wall}-08:00`, null, 1]) {
    await assert.rejects(summarizeLog(chunks(''), { start: value }), /valid UE or ISO localwall/);
  }
});

test('empty, blank and outside-window logs are valid zero-match evidence', async () => {
  const empty = await summarizeLog(chunks('', ''));
  assert.equal(empty.scannedLines, 0);
  assert.equal(empty.matchedLines, 0);
  assert.equal(empty.firstMatch, null);
  assert.equal(empty.lastMatch, null);
  assert.deepEqual(empty.examples, []);
  assert.deepEqual(empty.warnings, []);
  const blank = await summarizeLog(chunks('\r', '\n', '\n'));
  assert.equal(blank.scannedLines, 2);
  assert.equal(blank.unknownTimestampLines, 2);
  const outside = await summarizeLog(chunks(line('match')), { start: '2026-10-28T00:00:00.000' });
  assert.equal(outside.scannedLines, 1);
  assert.equal(outside.windowLines, 0);
  assert.equal(outside.matchedLines, 0);
  assert.equal(outside.matchesIncomplete, false);
});

test('ANY literal selectors, AND categories, all-pattern counts and first-pattern buckets', async () => {
  const summary = await summarizeLog(chunks([
    line('Sample OnRep Actor=Foo literal .*'),
    line('OnRep Actor=Bar'),
    line('sample Actor=Foo'),
    line('Sample Actor=Baz'),
    line('Sample Actor=Foo'),
  ].join('\n')), { contains: ['Sample', 'OnRep', '.*', 'Sample'], objects: ['Actor=Foo', 'Actor=Bar'] });
  assert.equal(summary.matchedLines, 3);
  assert.deepEqual(summary.counts.contains, [
    { pattern: 'Sample', count: 2, firstMatchCount: 2 },
    { pattern: 'OnRep', count: 2, firstMatchCount: 1 },
    { pattern: '.*', count: 1, firstMatchCount: 0 },
  ]);
  assert.deepEqual(summary.counts.objects, [{ pattern: 'Actor=Foo', count: 2 }, { pattern: 'Actor=Bar', count: 1 }]);
  const literal = await summarizeLog(chunks(`${line('xxxx')}\n${line('.*')}`), { contains: ['.*'] });
  assert.equal(literal.matchedLines, 1);
});

test('explicit same-line fields only: thread counter is not Frame, Owner is not Actor, no causal predicate', async () => {
  const summary = await summarizeLog(chunks([
    line('Sample Actor=One'),
    line('OnRep Owner=Two'),
    line('Frame=10 Sample Actor=One'),
    line('Frame:10 OnRep Actor=Two'),
    line('SubFrame=99 Frame=NaN Actor=Three'),
    line('Frame=-2 Actor=Four'),
    line('Frame=11 Owner=One'),
  ].join('\n')), { groupBy: ['Frame', 'Actor'] });
  assert.equal(summary.counts.groups.length, 6);
  assert.equal(summary.counts.ungroupedMatches, 1);
  assert.deepEqual(summary.counts.groups[0].fields, [{ name: 'Frame', value: null }, { name: 'Actor', value: 'One' }]);
  assert.deepEqual(summary.counts.groups[1].fields, [{ name: 'Frame', value: '10' }, { name: 'Actor', value: 'One' }]);
  assert.deepEqual(summary.counts.groups[5].fields, [{ name: 'Frame', value: '11' }, { name: 'Actor', value: null }]);
});

test('default Frame grouping does not turn bracket counters into frame or associate actors across lines', async () => {
  const summary = await summarizeLog(chunks([line('Sample Actor=One'), line('OnRep Actor=Two'), line('Frame=3 Sample'), line('Frame=3 OnRep')].join('\n')));
  assert.equal(summary.counts.ungroupedMatches, 2);
  assert.deepEqual(summary.counts.groups, [{ fields: [{ name: 'Frame', value: '3' }], count: 2, exampleLines: [3, 4] }]);
  assert.equal('rootCause' in summary, false);
  assert.equal('SampleBeforeOnRep' in summary, false);
  const actorGroups = await summarizeLog(chunks(`${line('Frame=3 Sample Actor=One')}\n${line('Frame=3 OnRep Actor=Two')}`), { groupBy: ['Frame', 'Actor'] });
  assert.equal(actorGroups.counts.groups.length, 2);
});

test('group count cap, first-seen order and three example line numbers per group', async () => {
  const text = [...Array.from({ length: 10 }, () => line('Frame=1')), ...Array.from({ length: 40 }, (_, index) => line(`Frame=${index + 2}`))].join('\n');
  const summary = await summarizeLog(stringChunks(text, 53));
  assert.equal(summary.counts.groups.length, 30);
  assert.deepEqual(summary.counts.groups[0], { fields: [{ name: 'Frame', value: '1' }], count: 10, exampleLines: [1, 2, 3] });
  assert.equal(summary.counts.groups[29].fields[0].value, '30');
  assert.equal(summary.counts.overflowGroupMatches, 11);
  const oneGroup = await summarizeLog(chunks(text), { groupLimit: 1 });
  assert.equal(oneGroup.counts.groups.length, 1);
  assert.equal(oneGroup.counts.overflowGroupMatches, 40);
});

test('generic identifiers and hostile names/values stay bounded safe array entries', async () => {
  const summary = await summarizeLog(chunks(line('__proto__=polluted constructor:ok Actor=__proto__ Frame=5')), {
    contains: ['__proto__', 'constructor'], groupBy: ['__proto__', 'constructor', 'Actor'],
  });
  assert.deepEqual(summary.counts.groups[0].fields, [
    { name: '__proto__', value: 'polluted' }, { name: 'constructor', value: 'ok' }, { name: 'Actor', value: '__proto__' },
  ]);
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(JSON.parse(formatLogSummary(summary)), summary);
  const huge = await summarizeLog(chunks(`${line(`Actor=${'a'.repeat(201)}`)}\n${line('Actor=a')}`), { groupBy: ['Actor'] });
  assert.equal(huge.counts.oversizedGroupValueMatches, 1);
  assert.equal(huge.counts.ungroupedMatches, 1);
  assert.equal(huge.counts.groups.length, 1);
});

test('first/last balanced deterministic examples with no overlap; firstMatch/lastMatch remain bounded', async () => {
  for (const sampleLimit of [1, 2, 3, 4, 8, 20]) {
    for (const count of [0, 1, 2, 5, 25]) {
      const text = Array.from({ length: count }, (_, index) => line(`match ${index + 1}`)).join('\n');
      const summary = await summarizeLog(chunks(text), { sampleLimit });
      const firstCount = Math.min(Math.ceil(sampleLimit / 2), count);
      const first = Array.from({ length: firstCount }, (_, index) => index + 1);
      const lastCount = Math.min(Math.floor(sampleLimit / 2), count - firstCount);
      const last = Array.from({ length: lastCount }, (_, index) => count - lastCount + index + 1);
      assert.deepEqual(summary.examples.map(record => record.line), [...first, ...last]);
      assert.equal(summary.firstMatch?.line ?? null, count ? 1 : null);
      assert.equal(summary.lastMatch?.line ?? null, count ? count : null);
    }
  }
});

test('awaited onMatch receives all full lines in order, not just truncated samples', async () => {
  let active = 0, callbackCount = 0;
  const selected = Array.from({ length: 27 }, (_, index) => line(`Frame=1 Sample ${index} ${'😀'.repeat(150)}`));
  const summary = await summarizeLog(chunks(selected.join('\n')), {
    sampleLimit: 3, sampleMaxChars: 100,
    async onMatch(record) {
      assert.equal(active, 0);
      active++;
      await Promise.resolve();
      assert.deepEqual(record, { line: callbackCount + 1, timestamp: wall, text: selected[callbackCount], truncated: false });
      callbackCount++;
      active--;
    },
  });
  assert.equal(callbackCount, 27);
  assert.equal(summary.examples.length, 3);
  for (const example of [...summary.examples, summary.firstMatch, summary.lastMatch]) {
    assert.equal(example.truncated, true);
    assert.ok(example.text.endsWith('… [truncated]'));
    assert.ok(example.text.length <= 100);
    assert.ok(example.originalChars > 100);
    const prefix = example.text.slice(0, -'… [truncated]'.length);
    assert.ok(prefix.length <= 100);
    assert.ok(!/[\uD800-\uDBFF]$/.test(prefix));
  }
  const failure = new Error('writer failure');
  await assert.rejects(summarizeLog(chunks(selected.join('\n')), { onMatch() { throw failure; } }), error => error === failure);
});

test('first 20 source ranges remain correct; omitted ranges never limit full onMatch', async () => {
  const source = Array.from({ length: 50 }, (_, index) => `${line(`yes ${index}`)}\ncontinuation\n`).join('');
  let count = 0;
  const summary = await summarizeLog(chunks(source), { contains: ['yes'], onMatch() { count++; } });
  assert.equal(summary.matchedLineRanges.length, 20);
  assert.deepEqual(summary.matchedLineRanges[19], { start: 39, end: 39 });
  assert.equal(summary.omittedMatchRanges, 30);
  assert.equal(count, 50);
  assert.equal(summary.scannedLines, 100);
});

test('known out-of-window oversized lines do not invalidate a narrow window', async () => {
  const source='[2026.10.27-19.22.04:930] '+ 'x'.repeat(2000)+'\n'+
    '[2026.10.27-20.22.04:930] Frame=1 needle\n';
  const summary=await summarizeLog(chunks(source),{start:'2026-10-27T20:22:04.930',end:'2026-10-27T20:22:04.930',lineMaxChars:100,contains:['needle']});
  assert.equal(summary.longLineCount,1);assert.equal(summary.longLineWindowCount,0);assert.equal(summary.matchesIncomplete,false);assert.equal(summary.matchedLines,1);
});

test('oversized physical lines skip matching safely across chunks and report incomplete evidence', async () => {
  const source = `${line('Sample')}\r\n${line(`Frame=1 ${'x'.repeat(2000)} Sample`)}\r\n${'x'.repeat(300)}\n${line('Sample')}`;
  const seen = [];
  const summary = await summarizeLog(stringChunks(source, 13), { contains: ['Sample'], lineMaxChars: 100, onMatch(record) { seen.push(record.line); } });
  assert.equal(summary.scannedLines, 4);
  assert.equal(summary.windowLines, 3);
  assert.equal(summary.matchedLines, 2);
  assert.equal(summary.longLineCount, 2);
  assert.equal(summary.longLineWindowCount, 1);
  assert.equal(summary.unknownTimestampLines, 1);
  assert.equal(summary.matchesIncomplete, true);
  assert.deepEqual(seen, [1, 4]);
  assert.ok(summary.warnings.some(warning => warning.includes('matching may be incomplete')));
});

test('exact-limit CRLF lines remain complete for every boundary placement', async () => {
  const exact = line('x'.repeat(100 - line('').length));
  assert.equal(exact.length, 100);
  for (const parts of [[exact, '\r', '\n'], [exact + '\r', '\n'], [exact + '\r\n'], [exact]]) {
    const summary = await summarizeLog(chunks(...parts), { lineMaxChars: 100 });
    assert.equal(summary.longLineCount, 0);
    assert.equal(summary.matchedLines, 1);
  }
  const tooLong = await summarizeLog(chunks(`${exact}x\r\n`), { lineMaxChars: 100 });
  assert.equal(tooLong.longLineCount, 1);
  assert.equal(tooLong.matchedLines, 0);
});

test('large synthetic stream remains capped while counting and invoking every match', async () => {
  const total = 100000;
  async function* huge() {
    for (let offset = 0; offset < total; offset += 100) {
      yield Array.from({ length: 100 }, (_, index) => line(`Frame=${(offset + index) % 50} Actor=Foo Sample OnRep`)).join('\n') + '\n';
    }
  }
  let count = 0;
  const summary = await summarizeLog(huge(), {
    contains: ['Sample', 'OnRep'], objects: ['Foo'], sampleLimit: 20,
    onMatch(record) { count++; assert.equal(record.line, count); },
  });
  assert.equal(count, total);
  assert.equal(summary.scannedLines, total);
  assert.equal(summary.matchedLines, total);
  assert.equal(summary.examples.length, 20);
  assert.equal(summary.counts.groups.length, 30);
  assert.equal(summary.counts.overflowGroupMatches, 40000);
  assert.deepEqual(summary.matchedLineRanges, [{ start: 1, end: total }]);
  assert.ok(Buffer.byteLength(formatLogSummary(summary)) < 16000);
});

test('cancellation before reading and during a single huge chunk is observable after scheduler yield', async () => {
  const early = new AbortController();
  const reason = new Error('cancel requested');
  early.abort(reason);
  let started = false;
  async function* unused() { started = true; yield line('Sample'); }
  await assert.rejects(summarizeLog(unused(), { signal: early.signal }), error => error === reason);
  assert.equal(started, false);

  const controller = new AbortController();
  let processed = 0, yielded = 0;
  const source = Array.from({ length: 30000 }, () => line('Sample')).join('\n');
  await assert.rejects(summarizeLog(chunks(source), {
    signal: controller.signal,
    onMatch() { processed++; },
    async scheduler() { yielded++; controller.abort(reason); await Promise.resolve(); },
  }), error => error === reason);
  assert.equal(yielded, 1);
  assert.equal(processed, 2048);
});

test('default scheduler permits actual timer cancellation rather than microtask starvation', async () => {
  const controller = new AbortController();
  const reason = new Error('timeout');
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    const source = Array.from({ length: 30000 }, () => line('Sample')).join('\n');
    await assert.rejects(summarizeLog(chunks(source), { signal: controller.signal }), error => error === reason);
  } finally { clearTimeout(timer); }
});

test('abort while waiting on asynchronous get/next or writer does not hang and closes iterator', async () => {
  const reason = new Error('abort async operation');
  let closed = 0;
  const controller = new AbortController();
  const stalled = {
    [Symbol.asyncIterator]() { return this; },
    next() { return new Promise(() => {}); },
    return() { closed++; return new Promise(() => {}); },
  };
  const promise = summarizeLog(stalled, { signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(promise, error => error === reason);
  assert.equal(closed, 1);

  const writerController = new AbortController();
  await assert.rejects(summarizeLog(chunks(line('Sample')), {
    signal: writerController.signal,
    onMatch() { writerController.abort(reason); return new Promise(() => {}); },
  }), error => error === reason);
});

test('empty chunks cannot starve scheduled cancellation and discard fragments also yield', async () => {
  const reason = new Error('fragment cancellation');
  for (const fragment of ['', 'x']) {
    const controller = new AbortController();
    let pulled = 0, yields = 0;
    async function* fragments() {
      for (let i = 0; i < 10000; i++) { pulled++; yield fragment; }
    }
    await assert.rejects(summarizeLog(fragments(), {
      signal: controller.signal, lineMaxChars: 100,
      async scheduler() { yields++; controller.abort(reason); },
    }), error => error === reason);
    assert.equal(yields, 1);
    assert.equal(pulled, 2048);
  }
});

test('synchronous abort during next or writer safely observes a rejected operation promise', async () => {
  for (const phase of ['next', 'writer']) {
    const controller = new AbortController();
    const reason = new Error(`${phase} cancelled`);
    const failure = new Error('underlying rejection');
    const rejectedAfterAbort = () => { controller.abort(reason); return Promise.reject(failure); };
    const source = phase === 'next' ? {
      [Symbol.asyncIterator]() { return this; }, next: rejectedAfterAbort,
    } : chunks(line('Sample'));
    await assert.rejects(summarizeLog(source, {
      signal: controller.signal,
      ...(phase === 'writer' ? { onMatch: rejectedAfterAbort } : {}),
    }), error => error === reason);
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('first/last records are source-order evidence, not timestamp sorting or a cross-group causal claim', async () => {
  const summary = await summarizeLog(chunks([
    line('Sample Frame=5 Actor=One', '[2026.10.27-20.22.05:000]'),
    line('OnRep Frame=4 Actor=Two', '[2026.10.27-20.22.04:000]'),
  ].join('\n')), { groupBy: ['Frame', 'Actor'] });
  assert.equal(summary.firstMatch.timestamp, '2026-10-27T20:22:05.000');
  assert.equal(summary.lastMatch.timestamp, '2026-10-27T20:22:04.000');
  assert.equal(summary.counts.groups.length, 2);
  assert.deepEqual(summary.matchedLineRanges, [{ start: 1, end: 2 }]);
  assert.equal('rootCause' in summary, false);
});

test('iterator failures propagate and broken chunk types are not silently decoded/coerced', async () => {
  const failure = new Error('source failed');
  async function* broken() { yield line('Sample'); throw failure; }
  await assert.rejects(summarizeLog(broken()), error => error === failure);
  await assert.rejects(summarizeLog(chunks(Buffer.from('text'))), /decoded UTF-8 string/);
  await assert.rejects(summarizeLog([line('Sample')]), /AsyncIterable/);
});

test('invalid options fail before reading; caps are explicit rather than silently clamped', async () => {
  const invalid = [
    { sampleLimit: 0 }, { sampleLimit: 21 }, { sampleLimit: 1.5 },
    { sampleMaxChars: 99 }, { sampleMaxChars: 1001 },
    { groupLimit: 0 }, { groupLimit: 31 }, { lineMaxChars: 99 },
    { contains: '' }, { contains: [''] }, { contains: [1] },
    { contains: ['a'.repeat(1001)] }, { contains: Array(101).fill('a') },
    { objects: [''] }, { groupBy: ['Frame', 'Actor', 'Owner', 'Thing'] },
    { groupBy: ['Frame', 'Frame'] }, { groupBy: ['Actor.Name'] }, { groupBy: ['.*'] },
    { groupBy: ['x'.repeat(65)] }, { groupBy: null },
    { onMatch: true }, { scheduler: true }, { signal: {} },
  ];
  for (const options of invalid) {
    let read = false;
    async function* unread() { read = true; yield line('Sample'); }
    await assert.rejects(summarizeLog(unread(), options));
    assert.equal(read, false);
  }
  const disabled = await summarizeLog(chunks(line('Frame=10 Actor=Foo')), { groupBy: [] });
  assert.deepEqual(disabled.counts.groups, []);
  assert.equal(disabled.counts.ungroupedMatches, 0);
});

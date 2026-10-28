/**
 * Pure, bounded streaming log evidence. No filesystem, cache, UE aliases or
 * causal inference. The caller decodes UTF-8 before supplying string chunks,
 * enforces byte limits, detects source changes and owns any spill writer.
 *
 * Time is literal log walltime, NOT an instant: only UE
 * [2026.10.27-20.22.04:930] and ISO 2026-10-27T20:22:04.930 are accepted.
 * A caller must supply walltime without Z/offset; no timezone conversion occurs.
 */

const UE_TIME = /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/;
const LINE_TIME = /^(?:\uFEFF)?(?:\s*)(\[\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2}:\d{3}\]|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})(?=$|[\s\[])/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_PATTERNS = 100;
const MAX_PATTERN_CHARS = 1000;
const MAX_GROUP_VALUE_CHARS = 200;
const RANGE_LIMIT = 20;
const YIELD_EVERY = 2048;

/** Return normalized ISO localwall, or null for invalid/non-walltime input. */
export function parseTimestamp(input) {
  if (typeof input !== 'string') return null;
  const match = UE_TIME.exec(input) ?? ISO_TIME.exec(input);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, msText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > monthDays[month - 1]) return null;
  return `${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${secondText}.${msText}`;
}

function integerOption(value, fallback, name, min, max) {
  const result = value === undefined ? fallback : value;
  if (!Number.isSafeInteger(result) || result < min || result > max) {
    throw new RangeError(`${name} must be an integer in ${min}..${max}`);
  }
  return result;
}

function patternsOption(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_PATTERNS || value.some(pattern =>
    typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_PATTERN_CHARS)) {
    throw new TypeError(`${name} must be an array of at most ${MAX_PATTERNS} nonempty literal strings, each at most ${MAX_PATTERN_CHARS} characters`);
  }
  return [...new Set(value)];
}

function boundaryOption(value, name) {
  if (value === undefined) return null;
  const parsed = parseTimestamp(value);
  if (parsed === null) throw new RangeError(`${name} must be valid UE or ISO localwall, without a timezone`);
  return parsed;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Operation cancelled', 'AbortError');
}

/** Also cancels a stalled iterator.next(), scheduler, or asynchronous writer. */
function waitWithSignal(value, signal) {
  if (!signal) return Promise.resolve(value);
  return new Promise((resolve, reject) => {
    const abort = () => { cleanup(); reject(signal.reason ?? new DOMException('Operation cancelled', 'AbortError')); };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(value).then(result => { cleanup(); resolve(result); }, error => { cleanup(); reject(error); });
    // An unusual iterator can synchronously abort while returning its promise.
    if (signal.aborted) abort();
  });
}

function defaultScheduler() {
  return new Promise(resolve => setImmediate(resolve));
}

function sampleRecord(record, maxChars) {
  if (record.text.length <= maxChars) return { ...record, originalChars: record.text.length };
  // Never cut a UTF-16 surrogate pair in half. The truncation marker fits
  // WITHIN the text bound; truncated/originalChars are also machine-readable.
  const marker = '… [truncated]';
  let end = maxChars - marker.length;
  const last = record.text.charCodeAt(end - 1);
  if (last >= 0xD800 && last <= 0xDBFF) end--;
  return {
    line: record.line,
    timestamp: record.timestamp,
    text: `${record.text.slice(0, end)}${marker}`,
    truncated: true,
    originalChars: record.text.length,
  };
}

/**
 * @param {AsyncIterable<string>} chunks Already-decoded UTF-8 chunks.
 * @param {object} [options]
 * @param {string} [options.start] Inclusive log-walltime boundary.
 * @param {string} [options.end] Inclusive log-walltime boundary.
 * @param {string[]} [options.contains] ANY case-sensitive literal; empty = unrestricted.
 * @param {string[]} [options.objects] ANY case-sensitive literal; AND with contains.
 * @param {string[]} [options.groupBy=['Frame']] Up to three explicit field names.
 * @param {number} [options.groupLimit=30] 1..30 first-seen groups retained.
 * @param {number} [options.sampleLimit=8] 1..20 first/last balanced examples.
 * @param {number} [options.sampleMaxChars=400] 100..1000 UTF-16 characters.
 * @param {number} [options.lineMaxChars=65536] 100..1048576; longer lines are skipped.
 * @param {(record:{line:number,timestamp:string,text:string,truncated:false}) => unknown} [options.onMatch]
 * Awaited for EVERY selected, non-oversized line; raw text is not retained.
 * @param {AbortSignal} [options.signal]
 * @param {() => Promise<unknown>} [options.scheduler] Default setImmediate every 2048
 * lines/segments, including oversized-line fragments. Must yield to cancellation.
 *
 * All source line numbers are 1-based. A final newline does not add a phantom
 * line; blank physical lines do count. CRLF can cross chunk boundaries. Unknown
 * or invalid timestamps, including multiline continuations, never enter the
 * window. A timestamp is only recognized at the start of its own physical line.
 *
 * Group identity uses explicit fields on that SAME selected line. Frame must
 * be an unsigned numeric Frame=/Frame: token; the UE bracketed thread counter
 * is never a Frame. Missing fields remain null (no cross-line/alias inference).
 * At least one group field must be present. Group values over 200 characters
 * are not grouped rather than truncated into colliding identities.
 *
 * counts.contains counts ALL matching patterns on selected lines; its
 * firstMatchCount assigns each selected line to its first matching pattern.
 * Counts use arrays, never user-controlled object keys. Duplicate selectors
 * are deduplicated preserving order. Groups retain <=3 first example lines.
 * overflowGroupMatches counts lines for unretained groups, NOT unique groups.
 * matchedLineRanges retains the first <=20 contiguous source-line ranges.
 * examples = first ceil(limit/2) + last floor(limit/2), without duplicates;
 * sampleLimit=1 intentionally retains only the first (lastMatch still exists).
 * firstMatch/lastMatch are separately bounded sample records, not time extrema.
 * matchesIncomplete=true when an oversized line is in this window or its
 * timestamp cannot establish exclusion. Known out-of-window oversized lines
 * cannot invalidate this window's matching. No partial oversized line is sent
 * to onMatch or classified as a complete match.
 */
export async function summarizeLog(chunks, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('options must be an object');
  const start = boundaryOption(options.start, 'start');
  const end = boundaryOption(options.end, 'end');
  if (start !== null && end !== null && start > end) throw new RangeError('start must not be after end');
  const contains = patternsOption(options.contains, 'contains');
  const objects = patternsOption(options.objects, 'objects');
  const groupBy = options.groupBy === undefined ? ['Frame'] : (Array.isArray(options.groupBy) ? [...options.groupBy] : options.groupBy);
  if (!Array.isArray(groupBy) || groupBy.length > 3 || groupBy.some(field => typeof field !== 'string' || !IDENTIFIER.test(field) || field.length > 64) || new Set(groupBy).size !== groupBy.length) {
    throw new TypeError('groupBy must contain at most 3 distinct simple identifiers, each at most 64 characters');
  }
  const groupLimit = integerOption(options.groupLimit, 30, 'groupLimit', 1, 30);
  const sampleLimit = integerOption(options.sampleLimit, 8, 'sampleLimit', 1, 20);
  const sampleMaxChars = integerOption(options.sampleMaxChars, 400, 'sampleMaxChars', 100, 1000);
  const lineMaxChars = integerOption(options.lineMaxChars, 65536, 'lineMaxChars', 100, 1048576);
  const { signal, onMatch } = options;
  const scheduler = options.scheduler ?? defaultScheduler;
  if (onMatch !== undefined && typeof onMatch !== 'function') throw new TypeError('onMatch must be a function');
  if (typeof scheduler !== 'function') throw new TypeError('scheduler must be a function');
  if (signal !== undefined && (!signal || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) throw new TypeError('signal must be an AbortSignal');
  throwIfAborted(signal);
  if (!chunks || typeof chunks[Symbol.asyncIterator] !== 'function') throw new TypeError('chunks must be an AsyncIterable<string>');

  const groupExtractors = groupBy.map(name => ({
    name,
    regex: new RegExp(`(?:^|[\\s,;\\[\\]{}()])${name}\\s*(?:=|:)\\s*([^\\s,;\\[\\]{}()]+)`),
  }));
  const result = {
    scannedLines: 0,
    windowLines: 0,
    matchedLines: 0,
    matchedLineRanges: [],
    omittedMatchRanges: 0,
    unknownTimestampLines: 0,
    excludedUnknownTimestampLines: 0,
    longLineCount: 0,
    longLineWindowCount: 0,
    longLineUnknownTimestampCount: 0,
    matchesIncomplete: false,
    counts: {
      contains: contains.map(pattern => ({ pattern, count: 0, firstMatchCount: 0 })),
      objects: objects.map(pattern => ({ pattern, count: 0 })),
      groups: [],
      overflowGroupMatches: 0,
      ungroupedMatches: 0,
      oversizedGroupValueMatches: 0,
    },
    examples: [],
    firstMatch: null,
    lastMatch: null,
    warnings: [],
  };
  const groups = new Map();
  const firstSamples = [], lastSamples = [];
  const firstLimit = Math.ceil(sampleLimit / 2), lastLimit = Math.floor(sampleLimit / 2);
  let previousMatchLine = 0, rangeCount = 0, workSinceYield = 0;

  function processLine(text, oversized) {
    const line = ++result.scannedLines;
    const timestamp = parseTimestamp(LINE_TIME.exec(text)?.[1]);
    if (oversized) result.longLineCount++;
    if (timestamp === null) {
      if(oversized)result.longLineUnknownTimestampCount++;
      result.unknownTimestampLines++;
      result.excludedUnknownTimestampLines++;
      return null;
    }
    if ((start !== null && timestamp < start) || (end !== null && timestamp > end)) return null;
    result.windowLines++;
    if (oversized) { result.longLineWindowCount++; return null; }
    const containsIndices = [];
    const objectIndices = [];
    for (let i = 0; i < contains.length; i++) if (text.includes(contains[i])) containsIndices.push(i);
    if (contains.length && !containsIndices.length) return null;
    for (let i = 0; i < objects.length; i++) if (text.includes(objects[i])) objectIndices.push(i);
    if (objects.length && !objectIndices.length) return null;

    result.matchedLines++;
    for (const i of containsIndices) result.counts.contains[i].count++;
    if (containsIndices.length) result.counts.contains[containsIndices[0]].firstMatchCount++;
    for (const i of objectIndices) result.counts.objects[i].count++;
    if (line !== previousMatchLine + 1 || rangeCount === 0) {
      rangeCount++;
      if (rangeCount <= RANGE_LIMIT) result.matchedLineRanges.push({ start: line, end: line });
    } else if (rangeCount <= RANGE_LIMIT) {
      result.matchedLineRanges[result.matchedLineRanges.length - 1].end = line;
    }
    previousMatchLine = line;

    if (groupBy.length) {
      const fields = groupExtractors.map(({ name, regex }) => {
        let value = regex.exec(text)?.[1] ?? null;
        if (name === 'Frame' && value !== null && !/^\d+$/.test(value)) value = null;
        return { name, value };
      });
      if (fields.some(field => field.value !== null && field.value.length > MAX_GROUP_VALUE_CHARS)) {
        result.counts.oversizedGroupValueMatches++;
        result.counts.ungroupedMatches++;
      } else if (fields.every(field => field.value === null)) {
        result.counts.ungroupedMatches++;
      } else {
        const key = JSON.stringify(fields.map(field => field.value));
        let group = groups.get(key);
        if (!group && groups.size < groupLimit) {
          group = { fields, count: 0, exampleLines: [] };
          groups.set(key, group);
          result.counts.groups.push(group);
        }
        if (group) {
          group.count++;
          if (group.exampleLines.length < 3) group.exampleLines.push(line);
        } else result.counts.overflowGroupMatches++;
      }
    }

    const record = { line, timestamp, text, truncated: false };
    const sample = sampleRecord(record, sampleMaxChars);
    result.firstMatch ??= sample;
    result.lastMatch = sample;
    if (firstSamples.length < firstLimit) firstSamples.push(sample);
    else if (lastLimit) {
      if (lastSamples.length === lastLimit) lastSamples.shift();
      lastSamples.push(sample);
    }
    return onMatch ? record : null;
  }

  const iterator = chunks[Symbol.asyncIterator]();
  let completed = false, buffer = '', oversized = false, hasPending = false;
  try {
    while (true) {
      throwIfAborted(signal);
      const next = await waitWithSignal(iterator.next(), signal);
      if (next.done) { completed = true; break; }
      const chunk = next.value;
      if (typeof chunk !== 'string') throw new TypeError('every chunk must be a decoded UTF-8 string');
      // Even an empty-chunk source must not starve timer-driven cancellation.
      if (chunk.length === 0 && ++workSinceYield >= YIELD_EVERY) {
        workSinceYield = 0;
        await waitWithSignal(scheduler(), signal);
      }
      let offset = 0;
      while (offset < chunk.length) {
        throwIfAborted(signal);
        const newline = chunk.indexOf('\n', offset);
        const stop = newline < 0 ? chunk.length : newline;
        const segmentLength = stop - offset;
        hasPending = true;
        // Preserve at most lineMaxChars + one CR. The extra CR lets an exact-
        // limit line ending in CRLF remain valid even when CR/LF split chunks.
        if (!oversized) {
          const remaining = lineMaxChars + 1 - buffer.length;
          buffer += chunk.slice(offset, offset + Math.min(segmentLength, remaining));
          if (segmentLength > remaining || buffer.length > lineMaxChars && !buffer.endsWith('\r')) {
            oversized = true;
            buffer = buffer.slice(0, 128); // timestamp prefix only; remainder discarded
          }
        }
        if (newline >= 0) {
          if (!oversized && buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
          if (buffer.length > lineMaxChars) oversized = true;
          const record = processLine(buffer, oversized);
          if (record) await waitWithSignal(onMatch(record), signal);
          buffer = ''; oversized = false; hasPending = false;
        }
        offset = newline < 0 ? chunk.length : newline + 1;
        if (++workSinceYield >= YIELD_EVERY) {
          workSinceYield = 0;
          await waitWithSignal(scheduler(), signal);
        }
      }
    }
    if (hasPending) {
      throwIfAborted(signal);
      if (!oversized && buffer.endsWith('\r')) buffer = buffer.slice(0, -1);
      if (buffer.length > lineMaxChars) oversized = true;
      const record = processLine(buffer, oversized);
      if (record) await waitWithSignal(onMatch(record), signal);
    }
    throwIfAborted(signal);
  } finally {
    if (!completed && typeof iterator.return === 'function') {
      // Awaiting return() can deadlock behind a stalled async-generator next().
      // Initiate cleanup, but cancellation must not wait for an uncooperative source.
      try { Promise.resolve(iterator.return()).catch(() => {}); } catch { /* preserve original failure */ }
    }
  }
  result.examples = [...firstSamples, ...lastSamples];
  result.omittedMatchRanges = Math.max(0, rangeCount - RANGE_LIMIT);
  result.matchesIncomplete = result.longLineWindowCount > 0 || result.longLineUnknownTimestampCount > 0;
  if (result.unknownTimestampLines) result.warnings.push(`${result.unknownTimestampLines} untimestamped or invalid-timestamp lines excluded from the window; continuations are not inherited.`);
  if (result.longLineCount) result.warnings.push(`${result.longLineCount} oversized lines skipped (${result.longLineWindowCount} in the requested window, ${result.longLineUnknownTimestampCount} with unclassifiable timestamps); ${result.matchesIncomplete ? 'matching may be incomplete' : 'all oversized lines have known timestamps outside this window'}.`);
  if (result.omittedMatchRanges) result.warnings.push(`${result.omittedMatchRanges} additional match ranges omitted; onMatch still receives every complete selected line.`);
  if (result.counts.overflowGroupMatches) result.warnings.push(`${result.counts.overflowGroupMatches} matches belong to groups beyond the ${groupLimit}-group cap; this is a line count, not a distinct-group count.`);
  if (result.counts.oversizedGroupValueMatches) result.warnings.push(`${result.counts.oversizedGroupValueMatches} matches not grouped because an explicit field value exceeds ${MAX_GROUP_VALUE_CHARS} characters.`);
  return result;
}

/** Compact, safe JSON for a tool response; preserves all caps and warnings. */
export function formatLogSummary(summary) {
  return JSON.stringify(summary);
}

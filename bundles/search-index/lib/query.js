/**
 * Query an index Buffer without retaining a second whole-index string/array.
 * Exact-case literal hits narrow candidates; tokenless patterns decode one line
 * at a time. Cancellation is checked at entry and periodically in either loop.
 * @module search-index/query
 */

import { readFile } from 'node:fs/promises';
import {
  globMatcher, isInsideRoot, literalToken, normalizeRoot, pathKey,
  rankRows, splitRoot, testPath, toPosix,
} from './pattern.js';

/** Compile before reading/building the index; unsupported syntax requires scan. */
export function prepareQuery(pattern) {
  return { matcher: globMatcher(pattern), literal: literalToken(pattern) };
}

function lineBounds(buffer, hit) {
  const start = buffer.lastIndexOf(0x0a, hit) + 1;
  const found = buffer.indexOf(0x0a, hit);
  return { start, end: found === -1 ? buffer.length : found };
}

function checkSignal(signal) {
  if (!signal?.aborted) return;
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  const error = new Error('Index query aborted');
  error.name = 'AbortError';
  throw signal.reason ?? error;
}

/**
 * Return deduplicated, ranked matches and pre-cap total.
 * Explicit path patterns are scope-relative. Default patterns are relative to
 * every containing configured root (important when roots overlap), while row
 * ownership/ranking continues to prefer the first containing root.
 * @param {Buffer} buffer - complete newline-delimited index.
 * @param {readonly string[]} roots - absolute filesystem roots.
 * @param {{matcher: RegExp, literal: string}} query - from prepareQuery.
 * @param {{path?: string, limit?: number, signal?: AbortSignal}} [options]
 */
export function queryBuffer(buffer, roots, query, options = {}) {
  const { path: scope, limit, signal } = options;
  checkSignal(signal);
  const normalizedRoots = roots.map(normalizeRoot);
  const scopePosix = scope === undefined ? undefined : normalizeRoot(scope);
  const rows = [];
  const seen = new Set();
  let scanned = 0;
  let iterations = 0;
  const literal = Buffer.from(query.literal, 'utf8');
  const checkpoint = () => {
    if ((iterations++ & 0x3ff) === 0) checkSignal(signal);
  };

  const consider = (start, end) => {
    // rg/index writers can use CRLF and can omit the final newline.
    if (end > start && buffer[end - 1] === 0x0d) end -= 1;
    if (end === start) return;
    const absolute = toPosix(buffer.toString('utf8', start, end));
    const split = splitRoot(absolute, normalizedRoots);
    if (split === undefined) return;
    if (scopePosix !== undefined && !isInsideRoot(absolute, scopePosix)) return;
    scanned += 1;
    // Keep identity strings only for matches, not for every line in a broad scan.
    const key = pathKey(absolute);
    if (seen.has(key)) return;
    let matched;
    if (scopePosix !== undefined) {
      const relative = absolute.slice(scopePosix.length).replace(/^\/+/, '');
      matched = testPath(query.matcher, absolute, relative);
    } else {
      matched = normalizedRoots.some((root) => isInsideRoot(absolute, root)
        && testPath(query.matcher, absolute, absolute.slice(root.length).replace(/^\/+/, '')));
    }
    if (matched) {
      seen.add(key);
      rows.push({ absolute, root: split.root, relative: split.relative });
    }
  };

  let from = 0;
  if (literal.length === 0) {
    while (from < buffer.length) {
      checkpoint();
      const newline = buffer.indexOf(0x0a, from);
      const end = newline === -1 ? buffer.length : newline;
      consider(from, end);
      from = end + 1;
    }
  } else {
    while (from < buffer.length) {
      checkpoint();
      const hit = buffer.indexOf(literal, from);
      if (hit === -1) break;
      const { start, end } = lineBounds(buffer, hit);
      consider(start, end);
      from = end + 1;
    }
  }
  checkSignal(signal);
  const total = rows.length;
  const ranked = rankRows(rows);
  return { rows: limit === undefined ? ranked : ranked.slice(0, limit), total, scanned };
}

/** Read an index without interpreting an absent file as an empty index. */
export async function readIndex(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

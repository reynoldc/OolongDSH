/**
 * Helpers shared by every C++ project provider.
 * @module @local/dsh-search-index/symbols/cpp/util
 */
/** 1-based line of a UTF-16 offset, given the sorted offsets of every `\n`. */
export function lineOf(newlines, index) {
  let lo = 0, hi = newlines.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (newlines[mid] < index) lo = mid + 1; else hi = mid; }
  return lo + 1;
}

/**
 * Split a macro argument list on top-level commas and return specifier keys.
 * `BlueprintCallable, Category="X, Y", meta=(A=1)` -> `BlueprintCallable Category meta`.
 */
export function specifierKeys(args) {
  const keys = [];
  let depth = 0, quote = false, start = 0;
  const push = end => {
    const part = args.slice(start, end).trim();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(part);
    if (m) keys.push(m[0]);
  };
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (quote) { if (c === '\\') i++; else if (c === '"') quote = false; continue; }
    if (c === '"') quote = true;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) { push(i); start = i + 1; }
  }
  push(args.length);
  return keys;
}



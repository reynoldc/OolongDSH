/**
 * Live filesystem scan fallback.
 *
 * Used when the index cannot answer: a `path` outside every indexed root, a
 * `path` inside a pruned directory, `source: "scan"`, or when no index exists
 * and the caller must still get an answer.
 *
 * The argv differs from the shipped tool in exactly one way: `--sort=modified`
 * is gone. Measured on the reference project, that flag turns a 4.6 s basename
 * query into 43.1 s because it stats every match.
 *
 * @module search-index/scan
 */

import { buildArgv, resolveRipgrep, scanExcludes } from './store.js';
import {stat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {toPosix} from './pattern.js';

/** Read a collected stream, refusing a lossy read like the shipped tool does. */
function completeStdout(toolName, stdout, cap) {
  if (!stdout.lossy) {
    const bytes = Buffer.byteLength(stdout.text, 'utf8');
    if (bytes > cap)
      throw new Error(
        `${toolName} produced ${String(bytes)} bytes of raw output, over the ${String(cap)}-byte cap; narrow pattern, path, or include and retry`,
      );
    return stdout.text;
  }
  throw new Error(
    `${toolName} produced more raw output than the subprocess seam retained within the ${String(cap)}-byte cap; narrow pattern, path, or include and retry`,
  );
}

/**
 * Run one live `rg --files` scan.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying subprocess.
 * @param {object} exec - the tool execution context.
 * @param {object} options - scan inputs.
 * @param {string} options.pattern - glob pattern.
 * @param {string} options.target - absolute scan root.
 * @param {readonly string[]} options.excludes - pruned directory names.
 * @param {number} options.graceMs - termination grace.
 * @param {number} options.rawOutputMaxBytes - stdout cap.
 * @returns {Promise<string[]>} absolute paths, deduplicated.
 */
export async function runScan(ctx, exec, options) {
  exec.signal?.throwIfAborted();
  const info=await stat(options.target).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
  if(!info)return [];
  const binary = await resolveRipgrep();
  const argv = [
    binary,
    ...buildArgv([options.target], scanExcludes(options.target,options.excludes), [`--glob=${options.pattern}`]),
  ];

  const handle = ctx.subprocess.spawn({
    argv,
    cwd: info.isDirectory()?options.target:dirname(options.target),
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: options.rawOutputMaxBytes },
      stderr: { maxBytes: 8192 },
    },
    graceMs: options.graceMs,
    signal: exec.signal,
  });
  const outcome = await handle.done;
  exec.signal?.throwIfAborted();
  const stdout = handle.collected.stdout?.readFrom(0);
  const stderr = handle.collected.stderr?.readFrom(0);
  if (stdout === undefined) throw new Error('glob scan produced no collected output');
  if (outcome.signal !== null || outcome.exitCode === null)
    throw new Error(`glob scan was killed by signal ${String(outcome.signal)}`);
  if (outcome.exitCode !== 0 && outcome.exitCode !== 1) {
    const detail = stderr?.text.trim() ?? '';
    throw new Error(`glob scan failed (exit ${String(outcome.exitCode)}): ${detail}`);
  }
  if (outcome.exitCode === 1) return [];

  const text = completeStdout('glob', stdout, options.rawOutputMaxBytes);
  const paths = text.split('\n').filter((line) => line.length > 0);
  return paths.map(toPosix);
}

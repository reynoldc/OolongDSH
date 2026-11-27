/**
 * The `glob` tool over the path index.
 *
 * This deliberately keeps the shipped tool's name, parameter names, prose and
 * output rendering, so a preset can swap the implementation without changing
 * what the model sees. Two things differ, both stated in the description:
 *
 * - Results come back in root-priority + path order, not modification-time
 *   order. Modification time is not indexed: stat-ing 883k files costs 39.5 s,
 *   which would erase the entire gain.
 * - A `path` outside the indexed roots, or inside a pruned directory, falls
 *   back to a real scan.
 *
 * @module search-index/glob
 */

import { isAbsolute, relative, resolve, sep } from 'node:path';
import { toPosix, isInsideRoot, pathKey } from './pattern.js';
import { runScan } from './scan.js';
import { queryScope, normalizeRoot } from './root-policy.js';
import {saveFullResult,recoveryText} from './results.js';
import {stat} from 'node:fs/promises';
import {markSearch} from './analytics-evidence.js';

/**
 * Resolve `defineTool` at call time.
 *
 * The package is a peer dependency provided by the Harness installation, not by
 * this bundle, so importing it at module scope would make the module
 * unimportable from a checkout that has no node_modules. Resolving it from the
 * caller's ctx keeps the module loadable for tests and for tooling.
 * @returns {Promise<Function>} the `defineTool` helper.
 */
async function defineToolFrom() {
  const module = await import('@deepseek-ai/dsh-tools');
  return module.defineTool;
}

/** Default inline path cap, matching the shipped tool. */
const GLOB_MAX_RESULTS = 100;

/**
 * Render one bounded page plus the recovery hint.
 * @param {string[]} items - the page.
 * @param {number} seen - total matches behind the page.
 * @returns {string} the model-facing text.
 */
function formatPage(items, seen, spill) {
  return `${items.join('\n')}\n\n(Showing ${items.length} of ${seen} paths. ${recoveryText(spill)})`;
}

/**
 * Convert an absolute index path into the display form the shipped tool uses:
 * workdir-relative when inside it, absolute otherwise.
 * @param {string} absolute - one indexed absolute path.
 * @param {string} workdir - the resolved working directory.
 * @returns {string} the display path.
 */
function toWorkdirRelative(absolute, workdir) {
  const rel = relative(workdir, absolute);
  if (rel.length === 0) return '.';
  if (rel === '..' || rel.startsWith(`..${sep}`)) return absolute;
  return rel;
}

/**
 * Resolve `path` against the workdir the way the shipped tool does.
 * @param {string | undefined} path - the model-supplied path.
 * @param {string} workdir - the resolved working directory.
 * @returns {string} an absolute path.
 */
function resolveTarget(path, workdir) {
  if (path === undefined) return workdir;
  return isAbsolute(path) ? resolve(path) : resolve(workdir, path);
}

/**
 * Whether a scan target sits somewhere the index cannot answer for.
 *
 * A target inside a pruned directory, or under no configured root at all, has
 * no indexed rows; scanning is the only correct answer there. Only the
 * remainder below the matched root is inspected, so a workspace that happens to
 * be named `Binaries` is not mistaken for a pruned directory.
 * @param {string} target - absolute normalized target.
 * @param {readonly string[]} roots - indexed roots.
 * @param {readonly string[]} excludes - pruned directory names.
 * @returns {boolean} whether a real scan is required.
 */
export function needsScan(target, roots, excludes) {
  const root = roots.find(
    (candidate) => isInsideRoot(target, candidate),
  );
  if (root === undefined) return true;
  const remainder = target.slice(root.length).replace(/^\/+/, '');
  if (remainder === '') return false;
  const key=value=>process.platform==='win32'?value.toLowerCase():value;
  return remainder.split('/').some(segment=>excludes.some(name=>key(name)===key(segment)));
}

/**
 * Register the index-backed `glob` tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying tools,
 *   systemPrompt, workingDirectory, searchIndex and subprocess.
 * @param {object} caps - resolved caps.
 * @param {number} caps.maxResults - inline path cap.
 * @param {readonly string[]} caps.excludes - pruned directory names.
 * @param {number} caps.timeoutMs - scan fallback budget.
 * @param {number} caps.graceMs - scan termination grace.
 * @param {number} caps.rawOutputMaxBytes - scan stdout cap.
 * @returns {Promise<void>} resolves once the tool is registered.
 */
export async function applyGlobTool(ctx, caps) {
  const defineTool = await defineToolFrom();
  ctx.systemPrompt.section({
    name: 'tool:glob',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GLOB'),
    text: ({ scope }) =>
      ctx.tools.get('glob', scope) === undefined
        ? ''
        : 'Use the glob tool — not shell find — to discover files by path pattern. Prefer it over scanning: it answers from a path index in milliseconds.',
  });

  const tool = defineTool({
    name: 'glob',
    description:
      `Find files, not directories, whose paths match a glob pattern, including hidden and ignored files. ` +
      `Returns up to ${String(caps.maxResults)} paths, ordered workspace-first then by path (NOT by modification time). ` +
      `A larger result saves the complete list when spill storage is available and reports how to retrieve it. ` +
      `Answers from a path index built over the workspace plus configured extra roots; a path outside those roots, ` +
      `or inside a pruned directory, falls back to a real filesystem scan.`,
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description:
          'Glob pattern to match file paths against (e.g. "**/*.ts", "src/**/*.test.js"). A pattern with no "/" matches the basename at any depth, so "*" and "*.ts" both search the whole tree; include a separator to anchor the depth.',
      },
      path: {
        type: 'string',
        description:
          'Omit to search the workspace AND its configured extra roots. Set a directory to restrict the search to it; relative paths resolve against the session workspace.',
      },
      source: {
        type: 'string',
        enum: ['index', 'scan'],
        description:
          'Where to answer from. "index" (default) uses the path index; "scan" forces a live filesystem scan when the index may be stale.',
      },
    },
    timeoutMs: caps.timeoutMs,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          paths: { type: 'array', required: true, items: { type: 'string' } },
          total: {type:'number',required:true},
          recovery: {type:'string'},
          source: {type:'string'},
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            value.paths.length === 0
              ? 'No files found'
              : value.total > value.paths.length
                ? `${value.paths.join('\n')}\n\n(Showing ${value.paths.length} of ${value.total} paths. ${value.recovery})`
                : value.paths.join('\n'),
        },
      ],
    },
    async execute(args, exec) {
      if (args.pattern.trim().length === 0) throw new Error('pattern must be a non-empty string');
      if (args.path !== undefined && args.path.trim().length === 0)
        throw new Error('path must be a non-empty string when given');

      const workdir =
        exec.agent === undefined
          ? process.cwd()
          : await ctx.workingDirectory.ensure(exec.agent, exec.signal);
      const target = resolveTarget(args.path, workdir);
      const targetPosix = normalizeRoot(target);
      const finish = async (paths,source) => {
        markSearch(exec,{source,total:paths.length});
        const spill=paths.length>caps.maxResults ? await saveFullResult(ctx,exec,'glob-results.txt',paths.join('\n')) : undefined;
        return {paths:paths.slice(0,caps.maxResults),total:paths.length,source,...(paths.length>caps.maxResults?{recovery:recoveryText(spill)}:{})};
      };
      const roots = ctx.searchIndex.rootsFor(toPosix(workdir));
      const excludes=ctx.searchIndex.excludesFor(workdir);
      markSearch(exec,{workspace:workdir,roots:[...roots],excludes:[...excludes],
        scopePaths:args.path===undefined?[...roots]:[targetPosix],source:'unknown'});
      const targetInfo=args.path===undefined ? undefined : await stat(target).catch(e=>{if(e.code==='ENOENT')throw new Error('Search path does not exist: '+target);throw e;});
      const wantScan = args.source === 'scan';
      const outsideRoots=!roots.some(root=>isInsideRoot(targetPosix,root));
      const pruned=needsScan(targetPosix,roots,excludes);
      let reason=wantScan?'forced-scan':targetInfo?.isFile()?'file-scope':outsideRoots?'outside-roots':pruned?'excluded-directory':null;

      if (reason===null) {
        try {
          markSearch(exec,{source:'index'});
          const result = await ctx.searchIndex.query(workdir,args.pattern,{path:queryScope(args.path,workdir),signal:exec.signal});
          markSearch(exec,{snapshotBuiltAt:result.meta?.builtAt});
          // Index timing is reported only when the service actually split it;
          // an older service or a different implementation leaves it unknown.
          const timing=result.timing;
          if(timing&&Number.isFinite(timing.waitMs)&&Number.isFinite(timing.matchMs))
            markSearch(exec,{indexWaitMs:timing.waitMs,indexMatchMs:timing.matchMs,indexRebuilt:timing.rebuilt===true});
          return finish(result.rows.map(row=>toWorkdirRelative(row.absolute,workdir)),'index');
        } catch(error) {
          if(error.code!=='ERR_GLOB_SCAN_REQUIRED')throw error;
          reason='unsupported-pattern';
        }
      }
      markSearch(exec,{source:'scan',reason});

      const scanTargets = args.path === undefined ? roots : [target];
      const scanned = [];
      const seen = new Set();
      for (const scanTarget of scanTargets) {
        const found = await runScan(ctx, exec, {
          pattern: args.pattern,
          target: scanTarget,
          excludes,
          graceMs: caps.graceMs,
          rawOutputMaxBytes: caps.rawOutputMaxBytes,
        });
        for (const foundPath of found.sort()) {
          const normalized = toPosix(foundPath);
          if (!seen.has(pathKey(normalized))) { seen.add(pathKey(normalized)); scanned.push(normalized); }
        }
      }
      return finish(scanned.map(path=>toWorkdirRelative(path,workdir)),'scan');
    },
  });

  ctx.tools.register(tool);
}

export { GLOB_MAX_RESULTS };

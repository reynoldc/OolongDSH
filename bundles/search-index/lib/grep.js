/**
 * The `grep` tool: content search with the two exclude fixes.
 *
 * This delegates parsing and formatting to the shipped implementation wherever
 * it is exported, and reproduces the one piece it keeps internal (bounded match
 * retention). What this module actually changes is the argv the search runs
 * with:
 *
 * 1. The same pruned directories the index uses. Without them,
 *    `grep UGameInstance Content` spends 96.2 s walking 618k binary
 *    `__ExternalActors__` assets.
 * 2. Binary asset extensions, unless the caller asked for one explicitly.
 *    Adding that filter alone takes the same query to 0.5 s.
 *
 * @module search-index/grep
 */

import {scanExcludes} from './store.js';
import {saveFullResult,recoveryText} from './results.js';
import {resolve} from 'node:path';
import {stat} from 'node:fs/promises';
import {globMatcher,testPath} from './pattern.js';
import {markSearch} from './analytics-evidence.js';

function explicitlyIncludesExtension(include,extension){
  if(!include || !include.includes('.') || include.endsWith('.*'))return false;
  if(include.endsWith(extension)||include.includes(extension.slice(1)+',')||include.includes(extension.slice(1)+'}'))return true;
  const last=include.slice(include.lastIndexOf('/')+1);
  if(!/[A-Za-z]/.test(last))return false;
  try{return testPath(globMatcher(last),`asset${extension}`,`asset${extension}`);}
  catch{return include.includes(extension)||include.includes(extension.slice(1)+',')||include.includes(extension.slice(1)+'}');}
}

/** Extensions never worth a content search unless explicitly requested. */
const BINARY_EXTENSIONS = ['.uasset', '.umap', '.ubulk', '.uexp', '.pak'];

/**
 * Resolve `defineTool` at call time; the package belongs to the installation,
 * not to this bundle, so a module-scope import would break a checkout that has
 * no node_modules.
 * @returns {Promise<Function>} the `defineTool` helper.
 */
async function defineToolFrom() {
  const module = await import('@deepseek-ai/dsh-tools');
  return module.defineTool;
}

/**
 * Cut one matched line to its byte budget without splitting a UTF-8 character.
 * @param {string} line - the raw matched line.
 * @param {number} maxBytes - per-line byte cap.
 * @returns {string} the preview, marked when truncated.
 */
function previewLine(line, maxBytes) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= maxBytes) return line;
  let end = maxBytes;
  // Back off to a character boundary: a continuation byte is 10xxxxxx.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return `${bytes.subarray(0, end).toString('utf8')} (line truncated)`;
}

/**
 * Format matches grouped by file, bounded to the inline cap.
 *
 * Grouping and the `Line N:` shape match the shipped formatter; the cap and its
 * footer are reproduced here because the shipped retention helper is internal.
 * @param {{path: string, lineNumber: number, line: string}[]} matches - all matches.
 * @param {object} caps - resolved caps.
 * @returns {string} the model-facing text.
 */
function formatMatches(matches, caps, total=matches.length, recovery) {
  if (matches.length === 0) return 'No matches found';
  const kept = matches
    .slice(0, caps.maxMatches)
    .map((match) => ({ ...match, line: previewLine(match.line, caps.maxLineBytes) }));
  const byFile = new Map();
  for (const match of kept) {
    const group = byFile.get(match.path);
    if (group === undefined) byFile.set(match.path, [match]);
    else group.push(match);
  }
  const sections = [];
  for (const [path, group] of byFile) {
    sections.push(`${path}\n${group.map((m) => `Line ${String(m.lineNumber)}: ${m.line}`).join('\n')}`);
  }
  const header =
    total > kept.length
      ? `Found ${kept.length} of ${total} matches`
      : `Found ${total} ${total === 1 ? 'match' : 'matches'}`;
  const body = sections.join('\n\n');
  if(!recovery && total<=kept.length)return `${header}\n\n${body}`;
  return `${header}\n\n${body}\n\n(${recovery??recoveryText()})`;
}

/**
 * Register the exclude-aware `grep` tool.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying tools,
 *   systemPrompt, subprocess and workingDirectory.
 * @param {object} caps - resolved caps (same keys the shipped package uses).
 * @param {readonly string[]} caps.excludes - pruned directory names.
 * @param {number} caps.maxMatches - inline match cap.
 * @param {number} caps.maxLineBytes - per-line preview cap.
 * @param {number} caps.timeoutMs - cooperative budget.
 * @param {number} caps.graceMs - termination grace.
 * @param {number} caps.rawOutputMaxBytes - stdout cap.
 * @param {readonly string[]} [caps.binaryExtensions] - extra extensions to skip.
 * @returns {Promise<void>} resolves once the tool is registered.
 */
export async function applyGrepTool(ctx, caps) {
  const defineTool = await defineToolFrom();
  const shipped = await import('@deepseek-ai/dsh-tool-fs-search');
  const { buildGrepCommand, parseGrepMatches, parseGrepArgs, runRipgrep, toWorkdirRelative } =
    shipped;

  const binaryExtensions = caps.binaryExtensions ?? BINARY_EXTENSIONS;

  /**
   * Build the shipped argv, then insert the excludes before any path root.
   * @param {object} input - validated grep arguments.
   * @returns {string[]} the argument vector.
   */
  const buildCommand = (input,workdir) => {
    const parts = buildGrepCommand(input);
    const separator = parts.indexOf('--');
    const insertAt = separator === -1 ? parts.length : separator;
    const extra = [];
    const excludes=ctx.searchIndex.excludesFor(workdir);
    for (const name of input.path===undefined?excludes:scanExcludes(resolve(workdir,input.path),excludes)) {
      extra.push(`--glob=!**/${name}/**`);
      extra.push(`--glob=!**/${name}`);
    }
    // An explicit `include` naming a binary extension is the caller asking for it.
    const include = input.include ?? '';
    for (const extension of binaryExtensions) {
      // A literal suffix (also inside brace alternatives) is an intentional
      // request. Generic wildcards still do not opt into binary assets.
      const namesExtension=explicitlyIncludesExtension(include,extension);
      if(!namesExtension)extra.push(`--glob=!*${extension}`);
    }
    parts.splice(insertAt, 0, ...extra);
    return parts;
  };

  ctx.systemPrompt.section({
    name: 'tool:grep',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GREP'),
    text: ({ scope }) =>
      ctx.tools.get('grep', scope) === undefined
        ? ''
        : 'Use the grep tool — not shell grep or rg — to search file contents.' +
          (ctx.tools.get('read', scope) === undefined
            ? ''
            : ' Use read on a matched file when you need surrounding context.'),
  });

  const tool = defineTool({
    name: 'grep',
    description:
      `Search file contents with a ripgrep regular expression. Use for function bodies, call sites, strings, logs and index fallbacks. ` +
      `For C++/Unreal class/struct/enum location in unknown files or structural relationships, use symbol_query first when available; read known files directly. ` +
      `Returns matching lines with line numbers, grouped by file. ` +
      `Returns up to ${caps.maxMatches} matches; capped results and long lines save a complete result when spill storage is available. ` +
      `Generated asset directories and binary asset extensions (.uasset, .umap, .ubulk, .uexp, .pak) are skipped ` +
      `because they can never match text; pass an "include" naming one to search it anyway.`,
    parameters: {
      pattern: {
        type: 'string',
        required: true,
        description: 'Regular expression to search for (ripgrep syntax).',
      },
      path: {
        type: 'string',
        description:
          'File or directory to search. Defaults to the session workspace; a relative path resolves against it.',
      },
      include: {
        type: 'string',
        description:
          'One glob filter for which files to search (e.g. "*.ts", "*.{js,jsx}"). Not a list; negation is not supported.',
      },
    },
    timeoutMs: caps.timeoutMs,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          total: {type:'number',required:true},
          recovery: {type:'string'},
          matches: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                lineNumber: { type: 'integer', required: true },
                line: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatMatches(value.matches, {...caps,maxLineBytes:Infinity},value.total,value.recovery) }],
    },
    async execute(args, exec) {
      const input = parseGrepArgs(args);
      const workdir=exec.agent ? await ctx.workingDirectory.ensure(exec.agent,exec.signal) : process.cwd();
      markSearch(exec,{workspace:workdir,roots:[...ctx.searchIndex.rootsFor(workdir)],
        excludes:[...ctx.searchIndex.excludesFor(workdir)],scopePaths:[resolve(workdir,args.path??'.')],
        source:'live',reason:'content-search'});
      // Classify an explicit file as access to its parent directory without
      // inferring filesystem reads from returned grep candidates.
      if(args.path!==undefined){
        const info=await stat(resolve(workdir,args.path)).catch(()=>null);
        if(info?.isFile())markSearch(exec,{scopeIsFile:true});
      }
      const run = await runRipgrep(
        ctx,
        exec,
        'grep',
        buildCommand(input,workdir),
        caps.rawOutputMaxBytes,
        caps.graceMs,
        8192,
      );
      if (run.noMatches) { markSearch(exec,{total:0}); return { matches: [],total:0 }; }
      const matches = [];
      for (const raw of parseGrepMatches(run.stdout)) {
        matches.push({
          path: toWorkdirRelative(raw.path, run.workdir),
          lineNumber: raw.lineNumber,
          line: raw.line,
        });
      }
      markSearch(exec,{total:matches.length});
      const truncated=matches.length>caps.maxMatches || matches.some(m=>Buffer.byteLength(m.line,'utf8')>caps.maxLineBytes);
      const spill=truncated?await saveFullResult(ctx,exec,'grep-results.txt',formatMatches(matches,{maxMatches:Infinity,maxLineBytes:Infinity})):undefined;
      return {matches:matches.slice(0,caps.maxMatches).map(m=>({...m,line:previewLine(m.line,caps.maxLineBytes)})),total:matches.length,
        ...(truncated?{recovery:recoveryText(spill)}:{})};
    },
  });

  ctx.tools.register(tool);
}

export { BINARY_EXTENSIONS, formatMatches };

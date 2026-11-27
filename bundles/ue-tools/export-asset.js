/**
 * `ue_export_asset`: export one Unreal asset to T3D text.
 *
 * Wraps the user's existing `ue-t3d-export` skill script instead of
 * reimplementing it. The script already owns engine discovery, the
 * `PythonScriptPlugin` check, `UnrealEditor-Cmd -ExecutePythonScript`, and the
 * `quit_editor` handshake; what it lacks is a stable tool surface.
 *
 * Why a tool rather than a shell command: in the recorded sessions the same
 * export was issued 17 times through `pwsh`, and each call had to reserve
 * roughly 300 s against the shell's own timeout because an editor launch is
 * slow and its failure modes (hung editor, missing plugin, wrong engine build)
 * only surface at the end. This tool gives that operation its own budget, its
 * own output layout under `.agent/t3d`, and a structured answer that says
 * whether the produced text is actually rich enough to analyse.
 *
 * @module @local/dsh-ue-tools/export-asset
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Nodes whose presence proves the T3D carries a real graph, not defaults. */
const GRAPH_MARKERS = ['K2Node_', 'AnimGraph', 'FunctionReference=', 'CustomProperties Pin'];

/** Default export budget: an editor launch plus one asset export. */
const DEFAULT_TIMEOUT_MS = 600_000;

/**
 * Resolve `defineTool` lazily so the module stays importable outside an install.
 * @returns {Promise<Function>} the `defineTool` helper.
 */
async function defineToolFrom() {
  const module = await import('@deepseek-ai/dsh-tools');
  return module.defineTool;
}

/**
 * Locate the skill script that performs the export.
 *
 * The skill lives in the Harness home rather than in this bundle, because it is
 * shared across projects and already carries the engine-specific knowledge.
 * @param {string} harnessHome - `$DSH_HOME`.
 * @returns {string | undefined} the script path when present.
 */
function findExportScript(harnessHome) {
  const script = join(harnessHome, 'skills', 'ue-t3d-export', 'scripts', 'ue_t3d_export.py');
  return existsSync(script) ? script : undefined;
}

/**
 * Find the project's `.uproject` by walking up from the working directory.
 * @param {string} from - directory to start from.
 * @returns {string | undefined} the absolute `.uproject` path.
 */
function findUproject(from) {
  let current = resolve(from);
  while (true) {
    if (existsSync(current)) {
      const match = readdirSync(current).find((name) => name.endsWith('.uproject'));
      if (match !== undefined) return join(current, match);
    }
    const parent = resolve(current, '..');
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Pick the newest `.t3d` the export produced.
 * @param {string} outDir - export directory.
 * @returns {string | undefined} the newest file's absolute path.
 */
function newestT3d(outDir) {
  if (!existsSync(outDir)) return undefined;
  const candidates = readdirSync(outDir)
    .filter((name) => name.toLowerCase().endsWith('.t3d'))
    .map((name) => join(outDir, name));
  if (candidates.length === 0) return undefined;
  return candidates.sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0];
}

/**
 * Decide whether an exported T3D is worth analysing.
 * @param {string} text - the exported file contents.
 * @returns {{rich: boolean, markers: string[], bytes: number}} the verdict.
 */
function assessT3d(text) {
  const markers = GRAPH_MARKERS.filter((marker) => text.includes(marker));
  return { rich: markers.length > 0, markers, bytes: Buffer.byteLength(text, 'utf8') };
}

/**
 * Register the `ue_export_asset` tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - context carrying tools,
 *   systemPrompt, subprocess and workingDirectory.
 * @param {object} [config] - plugin configuration.
 * @param {string} [config.pythonPath] - interpreter used to run the script.
 * @param {string} [config.outDir] - export directory name under the project.
 * @param {number} [config.timeoutMs] - export budget.
 * @param {string} [config.harnessHome] - `$DSH_HOME` override.
 * @returns {Promise<void>} resolves once the tool is registered.
 */
export async function applyExportAsset(ctx, config = {}) {
  const defineTool = await defineToolFrom();
  const harnessHome =
    config.harnessHome ?? (process.env.DSH_HOME ?? '').trim() ?? '';
  const home = harnessHome !== '' ? harnessHome : join(process.env.USERPROFILE ?? '.', '.dsh');
  const pythonPath = config.pythonPath ?? 'python';
  const outDirName = config.outDir ?? '.agent/t3d';
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  ctx.tools.register(
    defineTool({
      name: 'ue_export_asset',
      description:
        'Export one Unreal asset (.uasset / .umap) to readable T3D text so its Blueprint graph, AnimGraph, or defaults can be analysed. ' +
        'Runs the local ue-t3d-export skill script, which launches UnrealEditor-Cmd with an AssetExportTask and quits the editor when done. ' +
        'Returns the exported file path plus a richness verdict: a T3D that carries only default values is not a usable graph export. ' +
        'SLOW (launches a separate editor) and the LAST resort: try PHEditorPortal MCP tools (mcp__PHEditorPortal__*) first, then other asset-reading mcp__* tools, and use this only when none is available, the Editor is not running, or MCP output is insufficient. ' +
        'When an export is needed, use this instead of invoking it through a shell, which cannot give an editor launch its own timeout budget.',
      parameters: {
        asset: {
          type: 'string',
          required: true,
          description:
            'Asset to export. Either a content path ("/Game/Content/Monster/BP_X") or a filesystem path to the .uasset.',
        },
        project: {
          type: 'string',
          description:
            'Path to the .uproject. Defaults to the first .uproject found at or above the session working directory.',
        },
        outDir: {
          type: 'string',
          description:
            'Directory for the exported .t3d. Defaults to ".agent/t3d" under the project. Keep it out of version control.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Report what would run without launching the editor.',
        },
      },
      timeoutMs,
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            path: { type: 'string' },
            bytes: { type: 'number' },
            rich: { type: 'boolean' },
            markers: { type: 'array', items: { type: 'string' } },
            message: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.message }],
      },
      async execute(args, exec) {
        const workdir =
          exec.agent === undefined
            ? process.cwd()
            : await ctx.workingDirectory.ensure(exec.agent, exec.signal);
        const project = args.project ?? findUproject(workdir);
        if (project === undefined) {
          return {
            ok: false,
            message: 'Could not find a .uproject at or above the working directory; pass `project` explicitly.',
          };
        }
        const script = findExportScript(home);
        if (script === undefined) {
          return {
            ok: false,
            message:
              `The ue-t3d-export skill script is missing. Expected it at ` +
              `"${join(home, 'skills', 'ue-t3d-export', 'scripts', 'ue_t3d_export.py')}".`,
          };
        }

        const outDir = args.outDir ?? join(resolve(project, '..'), outDirName);
        // The script requires an explicit --editor; `detect` reports which one it
        // resolved, so run it first rather than guessing an engine layout here.
        const detect = await runPython(ctx, exec, pythonPath, [script, 'detect', '--project', project]);
        if (detect.exitCode !== 0) {
          return {
            ok: false,
            message: `Engine detection failed (exit ${String(detect.exitCode)}):\n${detect.output.trim()}`,
          };
        }
        const { editor, plugin } = parseDetect(detect.output);
        if (plugin !== undefined && plugin !== 'enabled') {
          return {
            ok: false,
            message:
              `PythonScriptPlugin is ${plugin} in "${project}". The export launches a Python script inside the editor, ` +
              `so the plugin must be enabled. Enabling it means editing the version-controlled .uproject, which this tool ` +
              `will not do on its own — ask the user first.\n\nDetection output:\n${detect.output.trim()}`,
          };
        }
        if (editor === undefined) {
          return {
            ok: false,
            message: `Engine detection did not report an editor path:\n${detect.output.trim()}`,
          };
        }

        const argv = [
          script,
          'export',
          '--project',
          project,
          '--editor',
          editor,
          '--asset',
          args.asset,
          '--out-dir',
          outDir,
        ];
        if (args.dryRun === true) argv.push('--dry-run');
        const result = await runPython(ctx, exec, pythonPath, argv);
        if (result.exitCode !== 0) {
          return {
            ok: false,
            message: `Export failed (exit ${String(result.exitCode)}):\n${result.output.trim()}`,
          };
        }
        if (args.dryRun === true) {
          return { ok: true, message: `Dry run succeeded:\n${result.output.trim()}` };
        }

        const produced = newestT3d(outDir);
        if (produced === undefined) {
          return {
            ok: false,
            message: `Export reported success but produced no .t3d in "${outDir}". Output:\n${result.output.trim()}`,
          };
        }
        const verdict = assessT3d(readFileSync(produced, 'utf8'));
        const header = verdict.rich
          ? 'Exported a usable graph T3D.'
          : 'Exported, but the T3D carries no graph markers — it is likely a property-only dump and not useful for graph analysis.';
        return {
          ok: true,
          path: produced,
          bytes: verdict.bytes,
          rich: verdict.rich,
          markers: verdict.markers,
          message:
            `${header}\nPath: ${produced}\nSize: ${String(verdict.bytes)} bytes\n` +
            `Markers found: ${verdict.markers.length > 0 ? verdict.markers.join(', ') : '(none)'}`,
        };
      },
    }),
  );
}

/**
 * Run the export script and collect its bounded output.
 * @param {object} ctx - context carrying subprocess.
 * @param {object} exec - tool execution context.
 * @param {string} pythonPath - interpreter.
 * @param {string[]} args - script arguments.
 * @returns {Promise<{exitCode: number | null, output: string}>} the outcome.
 */
async function runPython(ctx, exec, pythonPath, args) {
  const handle = ctx.subprocess.spawn({
    argv: [pythonPath, ...args],
    cwd: process.cwd(),
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 256 * 1024 },
      stderr: { maxBytes: 256 * 1024 },
    },
    graceMs: 5_000,
    signal: exec.signal,
  });
  const outcome = await handle.done;
  const stdout = handle.collected.stdout?.readFrom(0)?.text ?? '';
  const stderr = handle.collected.stderr?.readFrom(0)?.text ?? '';
  return { exitCode: outcome.exitCode, output: `${stdout}${stderr}` };
}

/**
 * Pick the editor executable out of the `detect` report.
 *
 * The script prints:
 *
 *     project=<path>
 *     engine_association=<id|unset>
 *     python_script_plugin=<enabled|disabled|missing>
 *     editor_candidates:
 *       <exe>
 *       <exe>
 *
 * so the first candidate line wins. It is also worth reporting the plugin state:
 * a disabled `PythonScriptPlugin` makes the export impossible, and discovering
 * that here is far cheaper than discovering it after an editor launch.
 * @param {string} output - combined stdout/stderr from `detect`.
 * @returns {{editor?: string, plugin?: string}} the parsed facts.
 */
function parseDetect(output) {
  const lines = output.split('\n');
  const pluginLine = lines.find((line) => line.trim().startsWith('python_script_plugin='));
  const plugin = pluginLine?.split('=')[1]?.trim();
  const start = lines.findIndex((line) => line.trim() === 'editor_candidates:');
  let editor;
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      const value = line.trim();
      if (value === '' || value === '<none found>') break;
      if (value.toLowerCase().endsWith('.exe')) {
        editor = value;
        break;
      }
    }
  }
  if (editor === undefined) {
    const fallback = /([A-Za-z]:\\[^\r\n"']*UnrealEditor[^\r\n"']*\.exe)/i.exec(output);
    editor = fallback?.[1];
  }
  return { editor, plugin };
}

// Loader-facing exports for the /export-asset plugin subpath.
export const name = 'ue-export-asset';
export const inject = ['tools', 'subprocess', 'workingDirectory'];
export { applyExportAsset as apply, assessT3d, findUproject, newestT3d, parseDetect, GRAPH_MARKERS };

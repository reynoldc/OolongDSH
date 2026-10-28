# @local/dsh-ue-tools

Two Unreal Engine tools, each answering a cost measured across 39 recorded UE sessions.

## `ue_export_asset`

Exports one `.uasset` / `.umap` to readable T3D text and reports whether the result is
usable.

It **wraps the existing `ue-t3d-export` skill script** rather than reimplementing engine
discovery, the `PythonScriptPlugin` check, or the `UnrealEditor-Cmd -ExecutePythonScript`
handshake. What the script lacked was a stable tool surface:

- In the recorded sessions the same export was issued **17 times through `pwsh`**, each
  call reserving roughly 300 s against the shell timeout because an editor launch is
  slow and fails late.
- A failure ("hung editor", "plugin disabled", "wrong engine build") surfaced only after
  the timeout, as unstructured stderr.

The tool therefore:

1. runs `detect` first and refuses early when `PythonScriptPlugin` is not enabled — it
   will **not** edit the version-controlled `.uproject` to enable it,
2. gives the export its own budget (default 10 minutes) instead of the shell's,
3. returns the produced path plus a **richness verdict**: a T3D containing none of
   `K2Node_`, `AnimGraph`, `FunctionReference=`, `CustomProperties Pin` is a
   property-only dump and cannot be used for graph analysis. That check was a documented
   hard rule in the skill; now the tool enforces it instead of asking the model to.

Output goes to `.agent/t3d` under the project by default, which stays out of version
control.

## `wait_agents`

Blocks until the subagents you started have finished, then reports which ones remain.

`list_agents` already says *"You will be notified when a subagent finishes; there is no
need to keep checking its status"* — and models do not obey it. One recorded review
session, from `subagent` call to `subagent-settled`:

| | |
|---|---|
| wall clock | 2,077 s |
| requested `Start-Sleep` | **1,980 s (95%)** |
| `list_agents` polls | 17 |
| sleep calls | 20, totalling **5,025 s** across the session |

The waiting primitive those polls were emulating already existed:
`ctx.subagents.waitForChildren(parent)` joins progressing children. This tool exposes it
with a deadline, so "wait until the review finishes" becomes one call.

It returns immediately when nothing is running, honours the caller's cancellation, and
reports `settled: false` plus the still-running ids when the budget expires — so a child
that stalls cannot hang the tool indefinitely.

## Mounting

Both are separate subpath plugins so a preset can take one without the other:

```yaml
- id: wait-agents
  name: '@local/dsh-ue-tools/wait-agents'
- id: ue-export-asset
  name: '@local/dsh-ue-tools/export-asset'
```

Mounting the package root registers both.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `timeoutMs` (wait-agents) | `600000` | Default wait budget |
| `pythonPath` | `python` | Interpreter for the export script |
| `outDir` | `.agent/t3d` | Export directory, relative to the project |
| `harnessHome` | `$DSH_HOME` | Where the `ue-t3d-export` skill is looked up |

## Tests

```powershell
node --test test/schema.test.mjs
```

Compiles both tools through the real `defineTool` and reports their exact schema cost
(`wait_agents` 603 B, `ue_export_asset` 1,157 B). It needs the Harness packages
resolvable from this directory.

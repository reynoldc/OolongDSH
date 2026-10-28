# @local/dsh-ue-preset

The **UE 开发** agent preset as a bundle row, so the composition lives in this repository
instead of in `~/.dsh/profiles/<name>/cordis.patch.yml`.

This package is configuration only: `cordis.patch.yml` inserts the
`@deepseek-ai/dsh-agent-preset` row (id `ue`) whose `plugins` list is the whole
composition. `index.js` exists so the package is mountable and so a patch can address it
directly; it has no runtime behavior.

## Why a bundle rather than a profile patch

A profile patch is machine-local and invisible to review. Moving the preset here means:

- the composition is version controlled and diffable,
- a new machine gets it from `bootstrap.ps1` with no copy-paste,
- the tool set can be audited by a test (`test/audit.test.mjs`) instead of by reading
  130 lines of YAML.

## What it changes

29 tools / 21,806 B of schema, against the shipped `standard` composition's 32 tools /
31,885 B.

| Change | Row | Basis |
|---|---|---|
| removed | `tool-workflow`, `workflow-ptc` | 0 uses, 3,405 B + 325 chars of prompt |
| removed | `tool-schedule` | 0 uses, 5,978 B |
| removed | `tool-subagent-fork` | 0 uses, 1,272 B |
| replaced | `tool-fs-search` → `@local/dsh-search-index` | same tool names, index-backed |
| added | `@local/dsh-ue-tools/wait-agents` | 5,025 s of `Start-Sleep` in one session |
| added | `@local/dsh-ue-tools/export-asset` | 17 shell-driven t3d exports |
| kept | `planning` | only 474 B idle; section injected only in plan mode |

The `tool-fs-search` row id is deliberately unchanged: a profile patch can still override
that one row without restating the preset.

## Persona

Two additions beyond the original profile copy:

- It points at `ue_export_asset` by name instead of "an available export skill", because
  the tool now exists and naming it is what makes the model reach for it.
- It states that `D:\ProjectH\EngineSource` holds no engine source. That directory has
  two CSV files; three recorded sessions searched it before discovering that.

## Dependencies

The patch references two bundles that must also be installed:

- `@local/dsh-search-index` (the `tool-fs-search` row)
- `@local/dsh-ue-tools` (the `wait-agents` and `export-asset` rows)

`bootstrap.ps1` installs all three together.

## Tests

```powershell
node --test test/audit.test.mjs
```

It parses the patch, resolves each row to the tools it contributes, asserts the removed
and added sets, and reports the schema budget. Schema sizes come from
`search-index/test/schema.test.mjs` and `ue-tools/test/schema.test.mjs`, which compile
the real `defineTool` output — no figure in this README is an estimate.

`audit.test.mjs` needs no `node_modules`: it reads the patch as text.

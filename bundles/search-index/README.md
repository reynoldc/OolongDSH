# @local/dsh-search-index

Host-plane path index shared by the presets that opt into its tools. Version **0.3.0** retains standard integration and the Search index settings page, adding scoped execution-batching guidance and bounded log evidence extraction.

## Tools and scope

The package root registers **glob, grep, search_index, log_evidence** plus one concise efficiency prompt section. Its `/service` entry mounts `ctx.searchIndex` once on the Host. Mount tools inside each desired preset, replacing its `tool-fs-search` row as a unit; scoped registrations shadow globals.

Use the repository [safe bootstrap](../../bootstrap.ps1), not a manual `file:` install. It packs fresh tarballs and validates the real Desktop loader before/after installation. `standard` is adapted at its initial configuration boundary without copying the whole official preset; a dependency gate guarantees the transformer is registered before activation. Unknown/custom search rows are retained and reported, not overwritten. The bundled UE preset also opts in.

The bare Host row disables the original three switches and therefore mounts neither log_evidence nor efficiency guidance; it only publishes the browser bundle in the native client graph. Actual tools remain scoped to presets.

- glob without `path` searches workspace **and configured extra roots**, workspace-first then deterministic path order, not modification time.
- An explicit path is a strict scope; `path='.'` searches only the workspace. Relative slash-containing patterns are relative to that scope.
- `source='scan'` bypasses the index, using the same root/exclude policy.
- An explicit pruned subtree or file is searched live, without silently re-opening all other pruned subtrees.
- grep remains cwd/path-scoped, not a whole-engine content scan by default.

## Reduce model round trips and raw log context

`log_evidence` accepts a UTF-8 file path, inclusive start/end log-wall timestamps, literal `contains`/`objects` selectors, explicitly printed `group_by` fields and a sample cap. It returns counts, source-line ranges, bounded first/last examples, warnings and a full selected-lines spill reference. It never infers Actor aliases, bracket counters as Frame, or causality from samples.

Scans stream through the same FS backend as `read`, check source versions, cap inline text at 16 KiB and selected reports at 8 MiB. Invalid/unknown timestamps, long lines and source changes are explicitly reported. The default 256 MiB scan budget rejects oversized input rather than fabricating partial counts.

Scoped guidance groups independent native tool calls/edit requests and todo updates at phase boundaries, preserves all approvals, stale-read checks and Review rules, and recommends manual `/compact` after bulky evidence stages rather than changing automatic policy. This is guidance, **not forced scheduling or a measured model-speed guarantee**. See [speed optimization evidence](../../docs/08-执行批次与日志证据减负.md).

## Per-workspace roots

A profile can set workspace-specific roots without adding them to every repository:

```yaml
- id: search-index-service
  config:
    ttlMs: 300000
    buildTimeoutMs: 180000
    extraRoots: []
    workspaces:
      - path: 'D:\ProjectH'
        extraRoots:
          - 'D:\EngineSource\Engine'
```

Missing extra roots are reported and skipped. A missing workspace fails rather than silently searching only the engine. A changed roots/excludes policy invalidates a saved snapshot before it can answer.

## Settings page

The independent **Settings → Search index** section edits one selected workspace at a time. It supports additional roots, directory exclusions, TTL, explicit save, status refresh, rebuild, clear-with-confirmation and cancel-build.

Machine-local overrides are saved atomically in `$DSH_HOME/storages/search-index/settings.json`; per-workspace revision guards reject stale-window saves. Defaults still come from the profile. Saved overrides apply to subsequent queries without restarting the service. Saving and status refresh do not build an index; queries detect invalidation, or the user can explicitly rebuild.

The page uses the real Typert Gateway's strict codecs and `$mount` namespace lifecycle, and registers the actual top-level `settings.section` slot. It shows configured/indexed/missing roots, count/size/build time, and whether standard integration actually applied. Unknown paths can be entered explicitly; the default selection is the Host working directory, not an implied current-chat workspace.

Run `node scripts/build-search-client.mjs` from the repository root after source changes; safe bootstrap also builds it before preflight. This only rebuilds this package's native client artifact; it does not require changing the Web shell or starting another server. The existing Desktop must reload its installed package generation (normally via restart) before serving the new artifact.

## Freshness and cancellation

- TTL expiry refreshes **before replying**, not stale-while-revalidate.
- Observed DSH write/edit/shell tool results invalidate the current workspace. Failed shells may have partial side effects, so they invalidate too.
- External editor/git/file-manager changes **can remain invisible until TTL expires**. This is not an immediate filesystem watcher. Use `source='scan'` or `search_index rebuild` when an immediately current result is required.
- Queries coalesce a per-workspace rebuild. A caller can cancel its wait without killing shared work needed by another caller. The shared build itself has a deadline and is terminated on clear/service disposal.
- A mutation during a rebuild prevents that generation from being treated as fresh; repeated concurrent changes can produce a retry/live-scan error instead of pretending correctness.

The service does not retain path Buffers between requests. Queries still allocate rows for all matches to rank/save full results; broad searches can use substantial transient memory. The pure matcher is synchronous, checks signals periodically, but does not yield the event loop while executing. This is not a zero-latency cancellation guarantee for an already-running CPU match.

## Snapshot durability

Data files are immutable generations. An atomic metadata rename publishes the one current filename/roots/byte count. Read errors or truncated byte lengths rebuild rather than returning partial results. Current and prior generations are kept; clear removes cached generations. Legacy single `.paths` caches remain readable during migration.

Builds in the actual Host use **ctx.subprocess** with streamed stdout, UTF-8-safe decoding, backpressure and a bounded byte budget. Errors/abort await process and IO cleanup before removing temporary files. Within one Host, builds and clears for a workspace are serialised.

Separate Host processes sharing the same cache directory are not a validated multi-writer configuration. Directory aliases/junctions/short-path aliases are not canonicalised to the same index identity.

## Glob compatibility

Parity against real rg covers common non-nested brace alternatives, ASCII classes/ranges/negation, leading root slash, ordinary wildcards and whole-segment recursive double star. Windows path containment/dedupe ignores case; glob matching remains case-sensitive. Question-mark matching follows rg's UTF-8 byte semantics.

Complex/nested alternatives, escapes, leading negation and unsupported classes explicitly fall back to rg. Malformed patterns return rg's error, never a fabricated empty match set.

## Excludes and result recovery

Default pruned directory names: `__ExternalActors__`, `__ExternalObjects__`, `GeneratedSoundBanks`, `Intermediate`, `DerivedDataCache`, `Saved`, `Binaries`, `.git`.

Grep skips `.uasset`, `.umap`, `.ubulk`, `.uexp`, `.pak` unless explicitly selected by path/include. Named brace alternatives such as `*.{uasset,umap}` are supported; a generic `*` does not opt into binary assets. rg still owns actual content/binary detection.

Glob previews 100 paths and grep 250 matches by default. Complete paths/matches are saved via **DSH's spillStore** when the result is capped; grep saves complete raw lines even when only line length is capped. Results report the full count and retrieval hint. If spill storage is absent or fails, the query still succeeds with a bounded preview and explicitly says the full result could not be saved. Subprocess output beyond its raw cap fails loudly; it never returns a supposedly complete partial list.

## Tests

Safe default matching tests use only temporary fixtures:

```powershell
node --test test/pattern.test.mjs test/root-policy.test.mjs test/glob-parity.test.mjs
node --test ../../tests/runtime.test.mjs ../../tests/index-runtime.test.mjs
```

The Electron fixture covers real Cordis, managed subprocess, ToolRuntime output validation/mutation notifications and LocalSpillStore. It does not start a Web server, call a model, change real project files or write real index caches.

Historical parity/bench scripts referencing ProjectH are not part of the default test command. Prior performance figures are not acceptance guarantees for every syntax/tree/output size. See [phase-two verification](../../docs/05-索引第二阶段验证.md) for current results and limitations.

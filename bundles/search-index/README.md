# @local/dsh-search-index

Host-plane path index shared by the presets that opt into its tools. Version **0.8.0** adds a **path-index search efficiency** panel to the native **Search index** conversation tab: successful index globs now report the snapshot wait separately from the in-memory path match, so a slow reply caused by an index rebuild is not presented as slow matching. Version **0.7.1** strengthens scoped C++/UE index-first retrieval guidance and aligned tool descriptions, with explicit text-search exceptions, manual-first fallback and source verification; this is prompt guidance, not an execution gate. Version **0.7.0** adds opt-in background incremental source-symbol updates, with a manual first build, metadata checks in a separate Worker, debounce, cancellation and old-snapshot queries. Version **0.6.1** fixes a blank conversation tab caused by a missing Cordis settings-namespace dependency in its slot injection. Version **0.6.0** adds an **Outside-index directory searches** ranking and an explicit per-directory **Add to index** action to the native **Search index** conversation tab. It retains the color-coded dashboard: source distribution donut, cumulative source-time bars, Top 6 explicit-directory chart, shared legends and detail badges. Native theme surfaces and container-responsive layout support dark/light modes and narrow conversation panes without new chart libraries or servers. Standard integration, index settings, execution-batching guidance and bounded log evidence remain unchanged.

## Tools and scope

The package root registers **glob, grep, search_index, log_evidence** plus one concise efficiency prompt section. Its `/service` entry mounts `ctx.searchIndex` once on the Host. Mount tools inside each desired preset, replacing its `tool-fs-search` row as a unit; scoped registrations shadow globals.

Use the repository [safe bootstrap](../../bootstrap.ps1), not a manual `file:` install. It packs fresh tarballs and validates the real Desktop loader before/after installation. `standard` is adapted at its initial configuration boundary without copying the whole official preset; a dependency gate guarantees the transformer is registered before activation. Unknown/custom search rows are retained and reported, not overwritten. The bundled UE preset also opts in.

### Source symbol index (optional, off by default)

A second, separate index answers "which classes derive from this / implement this interface / may override this method" for **one project type at a time** (today `unreal` and generic `cpp`). It is syntax-level: candidates with `file:line`, not compiler semantics. Nothing is parsed until a workspace turns it on in **Settings > Search index > Source symbol index**, picks a project type (source settings save automatically), and presses **Build source index** (or the model runs `symbol_index action=build` on request). By default, edits only mark the snapshot `stale`; queries never start a parse. The independent **Background automatic incremental updates** checkbox (`symbols.autoUpdate`, default `false`) optionally keeps an existing snapshot current. The first build, including after clearing, is always manual.

When enabled, background metadata checks every 30 seconds compare source paths, sizes and modification times without loading the parser or reading file contents. A detected change is coalesced for 2 seconds, then the existing incremental indexer parses changed files and removes deleted files. External IDE saves and branch switches are covered when they change visible metadata. Automatic work resumes from saved workspace settings when the Host starts, even with the settings page closed; source-index off stops monitoring. Checks and parsing run outside the Host event loop, one task at a time per workspace. Queries keep serving the previous committed snapshot during updates.

Source-directory and exclusion changes invalidate scope separately from macro/parser configuration; changing scope does not force reparsing every unchanged file. Cancelling queued or running work pauses that batch rather than retrying immediately; failures also avoid infinite retries. A different change, toggling automatic updates back on, or a manual build resumes it. Turning off automatic updates stops automatic parsing but leaves a manually started build alone; turning off the source index stops all parsing and awaits cleanup. Clear and service disposal stop all related workers. Configured-root symlinks/junctions are rejected, and incomplete traversal errors fail the pass rather than treating unvisited files as deleted. The settings page shows checking, queued, updating and paused states, recent checks, scheduled updates and errors. Legacy Hosts keep the new toggle disabled until Desktop is fully restarted.

Metadata polling is not an immediate filesystem watcher. A change that preserves both file size and modification time is not guaranteed to be detected, matching the incremental parser’s fast-path limitation; a full configuration-driven reparse or clear/manual first build is required for such exceptional cases. Background passes do not fabricate `symbol_index` tool calls or conversation search statistics.

- `symbol_query`: `find`, `bases`, `derived`, `interfaces`, `methods`, `overrides`. Bounded (default 50, max 200 rows, depth 6, ~12 KiB inline). Same-name symbols return candidates to choose from. Parents outside the indexed directories are reported as `external`, never dropped or guessed. `disabled` and `not-ready` are errors, not empty results.
- `symbol_index`: `status`, `build`, `cancel`, `clear`. Builds run in a worker thread with a SQLite database (`node:sqlite`) under `$DSH_HOME/storages/search-index/symbols/`, per workspace. Cancelling or disposing keeps the previous committed snapshot.
- Parsing uses vendored WebAssembly (web-tree-sitter MIT, tree-sitter-cpp MIT, tree-sitter-wasms Unlicense) under `lib/symbols/cpp/vendor/`; no native modules and no network access. Unreal reflection macros are masked lexically with length and line numbers preserved.
- Adding a project type means adding one provider object in `lib/symbols/providers/index.js`.
- Design, measurements and open items: [docs/10](../../docs/10-C++与UE轻量符号索引开发方案.md).

### Index-first retrieval guidance (0.7.1)

When `symbol_query` is visible in the current preset scope, the efficiency system-prompt section requires it first for locating a C++/UE class/struct/enum in an unknown file and for structural relationships: bases, derived classes, interfaces, member declarations, override candidates and reflection tags. Same-name targets must be disambiguated by qualified name/file. The returned `file:line` must be read before analysis or edits; syntax-level candidates are not compiler facts.

Known files can be read directly. Function bodies, call sites, strings, logs and unindexed content remain `grep` tasks; already located unchanged targets should not incur duplicate queries. `disabled`/`not-ready` results explain fallback without automatically building. Missing/unresolved/ambiguous results permit scoped fallback, and a negative result applies only to indexed directories. `stale`/`updating` snapshots may locate candidates but require checking current source, with no mandatory per-task status call or waiting for background updates. Tool descriptions mirror this routing, with `grep` using the condition "when available" for older/custom scopes.

These rules are model-visible guidance, not a hard tool gate, a scheduler or an automatic query injector. Scope/loader tests prove prompt and wire-description delivery, not guaranteed model compliance on arbitrary tasks. Unrelated modes and the bare Host receive no symbol-retrieval prompt when the tool is absent.

The bare Host row disables the original three switches and therefore mounts neither log_evidence nor efficiency guidance; it only publishes the browser bundle in the native client graph. Actual tools remain scoped to presets.

- glob without `path` searches workspace **and configured extra roots**, workspace-first then deterministic path order, not modification time.
- An explicit path is a strict scope; `path='.'` searches only the workspace. Relative slash-containing patterns are relative to that scope.
- `source='scan'` bypasses the index, using the same root/exclude policy.
- An explicit pruned subtree or file is searched live, without silently re-opening all other pruned subtrees.
- grep remains cwd/path-scoped, not a whole-engine content scan by default.

## Outside-index directory searches

The conversation ranking aggregates the **entire retained session window**, grouped by workspace and normalized directory. Only successful `glob` calls with actual `scan` / `outside-roots` evidence and matching outside-directory coverage qualify, including zero-result searches. Content grep, ordinary file access, failures/cancellations, forced scans and excluded-directory fallback do not qualify. The table shows search count, cumulative observed **tool** time, timing coverage and last search; missing timing is not measured zero. It returns the top 50 groups by calls, time and recency, allows time sorting within those groups, and is independent of the paginated request filters below it. This is not a profile-wide or lifetime ranking.

Current configuration status is recomputed on read without probing directory sizes, scanning candidates or building an index. **Add to index** explicitly appends the displayed directory to the displayed workspace's machine-level extra roots. The owner-only endpoint validates both directories, preserves TTL/excludes/symbol settings, uses the current revision guard, rejects conflicts without retry, and treats an already-covered directory as an idempotent no-op. It refuses volume/filesystem roots, excluded ancestor basenames and configurations at the existing 32-extra-root limit; it never silently promotes a directory to its parent. Saving invalidates only the path index; the next indexed search or a manual rebuild applies the new scope. Larger roots can increase the cost of that next build. Historical outside-root evidence remains unchanged after configuration edits. Old hosts without the paired ranking fields display a reload/update hint instead of inventing a ranking from recent records.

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

The independent **Settings → Search index** section edits one selected workspace at a time. Path settings (additional roots, directory exclusions and TTL) retain their explicit save. Source settings save automatically: toggles/project type immediately, valid text fields after 500 ms or on blur; leaving the section also flushes valid pending edits. Source saves never submit an unfinished path-settings draft and never build an index. A manual source build waits for any pending source save. Revisions and edits made during a save are preserved; validation/host errors remain visible without discarding the draft.

Source status polls independently every second, including while the build RPC is pending. The page shows discovery/parsing/commit phases, processed/total files, symbols, live elapsed time and the previous pass's duration/parsed/unchanged/removed counts. Cancel is outside disabled form fieldsets. Live elapsed time includes Host preparation and Worker initialization; the persisted pass duration measures indexer startup through preparation for commit, not COMMIT/checkpoint time. Both indexes support status refresh, manual rebuild, clear-with-confirmation and cancel-build.

Machine-local overrides are saved atomically in `$DSH_HOME/storages/search-index/settings.json`; per-workspace revision guards reject stale-window saves. Defaults still come from the profile. Saved overrides apply to subsequent queries without restarting the service. Saving and status refresh do not build an index; queries detect invalidation, or the user can explicitly rebuild.

The page uses the real Typert Gateway's strict codecs and `$mount` namespace lifecycle, and registers the actual top-level `settings.section` slot. It shows configured/indexed/missing roots, count/size/build time, and whether standard integration actually applied. Unknown paths can be entered explicitly; the default selection is the Host working directory, not an implied current-chat workspace.

Run `node scripts/build-search-client.mjs` from the repository root after source changes; safe bootstrap also builds it before preflight. This only rebuilds this package's native client artifact; it does not require changing the Web shell or starting another server. The existing Desktop must reload its installed package generation (normally via restart) before serving the new artifact.

## Session search statistics

The **Conversation → Search index** tab uses the native `conversation.view` slot and the actual slot session ID, not the Host workspace. It automatically records explicit path access from supported tools and real search execution evidence. Glob records index versus live scan, fallback reasons and total results; grep is always real-time content search, not a content index. Non-instrumented search calls are marked unknown. Zero results can still come from the index; failures and cancellation are not zero-result hits.

The tab shows cumulative search/tool time, known-source successful glob index usage, directory rankings, and recent query/access details with source, outside-root/excluded-directory and text filters. A separate **Path-index search efficiency** panel covers successful index globs only: average path match, average snapshot wait, the share of index queries returning results and the slowest single match, plus how many timed queries waited for a rebuild. `searchIndex.query()` returns `timing: {waitMs, matchMs, rebuilt}`; the wait half is snapshot read/refresh/queued shared build, the match half is the in-memory path match. Both are sums over calls that reported the pair, never inferred for scans, grep, symbols, failures, cancellations or unknown-source globs, and absent timing on an older Host is reported as unavailable rather than a measured `0 ms`. A separate source-index summary shows `symbol_query` calls, successful snapshot use (including zero-result queries), queries with results, failures/cancellations, timed-query counts and cumulative query time. `symbol_index` status/build/cancel/clear calls are counted separately as management, never as search hits. Source query/action/symbol/method/state/provider are visible in request details and searchable; the source filter includes the symbol snapshot. These are observed tool-lifecycle timings (including authorization and result handling), not model thinking time, exclusive CPU time or measured savings. Concurrent cumulative timings can exceed wall-clock time. Directory coverage is based on policy at call time; shell command internals and every file returned as a search candidate are not fabricated as actual file reads.

The top metrics summarize the retained window. All charts instead aggregate the matching **loaded** requests (at most 200), even without active filters; the source chart includes failed/cancelled requests when source evidence exists and is not the successful-glob index-use rate. Six consistent colors distinguish path index (teal), symbol snapshot (pink), path scan (amber), live grep (blue), other live access/index management (purple), and unknown (gray). Missing timings are identified rather than plotted as measured zero. Directory Top 6 bars show explicit call counts relative to the maximum, not mutually exclusive shares: one multi-scope call can visit several directories. Accessible labels and readable numeric legends accompany the graphics; full request tables keep query, path, outcome and fallback evidence.

Snapshot use is marked only inside the actual `symbol_query` snapshot callback, not inferred from the tool name or a built index. Disabled/not-ready and uninstrumented queries retain unknown source; failures/cancellations do not become zero-result successes. Symbol queries contribute to total search time/calls without changing the successful-glob path-index use rate. Directory scope uses the committed source snapshot directories, not current path-index roots or individual query result files; without snapshot evidence the workspace is shown with unknown coverage. The page shows the source-statistics collection start separately; old metadata is upgraded without backfilling earlier symbol calls. A new client on an old Host shows an unavailable-statistics hint, not fabricated zeros. Merely opening this tab never builds a source index.

Only bounded, session-isolated metadata is saved locally in `$DSH_HOME/storages/search-index/analytics.json` (default: 64 sessions, 500 records per session, 16 MiB total metadata cap, 30 days). The tab displays at most 200 recent requests and 50 directory rows. No file content, rendered tool output or shell command is retained. The read-only Typert endpoint requires a deployment-owner principal, including for session IDs guessed by a member or unauthenticated client. The UI makes the retention window, dropped records, recent-detail limit and persistence problems explicit. Existing historical calls are not reconstructed as if their execution source were known. Loading statistics does not trigger searches or index rebuilds.

Client polling stops when the tab unmounts or the document becomes hidden; session switches abort and invalidate old responses. An HTTP 404 for the exact analytics endpoint is identified as an unloaded/inactive Host API, with a bilingual full-quit/reopen hint and paused automatic retries; manual refresh can recover after activation. Authentication failures and other transport errors are not mislabeled as restart problems. Refreshing only the browser cannot reload an old Host process. See [session telemetry specification](../../docs/09-会话搜索索引统计.md) for evidence rules and verification.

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

The ToolRuntime Electron fixture covers real Cordis, managed subprocess, output validation/mutation notifications and LocalSpillStore without a listener. `node --test ../../tests/analytics-http.test.mjs` separately tests the real WebServer → Connection → Typert Gateway → analytics API on a temporary localhost port, with isolated authentication and metadata; it does not replace the running GUI, call a model, or access real profile credentials or index caches.

Historical parity/bench scripts referencing ProjectH are not part of the default test command. Prior performance figures are not acceptance guarantees for every syntax/tree/output size. See [phase-two verification](../../docs/05-索引第二阶段验证.md) for current results and limitations.

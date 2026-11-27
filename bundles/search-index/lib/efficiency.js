/**
 * Scoped execution guidance, not a scheduler, mutation API, or measured speedup.
 * The existing search-index tool plugin owns mounting/lifecycle; no Host guides,
 * configuration, compaction thresholds, or approval/build policies change here.
 */

const SCOPED_TOOLS = ['glob', 'grep', 'search_index', 'log_evidence', 'symbol_query'];

const GUIDANCE = `Efficient execution; all existing policies still apply:
- Review, permissions, human approval, filesystem approvals, plan mode, Story-lite and new-file scope consent stay unchanged. Follow skill-required docs before code. Build rules stay unchanged: no new server or UE build by default.
- Use native multiple tool calls in one assistant response for independent read-only work/tool status. Group independent same-file literal edits in one response as sequential calls, never parallel writes or dependent edits. Keep read-before-edit observations; after p4 checkout re-read. A file-changed refusal requires a fresh read, not a bypass. Native APIs suffice; do not add a bulk mutation tool.
- Keep todo_write tracking; send state changes alongside the next actual work, not a solo turn or every tiny edit. Batch plan/docs and final proof within separate meaningful stages, not micro-updates; never defer skill-required pre-code docs.
- Batch reads of known relevant files with bounded slices; follow symbols before guessing filenames. Do not default to whole-file 2000-line reads.
- Reuse a stable temporary verification script with explicit UTF-8 instead of huge PowerShell quoting chains. Collect command/background results and investigate nonzero exits; preserve interruption semantics.
- Handoffs: short conclusion, what was ruled out, paths:lines, next test. Parent/child follow-ups ask delta questions, not repeated full surveys. Lead with key facts/notes rather than repeated boilerplate. Delegate only useful independent work; do not add unsupported extra Reviews.
- After a completed stage with huge logs/context, suggest the user-available manual /compact early. Do not change thresholds or automatic compaction policy, or claim automatic reduction of observed latency.`;

const LOG_GUIDANCE = `
- Use log_evidence with fixed timestamp/object selectors; inspect missing-timestamp and unmatched counts. Samples are not negative proof: retrieve the full report when needed. Do not repeatedly dump large raw log outputs.`;

const SYMBOL_GUIDANCE = `
C++/Unreal source retrieval (when symbol_query is available):
- To locate a class/struct/enum in an unknown file, use symbol_query action=find first, not project-wide grep. For bases, derived classes, interface implementers, member declarations, override candidates or reflection tags, query the corresponding action/filter first; disambiguate same-name targets by qname/file.
- Read the returned file:line before analysis or edits: results are syntactic candidates, not compiler-verified. Read a known file directly; use grep for function bodies, call sites, strings, logs and content outside index coverage. Do not repeat queries for an already located, unchanged target.
- On disabled/not-ready, explain and fall back to glob/grep; never start symbol_index action=build without the user's request. Missing, unresolved or ambiguous results allow scoped fallback; no match is negative evidence only for the indexed directories, not the whole project.
- stale/updating snapshots can locate candidates, but verify current source before claiming facts; do not wait for an update or run a status check before every task.`;

/**
 * Register exactly one owned prompt section; the prompt registry owns duplicate
 * rejection and disposal. TOOL_GLOB is the existing valid search-index slot:
 * preserve its resolved value rather than guessing another slot or its type.
 * @param {object} ctx - Context exposing systemPrompt and scoped tools services.
 * @returns {void}
 */
export function applyEfficiency(ctx) {
  ctx.systemPrompt.section({
    name: 'oolong:efficient-execution',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GLOB'),
    text: ({ scope }) => {
      if (!SCOPED_TOOLS.some(name => ctx.tools.get(name, scope) !== undefined)) return '';
      return GUIDANCE + (ctx.tools.get('log_evidence', scope) === undefined ? '' : LOG_GUIDANCE)
        + (ctx.tools.get('symbol_query', scope) === undefined ? '' : SYMBOL_GUIDANCE);
    },
  });
}

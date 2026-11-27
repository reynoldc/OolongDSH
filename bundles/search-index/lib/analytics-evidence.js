/** Private execution evidence; never inferred from tool names or rendered text.
 * ToolRuntime passes the same exec identity to execute and tools/result. A
 * WeakMap cannot leak queued/cancelled calls or mutate frozen exec objects.
 */
const evidenceByExecution = new WeakMap();
export function markSearch(exec, evidence) {
  if (!exec || typeof exec !== 'object') return;
  evidenceByExecution.set(exec, {...evidenceByExecution.get(exec), ...evidence});
}
export function takeSearch(exec) {
  const evidence = evidenceByExecution.get(exec);
  evidenceByExecution.delete(exec);
  return evidence;
}

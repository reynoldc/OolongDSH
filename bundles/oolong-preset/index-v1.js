import { DEVELOPMENT_POLICY, OPTIONAL_UI, hiddenGlobals, optionalRenderTool } from './policy.js';

export const name = 'lite-dev-policy';
export const inject = ['tools', 'systemPrompt'];

// Mounted ONLY in the standing lite-dev preset scope, never in the Host scope.
export function apply(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'lite-dev:policy',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') + 10,
    text: DEVELOPMENT_POLICY,
  }));
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'genui:fence',
    order: ctx.systemPrompt.getSectionOrder('STRUCTURED_OUTPUT'),
    text: OPTIONAL_UI,
  }));
  // Suppress a known optional search-index bundle's project-specific guidance
  // only here; Standard and that extension's global registrations stay intact.
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'oolong:efficient-execution',
    order: ctx.systemPrompt.getSectionOrder('TOOL_GLOB'),
    text: '',
  }));
  for (const name of ['mcp-resource-servers', 'mcp:PHEditorPortal']) {
    ctx.effect(() => ctx.systemPrompt.section({
      name, order: ctx.systemPrompt.getSectionOrder('STRUCTURED_OUTPUT'), text: '',
    }));
  }
  ctx.effect(() => {
    let disposed = false;
    let refreshing = false;
    let restrictionKey;
    let restriction;
    let renderOriginal;
    let renderShadow;
    const refresh = () => {
      if (disposed || refreshing) return;
      refreshing = true;
      try {
        // No scope argument = the global registry, not this preset's local tools.
        // A deny mask is intentional: an allow mask would also remove the
        // preset's core tools when a real Agent inherits the standing scope.
        const deny = hiddenGlobals(ctx.tools.schemas());
        const key = JSON.stringify(deny);
        if (key !== restrictionKey) {
          restrictionKey = key;
          restriction?.();
          restriction = ctx.tools.restrict({ deny });
        }
        const original = ctx.tools.get('render_ui');
        if (original !== renderOriginal) {
          renderOriginal = original;
          renderShadow?.();
          renderShadow = original ? ctx.tools.register(optionalRenderTool(original)) : undefined;
        }
      } finally {
        refreshing = false;
      }
    };
    const unsubscribe = ctx.on('tools/change', refresh);
    refresh();
    return () => {
      disposed = true;
      unsubscribe();
      renderShadow?.();
      restriction?.();
    };
  });
}

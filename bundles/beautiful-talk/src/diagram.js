// Pure, DOM-free helpers for the SVG produced by beautiful-mermaid.
// The renderer colours every shape through `fill="var(--_node-fill)"`-style
// references, so removing its <style> block turns the whole diagram black.

const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;

/**
 * Strip external fetches from renderer CSS. Only in-document references survive,
 * so a diagram can never trigger a network request or read another origin.
 * @param css - CSS text collected from the SVG.
 * @returns the CSS without @import rules, style tags, or non-fragment url()s.
 */
export function sanitizeDiagramCss(css) {
  return String(css)
    .replace(/@import[^;]*;?/gi, '')
    .replace(/<\/?style[^>]*>/gi, '')
    .replace(/url\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
    .trim();
}

/**
 * Separate the renderer stylesheet from the SVG markup so the two can be
 * sanitized by different rules and recombined inside an isolated root.
 * @param markup - complete SVG document string.
 * @returns the markup without <style> blocks and the sanitized CSS.
 * @throws {Error} when a style block is not closed.
 */
export function splitDiagramMarkup(markup) {
  const text = String(markup);
  const blocks = [];
  const svg = text.replace(STYLE_BLOCK, (_, body) => {
    blocks.push(body);
    return '';
  });
  if (/<style\b/i.test(svg)) throw new Error('Unterminated <style> in generated SVG');
  return { svg, css: sanitizeDiagramCss(blocks.join('\n')) };
}

/** Layout rules applied inside the shadow root; the document stylesheet cannot cross it. */
export const SHADOW_BASE_CSS = 'svg{display:block;max-width:none;margin:auto}';

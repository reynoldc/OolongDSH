import MarkdownIt from 'markdown-it';

// Pure parsing; raw HTML is deliberately disabled. No Session/DOM scanning.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false });
const aliases = {
  note: 'note', info: 'note', abstract: 'note', summary: 'note', tldr: 'note', quote: 'note', cite: 'note',
  tip: 'tip', hint: 'tip', important: 'tip', success: 'tip', check: 'tip', done: 'tip', question: 'tip', help: 'tip', faq: 'tip', example: 'tip',
  warning: 'warning', attention: 'warning', todo: 'warning', caution: 'danger', danger: 'danger', error: 'danger', bug: 'danger', failure: 'danger', fail: 'danger', missing: 'danger'
};
/* 与上游一致：未写标题时按视觉样式回落到默认标题。 */
const DEFAULT_TITLES = { note: 'NOTE', tip: 'TIP', warning: 'WARNING', danger: 'CAUTION' };
export function calloutMarker(value) {
  const match = /^\[!([a-z]+)\]([-+]?)[ \t]*(.*)$/i.exec(value.split(/\r?\n/, 1)[0]);
  if (!match || !Object.hasOwn(aliases, match[1].toLowerCase())) return null;
  const kind = aliases[match[1].toLowerCase()];
  return { kind, title: match[3].trim() || DEFAULT_TITLES[kind], folded: match[2] === '-', marker: match[0] };
}
export function isMermaid(info) { return /^(?:mermaid|mermaidjs|mmd)$/i.test(info.trim().split(/\s+/, 1)[0]); }
export function safeDestination(value) {
  if (typeof value !== 'string') return null;
  const authored = value;
  // Validate the decoded destination too: encoded schemes must never become hrefs.
  try { value = decodeURIComponent(value); } catch { return null; }
  if (/[\x00-\x1f\x7f]/.test(value) || value !== value.trim()) return null;
  // Windows drives are file paths, not custom URI schemes.
  if (/^[a-z]:[\\/]/i.test(value)) return { kind: 'file', value };
  if (/^https?:\/\//i.test(value)) return /^https?:\/\//i.test(authored) ? { kind: 'web', value:authored } : null;
  if (/^mailto:/i.test(value)) return /^mailto:/i.test(authored) ? { kind: 'web', value:authored } : null;
  if (/^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//')) return null;
  if (value.startsWith('#')) return { kind: 'anchor', value };
  return { kind: 'file', value };
}
function tree(tokens) {
  const root = { tag: 'root', children: [] }, stack = [root];
  for (const token of tokens) {
    if (token.nesting === -1) { if (stack.length > 1) stack.pop(); continue; }
    const node = { tag: token.tag, type: token.type, content: token.content, info: token.info,
      hidden: token.hidden, attrs: Object.fromEntries(token.attrs || []), children: [] };
    if (token.children) node.children = tree(token.children).children;
    stack.at(-1).children.push(node);
    if (token.nesting === 1) stack.push(node);
  }
  return root;
}
function decorate(node) {
  if (node.tag === 'blockquote') {
    const paragraph = node.children[0], inline = paragraph?.children[0];
    if (paragraph?.tag === 'p' && inline?.type === 'inline') {
      const marker = calloutMarker(inline.content);
      if (marker) {
        node.callout = marker;
        // Remove the complete header, including inline emphasis/link tokens,
        // without touching body tokens or parsing mutable DOM text.
        const breakAt = inline.children.findIndex(child => ['softbreak', 'hardbreak'].includes(child.type));
        if (breakAt < 0) node.children.shift();
        else inline.children.splice(0, breakAt + 1);
      }
    }
  }
  node.children.forEach(decorate);
}
export function parseMarkdown(source) {
  const root = tree(markdown.parse(String(source), {}));
  decorate(root);
  return root.children;
}
export function visibleBlocks(blocks, groupPart) {
  return blocks.map((block, index) => ({ block, index })).filter(({block}) =>
    groupPart === 'reasoning' ? block.kind === 'reasoning' : groupPart === 'response' ? block.kind !== 'reasoning' : true);
}
export const MAX_DIAGRAM_CHARS = 50000;
export function diagramInput(source) {
  if (!source.trim()) throw new Error('Empty Mermaid source');
  if (source.length > MAX_DIAGRAM_CHARS) throw new Error('Mermaid source exceeds 50,000 characters');
  if ((source.match(/-->|---|==>|->>|-->>|\bparticipant\b/g) || []).length > 500) throw new Error('Mermaid diagram exceeds the 500-edge safety limit');
  return source;
}

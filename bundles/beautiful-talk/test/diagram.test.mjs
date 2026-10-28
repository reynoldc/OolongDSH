import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMermaidSVG, THEMES } from 'beautiful-mermaid';
import { sanitizeDiagramCss, splitDiagramMarkup, SHADOW_BASE_CSS } from '../src/diagram.js';

const theme = { ...THEMES['catppuccin-mocha'], transparent: true };
const graph = 'graph TD\n  A[开始] --> B{判断}\n  B -->|是| C[结束]';

test('renderer keeps its variable palette and shapes reference it', () => {
  const markup = renderMermaidSVG(graph, theme);
  // This is the reason the previous cleanup produced black shapes.
  assert.ok((markup.match(/fill="var\(--_node-fill\)"/g) || []).length > 0);
  assert.ok(markup.includes('--bg:#1e1e2e'));
});

test('stylesheet is preserved so the variable palette stays resolvable', () => {
  const { svg, css } = splitDiagramMarkup(renderMermaidSVG(graph, theme));
  assert.ok(css.includes('--_node-fill:'));
  assert.ok(!svg.includes('<style'));
  assert.match(svg, /^<svg[\s>]/);
});

test('external fetches are removed from renderer CSS', () => {
  const { css } = splitDiagramMarkup(renderMermaidSVG(graph, theme));
  assert.ok(!/@import/i.test(css), 'font @import must not survive');
  assert.ok(!/url\(\s*['"]?(?!#)/i.test(css), 'only fragment references may remain');
  assert.ok(!/<\/?style/i.test(css));
});

test('sanitizer drops imports, nested style tags, and remote url()', () => {
  const css = sanitizeDiagramCss(`@import url('https://evil.example/x.css');\n.style{background:url(https://evil.example/a.png)}\n.keep{fill:currentColor}`);
  assert.equal(css.includes('@import'), false);
  assert.equal(css.includes('evil.example'), false);
  assert.ok(css.includes('.keep{fill:currentColor}'));
});

test('sanitizer keeps colour-mix and theme variables used by node styling', () => {
  const { css } = splitDiagramMarkup(renderMermaidSVG(graph, theme));
  assert.ok(css.includes('color-mix'));
  assert.ok(css.includes('var(--fg)'));
});

test('unterminated style block fails loudly instead of rendering unthemed shapes', () => {
  assert.throws(() => splitDiagramMarkup('<svg><style>.x{fill:red}'), /Unterminated/);
});

test('shadow base CSS cannot leak layout onto the page', () => {
  assert.ok(SHADOW_BASE_CSS.startsWith('svg{'));
  assert.equal(SHADOW_BASE_CSS.includes('body'), false);
});

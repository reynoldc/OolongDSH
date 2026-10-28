import React, { createElement as h, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { renderMermaidSVG, THEMES } from 'beautiful-mermaid';
import DOMPurify from 'dompurify';
import { parseMarkdown, isMermaid, safeDestination, visibleBlocks, diagramInput } from './markdown.js';
import { splitDiagramMarkup, SHADOW_BASE_CSS } from './diagram.js';

const NS = 'oolong.beautifulTalk';
const en = { source: 'View source', graph: 'Show diagram', retry: 'Retry rendering', failed: 'Mermaid rendering failed; source preserved', copy: 'Copy code', copied: 'Copied', copyFailed: 'Copy failed', stopped: 'Stopped', think: 'Thinking', running: 'Running', unknown: 'Unknown block', diagram: 'Mermaid diagram', theme: 'Diagram theme', auto: 'Automatic', background: 'Background', transparent: 'Transparent', image: 'Open image' };
const zh = { source: '查看源代码', graph: '显示图形', retry: '重试渲染', failed: 'Mermaid 渲染失败，已保留源代码', copy: '复制代码', copied: '已复制', copyFailed: '复制失败', stopped: '已停止', think: '思考过程', running: '进行中', unknown: '未知内容块', diagram: 'Mermaid 图形', theme: '图形主题', auto: '自动', background: '背景', transparent: '透明', image: '打开图片' };
const CSS = `
.oolong-talk { color:var(--dsw-alias-label-primary); font-size:inherit; line-height:1.7; min-width:0; }
.oolong-talk-body { display:flex; flex-direction:column; gap:16px; }
.oolong-talk-md { min-width:0; overflow-wrap:anywhere; }
.oolong-talk-md p { margin:0 0 12px; }
.oolong-talk-md > :last-child { margin-bottom:0; }
.oolong-talk-md h1,.oolong-talk-md h2,.oolong-talk-md h3 { line-height:1.4; margin:18px 0 10px; }
.oolong-talk-md h1 { font-size:1.6em; } .oolong-talk-md h2 { font-size:1.35em; } .oolong-talk-md h3 { font-size:1.15em; }
.oolong-talk-md ul,.oolong-talk-md ol { padding-left:24px; margin:8px 0 12px; }
.oolong-talk-md li > p { margin-bottom:6px; }
.oolong-talk-md a { color:var(--dsw-alias-brand-primary); text-decoration:underline; text-underline-offset:3px; }
.oolong-talk-md code { font-family:ui-monospace,Consolas,monospace; font-size:.92em; }
.oolong-talk-md :not(pre) > code { background:var(--dsw-alias-bg-layer-2); border-radius:4px; padding:2px 4px; }
.oolong-talk-code,.oolong-talk-diagram { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); margin:10px 0; min-width:0; overflow:hidden; }
.oolong-talk-toolbar { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:6px 10px; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; color:var(--dsw-alias-label-secondary); }
.oolong-talk-toolbar > :first-child { margin-right:auto; }
.oolong-talk button,.oolong-talk select,.oolong-talk input { font:inherit; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l2); border-radius:6px; padding:3px 7px; }
.oolong-talk button { cursor:pointer; } .oolong-talk button:focus-visible,.oolong-talk select:focus-visible,.oolong-talk input:focus-visible,.oolong-talk summary:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
.oolong-talk pre { margin:0; padding:14px 16px; overflow:auto; max-height:480px; white-space:pre; }
.oolong-talk-graph { overflow:auto; max-height:70vh; padding:16px; }
.oolong-talk-graph svg { display:block; max-width:none; margin:auto; }
.oolong-talk-error { color:var(--dsw-alias-state-error-primary); padding:10px 16px; font-size:12px; }
.oolong-talk blockquote { border-left:3px solid var(--dsw-alias-border-l2); padding:4px 14px; margin:12px 0; }
/* Callout：细描边 + 左侧强调条。background/border 直接走主题 token，
   accent 只用于 border-left、图标与标题，不依赖 color-mix 混色。
   结构是 <details>/<summary>，不使用 ::before 折叠箭头（summary 自带三角）。 */
.oolong-talk-callout { --oolong-accent:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary)); box-sizing:border-box; min-width:0; margin:12px 0; padding:0 14px 10px; overflow:hidden; border:.5px solid var(--dsw-alias-border-l1); border-left:3px solid var(--oolong-accent); border-radius:10px; background:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-label-primary); }
.oolong-talk-callout[data-kind=tip] { --oolong-accent:var(--dsw-alias-state-success-primary); }
.oolong-talk-callout[data-kind=warning] { --oolong-accent:var(--dsw-alias-state-warn-primary); }
.oolong-talk-callout[data-kind=danger] { --oolong-accent:var(--dsw-alias-state-error-primary); }
.oolong-talk-callout > summary { display:flex; gap:6px; align-items:center; cursor:pointer; padding:8px 0 0; color:var(--oolong-accent); font-weight:600; font-size:13px; line-height:20px; letter-spacing:.02em; }
.oolong-talk-callout > summary:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
.oolong-talk-callout-body { margin-top:2px; }
.oolong-talk-callout-body > :first-child { margin-top:8px; }
.oolong-talk-table { max-width:100%; overflow:auto; margin:12px 0; } .oolong-talk table { border-collapse:collapse; width:max-content; min-width:100%; }
.oolong-talk th,.oolong-talk td { padding:7px 12px; border:1px solid var(--dsw-alias-border-l1); text-align:left; }
.oolong-talk th { background:var(--dsw-alias-bg-layer-2); }
.oolong-talk img { max-width:100%; height:auto; }
.oolong-talk-reasoning { color:var(--dsw-alias-label-secondary); font-size:.93em; }
.oolong-talk-reasoning button { display:flex; align-items:center; max-width:100%; gap:6px; border:0; background:transparent; padding:0; color:inherit; }
.oolong-talk-preview { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:400; }
.oolong-talk-reasoning-body { margin:8px 0 0 16px; }
.oolong-talk-stopped { align-self:flex-start; font-size:12px; color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-bg-layer-2); padding:0 6px; border-radius:4px; }
`;

export function sanitizeDiagram(markup) {
  const clean = DOMPurify.sanitize(markup, { USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'style', 'image', 'a', 'animate', 'animateTransform', 'set'],
    FORBID_ATTR: ['href', 'xlink:href'], ALLOW_DATA_ATTR: false });
  // Renderer styles are inline; only local paint-server references are allowed.
  return clean.replace(/\s(?:style|fill|stroke|filter|clip-path|mask)="[^"]*url\(\s*['"]?(?!#)[^"]*"/gi, '');
}
/**
 * Mount sanitized SVG plus its own stylesheet in a shadow root.
 * The renderer colours shapes through `var(--_node-fill)` declarations defined in
 * its <style> block, so the block must ship with the markup; a shadow root keeps
 * those selectors from reaching the rest of the application.
 */
function DiagramCanvas({ svg, css, label }) {
  const host = React.useRef(null);
  useEffect(() => {
    const root = host.current;
    if (root === null) return;
    const shadow = root.shadowRoot ?? root.attachShadow({ mode: 'open' });
    // Build nodes, never parse the cleaned markup as a second HTML document.
    const style = document.createElement('style');
    style.textContent = `${SHADOW_BASE_CSS}\n${css}`;
    const template = document.createElement('template');
    template.innerHTML = svg;
    shadow.replaceChildren(style, template.content);
    return () => shadow.replaceChildren();
  }, [svg, css]);
  return h('div', { ref: host, className: 'oolong-talk-graph', role: 'img', 'aria-label': label });
}
function CodeBlock({ source, language, t }) {
  const [status, setStatus] = useState('copy');
  useEffect(() => { if (status === 'copy') return; const timer = setTimeout(() => setStatus('copy'), 1800); return () => clearTimeout(timer); }, [status]);
  return h('div', { className: 'oolong-talk-code' }, h('div', { className: 'oolong-talk-toolbar' },
    h('span', null, language || 'code'), h('button', { type:'button', onClick:async () => { try { await navigator.clipboard.writeText(source); setStatus('copied'); } catch { setStatus('copyFailed'); } } }, t(status))),
    h('pre', null, h('code', null, source)));
}
function Mermaid({ source, streaming, themeStore, t }) {
  const scheme = useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot, themeStore.getSnapshot);
  const [palette, setPalette] = useState('auto'), [background, setBackground] = useState('');
  const [showSource, setShowSource] = useState(false), [retry, setRetry] = useState(0);
  const [result, setResult] = useState({ source:'', svg:'', css:'', error:'' });
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      try {
        const theme = THEMES[palette === 'auto' ? scheme === 'dark' ? 'catppuccin-mocha' : 'catppuccin-latte' : palette];
        const color = background.trim();
        const validColor = color && globalThis.CSS?.supports('color', color) && !/url\(|var\(/i.test(color);
        const { svg: raw, css } = splitDiagramMarkup(renderMermaidSVG(diagramInput(source), { ...theme, transparent: !validColor, ...(validColor ? { bg:color } : {}) }));
        const svg = sanitizeDiagram(raw);
        if (!/^<svg[\s>]/i.test(svg)) throw new Error('Renderer did not return an SVG');
        if (!cancelled) setResult({ source, svg, css, error:'' });
      } catch (error) { if (!cancelled) setResult({ source, svg:'', css:'', error:String(error.message || error).slice(0,240) }); }
    }, streaming ? 160 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [source, scheme, palette, background, streaming, retry]);
  const current = result.source === source;
  const failed = current && result.error;
  return h('section', { className:'oolong-talk-diagram', 'aria-label':t('diagram'), 'aria-busy':!current },
    h('div', { className:'oolong-talk-toolbar' }, h('span', null, 'Mermaid'),
      h('select', { 'aria-label':t('theme'), value:palette, onChange:e => setPalette(e.target.value) },
        h('option', { value:'auto' }, t('auto')), Object.keys(THEMES).map(name => h('option', { key:name, value:name }, name))),
      h('input', { type:'text', value:background, placeholder:t('transparent'), 'aria-label':t('background'), size:12, onChange:e => setBackground(e.target.value) }),
      h('button', { type:'button', onClick:() => failed ? setRetry(retry+1) : setShowSource(!showSource), 'aria-pressed':showSource }, t(failed ? 'retry' : showSource ? 'graph' : 'source'))),
    failed && h('div', { className:'oolong-talk-error', role:streaming ? 'status' : 'alert' }, `${t('failed')}: ${result.error}`),
    current && result.svg && !showSource && h(DiagramCanvas, { svg:result.svg, css:result.css, label:t('diagram') }),
    (showSource || !current || failed) && h(CodeBlock, { source, language:'mermaid', t }));
}
/* 图标与默认标题保持与上游一致；warning 用 🚧 而非 ⚠。
   结构沿用 <details>/<summary>：这是已验证可渲染的形态。 */
const CALLOUT_ICONS = { note:'📘', tip:'💡', warning:'🚧', danger:'⛔' };
function Callout({ marker, children }) {
  const [open, setOpen] = useState(!marker.folded);
  useEffect(() => setOpen(!marker.folded), [marker.folded]);
  return h('details', { className:'oolong-talk-callout', 'data-kind':marker.kind, open,
    onToggle:e => setOpen(e.currentTarget.open) },
    h('summary', null, h('span', { 'aria-hidden':true }, CALLOUT_ICONS[marker.kind]), ' ', marker.title),
    h('div', { className:'oolong-talk-callout-body' }, children));
}
const allowedTags = new Set(['p','ul','ol','li','h1','h2','h3','h4','h5','h6','strong','em','s','blockquote','table','thead','tbody','tr','th','td','hr','br']);
function Markdown({ text, streaming, themeStore, t, openFile }) {
  const nodes = useMemo(() => parseMarkdown(text), [text]);
  function render(node, key) {
    const children = node.children.map((child,index) => render(child, `${key}.${index}`));
    if (node.callout) return h(Callout, { key, marker:node.callout }, children);
    if (node.type === 'text') return node.content;
    if (node.type === 'softbreak') return '\n';
    if (node.type === 'hardbreak') return h('br', { key });
    if (node.type === 'inline') return h(React.Fragment, { key }, children);
    if (node.type === 'code_inline') return h('code', { key }, node.content);
    if (node.type === 'fence' || node.type === 'code_block') return isMermaid(node.info || '')
      ? h(Mermaid, { key, source:node.content, streaming, themeStore, t }) : h(CodeBlock, { key, source:node.content, language:node.info, t });
    if (node.tag === 'a') {
      const destination = safeDestination(node.attrs.href);
      if (!destination) return h('span', { key }, children);
      return h('a', { key, href:destination.value, ...(destination.kind === 'web' ? { target:'_blank', rel:'noopener noreferrer' } : {}),
        onClick:destination.kind === 'file' ? e => { if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) { e.preventDefault(); openFile(destination.value); } } : undefined }, children);
    }
    if (node.type === 'image') {
      const destination = safeDestination(node.attrs.src), alt = node.children.map(child => child.content || '').join('');
      if (destination?.kind === 'web' && /^https?:\/\//i.test(destination.value)) return h('img', { key, src:destination.value, alt, loading:'lazy' });
      return destination?.kind === 'file' ? h('a', { key, href:destination.value, onClick:e => { e.preventDefault(); openFile(destination.value); } }, alt || t('image')) : alt;
    }
    if (node.hidden) return h(React.Fragment, { key }, children);
    if (node.tag === 'table') return h('div', { key, className:'oolong-talk-table' }, h('table', null, children));
    if (allowedTags.has(node.tag)) return h(node.tag, { key, ...(node.tag === 'ol' && node.attrs.start ? { start:Number(node.attrs.start) } : {}) }, children);
    return node.content || h(React.Fragment, { key }, children);
  }
  return h('div', { className:'oolong-talk-md' }, nodes.map((node,index) => render(node, String(index))));
}
function Reasoning({ block, running, props, hidden, reveal }) {
  const { expanded, toggle } = props.useDisclosure();
  const id = React.useId();
  const ref = props.useGroupAction(hidden, reveal);
  const summary = block.text.trim().split(/\r?\n/, 1)[0].replaceAll('**','');
  return h('div', { className:'oolong-talk-reasoning', ref, 'data-turn-process-inline':hidden || undefined },
    h('button', { type:'button', onClick:toggle, 'aria-expanded':expanded, 'aria-controls':id },
      h('span', { 'aria-hidden':true }, expanded ? '▾' : '▸'), props.t('think'), running ? ` · ${props.t('running')}` : '', !expanded && h('span', { className:'oolong-talk-preview' }, summary)),
    expanded && h('div', { id, className:'oolong-talk-reasoning-body' }, props.renderSlot('conversation.chat.reasoning.body', { text:block.text, running })));
}
export function AssistantView(props) {
  const { node, groupPart, turnProcess, loadImage, themeStore, t } = props;
  const data = node.data;
  const hidden = !!(turnProcess?.foldable && turnProcess.spec.answerStep === data.step && turnProcess.spec.inlineReasoning && !turnProcess.open);
  const reveal = React.useCallback(() => turnProcess?.setOpen(true), [turnProcess]);
  const selected = visibleBlocks(data.blocks, groupPart), rendered = [];
  for (let i=0; i<selected.length; i++) {
    const { block, index } = selected[i];
    if (block.kind === 'tool-call') continue;
    if (block.kind === 'text') rendered.push(h(Markdown, { key:index, text:block.text, streaming:data.status === 'running', themeStore, t, openFile:props.openFile }));
    else if (block.kind === 'reasoning') { if (block.text.trim()) rendered.push(h(Reasoning, { key:index, block, running:data.status === 'running' && index === data.blocks.length-1, props, hidden, reveal })); }
    else if (block.kind === 'image') {
      const images = [{ attachment:block.attachment }];
      while (selected[i+1]?.block.kind === 'image') { images.push({ attachment:selected[++i].block.attachment }); }
      rendered.push(h(React.Fragment, { key:index }, props.renderSlot('conversation.chat.message.images', { images, loadImage, align:'start' })));
    } else rendered.push(h('details', { key:index }, h('summary', null, t('unknown')), h('pre', null, JSON.stringify(block.block ?? block, null, 2))));
  }
  return h('div', { className:'oolong-talk', 'data-streaming':data.status === 'running' || undefined },
    h('div', { className:'oolong-talk-body' }, rendered,
      data.status === 'interrupted' && groupPart !== 'reasoning' && h('span', { className:'oolong-talk-stopped' }, t('stopped'))));
}
export const inject = ['slots','locale','theme'];
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }));
  const listeners = new Set();
  let scheme = ctx.theme.getTheme().active.colorScheme;
  const themeStore = { getSnapshot:() => scheme, subscribe:fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  ctx.on('theme/change', snapshot => { if (snapshot.active.colorScheme !== scheme) { scheme = snapshot.active.colorScheme; for (const fn of listeners) fn(); } });
  ctx.effect(() => () => listeners.clear());
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name:'conversation.chat.node', key:'assistant-step', priority:-10, locale:NS,
    children:{ 'conversation.chat.reasoning.body':{ kind:'single', scope:'session' }, 'conversation.chat.message.images':{ kind:'single', scope:'session' } },
    inject:() => ({ themeStore })
  }, props => h(React.Fragment, null, h('style', null, CSS), h(AssistantView, props))));
}

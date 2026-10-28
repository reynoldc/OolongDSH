import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseMarkdown, calloutMarker, isMermaid, safeDestination, visibleBlocks, diagramInput, MAX_DIAGRAM_CHARS } from '../bundles/beautiful-talk/src/markdown.js';

const root = new URL('../bundles/beautiful-talk/', import.meta.url);
const read = name => fs.readFileSync(new URL(name, root), 'utf8');
const walk = nodes => nodes.flatMap(node => [node, ...walk(node.children)]);
const content = nodes => nodes.map(node => node.type === 'text' || node.type === 'code_inline' ? node.content : content(node.children)).join('');

test('Mermaid aliases and fence metadata are recognized, other code stays code', () => {
  for (const info of ['mermaid', 'MERMAID', 'mermaidjs', 'mmd', 'mermaid title']) assert.equal(isMermaid(info), true);
  for (const info of ['javascript', 'mermaidx', '', 'mermaid-js']) assert.equal(isMermaid(info), false);
  const nodes = parseMarkdown('```mermaid\ngraph TD\n A --> B\n```\n\n```js\nconst x = 1;\n```');
  assert.deepEqual(nodes.map(node => node.type), ['fence', 'fence']);
  assert.equal(nodes[0].content, 'graph TD\n A --> B\n');
  assert.equal(nodes[1].content, 'const x = 1;\n');
});

test('partial streaming Mermaid fences preserve exact source', () => {
  const node = parseMarkdown('```mermaid\ngraph TD\n A -->')[0];
  assert.equal(node.type, 'fence');
  assert.equal(node.content, 'graph TD\n A -->');
});

test('callout aliases, case, title, and folding marker', () => {
  for (const [type, kind] of [['info','note'], ['IMPORTANT','tip'], ['attention','warning'], ['CAUTION','danger'], ['missing','danger']]) {
    assert.equal(calloutMarker(`[!${type}] title`).kind, kind);
  }
  assert.deepEqual(calloutMarker('[!TIP]- secret'), { kind:'tip', title:'secret', folded:true, marker:'[!TIP]- secret' });
  assert.equal(calloutMarker('[!TIP]+ open').folded, false);
  assert.equal(calloutMarker('[!tip]').title, 'TIP');
  assert.equal(calloutMarker('text [!TIP] title'), null);
  assert.equal(calloutMarker('[!UNSUPPORTED] title'), null);
});

test('plain title removed once while first body paragraph and lists survive', () => {
  const node = parseMarkdown('> [!TIP] Title\n> body **bold**\n>\n> - item\n> - next')[0];
  assert.equal(node.callout.title, 'Title');
  assert.equal(content(node.children), 'body bolditemnext');
  assert.equal(walk(node.children).filter(node => node.tag === 'li').length, 2);
  assert.equal(walk(node.children).filter(node => node.tag === 'strong').length, 1);
});

test('marker-only callout remains an empty titled card', () => {
  const node = parseMarkdown('> [!NOTE]')[0];
  assert.equal(node.callout.title, 'NOTE');
  assert.deepEqual(node.children, []);
});

test('ordinary and unsupported quote content is not removed', () => {
  for (const input of ['> ordinary quote', '> [!UNSUPPORTED] keep\n> body']) {
    const node = parseMarkdown(input)[0];
    assert.equal(node.callout, undefined);
    assert.ok(content(node.children).includes(input.startsWith('> ordinary') ? 'ordinary quote' : '[!UNSUPPORTED] keep'));
  }
});

test('nested callouts and fenced Mermaid inside callout remain local nodes', () => {
  const nodes = parseMarkdown('> [!TIP] Outer\n>\n> > [!WARNING] Inner\n> > body\n>\n> ```mermaid\n> graph TD\n> A --> B\n> ```');
  const all = walk(nodes);
  assert.deepEqual(all.filter(node => node.callout).map(node => node.callout.kind), ['tip', 'warning']);
  assert.equal(all.find(node => node.type === 'fence').content, 'graph TD\nA --> B\n');
});

test('inline-formatted callout title is consumed as a complete header line', () => {
  const node = parseMarkdown('> [!TIP] **Bold** title\n> body')[0];
  assert.ok(node.callout.title.includes('Bold'), 'formatted title must not become default TIP');
  assert.ok(node.callout.title.includes('title'));
  assert.equal(content(node.children), 'body', 'header formatting must not leak into the body');
});

test('partial callout remains plain until complete marker arrives', () => {
  assert.equal(parseMarkdown('> [!TI')[0].callout, undefined);
  assert.equal(parseMarkdown('> [!TIP]')[0].callout.kind, 'tip');
  assert.equal(parseMarkdown('> [!TIP]- hidden\n> streaming body')[0].callout.folded, true);
});

test('raw HTML stays literal, never creates a raw HTML node', () => {
  const nodes = walk(parseMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>'));
  assert.equal(nodes.some(node => /^html_/.test(node.type)), false);
  assert.ok(content(nodes.filter(node => node.type === 'text')).includes('<script>'));
});

test('Markdown supports table, inline code, strong, ordered start, and hard break', () => {
  const nodes = walk(parseMarkdown('| A | B |\n| - | - |\n| 1 | 2 |\n\n3. `code` **bold**  \n   next'));
  assert.ok(nodes.some(node => node.tag === 'table'));
  assert.ok(nodes.some(node => node.type === 'code_inline' && node.content === 'code'));
  assert.ok(nodes.some(node => node.tag === 'strong'));
  assert.equal(nodes.find(node => node.tag === 'ol').attrs.start, 3);
  assert.ok(nodes.some(node => node.type === 'hardbreak'));
});

test('safe destinations reject unsafe schemes, controls, network paths, and encoded schemes', () => {
  for (const input of ['javascript:alert(1)', 'data:text/html,evil', 'file:///C:/x', '//evil.example', '%6aavascript%3aalert(1)', '%2f%2fevil.example', '%00evil', ' https://evil.example', '%09javascript:evil', '%broken']) {
    assert.equal(safeDestination(input), null, input);
  }
  assert.equal(safeDestination(undefined), null);
});

test('safe destinations preserve local paths, Windows drives, fragments and HTTPS', () => {
  assert.deepEqual(safeDestination('./file%20name.md#L24-L30'), { kind:'file', value:'./file name.md#L24-L30' });
  assert.deepEqual(safeDestination('C:/My%20Project/file.md'), { kind:'file', value:'C:/My Project/file.md' });
  assert.deepEqual(safeDestination('#heading'), { kind:'anchor', value:'#heading' });
  assert.deepEqual(safeDestination('https://example.com/path'), { kind:'web', value:'https://example.com/path' });
});

test('web destination percent encoding must not change URL query semantics', () => {
  const input = 'https://example.com/?query=a%26b%3Dc';
  assert.deepEqual(safeDestination(input), { kind:'web', value:input });
});

test('group part selection retains original block indices without mutation', () => {
  const blocks = [{kind:'reasoning', text:'thinking'}, {kind:'text', text:'answer'}, {kind:'image', attachment:{}}, {kind:'tool-call'}];
  const before = JSON.stringify(blocks);
  assert.deepEqual(visibleBlocks(blocks, 'reasoning').map(entry => entry.index), [0]);
  assert.deepEqual(visibleBlocks(blocks, 'response').map(entry => entry.index), [1, 2, 3]);
  assert.deepEqual(visibleBlocks(blocks).map(entry => entry.index), [0, 1, 2, 3]);
  assert.equal(JSON.stringify(blocks), before);
});

test('diagram input limit rejects empty, oversized, and extreme graph source', () => {
  assert.equal(diagramInput('graph TD\n A --> B'), 'graph TD\n A --> B');
  assert.throws(() => diagramInput('   '), /Empty/);
  assert.throws(() => diagramInput('x'.repeat(MAX_DIAGRAM_CHARS + 1)), /50,000/);
  assert.throws(() => diagramInput('A --> B\n'.repeat(501)), /500-edge/);
});

test('blank reasoning source branch does not fall through to unknown-block fallback', () => {
  assert.match(read('src/client.js'), /else if \(block\.kind === 'reasoning'\) \{ if \(block\.text\.trim\(\)\)/);
});

test('native image and reasoning slot declarations are retained in source', () => {
  const source = read('src/client.js');
  assert.match(source, /conversation\.chat\.reasoning\.body':\{ kind:'single', scope:'session' \}/);
  assert.match(source, /conversation\.chat\.message\.images':\{ kind:'single', scope:'session' \}/);
  assert.match(source, /while \(selected\[i\+1\]\?\.block\.kind === 'image'\)/);
  assert.match(source, /renderSlot\('conversation\.chat\.message\.images', \{ images, loadImage, align:'start' \}\)/);
});

test('plugin source uses public keyed assistant slot, no private Harness import or global scanning', () => {
  const source = read('src/client.js');
  assert.match(source, /key:'assistant-step'/);
  assert.doesNotMatch(source, /from\s+['"]@deepseek-ai\/dsh-client-/);
  assert.doesNotMatch(source, /MutationObserver|querySelectorAll|document\.body|appendChild/);
  assert.match(source, /DOMPurify\.sanitize/);
  assert.match(source, /FORBID_TAGS/);
});

test('diagram styles stay inside a shadow root instead of the application stylesheet', () => {
  const source = read('src/client.js');
  assert.match(source, /attachShadow\(\{ mode: 'open' \}\)/);
  assert.match(source, /splitDiagramMarkup/);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/);
  // The renderer palette must never be dropped by the sanitizer.
  assert.match(read('src/diagram.js'), /sanitizeDiagramCss/);
});

test('built artifact registers a lazy browser module with only React external requires', { skip:!fs.existsSync(new URL('lib/client.js', root)) }, () => {
  const source = read('lib/client.js');
  const manifest = JSON.parse(read('package.json'));
  let receipt;
  vm.runInNewContext(source, {window:{__ModuleLoader__:{load:value => { receipt = value; }}}}, {timeout:1000});
  assert.equal(receipt.id, manifest.name);
  assert.equal(typeof receipt.factory, 'function');
  const requires = [...source.matchAll(/\brequire\(["']([^"']+)["']\)/g)].map(match => match[1]);
  assert.ok(requires.every(name => name === 'react' || name.startsWith('react/')), requires.join(', '));
});

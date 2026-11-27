// Run under Desktop Electron Node (web-tree-sitter needs WebAssembly + node:fs):
//   $env:ELECTRON_RUN_AS_NODE=1; & "DeepSeek Harness.exe" --test test/symbols.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {maskSource} from '../lib/symbols/providers/unreal-mask.js';
import {specifierKeys} from '../lib/symbols/cpp/util.js';
import {getProvider, detectProvider, listProviders} from '../lib/symbols/providers/index.js';
import {createCppParser} from '../lib/symbols/cpp/parser.js';
import {extractSymbols} from '../lib/symbols/cpp/extract.js';

const sample = fs.readFileSync(new URL('./fixtures/symbols/Sample.h', import.meta.url), 'utf8');
const unrealOptions = () => ({preprocess: getProvider('unreal').createPreprocess()});

test('masking preserves length, newlines and ignores comments/strings', () => {
  const {masked, tags} = maskSource(sample);
  assert.equal(masked.length, sample.length);
  assert.equal(masked.split('\n').length, sample.split('\n').length);
  assert.ok(!tags.some(t => t.args.includes('NotATag')), 'comment content is not a tag');
  const uclass = tags.find(t => t.kind === 'UCLASS');
  assert.ok(uclass.args.includes('"中文)"'), 'paren inside string literal does not end the macro');
});

test('specifier keys split on top-level commas only', () => {
  assert.deepEqual(specifierKeys('BlueprintCallable, Category="X, Y", meta=(A=1, B=2)'), ['BlueprintCallable', 'Category', 'meta']);
});

test('extracts UE reflection types, bases, members, conditions', async () => {
  const parser = await createCppParser();
  try {
    const {symbols, diagnostics} = extractSymbols(parser, sample, unrealOptions());
    const by = name => symbols.find(s => s.qname === name);
    assert.equal(by('EFoo').kind, 'enum');
    assert.deepEqual(by('AMyActor').bases.map(b => b.name), ['AActor', 'IMyInterface']);
    assert.ok(by('AMyActor').tags.some(t => t.kind === 'UCLASS' && t.keys.includes('Blueprintable')));
    assert.ok(by('UMyInterface').tags.some(t => t.kind === 'UINTERFACE'));
    const tick = by('AMyActor').members.find(m => m.name === 'Tick');
    assert.ok(tick.isOverride && tick.tags[0].kind === 'UFUNCTION');
    assert.equal(by('AMyActor').members.find(m => m.name === 'PostEditChangeProperty').condition, 'WITH_EDITOR');
    assert.equal(by('Foo::Bar::TBox').isTemplate, true);
    assert.equal(by('A::B::FNested').bases[0].qualifier, 'Global');
    assert.ok(by('FAfterBroken'), 'parser recovers after a broken declaration');
    assert.ok(diagnostics.hasError, 'broken declaration is reported, not hidden');
    assert.ok(diagnostics.errorLines.includes(40));
    const lines = sample.split('\n');
    assert.match(lines[by('AMyActor').line - 1], /class .*AMyActor/);
  } finally { parser.delete(); }
});

test('generic C++ provider parses without UE assumptions', async () => {
  const parser = await createCppParser();
  try {
    const plain = getProvider('cpp');
    assert.equal(plain.createPreprocess(), undefined);
    const {symbols} = extractSymbols(parser, 'namespace N { class Base {}; class D : public Base { virtual void f() override; }; }', {preprocess: plain.createPreprocess()});
    assert.deepEqual(symbols.map(s => s.qname), ['N::Base', 'N::D']);
    assert.equal(symbols[1].members[0].isOverride, true);
  } finally { parser.delete(); }
});

test('provider registry exposes ids and only suggests, never enables', async () => {
  assert.deepEqual(listProviders().map(p => p.id), ['unreal', 'cpp']);
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sym-detect-'));
  try {
    assert.equal(await detectProvider(dir), undefined);
    await fsp.writeFile(path.join(dir, 'Game.uproject'), '{}');
    assert.equal(await detectProvider(dir), 'unreal');
  } finally { await fsp.rm(dir, {recursive: true, force: true}); }
});

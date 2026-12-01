/**
 * 设置表单 / 配置热更新适配回归测试（自包含）。
 *
 * 覆盖四条关键链路：
 *  1. Host：Config 的 mcpServers 是 volatile 引用（.get() 取数组），apply 不抛错、三工具注册
 *  2. Host：loader 原地更新 volatile 引用并派发 loader/volatile-update 后，服务器列表热生效
 *  3. Browser：inject 含 configForms、settings.section 注册、inject face 完整
 *  4. Browser：configForms.set 返回 false（主机拒绝）/ reject（传输失败）/ true 三种分支
 *
 * 本插件 peer 要求 dsh ≥0.2.0-rc.2：0.1.5 的 schemastery(3.18.2) 没有 .volatile()，
 * 且 0.1.5 的 dsh-settings 只提供已被移除的 installSection。因此测试不依赖 profile
 * 的依赖，而是把整条 dsh 生态按需下载到 .deps/，再把 lib/ 复制进去加载（见 tests/_deps.mjs）。
 *
 * 运行：node tests/adapt-dsh-017.test.mjs
 * 换版本线：TAIHU_TEST_DSH_VERSION=0.2.0-rc.2 node tests/adapt-dsh-017.test.mjs
 */
import { readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { ROOT, DSH_VERSION, DEPS, ensureDeps, stageSource } from './_deps.mjs';

/* ── 依赖：按 TAIHU_TEST_DSH_VERSION 装配（默认 0.2.2-rc.5），见 tests/_deps.mjs ── */

console.log(`[deps] dsh ${DSH_VERSION}`);
ensureDeps();
const STAGED = stageSource();

const host = await import(pathToFileURL(join(STAGED, 'index.js')).href);
// 测试脚本自身位于 tests/，.deps/node_modules 不在其解析链上，故显式按路径加载。
const scopeDep = (name) => import(pathToFileURL(join(DEPS, 'node_modules', name, 'lib', 'index.js')).href);
const { Context: Ctx } = await scopeDep('@deepseek-ai/cordis');
const { createVolatile, updateVolatile } = await scopeDep('@deepseek-ai/cosmokit');

/* ── 测试脚手架 ── */

let failed = 0;
function check(label, ok, extra = '') {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failed += 1;
}

function makeCtx() {
  const ctx = new Ctx();
  const tools = [];
  ctx.provide('tools', { register(def) { tools.push(def); return () => {}; } });
  const tables = new Map();
  const makeTable = () => {
    const s = new Map();
    return { get: (k) => s.get(k), put: async (k, v) => { s.set(k, v); }, delete: async (k) => s.delete(k) };
  };
  ctx.provide('storageDomain', {
    async open(spec) {
      for (const n of Object.keys(spec.tables)) tables.set(n, makeTable());
      return { tables, async close() {} };
    },
  });
  const entries = new Map();
  ctx.provide('loader', {
    resolve(id) { if (!entries.has(id)) throw new Error(`no entry ${id}`); return { options: { config: entries.get(id) } }; },
    async create({ id, config }) { entries.set(id, config); return id; },
    async update(id, { config }) { entries.set(id, config); },
    async remove(id) { entries.delete(id); },
  });
  return { ctx, tools, entries };
}

const flush = () => new Promise((r) => setTimeout(r, 300));

/* ── 1. Host：volatile 配置形态 + apply ── */

console.log('\n[1] Host：volatile 配置与 apply');
{
  const parsed = host.Config({ mcpServers: [{ url: 'https://a.example/mcp', serverName: 'a_mcp' }] });
  check('mcpServers 是 volatile 引用（有 .get()）', typeof parsed.mcpServers?.get === 'function');
  check('.get() 返回数组', Array.isArray(parsed.mcpServers.get()), JSON.stringify(parsed.mcpServers.get()));
  check('空配置回落 schema 默认 []', JSON.stringify(host.Config({}).mcpServers.get()) === '[]');
  check('mode / publicBaseUrl / openBrowser 也是 volatile（面板可写）',
    typeof parsed.mode?.get === 'function' && typeof parsed.publicBaseUrl?.get === 'function'
    && typeof parsed.openBrowser?.get === 'function');
  check('mode 默认 local', host.Config({}).mode.get() === 'local', String(host.Config({}).mode.get()));
  check('mode 只接受 local / remote',
    host.Config({ mode: 'remote' }).mode.get() === 'remote' && (() => {
      try { host.Config({ mode: 'cloud' }); return false; } catch { return true; }
    })());

  const { ctx, tools } = makeCtx();
  await host.apply(ctx, parsed);
  const names = tools.map((t) => t.name).sort();
  check('三个工具注册', JSON.stringify(names) === JSON.stringify(['dsh_taihu_connect', 'dsh_taihu_disconnect', 'dsh_taihu_status']), names.join(','));
}

/* ── 2. Host：volatile 热更新后服务器列表生效 ── */

console.log('\n[2] Host：loader/volatile-update 热生效');
{
  const { ctx, tools } = makeCtx();
  const config = host.Config({ mcpServers: [{ url: 'https://a.example/mcp', serverName: 'a_mcp' }] });
  await host.apply(ctx, config);
  const status = () => tools.find((t) => t.name === 'dsh_taihu_status').execute({});

  let r = await status();
  check('初始 1 台', r.detail.servers.length === 1, r.detail.servers.map((s) => s.serverName).join(','));

  // 模拟用户在设置面板新增一台：loader 原地写 volatile 引用后派发事件
  updateVolatile(config.mcpServers, createVolatile([
    { url: 'https://a.example/mcp', serverName: 'a_mcp' },
    { url: 'https://b.example/mcp', serverName: 'b_mcp' },
  ]));
  ctx.emit('loader/volatile-update', [['mcpServers']]);
  await flush();

  r = await status();
  check('新增后台数变 2（无需重启）', r.detail.servers.length === 2, r.detail.servers.map((s) => s.serverName).join(','));

  updateVolatile(config.mcpServers, createVolatile([{ url: 'https://a.example/mcp', serverName: 'a_mcp' }]));
  ctx.emit('loader/volatile-update', [['mcpServers']]);
  await flush();

  r = await status();
  check('删除后台数回到 1', r.detail.servers.length === 1, r.detail.servers.map((s) => s.serverName).join(','));
}

/* ── 2b. Host：断开后不因配置热更新被复活 ── */

console.log('\n[2b] Host：断开语义与热更新隔离');
{
  const { ctx, tools } = makeCtx();
  const config = host.Config({ mcpServers: [{ url: 'https://a.example/mcp', serverName: 'a_mcp' }] });
  await host.apply(ctx, config);
  const disconnect = tools.find((t) => t.name === 'dsh_taihu_disconnect');
  const status = () => tools.find((t) => t.name === 'dsh_taihu_status').execute({});

  const dr = await disconnect.execute({ serverName: 'a_mcp' });
  check('断开返回成功', dr.ok === true, dr.message);

  // 一次无关的配置热更新（改 enabled 字段）不应把已断开的服务器挂回来
  updateVolatile(config.mcpServers, createVolatile([
    { url: 'https://a.example/mcp', serverName: 'a_mcp', enabled: true },
  ]));
  ctx.emit('loader/volatile-update', [['mcpServers']]);
  await flush();

  let r = await status();
  check('断开后热更新不复活（仍 1 台且未连接）',
    r.detail.servers.length === 1 && r.detail.servers[0].connected === false,
    JSON.stringify({ n: r.detail.servers.length, connected: r.detail.servers[0]?.connected }));
}

/* ── 3/4. Browser：bundle 加载 + configForms 写入分支 ── */
console.log('\n[3] Browser：bundle 与 configForms 接入');
{
  const src = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');
  const seeds = new Map([
    ['react', { useState: (i) => [i, () => {}], useEffect: () => {}, createElement: () => ({}), Fragment: Symbol('f') }],
    ['react/jsx-runtime', { jsx: () => ({}), jsxs: () => ({}) }],
    ['@deepseek-ai/dsh-client-ui-primitives', {
      StateDot: () => ({}),
      Tag: () => ({}),
      Button: () => ({}),
      Switch: () => ({}),
      Input: () => ({}),
      SegmentedControl: () => ({}),
      writeClipboard: async () => true,
    }],
    ['@deepseek-ai/dsh-client-ui-slots', { resolveSlotLabel: (l) => (typeof l === 'function' ? l() : l) }],
  ]);
  let loaded = null;
  new Function('window', src)({ __ModuleLoader__: { load(r) { loaded = r; } } });
  check('bundle 调用 __ModuleLoader__.load', !!loaded && loaded.id === '@tencent/dsh-plugin-taihu-oauth');

  const mod = loaded.factory((spec) => {
    if (seeds.has(spec)) return seeds.get(spec);
    throw new Error(`require("${spec}") missed the seed table`);
  });
  check('inject 含 configForms（不再用 settingsScope）',
    mod.inject.includes('configForms') && !mod.inject.includes('settingsScope'), mod.inject.join(','));
  check('apply 已导出', typeof mod.apply === 'function');

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { ok: true, message: 'OK', detail: { servers: [], progress: {}, connected: {} } } }),
  });

  const runWrite = async (setImpl) => {
    const scope = {
      getSnapshot: () => ({ status: 'ready', writable: true, value: {
        mode: 'remote',
        publicBaseUrl: 'https://dsh.example.com',
        mcpServers: [{ url: 'https://a.example/mcp', serverName: 'a_mcp' }],
      } }),
      set: setImpl,
      subscribe: () => () => {},
    };
    const regs = [];
    const ctx = {
      locale: { bind: () => (k) => k, register: () => () => {} },
      configForms: { get: (ns) => { if (ns !== 'taihu-oauth') throw new Error(`wrong ns ${ns}`); return scope; } },
      slots: { inject: (k, f) => regs.push({ k, f }), register: (o) => o },
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; },
    };
    mod.apply(ctx);
    const section = regs.find((r) => r.k === 'settings.section');
    const entry = section?.f();
    check('settings.section 已注册且形状正确',
      entry?.name === 'settings.section' && entry?.id === 'taihu-oauth', `${entry?.id}@${entry?.order}`);
    const face = entry.inject();
    check('inject face 含 hooks.taihu + 全部 action',
      typeof face.hooks?.taihu?.getSnapshot === 'function'
      && ['connect', 'disconnect', 'refresh', 'add', 'update', 'remove', 'setMode', 'setPublicBaseUrl']
        .every((n) => typeof face[n] === 'function'));
    check('snapshot 暴露 mode / publicBaseUrl（remote 面板输入）',
      face.hooks.taihu.getSnapshot().mode === 'remote'
      && face.hooks.taihu.getSnapshot().publicBaseUrl === 'https://dsh.example.com');
    await face.add('https://b.example/mcp', 'b_mcp', true);
    return face.hooks.taihu.getSnapshot().lastError;
  };

  console.log('\n[4] Browser：set 三种返回分支');
  const rejected = await runWrite(async () => false);
  check('主机拒绝 false → 提示被拒绝', typeof rejected === 'string' && rejected.includes('拒绝'), rejected);

  const transport = await runWrite(async () => { throw new Error('network down'); });
  check('传输失败 reject → 提示保存失败', typeof transport === 'string' && transport.includes('保存服务器列表失败'), transport);

  const accepted = await runWrite(async () => true);
  check('接受 true → 无错误', accepted === null, String(accepted));

  // 切模式只写 mode：公网入口地址不能替用户猜（每个部署的入口都不一样，猜错会静默注册错回调）
  {
    const calls = [];
    const scope = {
      getSnapshot: () => ({ status: 'ready', writable: true, value: { mode: 'local', publicBaseUrl: '', mcpServers: [] } }),
      set: async (key, value) => { calls.push([key, value]); return true; },
      subscribe: () => () => {},
    };
    const regs = [];
    const ctx = {
      locale: { bind: () => (k) => k, register: () => () => {} },
      configForms: { get: () => scope },
      slots: { inject: (k, f) => regs.push({ k, f }), register: (o) => o },
      effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; },
    };
    mod.apply(ctx);
    const face = regs.find((r) => r.k === 'settings.section').f().inject();
    // 即使浏览器环境里有 window（当前页面来源），也不该被写进配置
    globalThis.window = { location: { origin: 'https://whoever.example' }, open: () => {}, confirm: () => true };
    await face.setMode('remote');
    delete globalThis.window;
    check('切到远程只写 mode，不预填公网入口地址',
      calls.length === 1 && calls[0][0] === 'mode' && calls[0][1] === 'remote',
      JSON.stringify(calls));
  }
}

/* ── 5. Browser：设置面板渲染烟测（含 remote 模式的授权链接卡片） ── */

console.log('\n[5] Browser：设置面板渲染烟测');
{
  const src = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf8');
  // 这个 mock 会真的把函数组件递归调用一遍，因此能抓到「用了宿主没导出的组件/属性」这类错
  const Stub = (props) => ({ stub: props });
  const render = (type, props) => (typeof type === 'function' ? type(props || {}) : { type, props });
  const seeds = new Map([
    ['react', { useState: (init) => [init, () => {}], useEffect: () => {}, createElement: render, Fragment: Symbol('f') }],
    ['react/jsx-runtime', { jsx: render, jsxs: render }],
    ['@deepseek-ai/dsh-client-ui-primitives', {
      StateDot: Stub, Tag: Stub, Button: Stub, Switch: Stub, Input: Stub,
      SegmentedControl: Stub, writeClipboard: async () => true,
    }],
    ['@deepseek-ai/dsh-client-ui-slots', { resolveSlotLabel: (l) => (typeof l === 'function' ? l() : l) }],
  ]);

  let loaded = null;
  new Function('window', src)({ __ModuleLoader__: { load(r) { loaded = r; } } });
  const mod = loaded.factory((spec) => {
    if (seeds.has(spec)) return seeds.get(spec);
    throw new Error(`require("${spec}") missed the seed table`);
  });

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { ok: true, message: 'OK', detail: { servers: [], progress: {}, connected: {} } } }),
  });

  const captured = {};
  const ctx = {
    locale: { bind: () => (k) => k, register: () => () => {} },
    configForms: {
      get: () => ({
        getSnapshot: () => ({ status: 'ready', writable: true, value: { mode: 'remote', publicBaseUrl: 'https://dsh.example.com', mcpServers: [] } }),
        set: async () => true,
        subscribe: () => () => {},
      }),
    },
    slots: {
      inject: (key, factory) => { captured[key] = factory; },
      register: (opts, component) => { captured.section = component; return opts; },
    },
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {}; },
  };
  mod.apply(ctx);
  // slots.inject 是惰性的：宿主打开设置页时才求值，这里手动触发一次
  check('settings.section 注入工厂已登记', typeof captured['settings.section'] === 'function');
  captured['settings.section']?.();
  check('slot 注册带出了 section 组件（可直接渲染）', typeof captured.section === 'function');

  const panelState = {
    available: true,
    writable: true,
    mode: 'remote',
    publicBaseUrl: 'https://dsh.example.com',
    lastError: null,
    servers: [{
      id: 'abcdef123456', hostId: 'abcdef123456', url: 'https://a.example/mcp', serverName: 'a_mcp',
      enabled: true, connected: false, needsReauth: false, expiresAt: null,
      phase: 'authorizing', phaseLabel: '', message: '', error: null, busy: false,
      authorizeUrl: 'https://as.example/authorize?client_id=c&state=s',
    }],
  };
  const noop = () => {};
  let thrown = null;
  try {
    captured.section({
      useTaihu: (select) => select(panelState),
      t: (key) => key,
      refresh: noop, connect: noop, disconnect: noop, add: noop,
      update: noop, remove: noop, setMode: noop, setPublicBaseUrl: noop,
    });
  } catch (error) { thrown = error; }
  check('远程模式面板渲染不抛错（模式选择 + 公网地址 + 授权链接卡片）', thrown === null, thrown ? thrown.message : '');

  // local 模式下不应该渲染 remote 专属块
  panelState.mode = 'local';
  panelState.servers[0].authorizeUrl = null;
  let thrownLocal = null;
  try {
    captured.section({
      useTaihu: (select) => select(panelState),
      t: (key) => key,
      refresh: noop, connect: noop, disconnect: noop, add: noop,
      update: noop, remove: noop, setMode: noop, setPublicBaseUrl: noop,
    });
  } catch (error) { thrownLocal = error; }
  check('本机模式面板渲染不抛错', thrownLocal === null, thrownLocal ? thrownLocal.message : '');
}

/* ── 汇总 ── */

console.log(failed === 0 ? '\nALL 0.2.0 ADAPTATION TESTS PASSED' : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);

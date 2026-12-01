/**
 * remote（公网回调）模式回归测试（自包含，离线）。
 *
 * 覆盖「授权浏览器与 dsh 不同机」这条新增链路：
 *  1. 配置校验：remote 但没填公网入口地址 → 明确报错，且发生在真正发起授权之前
 *  2. connect 立即返回：拿回授权链接 + detail.pending，宿主不打开浏览器、不阻塞
 *  3. DCR 上报的是公网 redirect_uri（<publicBaseUrl>/taihu-oauth/callback），不是 127.0.0.1 随机端口
 *  4. 进度接口在 authorizing 阶段带 authorizeUrl（面板据此渲染「授权链接 + 复制/打开」）
 *  5. 公网回调路由：未知 state → 400 且无副作用；正确 state → 200 并后台完成换 token + 挂载
 *  6. 设置面板热切换 local → remote 即时生效（volatile 原地写值，无需重启）
 *  7. 断开取消等待中的授权，且不会在进度里留下 error
 *
 * 太湖侧用本地假服务器代替（401 resource_metadata → AS 元数据 → DCR → token），
 * 因此不依赖网络与真实太湖。运行：node tests/remote-mode.test.mjs
 */
import { readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { ROOT, DSH_VERSION, DEPS, ensureDeps, stageSource } from './_deps.mjs';

/* ── 依赖：与 adapt 测试共用 .deps/，版本线由 TAIHU_TEST_DSH_VERSION 决定 ── */

console.log(`[deps] dsh ${DSH_VERSION}`);
ensureDeps();
const STAGED = stageSource();

const host = await import(pathToFileURL(join(STAGED, 'index.js')).href);
const scopeDep = (name) => import(pathToFileURL(join(DEPS, 'node_modules', name, 'lib', 'index.js')).href);
const { Context: Ctx } = await scopeDep('@deepseek-ai/cordis');
const { createVolatile, updateVolatile } = await scopeDep('@deepseek-ai/cosmokit');

/* ── 断言与脚手架 ── */

let failed = 0;
function check(label, ok, extra = '') {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failed += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(predicate, { timeout = 3000, step = 25 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(step);
  }
  return null;
}

/** 假太湖：MCP 网关 + 受保护资源元数据 + 授权服务器（元数据 / DCR / token）。 */
async function startFakeTaihu() {
  const captured = { register: [], token: [], probes: 0 };
  const server = createServer((req, res) => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const url = new URL(req.url ?? '/', base);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    const readBody = () => new Promise((r) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => r(Buffer.concat(chunks).toString('utf8')));
    });

    if (url.pathname === '/mcp') {
      captured.probes += 1;
      send(401, { error: 'unauthorized' }, {
        'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
      });
      return;
    }
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      send(200, { resource: `${base}/mcp`, authorization_servers: [`${base}/issuer`] });
      return;
    }
    if (url.pathname === '/issuer/.well-known/oauth-authorization-server') {
      send(200, {
        issuer: `${base}/issuer`,
        authorization_endpoint: `${base}/issuer/authorize`,
        token_endpoint: `${base}/issuer/token`,
        registration_endpoint: `${base}/issuer/register`,
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      });
      return;
    }
    if (url.pathname === '/issuer/register' && req.method === 'POST') {
      readBody().then((body) => {
        captured.register.push(JSON.parse(body));
        send(201, { client_id: 'test-client', token_endpoint_auth_method: 'none' });
      });
      return;
    }
    if (url.pathname === '/issuer/token' && req.method === 'POST') {
      readBody().then((body) => {
        captured.token.push(Object.fromEntries(new URLSearchParams(body)));
        send(200, { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 });
      });
      return;
    }
    send(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    captured,
    gatewayUrl: `http://127.0.0.1:${server.address().port}/mcp`,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** 最小 cordis ctx：tools / storageDomain / loader / webServer / 信任来源（见 trust 参数）。 */
function makeCtx({ trust = { webRuntime: [] }, bindHost = '127.0.0.1' } = {}) {
  const ctx = new Ctx();
  const tools = [];
  ctx.provide('tools', { register(def) { tools.push(def); return () => {}; } });
  const tables = new Map();
  ctx.provide('storageDomain', {
    async open(spec) {
      for (const name of Object.keys(spec.tables)) {
        const store = new Map();
        tables.set(name, {
          _store: store, // 仅测试用：直接查看落盘内容
          get: (k) => store.get(k),
          put: async (k, v) => { store.set(k, v); },
          delete: async (k) => store.delete(k),
        });
      }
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
  const routes = [];
  ctx.provide('webServer', { host: bindHost, register(route) { routes.push(route); return () => {}; } });
  // 信任名单的三个出处分别供给，用来验证跨版本的取值优先级。
  for (const [service, hosts] of Object.entries(trust)) {
    if (hosts === undefined) continue;
    ctx.provide(service, { trustedHosts: hosts });
  }
  return { ctx, tools, entries, routes, tables };
}

/** 以假 req/res 调一条已注册路由（与真实 HTTP 语义等价的子集）。 */
function callRoute(routes, path, { method = 'POST', payload, host = '127.0.0.1' } = {}) {
  return new Promise((resolveCall) => {
    const pathname = path.split('?')[0];
    const route = routes.find((r) => (r.kind === 'exact' ? r.path === pathname : pathname.startsWith(`${r.path}/`)));
    if (route === undefined) { resolveCall({ status: 0, body: `no route for ${path}` }); return; }
    const body = payload === undefined ? '' : JSON.stringify(payload);
    const req = {
      method,
      url: path,
      headers: { host, 'content-length': String(Buffer.byteLength(body)) },
      on(event, cb) {
        if (event === 'data') this._data = cb;
        else if (event === 'end') {
          setImmediate(() => { if (body !== '') this._data?.(Buffer.from(body)); cb(); });
        }
        return this;
      },
    };
    const chunks = [];
    const res = {
      status: 0,
      headers: {},
      writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
      end(chunk) {
        if (chunk !== undefined) chunks.push(String(chunk));
        resolveCall({ status: this.status, headers: this.headers, body: chunks.join('') });
      },
    };
    route.handler(req, res);
  });
}

const CALLBACK_PATH = '/taihu-oauth/callback';
const API_PATH = '/taihu-oauth/api';
const api = (routes, method, args) => callRoute(routes, `${API_PATH}/${method}`, { payload: { args: args ?? {} } });
const stateOf = (authorizeUrl) => new URL(authorizeUrl).searchParams.get('state');

/* ── 1. 配置校验：remote 但缺公网入口地址 ── */

console.log('\n[1] remote 模式：公网入口地址缺失要在发起授权前拦住');
{
  const fake = await startFakeTaihu();
  const { ctx, tools } = makeCtx();
  const config = host.Config({ mode: 'remote', mcpServers: [{ url: fake.gatewayUrl, serverName: 'a_mcp' }] });
  await host.apply(ctx, config);

  const connect = tools.find((t) => t.name === 'dsh_taihu_connect');
  const r = await connect.execute({ serverName: 'a_mcp' });
  check('连接失败并提示公网入口地址', r.ok === false && /公网入口地址/.test(r.message), r.message);
  check('校验先于发现与注册（一次请求都没发出去）',
    fake.captured.probes === 0 && fake.captured.register.length === 0,
    `probes=${fake.captured.probes}, register=${fake.captured.register.length}`);
  await fake.close();
}

/* ── 2~5. 完整 remote 链路 ── */

console.log('\n[2] remote 模式：connect 立即返回授权链接 + 公网 redirect_uri + 回调完成');
{
  const fake = await startFakeTaihu();
  const publicBase = 'http://127.0.0.1:9999';
  const expectedRedirect = `${publicBase}${CALLBACK_PATH}`;
  const { ctx, tools, entries, routes, tables } = makeCtx();
  const config = host.Config({
    mode: 'remote',
    publicBaseUrl: publicBase,
    mcpServers: [{ url: fake.gatewayUrl, serverName: 'a_mcp' }],
  });
  await host.apply(ctx, config);

  check('回调路由已注册（exact）',
    routes.some((r) => r.kind === 'exact' && r.path === CALLBACK_PATH),
    routes.map((r) => `${r.kind}:${r.path}`).join(','));

  // 面板走的就是这条 API：POST /taihu-oauth/api/connect
  const started = Date.now();
  const res = await api(routes, 'connect', { serverName: 'a_mcp' });
  const elapsed = Date.now() - started;
  const result = res.body ? JSON.parse(res.body).result : null;
  check('connect 立即返回（不阻塞等浏览器）', res.status === 200 && elapsed < 2000, `${elapsed}ms`);
  check('返回 pending + 授权链接', result?.detail?.pending === true && typeof result?.detail?.authorizeUrl === 'string',
    JSON.stringify(result?.detail ?? null));
  check('DCR 上报公网 redirect_uri',
    fake.captured.register[0]?.redirect_uris?.[0] === expectedRedirect,
    fake.captured.register[0]?.redirect_uris?.join(','));
  check('授权链接的 redirect_uri 与 DCR 一致',
    new URL(result.detail.authorizeUrl).searchParams.get('redirect_uri') === expectedRedirect,
    new URL(result.detail.authorizeUrl).searchParams.get('redirect_uri'));

  // 进度接口带 authorizeUrl（面板据此渲染链接卡片）
  const prog = JSON.parse((await api(routes, 'progress')).body).result.detail.progress;
  const progEntry = Object.values(prog)[0];
  check('进度 authorizing 阶段带 authorizeUrl',
    progEntry?.phase === 'authorizing' && progEntry?.authorizeUrl === result.detail.authorizeUrl,
    JSON.stringify({ phase: progEntry?.phase, hasUrl: !!progEntry?.authorizeUrl }));

  // 未连接的 status 也应带上链接（模型可直接转给使用者）
  const statusPending = await tools.find((t) => t.name === 'dsh_taihu_status').execute({ serverName: 'a_mcp' });
  check('status 展示等待授权 + 链接',
    statusPending.detail.authorizeUrl === result.detail.authorizeUrl
    && /等待浏览器完成太湖认证/.test(statusPending.message),
    statusPending.message.replace(/\n/g, ' | '));

  // 4) 未知 state：400 且不换 token
  const bogus = await callRoute(routes, `${CALLBACK_PATH}?code=x&state=not-a-real-state`, { method: 'GET' });
  check('未知 state → 400', bogus.status === 400, String(bogus.status));
  check('未知 state 不会触发 token 交换', fake.captured.token.length === 0, `token=${fake.captured.token.length}`);

  // 5) 正确 state：回调 → 后台换 token → 挂载
  const state = stateOf(result.detail.authorizeUrl);
  const ok = await callRoute(routes, `${CALLBACK_PATH}?code=code-1&state=${encodeURIComponent(state)}`, { method: 'GET' });
  check('回调 → 200 成功页', ok.status === 200 && /授权成功/.test(ok.body), String(ok.status));

  const mounted = await waitFor(async () => entries.size > 0);
  check('后台完成挂载 MCP 条目', mounted === true, `entries=${entries.size}`);
  const entry = [...entries.values()][0];
  check('条目注入 Bearer token', entry?.headers?.Authorization === 'Bearer at-1', JSON.stringify(entry?.headers ?? null));
  check('token 交换用了回调的 code + redirect_uri',
    fake.captured.token[0]?.code === 'code-1' && fake.captured.token[0]?.redirect_uri === expectedRedirect
    && typeof fake.captured.token[0]?.code_verifier === 'string',
    JSON.stringify(fake.captured.token[0] ?? null));
  const storedGrants = [...tables.get('grants')._store.values()];
  const storedConnections = [...tables.get('connections')._store.values()];
  check('grant / connection 已持久化（storage domain）',
    storedGrants.length === 1 && storedGrants[0].accessToken === 'at-1' && storedGrants[0].refreshToken === 'rt-1'
    && storedConnections.length === 1 && storedConnections[0].status === 'connected',
    JSON.stringify({ grants: storedGrants.length, connections: storedConnections.length }));

  const statusDone = await tools.find((t) => t.name === 'dsh_taihu_status').execute({ serverName: 'a_mcp' });
  check('status 变为已连接且不再带链接',
    statusDone.detail.connected === true && statusDone.detail.authorizeUrl === null,
    statusDone.message.replace(/\n/g, ' | '));

  // 重复回调：state 一次性
  const replay = await callRoute(routes, `${CALLBACK_PATH}?code=code-1&state=${encodeURIComponent(state)}`, { method: 'GET' });
  check('同一 state 二次回调 → 400', replay.status === 400, String(replay.status));

  await fake.close();
}

/* ── 6. 面板热切换 local → remote ── */

console.log('\n[6] 面板热切换：local → remote 即时生效（volatile 原地写值）');
{
  const fake = await startFakeTaihu();
  const { ctx, tools, routes } = makeCtx();
  const config = host.Config({ mcpServers: [{ url: fake.gatewayUrl, serverName: 'a_mcp' }] });
  check('默认模式是 local', config.mode.get() === 'local', String(config.mode.get()));
  await host.apply(ctx, config);

  updateVolatile(config.mode, createVolatile('remote'));
  updateVolatile(config.publicBaseUrl, createVolatile('http://127.0.0.1:9999'));
  ctx.emit('loader/volatile-update', [['mode', 'publicBaseUrl']]);
  await sleep(50);

  const res = await api(routes, 'connect', { serverName: 'a_mcp' });
  const result = JSON.parse(res.body).result;
  check('切换后按 remote 处理（返回授权链接而非阻塞）',
    result?.detail?.pending === true && /taihu-oauth\/callback/.test(new URL(result.detail.authorizeUrl).searchParams.get('redirect_uri')),
    JSON.stringify(result?.detail ?? null));
  await fake.close();
}

/* ── 7. 断开取消等待中的授权 ── */

console.log('\n[7] 断开：取消等待中的远程授权且不写错误进度');
{
  const fake = await startFakeTaihu();
  const { ctx, tools, routes } = makeCtx();
  const config = host.Config({
    mode: 'remote',
    publicBaseUrl: 'http://127.0.0.1:9999',
    mcpServers: [{ url: fake.gatewayUrl, serverName: 'a_mcp' }],
  });
  await host.apply(ctx, config);

  const result = JSON.parse((await api(routes, 'connect', { serverName: 'a_mcp' })).body).result;
  const state = stateOf(result.detail.authorizeUrl);

  const dr = await tools.find((t) => t.name === 'dsh_taihu_disconnect').execute({ serverName: 'a_mcp' });
  check('断开成功', dr.ok === true, dr.message);

  const status = await tools.find((t) => t.name === 'dsh_taihu_status').execute({ serverName: 'a_mcp' });
  check('等待链接已从 status 移除', status.detail.authorizeUrl === null, JSON.stringify(status.detail));

  const prog = JSON.parse((await api(routes, 'progress')).body).result.detail.progress;
  const entry = Object.values(prog)[0];
  check('进度不是 error（取消是静默的）', entry?.phase !== 'error', JSON.stringify(entry ?? null));

  // 取消之后再点旧链接也不该把服务器连回来
  const late = await callRoute(routes, `${CALLBACK_PATH}?code=code-late&state=${encodeURIComponent(state)}`, { method: 'GET' });
  check('已取消的 state 回调 → 400', late.status === 400, String(late.status));
  check('未发生 token 交换', fake.captured.token.length === 0, `token=${fake.captured.token.length}`);

  await fake.close();
}

/* ── 8. /api 信任围栏：信任名单跨版本取值 ──
   dsh 0.2.1 起 web-app 不再提供 webRuntime（trustedHosts 改由 connection 持有），
   只读 webRuntime 会让围栏恒拿空名单 → 公网域名访问面板被 403。
   这里直接打 status 接口，验证三条取值链路与监听地址放行。 */
console.log('\n[8] /api 信任围栏：信任名单来源与监听地址');
{
  // 注意：这里的 hostHeader 不能叫 host，否则会遮蔽模块级的 host（插件模块命名空间）。
  const call = async (trust, { hostHeader, bindHost } = {}) => {
    const { ctx, routes } = makeCtx({ trust, bindHost });
    await host.apply(ctx, host.Config({ mcpServers: [] }));
    return (await callRoute(routes, `${API_PATH}/status`, { payload: { args: {} }, host: hostHeader })).status;
  };

  // ① connection（0.2.1 起的出处）
  check('connection.trustedHosts 里的域名放行',
    await call({ connection: ['dsh.example.com'] }, { hostHeader: 'dsh.example.com' }) === 200);
  check('不在任何名单里的域名被挡',
    await call({ connection: ['dsh.example.com'] }, { hostHeader: 'evil.example.com' }) === 403);

  // ② webRuntime（≤0.2.0 的出处，仍需兼容）
  check('webRuntime.trustedHosts 里的域名放行',
    await call({ webRuntime: ['dsh.example.com'] }, { hostHeader: 'dsh.example.com' }) === 200);

  // ③ webStartup（--trusted-host 原值，始终存在）
  check('webStartup.trustedHosts 里的域名放行',
    await call({ webStartup: ['dsh.example.com'] }, { hostHeader: 'dsh.example.com' }) === 200);

  // ④ 监听地址本身：用 IP 直连面板时不该被自己的围栏挡住
  check('Host 等于 webServer 绑定地址时放行',
    await call({}, { hostHeader: '10.1.2.3', bindHost: '10.1.2.3' }) === 200);
  check('绑定地址不匹配的 IP 仍被挡',
    await call({}, { hostHeader: '10.9.9.9', bindHost: '10.1.2.3' }) === 403);

  // ⑤ 回环始终放行（原有语义不能回退）
  check('回环 Host 始终放行', await call({}, { hostHeader: '127.0.0.1' }) === 200);
}

console.log(failed === 0 ? '\nALL REMOTE-MODE TESTS PASSED' : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);

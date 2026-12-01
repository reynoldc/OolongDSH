/**
 * @tencent/dsh-plugin-taihu-oauth — 太湖统一认证多 MCP 服务器连接插件。
 *
 * 一个插件实例支持配置 N 个太湖认证保护的 MCP streamable-http 端点：
 *  - 每个端点独立的 OAuth 授权（独立的 PKCE + DCR + token + refresh）
 *  - 浏览器授权通过依次走完每个服务器（用户逐个完成太湖认证）
 *  - 所有 token 与元数据存于 DSH storage domain（zod 表），重启恢复
 *  - 设置面板（GUI）支持 mcpServers[] 编辑、连/断、加/减服务器
 */
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import { createHash } from 'node:crypto';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import {
  discoverProtectedResource,
  discoverServerMetadata,
  registerClient,
  pkcePair,
  generateState,
  buildAuthorizeUrl,
  exchangeCode,
  refreshAccessToken,
  tokenExpiry,
} from './oauth.js';
import { startCallbackServer } from './callback-server.js';

const MCP_CLIENT_MODULE = '@deepseek-ai/dsh-mcp-client';
const DEFAULT_REFRESH_SKEW_MS = 60_000;
const LEGACY_ACCOUNT = 'default';
const API_ROUTE_PREFIX = '/taihu-oauth/api';
/**
 * remote 模式的公网回调路由。路径固定（不随配置变化），随插件固定在 webServer 上注册一条 exact 路由：
 * 太湖授权页把浏览器 302 回 <publicBaseUrl> + 本路径，宿主据此把 code 交回等待中的授权流程。
 * 本地模式不用这条路由（走 127.0.0.1 随机端口的 callback-server）。
 */
const CALLBACK_ROUTE_PATH = '/taihu-oauth/callback';

/* ───────────────────────── 设置 schema ────────────────────────── */

/**
 * 设置 schema（schemastery）。
 *
 * 注意：settings 服务的 register/resolve 用「可调用 schema」（schema(value) 即校验），
 * 所以这里必须用 schemastery；storage domain 的表 schema 才用 zod（需 .parse()）。
 */
export const Config = z.object({
  // volatile：只有标了 volatile 的字段才进设置面板表单（dsh ≥0.1.7 的 SettingsForms 投影规则）。
  // loader 热更新时会对该引用原地写值，引用本身稳定，故 apply 内可长期持有。
  /**
   * 授权模式（设置面板可改）：
   *  - local ：dsh 与浏览器同机——宿主自己开浏览器，回调走 127.0.0.1 随机端口；
   *  - remote：浏览器在别的设备上（公网域名 / 手机）——回调走 <publicBaseUrl> + /taihu-oauth/callback，
   *            宿主不开浏览器，授权链接交给面板（或工具返回值）由使用者打开。
   */
  mode: z.union([z.const('local'), z.const('remote')]).default('local').volatile(),
  /** remote 模式的公网入口基址（如 https://dsh.example.com），只有 remote 用得到。 */
  publicBaseUrl: z.string().default('').volatile(),
  /**
   * 「手动令牌」服务器共用的默认令牌（太湖个人访问令牌 PAT，https://tai.it.woa.com/user/pat）。
   * 每台服务器可在自己的 token 字段里覆盖；两处都为空时该服务器无法连接。
   * 注意：与 OAuth 得到的 token 不同，PAT 由用户手工粘贴，插件无法刷新它，过期需重新填。
   */
  patToken: z.string().default('').volatile(),
  mcpServers: z.array(z.object({
    url: z.string().required(),
    serverName: z.string().pattern(/^[A-Za-z0-9_-]{1,32}$/).required(),
    enabled: z.boolean().default(true),
    /** taihu：走太湖 OAuth 授权（默认）；pat：直接用手动令牌挂载，完全不进 OAuth 流程。 */
    authMode: z.union([z.const('taihu'), z.const('pat')]).default('taihu'),
    /** 该服务器专用的手动令牌；留空则回落到全局 patToken。 */
    token: z.string().default(''),
  })).default([]).volatile(),
  scope: z.string().default('openid profile offline offline_access'),
  clientName: z.string().default('@tencent/dsh-plugin-taihu-oauth'),
  /** local 模式是否调用宿主默认浏览器；remote 模式恒为「由使用者打开链接」，本项不生效。 */
  openBrowser: z.boolean().default(true).volatile(),
  callbackTimeoutMs: z.number().default(300_000),
  requestTimeoutMs: z.number().default(15_000),
  refreshSkewMs: z.number().default(60_000),
  persist: z.boolean().default(true),
});

/** settings 命名空间（= profile 条目 id，GUI 配置走这条路径） */
export const SETTINGS_NAMESPACE = 'taihu-oauth';

/**
 * 读一个配置字段。
 * dsh ≥0.1.7 的 volatile 字段是稳定引用（loader 热更新时原地写值），需 .get() 取值；
 * 非 volatile 场景（schema 默认值、单测直接传值）本身就是值，两种都兼容。
 */
function readField(config, key, fallback) {
  const raw = config?.[key];
  const value = raw && typeof raw.get === 'function' ? raw.get() : raw;
  return value === undefined || value === null ? fallback : value;
}

/** 读出当前 mcpServers。 */
function readServers(config) {
  const list = readField(config, 'mcpServers', []);
  return Array.isArray(list) ? list : [];
}

/** 是否远程授权模式（授权浏览器与 dsh 不同机）。 */
function isRemoteMode(config) {
  return readField(config, 'mode', 'local') === 'remote';
}

/* ─────────────────── 手动令牌（PAT）模式 ─────────────────── */

/**
 * 该服务器是否走「手动令牌」模式。
 * PAT 模式下插件**不做**任何 OAuth：直接拿用户填的令牌当 Bearer 挂载 mcp-client 条目。
 * 适用于网关支持静态 Authorization 的场景（如公司内网 iwiki/tapd/km 的 *.mcp.woa.com）。
 */
function isPatServer(server) {
  return (server?.authMode ?? 'taihu') === 'pat';
}

/** 取该服务器要用的令牌：卡片 token 优先，留空回落到全局 patToken；统一去掉误粘的 Bearer 前缀。 */
function serverToken(server, config) {
  const own = String(server?.token ?? '').trim();
  const fallback = String(readField(config, 'patToken', '') ?? '').trim();
  const raw = own !== '' ? own : fallback;
  if (raw === '') return '';
  return raw.replace(/^Bearer\s+/i, '').trim();
}

/**
 * PAT 记录：复用 grants 表的形状，让状态/挂载/断开三处逻辑与 OAuth 完全共用，
 * 不必为 PAT 单开一条存储链路。特征：issuer = 'pat'、accessToken 即用户令牌、
 * accessTokenExpiresAt = 0（表示未知/不刷新，scheduleRefresh 会因此直接跳过）。
 */
function patRecord(id, server, token) {
  return {
    key: id,
    url: server.url,
    serverName: server.serverName,
    issuer: 'pat',
    clientId: 'pat',
    clientSecretExpiresAt: 0,
    tokenEndpointAuthMethod: 'none',
    clientName: 'pat',
    scope: '',
    accessToken: token,
    accessTokenExpiresAt: 0,
    entryResource: server.url,
  };
}

/**
 * remote 模式：由 publicBaseUrl 推导本次 DCR 要注册的 redirect_uri。
 * 必须是 https（公网回调；太湖授权服务器不接受 http 的非回环回调），
 * 回环地址除外——单测/内网自回路场景允许 http://127.0.0.1:port/...。
 */
function resolveRemoteRedirectUri(config) {
  const base = String(readField(config, 'publicBaseUrl', '') ?? '').trim();
  if (base === '') {
    throw new Error('remote 模式需要先配置「公网入口地址」（设置面板 ⚙️ → 太湖认证，形如 https://dsh.example.com）');
  }
  let url;
  try { url = new URL(base); } catch { throw new Error(`公网入口地址无法解析：${base}`); }
  if (url.protocol !== 'https:' && !isLoopbackHostname(url.hostname)) {
    throw new Error(`公网回调必须是 https（当前 ${url.protocol}//${url.host}）—— 太湖授权服务器拒绝非安全回调`);
  }
  return new URL(CALLBACK_ROUTE_PATH, url.origin).href;
}

/* ─────────────────── remote 回调（公网 redirect_uri） ─────────────────── */

/** 回调结果页：自包含 HTML，无外部资源、无脚本。 */
function callbackPage(ok, title, detail) {
  return '<!doctype html><html><head><meta charset="utf-8"><title>太湖认证</title></head>'
    + '<body style="font-family:system-ui;text-align:center;padding-top:80px">'
    + `<h2>${ok ? '✅ ' : '⚠️ '}${title}</h2><p>${detail}</p>`
    + '</body></html>';
}

/**
 * remote 模式的公网回调处理器。
 *
 * 刻意**不套** API 那套信任围栏（isTrustedApiRequest）：这条回调是太湖授权页发起的
 * 顶层导航，`Sec-Fetch-Site: cross-site` 且可能不带 Origin，套围栏必然 403。
 * 安全性由 OAuth 自身保证：一次性随机 state（校验必须命中等待表）+ PKCE verifier（只在宿主内存）
 * 才能换到 token；本路由既不返回任何凭据，也不在 state 不匹配时产生任何副作用。
 *
 * @param pending - state → { id, settle, timer } 的等待表（remotePending）
 */
function createCallbackHandler({ pending, logger }) {
  return (req, res) => {
    const respond = (status, html) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      respond(405, callbackPage(false, '方法不允许', '请从太湖授权页正常回调。'));
      return;
    }
    const url = new URL(req.url ?? '/', 'http://dsh.internal');
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    const description = url.searchParams.get('error_description');

    const entry = state ? pending.get(state) : undefined;
    if (entry === undefined) {
      logger.warn('taihu-oauth callback: 未知或已过期的 state（重复回调？超过 callbackTimeoutMs？）');
      respond(400, callbackPage(false, '授权会话已失效', '请回到 DeepSeek Harness 重新点击「连接」。'));
      return;
    }
    clearTimeout(entry.timer);
    pending.delete(state); // state 一次性：无论成功失败都不再接受第二次

    if (error) {
      entry.settle.reject(new Error(`授权被拒绝：${error}${description ? `（${description}）` : ''}`));
      respond(400, callbackPage(false, '授权未完成', `太湖认证返回错误：${error}`));
      return;
    }
    if (!code) {
      entry.settle.reject(new Error('回调缺少 code 参数'));
      respond(400, callbackPage(false, '授权未完成', '回调缺少 code 参数。'));
      return;
    }
    entry.settle.resolve({ code, state });
    respond(200, callbackPage(true, '授权成功', '太湖认证已完成，可以关闭此页面并返回 DeepSeek Harness。'));
  };
}

/* ───────────────────────── Storage ─────────────────────────────── */

/**
 * 单台 MCP 服务器的稳定 id（hex short hash of url|serverName）。
 * 同一对 url/serverName 永远得到同一 id，存储 / loader / API 全部以它为 key。
 */
function serverId(url, serverName) {
  return createHash('sha1').update(`${url}|${serverName}`).digest('hex').slice(0, 12);
}

/** legacy → multi-server 迁移：旧单服务器 ('default') 数据升级为 mcpServers[0]。 */
const MIGRATION_FLAG = 'migrated.v3';

function defineTaihuDomain() {
  return defineDomain({
    name: 'taihu_oauth',
    // 保持 version 1：storage-json 拒绝版本不匹配，已有存量文件是 v1。
    // 新增 meta 表与可选字段向下兼容；旧记录由 runMigration 在 open 后升级。
    version: 1,
    tables: {
      connections: domainTable(zod.object({
        key: zod.string(),
        url: zod.string(),
        serverName: zod.string(),
        status: zod.string(),
        updatedAt: zod.number(),
      })),
      grants: domainTable(zod.object({
        key: zod.string(),
        url: zod.string().optional(), // 旧版本无此字段；迁移时从 connections 补全
        serverName: zod.string().optional(),
        issuer: zod.string(),
        clientId: zod.string(),
        clientSecret: zod.string().optional(),
        clientSecretExpiresAt: zod.number(),
        tokenEndpointAuthMethod: zod.string(),
        clientName: zod.string(),
        scope: zod.string(),
        accessToken: zod.string(),
        refreshToken: zod.string().optional(),
        accessTokenExpiresAt: zod.number(),
        entryResource: zod.string(),
      })),
      meta: domainTable(zod.object({
        key: zod.string(),
        migrated: zod.boolean().optional(),
      })),
    },
  });
}

/**
 * 一次性迁移：把旧的 single-server ('default') 数据搬为 mcpServers[0]。
 * - storage：connections/grants 的 'default' 键 → serverId 键
 * - settings user 层：若 mcpServers 为空，把旧服务器写进去（GUI 可见）
 */
async function runMigration(tables, liveConfig, persistServers, logger) {
  const flag = tables.get('meta').get(MIGRATION_FLAG);
  if (flag?.migrated) return;
  const conn = tables.get('connections').get(LEGACY_ACCOUNT);
  const grant = tables.get('grants').get(LEGACY_ACCOUNT);
  if (!conn && !grant) {
    // 没有旧数据：标记已迁移（避免反复检查），但不动 mcpServers
    await tables.get('meta').put(MIGRATION_FLAG, { key: MIGRATION_FLAG, migrated: true });
    return;
  }
  if (!conn || !grant) {
    logger.warn('taihu: partial legacy storage found — skipping migration');
    await tables.get('meta').put(MIGRATION_FLAG, { key: MIGRATION_FLAG, migrated: true });
    return;
  }
  const id = serverId(conn.url, conn.serverName);
  await tables.get('connections').put(id, { ...conn, key: id });
  await tables.get('grants').put(id, { ...grant, key: id, url: conn.url, serverName: conn.serverName });
  await tables.get('connections').delete(LEGACY_ACCOUNT);
  await tables.get('grants').delete(LEGACY_ACCOUNT);
  await tables.get('meta').put(MIGRATION_FLAG, { key: MIGRATION_FLAG, migrated: true });

  // 若配置里还没有任何 mcpServers，把旧服务器补进去
  const current = readServers(liveConfig());
  if (current.length === 0) {
    try {
      await persistServers([{ url: conn.url, serverName: conn.serverName, enabled: true }]);
      logger.info(`taihu: migrated legacy server into settings mcpServers[0] (url=${conn.url}, name=${conn.serverName})`);
    } catch (error) {
      logger.warn(`taihu: failed to persist migrated mcpServers: ${error.message}`);
    }
  }
  logger.info(`taihu: migrated legacy single-server record to id=${id} (url=${conn.url}, name=${conn.serverName})`);
}

/* ───────────────────────── Apply ──────────────────────────────── */

export const inject = ['tools', 'storageDomain', 'loader'];

export async function apply(ctx, config) {
  const logger = ctx.logger('taihu-oauth');

  const domain = await ctx.storageDomain.open(defineTaihuDomain());
  ctx.effect(() => () => {
    domain.close().catch((error) => logger.warn(`domain close: ${error.message}`));
  });
  const connections = domain.tables.get('connections');
  const grants = domain.tables.get('grants');

  /** 每服务器内存态：{ record, timer, refreshPromise, needsReauth } */
  const grantState = new Map(); // id → grant state
  /** 本进程内被用户主动断开的服务器（仅内存，重启即清） */
  const detached = new Set();
  /** 每服务器进度 */
  const progress = new Map(); // id → { phase, message, error, updatedAt, authorizeUrl }

  /**
   * @param extra.authorizeUrl - 仅 authorizing 阶段有意义：remote 模式下面板要把它显示给使用者
   *   （宿主不在浏览器所在机器上，无法自己打开）。其它阶段自动清掉，避免留下过期链接。
   */
  const setProgress = (id, phase, message, extra) => {
    const previous = progress.get(id);
    const entry = { phase, message, updatedAt: Date.now(), error: null, authorizeUrl: null };
    if (phase === 'authorizing') entry.authorizeUrl = extra?.authorizeUrl ?? previous?.authorizeUrl ?? null;
    progress.set(id, entry);
    logger.info(`taihu[${id}] progress: ${phase} — ${message}`);
  };
  const setProgressError = (id, message) => {
    progress.set(id, { phase: 'error', message, updatedAt: Date.now(), error: message, authorizeUrl: null });
    logger.warn(`taihu[${id}] progress error: ${message}`);
  };

  /**
   * remote 模式等待中的授权：state → { id, authorizeUrl, settle, timer }。
   * 公网回调路由（createCallbackHandler）以 state 为 key 把 code 交回这里。
   */
  const remotePending = new Map();

  /** 登记一次 remote 授权等待；返回等待 `{ code, state }` 的 promise（超时即 reject）。 */
  const beginRemoteWait = (state, id, authorizeUrl, timeoutMs) => {
    let settle;
    const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const timer = setTimeout(() => {
      if (remotePending.get(state)?.settle !== settle) return;
      remotePending.delete(state);
      settle.reject(new Error(`浏览器授权超时（${Math.round((timeoutMs ?? 300_000) / 1000)}s 内未收到回调）`));
    }, timeoutMs ?? 300_000);
    timer.unref?.();
    remotePending.set(state, { id, authorizeUrl, settle, timer });
    return promise;
  };

  /** 取消某台服务器上所有等待中的 remote 授权。 */
  const cancelRemoteFor = (id, message, options) => {
    for (const state of [...remotePending.keys()]) {
      if (remotePending.get(state)?.id !== id) continue;
      // 复用 beginRemoteWait 的取消语义：这里直接操作表，避免再去查句柄
      const entry = remotePending.get(state);
      clearTimeout(entry.timer);
      remotePending.delete(state);
      const error = new Error(message);
      if (options?.silent) error.silent = true;
      entry.settle.reject(error);
    }
  };

  /** 取消所有「已不在 enabled 列表里」的服务器上的等待（配置删除 / 禁用后调用）。 */
  const cancelRemoteExcept = (liveIds, message, options) => {
    for (const state of [...remotePending.keys()]) {
      const entry = remotePending.get(state);
      if (liveIds.has(entry.id)) continue;
      clearTimeout(entry.timer);
      remotePending.delete(state);
      const error = new Error(message);
      if (options?.silent) error.silent = true;
      entry.settle.reject(error);
    }
  };

  /** 取某台服务器正在等待的授权链接（状态 API 用）。 */
  const pendingAuthorizeUrlFor = (id) => {
    for (const entry of remotePending.values()) if (entry.id === id) return entry.authorizeUrl;
    return null;
  };

  /* 配置来源：dsh ≥0.1.7 直接把配置树交给插件，volatile 字段是稳定引用，
     热更新时 loader 原地写值（updateVolatile）并把 loader/volatile-update 事件
     派发给本 fiber，所以这里长期持有 config 即可，不再需要 setSource 之类的订阅。 */
  const liveConfig = () => config;
  const deps = {
    logger, connections, grants, grantState, detached,
    setProgress, setProgressError,
    beginRemoteWait, cancelRemoteFor, cancelRemoteExcept, pendingAuthorizeUrlFor,
  };

  /* 插件卸载：让等待中的 remote 授权立刻失败，避免悬挂的定时器与未决 promise。 */
  ctx.effect(() => () => {
    for (const state of [...remotePending.keys()]) {
      const entry = remotePending.get(state);
      clearTimeout(entry.timer);
      remotePending.delete(state);
      entry.settle.reject(new Error('插件已卸载，授权取消'));
    }
  }, 'taihu-oauth: remote pending cleanup');

  /* 一次性迁移：旧单服务器数据 → mcpServers[0]。
     0.1.7 的 settings 表单以 profile 条目 id 为 key（= SETTINGS_NAMESPACE），
     写回用户层仍走 ctx.settings.update；没有 settings 服务时只做存储层迁移。 */
  {
    const writeServers = async (servers) => {
      const settings = ctx.get('settings');
      if (!settings?.update) {
        logger.warn('taihu: settings service absent — legacy server kept in storage only');
        return;
      }
      await settings.update(SETTINGS_NAMESPACE, { mcpServers: servers });
    };
    runMigration(domain.tables, liveConfig(), writeServers, logger)
      .catch((error) => logger.warn(`taihu: migration failed: ${error.message}`));
  }

  /* 启动恢复：为每个 enabled 服务器尝试恢复 grant */
  await restoreAll(ctx, liveConfig(), deps);

  /* 设置面板改动服务器列表后，为新增的 enabled 服务器补做恢复。
     事件由 loader 只派发给本 fiber，故不必自己过滤。 */
  ctx.on('loader/volatile-update', () => {
    restoreAll(ctx, liveConfig(), deps).catch((error) => logger.warn(`taihu: reconcile failed: ${error.message}`));
  });

  /* Web API：状态面板 / 连 / 断（带信任围栏） */
  if (ctx.get('webServer') !== undefined) {
    const webServer = ctx.get('webServer');
    // 围栏的信任名单随 dsh 版本换了出处，这里按优先级兜住三条链路：
    //   ① ctx.connection.trustedHosts —— dsh 0.2.1 起 connection 插件持有该名单
    //      （web-app 不再提供 webRuntime，只读 webRuntime 会让围栏永远拿到空名单，
    //       公网域名访问面板时被 403 挡掉）；
    //   ② ctx.webRuntime.trustedHosts —— 0.2.0 及更早的出处，同时也是
    //      dsh-plugin-remote 之类插件往名单里补公网 authority 的地方；
    //   ③ ctx.webStartup.trustedHosts —— 命令行 --trusted-host 的原始值，始终存在。
    // 另把 webServer 的绑定地址一起交给围栏：dsh 的 /api 围栏本来就额外放行监听地址本身
    // （见 client-connection 的 bindHost 参数），面板用 IP 直连时才不会被自己挡住。
    const fence = (req) => isTrustedApiRequest(req, trustedHostsOf(ctx), webServer.host);
    ctx.effect(() => webServer.register({
      kind: 'prefix',
      path: API_ROUTE_PREFIX,
      handler: (req, res) => handleApiRequest(req, res, {
        fence,
        config: liveConfig,
        grantState,
        progress,
        // 修正 #bug2：原写法把 deps 对象塞到 connectOne 第 4 参（应为 server），
        // 第 5 参 deps 变 undefined，函数体里解构 logger 直接抛 "Cannot destructure 'logger' of undefined"。
        // 浏览器侧 localId 是 FNV1a，宿主 serverId 是 sha1，两端 id 不可直接比较；
        // 因此这里在 deps 内自己从 id/url/serverName 解析 server，再调 connect/disconnect。
        connect: (args) => {
          const cfg = liveConfig();
          const server = resolveServer(cfg, args);
          if (!server) return { ok: false, message: `找不到服务器（args=${JSON.stringify(args)}）` };
          const resolvedId = serverId(server.url, server.serverName);
          return connectOne(ctx, cfg, resolvedId, server, deps);
        },
        disconnect: (args) => {
          const cfg = liveConfig();
          const server = resolveServer(cfg, args);
          if (!server) return { ok: false, message: `找不到服务器（args=${JSON.stringify(args)}）` };
          const resolvedId = serverId(server.url, server.serverName);
          return disconnectOne(ctx, cfg, server, resolvedId, deps);
        },
        status: () => snapshotAll(liveConfig(), deps),
        progressSnapshot: () => snapshotProgress(progress, grantState),
      }),
    }), 'taihu-oauth: settings api route');

    /* remote 模式的公网回调（固定路径；本地模式不会走到这里，但注册着也无副作用）。
       与 API 路由不同，这条**故意不带信任围栏**——它是太湖授权域发起的跨站顶层导航，
       详见 createCallbackHandler 的注释。 */
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: CALLBACK_ROUTE_PATH,
      handler: createCallbackHandler({ pending: remotePending, logger }),
    }), 'taihu-oauth: oauth callback route');
  } else {
    logger.info('webServer absent — settings panel API route skipped (tools remain available)');
  }

  /* 工具注册：单/多服务器根据调用参数决定 */
  const RESULT_SCHEMA = {
    type: 'object',
    properties: {
      ok: { type: 'boolean' },
      message: { type: 'string' },
      detail: { type: 'object', additionalProperties: true },
    },
    required: ['ok', 'message'],
    additionalProperties: true,
  };
  const resultOutput = {
    schema: RESULT_SCHEMA,
    render(args, value) { return [{ type: 'text', text: value.message }]; },
  };

  ctx.tools.register({
    name: 'dsh_taihu_connect',
    description:
      '连接太湖统一认证保护的 MCP 网关。省略参数则按 mcpServers 顺序依次连接所有已启用的服务器；' +
      '提供 { id, url, serverName } 则只连一台。' +
      'remote 模式（授权浏览器不在 dsh 所在机器）下本工具立即返回授权链接，' +
      '需要把链接交给使用者在浏览器打开完成太湖认证，随后用 dsh_taihu_status 确认已连接。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '服务器 id（serverId(url, serverName) 的短 hash）' },
        url: { type: 'string' },
        serverName: { type: 'string' },
      },
      additionalProperties: false,
    },
    output: resultOutput,
    async execute(args = {}) {
      return connectMany(ctx, liveConfig(), args, deps);
    },
  });

  ctx.tools.register({
    name: 'dsh_taihu_status',
    description: '查看太湖统一认证 MCP 连接状态（含等待中的远程授权链接）。省略参数则汇总所有服务器。',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' }, url: { type: 'string' }, serverName: { type: 'string' } },
      additionalProperties: false,
    },
    output: resultOutput,
    async execute(args = {}) {
      return statusMany(liveConfig(), args, deps);
    },
  });

  ctx.tools.register({
    name: 'dsh_taihu_disconnect',
    description:
      '断开太湖统一认证 MCP 网关。省略参数则逐个断开所有服务器；提供 id/url/serverName 则只断一台。' +
      '不撤销 token（可重新连接复用）；也会取消该服务器上等待中的远程授权。',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' }, url: { type: 'string' }, serverName: { type: 'string' } },
      additionalProperties: false,
    },
    output: resultOutput,
    async execute(args = {}) {
      return disconnectMany(ctx, liveConfig(), args, deps);
    },
  });
}

/* ───────────────────────── 服务映射（按 id 索引） ────────────────────── */

/** 给单台服务器生成稳定的 loader entry id。 */
function loaderEntryIdFor(id) {
  return `mcp-taihu-${id}`;
}

function enabledServers(config) {
  return readServers(config).filter((s) => s.enabled !== false && s.url && s.serverName);
}

function listServers(config) {
  return readServers(config).map((s) => ({
    id: serverId(s.url, s.serverName),
    url: s.url,
    serverName: s.serverName,
    enabled: s.enabled !== false,
    authMode: isPatServer(s) ? 'pat' : 'taihu',
  }));
}

function resolveServer(config, args) {
  const servers = readServers(config);
  if (args.id) {
    const s = servers.find((s) => serverId(s.url, s.serverName) === args.id);
    if (s) return s;
  }
  if (args.url && args.serverName) return servers.find((s) => s.url === args.url && s.serverName === args.serverName);
  if (args.url) return servers.find((s) => s.url === args.url);
  if (args.serverName) return servers.find((s) => s.serverName === args.serverName);
  return null;
}

function resolveServerId(config, args) {
  const s = resolveServer(config, args);
  return s ? serverId(s.url, s.serverName) : null;
}

/* ───────────────────────── 核心流程 ─────────────────────────────── */

/** 启动恢复 / 配置变更后对齐：新增的补恢复，已移除的释放资源。 */
async function restoreAll(ctx, config, deps) {
  const live = new Set();
  for (const s of enabledServers(config)) {
    const id = serverId(s.url, s.serverName);
    live.add(id);
    await restoreOne(ctx, config, id, s, deps);
  }
  await releaseStale(ctx, live, deps);
}

/** 配置里已不存在（删除 / 禁用）的服务器：清掉刷新闹钟与 loader 条目。 */
async function releaseStale(ctx, live, { logger, grantState, detached, cancelRemoteExcept }) {
  cancelRemoteExcept?.(live, '服务器已从配置中移除，授权等待取消', { silent: true });
  for (const id of [...grantState.keys()]) {
    if (live.has(id)) continue;
    const g = grantState.get(id);
    if (g?.timer) clearTimeout(g.timer);
    grantState.delete(id);
    detached?.delete(id);
    try {
      const loaderId = loaderEntryIdFor(id);
      if (ctx.loader.resolve(loaderId)) await ctx.loader.remove(loaderId);
    } catch { /* not present */ }
    logger.info(`taihu[${id}] released (no longer enabled)`);
  }
  // 服务器被删除后，其「已断开」标记也不再需要；否则同 url/serverName 重新加回来会被误跳过
  for (const id of [...(detached ?? [])]) if (!live.has(id)) detached.delete(id);
}

async function restoreOne(ctx, config, id, server, { logger, connections, grants, grantState, detached, setProgress, setProgressError }) {
  // 手动令牌（PAT）服务器：启动恢复与配置热更新走这条分支。
  // 与 OAuth 的区别只有「令牌从哪来」——令牌在配置里，改完当次热更新就要重新挂载，
  // 所以这里按 g.patToken 对比，令牌没变则保持原条目不动（避免无谓重连）。
  if (isPatServer(server)) {
    if (detached.has(id)) {
      logger.info(`taihu[${id}] disconnected by user in this session — skipped`);
      return;
    }
    const token = serverToken(server, config);
    const existing = grantState.get(id);
    if (token === '') {
      // 令牌被清空：下线工具，避免继续用旧令牌
      if (existing) {
        if (existing.timer) clearTimeout(existing.timer);
        grantState.delete(id);
        try {
          const loaderId = loaderEntryIdFor(id);
          if (ctx.loader.resolve(loaderId)) await ctx.loader.remove(loaderId);
        } catch { /* not present */ }
        logger.info(`taihu[${id}] PAT cleared — tools unmounted`);
      }
      return;
    }
    if (existing && existing.patToken === token) return;
    const record = patRecord(id, server, token);
    const g = { record, timer: null, refreshPromise: null, needsReauth: false, patToken: token };
    grantState.set(id, g);
    try {
      await provisionMcpEntry(ctx, id, server, record);
      logger.info(`taihu[${id}] pat mounted (serverName=${server.serverName})`);
    } catch (error) {
      logger.warn(`taihu[${id}] pat mount failed: ${error.message}`);
    }
    return;
  }
  if (!config.persist) return;
  // 已恢复/已连接的服务器不重复处理：热更新会重跑 restoreAll，
  // 这里避免覆盖运行中的刷新定时器。
  if (grantState.has(id)) return;
  // 本进程内被用户主动「断开」的：不要因为一次配置热更新又挂回来。
  // 只记在内存 —— 重启恢复语义保持与 0.1.7 之前一致。
  if (detached.has(id)) {
    logger.info(`taihu[${id}] disconnected by user in this session — skipped`);
    return;
  }
  const conn = connections.get(id);
  const record = conn ? grants.get(id) : null;
  if (!record?.accessToken) {
    logger.info(`taihu[${id}] no stored grant — click 「连接」to authorize (url=${server.url})`);
    return;
  }
  const expiresAt = record.accessTokenExpiresAt ?? 0;
  const g = { record, timer: null, refreshPromise: null, needsReauth: false };
  grantState.set(id, g);
  if (expiresAt > Date.now() + config.refreshSkewMs) {
    try {
      await provisionMcpEntry(ctx, id, server, record);
      scheduleRefresh(ctx, config, id, g, { logger, grants, setProgress });
      logger.info(`taihu[${id}] restored (expires ${new Date(expiresAt).toISOString()})`);
    } catch (error) {
      logger.warn(`taihu[${id}] restore failed: ${error.message}`);
    }
  } else if (record.refreshToken) {
    try {
      const ok = await tryRefresh(ctx, config, id, g, { logger, grants, setProgress });
      if (!ok) {
        g.needsReauth = true;
        logger.warn(`taihu[${id}] refresh failed on restore — reauthorize`);
      }
    } catch (error) {
      g.needsReauth = true;
      logger.warn(`taihu[${id}] restore refresh failed: ${error.message}`);
    }
  } else {
    g.needsReauth = true;
    logger.warn(`taihu[${id}] stored grant expired without refresh_token — reauthorize`);
  }
}

/** 工具 connect 派发：1 台或全部 */
async function connectMany(ctx, config, args, deps) {
  const server = resolveServer(config, args);
  if (server) {
    const id = serverId(server.url, server.serverName);
    return await connectOne(ctx, config, id, server, deps);
  }
  const lines = ['太湖统一认证连接汇总：'];
  let failed = false;
  for (const s of enabledServers(config)) {
    const id = serverId(s.url, s.serverName);
    const r = await connectOne(ctx, config, id, s, deps);
    if (!r.ok) failed = true;
    lines.push(`  - [${s.serverName}] ${r.message}`);
  }
  return { ok: !failed, message: lines.join('\n') };
}

/**
 * 连接一台服务器：发现 → DCR → 授权 → 换 token → 挂载。
 *
 * 两种模式的差别只在「浏览器在哪、回调怎么回来」：
 *  - local （默认）：宿主起 127.0.0.1 随机端口回调、并尝试用宿主默认浏览器打开授权页，
 *    整个流程**阻塞**等待回调（与 0.1.7 之前一致）。
 *  - remote：回调注册为 <publicBaseUrl>/taihu-oauth/callback，宿主**不开**浏览器、
 *    也**不阻塞**——立即把授权链接交回调用方（面板 / 工具），换 token 与挂载在后台完成，
 *    进度与最终结果通过 progress / status 反映。这样授权在手机上进行、几分钟才确认时，
 *    面板与工具调用都不会一直挂着（HTTP 请求也不会被 nginx 超时截断）。
 */
async function connectOne(ctx, config, id, server, deps) {
  const { logger, grantState, detached, setProgress, setProgressError } = deps;
  // 手动令牌服务器不跑 OAuth：直接挂载即可（令牌没有刷新语义，重连就是重新挂一次）。
  if (isPatServer(server)) return connectPat(ctx, config, id, server, deps);
  const g = grantState.get(id);
  if (g?.record?.accessToken && !g.needsReauth) {
    const exp = g.record.accessTokenExpiresAt ?? 0;
    if (exp > Date.now() + config.refreshSkewMs) {
      return { ok: true, message: `已连接 ${server.serverName}（token 有效至 ${new Date(exp).toISOString()}）` };
    }
  }
  // 用户显式重新连接：撤销本进程内的「已断开」标记，并丢弃上一轮尚未完成的远程等待
  detached?.delete(id);
  deps.cancelRemoteFor?.(id, '授权等待已被新的连接请求取代', { silent: true });

  try {
    // remote 模式先校验公网入口地址：配置不合法就不必白跑一轮发现与注册
    const remoteRedirectUri = isRemoteMode(config) ? resolveRemoteRedirectUri(config) : null;

    setProgress?.(id, 'discovering', `发现受保护资源：${server.url}`);
    const protectedResource = await discoverProtectedResource(server.url, config.requestTimeoutMs);
    const issuer = protectedResource.authorizationServers[0];
    if (!issuer) throw new Error('网关未返回 authorization_servers');
    setProgress?.(id, 'discovering', `拉取授权服务器元数据：${issuer}`);
    const metadata = await discoverServerMetadata(issuer, config.requestTimeoutMs);
    if (!metadata.authorizationEndpoint || !metadata.tokenEndpoint) throw new Error('授权服务器元数据缺少 token 端点');
    if (!metadata.registrationEndpoint) throw new Error('授权服务器未提供 registration_endpoint');

    const callback = remoteRedirectUri === null
      ? await startCallbackServer({ path: '/callback', timeoutMs: config.callbackTimeoutMs })
      : null;
    try {
      const redirectUri = remoteRedirectUri ?? callback.url;
      setProgress?.(id, 'registering', '动态客户端注册（DCR）…');
      const registration = await registerClient(metadata.registrationEndpoint, {
        clientName: config.clientName,
        redirectUris: [redirectUri],
        scope: config.scope,
        tokenEndpointAuthMethod: 'none',
        timeoutMs: config.requestTimeoutMs,
      });

      const { verifier, challenge, method } = pkcePair();
      const state = generateState();
      const entryResource = protectedResource.resource ?? server.url;
      const authorizeUrl = buildAuthorizeUrl(metadata, {
        clientId: registration.clientId,
        redirectUri,
        state,
        challenge,
        challengeMethod: method,
        resource: entryResource,
        scope: config.scope,
      });
      const flow = { metadata, registration, verifier, entryResource, issuer, redirectUri };

      if (remoteRedirectUri !== null) {
        const waitForCallback = deps.beginRemoteWait(state, id, authorizeUrl, config.callbackTimeoutMs);
        setProgress?.(id, 'authorizing',
          `等待浏览器授权：请打开授权链接完成太湖认证（${server.serverName}）…`, { authorizeUrl });
        logger.info(`taihu[${id}] remote authorization pending (redirect_uri=${remoteRedirectUri})`);
        // 后台续跑：公网回调 → 换 token → 挂载；调用方立刻拿到授权链接
        continueRemoteAuthorization(ctx, config, id, server, deps, { waitForCallback, state, flow })
          .catch((error) => logger.error(`taihu[${id}] remote continuation crashed: ${error.message}`));
        return {
          ok: true,
          message: `已发起太湖授权（${server.serverName}）：请在浏览器打开下面的链接完成认证（手机 iOA 确认）：\n${authorizeUrl}`,
          detail: { pending: true, authorizeUrl, redirectUri: remoteRedirectUri },
        };
      }

      setProgress?.(id, 'authorizing',
        `已打开浏览器，请在太湖统一认证页完成授权（手机 iOA 确认，${server.serverName}）…`, { authorizeUrl });
      if (readField(config, 'openBrowser', true)) {
        await openBrowser(authorizeUrl)
          .catch((error) => logger.warn(`openBrowser failed: ${error.message} — open manually:\n${authorizeUrl}`));
      } else {
        logger.info(`openBrowser disabled — open manually:\n${authorizeUrl}`);
      }

      const { code, state: returnedState } = await callback.waitForCallback();
      if (returnedState !== state) throw new Error('OAuth callback state mismatch');
      return await exchangeAndMount(ctx, config, id, server, deps, { ...flow, code });
    } finally {
      await callback?.close().catch(() => {});
    }
  } catch (error) {
    setProgressError?.(id, `${server.serverName} 连接失败：${error.message}`);
    logger.error(`taihu[${id}] connect failed: ${error.message}`);
    return { ok: false, message: `${server.serverName} 连接失败：${error.message}` };
  }
}

/**
 * 手动令牌（PAT）连接：不走 OAuth，直接把用户填的令牌当 Bearer 挂载。
 * 失败原因通常只有两种：没填令牌，或 mcp-client 连不上（令牌过期时 URL 会 401）。
 */
async function connectPat(ctx, config, id, server, deps) {
  const { logger, grantState, detached, setProgress, setProgressError } = deps;
  detached?.delete(id);
  deps.cancelRemoteFor?.(id, '手动令牌服务器无需等待授权', { silent: true });
  const token = serverToken(server, config);
  if (token === '') {
    const message = `${server.serverName}：未设置令牌。请在该卡片的「令牌」里填入太湖个人访问令牌（PAT），或填写顶部「默认令牌」。`;
    setProgressError?.(id, message);
    return { ok: false, message: `[${server.serverName}] ${message}` };
  }
  try {
    setProgress?.(id, 'mounted', `用手动令牌挂载 mcp__${server.serverName}__* …`);
    const record = patRecord(id, server, token);
    const g = { record, timer: null, refreshPromise: null, needsReauth: false, patToken: token };
    grantState.set(id, g);
    await provisionMcpEntry(ctx, id, server, record);
    setProgress?.(id, 'mounted', '已连接（手动令牌）');
    logger.info(`taihu[${id}] pat mounted on demand (serverName=${server.serverName})`);
    return { ok: true, message: `✅ 已用手动令牌连接 ${server.serverName}（工具 mcp__${server.serverName}__*）` };
  } catch (error) {
    grantState.delete(id);
    setProgressError?.(id, `${server.serverName} 挂载失败：${error.message}`);
    return { ok: false, message: `[${server.serverName}] 挂载失败：${error.message}` };
  }
}

/** remote：等公网回调 → 换 token → 挂载。后台执行，失败只进进度面板（调用方早已返回）。 */
async function continueRemoteAuthorization(ctx, config, id, server, deps, { waitForCallback, state, flow }) {
  try {
    const { code, state: returnedState } = await waitForCallback;
    if (returnedState !== state) throw new Error('OAuth callback state mismatch');
    await exchangeAndMount(ctx, config, id, server, deps, { ...flow, code });
  } catch (error) {
    if (error?.silent) {
      deps.setProgress?.(id, 'idle', '已取消授权等待');
      return;
    }
    deps.setProgressError?.(id, `${server.serverName} 连接失败：${error.message}`);
    deps.logger.error(`taihu[${id}] remote connect failed: ${error.message}`);
  }
}

/** 用授权码换 token 并挂载 MCP 条目（local / remote 两条链路共用）。 */
async function exchangeAndMount(ctx, config, id, server, deps, { code, metadata, registration, verifier, entryResource, issuer, redirectUri }) {
  const { logger, connections, grants, grantState, setProgress } = deps;
  setProgress?.(id, 'exchanging', '交换 token…');
  const token = await exchangeCode(metadata.tokenEndpoint, {
    clientId: registration.clientId,
    clientSecret: registration.clientSecret,
    tokenEndpointAuthMethod: registration.tokenEndpointAuthMethod ?? 'none',
    code,
    redirectUri,
    codeVerifier: verifier,
    resource: entryResource,
    scope: config.scope,
    timeoutMs: config.requestTimeoutMs,
  });
  if (!token.access_token) throw new Error('token 交换响应缺少 access_token');

  const expiresAt = tokenExpiry(token);
  const record = {
    key: id,
    url: server.url,
    serverName: server.serverName,
    issuer,
    clientId: registration.clientId,
    clientSecret: registration.clientSecret,
    clientSecretExpiresAt: registration.clientSecretExpiresAt ?? 0,
    tokenEndpointAuthMethod: registration.tokenEndpointAuthMethod ?? 'none',
    clientName: config.clientName,
    scope: config.scope,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    accessTokenExpiresAt: expiresAt,
    entryResource,
  };
  const newG = { record, timer: null, refreshPromise: null, needsReauth: false };
  grantState.set(id, newG);

  if (config.persist) {
    await connections.put(id, { key: id, url: server.url, serverName: server.serverName, status: 'connected', updatedAt: Date.now() });
    await grants.put(id, record);
  }

  setProgress?.(id, 'mounted', `挂载 MCP 工具 mcp__${server.serverName}__* …`);
  await provisionMcpEntry(ctx, id, server, record);
  scheduleRefresh(ctx, config, id, newG, { logger, grants, setProgress });

  setProgress?.(id, 'mounted', '已连接');
  return { ok: true, message: `✅ 太湖认证成功，已连接 ${server.serverName}（工具 mcp__${server.serverName}__*）` };
}

/* 状态 */
function statusMany(config, args, { connections, grantState, pendingAuthorizeUrlFor, detached }) {
  const server = resolveServer(config, args);
  if (server) {
    const id = serverId(server.url, server.serverName);
    return statusOne(server, id, { connections, grantState, pendingAuthorizeUrlFor, detached });
  }
  const lines = ['太湖统一认证 MCP 连接状态：'];
  const detail = { servers: [] };
  for (const s of enabledServers(config)) {
    const id = serverId(s.url, s.serverName);
    const r = statusOne(s, id, { connections, grantState, pendingAuthorizeUrlFor, detached });
    lines.push(r.message);
    detail.servers.push(r.detail);
  }
  detail.servers.push(...listServers(config).filter((s) => !s.enabled).map((s) => ({ ...s, connected: false, needsReauth: false, expiresAt: null })));
  return { ok: true, message: lines.join('\n\n'), detail };
}

function statusOne(server, id, { connections, grantState, pendingAuthorizeUrlFor, detached }) {
  const g = grantState.get(id);
  const conn = connections.get(id);
  const pat = isPatServer(server);
  // remote 模式：授权已在浏览器侧发起、还没回来（详情里带上链接，模型可直接转给使用者）
  const pendingAuthorizeUrl = pendingAuthorizeUrlFor?.(id) ?? null;
  const lines = [`[${server.serverName}] 网关：${server.url}`];
  if (pat) lines.push(`  认证方式：手动令牌（PAT）`);
  if (g?.record?.accessToken) {
    const exp = g.record.accessTokenExpiresAt;
    lines.push(`  状态：${g.needsReauth ? '需重新授权' : '已连接'}`);
    if (exp) lines.push(`  token 到期：${new Date(exp).toISOString()}`);
    if (g.record.issuer && !pat) lines.push(`  授权服务器：${g.record.issuer}`);
  } else if (pat) {
    lines.push(detached?.has(id)
      ? '  状态：已断开（令牌已配置，点「连接」重新挂载）'
      : '  状态：未挂载（在该卡片「令牌」填入 PAT，或点「连接」）');
  } else if (pendingAuthorizeUrl !== null) {
    lines.push(`  状态：等待浏览器完成太湖认证`);
    lines.push(`  授权链接：${pendingAuthorizeUrl}`);
  } else {
    lines.push(`  状态：未连接（点击「连接」发起太湖认证）`);
  }
  if (conn?.status === 'disconnected') lines.push(`  持久化状态：disconnected（token 保留）`);
  return {
    ok: true,
    message: lines.join('\n'),
    detail: {
      id,
      url: server.url,
      serverName: server.serverName,
      authMode: pat ? 'pat' : 'taihu',
      connected: !!g?.record?.accessToken,
      needsReauth: g?.needsReauth ?? false,
      expiresAt: g?.record?.accessTokenExpiresAt ? new Date(g.record.accessTokenExpiresAt).toISOString() : null,
      authorizeUrl: pendingAuthorizeUrl,
    },
  };
}

function snapshotAll(config, deps) {
  const list = [];
  for (const s of enabledServers(config)) {
    const id = serverId(s.url, s.serverName);
    list.push(statusOne(s, id, { connections: emptyConnections, grantState: deps.grantState, pendingAuthorizeUrlFor: deps.pendingAuthorizeUrlFor, detached: deps.detached }).detail);
  }
  return { ok: true, message: 'OK', detail: { servers: list } };
}

const emptyConnections = { get() { return null; } };

function snapshotProgress(progress, grantState) {
  const entries = {};
  for (const [id, p] of progress) entries[id] = { ...p };
  const connected = {};
  for (const [id, g] of grantState) {
    if (g.record?.accessToken && !g.needsReauth) connected[id] = true;
    else if (g.needsReauth) connected[id] = 'needs-reauth';
    else connected[id] = false;
  }
  return { ok: true, message: 'OK', detail: { progress: entries, connected } };
}

/* disconnect */
async function disconnectMany(ctx, config, args, deps) {
  const server = resolveServer(config, args);
  if (server) {
    const id = serverId(server.url, server.serverName);
    return await disconnectOne(ctx, config, server, id, deps);
  }
  const lines = ['太湖统一认证断开汇总：'];
  for (const s of enabledServers(config)) {
    const id = serverId(s.url, s.serverName);
    lines.push(`  - [${s.serverName}] ${(await disconnectOne(ctx, config, s, id, deps)).message}`);
  }
  return { ok: true, message: lines.join('\n') };
}

async function disconnectOne(ctx, config, server, id, deps) {
  const { logger, connections, grantState, detached } = deps;
  const loaderId = loaderEntryIdFor(id);
  try {
    if (ctx.loader.resolve(loaderId)) await ctx.loader.remove(loaderId);
  } catch { /* not present */ }
  const g = grantState.get(id);
  if (g?.timer) clearTimeout(g.timer);
  grantState.delete(id);
  detached?.add(id);
  // 断开也取消该服务器上等待中的远程授权：否则使用者稍后点了旧链接，会莫名其妙连回来
  deps.cancelRemoteFor?.(id, '授权等待已断开（disconnect）', { silent: true });
  if (config.persist) {
    try {
      const conn = connections.get(id);
      if (conn) await connections.put(id, { ...conn, status: 'disconnected', updatedAt: Date.now() });
    } catch { /* ignore */ }
  }
  logger.info(`taihu[${id}] disconnected`);
  return { ok: true, message: `已断开 ${server.serverName}（token 保留）` };
}

/* 挂载 MCP 客户端 */
async function provisionMcpEntry(ctx, id, server, record) {
  const entryConfig = {
    transport: 'streamable-http',
    serverName: server.serverName,
    url: server.url,
    headers: { Authorization: `Bearer ${record.accessToken}` },
    failOnStartupError: false,
  };
  const loaderId = loaderEntryIdFor(id);
  let existing;
  try { existing = ctx.loader.resolve(loaderId); } catch { existing = null; }
  if (existing) {
    const previous = existing?.options?.config ?? {};
    await ctx.loader.update(loaderId, { config: { ...previous, ...entryConfig }, disabled: false });
  } else {
    await ctx.loader.create({ id: loaderId, name: MCP_CLIENT_MODULE, config: entryConfig, disabled: false });
  }
  return loaderId;
}

function scheduleRefresh(ctx, config, id, g, { logger, grants, setProgress }) {
  if (g.timer) clearTimeout(g.timer);
  const expiresAt = g.record.accessTokenExpiresAt ?? 0;
  if (!expiresAt) return;
  const delay = Math.max(0, expiresAt - Date.now() - (config.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS));
  g.timer = setTimeout(async () => {
    if (!g.record.refreshToken) {
      g.needsReauth = true;
      logger.warn(`taihu[${id}] token expired without refresh_token`);
      setProgress?.(id, 'error', 'token 过期，无 refresh_token，请重新连接');
      return;
    }
    try {
      await tryRefresh(ctx, config, id, g, { logger, grants, setProgress });
    } catch (error) {
      g.needsReauth = true;
      logger.error(`taihu[${id}] refresh failed: ${error.message}`);
      setProgress?.(id, 'error', `刷新失败：${error.message}`);
    }
  }, delay);
  g.timer.unref?.();
}

async function tryRefresh(ctx, config, id, g, { logger, grants, setProgress }) {
  const record = g.record;
  if (!record.refreshToken) throw new Error('no refresh_token');
  if (g.refreshPromise) return g.refreshPromise;
  g.refreshPromise = (async () => {
    let metadata;
    try {
      metadata = await discoverServerMetadata(record.issuer, config.requestTimeoutMs);
    } catch { metadata = null; }
    const tokenEndpoint = metadata?.tokenEndpoint;
    if (!tokenEndpoint) throw new Error('issuer 元数据不可用');
    const refreshed = await refreshAccessToken(tokenEndpoint, {
      clientId: record.clientId,
      clientSecret: record.clientSecret,
      tokenEndpointAuthMethod: record.tokenEndpointAuthMethod ?? 'none',
      refreshToken: record.refreshToken,
      resource: record.entryResource,
      scope: record.scope,
      timeoutMs: config.requestTimeoutMs,
    });
    if (!refreshed.access_token) throw new Error('refresh 响应缺少 access_token');
    record.accessToken = refreshed.access_token;
    if (refreshed.refresh_token) record.refreshToken = refreshed.refresh_token;
    record.accessTokenExpiresAt = tokenExpiry(refreshed);
    g.needsReauth = false;
    if (config.persist) await grants.put(id, record);
    const server = enabledServers(config).find((s) => serverId(s.url, s.serverName) === id);
    if (server) await provisionMcpEntry(ctx, id, server, record);
    scheduleRefresh(ctx, config, id, g, { logger, grants, setProgress });
    logger.info(`taihu[${id}] token refreshed (expires ${record.accessTokenExpiresAt ? new Date(record.accessTokenExpiresAt).toISOString() : 'unknown'})`);
    return true;
  })().finally(() => { g.refreshPromise = null; });
  return g.refreshPromise;
}

/* ───────────────────────── 设置面板 Web API ───────────────────────── */

async function handleApiRequest(req, res, deps) {
  const url = new URL(req.url ?? '/', 'http://dsh.internal');
  const path = url.pathname;
  if (!path.startsWith(API_ROUTE_PREFIX + '/')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not-found' }));
    return;
  }
  const methodSegment = path.slice(API_ROUTE_PREFIX.length + 1).split('/')[0];
  if (methodSegment.includes('/') || methodSegment === '') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not-found' }));
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'method-not-allowed' }));
    return;
  }
  if (!deps.fence(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'forbidden' }));
    return;
  }
  try {
    const payload = await readJsonBody(req);
    const args = payload?.args ?? {};
    let result;
    switch (methodSegment) {
      case 'status': result = deps.status(); break;
      case 'progress': result = deps.progressSnapshot(); break;
      case 'servers': result = deps.status(); break;
      case 'connect': {
        // 直接把原始 args 交给 deps.connect —— 内部 resolveServer(cfg, args)
        // 已支持 { id | url+serverName } 两种寻址（id 为宿主 sha1 serverId）
        result = await deps.connect(args);
        break;
      }
      case 'disconnect': {
        result = await deps.disconnect(args);
        break;
      }
      default:
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: `unknown method ${methodSegment}` }));
        return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: result.ok !== false, result }));
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    // 不依赖 content-length：分块传输（或被代理剥掉该头）时也要读 body；无 body 则 end 立即触发 → {}

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (text === '') return resolve({});
      try { resolve(JSON.parse(text)); } catch (error) { reject(new Error(`invalid JSON body: ${error.message}`)); }
    });
    req.on('error', reject);
  });
}

/* ───────────────────────── 信任围栏 ─────────────────────────────── */

function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  const parts = hostname.split('.');
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isTrustedAuthority(hostUrl, trustedHosts) {
  return (trustedHosts ?? []).some((entry) => {
    try {
      const entryUrl = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(entry) ? entry : `http://${entry}`);
      if (entryUrl.hostname !== hostUrl.hostname) return false;
      return entryUrl.port === '' || entryUrl.port === hostUrl.port;
    } catch { return false; }
  });
}

/**
 * 取本次运行的信任 authority 名单，跨 dsh 版本兜底（见 apply 内的注释）。
 * 三个出处都只是「读」：本插件不往名单里写，写名单是 dsh-plugin-remote 之类部署插件的职责。
 * @returns 去重后的 authority 字面量数组（可能为空）。
 */
function trustedHostsOf(ctx) {
  const sources = [
    ctx.get('connection')?.trustedHosts,   // 0.2.1+
    ctx.get('webRuntime')?.trustedHosts,   // ≤0.2.0
    ctx.get('webStartup')?.trustedHosts,   // 命令行 --trusted-host 原值
  ];
  const seen = new Set();
  for (const list of sources) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) if (typeof entry === 'string' && entry !== '') seen.add(entry);
  }
  return [...seen];
}

/**
 * /api 信任围栏：Host 必须是回环、监听地址本身、或名单内的 authority；
 * 且不接受跨站顶层导航（Sec-Fetch-Site: cross-site），带 Origin 时还要求同主机名。
 * @param request - 传入的 HTTP 请求（读 Host / Sec-Fetch-Site / Origin 头）。
 * @param trustedHosts - 额外接受的 authority（`host` 或 `host:port`）。
 * @param bindHost - webServer 的绑定地址；dsh 自己的 /api 围栏同样额外放行它，
 *   这样用 IP 直连面板时不会因为没有域名而 403。传空则只看回环与名单。
 * @returns 是否放行。
 */
function isTrustedApiRequest(request, trustedHosts, bindHost) {
  const host = request.headers['host'];
  if (typeof host !== 'string' || host === '') return false;
  let hostUrl;
  try { hostUrl = new URL(`http://${host}`); } catch { return false; }
  if (!isLoopbackHostname(hostUrl.hostname) && !isBindAddress(hostUrl, bindHost) && !isTrustedAuthority(hostUrl, trustedHosts)) return false;
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers['origin'];
  if (origin === undefined || origin === '') return true;
  try { return new URL(origin).hostname === hostUrl.hostname; } catch { return false; }
}

/**
 * 请求的 Host 是否就是监听地址本身。
 * 用 URL 归一化两侧，才能让 IPv6 的 `[::1]` 与 `::1` 两种写法、以及大小写不同的域名
 * 走同一套比较；端口不参与（绑定的是地址，不是某个对外端口）。
 * @param hostUrl - 由请求 Host 头解析出的 URL。
 * @param bindHost - webServer 的绑定地址。
 * @returns 是否命中监听地址。
 */
function isBindAddress(hostUrl, bindHost) {
  if (typeof bindHost !== 'string' || bindHost === '') return false;
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(bindHost) ? bindHost : `http://${bindHost}`).hostname === hostUrl.hostname;
  } catch { return false; }
}

/* ───────────────────────── Helpers ────────────────────────────────── */

async function openBrowser(url) {
  const { spawn } = await import('node:child_process');
  const platform = process.platform;
  const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'start' : 'xdg-open';
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [url], { stdio: 'ignore', detached: true, shell: platform === 'win32' });
    child.once('error', reject);
    child.once('spawn', () => resolve());
  });
}

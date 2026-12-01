/**
 * 太湖统一认证 OAuth 2.1 客户端（RFC 9728 resource indicator + PKCE S256 + DCR）。
 *
 * 这套实现参考了 dsh-mcp-connector（MIT）的 oauth.js，独立成库以便插件独立分发：
 * 1. discoverProtectedResource — 从 MCP 端点的 401 WWW-Authenticate 发现授权服务器
 * 2. discoverServerMetadata    — 拉取授权服务器元数据（authorize/token/DCR 端点）
 * 3. registerClient            — 动态客户端注册（DCR），太湖支持 token_endpoint_auth_method=none（公钥客户端）
 * 4. pkcePair / generateState / buildAuthorizeUrl / exchangeCode / refreshAccessToken
 * 5. extractTokenResources    — 从 JWT access token 解析已授权资源（可选）
 *
 * 所有 token / client_secret 只在本机内存与凭据文件中流转，绝不进日志。
 */

const DEFAULT_SCOPE = 'openid profile offline offline_access';

import { createHash, getRandomValues } from 'node:crypto';

/** 幂等 encode：返回 base64url 无 padding */
export function base64url(input) {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** 生成 43~128 字符的 PKCE verifier（RFC 7636） */
export function pkcePair() {
  const bytes = new Uint8Array(64);
  getRandomValues(bytes);
  const verifier = base64url(bytes);
  const challenge = base64url(createHash('sha256').update(verifier, 'utf8').digest());
  return { verifier, challenge, method: 'S256' };
}

/** 生成随机 state（防 CSRF） */
export function generateState() {
  const bytes = new Uint8Array(24);
  getRandomValues(bytes);
  return base64url(bytes);
}

/** URL 安全解析：把 metadata 里的相对路径补全到 issuer */
function resolveUrl(issuer, pathOrUrl) {
  if (!pathOrUrl) return undefined;
  try {
    return new URL(pathOrUrl, issuer.endsWith('/') ? issuer : issuer + '/').href;
  } catch {
    return undefined;
  }
}

/**
 * 发现受保护资源：请求 MCP 端点，从 401 的 WWW-Authenticate: Bearer resource_metadata=...
 * 拉取 protected-resource 元数据，得到 authorization_servers 与 resource。
 */
export async function discoverProtectedResource(streamUrl, timeoutMs = 15_000) {
  const probe = await fetch(streamUrl, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json' },
  });
  const challenge = probe.headers.get('www-authenticate') ?? '';
  const match = /resource_metadata="([^"]+)"/.exec(challenge);
  if (!match) {
    // 有的网关不返回 401，直接可达（无需鉴权）——返回空授权服务器
    if (probe.ok) return { authorizationServers: [], resource: streamUrl };
    throw new Error(`Taihu OAuth: 端点未返回 resource_metadata (HTTP ${probe.status})`);
  }
  const metaUrl = match[1];
  const res = await fetch(metaUrl, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Taihu OAuth: 拉取 protected resource 元数据失败 HTTP ${res.status}`);
  const meta = await res.json();
  return {
    authorizationServers: Array.isArray(meta.authorization_servers) ? meta.authorization_servers : [],
    resource: meta.resource ?? streamUrl,
    bearerMethods: meta.bearer_methods_supported,
    scopes: meta.resource_scopes,
  };
}

/** 拉取授权服务器元数据（RFC 8414 discovery） */
export async function discoverServerMetadata(issuer, timeoutMs = 15_000) {
  const candidates = [
    `${issuer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`,
    issuer.endsWith('/') ? issuer : issuer + '/',
  ];
  let lastError;
  for (const url of candidates) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const meta = await res.json();
      if (!meta.authorization_endpoint || !meta.token_endpoint) continue;
      return {
        issuer,
        authorizationEndpoint: resolveUrl(issuer, meta.authorization_endpoint),
        tokenEndpoint: resolveUrl(issuer, meta.token_endpoint),
        registrationEndpoint: resolveUrl(issuer, meta.registration_endpoint),
        revocationEndpoint: resolveUrl(issuer, meta.revocation_endpoint),
        pushedAuthorizationRequestEndpoint: resolveUrl(issuer, meta.pushed_authorization_request_endpoint),
        codeChallengeMethodsSupported: meta.code_challenge_methods_supported ?? [],
        tokenEndpointAuthMethodsSupported: meta.token_endpoint_auth_methods_supported ?? [],
        responseTypesSupported: meta.response_types_supported ?? [],
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Taihu OAuth: 授权服务器元数据发现失败 (${issuer}): ${lastError?.message ?? 'not found'}`);
}

/**
 * 动态客户端注册（RFC 7591）。太湖认证服务器 token_endpoint_auth_methods_supported=["none"]，
 * 注册时传 token_endpoint_auth_method=none 即为公钥客户端，返回 client_id（无 secret）。
 */
export async function registerClient(registrationEndpoint, {
  clientName,
  redirectUris,
  scope = DEFAULT_SCOPE,
  tokenEndpointAuthMethod = 'none',
  timeoutMs = 15_000,
  extra = {},
}) {
  const body = {
    client_name: clientName,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: tokenEndpointAuthMethod,
    scope,
    ...extra,
  };
  const res = await fetch(registrationEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Taihu OAuth: 动态客户端注册失败 HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  if (!data.client_id) throw new Error('Taihu OAuth: 注册响应缺少 client_id');
  return {
    clientId: data.client_id,
    clientSecret: data.client_secret, // none 模式通常没有
    clientSecretExpiresAt: data.client_secret_expires_at ?? 0,
    tokenEndpointAuthMethod: data.token_endpoint_auth_method ?? tokenEndpointAuthMethod,
  };
}

/** 构造授权 URL（authorization code + PKCE S256 + resource indicator） */
export function buildAuthorizeUrl(metadata, {
  clientId,
  redirectUri,
  state,
  challenge,
  challengeMethod = 'S256',
  resource,
  scope = DEFAULT_SCOPE,
  extra = {},
}) {
  const url = new URL(metadata.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', challengeMethod);
  url.searchParams.set('scope', scope);
  if (resource) url.searchParams.set('resource', resource);
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  return url.href;
}

/** 用授权码换 token */
export async function exchangeCode(tokenEndpoint, {
  clientId,
  clientSecret,
  tokenEndpointAuthMethod = 'none',
  code,
  redirectUri,
  codeVerifier,
  resource,
  scope = DEFAULT_SCOPE,
  timeoutMs = 15_000,
}) {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  if (scope) params.set('scope', scope);
  if (resource) params.set('resource', resource);

  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (tokenEndpointAuthMethod === 'client_secret_basic') {
    headers.Authorization = `Basic ${base64url(`${clientId}:${clientSecret ?? ''}`)}`;
  } else {
    params.set('client_id', clientId);
    if (clientSecret && tokenEndpointAuthMethod === 'client_secret_post') params.set('client_secret', clientSecret);
  }

  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers,
    body: params.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Taihu OAuth: token 交换失败 HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

/** 刷新 access token（太湖 scope 含 offline/offline_access，支持 refresh_token） */
export async function refreshAccessToken(tokenEndpoint, {
  clientId,
  clientSecret,
  tokenEndpointAuthMethod = 'none',
  refreshToken,
  resource,
  scope,
  timeoutMs = 15_000,
}) {
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  if (scope) params.set('scope', scope);
  if (resource) params.set('resource', resource);

  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
  if (tokenEndpointAuthMethod === 'client_secret_basic') {
    headers.Authorization = `Basic ${base64url(`${clientId}:${clientSecret ?? ''}`)}`;
  } else {
    params.set('client_id', clientId);
    if (clientSecret && tokenEndpointAuthMethod === 'client_secret_post') params.set('client_secret', clientSecret);
  }

  const res = await fetch(tokenEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers,
    body: params.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Taihu OAuth: token 刷新失败 HTTP ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

/** 解析 access token 的到期时间（JWT exp 或 OAuth 响应里的 expires_in） */
export function tokenExpiry(tokenResponse, now = Date.now()) {
  const exp = tokenResponse.expires_in ? now + tokenResponse.expires_in * 1000 : 0;
  // 尝试从 JWT payload 读 exp（更精确）
  if (tokenResponse.access_token) {
    const parts = String(tokenResponse.access_token).split('.');
    if (parts.length === 3) {
      try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (typeof payload.exp === 'number') {
          const jwtExp = payload.exp * 1000;
          return exp ? Math.min(exp, jwtExp) : jwtExp;
        }
      } catch { /* 非 JWT，忽略 */ }
    }
  }
  return exp;
}

/** 从 access token 提取已授权资源（可选；非 JWT 返回 null 表示 fallback 全部） */
export function extractTokenResources(accessToken) {
  if (!accessToken) return null;
  const parts = String(accessToken).split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const resources = payload.resource ?? payload.rs ?? payload.aud;
    if (Array.isArray(resources)) return resources;
    if (typeof resources === 'string') return [resources];
    return null;
  } catch {
    return null;
  }
}

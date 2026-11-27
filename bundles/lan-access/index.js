/**
 * @local/dsh-lan-access — let a phone reach this machine's DSH Web UI over a
 * private network, behind HTTP Basic Auth.
 *
 * Background. The desktop app starts DSH's Web app with `--host 127.0.0.1
 * --port 0`, so the UI only exists on the machine itself, on a port the OS
 * picks at launch. A phone on the same network (for example over a corporate
 * VPN) has nothing to connect to, and pointing a plain reverse proxy at the
 * loopback port does not work either: DSH decides "is this the owner?" from the
 * `Host` header, and several plugins additionally require a loopback peer
 * address *and* a loopback `Host`.
 *
 * This plugin adds a second listener bound to the private address. It
 * authenticates the client, then hands the request to DSH's own listener in
 * loopback shape — so every existing fence accepts it unchanged. Nothing is
 * added to a trust list, and no plugin-specific path exceptions are needed.
 *
 * @module @local/dsh-lan-access
 */

import { buildClientScript } from './lib/client-script.js'
import { createAuthenticator } from './lib/auth.js'
import { createInnerAuth } from './lib/inner-auth.js'
import { createLanListener } from './lib/listener.js'
import { localIPv4Addresses, urlHost } from './lib/net.js'

/** Stable cordis plugin name. */
export const name = 'lan-access'

/** Services that must be ready before the listener can resolve its upstream. */
export const inject = ['webServer', 'connection']

/** Defaults; every value can be overridden from the profile patch layer. */
const DEFAULTS = {
  /** Bind address. `0.0.0.0` keeps working when DHCP hands out a new address. */
  listenHost: '0.0.0.0',
  /** Fixed port the phone uses. */
  listenPort: 7788,
  /** `{ username, password }`. No default: without it the listener stays off. */
  basicAuth: undefined,
  /** Exact peer addresses allowed to reach the port. Empty means any. */
  allowedClients: [],
  /** Session cookie lifetime in days. */
  sessionDays: 30,
  /** Realm shown in the browser's login prompt. */
  realm: 'DSH',
  /** Failed attempts per client before a cool-down. */
  maxFailures: 10,
  /** Window the failure counter decays over, in milliseconds. */
  failureWindowMs: 60_000,
  /** Cool-down length once the failure limit is hit, in milliseconds. */
  blockMs: 300_000,
  /** Print the one-time login URL, which carries the process launch token. */
  printLoginUrl: true,
}

/**
 * Mount the plugin.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Partial<typeof DEFAULTS>} [config]
 */
export function apply(ctx, config) {
  const resolved = {
    listenHost: String(config?.listenHost ?? DEFAULTS.listenHost).trim(),
    listenPort: Number(config?.listenPort ?? DEFAULTS.listenPort),
    basicAuth: config?.basicAuth,
    allowedClients: Array.isArray(config?.allowedClients) ? config.allowedClients.map(String) : DEFAULTS.allowedClients,
    sessionDays: Number(config?.sessionDays ?? DEFAULTS.sessionDays),
    realm: String(config?.realm ?? DEFAULTS.realm),
    maxFailures: Number(config?.maxFailures ?? DEFAULTS.maxFailures),
    failureWindowMs: Number(config?.failureWindowMs ?? DEFAULTS.failureWindowMs),
    blockMs: Number(config?.blockMs ?? DEFAULTS.blockMs),
    printLoginUrl: config?.printLoginUrl ?? DEFAULTS.printLoginUrl,
  }

  const username = typeof resolved.basicAuth?.username === 'string' ? resolved.basicAuth.username : ''
  const password = typeof resolved.basicAuth?.password === 'string' ? resolved.basicAuth.password : ''

  // A half-configured row must be loud: a silent no-op here looks exactly like
  // "the network is blocking me" from the phone.
  if (username === '' || password === '') {
    console.warn(
      'lan-access: 未配置 basicAuth.username / basicAuth.password —— 局域网监听不会启动。' +
        '请在 profile 的用户补丁层里给 id: lan-access 配上这两项。',
    )
    return
  }
  if (!Number.isSafeInteger(resolved.listenPort) || resolved.listenPort <= 0 || resolved.listenPort > 65535) {
    console.warn(`lan-access: listenPort ${JSON.stringify(resolved.listenPort)} 不是合法端口，局域网监听不会启动。`)
    return
  }
  if (resolved.listenHost === '') {
    console.warn('lan-access: listenHost 为空，局域网监听不会启动。')
    return
  }

  const auth = createAuthenticator({
    username,
    password,
    realm: resolved.realm,
    sessionMs: Math.max(1, resolved.sessionDays) * 24 * 60 * 60 * 1000,
    maxFailures: resolved.maxFailures,
    failureWindowMs: resolved.failureWindowMs,
    blockMs: resolved.blockMs,
  })

  /**
   * Where DSH itself listens. Read lazily: `port` is undefined until the Web
   * app binds, and the plugin may load first.
   * @returns {{ host: string, port: number | undefined }}
   */
  const upstream = () => {
    // 0.2.1 onward accepts only a concrete interface literal, so the configured
    // host *is* the address to connect to. Fall back to loopback if absent.
    const host = typeof ctx.webServer?.host === 'string' && ctx.webServer.host !== '' ? ctx.webServer.host : '127.0.0.1'
    return { host: host.replace(/%.*$/, ''), port: ctx.webServer?.port }
  }

  const listener = createLanListener({
    listenHost: resolved.listenHost,
    listenPort: resolved.listenPort,
    auth,
    upstream,
    innerAuth: createInnerAuth(() => {
      const { host, port } = upstream()
      if (port === undefined) return undefined
      return ctx.connection?.authenticatedUrl?.(`http://${urlHost(host)}:${String(port)}/`)
    }),
    allowedClients: resolved.allowedClients,
    log: (message) => console.log(message),
  })

  let disposed = false
  let listening = false

  ctx.effect(
    () => {
      void listener
        .listen()
        .then(() => {
          if (disposed) {
            void listener.close()
            return
          }
          listening = true
          report(ctx, listener, { ...resolved, username })
        })
        .catch((error) => {
          const code = /** @type {{ code?: string }} */ (error).code
          console.warn(
            `lan-access: 无法监听 ${resolved.listenHost}:${String(resolved.listenPort)}（${code ?? String(error)}）—— ` +
              '手机无法访问。常见原因：端口被占用，或换绑地址后上一实例尚未释放。',
          )
        })
      return () => {
        disposed = true
        if (listening) console.log(`lan-access: 已关闭 ${resolved.listenHost}:${String(resolved.listenPort)}`)
        return listener.close()
      }
    },
    'lan-access: 局域网监听',
  )

  // Front-end fix-ups (ownsHost, crypto.randomUUID) for the LAN origin.
  const script = buildClientScript({ lanOrigin: `${resolved.listenHost}:${String(resolved.listenPort)}` })
  ctx.effect(
    () =>
      ctx.on('webserver/index-inject', (table) => {
        table.push({ kind: 'script', placement: 'head', text: script })
      }),
    'lan-access: 前端注入',
  )
}

/**
 * Print the addresses a phone can actually try, plus the one-time login URL.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<typeof createLanListener>} listener
 * @param {{ listenHost: string, listenPort: number, printLoginUrl: boolean, username: string }} options
 */
function report(ctx, listener, options) {
  const bound = listener.address()
  const port = bound?.port ?? options.listenPort
  const wildcard = bound === undefined || bound.host === '0.0.0.0' || bound.host === '::'

  const entries = localIPv4Addresses()
  /** @type {string[]} */
  const hosts = []
  if (!wildcard) hosts.push(bound.host)
  else for (const entry of entries) hosts.push(entry.address)
  if (hosts.length === 0) hosts.push(urlHost(options.listenHost))

  console.log(`lan-access: 局域网入口已开启，Basic Auth 用户 ${options.username}`)
  for (const host of hosts) {
    const entry = entries.find((item) => item.address === host)
    const note = entry === undefined ? '' : entry.virtual ? `（${entry.iface}，虚拟网卡）` : `（${entry.iface}）`
    console.log(`lan-access:   http://${host}:${String(port)}/${note}`)
  }

  if (!options.printLoginUrl) return
  try {
    const tokenUrl = ctx.connection.authenticatedUrl(`http://127.0.0.1:${String(ctx.webServer.port)}/`)
    const token = new URL(tokenUrl).searchParams.get('token')
    // Optional fallback. The listener redeems this token itself, so a phone
    // normally only needs the Basic Auth password; this URL helps when the
    // redemption path is unavailable.
    if (token !== null) console.log(`lan-access: 备用登录（令牌）http://${hosts[0]}:${String(port)}/?token=${token}`)
  } catch {
    /* Without the token the Basic Auth path still works. */
  }
}

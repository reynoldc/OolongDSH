/**
 * The LAN listener: a second HTTP server, owned by this plugin, that binds a
 * private-network address and answers every request by gating it behind Basic
 * Auth and then forwarding it to DSH's own listener in loopback shape.
 *
 * It is a separate server rather than a route on DSH's listener because the
 * desktop app binds `127.0.0.1` on an OS-assigned port before this plugin ever
 * loads. Widening that bind would mean changing how DSH starts; adding a port
 * that closes when the plugin unloads is reversible.
 *
 * @module @local/dsh-lan-access/listener
 */

import { createServer } from 'node:http'

import { firstHeader } from './auth.js'
import { forwardHttp, forwardUpgrade } from './forward.js'
import { normalizeClientIp } from './net.js'

/**
 * Create (but do not start) the LAN listener.
 *
 * @param {object} options
 * @param {string} options.listenHost bind literal, e.g. `0.0.0.0` or `10.30.154.16`
 * @param {number} options.listenPort
 * @param {ReturnType<typeof import('./auth.js').createAuthenticator>} options.auth
 * @param {() => { host: string, port: number | undefined }} options.upstream
 * @param {ReturnType<typeof import('./inner-auth.js').createInnerAuth>} [options.innerAuth]
 *   supplies the process-owned DSH session cookie; without it the client's own
 *   cookie is forwarded and the `?token=` login flow is required
 * @param {readonly string[]} [options.allowedClients] exact peer addresses; empty means any
 * @param {(message: string) => void} [options.log]
 * @returns {{
 *   server: import('node:http').Server,
 *   listen: () => Promise<void>,
 *   close: () => Promise<void>,
 *   address: () => { host: string, port: number } | undefined,
 * }}
 */
export function createLanListener(options) {
  const { listenHost, listenPort, auth, upstream, innerAuth, allowedClients = [], log = () => {} } = options
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set()

  /**
   * Resolve a client address and decide whether the allowlist admits it.
   * @param {string} ip
   * @returns {{ allowed: boolean, ip: string }}
   */
  function admit(ip) {
    if (allowedClients.length === 0) return { allowed: true, ip }
    return { allowed: allowedClients.includes(ip), ip }
  }

  /**
   * Shared gate for HTTP and upgrade requests.
   * @param {import('node:http').IncomingMessage} req
   * @returns {{ ok: true, setCookie?: string, ip: string } | { ok: false, status: number, headers: Record<string, string> }}
   */
  function gate(req) {
    const ip = normalizeClientIp(req.socket.remoteAddress)
    const admitted = admit(ip)
    if (!admitted.allowed) {
      return {
        ok: false,
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      }
    }
    const verdict = auth.check(req.headers, ip)
    if (verdict.ok) return { ok: true, setCookie: verdict.setCookie, ip }
    if (verdict.status === 429) {
      const seconds = Math.ceil((verdict.retryAfterMs ?? 1000) / 1000)
      return {
        ok: false,
        status: 429,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'retry-after': String(seconds),
        },
      }
    }
    auth.registerFailure(ip)
    return { ok: false, status: 401, headers: auth.challenge() }
  }

  /**
   * Reach DSH's listener, or answer 503 while it has no port yet.
   * @returns {{ host: string, port: number } | undefined}
   */
  function resolveUpstream() {
    const target = upstream()
    if (target.port === undefined || !Number.isSafeInteger(target.port) || target.port <= 0) return undefined
    return { host: target.host, port: target.port }
  }

  /**
   * The cookie header to present upstream: the client's own cookies, with any
   * DSH session cookie replaced by the process-owned one.
   * @param {import('node:http').IncomingMessage} req
   * @returns {Promise<string | undefined>}
   */
  async function upstreamCookie(req) {
    const clientCookie = firstHeader(req.headers.cookie)
    if (innerAuth === undefined) return clientCookie
    const session = await innerAuth.ready()
    return innerAuth.merge(clientCookie, session)
  }

  const server = createServer((req, res) => {
    const verdict = gate(req)
    if (!verdict.ok) {
      res.writeHead(verdict.status, verdict.headers)
      res.end(verdict.status === 401 ? 'lan-access: authentication required\n' : 'lan-access: denied\n')
      return
    }
    const target = resolveUpstream()
    if (target === undefined) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('lan-access: DSH listener is not bound yet\n')
      return
    }
    void upstreamCookie(req).then((cookie) => {
      if (res.destroyed) return
      forwardHttp(req, res, {
        ...target,
        cookie,
        extraSetCookie: verdict.setCookie,
        onUnauthorized: () => innerAuth?.invalidate(),
      })
    })
  })

  server.on('upgrade', (req, socket, head) => {
    const verdict = gate(req)
    const target = verdict.ok ? resolveUpstream() : undefined
    if (!verdict.ok || target === undefined) {
      const status = verdict.ok ? 503 : verdict.status
      const reason = status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 429 ? 'Too Many Requests' : 'Service Unavailable'
      socket.write(`HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      socket.destroy()
      return
    }
    void upstreamCookie(req).then((cookie) => {
      if (socket.destroyed) return
      forwardUpgrade(req, socket, head, { ...target, cookie })
    })
  })

  // Track sockets so `close` can actually free the port: a keep-alive
  // connection would otherwise hold the listening socket open past unload.
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => {
      sockets.delete(socket)
    })
  })

  return {
    server,

    /**
     * Bind, retrying briefly on EADDRINUSE: a profile config change unloads and
     * re-applies this plugin, and the old listening socket can still be closing.
     * @returns {Promise<void>}
     */
    async listen() {
      let attempt = 0
      for (;;) {
        try {
          await new Promise((resolve, reject) => {
            const onError = (error) => {
              server.removeListener('listening', onListening)
              reject(error)
            }
            const onListening = () => {
              server.removeListener('error', onError)
              resolve()
            }
            server.once('error', onError)
            server.once('listening', onListening)
            server.listen(listenPort, listenHost)
          })
          return
        } catch (error) {
          const code = /** @type {{ code?: string }} */ (error).code
          if (code !== 'EADDRINUSE' || attempt >= 10) throw error
          attempt += 1
          log(`lan-access: ${listenHost}:${String(listenPort)} busy, retrying (${String(attempt)}/10)`)
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
      }
    },

    /**
     * Stop accepting, then drop every live connection (including WebSockets).
     * @returns {Promise<void>}
     */
    close() {
      return new Promise((resolve) => {
        try {
          server.close(() => resolve())
        } catch {
          resolve()
          return
        }
        for (const socket of sockets) socket.destroy()
        sockets.clear()
        // A server that never listened resolves immediately; guard the timer so
        // unload cannot hang on a stuck socket.
        setTimeout(resolve, 1000).unref?.()
      })
    },

    /** @returns {{ host: string, port: number } | undefined} */
    address() {
      const info = server.address()
      if (info === null || typeof info === 'string') return undefined
      return { host: info.address, port: info.port }
    },
  }
}

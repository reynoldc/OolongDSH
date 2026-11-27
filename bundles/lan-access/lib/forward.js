/**
 * Forwarding core: take a request that reached the LAN listener and present it
 * to DSH's own listener as if it came from the machine itself.
 *
 * Why reshape instead of transparently proxying:
 *
 *   DSH decides "is this the local owner?" from the `Host` header
 *   (`isTrustedApiRequest`) and several plugins additionally require a loopback
 *   `Host` *and* a loopback peer address. A plain reverse proxy forwards the
 *   LAN `Host`, so every one of those fences rejects the request — which is
 *   exactly the problem nginx deployments work around by widening the trust
 *   list. Because this listener lives inside the DSH process, it can instead
 *   rewrite `Host`/`Origin` to the loopback authority and let the request look
 *   like a local browser request. Nothing has to be trusted more than before.
 *
 * Consequences worth knowing:
 *   - The browser-session cookie is minted and verified against the same
 *     loopback authority, so it survives the rewrite. The browser stores it under
 *     the LAN authority and sends it back; we pass it through untouched.
 *   - `X-Forwarded-*` is never added. DSH does not read it, and some plugins
 *     reject any request that carries a forwarding trace.
 *   - The caller's `Authorization` header is dropped: it is the listener's Basic
 *     Auth credential and must not travel further.
 *
 * @module @local/dsh-lan-access/forward
 */

import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'

import { authorityOf } from './net.js'

/** Hop-by-hop headers, which belong to one connection and are never forwarded. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/**
 * Request headers that must not reach the upstream listener.
 * @type {Set<string>}
 */
const DROP_REQUEST_HEADERS = new Set([...HOP_BY_HOP, 'authorization', 'host', 'origin', 'referer'])

/**
 * Whether a header is a proxy trace. Some plugins reject any request that
 * carries one (`dshmarket` answers 403 to a restart request that has
 * `X-Forwarded-For`), so a client-supplied trace must not survive the hop.
 * @param {string} name lower-case header name
 * @returns {boolean}
 */
export function isForwardingTrace(name) {
  return name === 'forwarded' || name === 'x-real-ip' || name.startsWith('x-forwarded-')
}

/**
 * Build the header set for the upstream request.
 *
 * Everything not dropped is copied verbatim — `content-length`, `content-type`,
 * `accept-encoding`, the `sec-fetch-*` hints — except `cookie`, which the caller
 * supplies: the client's DSH session cookie is bound to the LAN authority and
 * would fail upstream, so it is replaced by the process-owned one while any
 * unrelated cookie the page set is kept.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {string} authority loopback `host:port`
 * @param {string | undefined} cookie cookie header to send upstream
 * @returns {Record<string, string | string[]>}
 */
export function upstreamHeaders(req, authority, cookie) {
  /** @type {Record<string, string | string[]>} */
  const headers = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (DROP_REQUEST_HEADERS.has(name)) continue
    if (isForwardingTrace(name)) continue
    headers[name] = value
  }
  headers.host = authority
  headers.origin = `http://${authority}`
  headers['sec-fetch-site'] = 'same-origin'
  if (cookie === undefined) delete headers.cookie
  else headers.cookie = cookie
  return headers
}

/**
 * Build the header set for a WebSocket handshake sent upstream.
 *
 * The handshake is written by hand rather than through `http.request` so the
 * original `Sec-WebSocket-*` values survive byte for byte; a subprotocol
 * mismatch would otherwise close the socket after a successful upgrade.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {string} authority
 * @returns {string}
 */
export function upgradeHandshake(req, authority, cookie) {
  const lines = [
    `GET ${req.url ?? '/'} HTTP/1.1`,
    `Host: ${authority}`,
    `Origin: http://${authority}`,
    // Written explicitly rather than copied: `connection` and `upgrade` are
    // hop-by-hop and get dropped by the loop below, and without them the
    // upstream answers a plain 200 instead of switching protocols.
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-Fetch-Site: same-origin',
  ]
  if (cookie !== undefined) lines.push(`Cookie: ${cookie}`)
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase()
    if (HOP_BY_HOP.has(lower)) continue
    if (lower === 'authorization' || lower === 'host' || lower === 'origin' || lower === 'referer') continue
    if (lower === 'cookie') continue
    if (isForwardingTrace(lower)) continue
    if (value === undefined) continue
    const text = Array.isArray(value) ? value.join(', ') : value
    lines.push(`${name}: ${text}`)
  }
  return `${lines.join('\r\n')}\r\n\r\n`
}

/**
 * Stream one HTTP request to the upstream listener and stream the answer back.
 *
 * Response headers are copied except hop-by-hop ones; `set-cookie` is kept,
 * which is what makes the login redirect work end to end. `content-encoding`
 * survives with the body, so gzip/br responses stay readable.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ host: string, port: number, cookie?: string, extraSetCookie?: string, onUnauthorized?: () => void }} target
 */
export function forwardHttp(req, res, target) {
  const authority = authorityOf(target.host, target.port)
  const headers = upstreamHeaders(req, authority, target.cookie)

  const upstream = httpRequest(
    { host: target.host, port: target.port, path: req.url ?? '/', method: req.method, headers },
    (upstreamRes) => {
      // The process session expired or the credential store was reset: drop it
      // and let the next request redeem a fresh one.
      if (upstreamRes.statusCode === 401 && target.cookie !== undefined) target.onUnauthorized?.()
      /** @type {Record<string, string | string[]>} */
      const out = {}
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue
        if (HOP_BY_HOP.has(name)) continue
        out[name] = value
      }
      // Remember the Basic Auth exchange on the browser side too, so a
      // WebSocket handshake and later page loads do not depend on the browser
      // caching credentials.
      if (target.extraSetCookie !== undefined) {
        const existing = out['set-cookie']
        out['set-cookie'] = existing === undefined ? [target.extraSetCookie] : [...asArray(existing), target.extraSetCookie]
      }
      res.writeHead(upstreamRes.statusCode ?? 502, out)
      upstreamRes.pipe(res)
      upstreamRes.on('error', () => {
        res.destroy()
      })
    },
  )

  upstream.on('error', () => {
    if (res.headersSent) {
      res.destroy()
      return
    }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('lan-access: DSH listener did not answer\n')
  })

  // A client that goes away must not leave the upstream request open.
  req.on('error', () => {
    upstream.destroy()
  })
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy()
  })
  req.pipe(upstream)
}

/**
 * Rebuild one WebSocket handshake against the upstream listener and splice the
 * two sockets together once it succeeds.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:stream').Duplex} socket
 * @param {Buffer} head bytes already read past the handshake
 * @param {{ host: string, port: number, cookie?: string }} target
 */
export function forwardUpgrade(req, socket, head, target) {
  const authority = authorityOf(target.host, target.port)
  const upstream = connectTo(target.port, target.host)

  // Half-open tunnels leave a phone's long-lived socket frozen for minutes;
  // keep-alive probes tear both legs down on the first real gap so the client
  // reconnects instead of waiting.
  socket.setKeepAlive(true, 20_000)
  upstream.setKeepAlive(true, 20_000)

  let settled = false
  const tearDown = () => {
    upstream.destroy()
    socket.destroy()
  }
  upstream.on('error', tearDown)
  socket.on('error', tearDown)
  upstream.on('close', () => {
    socket.destroy()
  })
  socket.on('close', () => {
    upstream.destroy()
  })

  let buffered = Buffer.alloc(0)
  upstream.on('data', (chunk) => {
    if (settled) return
    buffered = Buffer.concat([buffered, chunk])
    const end = buffered.indexOf('\r\n\r\n')
    if (end === -1) {
      // A handshake answer is small; anything larger is not one.
      if (buffered.length > 64 * 1024) tearDown()
      return
    }
    settled = true
    upstream.removeAllListeners('data')
    socket.write(buffered.subarray(0, end + 4))
    const rest = buffered.subarray(end + 4)
    if (rest.length > 0) socket.write(rest)
    if (head.length > 0) upstream.write(head)
    socket.pipe(upstream)
    upstream.pipe(socket)
  })

  upstream.on('connect', () => {
    upstream.write(upgradeHandshake(req, authority, target.cookie))
  })
}

/**
 * `net.connect` kept behind a named helper so the module reads the same at both
 * call sites.
 * @param {number} port
 * @param {string} host
 * @returns {import('node:net').Socket}
 */
function connectTo(port, host) {
  return connect(port, host)
}

/**
 * @param {string | string[]} value
 * @returns {string[]}
 */
function asArray(value) {
  return Array.isArray(value) ? value : [value]
}

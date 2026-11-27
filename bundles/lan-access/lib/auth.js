/**
 * HTTP Basic Auth for the LAN listener, plus a signed session cookie so that
 * WebSocket handshakes and EventSource reconnects authenticate without the
 * browser re-prompting (some browsers do not attach cached Basic credentials
 * to a WebSocket handshake).
 *
 * The cookie is not a second credential store: its HMAC key is derived from the
 * configured password, so rotating the password invalidates every issued
 * cookie, and the expiry is inside the signed payload.
 *
 * @module @local/dsh-lan-access/auth
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Default session cookie name. */
export const COOKIE_NAME = 'dsh-lan-session'

/** Cookie payload version, so a future format change cannot replay an old cookie. */
const COOKIE_VERSION = 'v1'

/**
 * Fixed-length digest so `timingSafeEqual` never sees unequal lengths
 * (it throws instead of returning false, which would leak through the throw).
 * @param {string} value
 * @returns {Buffer}
 */
function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest()
}

/**
 * Compare two secrets without leaking length or prefix through timing.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function secretEquals(a, b) {
  return timingSafeEqual(digest(a), digest(b))
}

/**
 * Read one cookie value out of a `Cookie` header.
 * @param {string | undefined} header
 * @param {string} name
 * @returns {string | undefined}
 */
export function readCookie(header, name) {
  if (typeof header !== 'string' || header === '') return undefined
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at === -1) continue
    if (part.slice(0, at).trim() !== name) continue
    const value = part.slice(at + 1).trim()
    return value === '' ? undefined : value
  }
  return undefined
}

/**
 * Decode an `Authorization: Basic` header. Split on the first colon only:
 * a password may legally contain colons.
 * @param {string | undefined} header
 * @returns {{ username: string, password: string } | undefined}
 */
export function decodeBasic(header) {
  if (typeof header !== 'string') return undefined
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header)
  if (match === null) return undefined
  let decoded
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf8')
  } catch {
    return undefined
  }
  const at = decoded.indexOf(':')
  if (at === -1) return undefined
  return { username: decoded.slice(0, at), password: decoded.slice(at + 1) }
}

/**
 * Create the authenticator used by the listener.
 *
 * @param {object} options
 * @param {string} options.username
 * @param {string} options.password
 * @param {string} [options.realm] shown in the browser's login prompt
 * @param {string} [options.cookieName]
 * @param {number} [options.sessionMs] cookie lifetime
 * @param {number} [options.maxFailures] failures per client before a cool-down
 * @param {number} [options.failureWindowMs] window the failure counter decays over
 * @param {number} [options.blockMs] cool-down once `maxFailures` is reached
 * @returns {{
 *   realm: string,
 *   cookieName: string,
 *   check: (headers: Record<string, string | string[] | undefined>, clientIp: string) => { ok: true, setCookie?: string } | { ok: false, status: 401 | 429, retryAfterMs?: number },
 *   challenge: () => Record<string, string>,
 *   registerFailure: (clientIp: string) => void,
 * }}
 */
export function createAuthenticator(options) {
  const username = String(options.username ?? '')
  const password = String(options.password ?? '')
  const realm = String(options.realm ?? 'DSH')
  const cookieName = String(options.cookieName ?? COOKIE_NAME)
  const sessionMs = Number.isSafeInteger(options.sessionMs) ? options.sessionMs : 30 * 24 * 60 * 60 * 1000
  const maxFailures = Number.isSafeInteger(options.maxFailures) ? options.maxFailures : 10
  const failureWindowMs = Number.isSafeInteger(options.failureWindowMs) ? options.failureWindowMs : 60_000
  const blockMs = Number.isSafeInteger(options.blockMs) ? options.blockMs : 300_000

  // Derived from the password so every issued cookie dies with it.
  const key = digest(`${COOKIE_VERSION}|${cookieName}|${username}|${password}`)

  /** @type {Map<string, { count: number, since: number, until: number }>} */
  const failures = new Map()

  /**
   * Sign `expiresAt` into a cookie value.
   * @param {number} expiresAt
   * @returns {string}
   */
  function mint(expiresAt) {
    const payload = `${COOKIE_VERSION}|${username}|${String(expiresAt)}`
    const signature = createHmac('sha256', key).update(payload).digest('base64url')
    return `${String(expiresAt)}.${signature}`
  }

  /**
   * Verify a cookie value: correct signature, and not expired.
   * @param {string} value
   * @returns {boolean}
   */
  function verify(value) {
    const at = value.indexOf('.')
    if (at === -1) return false
    const expiresAt = Number(value.slice(0, at))
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false
    return secretEquals(mint(expiresAt), value)
  }

  /** Cookie attributes: scoped to this listener, not readable by page scripts. */
  function serialize(value, expiresAt) {
    const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
    return `${cookieName}=${value}; Max-Age=${String(maxAge)}; Path=/; Expires=${new Date(expiresAt).toUTCString()}; HttpOnly; SameSite=Strict`
  }

  return {
    realm,
    cookieName,

    /** Headers for a 401 that makes a browser show its login prompt. */
    challenge() {
      return {
        'www-authenticate': `Basic realm="${realm.replace(/"/g, '')}", charset="UTF-8"`,
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      }
    },

    /**
     * Decide whether a request may proceed, and whether to hand back a fresh
     * session cookie (after a successful Basic Auth exchange).
     *
     * @param {Record<string, string | string[] | undefined>} headers
     * @param {string} clientIp
     */
    check(headers, clientIp) {
      const now = Date.now()
      const record = failures.get(clientIp)
      if (record !== undefined && record.until > now) {
        return { ok: false, status: 429, retryAfterMs: record.until - now }
      }

      // A valid session cookie is enough, even on a WebSocket handshake.
      const cookie = readCookie(firstHeader(headers.cookie), cookieName)
      if (cookie !== undefined && verify(cookie)) return { ok: true }

      const credentials = decodeBasic(firstHeader(headers.authorization))
      if (credentials === undefined) return { ok: false, status: 401 }
      // Both comparisons run unconditionally so a wrong username and a wrong
      // password cost the same time.
      const userOk = secretEquals(credentials.username, username)
      const passOk = secretEquals(credentials.password, password)
      if (!userOk || !passOk) return { ok: false, status: 401 }

      if (record !== undefined) failures.delete(clientIp)
      const expiresAt = now + sessionMs
      return { ok: true, setCookie: serialize(mint(expiresAt), expiresAt) }
    },

    /**
     * Count one rejected attempt and arm the cool-down once the limit is hit.
     * @param {string} clientIp
     */
    registerFailure(clientIp) {
      const now = Date.now()
      const record = failures.get(clientIp)
      if (record === undefined || now - record.since > failureWindowMs) {
        failures.set(clientIp, { count: 1, since: now, until: 0 })
        return
      }
      record.count += 1
      if (record.count >= maxFailures) {
        record.until = now + blockMs
        record.count = 0
        record.since = now
      }
    },
  }
}

/**
 * `node:http` gives repeated headers as arrays; the two headers we read are
 * singletons in practice, so take the first entry.
 * @param {string | string[] | undefined} value
 * @returns {string | undefined}
 */
export function firstHeader(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return undefined
}

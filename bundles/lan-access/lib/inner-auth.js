/**
 * The process-owned DSH browser session.
 *
 * DSH's `/api` only answers a request that carries its signed browser cookie,
 * and that cookie is minted by exchanging the process launch token at the root
 * URL. A phone has neither: it never saw the launch token, and the token is only
 * printed to a log the desktop app does not keep.
 *
 * So the listener redeems the token itself, exactly the way a browser's first
 * visit does, and attaches the resulting cookie to every forwarded request. The
 * practical effect is that HTTP Basic Auth becomes the only credential a phone
 * needs. The cookie is authority-bound to the loopback authority, which is the
 * authority the listener presents upstream, so it validates.
 *
 * Nothing is persisted: the cookie lives in memory for the life of the plugin,
 * and re-minting is cheap.
 *
 * @module @local/dsh-lan-access/inner-auth
 */

/** Prefix of DSH's signed browser-session cookies. */
const BROWSER_AUTH_COOKIE_PREFIX = 'dsh-auth-'

/**
 * @param {() => string | undefined} resolveLaunchUrl returns the token URL, or undefined when unavailable
 * @param {typeof fetch} [fetchImpl]
 * @returns {{
 *   ready: () => Promise<string | undefined>,
 *   invalidate: () => void,
 *   merge: (clientCookie: string | undefined, session: string | undefined) => string | undefined,
 * }}
 */
export function createInnerAuth(resolveLaunchUrl, fetchImpl = globalThis.fetch) {
  /** @type {string | undefined} */
  let cached
  /** @type {Promise<string | undefined> | undefined} */
  let inflight

  /**
   * Exchange the launch token once and keep the `name=value` pair.
   * @returns {Promise<string | undefined>}
   */
  async function redeem() {
    let url
    try {
      url = resolveLaunchUrl()
    } catch {
      return undefined
    }
    if (url === undefined) return undefined
    try {
      // `manual` on purpose: the answer is a 303 whose only useful part is the
      // Set-Cookie header; following it would lose that header.
      const response = await fetchImpl(url, { redirect: 'manual' })
      const raw =
        typeof response.headers.getSetCookie === 'function'
          ? response.headers.getSetCookie()
          : splitSetCookie(response.headers.get('set-cookie'))
      const entry = raw.find((value) => value.startsWith(BROWSER_AUTH_COOKIE_PREFIX))
      if (entry === undefined) return undefined
      const pair = entry.split(';')[0]?.trim()
      return pair !== undefined && pair !== '' ? pair : undefined
    } catch {
      return undefined
    }
  }

  return {
    /**
     * The current session cookie, redeeming on first use.
     * @returns {Promise<string | undefined>}
     */
    ready() {
      if (cached !== undefined) return Promise.resolve(cached)
      inflight ??= redeem().then(
        (value) => {
          if (value !== undefined) cached = value
          inflight = undefined
          return value
        },
        () => {
          inflight = undefined
          return undefined
        },
      )
      return inflight
    },

    /** Drop the cached cookie; the next `ready()` redeems again. */
    invalidate() {
      cached = undefined
    },

    /**
     * Combine the client's cookies with the process session, replacing any
     * DSH session cookie the client happens to carry (it is bound to the LAN
     * authority and would fail upstream) while keeping unrelated cookies that
     * other plugins set on this origin.
     *
     * @param {string | undefined} clientCookie
     * @param {string | undefined} session
     * @returns {string | undefined}
     */
    merge(clientCookie, session) {
      // No process session available: leave the client's cookies untouched so
      // the `?token=` login flow can still work on its own.
      if (session === undefined) return clientCookie
      /** @type {string[]} */
      const parts = []
      if (typeof clientCookie === 'string' && clientCookie !== '') {
        for (const part of clientCookie.split(';')) {
          const trimmed = part.trim()
          if (trimmed === '') continue
          if (trimmed.startsWith(BROWSER_AUTH_COOKIE_PREFIX)) continue
          parts.push(trimmed)
        }
      }
      parts.push(session)
      return parts.join('; ')
    },
  }
}

/**
 * Fallback splitter for a runtime without `getSetCookie`. Cookie values DSH
 * mints are base64url, so they never contain a comma.
 * @param {string | null} value
 * @returns {string[]}
 */
function splitSetCookie(value) {
  if (value === null) return []
  return value.split(',').map((part) => part.trim())
}

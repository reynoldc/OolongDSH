/**
 * Address helpers for the LAN listener.
 *
 * The listener never guesses where DSH is listening: it asks the WebServer
 * service (`port`, `host`) and passes the answer here. What this module owns is
 * the two conversions that are easy to get wrong — turning a bind literal into
 * something a `Host` header can carry, and normalizing the addresses Node
 * reports for an accepted socket.
 *
 * @module @local/dsh-lan-access/net
 */

import { networkInterfaces } from 'node:os'

/** Addresses that must never be used as a `Host` header or connect target. */
const WILDCARD_HOSTS = new Set(['0.0.0.0', '::', '[::]', '*'])

/**
 * Whether a configured bind string asks for every interface.
 * @param {unknown} host
 * @returns {boolean}
 */
export function isWildcardHost(host) {
  return typeof host === 'string' && WILDCARD_HOSTS.has(host.trim())
}

/**
 * Turn a bind literal into URL/`Host` form: IPv6 literals need brackets, and an
 * interface zone id (`fe80::1%eth0`) is a local selector that cannot appear in
 * a URL or a `Host` header, so it is stripped.
 *
 * @param {string} host
 * @returns {string}
 */
export function urlHost(host) {
  const zoneAt = host.indexOf('%')
  const bare = zoneAt === -1 ? host : host.slice(0, zoneAt)
  return bare.includes(':') && !bare.startsWith('[') ? `[${bare}]` : bare
}

/**
 * Build the `host:port` authority used in the forwarded `Host` and `Origin`.
 * @param {string} host
 * @param {number} port
 * @returns {string}
 */
export function authorityOf(host, port) {
  return `${urlHost(host)}:${String(port)}`
}

/**
 * Normalize the peer address of an accepted socket. A dual-stack listener
 * reports IPv4 clients as `::ffff:10.0.0.5`.
 * @param {string | undefined} address
 * @returns {string}
 */
export function normalizeClientIp(address) {
  if (typeof address !== 'string' || address === '') return 'unknown'
  return address.startsWith('::ffff:') ? address.slice(7) : address
}

/**
 * Whether an address may appear in a `Host` header at all.
 * @param {unknown} host
 * @returns {boolean}
 */
export function isBindableLiteral(host) {
  if (typeof host !== 'string') return false
  const trimmed = host.trim()
  if (trimmed === '' || WILDCARD_HOSTS.has(trimmed)) return false
  return /^[0-9a-fA-F:.%[\]]+$/.test(trimmed) || /^[A-Za-z0-9.-]+$/.test(trimmed)
}

/**
 * Every non-loopback, non-link-local IPv4 address this machine currently holds,
 * most-likely-first. Used only to print reachable URLs, never to bind.
 *
 * Hyper-V and WSL switches show up here too, which is why the caller labels
 * them instead of assuming the first entry is the corporate network.
 *
 * @returns {Array<{ address: string, iface: string, virtual: boolean }>}
 */
export function localIPv4Addresses() {
  const out = []
  let table
  try {
    table = networkInterfaces()
  } catch {
    return out
  }
  for (const [iface, entries] of Object.entries(table)) {
    if (entries === undefined) continue
    for (const entry of entries) {
      if (entry.family !== 'IPv4' && entry.family !== 4) continue
      if (entry.internal) continue
      if (entry.address.startsWith('169.254.')) continue
      out.push({
        address: entry.address,
        iface,
        virtual: /vEthernet|WSL|Hyper-V|VMware|VirtualBox|Loopback/i.test(iface),
      })
    }
  }
  // Physical interfaces first, then by private-range rank, so the address a
  // phone can actually reach is the one printed at the top.
  const rank = (address) => {
    if (address.startsWith('10.')) return 0
    if (address.startsWith('192.168.')) return 1
    if (address.startsWith('172.')) return 2
    return 3
  }
  return out.sort((a, b) => Number(a.virtual) - Number(b.virtual) || rank(a.address) - rank(b.address))
}

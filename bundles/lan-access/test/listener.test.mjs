import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'

import { createAuthenticator } from '../lib/auth.js'
import { createInnerAuth } from '../lib/inner-auth.js'
import { createLanListener } from '../lib/listener.js'

const PASSWORD = 'correct-horse-battery-staple'
const USER = 'oolong'

/** @type {import('node:http').Server} */
let upstream
/** @type {number} */
let upstreamPort
/** @type {ReturnType<typeof createLanListener>} */
let listener
/** @type {number} */
let lanPort
/** @type {Array<Record<string, unknown>>} */
const seen = []

const AUTH_HEADER = `Basic ${Buffer.from(`${USER}:${PASSWORD}`, 'utf8').toString('base64')}`

before(async () => {
  upstream = createServer((req, res) => {
    seen.push({
      path: req.url,
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
      authorization: req.headers.authorization,
      forwarded: req.headers['x-forwarded-for'],
      secFetchSite: req.headers['sec-fetch-site'],
    })
    if (req.url === '/setcookie') {
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': 'dsh-auth-abc=token; Path=/' })
      res.end('ok')
      return
    }
    if (req.url === '/?token=launch') {
      // Stand-in for DSH's launch-token exchange.
      res.writeHead(303, { 'set-cookie': 'dsh-auth-processed=signed; Max-Age=100; Path=/; HttpOnly' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(seen[seen.length - 1]))
  })
  upstream.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.write(`PONG ${req.headers.host ?? ''}`)
    socket.end()
  })
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamPort = /** @type {import('node:net').AddressInfo} */ (upstream.address()).port

  listener = createLanListener({
    listenHost: '127.0.0.1',
    listenPort: 0,
    auth: createAuthenticator({ username: USER, password: PASSWORD }),
    upstream: () => ({ host: '127.0.0.1', port: upstreamPort }),
  })
  await listener.listen()
  lanPort = listener.address().port
})

after(async () => {
  await listener.close()
  await new Promise((resolve) => upstream.close(resolve))
})

test('a request without credentials is challenged with WWW-Authenticate', async () => {
  const response = await fetch(`http://127.0.0.1:${lanPort}/api/state`)
  assert.equal(response.status, 401)
  assert.match(response.headers.get('www-authenticate') ?? '', /^Basic realm="DSH"/)
  await response.text()
})

test('a wrong password is rejected and never reaches the upstream', async () => {
  const before = seen.length
  const response = await fetch(`http://127.0.0.1:${lanPort}/api/state`, {
    headers: { authorization: `Basic ${Buffer.from(`${USER}:wrong`, 'utf8').toString('base64')}` },
  })
  assert.equal(response.status, 401)
  await response.text()
  assert.equal(seen.length, before)
})

test('an authenticated request reaches the upstream in loopback shape', async () => {
  const response = await fetch(`http://127.0.0.1:${lanPort}/api/state?x=1`, {
    headers: { authorization: AUTH_HEADER, cookie: 'dsh-auth-abc=token', 'x-forwarded-for': '1.2.3.4' },
  })
  assert.equal(response.status, 200)
  const body = JSON.parse(await response.text())

  assert.equal(body.path, '/api/state?x=1')
  // The whole point: DSH sees a loopback authority, not the LAN one.
  assert.equal(body.host, `127.0.0.1:${upstreamPort}`)
  assert.equal(body.origin, `http://127.0.0.1:${upstreamPort}`)
  assert.equal(body.secFetchSite, 'same-origin')
  // The Basic credential is consumed here and never travels further.
  assert.equal(body.authorization, undefined)
  // DSH's own session cookie is passed through untouched.
  assert.equal(body.cookie, 'dsh-auth-abc=token')
  // No forwarding trace: some plugins reject any request that carries one.
  assert.equal(body.forwarded, undefined)
})

test('the upstream Set-Cookie survives and the session cookie is added beside it', async () => {
  const response = await fetch(`http://127.0.0.1:${lanPort}/setcookie`, { headers: { authorization: AUTH_HEADER } })
  assert.equal(response.status, 200)
  const cookies = response.headers.getSetCookie()
  assert.ok(cookies.some((value) => value.startsWith('dsh-auth-abc=token')))
  assert.ok(cookies.some((value) => value.startsWith('dsh-lan-session=')))
  await response.text()
})

test('the session cookie authenticates later requests without the Basic header', async () => {
  const first = await fetch(`http://127.0.0.1:${lanPort}/setcookie`, { headers: { authorization: AUTH_HEADER } })
  await first.text()
  const session = first.headers.getSetCookie().find((value) => value.startsWith('dsh-lan-session='))
  assert.ok(session !== undefined)

  const cookie = session.split(';')[0]
  const second = await fetch(`http://127.0.0.1:${lanPort}/api/state`, { headers: { cookie } })
  assert.equal(second.status, 200)
  const body = JSON.parse(await second.text())
  assert.equal(body.cookie, cookie)
})

test('a WebSocket handshake tunnels to the upstream and answers 101', async () => {
  const response = await rawHandshake(lanPort, AUTH_HEADER)
  assert.match(response, /^HTTP\/1\.1 101 /)
  assert.match(response, /PONG 127\.0\.0\.1:\d+/)
})

test('a WebSocket handshake without credentials is refused', async () => {
  const response = await rawHandshake(lanPort, undefined)
  assert.match(response, /^HTTP\/1\.1 401 /)
})

test('an allowlist that does not include the peer answers 403', async () => {
  const strict = createLanListener({
    listenHost: '127.0.0.1',
    listenPort: 0,
    auth: createAuthenticator({ username: USER, password: PASSWORD }),
    upstream: () => ({ host: '127.0.0.1', port: upstreamPort }),
    allowedClients: ['10.99.99.99'],
  })
  await strict.listen()
  try {
    const response = await fetch(`http://127.0.0.1:${strict.address().port}/`, { headers: { authorization: AUTH_HEADER } })
    assert.equal(response.status, 403)
    await response.text()
  } finally {
    await strict.close()
  }
})

test('with a process session, Basic Auth alone authenticates the request upstream', async () => {
  const scoped = createLanListener({
    listenHost: '127.0.0.1',
    listenPort: 0,
    auth: createAuthenticator({ username: USER, password: PASSWORD }),
    upstream: () => ({ host: '127.0.0.1', port: upstreamPort }),
    innerAuth: createInnerAuth(() => `http://127.0.0.1:${upstreamPort}/?token=launch`),
  })
  await scoped.listen()
  try {
    const response = await fetch(`http://127.0.0.1:${scoped.address().port}/api/state`, {
      // A stale DSH cookie bound to the phone's own authority, plus a cookie
      // another plugin set.
      headers: { authorization: AUTH_HEADER, cookie: 'theme=dark; dsh-auth-stale=old' },
    })
    assert.equal(response.status, 200)
    const body = JSON.parse(await response.text())
    // The stale authority-bound cookie is gone; the process session took its
    // place; the unrelated cookie survived.
    assert.equal(body.cookie, 'theme=dark; dsh-auth-processed=signed')
    assert.equal(body.host, `127.0.0.1:${upstreamPort}`)
  } finally {
    await scoped.close()
  }
})

test('a WebSocket handshake also carries the process session', async () => {
  const scoped = createLanListener({
    listenHost: '127.0.0.1',
    listenPort: 0,
    auth: createAuthenticator({ username: USER, password: PASSWORD }),
    upstream: () => ({ host: '127.0.0.1', port: upstreamPort }),
    innerAuth: createInnerAuth(() => `http://127.0.0.1:${upstreamPort}/?token=launch`),
  })
  await scoped.listen()
  try {
    const response = await rawHandshake(scoped.address().port, AUTH_HEADER)
    assert.match(response, /^HTTP\/1\.1 101 /)
  } finally {
    await scoped.close()
  }
})

test('an unbound upstream answers 503 instead of hanging', async () => {  const unbound = createLanListener({
    listenHost: '127.0.0.1',
    listenPort: 0,
    auth: createAuthenticator({ username: USER, password: PASSWORD }),
    upstream: () => ({ host: '127.0.0.1', port: undefined }),
  })
  await unbound.listen()
  try {
    const response = await fetch(`http://127.0.0.1:${unbound.address().port}/`, { headers: { authorization: AUTH_HEADER } })
    assert.equal(response.status, 503)
    await response.text()
  } finally {
    await unbound.close()
  }
})

/**
 * Send a WebSocket handshake by hand and collect whatever comes back.
 * @param {number} port
 * @param {string | undefined} authorization
 * @returns {Promise<string>}
 */
function rawHandshake(port, authorization) {
  return new Promise((resolve, reject) => {
    const lines = [
      'GET /sidebar/ws?sessionId=abc HTTP/1.1',
      `Host: 127.0.0.1:${port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13',
    ]
    if (authorization !== undefined) lines.push(`Authorization: ${authorization}`)
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    })
    let data = ''
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8')
    })
    socket.on('error', reject)
    socket.on('close', () => resolve(data))
    setTimeout(() => {
      socket.destroy()
      resolve(data)
    }, 1000).unref?.()
  })
}

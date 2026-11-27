import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createAuthenticator, decodeBasic, readCookie, secretEquals } from '../lib/auth.js'

const PASSWORD = 'correct-horse-battery-staple'

/** @returns {string} `Authorization: Basic` for a username/password pair. */
function basic(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
}

test('decodeBasic splits on the first colon only', () => {
  const pair = decodeBasic(`Basic ${Buffer.from('user:pa:ss:word', 'utf8').toString('base64')}`)
  assert.deepEqual(pair, { username: 'user', password: 'pa:ss:word' })
})

test('decodeBasic rejects anything that is not Basic', () => {
  assert.equal(decodeBasic('Bearer abc'), undefined)
  assert.equal(decodeBasic(undefined), undefined)
  assert.equal(decodeBasic('Basic'), undefined)
})

test('readCookie finds a value among many and ignores unknown names', () => {
  const header = 'a=1; dsh-lan-session=42.sig; b=2'
  assert.equal(readCookie(header, 'dsh-lan-session'), '42.sig')
  assert.equal(readCookie(header, 'missing'), undefined)
  assert.equal(readCookie(undefined, 'dsh-lan-session'), undefined)
})

test('secretEquals is length-independent', () => {
  assert.equal(secretEquals('abc', 'abc'), true)
  assert.equal(secretEquals('abc', 'abcd'), false)
  assert.equal(secretEquals('', 'x'), false)
})

test('correct credentials pass and mint a session cookie', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD })
  const verdict = auth.check({ authorization: basic('oolong', PASSWORD) }, '10.30.154.20')
  assert.equal(verdict.ok, true)
  assert.match(verdict.setCookie ?? '', /^dsh-lan-session=[0-9]+\.[A-Za-z0-9_-]+; Max-Age=\d+; Path=\/; .*HttpOnly; SameSite=Strict$/)
})

test('the minted cookie authenticates a follow-up request without credentials', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD })
  const first = auth.check({ authorization: basic('oolong', PASSWORD) }, '10.30.154.20')
  const cookie = (first.setCookie ?? '').split(';')[0]
  const second = auth.check({ cookie }, '10.30.154.20')
  assert.equal(second.ok, true)
  assert.equal(second.setCookie, undefined)
})

test('a wrong password, a wrong user, and a tampered cookie all answer 401', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD })
  assert.equal(auth.check({ authorization: basic('oolong', 'nope') }, 'ip').status, 401)
  assert.equal(auth.check({ authorization: basic('someone', PASSWORD) }, 'ip').status, 401)
  assert.equal(auth.check({}, 'ip').status, 401)
  const cookie = (auth.check({ authorization: basic('oolong', PASSWORD) }, 'ip').setCookie ?? '').split(';')[0]
  const tampered = cookie.replace(/=(\d+)\./, '=$1x.')
  assert.equal(auth.check({ cookie: tampered }, 'ip').status, 401)
})

test('an expired cookie is rejected even though its signature is valid', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD, sessionMs: -1 })
  const cookie = (auth.check({ authorization: basic('oolong', PASSWORD) }, 'ip').setCookie ?? '').split(';')[0]
  assert.equal(auth.check({ cookie }, 'ip').status, 401)
})

test('rotating the password invalidates cookies issued before it', () => {
  const before = createAuthenticator({ username: 'oolong', password: PASSWORD })
  const cookie = (before.check({ authorization: basic('oolong', PASSWORD) }, 'ip').setCookie ?? '').split(';')[0]
  const after = createAuthenticator({ username: 'oolong', password: `${PASSWORD}-rotated` })
  assert.equal(after.check({ cookie }, 'ip').status, 401)
})

test('repeated failures arm a 429 cool-down that a correct password cannot bypass', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD, maxFailures: 3, blockMs: 60_000 })
  for (let i = 0; i < 3; i += 1) {
    assert.equal(auth.check({ authorization: basic('oolong', 'bad') }, '10.1.1.1').status, 401)
    auth.registerFailure('10.1.1.1')
  }
  const blocked = auth.check({ authorization: basic('oolong', PASSWORD) }, '10.1.1.1')
  assert.equal(blocked.status, 429)
  assert.ok(blocked.retryAfterMs > 0)
  // A different client is unaffected.
  assert.equal(auth.check({ authorization: basic('oolong', PASSWORD) }, '10.1.1.2').ok, true)
})

test('the challenge names the realm and forbids caching', () => {
  const auth = createAuthenticator({ username: 'oolong', password: PASSWORD, realm: 'Office' })
  const headers = auth.challenge()
  assert.equal(headers['www-authenticate'], 'Basic realm="Office", charset="UTF-8"')
  assert.equal(headers['cache-control'], 'no-store')
})

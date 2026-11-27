import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createInnerAuth } from '../lib/inner-auth.js'

/**
 * A stand-in for the token exchange: answers one 303 carrying a session cookie.
 * @param {string} cookie the `Set-Cookie` value to return
 * @param {{ calls?: number }} counter
 */
function stubFetch(cookie, counter = {}) {
  return async () => {
    counter.calls = (counter.calls ?? 0) + 1
    return {
      status: 303,
      headers: {
        getSetCookie: () => [cookie],
        get: () => null,
      },
    }
  }
}

test('redeems the launch token and keeps only the name=value pair', async () => {
  const auth = createInnerAuth(
    () => 'http://127.0.0.1:4610/?token=abc',
    /** @type {any} */ (stubFetch('dsh-auth-h=payload; Max-Age=100; Path=/; HttpOnly')),
  )
  assert.equal(await auth.ready(), 'dsh-auth-h=payload')
})

test('redeems once and reuses the cookie', async () => {
  const counter = {}
  const auth = createInnerAuth(() => 'http://127.0.0.1:4610/?token=abc', /** @type {any} */ (stubFetch('dsh-auth-h=p; Path=/', counter)))
  await auth.ready()
  await auth.ready()
  assert.equal(counter.calls, 1)
})

test('invalidate forces a new redemption', async () => {
  const counter = {}
  const auth = createInnerAuth(() => 'http://127.0.0.1:4610/?token=abc', /** @type {any} */ (stubFetch('dsh-auth-h=p; Path=/', counter)))
  await auth.ready()
  auth.invalidate()
  await auth.ready()
  assert.equal(counter.calls, 2)
})

test('an unavailable launch URL or a failing fetch yields undefined instead of throwing', async () => {
  const noUrl = createInnerAuth(() => undefined, /** @type {any} */ (stubFetch('dsh-auth-h=p')))
  assert.equal(await noUrl.ready(), undefined)

  const throwing = createInnerAuth(
    () => 'http://127.0.0.1:4610/?token=abc',
    /** @type {any} */ (async () => {
      throw new Error('offline')
    }),
  )
  assert.equal(await throwing.ready(), undefined)
})

test('a response without a DSH cookie yields undefined', async () => {
  const auth = createInnerAuth(
    () => 'http://127.0.0.1:4610/?token=abc',
    /** @type {any} */ (stubFetch('someone-else=1; Path=/')),
  )
  assert.equal(await auth.ready(), undefined)
})

test('merge replaces a stale DSH cookie and keeps unrelated ones', () => {
  const auth = createInnerAuth(() => undefined, /** @type {any} */ (stubFetch('dsh-auth-h=p')))
  const merged = auth.merge('theme=dark; dsh-auth-stale=old; lang=zh', 'dsh-auth-new=fresh')
  assert.equal(merged, 'theme=dark; lang=zh; dsh-auth-new=fresh')
})

test('merge with no process session leaves the client cookies untouched', () => {
  const auth = createInnerAuth(() => undefined, /** @type {any} */ (stubFetch('dsh-auth-h=p')))
  assert.equal(auth.merge('dsh-auth-mine=token', undefined), 'dsh-auth-mine=token')
  assert.equal(auth.merge(undefined, undefined), undefined)
})

test('merge with a session and no client cookies sends only the session', () => {
  const auth = createInnerAuth(() => undefined, /** @type {any} */ (stubFetch('dsh-auth-h=p')))
  assert.equal(auth.merge(undefined, 'dsh-auth-new=fresh'), 'dsh-auth-new=fresh')
})

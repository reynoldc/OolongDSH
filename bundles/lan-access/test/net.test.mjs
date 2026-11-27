import assert from 'node:assert/strict'
import { test } from 'node:test'

import { authorityOf, isBindableLiteral, isWildcardHost, normalizeClientIp, urlHost } from '../lib/net.js'

test('urlHost brackets IPv6 and drops the interface zone id', () => {
  assert.equal(urlHost('127.0.0.1'), '127.0.0.1')
  assert.equal(urlHost('::1'), '[::1]')
  assert.equal(urlHost('fe80::1%eth0'), '[fe80::1]')
  assert.equal(urlHost('[::1]'), '[::1]')
})

test('authorityOf keeps the port outside the brackets', () => {
  assert.equal(authorityOf('127.0.0.1', 4610), '127.0.0.1:4610')
  assert.equal(authorityOf('::1', 4610), '[::1]:4610')
})

test('wildcard and bindable literals are distinguished', () => {
  assert.equal(isWildcardHost('0.0.0.0'), true)
  assert.equal(isWildcardHost('::'), true)
  assert.equal(isWildcardHost('10.30.154.16'), false)
  assert.equal(isBindableLiteral('10.30.154.16'), true)
  assert.equal(isBindableLiteral('0.0.0.0'), false)
  assert.equal(isBindableLiteral(''), false)
})

test('a dual-stack peer address is reported as plain IPv4', () => {
  assert.equal(normalizeClientIp('::ffff:10.30.154.20'), '10.30.154.20')
  assert.equal(normalizeClientIp('10.30.154.20'), '10.30.154.20')
  assert.equal(normalizeClientIp(undefined), 'unknown')
  assert.equal(normalizeClientIp(''), 'unknown')
})

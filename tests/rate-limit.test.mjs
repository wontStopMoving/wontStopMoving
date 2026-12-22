// Rate-limit regression tests (GHSA-6w83-h682-7374). The shared limiter test
// needs the Firestore emulator (npm run test:support starts it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowShared, clientIp, clientIpFromHeaders } from '../src/lib/server/rate-limit.ts';

const h = (xff) => new Headers(xff === undefined ? {} : { 'x-forwarded-for': xff });

test('client IP comes from the load balancer, not from what the client sent', () => {
  // App Hosting's load balancer appends "<client-ip>,<lb-ip>".
  assert.equal(clientIpFromHeaders(h('203.0.113.7, 35.191.0.1')), '203.0.113.7');
  // Spoofed entries on the left are ignored, whatever they say.
  assert.equal(clientIpFromHeaders(h('1.2.3.4, 203.0.113.7, 35.191.0.1')), '203.0.113.7');
  assert.equal(clientIpFromHeaders(h('9.9.9.9, 8.8.8.8, 203.0.113.7, 35.191.0.1')), '203.0.113.7');
  assert.equal(clientIpFromHeaders(h('<script>, 203.0.113.7, 35.191.0.1')), '203.0.113.7');
  // Two different spoofed values from one client land in one bucket.
  assert.equal(
    clientIpFromHeaders(h('10.0.0.1, 198.51.100.9, 35.191.0.1')),
    clientIpFromHeaders(h('172.16.5.5, 198.51.100.9, 35.191.0.1')),
  );
  // With Cloudflare in front too (TRUSTED_PROXY_HOPS=2).
  assert.equal(clientIpFromHeaders(h('1.2.3.4, 203.0.113.7, 172.68.1.1, 35.191.0.1'), 2), '203.0.113.7');
  // IPv6 clients.
  assert.equal(clientIpFromHeaders(h('2001:db8::1, 2606:4700::6810:84e5, 35.191.0.1')), '2606:4700::6810:84e5');
  // No proxy header (local development only), and a lone value.
  assert.equal(clientIpFromHeaders(h()), 'unknown');
  assert.equal(clientIpFromHeaders(h('203.0.113.7')), '203.0.113.7');
  assert.equal(clientIpFromHeaders(h('not an ip, also bad')), 'unknown');
});

test('all addresses of one IPv6 connection count as one visitor', () => {
  const visitor = ip => clientIp({ headers: h(`${ip}, 35.191.0.1`) });
  assert.equal(visitor('2001:db8:1:2::7'), '2001:db8:1:2');
  assert.equal(visitor('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2');
  assert.equal(visitor('2001:db8::7'), '2001:db8:0:0');
  assert.notEqual(visitor('2001:db8:1:3::7'), visitor('2001:db8:1:2::7'));
  // IPv4 visitors stay apart, however their address is written.
  assert.equal(visitor('203.0.113.7'), '203.0.113.7');
  assert.notEqual(visitor('::ffff:203.0.113.7'), visitor('::ffff:203.0.113.8'));
});

test('only the configured Cloudflare edge can supply the visitor IP', () => {
  const secret = 'edge-fixture';
  const request = (marker, visitor) => new Headers({
    'x-forwarded-for': '192.0.2.7, 172.68.1.1, 35.191.0.1',
    'x-wsm-edge-auth': marker,
    'cf-connecting-ip': visitor,
  });

  assert.equal(clientIpFromHeaders(request(secret, '203.0.113.7'), 1, secret), '203.0.113.7');
  assert.equal(clientIpFromHeaders(request(secret, '2001:db8::7'), 1, secret), '2001:db8::7');
  assert.equal(clientIpFromHeaders(request('forged-value', '203.0.113.7'), 1, secret), '172.68.1.1');
  assert.equal(clientIpFromHeaders(request(secret, '203.0.113.7'), 1, ''), '172.68.1.1');
  assert.equal(clientIpFromHeaders(request(secret, '203.0.113.7, 192.0.2.7'), 1, secret), '172.68.1.1');
});

test('shared limiter counts across callers and stops at the limit', { skip: !process.env.FIRESTORE_EMULATOR_HOST && 'needs the Firestore emulator' }, async () => {
  const key = `test:${Date.now()}:${Math.random()}`;
  const results = [];
  for (let i = 0; i < 5; i++) results.push(await allowShared(key, 3, 60_000));
  assert.deepEqual(results, [true, true, true, false, false]);
  // A different key has its own budget.
  assert.equal(await allowShared(`${key}:other`, 3, 60_000), true);
});

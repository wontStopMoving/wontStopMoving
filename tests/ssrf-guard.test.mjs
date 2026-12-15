// Property tests for the guards that stop server-side fetches from reaching
// private networks (SSRF): the public research fetcher and the Site Audit tool.
// Pure functions only: no network, DNS or emulators. Seeded, so failures replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isIP } from 'node:net';
import fc from 'fast-check';
import { isPrivateAddress, assertPublicUrl } from '../src/lib/server/safe-fetch.ts';
import { normalizeAuditUrl } from '../src/lib/site-auditor.ts';

const RUNS = { numRuns: 2000, seed: 225 };

// Independent reference: blocked IPv4 ranges as CIDRs.
const BLOCKED_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
];
const toInt = ip => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const inBlocked = ip => BLOCKED_V4.some(([base, bits]) => Math.floor(toInt(ip) / 2 ** (32 - bits)) === Math.floor(toInt(base) / 2 ** (32 - bits)));
const octets = fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255));
const dotted = ([a, b, c, d]) => `${a}.${b}.${c}.${d}`;
const hex16 = n => n.toString(16);

test('IPv4: blocked exactly when the address is in a private or reserved range', () => {
  fc.assert(fc.property(octets, o => isPrivateAddress(dotted(o)) === inBlocked(dotted(o))), RUNS);
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.1.2.3', '172.31.255.255', '192.168.0.1', '100.64.0.1', '0.0.0.0', '255.255.255.255'])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '151.101.1.69'])
    assert.equal(isPrivateAddress(ip), false, ip);
});

test('IPv6 forms that embed a private IPv4 address are blocked', () => {
  const privateV4 = octets.filter(o => inBlocked(dotted(o)));
  fc.assert(fc.property(privateV4, fc.constantFrom('::ffff:', '::', '64:ff9b::'), (o, prefix) => {
    const [a, b, c, d] = o;
    const hex = `${hex16(a * 256 + b)}:${hex16(c * 256 + d)}`;
    return isPrivateAddress(`${prefix}${dotted(o)}`) && isPrivateAddress(`${prefix}${hex}`);
  }), RUNS);
});

test('IPv6 private, link-local, site-local and multicast ranges are blocked', () => {
  const word = fc.nat(0xffff).map(hex16);
  const prefix = fc.oneof(
    fc.integer({ min: 0xfc00, max: 0xfdff }), // unique local
    fc.integer({ min: 0xfe80, max: 0xfeff }), // link-local and site-local
    fc.integer({ min: 0xff00, max: 0xffff }), // multicast
  ).map(hex16);
  const address = (p, rest) => rest.length === 6 ? [p, ...rest, '1'].join(':') : `${[p, ...rest].join(':')}::1`;
  fc.assert(fc.property(prefix, fc.array(word, { maxLength: 6 }), (p, rest) => isIP(address(p, rest)) === 6 && isPrivateAddress(address(p, rest))), RUNS);
  for (const ip of ['::1', '::', 'fe80::1%eth0', 'fd00:ec2::254']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['2606:4700::1111', '2001:4860:4860::8888']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('anything that is not an IP address fails closed and never throws', () => {
  fc.assert(fc.property(fc.string(), s => isIP(s) !== 0 || isPrivateAddress(s) === true), RUNS);
});

// Every form of a private host that a URL parser might accept. None of these
// reach DNS: IP literals and local names are rejected before any lookup.
const PRIVATE_URLS = [
  'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://127.1/',
  'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
  'http://169.254.169.254/computeMetadata/v1/', 'http://metadata.google.internal/', 'http://localhost/',
  'http://foo.localhost/', 'http://printer.local/', 'http://intranet/', 'http://10.0.0.1/', 'https://[fd00::1]/',
];

test('the public-URL guard rejects every private host form, scheme and port trick', async () => {
  for (const raw of PRIVATE_URLS) await assert.rejects(assertPublicUrl(raw), raw);
  for (const raw of ['file:///etc/passwd', 'gopher://example.com/', 'ftp://example.com/', 'http://user:pass@example.com/', 'http://example.com:8080/', 'http://example.com:22/'])
    await assert.rejects(assertPublicUrl(raw), raw);
});

test('the public-URL guard rejects any IP-literal host, public or not', async () => {
  await fc.assert(fc.asyncProperty(fc.oneof(fc.ipV4(), fc.ipV4Extended(), fc.ipV6().map(v => `[${v}]`)), fc.constantFrom('http', 'https'), async (host, scheme) => {
    try { await assertPublicUrl(`${scheme}://${host}/`); return false; } catch { return true; }
  }), { numRuns: 500, seed: 225 });
});

test('Site Audit URL normalization only ever returns http(s) and never a literal private host', () => {
  fc.assert(fc.property(fc.oneof(fc.string(), fc.webUrl(), fc.constantFrom(...PRIVATE_URLS)), raw => {
    let url;
    try { url = normalizeAuditUrl(raw); } catch (error) { return error instanceof Error; }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return ['http:', 'https:'].includes(url.protocol) && !(isIP(host) && isPrivateAddress(host));
  }), RUNS);
  for (const raw of ['http://127.0.0.1/', 'http://2130706433/', 'http://[::ffff:7f00:1]/', 'http://100.64.0.1/', 'http://localhost/', 'http://metadata.google.internal/', 'http://printer.local/'])
    assert.throws(() => normalizeAuditUrl(raw), raw);
});

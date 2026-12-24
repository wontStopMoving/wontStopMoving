// Property tests for the functions that clean untrusted input before it is
// stored or acted on. Each one must accept any JSON-shaped value without
// throwing and return only bounded, well-formed output. Pure: no emulators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { cleanMoveDetails, moveDayBegun, MOVE_SIZES } from '../src/lib/move-details.ts';
import { cleanProfileInput } from '../src/lib/mover-profile.ts';
import { cleanLocation } from '../src/lib/job-activity.ts';
import { cleanLeadSource } from '../src/lib/attribution.ts';
import { normalizeSmsPhone, smsSourcePage } from '../src/lib/sms-consent.ts';
import { normalizeGiftCode, isGiftCodeCore } from '../src/lib/rewards.ts';
import { uploadedDocumentUrl } from '../src/lib/document-link.ts';
import { firebaseConfig } from '../src/firebase/config.ts';
import { quoteEmailFacts } from '../src/lib/quote-followups.ts';
import { calculateMoveTotal, isMoveTier, moveSizeLabel } from '../src/lib/pricing.ts';
import { isConciergeService } from '../src/lib/concierge.ts';
import { isValuationChoice } from '../src/lib/move-documents.ts';
import { isBackgroundStatus } from '../src/lib/mover-profile.ts';

const RUNS = { numRuns: 1000, seed: 225 };
// What JSON.parse can produce, plus the field names the cleaners look for.
const json = fc.jsonValue();
const FIELDS = ['moveDate', 'moveTime', 'pickupAddress', 'dropoffAddress', 'moveSize', 'hoursReserved', 'specialItems', 'accessNotes',
  'usdot', 'mcNumber', 'stateLicense', 'insuranceCarrier', 'policyNumber', 'insuranceExpires', 'cargoCoverage', 'liabilityCoverage',
  'lat', 'lng', 'accuracy', 'utmSource', 'utmMedium', 'utmCampaign', 'referrerHost', 'landingPath', 'refCode', 'firstSeenAt', 'pagesVisited', '__proto__', 'constructor'];
const body = fc.dictionary(fc.oneof(fc.constantFrom(...FIELDS), fc.string()), fc.oneof(json, fc.string(), fc.double(), fc.constantFrom(null, '', 0, -1, 0.1, 72.4, 1e309)));
const realDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

test('move details: any body is rejected or cleaned to valid, bounded fields', () => {
  fc.assert(fc.property(body, raw => {
    const r = cleanMoveDetails(raw);
    if (!r.ok) return typeof r.error === 'string' && r.error.length > 0;
    const d = r.data;
    return (d.moveDate === undefined || realDate(d.moveDate))
      && (d.moveTime === undefined || d.moveTime.length <= 60)
      && [d.pickupAddress, d.dropoffAddress].every(a => a === undefined || (a.length >= 3 && a.length <= 300))
      && (d.moveSize === undefined || Object.hasOwn(MOVE_SIZES, d.moveSize))
      && (d.hoursReserved === undefined || d.hoursReserved === null || (d.hoursReserved >= 0.5 && d.hoursReserved <= 72 && Number.isInteger(d.hoursReserved * 2)))
      && [d.specialItems, d.accessNotes].every(t => t === undefined || t.length <= 1000);
  }), RUNS);
});

test('move details: reserved hours below half an hour are rejected, not stored as zero', () => {
  for (const hours of [0.1, 0.2, '0.24']) assert.equal(cleanMoveDetails({ hoursReserved: hours }).ok, false, String(hours));
  assert.deepEqual(cleanMoveDetails({ hoursReserved: 0.25 }), { ok: true, data: { hoursReserved: 0.5 } });
});

test('move day: never begun on the evening before, always by the morning, in every US and Canadian time zone', () => {
  const zones = ['America/St_Johns', 'America/Halifax', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
  const local = (zone, ms) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(ms);
    const { year, month, day, hour } = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return { date: `${year}-${month}-${day}`, hour: Number(hour) };
  };
  const seen = { before: 0, morning: 0 };
  fc.assert(fc.property(fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2036, 0, 1) }), fc.constantFrom(...zones), fc.integer({ min: -2, max: 2 }), (now, zone, days) => {
    const here = local(zone, now), move = local(zone, now + days * 86400000).date;
    if (move > here.date) { seen.before++; return !moveDayBegun(move, now); }
    if (move < here.date || here.hour >= 8) { seen.morning++; return moveDayBegun(move, now); }
    return true; // In the small hours of the move day either answer is fine.
  }), { ...RUNS, numRuns: 20000 });
  assert.ok(seen.before > 5000 && seen.morning > 5000);
  assert.equal(moveDayBegun('2026-12-24', Date.parse('2026-12-23T20:00:00-08:00')), false); // 8 p.m. in California is already the 24th in UTC.
  assert.equal(moveDayBegun('2026-12-24', Date.parse('2026-12-24T06:00:00-05:00')), true);
  for (const none of [undefined, null, '', 'TBD', 20261224]) assert.equal(moveDayBegun(none), true);
});

test('provider profile: only digits, bounded text, real dates and sane amounts', () => {
  fc.assert(fc.property(body, raw => {
    const p = cleanProfileInput(raw);
    const amount = v => v === null || (Number.isInteger(v) && v >= 0 && v <= 100_000_000);
    return /^\d{0,10}$/.test(p.usdot) && /^\d{0,10}$/.test(p.mcNumber)
      && p.stateLicense.length <= 60 && p.insuranceCarrier.length <= 120 && p.policyNumber.length <= 60
      && (p.insuranceExpires === '' || /^\d{4}-\d{2}-\d{2}$/.test(p.insuranceExpires))
      && amount(p.cargoCoverage) && amount(p.liabilityCoverage)
      && Object.keys(p).length === 8;
  }), RUNS);
});

test('location: null or a real coordinate with bounded accuracy', () => {
  fc.assert(fc.property(fc.oneof(json, body), raw => {
    const l = cleanLocation(raw);
    return l === null || (Math.abs(l.lat) <= 90 && Math.abs(l.lng) <= 180 && (l.accuracy === null || (Number.isInteger(l.accuracy) && l.accuracy >= 0 && l.accuracy <= 100000)));
  }), RUNS);
});

test('lead source: only known keys, every value bounded', () => {
  const keys = new Set(['utmSource', 'utmMedium', 'utmCampaign', 'referrerHost', 'landingPath', 'refCode', 'firstSeenAt', 'pagesVisited']);
  const pages = fc.array(fc.oneof(fc.string(), fc.string().map(s => `/${s}`), json), { maxLength: 60 });
  fc.assert(fc.property(fc.oneof(json, body, fc.record({ pagesVisited: pages, refCode: fc.string(), firstSeenAt: fc.double() })), raw => {
    const s = cleanLeadSource(raw);
    if (s === null) return true;
    return Object.keys(s).every(k => keys.has(k))
      && ['utmSource', 'utmMedium', 'utmCampaign'].every(k => s[k] === undefined || s[k].length <= 100)
      && (s.referrerHost === undefined || s.referrerHost.length <= 120)
      && (s.landingPath === undefined || s.landingPath.length <= 200)
      && (s.refCode === undefined || /^[A-Z0-9]{6,12}$/.test(s.refCode))
      && (s.firstSeenAt === undefined || Number.isFinite(s.firstSeenAt))
      && (s.pagesVisited === undefined || (s.pagesVisited.length >= 1 && s.pagesVisited.length <= 25 && s.pagesVisited.every(p => p.startsWith('/') && p.length <= 200)));
  }), RUNS);
});

test('SMS phone: null or E.164, and normalizing twice changes nothing', () => {
  const phoneish = fc.stringMatching(/^[\d\s()+.-]{0,45}$/);
  fc.assert(fc.property(fc.oneof(json, phoneish), raw => {
    const p = normalizeSmsPhone(raw);
    return p === null || (/^\+[1-9]\d{7,14}$/.test(p) && normalizeSmsPhone(p) === p);
  }), RUNS);
  assert.equal(normalizeSmsPhone('(415) 555-0123'), '+14155550123');
});

test('SMS consent source page: always our own origin, never a query or fragment', () => {
  fc.assert(fc.property(fc.oneof(json, fc.webUrl({ withQueryParameters: true, withFragments: true }), fc.string().map(s => `/${s}`)), raw => {
    const page = smsSourcePage(raw);
    const url = new URL(page);
    return url.origin === 'https://wontstopmoving.com' && !page.includes('?') && !page.includes('#');
  }), RUNS);
});

test('gift codes: normalized to the code alphabet; a valid core has 8 allowed characters', () => {
  fc.assert(fc.property(fc.oneof(json, fc.string()), raw => {
    const core = normalizeGiftCode(raw);
    return /^[A-Z0-9]*$/.test(core) && (!isGiftCodeCore(core) || /^[A-HJ-NP-Z2-9]{8}$/.test(core));
  }), RUNS);
});

test('quote emails: only a plain name, postal codes, a date and an amount get through', () => {
  const postal = String.raw`(?:\d{5}|[A-Z]\d[A-Z] ?\d[A-Z]\d|\?)`;
  const route = new RegExp(`^${postal} → ${postal}$`, 'i');
  const pieces = fc.constantFrom('Sam', 'O’Neil', 'www.', 'evil.example', 'https://', '\n', '<b>', ' ', '@', '75201', 'K1A 0B1', '4155550100');
  const text = fc.oneof(json, fc.string(), fc.array(pieces, { maxLength: 8 }).map(parts => parts.join('')));
  const quote = fc.record({ name: text, pickupZip: text, pickupAddress: text, dropoffZip: text, dropoffAddress: text, moveDate: text, estimatedTotal: fc.oneof(json, fc.double()) }, { requiredKeys: [] });
  fc.assert(fc.property(quote, raw => {
    const f = quoteEmailFacts(raw);
    return f.name.length > 0 && f.name.length <= 40 && !/[\n\r:/@<>\d]|\.\p{L}{2}/u.test(f.name)
      && route.test(f.route) && /^(\d{4}-\d{2}-\d{2})?$/.test(f.moveDate) && Number.isFinite(f.total) && f.total >= 0;
  }), RUNS);
  assert.deepEqual(quoteEmailFacts({ name: ' Mary-Jane O’Neil Jr. ', pickupZip: '75201', dropoffAddress: '1 Main St, Ottawa, ON K1A 0B1', moveDate: '2026-12-20', estimatedTotal: 1500 }),
    { name: 'Mary-Jane O’Neil Jr.', route: '75201 → K1A 0B1', moveDate: '2026-12-20', total: 1500 });
  assert.equal(quoteEmailFacts({ name: 'Your refund is at evil.example' }).name, 'there');
});

test('fixed lists: a name every object inherits is never a valid choice', () => {
  for (const name of Object.getOwnPropertyNames(Object.prototype)) {
    assert.equal(calculateMoveTotal(name, [name], { tier: name }), calculateMoveTotal('studio', []), name);
    assert.equal(moveSizeLabel(name), undefined, name);
    assert.equal(cleanMoveDetails({ moveSize: name }).ok, false, name);
    for (const known of [isMoveTier, isConciergeService, isValuationChoice, isBackgroundStatus]) assert.equal(known(name), false, name);
  }
});

test('document links: only a file in the owner\'s own folder in our storage is ever opened', () => {
  const folder = `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/verifications%2Fprov%2F`;
  const file = `${folder}idFront_1765843200000_My_ID.jpg?alt=media&token=fixture`;
  assert.equal(uploadedDocumentUrl(file, 'prov'), file);
  assert.equal(uploadedDocumentUrl(file, 'someone-else'), null);
  // Whatever is saved, the browser must end up inside that folder.
  const near = fc.tuple(fc.constantFrom('', 'javascript:', 'https://evil.example/?', folder, file, folder.replace('https', 'http')), fc.string(), fc.constantFrom('', '/../../x', '\\..\\..\\x', '#', '\n', file)).map(parts => parts.join(''));
  fc.assert(fc.property(fc.oneof(json, fc.webUrl(), near), link => {
    const url = uploadedDocumentUrl(link, 'prov');
    return url === null || (url === link && new URL(url).href.startsWith(folder));
  }), RUNS);
});

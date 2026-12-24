import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { geohashForLocation } from 'geofire-common';

/** The secret part of the links in our emails. */
export const LINK_TOKEN = 'f1c7'.repeat(9);

/** Creates an account whose ID is its name and signs it in. The emulators accept a token without a signature. */
export async function signIn(projectId, name) {
  const uid = name.replaceAll(' ', '-'), email = `${uid}@example.com`;
  const app = getApps().find(({ name }) => name === projectId) ?? initializeApp({ projectId }, projectId);
  await getAuth(app).createUser({ uid, email, emailVerified: true });
  const now = Math.floor(Date.now() / 1000), encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ iss: `https://securetoken.google.com/${projectId}`, aud: projectId, iat: now, exp: now + 3600, auth_time: now, sub: uid, email, email_verified: true, firebase: { identities: {}, sign_in_provider: 'custom' } })}.`;
}

/**
 * Empties a project's database, rate limits included, and writes the made-up
 * records behind public-api.yaml and requests.mjs. Every field a visitor must
 * never see says PRIVATE, so any answer that shows one stands out.
 */
export async function reset(projectId) {
  const emptied = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${projectId}/databases/(default)/documents`, { method: 'DELETE' });
  if (!emptied.ok) throw new Error(`The database could not be emptied: ${emptied.status}`);
  const now = Timestamp.now(), nextMonth = Timestamp.fromMillis(Date.now() + 30 * 24 * 3600_000);
  const account = (id, role) => [`users/${id}`, { role, name: `Fixture ${id}`, email: `${id}@example.com`, phone: '2145550100', createdAt: now }];
  const location = { lat: 33.2487, lng: -111.6343 };
  const mover = {
    status: 'approved', businessName: 'Fixture Movers', bio: 'A made-up crew.', services: ['loading', 'packing'], hourlyRate: 60, minimumHours: 2,
    serviceAreaCities: ['az/queen-creek'], location, geohash: geohashForLocation([location.lat, location.lng]), stripeOnboardingComplete: true, stripeAccountId: 'acct_PRIVATE',
    name: 'PRIVATE name', email: 'PRIVATE@example.com', phone: 'PRIVATE phone', address: 'PRIVATE address', onboarding: { insuranceUploaded: true, insuranceUrl: 'PRIVATE link', idUrl: 'PRIVATE link' }, adminNotes: 'PRIVATE note',
  };
  const job = {
    customerId: 'customer', providerIds: ['provider'], providerName: 'Fixture Movers', employeeIds: ['employee'], agentIds: ['agent'], agentAssignments: { hauling: 'agent' },
    status: 'confirmed', paymentStatus: 'paid', paymentIntentId: 'pi_fixture', price: 180, amountPaid: 180, hourlyRate: 60, hoursReserved: 3, platformFeeCents: 5000, moveDate: '2026-01-15',
    pickupAddress: '1 Fixture Street, Dallas, TX 75201', dropoffAddress: '2 Fixture Street, New York, NY 10001', createdAt: now,
  };
  const finished = { ...job, status: 'completed', completedAt: now, releaseConfirmedAt: now, payoutStatus: 'paid', payeeProviderId: 'provider', reviewRefundEligible: true };
  const quote = { customerId: 'customer', name: 'Fixture customer', email: 'customer@example.com', phone: '2145550100', status: 'new', createdAt: now };
  const custom = { ...quote, isCustomQuote: true, description: 'Two rooms', pickupAddress: '1 Fixture Street', dropoffAddress: '2 Fixture Street', moveDate: '2035-06-15', pricing: { type: 'fixed', total: 500 }, expiresAt: nextMonth };
  const records = Object.fromEntries([
    account('admin', 'admin'), account('agent', 'agent'), account('customer', 'customer'), account('employee', 'employee'), account('new-employee', 'employee'), account('provider', 'provider'),
    ...Array.from({ length: 12 }, (_, n) => account(`customer-${n}`, 'customer')),
    ['employees/employee', { status: 'active' }], ['employees/new-employee', { status: 'pending' }],
    ['agents/agent', { uid: 'agent', status: 'approved', companyName: 'Fixture Van Lines', city: 'Dallas', region: 'TX', country: 'US', roles: ['hauling'], serviceRegions: ['TX'] }],
    ['providers/provider', { ...mover, name: 'Fixture provider', serviceAreaCities: [], location: null, geohash: null }],
    ['providers/fixture-mover', mover], ['providers/fixture-pending', { ...mover, status: 'pending', businessName: 'PRIVATE pending mover' }],
    ['providerCompliance/fixture-mover', { backgroundStatus: 'clear', backgroundNote: 'PRIVATE note', policyNumber: 'PRIVATE number' }],
    ['jobs/fixture-job', job], ['jobSecrets/fixture-job', { releaseCode: '123456' }],
    ['jobs/fixture-asked', { ...job, hoursRequest: { id: 'fixture-hours', hours: 5, fromHours: 3, extraCents: 12000, reason: 'Stairs', requestedBy: 'provider', requestedAt: 0, status: 'pending' } }],
    ['jobs/fixture-finished', finished], ['jobs/fixture-reviewed', { ...finished, reviewed: true, reviewId: 'fixture-review', reviewRating: 5 }],
    ['providers/provider/reviews/fixture-review', { providerId: 'provider', customerName: 'Fixture C.', rating: 5, comment: '', incentivized: true, createdAt: now }],
    ['quotes/fixture-quote', { ...quote, moveSize: '2br', tier: 'standard', pickupZip: '75201', dropoffZip: '10001', details: JSON.stringify({ addOns: { packing: true } }), followUpToken: LINK_TOKEN }],
    ['quotes/fixture-custom', custom], ['quotes/fixture-unclaimed', { ...custom, customerId: '' }],
    ['giftCards/ABCDEFGH', { status: 'active', amount: 50, createdAt: now }],
    ['salesCalls/fixture-call', { repId: 'employee', customerId: 'customer', customerName: 'Fixture customer', followUpOpen: true, createdAt: now }],
    ['networkAlerts/fixture-alert', { resolved: false, agentUid: 'agent', text: 'A made-up alert', at: now }],
    ['agentProspects/fixture-prospect', { company: 'Fixture Prospect', stage: 'prospect', notes: '', createdAt: now }],
    ['blogPosts/fixture-post', { status: 'draft', title: 'A made-up post', createdAt: now }],
    ['appFeedback/fixture-feedback', { type: 'idea', message: 'A made-up idea', status: 'new', byUid: 'customer-0', email: 'customer@example.com', createdAt: now }],
    ['supportTickets/fixture-ticket', { status: 'resolved', feedbackToken: LINK_TOKEN, name: 'PRIVATE name', email: 'PRIVATE@example.com', message: 'PRIVATE message', createdAt: now }],
    [`siteAuditOptOut/${LINK_TOKEN}`, { email: 'PRIVATE@example.com', createdAt: now }],
  ]);
  const db = getFirestore(getApp(projectId)), batch = db.batch();
  for (const [path, data] of Object.entries(records)) batch.set(db.doc(path), data);
  await batch.commit();
}

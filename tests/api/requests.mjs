import { AGENT_AGREEMENT_VERSION, REGIONS } from '../../src/lib/agents.ts';
import { TRAINING_VERSION } from '../../src/lib/server/training.ts';
import { SMS_DISCLOSURE_VERSION } from '../../src/lib/sms-consent.ts';
import { TERMS_VERSION } from '../../src/lib/terms.ts';
import { publicApi } from './public-api.mjs';

const texas = REGIONS.find(region => region.name === 'Texas').code;
const terms = { termsAccepted: true, termsVersion: TERMS_VERSION };
const texts = { smsConsent: true, smsDisclosureVersion: SMS_DISCLOSURE_VERSION, smsSourcePage: '/quote' };
const booking = { providerId: 'fixture-mover', hours: 3, moveDate: '2035-06-15', service: 'loading', preferredStartTime: 'morning', pickupAddress: '1 Fixture Street', dropoffAddress: '2 Fixture Street' };

/** The examples in public-api.yaml. */
const publicRequests = Object.entries(publicApi.paths).flatMap(([path, { parameters: shared = [], ...methods }]) => Object.entries(methods).map(([method, { parameters = [], requestBody }]) => {
  const examples = place => Object.fromEntries([...shared, ...parameters].filter(parameter => parameter.in === place && 'example' in parameter).map(({ name, example }) => [name, String(example)]));
  return [`${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, '[$1]')}`, 'a stranger', requestBody?.content['application/json'].example ?? examples('query'), { params: examples('path'), inQuery: !requestBody }];
}));

/**
 * One request that works for every action of the routes that people outside the
 * office use: [route, who sends it, body or query, options]. checks.mjs sends
 * each as it is, then again and again with one value replaced by something the
 * route does not expect. The admin entries at the end are there because that
 * once caused a server error, or because the route pays someone.
 */
export const REQUESTS = [
  ...publicRequests,

  ['GET /api/account-number', 'customer', {}],
  ['POST /api/agents/apply', 'newcomer', {
    companyName: 'Fixture Van Lines', contactName: 'Fixture Owner', phone: '2145550100', website: 'https://fixture-mover.example', country: 'US', address: '1 Fixture Street', city: 'Dallas', region: texas, postalCode: '75201',
    usdot: '1234567', mcNumber: '123456', otherAuthority: '', yearsInBusiness: 11, trucks: 4, tractors: 1, warehouseSqft: 5000, employees: 6, services: ['Local moving'], roles: ['hauling'], serviceRegions: [texas],
    insuranceCarrier: 'Fixture Insurance', cargoCoverageUsd: 100000, about: 'A made-up company.', agreementAccepted: true, agreementVersion: AGENT_AGREEMENT_VERSION,
  }],
  ['GET /api/agents/me', 'agent', {}],
  ['POST /api/agents/me', 'agent', { action: 'update', trucks: 5, tractors: 1, warehouseSqft: 5000, employees: 6, availableTrucks: 2, services: ['Local moving'], roles: ['hauling'], serviceRegions: [texas], phone: '2145550100', website: 'https://fixture-mover.example', about: 'A made-up company.', capacityNote: 'Two trucks free' }],
  ['POST /api/agents/me', 'agent', { action: 'respond', jobId: 'fixture-job', response: 'accepted' }],
  ['POST /api/app-feedback', 'customer', { type: 'idea', message: 'Show the crew on a map', page: '/dashboard', rating: 5 }],
  ['POST /api/app-feedback', 'employee', { action: 'update', id: 'fixture-feedback', status: 'planned', reply: 'Thanks, we will try it.' }],
  ['POST /api/auth/claim-admin', 'customer', {}],
  ['GET /api/concierge', 'customer', { jobId: 'fixture-job' }],
  ['POST /api/concierge', 'customer', { jobId: 'fixture-job', service: 'storage', note: 'For two months' }],
  ['POST /api/custom-quotes/[id]', 'customer', {}, { params: { id: 'fixture-unclaimed' } }],
  ['POST /api/custom-quotes/claim', 'customer', {}],
  ['GET /api/discounts/verification', 'customer', {}],
  ['POST /api/gift-cards/checkout', 'customer', { amount: 50, recipientName: 'Fixture Friend', recipientEmail: 'friend@example.com', message: 'Happy move!', fromName: 'Fixture' }],
  ['GET /api/jobs/[id]/assignments', 'employee', {}, { params: { id: 'fixture-job' } }],
  ['POST /api/jobs/[id]/assignments', 'provider', { action: 'update', stage: 'note', note: 'On our way', location: { lat: 32.78, lng: -96.8, accuracy: 20 } }, { params: { id: 'fixture-job' } }],
  ['POST /api/jobs/[id]/assignments', 'admin', { action: 'assign', kind: 'agent', assigneeId: 'agent', agentRole: 'origin', note: 'Please pack' }, { params: { id: 'fixture-job' } }],
  ['GET /api/jobs/[id]/details', 'employee', {}, { params: { id: 'fixture-job' } }],
  ['POST /api/jobs/[id]/details', 'employee', { details: { moveDate: '2035-06-16', moveTime: '9 am', pickupAddress: '3 Fixture Street', dropoffAddress: '4 Fixture Street', moveSize: '2br', hoursReserved: 4, specialItems: 'Piano', accessNotes: 'One flight of stairs' }, notify: true, message: 'See you then', reason: 'Customer called' }, { params: { id: 'fixture-job' } }],
  ['POST /api/jobs/complete', 'provider', { jobId: 'fixture-job', code: '123456' }],
  ['POST /api/jobs/hours', 'provider', { action: 'request', jobId: 'fixture-job', hours: 5, reason: 'Stairs' }],
  ['POST /api/jobs/hours', 'customer', { action: 'accept', jobId: 'fixture-asked' }],
  ['POST /api/jobs/hours', 'customer', { action: 'decline', jobId: 'fixture-asked' }],
  ['POST /api/jobs/release', 'customer', { jobId: 'fixture-job' }],
  ['POST /api/leads/new', 'customer', { quoteId: 'fixture-quote', ...texts }],
  ['GET /api/move-documents', 'customer', { jobId: 'fixture-job' }],
  ['POST /api/move-documents', 'customer', { jobId: 'fixture-job', docId: 'valuation', signedName: 'Fixture Customer', choice: 'released', agree: true }],
  ['POST /api/movers/benefits', 'customer', { jobId: 'fixture-reviewed' }],
  ['POST /api/movers/checkout', 'customer', { ...terms, ...texts, phone: '2145550100', requestId: 'fixture-request-0001', items: [{ id: 'item-1', ...booking, region: 'az', city: 'queen-creek', quotedRate: 60 }] }],
  ['POST /api/movers/tip', 'customer', { jobId: 'fixture-reviewed', amountCents: 2000 }],
  ['GET /api/provider/credentials', 'provider', {}],
  ['POST /api/provider/credentials', 'provider', { usdot: '1234567', mcNumber: '123456', stateLicense: 'CAL-T 12345', insuranceCarrier: 'Fixture Insurance', policyNumber: 'FIX-1', insuranceExpires: '2035-06-15', cargoCoverage: 100000, liabilityCoverage: 750000, backgroundConsent: true }],
  ['GET /api/referrals/me', 'customer', {}],
  ['POST /api/reviews', 'customer', { jobId: 'fixture-finished', rating: 5, comment: 'Great crew' }],
  ['GET /api/rewards/me', 'customer', {}],
  ['POST /api/rewards/redeem', 'customer', { code: 'WSM-ABCD-EFGH' }],
  ['GET /api/sales/calls', 'employee', { customerId: 'customer', leadId: 'fixture-quote', email: 'customer@example.com', phone: '2145550100' }],
  ['POST /api/sales/calls', 'employee', {
    callType: 'inbound', service: 'residential', disposition: 'follow-up', customerName: 'Fixture Customer', customerPhone: '2145550100', customerEmail: 'customer@example.com', followUpAt: 'NEXT_WEEK', moveSize: '2br', addOns: ['packing'],
    isStudent: false, isMilitary: false, isExpress: false, pickup: 'Dallas 75201', dropoff: 'New York 10001', moveDate: '2035-06-15', notes: 'Has a piano', checklistProgress: '3/5', answers: { size: { label: 'Home size', answer: 'Two bedrooms' } }, leadId: 'fixture-quote',
  }],
  ['POST /api/sales/calls', 'employee', { action: 'done', id: 'fixture-call' }],
  ['GET /api/service-requests', 'customer', { jobId: 'fixture-job' }],
  ['POST /api/service-requests', 'customer', { jobId: 'fixture-job', type: 'reschedule', reason: 'The closing date moved', requestedDate: '2035-07-01' }],
  ['POST /api/service-requests', 'customer', { jobId: 'fixture-job', type: 'cancel', reason: 'We are staying' }],
  ['POST /api/service-requests', 'customer', { jobId: 'fixture-finished', type: 'claim', reason: 'The table is scratched', item: 'Table', estimatedValue: 120.5, photoPaths: ['claims/customer/fixture-finished/table.jpg'] }],
  ['POST /api/shop/checkout', 'customer', { items: [{ id: 'kit-studio', qty: 1 }], fulfillment: 'with-move', jobId: 'fixture-job', notes: 'Leave at the door' }],
  ['GET /api/shop/orders', 'customer', {}],
  ['GET /api/sms/preferences', 'customer', {}],
  // This route allows 20 changes an hour for each account.
  ['POST /api/sms/preferences', 'customer', { ...texts, phone: '2145550100' }, { perAccount: 15 }],
  ['POST /api/stripe/account', 'provider', {}],
  ['POST /api/stripe/account-link', 'provider', {}],
  ['POST /api/stripe/account-status', 'provider', {}],
  ['POST /api/stripe/checkout', 'customer', { ...terms, ...texts, phone: '2145550100', ...booking, useCredit: true }],
  ['POST /api/stripe/quote-checkout', 'customer', { ...terms, ...texts, phone: '2145550100', quoteId: 'fixture-quote', acceptFullPrice: true, useCredit: true }],
  ['POST /api/stripe/quote-checkout', 'customer', { ...terms, quoteId: 'fixture-custom' }],
  ['POST /api/stripe/verify-session', 'admin', { sessionId: 'cs_test_fixtureguestunpaid' }],
  ['GET /api/training', 'provider', {}],
  ['POST /api/training', 'provider', { version: TRAINING_VERSION, answers: [1, 2, 0, 1] }],

  ['GET /api/admin/leads', 'employee', {}],
  ['POST /api/admin/leads', 'employee', { action: 'claim', id: 'fixture-quote' }],
  ['POST /api/admin/leads', 'employee', { action: 'contacted', id: 'fixture-quote' }],
  ['POST /api/admin/leads', 'employee', { action: 'lost', id: 'fixture-quote', reason: 'Price' }],
  ['POST /api/admin/leads', 'employee', { action: 'note', id: 'fixture-quote', text: 'Call after five' }],
  ['POST /api/admin/leads', 'employee', { action: 'reopen', id: 'fixture-quote' }],
  ['GET /api/admin/lookup', 'employee', { q: 'fixture' }],

  ['POST /api/admin/agents', 'admin', { action: 'vetting', uid: 'agent', key: 'insurance', done: true }],
  ['POST /api/admin/agents', 'admin', { action: 'resolve-alert', id: 'fixture-alert' }],
  ['POST /api/admin/agents', 'admin', { action: 'prospect-update', id: 'fixture-prospect', stage: 'contacted', notes: 'Left a message', nextFollowUp: '2035-06-15' }],
  ['POST /api/admin/blog', 'admin', { action: 'schedule', slug: 'fixture-post', publishAt: 'NEXT_WEEK' }],
  ['POST /api/admin/legends', 'admin', { action: 'safety', group: 'national' }],
  ['POST /api/admin/site-audit/send', 'admin', { batch: [{ to: 'owner@example.com', auditId: 'fixture-audit', companyName: 'Fixture Movers', url: 'https://fixture-mover.example', score: 60, grade: 'C', topGaps: ['No price calculator'] }] }],
  ['POST /api/admin/team', 'admin', { action: 'cancel', email: 'friend@example.com' }],
  ['POST /api/admin/jobs/[id]/release', 'admin', { providerId: 'provider' }, { params: { id: 'fixture-job' } }],
];

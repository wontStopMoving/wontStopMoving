// Firestore rules tests. Run with:
//   firebase emulators:exec --only firestore --project demo-wsm "npm run test:rules"
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, addDoc, collection, collectionGroup, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';
import { TERMS_VERSION, TERMS_DOCUMENT_PATH, termsAcceptance } from '../src/lib/terms.ts';
import { firebaseConfig } from '../src/firebase/config.ts';

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-wsm',
    // The emulator this project starts (firebase.json: 8180, not Firebase's default 8080, so other projects' emulators never collide).
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: Number((process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8180').split(':').pop()) },
  });
});
after(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/boss'), { role: 'admin', email: 'boss@example.com' });
    const db = ctx.firestore();
    await setDoc(doc(db, 'users/cust'), { role: 'customer', email: 'cust@example.com' });
    await setDoc(doc(db, 'users/prov'), { role: 'provider' });
    await setDoc(doc(db, 'users/crew'), { role: 'employee' });
    await setDoc(doc(db, 'providers/prov'), { status: 'approved', stripeAccountId: 'acct_real', rating: 4.8, reviewCount: 3, bio: 'hi' });
    await setDoc(doc(db, 'jobs/j1'), { customerId: 'cust', providerIds: ['prov'], employeeIds: ['crew'], status: 'confirmed', paymentStatus: 'paid', price: 500, amountPaid: 500 });
    await setDoc(doc(db, 'jobs/done'), { customerId: 'cust', providerIds: ['prov'], employeeIds: [], status: 'completed', paymentStatus: 'paid', amountPaid: 500 });
    await setDoc(doc(db, 'jobSecrets/j1'), { customerId: 'cust', releaseCode: '123456', failedAttempts: 0 });
  });
});

const as = (uid, token = {}) => env.authenticatedContext(uid, token).firestore();

test('legacy provider text preferences stay private and cannot bypass server consent', async () => {
  const ref=doc(as('prov'),'providerSmsPreferences/prov');
  await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),'providerSmsPreferences/prov'),{phone:'+15555550123',enabled:true,consentedAt:Timestamp.now()}));
  await assertFails(setDoc(ref,{phone:'+15555550123',enabled:true,consentedAt:serverTimestamp()}));
  await assertSucceeds(getDoc(ref));
  await assertFails(getDoc(doc(as('cust'),'providerSmsPreferences/prov')));
  await assertFails(setDoc(doc(as('cust'),'providerSmsPreferences/cust'),{phone:'+15555550123',enabled:true,consentedAt:serverTimestamp()}));
  await assertFails(setDoc(ref,{phone:'bad',enabled:true,consentedAt:serverTimestamp()}));
  await assertFails(setDoc(ref,{phone:'+15555550123',enabled:true,consentedAt:Timestamp.fromMillis(0)}));
  await assertFails(setDoc(ref,{phone:'',enabled:false,consentedAt:serverTimestamp()}));
});

test('provider pricing cannot be saved below $45/hour or a two-hour minimum, including by browser admins', async () => {
  for (const uid of ['prov','boss']) {
    await assertFails(updateDoc(doc(as(uid),'providers/prov'),{hourlyRate:44.99,minimumHours:2}));
    await assertFails(updateDoc(doc(as(uid),'providers/prov'),{hourlyRate:45,minimumHours:1}));
    await assertFails(updateDoc(doc(as(uid),'providers/prov'),{hourlyRate:45,minimumHours:2.5}));
    await assertSucceeds(updateDoc(doc(as(uid),'providers/prov'),{hourlyRate:45,minimumHours:2}));
  }
  await assertFails(setDoc(doc(as('new-provider'),'providers/new-provider'),{status:'pending',hourlyRate:10,minimumHours:2}));
});

const storedFile = (uid, folder = 'verifications') => `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/${folder}%2F${uid}%2FidFront_1765843200000_My_ID.jpg?alt=media&token=2f6a1c9e-0b1d-4c58-9a51-6a0c9d1f7e10`;
// Every one of these would open somewhere other than the owner's own uploads.
const unsafeLinks = uid => [
  'javascript:alert(document.domain)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'https://example.com/id.jpg', 'uploaded:id.jpg', '', 7, { href: storedFile(uid) },
  storedFile(uid).replace('https:', 'http:'), storedFile('someone-else'), storedFile(uid, 'claims'),
  storedFile(uid).replace(firebaseConfig.storageBucket, 'attacker.appspot.com'), `${storedFile(uid)}/../../../../v0/b/attacker/o/page.html`, `javascript:alert(1)//${storedFile(uid)}`,
];

test('providers can only save document links to their own uploads', async () => {
  const mine = doc(as('prov'), 'providers/prov');
  for (const field of ['onboarding.insuranceUrl', 'onboarding.selfieUrl', 'onboarding.idFrontUrl', 'onboarding.idBackUrl', 'insuranceDocs']) {
    for (const link of unsafeLinks('prov')) await assertFails(updateDoc(mine, { [field]: link }));
    await assertSucceeds(updateDoc(mine, { [field]: storedFile('prov') }));
  }
  // The dashboard writes the whole onboarding map, then the same fields one by one.
  await assertFails(setDoc(mine, { onboarding: { insuranceUploaded: true, insuranceUrl: 'javascript:alert(1)' } }, { merge: true }));
  await assertSucceeds(setDoc(mine, { onboarding: { insuranceUploaded: true, insuranceUrl: storedFile('prov', 'providers'), insurancePath: 'verifications/prov/x' } }, { merge: true }));
  const signup = link => setDoc(doc(as('fresh'), 'providers/fresh'), { status: 'pending', ...(link ? { onboarding: { insuranceUrl: link } } : {}) });
  await assertFails(signup('javascript:alert(1)'));
  await assertSucceeds(signup());
});

test('an unusable link already on file does not block a provider from other edits', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'providers/prov'), { 'onboarding.insuranceUrl': 'uploaded:coi.pdf' }));
  const mine = doc(as('prov'), 'providers/prov');
  await assertSucceeds(updateDoc(mine, { bio: 'Updated' }));
  await assertFails(updateDoc(mine, { 'onboarding.insuranceUrl': 'uploaded:other.pdf' }));
  await assertSucceeds(updateDoc(mine, { 'onboarding.insuranceUrl': storedFile('prov') }));
});

test('applicants can only save document links to their own uploads', async () => {
  await assertSucceeds(setDoc(doc(as('crew'), 'employees/crew'), { status: 'applicant' }));
  const mine = doc(as('crew'), 'employees/crew');
  for (const field of ['selfie', 'idFront', 'idBack']) {
    for (const link of unsafeLinks('crew')) await assertFails(updateDoc(mine, { [`verification.${field}`]: link }));
    await assertSucceeds(updateDoc(mine, { 'verification.idType': 'passport', [`verification.${field}`]: storedFile('crew', 'applicants'), [`verification.${field}At`]: '2026-12-21T00:00:00.000Z' }));
  }
  await assertFails(setDoc(doc(as('fresh'), 'employees/fresh'), { status: 'applicant', verification: { selfie: 'javascript:alert(1)' } }));
});

test('custom quotes are private until claimed and their pricing and scope cannot be rewritten in browsers', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'quotes/custom'), { isCustomQuote: true, customerId: 'cust', status: 'new', description: 'Two movers', pricing: { type: 'fixed', total: 500 } });
    await setDoc(doc(ctx.firestore(), 'quotes/unclaimed'), { isCustomQuote: true, customerId: '', status: 'new' });
  });
  await assertSucceeds(getDoc(doc(as('cust'), 'quotes/custom')));
  await assertFails(getDoc(doc(as('prov'), 'quotes/custom')));
  await assertFails(getDoc(doc(as('cust'), 'quotes/unclaimed')));
  for (const uid of ['cust', 'boss']) {
    for (const change of [{ pricing: { type: 'fixed', total: 1 } }, { description: 'changed scope' }, { customerId: 'other' }, { isCustomQuote: false }]) await assertFails(updateDoc(doc(as(uid), 'quotes/custom'), change));
    await assertFails(setDoc(doc(as(uid), 'quotes/forged'), { customerId: uid, status: 'new', isCustomQuote: true, pricing: { type: 'fixed', total: 1 }, termsAcceptance: termsAcceptance(uid, 'quote', serverTimestamp()) }));
  }
  await assertSucceeds(updateDoc(doc(as('boss'), 'quotes/custom'), { status: 'expired' }));
});

test('a new signup cannot make itself admin with the old invite flag', async () => {
  await assertFails(setDoc(doc(as('mallory'), 'users/mallory'), { role: 'admin', adminInviteVerified: true }));
});

test('a new signup using the admin@ email cannot make itself admin', async () => {
  const db = as('m2', { email: 'admin@wontstopmoving.com', email_verified: true });
  await assertFails(setDoc(doc(db, 'users/m2'), { role: 'admin' }));
});

test('normal signups still work for customer, employee and provider', async () => {
  for (const role of ['customer', 'employee', 'provider']) {
    const uid = `u-${role}`;
    await assertSucceeds(setDoc(doc(as(uid), `users/${uid}`), { role, ...(role === 'customer' ? { termsAcceptance: termsAcceptance(uid, 'signup', serverTimestamp()) } : {}) }));
  }
});

test('customer signup requires explicit current terms with a Firebase-generated timestamp', async () => {
  const uid = 'terms-signup';
  const db = as(uid);
  const valid = () => termsAcceptance(uid, 'signup', serverTimestamp());
  await assertFails(setDoc(doc(db, `users/${uid}`), { role: 'customer' }));
  for (const change of [{ accepted: false }, { version: 'old-version' }, { documentPath: '/terms/old' }, { acceptedBy: 'someone-else' }, { context: 'quote' }, { acceptedAt: Timestamp.fromMillis(0) }]) {
    await assertFails(setDoc(doc(db, `users/${uid}`), { role: 'customer', termsAcceptance: { ...valid(), ...change } }));
  }
  await assertSucceeds(setDoc(doc(db, `users/${uid}`), { role: 'customer', termsAcceptance: valid() }));
  const saved = (await getDoc(doc(db, `users/${uid}`))).data().termsAcceptance;
  assertCurrentAgreement(saved, uid, 'signup');
  for (const client of [db, as('boss')]) {
    await assertFails(updateDoc(doc(client, `users/${uid}`), { 'termsAcceptance.accepted': false }));
  }
  await assertSucceeds(updateDoc(doc(db, `users/${uid}`), { name: 'Updated name' }));
});

function assertCurrentAgreement(saved, uid, context) {
  if (saved.version !== TERMS_VERSION || saved.documentPath !== TERMS_DOCUMENT_PATH || saved.acceptedBy !== uid || saved.context !== context || saved.accepted !== true || Math.abs(Date.now() - saved.acceptedAt.toMillis()) > 30000) {
    throw new Error('Agreement metadata was not stored with the current version and server timestamp.');
  }
}

test('a user cannot change their own role to admin', async () => {
  await assertFails(updateDoc(doc(as('cust'), 'users/cust'), { role: 'admin' }));
  await assertSucceeds(updateDoc(doc(as('cust'), 'users/cust'), { name: 'New name' }));
});

test('an existing admin can grant admin', async () => {
  await assertSucceeds(setDoc(doc(as('boss'), 'users/newadmin'), { role: 'admin' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/cust'), { role: 'admin' }));
});

test('only admins can list users', async () => {
  await assertFails(getDocs(collection(as('cust'), 'users')));
  await assertSucceeds(getDocs(collection(as('boss'), 'users')));
});

test('support tickets and intake counters cannot be read or written directly by browser clients', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'supportTickets/private'), { email: 'private@example.com', message: 'Private enquiry' });
    await setDoc(doc(ctx.firestore(), 'supportIntakeLimits/private'), { count: 1 });
  });
  for (const db of [env.unauthenticatedContext().firestore(), as('cust'), as('prov'), as('crew'), as('boss')]) {
    await assertFails(getDoc(doc(db, 'supportTickets/private')));
    await assertFails(getDocs(collection(db, 'supportTickets')));
    await assertFails(setDoc(doc(db, 'supportTickets/injected'), { message: 'Bypass intake' }));
    await assertFails(updateDoc(doc(db, 'supportTickets/private'), { status: 'resolved' }));
    await assertFails(getDoc(doc(db, 'supportIntakeLimits/private')));
    await assertFails(setDoc(doc(db, 'supportIntakeLimits/private'), { count: 0 }));
  }
});

test('per-checkout agreement receipts are private and server-managed', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'checkoutTerms/private'), { customerId: 'cust', quoteId: 'q', termsAcceptance: { accepted: true } });
  });
  for (const db of [env.unauthenticatedContext().firestore(), as('cust'), as('prov'), as('boss')]) {
    await assertFails(getDoc(doc(db, 'checkoutTerms/private')));
    await assertFails(getDocs(collection(db, 'checkoutTerms')));
    await assertFails(setDoc(doc(db, 'checkoutTerms/forged'), { customerId: 'cust' }));
    await assertFails(updateDoc(doc(db, 'checkoutTerms/private'), { 'termsAcceptance.accepted': false }));
  }
});

test('only the customer and admins can read a release code; providers cannot', async () => {
  await assertSucceeds(getDoc(doc(as('cust'), 'jobSecrets/j1')));
  await assertSucceeds(getDoc(doc(as('boss'), 'jobSecrets/j1')));
  await assertFails(getDoc(doc(as('prov'), 'jobSecrets/j1')));
  await assertFails(getDoc(doc(as('crew'), 'jobSecrets/j1')));
  await assertFails(setDoc(doc(as('cust'), 'jobSecrets/j1'), { customerId: 'cust', releaseCode: '000000' }));
});

test('nobody but admins can create jobs from the browser', async () => {
  await assertFails(setDoc(doc(as('cust'), 'jobs/fake'), { customerId: 'cust', status: 'confirmed', paymentStatus: 'paid', price: 1 }));
  await assertSucceeds(setDoc(doc(as('boss'), 'jobs/admin-made'), { customerId: 'cust', status: 'pending_payment' }));
});

test('customers cannot change price, status or payment on their job', async () => {
  for (const change of [{ price: 1 }, { status: 'completed' }, { paymentStatus: 'paid' }, { providerIds: ['cust'] }]) {
    await assertFails(updateDoc(doc(as('cust'), 'jobs/j1'), change));
  }
  await assertFails(updateDoc(doc(as('cust'), 'jobs/j1'), { reviewed: true }));
});

test('providers can only toggle confirmed/in-progress, never complete or reprice', async () => {
  await assertSucceeds(updateDoc(doc(as('prov'), 'jobs/j1'), { status: 'in-progress' }));
  await assertFails(updateDoc(doc(as('prov'), 'jobs/j1'), { status: 'completed' }));
  await assertFails(updateDoc(doc(as('prov'), 'jobs/j1'), { price: 9999 }));
  await assertFails(updateDoc(doc(as('prov'), 'jobs/j1'), { payoutStatus: 'paid' }));
});

test('crew can save notes but cannot complete a job', async () => {
  await assertSucceeds(updateDoc(doc(as('crew'), 'jobs/j1'), { employeeNotes: 'ok', crewStatus: 'Delivered' }));
  await assertFails(updateDoc(doc(as('crew'), 'jobs/j1'), { status: 'completed' }));
});

test('providers cannot change their payout account, approval or rating', async () => {
  for (const change of [{ stripeAccountId: 'acct_attacker' }, { status: 'suspended' }, { rating: 5 }, { reviewCount: 99 }, { stripeOnboardingComplete: true }]) {
    await assertFails(updateDoc(doc(as('prov'), 'providers/prov'), change));
  }
  await assertSucceeds(updateDoc(doc(as('prov'), 'providers/prov'), { bio: 'Updated bio' }));
  await assertFails(setDoc(doc(as('new-prov'), 'providers/new-prov'), { status: 'pending', stripeAccountId: 'acct_x' }));
  await assertSucceeds(setDoc(doc(as('new-prov'), 'providers/new-prov'), { status: 'pending', rating: 0, reviewCount: 0 }));
  await assertFails(updateDoc(doc(as('new-prov'), 'providers/new-prov'), { status: 'approved' }));
});

test('a Google provider with an unfinished application can complete it without touching approval', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users/g-prov'), { id: 'g-prov', role: 'provider', email: 'g@example.com' });
    await setDoc(doc(ctx.firestore(), 'providers/g-prov'), { uid: 'g-prov', status: 'pending', rating: 0, reviewCount: 0, services: ['moving'] });
  });
  const db = as('g-prov');
  await assertSucceeds(setDoc(doc(db, 'users/g-prov'), { phone: '4155550100', role: 'provider', state: 'CA' }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'providers/g-prov'), { phone: '4155550100', businessName: 'G Movers', termsAccepted: true, onboardingStep: 2 }, { merge: true }));
  await assertFails(setDoc(doc(db, 'providers/g-prov'), { status: 'approved', onboardingStep: 2 }, { merge: true }));
  await assertFails(setDoc(doc(db, 'users/g-prov'), { role: 'admin' }, { merge: true }));
});

test('reviews and incentive eligibility can only be recorded by the server', async () => {
  const review = { jobId: 'done', customerId: 'cust', rating: 5, comment: 'Great' };
  await assertFails(setDoc(doc(as('prov'), 'providers/prov/reviews/done'), { ...review, customerId: 'prov' }));
  await assertFails(setDoc(doc(as('cust'), 'providers/prov/reviews/j1'), { ...review, jobId: 'j1' }));
  await assertFails(addDoc(collection(as('cust'), 'providers/prov/reviews'), review));
  await assertFails(setDoc(doc(as('cust'), 'providers/prov/reviews/done'), review));
  await assertFails(setDoc(doc(as('cust'), 'providers/prov/reviews/done'), { ...review, rating: 1 }));
});

test('cart allocations, money operations, tips and delivery queues are private and server-managed', async () => {
  for (const path of ['moverOrders/private', 'moneyOperations/private', 'moveTips/private', 'smsOutbox/private','smsConsentProfiles/private','smsConsentProfiles/private/history/private','smsSuppressions/private','twilioWebhookEvents/private','phoneInbox/private','phoneRecordings/private']) {
    await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(),path),{customerId:'cust',amount:500,body:'private'}));
    for (const uid of ['cust','prov','crew','boss']) {
      await assertFails(getDoc(doc(as(uid),path)));
      await assertFails(setDoc(doc(as(uid),path),{status:'paid'}));
    }
  }
  for (const change of [{reviewRefundEligible:true},{reviewRefundStatus:'refunded'},{tipCents:500},{releaseConfirmedAt:serverTimestamp()},{allocatedCents:1}]) await assertFails(updateDoc(doc(as('cust'),'jobs/j1'),change));
});

test('quotes: only for yourself, starting as new; no reassigning or status changes', async () => {
  await assertFails(addDoc(collection(env.unauthenticatedContext().firestore(), 'quotes'), { customerId: 'cust', status: 'new' }));
  await assertFails(addDoc(collection(as('prov'), 'quotes'), { customerId: 'cust', status: 'new' }));
  await assertFails(setDoc(doc(as('cust'), 'quotes/q1'), { customerId: 'cust', status: 'processed' }));
  await assertSucceeds(setDoc(doc(as('cust'), 'quotes/q1'), { customerId: 'cust', status: 'new', moveSize: '2br', termsAcceptance: termsAcceptance('cust', 'quote', serverTimestamp()) }));
  await assertSucceeds(getDoc(doc(as('boss'), 'quotes/q1')));
  await assertFails(getDoc(doc(as('prov'), 'quotes/q1')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'quotes/q1')));
  await assertSucceeds(updateDoc(doc(as('cust'), 'quotes/q1'), { moveSize: '3br' }));
  await assertFails(updateDoc(doc(as('cust'), 'quotes/q1'), { status: 'processed' }));
  // Lead tracking is server-only: customers can't mark their own lead contacted, assigned or lost.
  for (const change of [{ leadStatus: 'lost' }, { assignedTo: 'cust' }, { firstContactAt: serverTimestamp() }, { leadNotifiedAt: serverTimestamp() }, { followUpsStopped: false }, { followUpStep: 0 }, { followUpToken: 'x' }, { referralCode: 'ABCD2345' }, { leadSource: { utmSource: 'x' } }]) await assertFails(updateDoc(doc(as('cust'), 'quotes/q1'), change));
  await assertFails(updateDoc(doc(as('cust'), 'quotes/q1'), { customerId: 'prov' }));
  for (const change of [{ paymentStatus: 'paid' }, { checkoutSessionId: 'cs_forged' }, { paymentFailedAt: 'forged' }, { bookingTermsAcceptance: { accepted: true } }]) {
    await assertFails(updateDoc(doc(as('cust'), 'quotes/q1'), change));
    await assertFails(setDoc(doc(as('cust'), 'quotes/q-new'), { customerId: 'cust', status: 'new', ...change }));
  }
  // Staff and admin-pricing fields can't be set on create either (#127 prices are admin-only).
  const fresh = () => ({ customerId: 'cust', status: 'new', moveSize: '4br+', termsAcceptance: termsAcceptance('cust', 'quote', serverTimestamp()) });
  await assertSucceeds(setDoc(doc(as('cust'), 'quotes/q-fresh'), { ...fresh(), referralCode: 'ABCD2345', leadSource: { utmSource: 'x' } }));
  for (const change of [{ adjustedTotal: 1 }, { adjustedBy: 'boss' }, { adjustedAt: serverTimestamp() }, { adjustments: [{ type: 'price', by: 'boss', to: 1 }] }, { leadStatus: 'booked' }, { assignedTo: 'cust' }, { followUpToken: 'x' }, { followUpsStopped: true }]) {
    await assertFails(setDoc(doc(as('cust'), 'quotes/q-staff'), { ...fresh(), ...change }));
  }
  await assertSucceeds(setDoc(doc(as('boss'), 'quotes/q-admin'), { customerId: 'cust', status: 'new', adjustedTotal: 900, adjustedBy: 'boss' }));
});

test('a quote is locked for its customer once staff price it, a checkout starts or it is closed', async () => {
  const quote = { customerId: 'cust', status: 'new', moveSize: 'studio', pickupZip: '94110', dropoffZip: '94607' };
  const locked = { priced: { adjustedTotal: 900 }, open: { checkoutSessionId: 'cs_1', paymentStatus: 'pending' }, failed: { checkoutSessionId: 'cs_1', paymentStatus: 'failed' }, paid: { status: 'processed', checkoutSessionId: 'cs_1', paymentStatus: 'paid' }, expired: { status: 'expired' } };
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'quotes/open-to-edits'), quote);
    for (const [id, state] of Object.entries(locked)) await setDoc(doc(ctx.firestore(), `quotes/${id}`), { ...quote, ...state });
  });
  const changes = [{ dropoffZip: '10001' }, { dropoffAddress: '1 Far Away Ave, 10001' }, { moveDate: '2027-01-01' }, { moveSize: '4br+' }, { details: '{}' }, { preferredProviderId: 'other' }];
  for (const change of changes) {
    await assertSucceeds(updateDoc(doc(as('cust'), 'quotes/open-to-edits'), change));
    for (const id of Object.keys(locked)) await assertFails(updateDoc(doc(as('cust'), `quotes/${id}`), change));
  }
  await assertSucceeds(updateDoc(doc(as('boss'), 'quotes/priced'), { moveDate: '2027-01-01' }));
});

test('customer quotes reject missing or forged agreement metadata and preserve acceptance on edits', async () => {
  const db = as('cust');
  const ref = doc(db, 'quotes/terms-quote');
  const quote = { customerId: 'cust', status: 'new', moveSize: 'studio' };
  await assertFails(setDoc(ref, quote));
  for (const change of [{ accepted: false }, { version: 'old-version' }, { acceptedBy: 'boss' }, { context: 'signup' }, { acceptedAt: Timestamp.fromMillis(0) }]) {
    await assertFails(setDoc(ref, { ...quote, termsAcceptance: { ...termsAcceptance('cust', 'quote', serverTimestamp()), ...change } }));
  }
  await assertSucceeds(setDoc(ref, { ...quote, termsAcceptance: termsAcceptance('cust', 'quote', serverTimestamp()) }));
  assertCurrentAgreement((await getDoc(ref)).data().termsAcceptance, 'cust', 'quote');
  for (const client of [db, as('boss')]) {
    await assertFails(updateDoc(doc(client, 'quotes/terms-quote'), { 'termsAcceptance.version': 'rewritten' }));
  }
  await assertSucceeds(updateDoc(ref, { phone: '6505550100' }));
});

test('browser admins cannot invent another customer agreement or rewrite a booking agreement', async () => {
  const boss = as('boss');
  await assertFails(setDoc(doc(boss, 'users/forged-customer'), { role: 'customer', termsAcceptance: termsAcceptance('forged-customer', 'signup', serverTimestamp()) }));
  await assertFails(setDoc(doc(boss, 'quotes/forged-consent'), { customerId: 'cust', status: 'new', termsAcceptance: termsAcceptance('cust', 'quote', serverTimestamp()) }));
  await assertFails(setDoc(doc(boss, 'jobs/forged-consent'), { customerId: 'cust', termsAcceptance: termsAcceptance('cust', 'booking', serverTimestamp()) }));
  // Staff can still create a lead without pretending that its customer agreed.
  await assertSucceeds(setDoc(doc(boss, 'quotes/staff-lead'), { customerId: 'cust', status: 'new' }));
  await env.withSecurityRulesDisabled(async ctx => {
    await updateDoc(doc(ctx.firestore(), 'jobs/j1'), { termsAcceptance: termsAcceptance('cust', 'booking', Timestamp.now()) });
  });
  await assertFails(updateDoc(doc(boss, 'jobs/j1'), { 'termsAcceptance.version': 'rewritten' }));
  await assertSucceeds(updateDoc(doc(boss, 'jobs/j1'), { employeeIds: ['crew'] }));
});

test('job chat: participants post plain text, as themselves, at the server time', async () => {
  const message = { senderId: 'prov', text: 'On my way', createdAt: serverTimestamp() };
  const send = (uid, data) => addDoc(collection(as(uid), 'jobs/j1/messages'), data);
  await assertSucceeds(send('prov', message));
  await assertSucceeds(send('cust', { ...message, senderId: 'cust', text: 'x'.repeat(2000) }));
  await assertSucceeds(send('prov', { ...message, senderName: 'Crew' })); // Tabs opened before the chat dropped names still send one.
  await assertFails(send('prov', { ...message, senderId: 'cust' }));
  await assertFails(send('other', { ...message, senderId: 'other' })); // Not on this job.
  const { createdAt, ...undated } = message;
  for (const bad of [undated, { ...message, createdAt: 'now' }, { ...message, createdAt: Timestamp.fromMillis(0) }, { ...message, text: '' }, { ...message, text: 'x'.repeat(2001) },
    { ...message, text: { html: 'Hi' } }, { ...message, senderName: 'x'.repeat(201) }, { ...message, senderName: 5 }, { ...message, fromStaff: true }]) await assertFails(send('prov', bad));
});

test('agent, competitor and admin-invite records are server-only, and nobody can sign themselves up as an agent', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'agents/ag1'), { status: 'pending', companyName: 'X' });
    await setDoc(doc(ctx.firestore(), 'competitors/c1'), { name: 'Rival' });
    await setDoc(doc(ctx.firestore(), 'adminInvites/x@example.com'), { status: 'pending' });
  });
  for (const path of ['agents/ag1', 'competitors/c1', 'adminInvites/x@example.com', 'agentProspects/p1', 'competitorSettings/us']) {
    await assertFails(getDoc(doc(as('ag1'), path)));
    await assertFails(setDoc(doc(as('ag1'), path), { status: 'approved' }));
  }
  await assertFails(getDoc(doc(as('boss'), 'agents/ag1'))); // Even admins go through the server API.
  await assertFails(setDoc(doc(as('self-agent'), 'users/self-agent'), { role: 'agent' }));
  await assertFails(setDoc(doc(as('x-user'), 'adminInvites/x-user@example.com'), { status: 'pending' }));
});

test('the move change log is server-only', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'jobs/logjob'), { customerId: 'cust', employeeIds: ['crew1'], status: 'confirmed' });
    await setDoc(doc(ctx.firestore(), 'jobs/logjob/changes/c1'), { by: 'Admin' });
  });
  await assertFails(getDoc(doc(as('cust'), 'jobs/logjob/changes/c1')));
  await assertFails(setDoc(doc(as('crew1'), 'jobs/logjob/changes/c2'), { by: 'me' }));
  await assertFails(updateDoc(doc(as('crew1'), 'jobs/logjob'), { moveDate: '2027-01-01' })); // Edits go through the server.
});

test('the job activity log is server-only, even for the team', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'jobs/actjob'), { customerId: 'cust', providerIds: ['prov1'], status: 'confirmed' });
    await setDoc(doc(ctx.firestore(), 'jobs/actjob/activity/a1'), { type: 'assigned' });
  });
  await assertFails(getDoc(doc(as('prov1'), 'jobs/actjob/activity/a1')));
  await assertFails(setDoc(doc(as('prov1'), 'jobs/actjob/activity/a2'), { type: 'update', by: 'forged' }));
  await assertFails(updateDoc(doc(as('prov1'), 'jobs/actjob'), { providerIds: ['prov1', 'friend'] }));
});

test('mover registry data is server-only', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'registryStates/CA'), { count: 1 });
    await setDoc(doc(ctx.firestore(), 'registryEnrichment/123'), { kind: 'local_mover' });
  });
  for (const path of ['registryStates/CA', 'registryEnrichment/123', 'competitorSettings/us/history/2026-11-11', 'competitors/c1/history/2026-11-11']) {
    await assertFails(getDoc(doc(as('boss'), path)));
    await assertFails(setDoc(doc(as('boss'), path), { x: 1 }));
  }
});

test('market radar data is server-only', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'registryEvents/closed-1'), { type: 'closed' });
    await setDoc(doc(ctx.firestore(), 'takeovers/1'), { stage: 'new' });
  });
  for (const path of ['registryEvents/closed-1', 'takeovers/1', 'marketSettings/radar', 'networkAlerts/a1', 'priceIntel/1']) {
    await assertFails(getDoc(doc(as('boss'), path)));
    await assertFails(setDoc(doc(as('boss'), path), { x: 1 }));
  }
});

test('feedback, research and shop orders are server-only', async () => {
  for (const path of ['appFeedback/f1', 'agentResearch/123', 'shopOrders/o1']) {
    await assertFails(getDoc(doc(as('boss'), path)));
    await assertFails(setDoc(doc(as('boss'), path), { x: 1 }));
  }
});

test('account numbers are set server-side only: users cannot add or change their own (#187)', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'users/acct-owner'), { role: 'customer', name: 'Owner', accountNumber: 'WSM-11111' }));
  await assertFails(updateDoc(doc(as('acct-owner'), 'users/acct-owner'), { accountNumber: 'WSM-00001' }));
  await assertSucceeds(updateDoc(doc(as('acct-owner'), 'users/acct-owner'), { name: 'Owner Two' }));
  await assertFails(setDoc(doc(as('acct-new'), 'users/acct-new'), { role: 'provider', name: 'New', accountNumber: 'WSM-22222' }));
  await assertFails(getDoc(doc(as('acct-owner'), 'accountNumbers/WSM-11111')));
});

test('provider documents are private: only the owner and admins can read them (GHSA-7gq9-43jp-23cm)', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'providers/pend'), { status: 'pending', email: 'p@example.com', phone: '4155550100', address: '1 Main St', location: { lat: 37.7, lng: -122.4 } }));
  for (const id of ['prov', 'pend']) {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), `providers/${id}`)));
    await assertFails(getDoc(doc(as('cust'), `providers/${id}`)));
  }
  await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'providers')));
  await assertFails(getDocs(collection(as('cust'), 'providers')));
  await assertSucceeds(getDoc(doc(as('prov'), 'providers/prov')));
  await assertSucceeds(getDoc(doc(as('boss'), 'providers/pend')));
  await assertSucceeds(getDocs(collection(as('boss'), 'providers')));
  // Reviews stay public.
  await assertSucceeds(getDocs(collection(env.unauthenticatedContext().firestore(), 'providers/prov/reviews')));
});

test('providers cannot grant themselves featured, verified or employee status (GHSA-7gq9-43jp-23cm)', async () => {
  const base = { status: 'pending', rating: 0, reviewCount: 0, isEmployee: false, services: [] };
  for (const extra of [{ featured: true }, { featured: false }, { verified: true }, { topRated: true }, { jobsCompleted: 99 }, { isEmployee: true }]) {
    await assertFails(setDoc(doc(as('np'), 'providers/np'), { ...base, ...extra }), JSON.stringify(extra));
  }
  await assertSucceeds(setDoc(doc(as('np'), 'providers/np'), base));
  for (const change of [{ featured: true }, { isEmployee: true }, { verified: true }, { topRated: true }, { jobsCompleted: 5 }]) {
    await assertFails(updateDoc(doc(as('np'), 'providers/np'), change), JSON.stringify(change));
  }
  await assertSucceeds(updateDoc(doc(as('boss'), 'providers/np'), { featured: true }));
});

test('employee applicants cannot set their own status or admin fields (GHSA-7gq9-43jp-23cm)', async () => {
  const ack = { accepted: true, version: '2026-11-08', acceptedBy: 'cand', acceptedAt: serverTimestamp() };
  await assertFails(setDoc(doc(as('cand'), 'employees/cand'), { id: 'cand', status: 'training', applicationAcknowledgment: ack }));
  await assertFails(setDoc(doc(as('cand'), 'employees/cand'), { id: 'cand', status: 'applicant', assignedJobIds: ['j1'], applicationAcknowledgment: ack }));
  await assertFails(setDoc(doc(as('cand'), 'employees/cand'), { id: 'cand', status: 'applicant', region: 'CA', applicationAcknowledgment: ack }));
  // The real careers sign-up payload still works.
  await assertSucceeds(setDoc(doc(as('cand'), 'employees/cand'), { id: 'cand', userId: 'cand', status: 'applicant', onboardingStep: 2, applicationAcknowledgment: ack, createdAt: serverTimestamp() }));
  // The details and ID-upload steps still work.
  await assertSucceeds(updateDoc(doc(as('cand'), 'employees/cand'), { city: 'Oakland', state: 'CA', zipCode: '94607', hasDotVehicle: false, onboardingStep: 3 }));
  await assertSucceeds(updateDoc(doc(as('cand'), 'employees/cand'), { 'verification.idType': 'drivers_license', 'verification.selfie': storedFile('cand', 'applicants'), onboardingStep: 4, status: 'applicant' }));
  for (const change of [{ status: 'active' }, { status: 'training' }, { assignedJobIds: ['j1'] }, { region: 'CA' }, { statusUpdatedBy: 'boss' }]) {
    await assertFails(updateDoc(doc(as('cand'), 'employees/cand'), change), JSON.stringify(change));
  }
  await assertSucceeds(updateDoc(doc(as('boss'), 'employees/cand'), { status: 'training', region: 'CA' }));
});

test('candidate applications cannot be written from browsers, signed in or not (GHSA-7gq9-43jp-23cm)', async () => {
  await assertFails(addDoc(collection(env.unauthenticatedContext().firestore(), 'applications'), { name: 'spam', body: 'x'.repeat(1000) }));
  await assertFails(addDoc(collection(as('cust'), 'applications'), { name: 'spam' }));
  await assertFails(addDoc(collection(as('boss'), 'applications'), { name: 'spam' }));
});

test('discount verifications can only be accessed through server endpoints', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'discountVerifications/cust'), { uid: 'cust', type: 'student', status: 'pending', documentPath: 'discountProofs/cust/1.jpg' }));
  await assertFails(getDoc(doc(as('cust'), 'discountVerifications/cust')));
  await assertFails(getDoc(doc(as('prov'), 'discountVerifications/cust')));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'discountVerifications/cust')));
  await assertFails(getDocs(collection(as('cust'), 'discountVerifications')));
  await assertFails(getDocs(collection(as('boss'), 'discountVerifications')));
  for (const who of ['cust', 'boss']) {
    await assertFails(setDoc(doc(as(who), 'discountVerifications/cust'), { uid: 'cust', type: 'student', status: 'approved', expiresAt: null }));
    await assertFails(updateDoc(doc(as(who), 'discountVerifications/cust'), { status: 'approved' }));
  }
  await assertFails(setDoc(doc(as('newcust'), 'discountVerifications/newcust'), { uid: 'newcust', type: 'senior', status: 'approved' }));
});

test('staff lead notes are server-only: customers can read their quote but never the notes', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'quotes/q-notes'), { customerId: 'cust', status: 'new', name: 'Cust' });
    await setDoc(doc(ctx.firestore(), 'leadStaffNotes/q-notes'), { quoteId: 'q-notes', notes: [{ text: 'internal', by: 'boss', byName: 'Boss', at: 1 }] });
  });
  await assertSucceeds(getDoc(doc(as('cust'), 'quotes/q-notes')));
  await assertFails(getDoc(doc(as('cust'), 'leadStaffNotes/q-notes')));
  await assertFails(getDoc(doc(as('boss'), 'leadStaffNotes/q-notes')));
  await assertFails(setDoc(doc(as('cust'), 'leadStaffNotes/q-notes'), { notes: [] }));
  await assertFails(setDoc(doc(as('boss'), 'leadStaffNotes/q-x'), { notes: [] }));
  // Customers still cannot write staff notes onto their own quote.
  await assertFails(updateDoc(doc(as('cust'), 'quotes/q-notes'), { leadNotes: [{ text: 'x' }] }));
});

// Every record type with a rule, and exactly who may do what with one.
// n = not signed in, s = a stranger, c = the customer, p = the provider,
// e = the crew member, a = an admin. The tests above cover what they may change.
const everyone = 'nscpea', signedIn = 'scpea', team = 'cpea';
const ACCESS = {
  'users/cust': { get: 'ca', list: 'a', create: 'a', update: 'ca', delete: 'a' },
  'employees/crew': { get: 'ea', list: 'a', create: 'a', update: 'ea', delete: 'a' },
  'providers/prov': { get: 'pa', list: 'a', create: 'a', update: 'pa', delete: 'a' },
  'providers/prov/reviews/done': { get: everyone, list: everyone, create: '', update: 'a', delete: 'a' },
  'announcements/news': { get: signedIn, list: signedIn, create: 'a', update: 'a', delete: 'a' },
  'applications/app1': { get: 'a', list: 'a', create: '', update: 'a', delete: 'a' },
  'quotes/q1': { get: 'ca', list: 'a', create: 'a', update: 'ca', delete: 'a' },
  'jobs/j1': { get: team, list: 'a', create: 'a', update: 'a', delete: 'a' },
  'jobs/j1/messages/m1': { get: team, list: team, create: '', update: '', delete: '' },
  'jobSecrets/j1': { get: 'ca', list: 'a', create: '', update: '', delete: '' },
  'providerSmsPreferences/prov': { get: 'pa', list: 'a', create: '', update: '', delete: '' },
  'leadStaffNotes/q1': { get: '', list: '', create: '', update: '', delete: '' },
};

test('access table: each kind of person can do exactly what is listed for every record type', async () => {
  const records = {
    'users/cust': { role: 'customer', email: 'cust@example.com' }, 'employees/crew': { status: 'active' }, 'providers/prov': { status: 'approved' },
    'providers/prov/reviews/done': { rating: 5 }, 'announcements/news': { title: 'Hi' }, 'applications/app1': { name: 'Candidate' }, 'quotes/q1': { customerId: 'cust', status: 'new' },
    'jobs/j1': { customerId: 'cust', providerIds: ['prov'], employeeIds: ['crew'], status: 'confirmed' }, 'jobs/j1/messages/m1': { senderId: 'cust', text: 'Hi' },
    'jobSecrets/j1': { customerId: 'cust', releaseCode: '123456' }, 'providerSmsPreferences/prov': { enabled: true }, 'leadStaffNotes/q1': { notes: [] },
  };
  const people = { n: env.unauthenticatedContext().firestore(), s: as('other'), c: as('cust'), p: as('prov'), e: as('crew'), a: as('boss') };
  const actions = { get: getDoc, list: ref => getDocs(ref.parent), create: ref => addDoc(ref.parent, { note: 'x' }), update: ref => updateDoc(ref, { note: 'x' }), delete: deleteDoc };
  const restore = path => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), path), records[path]));
  for (const path of Object.keys(ACCESS)) await restore(path);
  for (const [path, allowed] of Object.entries(ACCESS)) {
    for (const [action, run] of Object.entries(actions)) {
      for (const [who, client] of Object.entries(people)) {
        const attempt = run(doc(client, path)), may = allowed[action].includes(who);
        await (may ? assertSucceeds(attempt) : assertFails(attempt)).catch(error => assert.fail(`${who} ${action} ${path} should be ${may ? 'allowed' : 'refused'}: ${error.message}`));
        if (may && ['update', 'delete'].includes(action)) await restore(path);
      }
    }
  }
  // A new rule has to be added to the table before this passes again.
  const ruled = [...readFileSync('firestore.rules', 'utf8').matchAll(/match \/(\w+)\/\{\w+\}/g)].map(match => match[1]).filter(name => name !== 'databases');
  assert.deepEqual(new Set(Object.keys(ACCESS).map(path => path.split('/').at(-2))), new Set(ruled));
});

test('lists: people can only query their own moves and quotes', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'jobs/theirs'), { customerId: 'other', providerIds: ['other-crew'], employeeIds: ['other-hand'], status: 'confirmed' });
    await setDoc(doc(ctx.firestore(), 'quotes/theirs'), { customerId: 'other', status: 'new' });
    await setDoc(doc(ctx.firestore(), 'quotes/mine'), { customerId: 'cust', status: 'new' });
  });
  const find = (uid, name, ...filter) => getDocs(query(collection(as(uid), name), where(...filter)));
  for (const [uid, name, field, op, theirs] of [['cust', 'jobs', 'customerId', '==', 'other'], ['prov', 'jobs', 'providerIds', 'array-contains', 'other-crew'], ['crew', 'jobs', 'employeeIds', 'array-contains', 'other-hand'], ['cust', 'quotes', 'customerId', '==', 'other']]) {
    const mine = await assertSucceeds(find(uid, name, field, op, uid));
    assert.ok(mine.size > 0 && mine.docs.every(found => found.id !== 'theirs'));
    await assertFails(find(uid, name, field, op, theirs));
    await assertFails(find(uid, name, 'status', 'in', ['confirmed', 'new']));
  }
  // Nobody can sweep up every job's chat or every provider's reviews at once.
  for (const uid of ['cust', 'prov', 'crew', 'boss']) for (const name of ['messages', 'reviews']) await assertFails(getDocs(collectionGroup(as(uid), name)));
});

test('every collection the server keeps for itself is closed to browsers, admins included', async () => {
  const used = new Set(['not-invented-yet']);
  for (const file of globSync('src/{app/api,lib/server}/**/*.ts')) {
    for (const match of readFileSync(file, 'utf8').matchAll(/\.collection\(\s*['"`]([\w-]+)['"`]\)|\.doc\(\s*['"`]([\w-]+)\//g)) used.add(match[1] ?? match[2]);
  }
  const closed = [...used].filter(name => !Object.keys(ACCESS).some(path => path.startsWith(`${name}/`)));
  assert.ok(closed.length > 50, `Found only ${closed.length} server collections. Has the way the code names them changed?`);
  await Promise.all(closed.flatMap(name => ['cust', 'boss'].flatMap(uid => [
    assertFails(getDoc(doc(as(uid), name, uid))), assertFails(getDocs(collection(as(uid), name))), assertFails(setDoc(doc(as(uid), name, uid), { uid })),
  ])));
});

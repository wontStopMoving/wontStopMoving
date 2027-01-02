import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';
import * as rewardsShared from '../src/lib/rewards.ts';
import * as discountRules from '../src/lib/discount-verification.ts';
import * as contact from '../src/lib/business-contact.ts';
import * as consentShared from '../src/lib/sms-consent.ts';
import * as moveDetails from '../src/lib/move-details.ts';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { moneyOperation } from '../src/lib/server/money-operation.ts';
import { providerShareCents, tipShareCents, moverCartSchema } from '../src/lib/mover-cart.ts';
import { validProviderPricing } from '../src/lib/mover-pricing.ts';
import * as pricing from '../src/lib/pricing.ts';
import * as quoteReminders from '../src/lib/quote-followups.ts';
import { allowShared } from '../src/lib/server/rate-limit.ts';

if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== 'demo-wsm') throw new Error('Demo emulator required.');
process.env.NEXT_PUBLIC_MARKETPLACE_CHECKOUT_ENABLED = 'true';
const app = initializeApp({ projectId: 'demo-wsm' }, 'marketplace-money-tests'), db = getFirestore(app);
before(async () => {
  for (const name of ['jobs','providers','jobSecrets','moverOrders','moveTips','moneyOperations','providerSmsPreferences','smsOutbox','rewardWallets','checkoutTerms']) {
    const docs = await db.collection(name).get();
    for (const doc of docs.docs.filter(doc => doc.id.includes('money-'))) await db.recursiveDelete(doc.ref);
  }
});
after(() => deleteApp(app));
const require = createRequire(import.meta.url);
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
// Execute the real server modules with an in-memory Stripe boundary. No Stripe
// HTTP calls, live keys, emails or SMS are used by these accounting tests.
function load(file, mocks) {
  const source = readFileSync(file instanceof URL ? file : new URL(`../src/lib/server/${file}.ts`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  runInThisContext(`(function(require,module,exports){${output}\n})`)(id => id in mocks ? mocks[id] : id==='./rewards' ? rewardService() : id==='./payout-account' ? load('payout-account',{'./firebase-admin':{adminDb:()=>db}}) : ['../rewards','@/lib/rewards'].includes(id) ? rewardsShared : ['../business-contact','@/lib/business-contact'].includes(id) ? contact : id==='../sms-consent' ? consentShared : id==='@/lib/move-details' ? moveDetails : id==='./sms-consent' ? load('sms-consent',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock}) : id.startsWith('.') || id.startsWith('@/') ? (() => { throw new Error(`Unmocked dependency ${id}`); })() : require(id), loaded, loaded.exports);
  return loaded.exports;
}
const authMock = { HttpError, isId: value => typeof value === 'string' && /^[\w-]+$/.test(value), stripeConfigured: () => true, requireStripe: () => {} };
function fakeStripe() {
  const transfers = new Map(), refunds = new Map(), sessions = new Map();
  const record = (map, prefix, params, options) => { if (!map.has(options.idempotencyKey)) map.set(options.idempotencyKey, { id: `${prefix}_${map.size}`, status: 'succeeded', params }); return Promise.resolve(map.get(options.idempotencyKey)); };
  return { transfersMade: transfers, refundsMade: refunds, sessionsMade: sessions,
    v2: { core: { accounts: { retrieve: async id => ({ id, configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: 'active' } } } } } }) } } },
    paymentIntents: { retrieve: async () => ({ status: 'succeeded', currency: 'usd', latest_charge: { id: 'ch_demo_shared', amount: 100000, amount_refunded: 0, refunded: false, disputed: false } }) },
    transfers: { create: (params, options) => { if (params.transfer_group) throw new Error('A source charge already has its order transfer group'); return record(transfers, 'tr', params, options); } },
    refunds: { create: (params, options) => record(refunds, 're', params, options) },
    customers: { create: async () => ({ id: 'cus_demo_customer' }) },
    checkout: { sessions: { create: (params, options) => record(sessions, 'cs', params, options).then(result => ({...result,url:'https://checkout.stripe.com/c/pay/demo'})) } },
  };
}
function cartCheckout(stripe) {
  const coverage=load('mover-coverage', Object.fromEntries(['zip-cities','zip-latlng','canada-city-centers'].map(name => [`@/data/${name}.json`,{default:JSON.parse(readFileSync(new URL(`../src/data/${name}.json`,import.meta.url),'utf8'))}])));
  return load('mover-checkout', {'@/lib/stripe':{stripe},'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./terms':{requireCurrentTerms:()=>{},bookingTermsAcceptance:()=>({accepted:true})},'../mover-cart':{moverCartSchema,providerShareCents},'../mover-pricing':{validProviderPricing},'./mover-locations':{moverCity:()=>({city:'Queen Creek'})},'./mover-coverage':coverage,'./stripe-customer':load('stripe-customer',{'@/lib/stripe':{stripe},'./firebase-admin':{adminDb:()=>db}})});
}
const cartCrew = {status:'approved',hourlyRate:45,minimumHours:2,services:['loading'],stripeOnboardingComplete:true,stripeAccountId:'acct_checkout_demo',businessName:'Checkout crew',serviceAreaCities:['az/queen-creek']};
const cartItem = {id:'item-1',hours:2,moveDate:'2027-12-15',service:'loading',preferredStartTime:'morning',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',region:'az',city:'queen-creek',quotedRate:45,price:1};
const routeAuth = {...authMock,siteOrigin:()=>'https://wontstopmoving.com',readJson:req=>req.json(),errorResponse:err=>Response.json({error:err instanceof HttpError?err.message:'generic',code:err.code},{status:err.status??500})};
function rewardService() { return load('rewards', {'@/lib/stripe':{stripe:fakeStripe()},'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{enqueueEmail:async()=>{}}}); }
function benefits(stripe) { return load('move-benefits', { '@/lib/stripe': {stripe}, './firebase-admin': {adminDb:()=>db}, './auth': authMock, './money-operation': {moneyOperation}, '../mover-cart': { REVIEW_REFUND_CENTS:500,tipShareCents } }); }

test('minimum booking and separate tip allocation use integer cents', () => {
  assert.equal(providerShareCents(9000),7650);
  assert.equal(9000-providerShareCents(9000)-500,850);
  assert.equal(tipShareCents(2000),1800);
  assert.equal(tipShareCents(101),91);
});

test('job and review texts follow consent and lifecycle events without leaking payment codes', async () => {
  const sms=load('move-sms',{'./firebase-admin':{adminDb:()=>db}});
  const notices=load('notifications',{'./firebase-admin':{adminDb:()=>db},'../custom-quotes':{},'./move-sms':sms,'./email-provider':{emailProviderConfigured:()=>false},'./email-outbox':{deliverEmail:async()=> 'pending_configuration'}});
  const id='money-sms-job', uid='money-sms-provider', customerId='money-sms-customer';
  const consent=load('sms-consent',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock});
  await consent.saveSmsConsent({subject:`user:${customerId}`,customerId,phone:'+15555550123',consent:true,version:consentShared.SMS_DISCLOSURE_VERSION,source:'test'});
  await db.doc(`jobs/${id}`).set({paymentStatus:'paid',status:'confirmed',moveDate:'2027-12-15',service:'loading',customerId,providerIds:[uid],smsConsent:true,notificationPhone:'+15555550123',reviewRefundEligible:true});
  await notices.notifyProviderTexts(id,'assigned');
  assert.equal((await db.collection('smsOutbox').where('jobId','==',id).get()).size,0);
  await consent.saveSmsConsent({subject:`user:${uid}`,customerId:uid,phone:'+15555550124',consent:true,version:consentShared.SMS_DISCLOSURE_VERSION,source:'test',provider:true});
  await notices.notifyProviderTexts(id,'assigned'); await notices.notifyProviderTexts(id,'assigned');
  await notices.notifyReviewText(id);
  assert.equal((await db.collection('smsOutbox').where('jobId','==',id).get()).size,1);
  await db.doc(`jobs/${id}`).update({status:'completed',releaseConfirmedAt:Timestamp.now(),payoutStatus:'needs_manual_payout'});
  await notices.notifyCompletedJobTexts(id); await notices.notifyCompletedJobTexts(id);
  const texts=(await db.collection('smsOutbox').where('jobId','==',id).get()).docs.map(doc=>doc.data());
  assert.equal(texts.length,3);
  assert.ok(texts.some(text=>text.to==='+15555550123' && text.body.includes(`/dashboard/customer/moves/${id}`) && text.body.includes('Any honest star rating')));
  assert.ok(texts.some(text=>text.to==='+15555550124' && text.body.includes('awaiting processing')));
  assert.ok(texts.every(text=>!text.body.includes('123456')));
  // Nobody entered a code when an admin released the payment, so those texts don't mention one.
  await db.doc('jobs/money-sms-released').set({...(await db.doc(`jobs/${id}`).get()).data(),payoutStatus:'paid',releasedByAdmin:true});
  await notices.notifyCompletedJobTexts('money-sms-released');
  const released=(await db.collection('smsOutbox').where('jobId','==','money-sms-released').get()).docs.map(doc=>doc.data().body);
  assert.equal(released.length,2);
  assert.ok(released.every(body=>body.includes('was released.') && !body.includes('code')));
});

test('cart rejects one-hour, invalid dates, duplicate items and unsupported services', () => {
  const item = { id:'line-1', providerId:'crew',hours:2,moveDate:'2027-12-15',service:'loading',preferredStartTime:'morning',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',region:'az',city:'queen-creek',quotedRate:45 };
  assert.equal(moverCartSchema.safeParse([item]).success,true);
  for (const change of [{hours:1},{hours:2.5},{moveDate:'2027-02-30'},{service:'both'}]) assert.equal(moverCartSchema.safeParse([{...item,...change}]).success,false);
  assert.equal(moverCartSchema.safeParse([item,item]).success,false);
});

test('cart checkout reprices on the server, rejects stale rates and checks live recipient capability', async () => {
  const stripe=fakeStripe(), checkout=cartCheckout(stripe);
  process.env.NEXT_PUBLIC_MARKETPLACE_CHECKOUT_ENABLED = 'false';
  try {
    await assert.rejects(() => checkout.createMoverCheckout('money-customer', undefined, {}, 'https://wontstopmoving.com'), error => error.status === 503);
    assert.equal(stripe.sessionsMade.size, 0);
  } finally { process.env.NEXT_PUBLIC_MARKETPLACE_CHECKOUT_ENABLED = 'true'; }
  const ref=db.doc('providers/money-checkout-crew');
  await ref.set(cartCrew);
  const body={requestId:'money-checkout-request-1234',items:[{...cartItem,providerId:ref.id}]};
  await checkout.createMoverCheckout('money-customer',undefined,body,'https://wontstopmoving.com');
  await checkout.createMoverCheckout('money-customer',undefined,body,'https://wontstopmoving.com');
  assert.equal(stripe.sessionsMade.size,1);
  assert.equal([...stripe.sessionsMade.values()][0].params.line_items[0].price_data.unit_amount,9000);
  await ref.update({serviceAreaCities:[]});
  await assert.rejects(()=>checkout.createMoverCheckout('money-customer',undefined,{...body,requestId:'money-outside-coverage'},'https://wontstopmoving.com'), error => error.status===409);
  await ref.update({serviceAreaCities:['az/queen-creek'],hourlyRate:46});
  await assert.rejects(()=>checkout.createMoverCheckout('money-customer',undefined,body,'https://wontstopmoving.com'));
  await ref.update({hourlyRate:44});
  await assert.rejects(()=>checkout.createMoverCheckout('money-customer',undefined,body,'https://wontstopmoving.com'));
  await ref.update({hourlyRate:45});
  stripe.v2.core.accounts.retrieve=async()=>({configuration:{recipient:{capabilities:{stripe_balance:{stripe_transfers:{status:'restricted'}}}}}});
  await assert.rejects(()=>checkout.createMoverCheckout('money-customer',undefined,{...body,requestId:'money-checkout-request-restricted'},'https://wontstopmoving.com'));
  assert.equal(stripe.sessionsMade.size,1);
});

test('paid cart allocates each crew once, with distinct private codes and immutable totals', async () => {
  const notices = [], id='money-order';
  const lifecycle = load('mover-orders', { './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{notifyPaidJob:async id=>notices.push(id)} });
  const items = [0,1].map(index => ({jobId:`money-cart-job-${index}`,providerId:`money-crew-${index}`,providerName:`Crew ${index}`,totalCents:index ? 13000 : 9000,providerPayoutCents:index ? 11050:7650,hourlyRate:index ? 65:45,payoutAccountId:`acct_demo_${index}`,moveDate:'2027-12-15',service:index ? 'unloading':'loading',preferredStartTime:'morning',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',hours:2}));
  await db.doc(`moverOrders/${id}`).set({customerId:'money-customer',checkoutSessionId:'cs_money_cart',totalCents:22000,items,paymentStatus:'pending',smsConsent:false,termsAcceptance:{accepted:true}});
  const session={id:'cs_money_cart',payment_status:'paid',currency:'usd',amount_total:22000,payment_intent:'pi_money_shared',metadata:{flow:'mover_cart',orderId:id,customerId:'money-customer'}};
  assert.equal((await lifecycle.confirmMoverOrder({...session,payment_status:'unpaid'})).jobId,null);
  await assert.rejects(()=>lifecycle.confirmMoverOrder({...session,amount_total:1}));
  await Promise.all([lifecycle.confirmMoverOrder(session),lifecycle.confirmMoverOrder(session)]);
  const secrets = await Promise.all(items.map(item => db.doc(`jobSecrets/${item.jobId}`).get()));
  assert.notEqual(secrets[0].data().releaseCode,secrets[1].data().releaseCode);
  const first=(await db.doc('jobs/money-cart-job-0').get()).data();
  assert.equal(first.amountPaid,90); assert.equal(first.providerPayoutCents,7650); assert.equal(first.platformFeeCents,1350);
  assert.equal(first.releaseCode,undefined);
  await db.doc('jobs/money-cart-job-0').update({status:'completed'});
  await lifecycle.confirmMoverOrder(session);
  assert.equal((await db.doc('jobs/money-cart-job-0').get()).data().status,'completed');
});

test('durable money requests freeze parameters and stop ambiguous retries after 23 hours', async () => {
  let effects=0; const sent=new Map();
  const perform=async (params,key)=>{ if(!sent.has(key)) {effects++;sent.set(key,{id:'tr_money_once',status:'succeeded',params});} return sent.get(key); };
  await Promise.all([moneyOperation(db,'money-idempotency',{amount:7650},perform),moneyOperation(db,'money-idempotency',{amount:1},perform)]);
  assert.equal(effects,1);
  const saved=(await db.doc('moneyOperations/money-idempotency').get()).data();
  const replay=await moneyOperation(db,'money-idempotency',{amount:1000000},perform);
  assert.equal(replay.id,'tr_money_once'); assert.equal(effects,1); assert.ok([1,7650].includes(saved.request.amount));
  await db.doc('moneyOperations/money-stale').set({status:'processing',startedAt:Timestamp.fromMillis(Date.now()-24*3600000),request:{amount:7650}});
  await assert.rejects(()=>moneyOperation(db,'money-stale',{},perform)); assert.equal(effects,1);
  assert.equal((await db.doc('moneyOperations/money-stale').get()).data().status,'needs_review');
});

test('any reviewed eligible move receives one $5 refund without reducing the provider allocation', async () => {
  const stripe=fakeStripe(), service=benefits(stripe), ref=db.doc('jobs/money-refund');
  await ref.set({customerId:'money-customer',providerIds:['money-crew'],status:'completed',paymentStatus:'paid',releaseConfirmedAt:Timestamp.now(),reviewed:true,reviewRating:1,reviewRefundEligible:true,paymentIntentId:'pi_money_review',allocatedCents:9000,platformFeeCents:1350,providerPayoutCents:7650});
  await Promise.all([service.refundReviewedMove(ref.id),service.refundReviewedMove(ref.id)]);
  assert.equal(stripe.refundsMade.size,1); assert.equal(stripe.transfersMade.size,0);
  const request=[...stripe.refundsMade.values()][0].params;
  assert.equal(request.amount,500); assert.equal(request.payment_intent,'pi_money_review'); assert.equal(request.reverse_transfer,undefined);
  assert.equal((await ref.get()).data().providerPayoutCents,7650); assert.equal((await ref.get()).data().reviewRefundStatus,'refunded');
  await service.updateReviewRefund({id:'re_0',amount:500,currency:'usd',payment_intent:'pi_money_review',status:'pending',metadata:{kind:'review_refund',jobId:ref.id}});
  assert.equal((await ref.get()).data().reviewRefundStatus,'refunded');
});

test('tips require a real review, then transfer exactly 90% once through webhook replay', async () => {
  const stripe=fakeStripe(), service=benefits(stripe), ref=db.doc('jobs/money-tip');
  await db.doc('providers/money-tip-crew').set({stripeAccountId:'acct_demo_tip'});
  // The second mover on the job entered its code, so that one is paid for the move and gets the tip.
  await ref.set({customerId:'money-customer',providerIds:['money-tip-first','money-tip-crew'],payeeProviderId:'money-tip-crew',status:'completed',reviewed:false});
  await assert.rejects(()=>service.createTipCheckout('money-customer',undefined,ref.id,2000,'https://wontstopmoving.com'),{status:409});
  await ref.update({reviewed:true});
  await assert.rejects(()=>service.createTipCheckout('another-customer',undefined,ref.id,2000,'https://wontstopmoving.com'),{status:404});
  await service.createTipCheckout('money-customer',undefined,ref.id,2000,'https://wontstopmoving.com');
  const session={id:'cs_0',payment_status:'paid',currency:'usd',amount_total:2000,payment_intent:'pi_money_tip',metadata:{flow:'move_tip',jobId:ref.id,customerId:'money-customer'}};
  await assert.rejects(()=>service.confirmTipCheckout({...session,amount_total:1}));
  await Promise.all([service.confirmTipCheckout(session),service.confirmTipCheckout(session)]);
  const [transfer]=[...stripe.transfersMade.values()];
  assert.equal(stripe.transfersMade.size,1); assert.equal(transfer.params.amount,1800); assert.equal(transfer.params.destination,'acct_demo_tip');
  assert.equal((await ref.get()).data().tipCents,2000);
  await assert.rejects(()=>service.createTipCheckout('money-customer',undefined,ref.id,2000,'https://wontstopmoving.com'));
});

test('a refunded tip payment is never transferred to the provider', async () => {
  const stripe=fakeStripe(), service=benefits(stripe), id='money-refunded-tip';
  await db.doc(`jobs/${id}`).set({customerId:'money-customer',status:'completed',reviewed:true});
  await db.doc(`moveTips/${id}`).set({customerId:'money-customer',checkoutSessionId:'cs_refunded_tip',amountCents:2000,providerCents:1800,accountId:'acct_demo_tip'});
  stripe.paymentIntents.retrieve=async()=>({status:'succeeded',currency:'usd',latest_charge:{id:'ch_refunded_tip',refunded:true,amount_refunded:2000}});
  await assert.rejects(()=>service.confirmTipCheckout({id:'cs_refunded_tip',payment_status:'paid',currency:'usd',amount_total:2000,payment_intent:'pi_refunded_tip',metadata:{flow:'move_tip',jobId:id,customerId:'money-customer'}}));
  assert.equal(stripe.transfersMade.size,0);
});

test('only the assigned crew can redeem its code; each allocation pays independently once', async () => {
  const stripe=fakeStripe();
  const lifecycle=load('jobs', { './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{}}, './shop':{}, './routing':{}, './referrals':{}, './rewards':{...rewardService(),grantMoveCredit:async()=>{}}, '@/lib/stripe':{stripe}, './mover-orders':{}, './move-benefits':{}, './money-operation':{moneyOperation}, './guest-account':{sendGuestPasswordEmail:async()=>{}}, './extra-hours':{payExtraCharges:async()=>true} });
  for(const [id,uid,cents] of [['money-release-a','money-release-crew-a',9000],['money-release-b','money-release-crew-b',13000]]) {
    await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
    await db.doc(`jobs/${id}`).set({customerId:'money-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_shared_release',orderId:'money-shared-order',amountPaid:cents/100,providerPayoutCents:providerShareCents(cents),reviewRefundEligible:true});
    await db.doc(`jobSecrets/${id}`).set({customerId:'money-customer',releaseCode:id.endsWith('a')?'123456':'654321',failedAttempts:0});
  }
  await assert.rejects(()=>lifecycle.completeJobWithCode({jobId:'money-release-a',code:'123456',uid:'money-release-crew-b',isAdmin:false}));
  await assert.rejects(()=>lifecycle.completeJobWithCode({jobId:'money-release-a',code:'654321',uid:'money-release-crew-a',isAdmin:false}));
  await lifecycle.completeJobWithCode({jobId:'money-release-a',code:'123456',uid:'money-release-crew-a',isAdmin:false});
  assert.equal((await db.doc('jobs/money-release-b').get()).data().status,'confirmed');
  await assert.rejects(()=>lifecycle.completeJobWithCode({jobId:'money-release-a',code:'123456',uid:'money-release-crew-a',isAdmin:false}));
  await lifecycle.payoutCompletedJob('money-release-a');
  await lifecycle.completeJobWithCode({jobId:'money-release-b',code:'654321',uid:'money-release-crew-b',isAdmin:false});
  assert.equal(stripe.transfersMade.size,2);
  assert.ok([...stripe.transfersMade.values()].every(item => !('transfer_group' in item.params)));
  assert.equal([...stripe.transfersMade.values()].reduce((sum,item)=>sum+item.params.amount,0),18700);
});

test('a payment code works from the move date on; before it, only an admin can complete the job', async () => {
  const stripe=fakeStripe(), uid='money-date-crew';
  const lifecycle=load('jobs', { './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{}}, './shop':{}, './routing':{}, './referrals':{}, './rewards':{...rewardService(),grantMoveCredit:async()=>{}}, '@/lib/stripe':{stripe}, './mover-orders':{}, './move-benefits':{}, './money-operation':{moneyOperation}, './guest-account':{sendGuestPasswordEmail:async()=>{}}, './extra-hours':{payExtraCharges:async()=>true} });
  const hawaii=days=>new Date(Date.now()+days*86400000-10*3600000).toISOString().slice(0,10);
  await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  for (const [id,moveDate] of [['today',hawaii(0)],['later',hawaii(5)],['admin',hawaii(5)]]) {
    await db.doc(`jobs/money-date-${id}`).set({customerId:'money-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:`pi_date_${id}`,amountPaid:100,providerPayoutCents:providerShareCents(10000),reviewRefundEligible:true,moveDate});
    await db.doc(`jobSecrets/money-date-${id}`).set({customerId:'money-customer',releaseCode:'123456',failedAttempts:0});
  }
  const complete=(id,code='123456',who={uid,isAdmin:false})=>lifecycle.completeJobWithCode({jobId:`money-date-${id}`,code,...who});
  // The right and a wrong code get the same answer, and neither counts as a failed attempt.
  const answers=await Promise.all(['123456','654321'].map(code=>complete('later',code).then(()=>assert.fail('Paid before the move date.'),error=>error)));
  assert.deepEqual(answers.map(error=>error.status),[409,409]);
  assert.equal(answers[0].message,answers[1].message);
  assert.ok(answers[0].message.includes(moveDetails.formatMoveDate(hawaii(5))));
  assert.equal((await db.doc('jobSecrets/money-date-later').get()).data().failedAttempts,0);
  const waiting=(await db.doc('jobs/money-date-later').get()).data();
  assert.equal(waiting.status,'confirmed'); assert.equal(waiting.payoutStatus,undefined); assert.equal(stripe.transfersMade.size,0);
  // Once staff correct the date of a move that was done early, the same code works.
  await db.doc('jobs/money-date-later').update({moveDate:hawaii(0)});
  for (const paid of [await complete('today'),await complete('later'),await complete('admin','123456',{uid:'money-admin',isAdmin:true})]) assert.equal(paid.payoutStatus,'paid');
  assert.equal((await db.doc('jobs/money-date-admin').get()).data().payeeProviderId,uid);
  assert.equal(stripe.transfersMade.size,3);
});

test('an admin release pays the assigned mover once, without the code and also after five wrong ones', async () => {
  const stripe=fakeStripe(), [admin,uid,newcomer,customer]=['admin','crew','newcomer','customer'].map(name=>`money-adminrelease-${name}`);
  // The route with its real role check. The token stands for the account.
  const auth=load('auth',{'./firebase-admin':{adminDb:()=>db,adminAuth:()=>({verifyIdToken:async token=>({uid:token})})}});
  const lifecycle=load('jobs', { './firebase-admin':{adminDb:()=>db}, './auth':auth, './notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{}}, './shop':{}, './routing':{}, './referrals':{}, './rewards':{...rewardService(),grantMoveCredit:async()=>{}}, '@/lib/stripe':{stripe}, './mover-orders':{}, './move-benefits':{}, './money-operation':{moneyOperation}, './guest-account':{sendGuestPasswordEmail:async()=>{}}, './extra-hours':{payExtraCharges:async()=>true} });
  const { POST }=load(new URL('../src/app/api/admin/jobs/[id]/release/route.ts',import.meta.url), {'@/lib/server/jobs':lifecycle,'@/lib/server/auth':{...auth,requireStripe:()=>{}}});
  const release=async (id,who=admin,body={providerId:uid})=>{
    const response=await POST(new Request('https://example.test',{method:'POST',headers:{authorization:`Bearer ${who}`},body:JSON.stringify(body)}),{params:Promise.resolve({id:`money-adminrelease-${id}`})});
    return {status:response.status,...await response.json()};
  };
  const read=async id=>(await db.doc(`jobs/money-adminrelease-${id}`).get()).data();
  for (const [who,role] of [[admin,'admin'],[uid,'provider'],[customer,'customer']]) await db.doc(`users/${who}`).set({role});
  await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  for (const [id,change] of Object.entries({locked:{},nobody:{providerIds:[]},unpaid:{paymentStatus:'pending'},held:{paymentHold:true},cancelled:{status:'cancelled'},changed:{providerIds:[newcomer,uid]},mismatch:{payoutAccountId:'acct_money-other'},waiting:{providerIds:[newcomer]}})) {
    await db.doc(`jobs/money-adminrelease-${id}`).set({customerId:customer,providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:`pi_adminrelease_${id}`,amountPaid:100,providerPayoutCents:providerShareCents(10000),reviewRefundEligible:true,...change});
    await db.doc(`jobSecrets/money-adminrelease-${id}`).set({customerId:customer,releaseCode:'123456',failedAttempts:0});
  }
  const enterCode=(code,who)=>lifecycle.completeJobWithCode({jobId:'money-adminrelease-locked',code,...who});
  for (let tries=0;tries<5;tries++) await assert.rejects(()=>enterCode('654321',{uid,isAdmin:false}),{status:400});
  await assert.rejects(()=>enterCode('123456',{uid:admin,isAdmin:true}),{status:423});

  // Only an admin can do it, and only for the mover they confirmed.
  assert.deepEqual([(await release('locked',uid)).status,(await release('locked',customer)).status,(await release('locked',admin,{})).status],[403,403,400]);
  assert.equal((await read('locked')).status,'confirmed');
  for (const [id,reason] of Object.entries({nobody:/Assign a mover first/,unpaid:/hasn't paid/,held:/on hold/,cancelled:/already cancelled/,changed:/Another mover is assigned/,mismatch:/different Stripe account/,missing:/not found/})) {
    const before=await read(id), refused=await release(id);
    assert.equal(refused.status,id==='missing'?404:409); assert.match(refused.error,reason);
    assert.deepEqual(await read(id),before);
  }
  assert.equal(stripe.transfersMade.size,0);

  // Two clicks at the same time, and one more later.
  const clicks=await Promise.all([release('locked'),release('locked')]);
  assert.deepEqual(clicks.map(click=>click.status).sort(),[200,409]);
  assert.equal(clicks.find(click=>click.status===200).payoutStatus,'paid');
  assert.match((await release('locked')).error,/already completed/);
  const done=await read('locked');
  assert.deepEqual([done.status,done.payoutStatus,done.payeeProviderId,done.completedBy,done.releasedByAdmin],['completed','paid',uid,admin,true]);
  assert.ok(done.releaseConfirmedAt);
  assert.deepEqual([...stripe.transfersMade.values()].map(({id,params})=>[id,params.amount,params.destination]),[[done.payoutTransferId,providerShareCents(10000),`acct_${uid}`]]);

  // Without a Stripe setup the money waits, and the usual recovery pays it later.
  assert.equal((await release('waiting',admin,{providerId:newcomer})).payoutStatus,'needs_manual_payout');
  assert.equal((await read('waiting')).payoutStatus,'needs_manual_payout'); assert.equal(stripe.transfersMade.size,1);
  await db.doc(`providers/${newcomer}`).set({stripeAccountId:`acct_${newcomer}`,stripeOnboardingComplete:true});
  assert.equal((await lifecycle.payoutCompletedJob('money-adminrelease-waiting')).payoutStatus,'paid');
  assert.equal(stripe.transfersMade.size,2);
});

test('customer can release their own paid move from the app, once, on or after the move date', async () => {
  const stripe=fakeStripe();
  const lifecycle=load('jobs', { './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{}}, './shop':{}, './routing':{}, './referrals':{}, './rewards':{...rewardService(),grantMoveCredit:async()=>{}}, '@/lib/stripe':{stripe}, './mover-orders':{}, './move-benefits':{}, './money-operation':{moneyOperation}, './guest-account':{sendGuestPasswordEmail:async()=>{}}, './extra-hours':{payExtraCharges:async()=>true} });
  const uid='money-custrelease-crew', today=new Date().toISOString().slice(0,10), later=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
  await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  await db.doc('jobs/money-custrelease-now').set({customerId:'money-custrelease-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_custrelease',amountPaid:100,providerPayoutCents:providerShareCents(10000),reviewRefundEligible:true,moveDate:today});
  await db.doc('jobs/money-custrelease-later').set({customerId:'money-custrelease-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_custrelease_later',amountPaid:100,providerPayoutCents:providerShareCents(10000),reviewRefundEligible:true,moveDate:later});
  await assert.rejects(()=>lifecycle.releaseJobByCustomer({jobId:'money-custrelease-now',uid:'someone-else'}), /another account/);
  await assert.rejects(()=>lifecycle.releaseJobByCustomer({jobId:'money-custrelease-later',uid:'money-custrelease-customer'}), /on or after/);
  await lifecycle.releaseJobByCustomer({jobId:'money-custrelease-now',uid:'money-custrelease-customer'});
  const done=(await db.doc('jobs/money-custrelease-now').get()).data();
  assert.equal(done.status,'completed'); assert.equal(done.releasedByCustomer,true); assert.equal(done.payeeProviderId,uid);
  await assert.rejects(()=>lifecycle.releaseJobByCustomer({jobId:'money-custrelease-now',uid:'money-custrelease-customer'}), /already completed/);
  assert.equal(stripe.transfersMade.size,1);
  assert.equal([...stripe.transfersMade.values()][0].params.amount,providerShareCents(10000));
});

test('guest checkout leaves no account behind for a cart it refuses, and never spends a saved balance', async () => {
  const auth=getAuth(app), stripe=fakeStripe(), stamp=Date.now(), email=`money-cart-guest-${stamp}@example.com`;
  const { POST }=load(new URL('../src/app/api/movers/guest-checkout/route.ts',import.meta.url), {
    '@/lib/server/mover-checkout':cartCheckout(stripe),
    '@/lib/server/guest-account':load('guest-account',{'./firebase-admin':{adminDb:()=>db,adminAuth:()=>auth},'./auth':authMock,'./notifications':{}}),
    '@/lib/server/auth':routeAuth, '@/lib/server/rate-limit':{allowShared:async()=>true,clientIp:()=>'203.0.113.1'},
  });
  await db.doc('providers/money-guest-crew').set(cartCrew);
  const item={...cartItem,providerId:'money-guest-crew'};
  const book=body=>POST(new Request('https://example.test',{method:'POST',body:JSON.stringify({name:'Guest Person',email,contactPhone:'4155550100',items:[item],requestId:`money-guest-request-${stamp}`,...body})}));
  assert.equal((await book({items:[]})).status,400);
  assert.equal((await book({items:[{...item,quotedRate:1}]})).status,409);
  await assert.rejects(()=>auth.getUserByEmail(email),{code:'auth/user-not-found'});
  assert.equal((await book({})).status,200);
  // The same guest books again. Knowing an email address must not be enough to spend its gift balance.
  const { uid }=await auth.getUserByEmail(email), wallet=db.doc(`rewardWallets/${uid}`);
  await wallet.set({balance:90,giftBalance:90});
  assert.equal((await book({requestId:`money-guest-again-${stamp}`,useCredit:true})).status,200);
  assert.deepEqual([...stripe.sessionsMade.values()].map(session=>session.params.line_items[0].price_data.unit_amount),[9000,9000]);
  assert.equal((await wallet.get()).data().giftBalance,90);
  await wallet.delete(); await db.doc(`users/${uid}`).delete(); await auth.deleteUser(uid);
});

test('guest checkout creates or reuses a passwordless guest, and sends existing accounts to sign in', async () => {
  const auth=getAuth(app), sent=[];
  const guest=load('guest-account', { './firebase-admin':{adminDb:()=>db,adminAuth:()=>auth}, './auth':authMock, './notifications':{enqueueEmail:async (key,msg)=>{sent.push(msg);return {id:key,status:'sent'};}} });
  const stamp=Date.now(), email=`money-guest-${stamp}@example.com`, real=`money-real-${stamp}@example.com`;
  await assert.rejects(()=>guest.guestCustomer({name:'G',email,phone:'4155550100'}), /name/);
  await assert.rejects(()=>guest.guestCustomer({name:'Guest Person',email:'nope',phone:'4155550100'}), /email/);
  const first=await guest.guestCustomer({name:'Guest Person',email,phone:'4155550100'});
  const again=await guest.guestCustomer({name:'Guest Person',email,phone:'4155550100'});
  assert.equal(again.uid, first.uid);
  const profile=(await db.doc(`users/${first.uid}`).get()).data();
  assert.equal(profile.role,'customer'); assert.equal(profile.guestCheckout,true);
  const realUser=await auth.createUser({email:real,password:'password123'});
  await db.doc(`users/${realUser.uid}`).set({role:'customer',email:real});
  await assert.rejects(()=>guest.guestCustomer({name:'Real Person',email:real,phone:'4155550100'}), /Sign in/);
  await guest.sendGuestPasswordEmail(first.uid,'https://example.test');
  await guest.sendGuestPasswordEmail(first.uid,'https://example.test');
  assert.equal(sent.length,1); assert.equal(sent[0].to,email);
  await db.doc(`users/${first.uid}`).delete(); await db.doc(`users/${realUser.uid}`).delete();
});

test('extra hours: crew requests, customer accepts with the saved card, crew share pays out from that charge', async () => {
  const created=[], transfers=[]; let decline=false;
  const stripe={
    paymentIntents:{
      retrieve: async id => id==='pi_extra_orig' ? {id, customer:'cus_extra', payment_method:{id:'pm_extra', type:'card'}, setup_future_usage:null, payment_method_options:{card:{setup_future_usage:'off_session'}}}
        : id==='pi_extra_affirm' ? {id, customer:'cus_extra', payment_method:{id:'pm_affirm', type:'affirm'}, setup_future_usage:null, payment_method_options:{card:{setup_future_usage:'off_session'}}}
        : {id, latest_charge:'ch_extra_1', status:'succeeded'},
      create: async (params, options) => { if (decline) { const e=new Error('declined'); e.code='card_declined'; throw e; } created.push({params, options}); return {id:'pi_extra_new', status:'succeeded'}; },
    },
    transfers:{ create: async (params, options) => { transfers.push({params, options}); return {id:`tr_extra_${transfers.length}`}; } },
  };
  const extra=load('extra-hours', { '@/lib/stripe':{stripe}, './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>({})}, './money-operation':{moneyOperation}, '../mover-cart':{providerShareCents} });
  const base={customerId:'money-extra-customer',providerIds:['money-extra-crew'],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_extra_orig',orderId:'money-extra-order',hoursReserved:2,hourlyRate:65,amountPaid:130,price:130};
  await db.doc('jobs/money-extra-a').set(base); await db.doc('jobs/money-extra-b').set(base);
  await assert.rejects(()=>extra.requestExtraHours({jobId:'money-extra-a',uid:'someone-else',isAdmin:false,hours:3,reason:'more boxes'}), /not assigned/);
  await assert.rejects(()=>extra.requestExtraHours({jobId:'money-extra-a',uid:'money-extra-crew',isAdmin:false,hours:2,reason:'x'}), /above 2/);
  const req=await extra.requestExtraHours({jobId:'money-extra-a',uid:'money-extra-crew',isAdmin:false,hours:4,reason:'More boxes than listed'});
  assert.equal(req.extraCents,13000);
  await assert.rejects(()=>extra.respondExtraHours({jobId:'money-extra-a',uid:'money-extra-crew',accept:true}), /another account/);
  const result=await extra.respondExtraHours({jobId:'money-extra-a',uid:'money-extra-customer',accept:true});
  assert.equal(result.chargedCents,13000);
  assert.equal(created.length,1); assert.equal(created[0].params.off_session,true); assert.equal(created[0].params.customer,'cus_extra'); assert.equal(created[0].params.amount,13000);
  const job=(await db.doc('jobs/money-extra-a').get()).data();
  assert.equal(job.hoursReserved,4); assert.equal(job.amountPaid,260); assert.equal(job.hoursRequest.status,'accepted');
  assert.equal(job.extraCharges[0].providerCents,providerShareCents(13000));
  await assert.rejects(()=>extra.respondExtraHours({jobId:'money-extra-a',uid:'money-extra-customer',accept:true}), /no hours change/);
  assert.equal(await extra.payExtraCharges('money-extra-a','acct_money_extra'),true);
  assert.equal(await extra.payExtraCharges('money-extra-a','acct_money_extra'),true);
  assert.equal(transfers.length,1); assert.equal(transfers[0].params.source_transaction,'ch_extra_1'); assert.equal(transfers[0].params.amount,providerShareCents(13000));
  await extra.requestExtraHours({jobId:'money-extra-b',uid:'money-extra-crew',isAdmin:false,hours:3,reason:'Long carry'});
  decline=true;
  await assert.rejects(()=>extra.respondExtraHours({jobId:'money-extra-b',uid:'money-extra-customer',accept:true}), /declined/);
  const failed=(await db.doc('jobs/money-extra-b').get()).data();
  assert.equal(failed.hoursRequest.status,'payment_failed'); assert.equal(failed.hoursReserved,2);
  await extra.respondExtraHours({jobId:'money-extra-b',uid:'money-extra-customer',accept:false});
  assert.equal((await db.doc('jobs/money-extra-b').get()).data().hoursRequest.status,'declined');
  // Paid with Affirm: nothing reusable to charge, so the customer is sent to support instead.
  await db.doc('jobs/money-extra-c').set({...base, paymentIntentId:'pi_extra_affirm'});
  await extra.requestExtraHours({jobId:'money-extra-c',uid:'money-extra-crew',isAdmin:false,hours:3,reason:'Long carry'});
  const before=created.length;
  await assert.rejects(()=>extra.respondExtraHours({jobId:'money-extra-c',uid:'money-extra-customer',accept:true}), /financed payments/);
  assert.equal(created.length,before);
});

test('Book Now jobs: extra hours work without a cart order, and the base payout excludes extra-hours charges', async () => {
  const created=[];
  const stripeExtra={
    paymentIntents:{
      retrieve: async id => id==='pi_book_orig' ? {id, customer:'cus_book', payment_method:'pm_book', setup_future_usage:'off_session'} : {id, latest_charge:'ch_book_extra', status:'succeeded'},
      create: async (params, options) => { created.push({params, options}); return {id:'pi_book_extra', status:'succeeded'}; },
    },
    transfers:{ create: async () => ({id:'tr_book_extra'}) },
  };
  const extra=load('extra-hours', { '@/lib/stripe':{stripe:stripeExtra}, './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>({})}, './money-operation':{moneyOperation}, '../mover-cart':{providerShareCents} });
  const uid='money-book-crew', today=new Date().toISOString().slice(0,10);
  // Older Book Now jobs have no orderId and no hourlyRate: the rate is price / hours.
  await db.doc('jobs/money-book-a').set({customerId:'money-book-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_book_orig',hoursReserved:2,amountPaid:130,price:130,moveDate:today});
  const req=await extra.requestExtraHours({jobId:'money-book-a',uid,isAdmin:false,hours:3,reason:'Long carry'});
  assert.equal(req.extraCents,6500);
  await extra.respondExtraHours({jobId:'money-book-a',uid:'money-book-customer',accept:true});
  assert.equal(created[0].params.customer,'cus_book');
  const stripe=fakeStripe();
  const lifecycle=load('jobs', { './firebase-admin':{adminDb:()=>db}, './auth':authMock, './notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{}}, './shop':{}, './routing':{}, './referrals':{}, './rewards':{...rewardService(),grantMoveCredit:async()=>{}}, '@/lib/stripe':{stripe}, './mover-orders':{}, './move-benefits':{}, './money-operation':{moneyOperation}, './guest-account':{sendGuestPasswordEmail:async()=>{}}, './extra-hours':{payExtraCharges:async()=>true} });
  await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  await db.doc('jobs/money-book-a').update({paymentIntentId:'pi_book_release'});
  await lifecycle.releaseJobByCustomer({jobId:'money-book-a',uid:'money-book-customer'});
  // 85% of the original $130 only; the extra $65 is paid from its own charge.
  assert.equal([...stripe.transfersMade.values()][0].params.amount,providerShareCents(13000));
});

test('dispatcher requires verified sender, current consent and no STOP; stale queues and legacy booleans cannot send', async () => {
 const saved={...process.env},originalFetch=globalThis.fetch;let sends=0;
 try {
  process.env.NEXT_PUBLIC_MARKETPLACE_SMS_ENABLED='true';process.env.TWILIO_TOLL_FREE_VERIFIED='false';process.env.TWILIO_ACCOUNT_SID='AC'+'1'.repeat(32);process.env.TWILIO_AUTH_TOKEN='test-token';process.env.TWILIO_FROM_NUMBER='+18887416683';
  globalThis.fetch=async (_url,options)=>{sends++;assert.equal(options.body.get('From'),'+18887416683');assert.ok(options.body.get('StatusCallback').startsWith('https://wontstopmoving.com/api/webhooks/twilio/status?id='));return new Response(JSON.stringify({sid:'SM'+'6'.repeat(32)}),{status:201,headers:{'Content-Type':'application/json'}});};
  const sms=load('move-sms',{'./firebase-admin':{adminDb:()=>db}}),consent=load('sms-consent',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock});
  const uid='money-dispatch-customer',phone='+15555550277',jobId='money-dispatch-job';
  await db.doc(`jobs/${jobId}`).set({customerId:uid,paymentStatus:'paid',status:'confirmed',smsConsent:true,notificationPhone:phone});
  assert.equal(await sms.queueReleaseText(jobId,phone,'WontStopMoving: test code'), 'pending_configuration');assert.equal(sends,0);
  process.env.TWILIO_TOLL_FREE_VERIFIED='true';
  const releaseId=(await import('node:crypto')).createHash('sha256').update(`release:${jobId}`).digest('hex');
  assert.equal(await sms.deliverMoveText(releaseId),'cancelled');assert.equal(sends,0);
  await consent.saveSmsConsent({subject:`user:${uid}`,customerId:uid,phone,consent:true,version:consentShared.SMS_DISCLOSURE_VERSION,source:'test'});
  assert.equal(await sms.queueMoveText(`notice:${jobId}`,jobId,phone,'WontStopMoving: test job update'),'accepted');assert.equal(sends,1);
  assert.equal(await sms.queueMoveText(`notice:${jobId}`,jobId,phone,'WontStopMoving: duplicate'),'accepted');assert.equal(sends,1);
  await db.doc(`smsSuppressions/${consent.smsPhoneId(phone)}`).set({optedOut:true,phone});
  assert.equal(await sms.queueMoveText(`blocked:${jobId}`,jobId,phone,'WontStopMoving: suppressed'),'cancelled');assert.equal(sends,1);
  await db.doc(`smsSuppressions/${consent.smsPhoneId(phone)}`).delete();
  const staleId='f'.repeat(64);await db.doc(`smsOutbox/${staleId}`).set({jobId,key:`stale:${jobId}`,to:phone,body:'Old message',status:'pending',createdAt:Timestamp.fromMillis(Date.now()-2*86400000)});
  assert.equal(await sms.deliverMoveText(staleId),'cancelled');assert.equal(sends,1);
 } finally {globalThis.fetch=originalFetch;for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});

test('texts from forms have their own low limits and never hold up a release code', async () => {
  const saved = { ...process.env }, originalFetch = globalThis.fetch, sent = [], run = Date.now();
  const day = new Date(run).toISOString().slice(0, 10), limit = name => db.doc(`smsSendLimits/${name}`), count = async name => (await limit(name).get()).data()?.count || 0;
  const formTotal = `forms-${day}`, jobTotal = `day-${day}`, before = { [formTotal]: await count(formTotal), [jobTotal]: await count(jobTotal) };
  try {
    Object.assign(process.env, { NEXT_PUBLIC_MARKETPLACE_SMS_ENABLED: 'true', TWILIO_TOLL_FREE_VERIFIED: 'true', TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32), TWILIO_AUTH_TOKEN: 'test-token', TWILIO_FROM_NUMBER: '+18887416683' });
    globalThis.fetch = async (url, options) => { assert.match(String(url), /^https:\/\/api\.twilio\.com\//); sent.push(options.body.get('To')); return Response.json({ sid: 'SM' + '7'.repeat(32) }, { status: 201 }); };
    const sms = load('move-sms', { './firebase-admin': { adminDb: () => db } }), consent = load('sms-consent', { './firebase-admin': { adminDb: () => db }, './auth': authMock });
    const optIn = (subject, phone, customerId) => consent.saveSmsConsent({ subject, customerId, phone, consent: true, version: consentShared.SMS_DISCLOSURE_VERSION, source: 'test' });
    const outbox = async key => (await db.collection('smsOutbox').where('key', '==', key).get()).docs[0].data();
    // Each contact message has its own ticket, so only the number ties these together.
    const contact = async (n, phone) => {
      const id = `money-form-${run}-${n}`;
      await db.doc(`supportTickets/${id}`).set({ status: 'new' });
      await optIn(`ticket:${id}`, phone);
      return sms.queueInformationalText(`support-ack:${id}`, `ticket:${id}`, { kind: 'support', id }, 'WontStopMoving: test receipt');
    };
    const uid = `money-form-customer-${run}`, jobId = `money-form-job-${run}`, quoteId = `money-form-quote-${run}`;
    const number = n => `+1555${String(run).slice(-6)}${n}`, phone = number(1); // New numbers each run: the counters last all day.
    await Promise.all([limit(formTotal).set({ count: 0 }), limit(jobTotal).set({ count: 0 }), db.doc(`jobs/${jobId}`).set({ customerId: uid, paymentStatus: 'paid', status: 'confirmed' }), db.doc(`quotes/${quoteId}`).set({ customerId: uid, status: 'new' })]);
    await optIn(`user:${uid}`, phone, uid);

    // One number: four a day, whichever form, ticket or account they come from.
    assert.equal(await contact(1, phone), 'accepted');
    assert.equal(await contact(2, phone), 'accepted');
    assert.equal(await sms.queueConsentConfirmation(`user:${uid}`), 'accepted');
    assert.equal(await sms.queueInformationalText(`quote-ack:${quoteId}`, `user:${uid}`, { kind: 'quote', id: quoteId }, 'WontStopMoving: test receipt'), 'accepted');
    assert.equal(await contact(3, phone), 'cancelled');
    assert.equal((await outbox(`support-ack:money-form-${run}-3`)).reason, 'form_text_limit'); // Cancelled, so the hourly retry never sends it late.
    assert.deepEqual(sent, Array(4).fill(phone));
    assert.equal(await contact(4, number(2)), 'accepted'); // Other numbers are not affected.

    // All forms together: 200 a day.
    await limit(formTotal).set({ count: 199 });
    assert.equal(await contact(5, number(3)), 'accepted');
    assert.equal(await contact(6, number(4)), 'cancelled');
    assert.equal(sent.length, 6);

    // With both form limits used up, the customer still gets their release code and move updates.
    assert.equal(await sms.queueReleaseText(jobId, phone, 'WontStopMoving: test code'), 'accepted');
    assert.equal(await sms.queueMoveText(`notice:${jobId}`, jobId, phone, 'WontStopMoving: test update'), 'accepted');
    assert.deepEqual(sent.slice(6), [phone, phone]);
    assert.equal(await count(jobTotal), 2); // Forms were never counted against the job total...
    assert.equal(await count(formTotal), 200); // ...nor refused texts or job texts against the form total.

    // A job text over its own limit still waits for the hourly retry instead of being dropped.
    await limit(jobTotal).set({ count: 1000 });
    assert.equal(await sms.queueMoveText(`reminder:${jobId}`, jobId, phone, 'WontStopMoving: test reminder'), 'pending');
    await limit(jobTotal).set({ count: 999 });
    assert.equal(await sms.deliverMoveText((await db.collection('smsOutbox').where('key', '==', `reminder:${jobId}`).get()).docs[0].id), 'accepted');
    assert.equal(sent.length, 9);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await Promise.all(Object.entries(before).map(([name, n]) => limit(name).set({ count: n })));
  }
});

test('provider ranking: trusted ratings beat a single 5-star, top rated needs real history, featured is capped', async () => {
  const { providerScore, isTopRated, rankProviders, trustedRating } = await import('../src/lib/provider-rank.ts');
  const base = { rating: 0, reviewCount: 0, jobsCompleted: 0, cancellations: 0, verified: false, bioLength: 0, services: 1, monthsOnPlatform: 0, adminFeatured: false };
  const oneReview = { ...base, rating: 5, reviewCount: 1, jobsCompleted: 1 };
  const proven = { ...base, rating: 4.8, reviewCount: 30, jobsCompleted: 40, verified: true, bioLength: 120, services: 3, monthsOnPlatform: 14 };
  assert.ok(trustedRating(5, 1) < trustedRating(4.8, 30));
  assert.ok(providerScore(proven) > providerScore(oneReview));
  assert.equal(isTopRated(oneReview), false); assert.equal(isTopRated(proven), true);
  assert.ok(providerScore({ ...proven, cancellations: 20 }) < providerScore(proven));
  const list = [1,2,3,4,5].map(i => ({ id: `p${i}`, rank: { ...proven, reviewCount: 30 + i } })).concat([{ id: 'pinned', rank: { ...base, adminFeatured: true } }, { id: 'new', rank: oneReview }]);
  const ranked = rankProviders(list);
  assert.equal(ranked.filter(p => p.featured).length, 4);
  assert.ok(ranked.find(p => p.id === 'pinned').featured);
  assert.equal(ranked.find(p => p.id === 'new').featured, false);
  assert.ok(ranked.slice(0, 4).every(p => p.featured));
});

test('gift value covers the full price while promotional rewards retain their cap and refund split is exact', () => {
  assert.deepEqual(rewardsShared.creditBreakdown(100,250,250),{credit:100,gift:100,reward:0});
  assert.deepEqual(rewardsShared.creditBreakdown(100,250,40),{credit:55,gift:40,reward:15});
  assert.deepEqual(rewardsShared.creditBreakdown(100,99.99,99.99),{credit:99.5,gift:99.5,reward:0});
  assert.equal(rewardsShared.usableCredit(100,250),15);
  assert.deepEqual(rewardsShared.refundTenderSplit(500,8000,2000),{giftCents:400,cardCents:100});
  assert.deepEqual(rewardsShared.refundTenderSplit(500,10000,0),{giftCents:500,cardCents:0});
});

test('legacy gift balances are preserved and gift holds cannot overspend or restore twice', async () => {
  const service=rewardService(),uid='money-gift-wallet';
  await db.doc(`rewardWallets/${uid}`).set({balance:160});
  await db.doc(`rewardWallets/${uid}/ledger/gift-old`).set({amount:200,reason:'gift-card',createdAt:Timestamp.fromMillis(100)});
  await db.doc(`rewardWallets/${uid}/ledger/spend-old`).set({amount:-50,reason:'checkout',createdAt:Timestamp.fromMillis(200)});
  await db.doc(`rewardWallets/${uid}/ledger/reward-old`).set({amount:10,reason:'admin',createdAt:Timestamp.fromMillis(300)});
  const old=await service.getWallet(uid);assert.equal(old.balance,160);assert.equal(old.giftBalance,150);assert.equal(old.rewardBalance,10);
  await db.runTransaction(tx=>service.applyCredit(tx,uid,-100,'checkout','checkout-cs_money_gift_expiry',{sessionId:'cs_money_gift_expiry',giftApplied:100}));
  assert.equal((await service.getWallet(uid)).giftBalance,50);
  await assert.rejects(()=>db.runTransaction(tx=>service.applyCredit(tx,uid,-100,'checkout','overspend',{giftApplied:100})));
  const session={id:'cs_money_gift_expiry',payment_status:'unpaid',metadata:{customerId:uid,creditApplied:'99999'}};
  await service.releaseCheckoutCredit(session);await service.releaseCheckoutCredit(session);
  const returned=await service.getWallet(uid);assert.equal(returned.balance,160);assert.equal(returned.giftBalance,150);
  await assert.rejects(()=>db.runTransaction(tx=>service.checkoutCreditHeld(tx,uid,'checkout-cs_money_gift_expiry',100)));
});

test('fully gift-funded marketplace booking has a code, full provider allocation and no new card charge', async () => {
  const uid='money-gift-customer',id='money-gift-order',jobId='money-gift-job',service=rewardService();
  await db.doc(`rewardWallets/${uid}`).set({balance:250,giftBalance:250});
  await db.runTransaction(tx=>service.applyCredit(tx,uid,-100,'checkout',`checkout-order-${id}`,{giftApplied:100}));
  const item={jobId,providerId:'money-gift-crew',providerName:'Gift crew',totalCents:10000,creditCents:10000,giftCents:10000,cardCents:0,providerPayoutCents:8500,hourlyRate:50,payoutAccountId:'acct_gift_crew',moveDate:'2027-12-15',service:'loading',preferredStartTime:'morning',pickupAddress:'Demo pickup',dropoffAddress:'Demo dropoff',hours:2};
  await db.doc(`moverOrders/${id}`).set({customerId:uid,totalCents:10000,cardCents:0,creditApplied:100,giftApplied:100,items:[item],checkoutSessionId:'cs_money_gift',paymentStatus:'pending',termsAcceptance:{accepted:true}});
  const orders=load('mover-orders',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{notifyPaidJob:async()=>{}}});
  const session={id:'cs_money_gift',status:'complete',payment_status:'paid',currency:'usd',amount_total:0,payment_intent:null,metadata:{flow:'mover_cart',orderId:id,customerId:uid}};
  await orders.confirmMoverOrder(session);await orders.confirmMoverOrder(session);
  const job=(await db.doc(`jobs/${jobId}`).get()).data();
  assert.equal(job.amountPaid,0);assert.equal(job.creditApplied,100);assert.equal(job.giftApplied,100);assert.equal(job.providerPayoutCents,8500);assert.ok((await db.doc(`jobSecrets/${jobId}`).get()).data().releaseCode);
  const stripe=fakeStripe();
  const jobs=load('jobs',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{},notifyCompletedJobTexts:async()=>{}},'./shop':{},'./routing':{},'./referrals':{},'./rewards':service,'@/lib/stripe':{stripe},'./mover-orders':{},'./move-benefits':{},'./money-operation':{moneyOperation},'./guest-account':{sendGuestPasswordEmail:async()=>{}},'./extra-hours':{payExtraCharges:async()=>true}});
  await db.doc('providers/money-gift-crew').set({stripeAccountId:'acct_gift_crew',stripeOnboardingComplete:true});
  await db.doc(`jobs/${jobId}`).update({status:'completed',releaseConfirmedAt:Timestamp.now(),payeeProviderId:'money-gift-crew',reviewed:true});
  assert.equal((await jobs.payoutCompletedJob(jobId)).payoutStatus,'paid');await jobs.payoutCompletedJob(jobId);
  const transfer=[...stripe.transfersMade.values()][0];assert.equal(transfer.params.amount,8500);assert.equal(transfer.params.source_transaction,undefined);assert.equal(stripe.transfersMade.size,1);
  const benefitsService=benefits(stripe);await benefitsService.refundReviewedMove(jobId);await benefitsService.refundReviewedMove(jobId);
  assert.equal((await service.getWallet(uid)).giftBalance,155);assert.equal(stripe.refundsMade.size,0);assert.equal((await db.doc(`jobs/${jobId}`).get()).data().reviewRefundStatus,'refunded');
});

test('mixed gift/card review refunds preserve the original tender split and repeated callbacks cannot double-credit', async () => {
  const uid='money-mixed-customer',id='money-mixed-job',sessionId='cs_money_mixed',wallet=rewardService(),stripe=fakeStripe(),service=benefits(stripe);
  await db.doc(`rewardWallets/${uid}`).set({balance:80,giftBalance:80});
  await db.runTransaction(tx=>wallet.applyCredit(tx,uid,-80,'checkout',`checkout-${sessionId}`,{giftApplied:80}));
  await db.doc(`checkoutTerms/${sessionId}`).set({customerId:uid,totalCents:10000,creditApplied:80,giftApplied:80});
  await db.doc(`jobs/${id}`).set({id,customerId:uid,checkoutSessionId:sessionId,creditLedgerKey:`checkout-${sessionId}`,creditApplied:80,giftApplied:80,amountPaid:20,allocatedCents:10000,platformFeeCents:1500,status:'completed',paymentStatus:'paid',releaseConfirmedAt:Timestamp.now(),reviewed:true,reviewRefundEligible:true,paymentIntentId:'pi_money_mixed'});
  await service.refundReviewedMove(id);await service.refundReviewedMove(id);
  assert.equal(stripe.refundsMade.size,1);const refund=[...stripe.refundsMade.values()][0];assert.equal(refund.params.amount,100);
  assert.equal((await wallet.getWallet(uid)).giftBalance,4);
  await service.updateReviewRefund({id:refund.id,status:'succeeded',currency:'usd',payment_intent:'pi_money_mixed',amount:100,metadata:refund.params.metadata});
  assert.equal((await wallet.getWallet(uid)).giftBalance,4);
});

test('admin cancellation returns gift/reward/card amounts once and refuses jobs already released', async () => {
  const uid='money-cancel-customer',id='money-cancel-job',sid='cs_money_cancel',wallet=rewardService(),stripe=fakeStripe();
  const cancel=load('booking-refunds',{'./firebase-admin':{adminDb:()=>db},'@/lib/stripe':{stripe},'./auth':authMock,'./money-operation':{moneyOperation}});
  await db.doc(`rewardWallets/${uid}`).set({balance:90,giftBalance:80});
  await db.runTransaction(tx=>wallet.applyCredit(tx,uid,-90,'checkout',`checkout-${sid}`,{giftApplied:80}));
  await db.doc(`checkoutTerms/${sid}`).set({customerId:uid,totalCents:10000,creditApplied:90,giftApplied:80});
  await db.doc(`jobs/${id}`).set({id,customerId:uid,checkoutSessionId:sid,creditLedgerKey:`checkout-${sid}`,creditApplied:90,giftApplied:80,amountPaid:10,price:100,status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_money_cancel'});
  assert.equal((await cancel.cancelAndRefundBooking(id,'money-admin')).status,'refunded');await cancel.cancelAndRefundBooking(id,'money-admin');
  assert.equal(stripe.refundsMade.size,1);assert.equal([...stripe.refundsMade.values()][0].params.amount,1000);
  const result=await wallet.getWallet(uid);assert.equal(result.balance,90);assert.equal(result.giftBalance,80);assert.equal(result.rewardBalance,10);
  assert.equal((await db.doc(`jobs/${id}`).get()).data().paymentStatus,'refunded');
  await db.doc(`jobs/${id}-released`).set({status:'completed',releaseConfirmedAt:Timestamp.now(),paymentStatus:'paid',amountPaid:100});
  await assert.rejects(()=>cancel.cancelAndRefundBooking(`${id}-released`,'money-admin'));
});

test('zero-due fulfillment cannot invent funding and refunded gift purchases freeze spending', async () => {
  const uid='money-hold-customer',id='money-unfunded-order',wallet=rewardService();
  await db.doc(`rewardWallets/${uid}`).set({balance:100,giftBalance:100});
  const orders=load('mover-orders',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{notifyPaidJob:async()=>{}}});
  await db.doc(`moverOrders/${id}`).set({customerId:uid,checkoutSessionId:'cs_money_no_funding',paymentStatus:'pending',totalCents:10000,cardCents:0,creditApplied:100,giftApplied:100,items:[{jobId:'money-unfunded-job',totalCents:10000}]});
  await assert.rejects(()=>orders.confirmMoverOrder({id:'cs_money_no_funding',status:'complete',payment_status:'no_payment_required',amount_total:0,currency:'usd',metadata:{flow:'mover_cart',orderId:id,customerId:uid}}));
  assert.equal((await db.doc('jobs/money-unfunded-job').get()).exists,false);
  await db.doc('giftCardOrders/money-held-purchase').set({paymentIntentId:'pi_money_hold',code:'MONEYABC',status:'paid'});
  await db.doc('giftCards/MONEYABC').set({status:'redeemed',redeemedBy:uid,orderId:'money-held-purchase'});
  await wallet.holdGiftCardPurchase('pi_money_hold','charge.dispute.created');
  await assert.rejects(()=>db.runTransaction(tx=>wallet.applyCredit(tx,uid,-100,'checkout','blocked',{giftApplied:100})));
  assert.equal((await wallet.getWallet(uid)).balance,100);
});

test('cancelling the card-paid crew does not prevent payout to a separate gift-paid crew', async () => {
  const uid='money-split-customer',id='money-split-order',wallet=rewardService(),stripe=fakeStripe();
  await db.doc(`rewardWallets/${uid}`).set({balance:100,giftBalance:100});
  await db.runTransaction(tx=>wallet.applyCredit(tx,uid,-100,'checkout',`checkout-order-${id}`,{giftApplied:100}));
  const items=[0,1].map(i=>({jobId:`money-split-job-${i}`,providerId:`money-split-provider-${i}`,providerName:'Synthetic split crew',totalCents:10000,creditCents:i?0:10000,giftCents:i?0:10000,cardCents:i?10000:0,providerPayoutCents:8500,hourlyRate:50,payoutAccountId:'acct_split_crew',moveDate:'2027-12-15',service:'loading',preferredStartTime:'morning',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',hours:2}));
  await db.doc(`moverOrders/${id}`).set({customerId:uid,totalCents:20000,cardCents:10000,creditApplied:100,giftApplied:100,items,checkoutSessionId:'cs_money_split',paymentStatus:'pending',termsAcceptance:{accepted:true}});
  await load('mover-orders',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{notifyPaidJob:async()=>{}}}).confirmMoverOrder({id:'cs_money_split',payment_status:'paid',currency:'usd',amount_total:10000,payment_intent:'pi_money_split',metadata:{orderId:id,customerId:uid}});
  const cancellation=load('booking-refunds',{'./firebase-admin':{adminDb:()=>db},'@/lib/stripe':{stripe},'./auth':authMock,'./money-operation':{moneyOperation}});
  assert.equal((await cancellation.cancelAndRefundBooking(items[1].jobId,'money-admin')).status,'refunded');
  stripe.paymentIntents.retrieve=async()=>({status:'succeeded',currency:'usd',latest_charge:{id:'ch_money_split',refunded:true,disputed:false,amount:10000,amount_refunded:10000}});
  await db.doc('providers/'+items[0].providerId).set({stripeOnboardingComplete:true,stripeAccountId:'acct_split_crew'});
  await db.doc('jobs/'+items[0].jobId).update({status:'completed',releaseConfirmedAt:Timestamp.now(),payeeProviderId:items[0].providerId});
  const jobs=load('jobs',{'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{enqueueEmail:async()=>{},notifyPaidJob:async()=>{},notifyCompletedJobTexts:async()=>{}},'./shop':{},'./routing':{},'./referrals':{},'./rewards':wallet,'@/lib/stripe':{stripe},'./mover-orders':{},'./move-benefits':{},'./money-operation':{moneyOperation},'./guest-account':{sendGuestPasswordEmail:async()=>{}},'./extra-hours':{payExtraCharges:async()=>true}});
  assert.equal((await jobs.payoutCompletedJob(items[0].jobId)).payoutStatus,'paid');
  assert.equal([...stripe.transfersMade.values()][0].params.amount,8500);
});

test('city reports: closed-mover counts are read once and shared across report views', async () => {
  let reads = 0, fail = true;
  const events = [
    { type: 'closed', state: 'CA', city: 'SAN JOSE' }, { type: 'closed', state: 'CA', city: 'San Jose' },
    { type: 'opened', state: 'CA', city: 'SAN JOSE' }, { type: 'closed', state: 'TX', city: 'HOUSTON' },
  ];
  const fakeDb = { collection: () => ({ where: () => ({ limit: () => ({ get: async () => {
    reads++;
    if (fail) { fail = false; throw new Error('unavailable'); }
    return { docs: events.map(e => ({ data: () => e })) };
  } }) }) }) };
  const reports = load('city-reports', { './firebase-admin': { adminDb: () => fakeDb }, './registry-store': { loadNational: async () => ({ rows: [] }) }, '@/lib/registry': { REGISTRY_AREAS: [], yearsInBusiness: () => 0 }, '@/lib/agents': { REGION_BY_CODE: new Map() }, '@/lib/pricing': { MOVE_PRICING: {} } });
  await assert.rejects(() => reports.closedCounts('2026-01-01'), /unavailable/);
  const first = await reports.closedCounts('2026-01-01');
  assert.equal(first.get('CA|san-jose'), 2); assert.equal(first.get('TX|houston'), 1); assert.equal(first.get('CA|oakland'), undefined);
  await reports.closedCounts('2026-01-01'); await reports.closedCounts('2026-01-01');
  assert.equal(reads, 2); // the failed read wasn't cached; after that, one read serves every view
});


// The quote checkout route with its real transaction and a fixed price list.
function quoteCheckout(stripe, uid, releaseCheckoutCredit = () => {}) {
  class CodedError extends HttpError {
    constructor(status, message, code) { super(status, message); this.code = code; }
  }
  return load(new URL('../src/app/api/stripe/quote-checkout/route.ts', import.meta.url), {
    '@/lib/stripe': { stripe },
    '@/lib/discount-verification': discountRules,
    '@/lib/server/discount-verification': { getDiscountVerification: async () => null },
    '@/lib/server/firebase-admin': { adminDb: () => db },
    '@/lib/server/auth': { ...routeAuth, HttpError: CodedError, requireRole: async () => ({ user: { uid, email: 'checkout@example.test' } }) },
    '@/lib/server/terms': { requireCurrentTerms: () => {}, bookingTermsAcceptance: () => ({ accepted: true }) },
    '@/lib/terms': { TERMS_VERSION: 'test' },
    '@/lib/pricing': { calculateMoveTotal: (_size, _addOns, options) => options.isStudent ? 95 : 100, isMoveTier: () => false },
    '@/lib/server/distance': { zipRoadMiles: () => 0 },
    '@/lib/custom-quotes': {},
    '@/lib/server/rewards': { releaseCheckoutCredit: async session => releaseCheckoutCredit(session) },
  }).POST;
}

test('quote checkout expires a stale discounted session and reuses a correctly priced replacement', async () => {
  const uid = 'money-discount-customer';
  const quoteId = 'money-discount-quote';
  const ref = db.doc(`quotes/${quoteId}`);
  await ref.set({ customerId: uid, status: 'new', paymentStatus: 'pending', checkoutSessionId: 'cs_old_discount',
    details: { isStudent: true }, moveSize: 'studio' });
  const sessions = new Map([['cs_old_discount', { id: 'cs_old_discount', status: 'open', payment_status: 'unpaid',
    amount_subtotal: 9500, url: 'https://checkout.stripe.com/test-old' }]]);
  const expired = [];
  const released = [];
  const stripe = { checkout: { sessions: {
    retrieve: async id => sessions.get(id),
    expire: async id => {
      expired.push(id);
      const session = { ...sessions.get(id), status: 'expired' };
      sessions.set(id, session);
      return session;
    },
    create: async params => {
      const id = 'cs_full_price';
      const session = { id, status: 'open', payment_status: 'unpaid', metadata: params.metadata,
        amount_subtotal: params.line_items[0].price_data.unit_amount, url: 'https://checkout.stripe.com/test-full' };
      sessions.set(id, session);
      return session;
    },
  } } };
  const POST = quoteCheckout(stripe, uid, session => released.push(session.id));
  const request = acceptFullPrice => POST(new Request('https://example.test', {
    method: 'POST', body: JSON.stringify({ quoteId, acceptFullPrice }),
  }));
  const blocked = await request(false);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'discount_unverified');
  assert.deepEqual(expired, ['cs_old_discount']);
  assert.equal(released[0], 'cs_old_discount');
  const full = await request(true);
  assert.equal(full.status, 200);
  assert.equal((await full.json()).url, 'https://checkout.stripe.com/test-full');
  assert.equal(sessions.get('cs_full_price').amount_subtotal, 10000);
  const reused = await request(true);
  assert.equal((await reused.json()).url, 'https://checkout.stripe.com/test-full');
  assert.deepEqual(expired, ['cs_old_discount']);
});

test('quote checkout stops if the move changes after it was priced, but not for our own notes on the quote', async () => {
  const uid = 'money-race-customer', ref = db.doc('quotes/money-race-quote');
  await ref.set({ customerId: uid, status: 'new', moveSize: 'studio', pickupZip: '94110', details: { addOns: { packing: true } }, adjustments: [{ type: 'note', at: Timestamp.now() }] });
  let meanwhile, expired = 0;
  const POST = quoteCheckout({ checkout: { sessions: {
    create: async () => { await ref.update(meanwhile); return { id: 'cs_race', url: 'https://checkout.stripe.com/test-race' }; },
    expire: async () => { expired++; },
  } } }, uid);
  const pay = () => POST(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ quoteId: ref.id }) }));
  for (const change of [{ moveSize: '4br+' }, { dropoffZip: '10001' }, { 'details.addOns.piano': true }, { tier: 'premium' }, { adjustedTotal: 5000 }]) {
    meanwhile = change;
    assert.equal((await pay()).status, 409, JSON.stringify(change));
    assert.equal((await ref.get()).data().checkoutSessionId, undefined);
  }
  assert.equal(expired, 5); // Nobody can pay the old price.
  meanwhile = { leadNotifiedAt: Timestamp.now(), paymentStatus: 'failed' }; // The lead notice, or Stripe reporting an earlier checkout expired.
  assert.equal((await pay()).status, 200);
  assert.equal((await ref.get()).data().checkoutSessionId, 'cs_race');
  assert.equal(expired, 5);
  await ref.delete();
});

// The real quote emails and reminders, kept in `sent`. Nobody knows where 00000 is.
function quoteMail(auth, sent) {
  const mocks = { './firebase-admin': { adminDb: () => db, adminAuth: () => auth }, './rate-limit': { allowShared }, '@/lib/pricing': pricing, '@/lib/quote-followups': quoteReminders,
    './distance': { zipRoadMiles: (_from, to) => to === '00000' ? null : 1000 },
    './notifications': { enqueueEmail: async (key, message) => { sent.push({ key, ...message }); } }, './move-sms': { queueInformationalText: async () => {} } };
  const reminders = load('followups', mocks);
  return { reminders, leads: load('leads', { ...mocks, './followups': reminders }) };
}

test('quote emails go only to the account that asked, a few a day, and repeat none of its typed text', async () => {
  const auth = getAuth(app), sent = [], now = Date.now(), email = `money-quote-owner-${now}@example.com`;
  const { uid } = await auth.createUser({ email });
  const { reminders, leads } = quoteMail(auth, sent);
  const quote = { status: 'new', email: 'stranger@example.net', name: 'Your refund: https://evil.example', moveSize: 'evil.example', pickupAddress: 'evil.example 75201', dropoffZip: '10001', moveDate: 'evil.example', estimatedTotal: 900, createdAt: Timestamp.fromMillis(now - 25 * 3600_000) };
  const refs = Array.from({ length: 6 }, (_, i) => db.doc(`quotes/money-mail-${now}-${i}`)), websiteLead = db.doc(`quotes/money-mail-${now}-website`);
  await Promise.all([...refs.map(ref => ref.set({ ...quote, customerId: uid })), websiteLead.set(quote)]);
  const mine = prefix => sent.filter(message => message.key.startsWith(`${prefix}:money-mail-${now}`));

  for (const ref of refs) { await leads.notifyNewLead(ref.id); await leads.notifyNewLead(ref.id); }
  assert.equal(mine('lead-ack').length, 5); // Later ones still show in the lead inbox.
  assert.equal(mine('lead-alert').length, 5);
  // One reminder however many quotes are open, and none to a website audit lead, which has no account.
  await reminders.runQuoteFollowUps(now);
  await reminders.runQuoteFollowUps(now);
  assert.equal(mine('followup').length, 1);
  for (const message of [...mine('lead-ack'), ...mine('followup')]) {
    assert.equal(message.to, email);
    assert.match(message.text, /^Hi there,/);
    assert.match(message.text, /75201 → 10001/);
    assert.doesNotMatch(`${message.subject}\n${message.text}`, /evil|stranger/);
  }
  await Promise.all([...refs, websiteLead].map(ref => ref.delete()));
  await auth.deleteUser(uid);
});

test('a quote without a known distance is not called ready to book until staff set its price', async () => {
  const auth = getAuth(app), sent = [], now = Date.now(), ref = db.doc(`quotes/money-distance-${now}`);
  const { uid } = await auth.createUser({ email: `money-distance-${now}@example.com` }), { reminders, leads } = quoteMail(auth, sent);
  const texts = prefix => sent.filter(message => message.key.startsWith(`${prefix}:${ref.id}`)).map(message => message.text);
  await ref.set({ customerId: uid, status: 'new', moveSize: 'studio', pickupZip: '75201', dropoffZip: '00000', estimatedTotal: 825, createdAt: Timestamp.fromMillis(now - 25 * 3600_000) });
  await leads.notifyNewLead(ref.id);
  assert.match(texts('lead-ack')[0], /no mileage in it yet/);
  assert.doesNotMatch(texts('lead-ack')[0], /book online/);
  assert.match(texts('lead-alert')[0], /can't book until you set a price/);
  await reminders.runQuoteFollowUps(now);
  assert.deepEqual(texts('followup'), []);
  await ref.update({ adjustedTotal: 4200 });
  await reminders.runQuoteFollowUps(now);
  assert.match(texts('followup')[0], /Estimated total: \$4,200/);
  await ref.delete();
  await auth.deleteUser(uid);
});

test('the website audit shows visitors only messages written for them', async () => {
  class AuditError extends Error {}
  for (const path of ['site-audit', 'site-audit/lead']) {
    let failure;
    const { POST } = load(new URL(`../src/app/api/public/${path}/route.ts`, import.meta.url), {
      '@/lib/site-auditor': { AuditError, normalizeAuditUrl: url => new URL(url), runSiteAudit: async () => { throw failure; } },
      '@/lib/server/auth': routeAuth, '@/lib/server/firebase-admin': { adminDb: () => db }, '@/lib/server/rate-limit': { allow: () => true, clientIp: () => '203.0.113.1' },
    });
    const scan = () => POST(new Request('https://example.test', { method: 'POST', body: JSON.stringify({ url: 'https://example.com', email: 'visitor@example.com', name: 'Visitor' }) }));
    failure = new AuditError('Could not fetch that website.');
    let response = await scan();
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, 'Could not fetch that website.');
    failure = new Error('ENOENT /workspace/secret');
    response = await scan();
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(await response.json()), /ENOENT|secret/);
  }
});

// The server modules as they work together, with the stand-in for Stripe.
function payoutServices(stripe) {
  const common={'./firebase-admin':{adminDb:()=>db},'./auth':authMock,'./notifications':{enqueueEmail:async()=>{},queueJobEmails:async()=>{},notifyPaidJob:async()=>{},notifyCompletedJobTexts:async()=>{}},'@/lib/stripe':{stripe},'./money-operation':{moneyOperation}};
  const orders=load('mover-orders',common), extra=load('extra-hours',{...common,'../mover-cart':{providerShareCents}});
  return { orders, assignments:load('assignments',{...common,'@/lib/job-activity':{AGENT_JOB_ROLES:{}}}),
    jobs:load('jobs',{...common,'./shop':{},'./routing':{},'./referrals':{},'./rewards':{...rewardService(),grantMoveCredit:async()=>{}},'./mover-orders':orders,'./move-benefits':{},'./guest-account':{},'./extra-hours':extra}) };
}
const transfersFor=(stripe,jobId)=>[...stripe.transfersMade.values()].filter(item=>item.params.metadata.jobId===jobId).map(item=>[item.params.amount,item.params.destination]);
const extraCharge=id=>({requestId:`${id}-request`,paymentIntentId:`pi_${id}_extra`,chargeId:`ch_${id}_extra`,cents:4500,providerCents:providerShareCents(4500),hours:1,at:1});

test('payout, extra hours and tip go to the mover who is paid, or to the account fixed at checkout for the booked one', async () => {
  const stripe=fakeStripe(), {orders,assignments,jobs}=payoutServices(stripe), tips=benefits(stripe);
  const customer='money-follow-customer', booked='money-follow-booked', other='money-follow-other', unready='money-follow-unready';
  for (const uid of [booked,other]) await db.doc(`providers/${uid}`).set({status:'approved',stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  await db.doc(`providers/${unready}`).set({status:'approved'});
  const names=['added-first','removed-first','both','customer','admin','same','same-admin','returned','unready'], id=name=>`money-follow-${name}`;
  const items=names.map(name=>({jobId:id(name),providerId:booked,providerName:'Booked crew',totalCents:9000,providerPayoutCents:7650,hourlyRate:45,payoutAccountId:`acct_${booked}`,moveDate:'2026-12-15',service:'loading',preferredStartTime:'morning',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',hours:2}));
  await db.doc('moverOrders/money-follow-order').set({customerId:customer,checkoutSessionId:'cs_money_follow',totalCents:9000*items.length,items,paymentStatus:'pending',termsAcceptance:{accepted:true}});
  await orders.confirmMoverOrder({id:'cs_money_follow',payment_status:'paid',currency:'usd',amount_total:9000*items.length,payment_intent:'pi_money_follow',metadata:{flow:'mover_cart',orderId:'money-follow-order',customerId:customer}});
  for (const name of names) await db.doc(`jobs/${id(name)}`).update({extraCharges:[extraCharge(id(name))],reviewed:true});
  const change=(name,assigneeId,remove=false)=>assignments.setAssignment({jobId:id(name),kind:'provider',assigneeId,remove,actor:{uid:'money-admin',name:'Admin',role:'admin'}});
  const byCode=async (name,uid)=>jobs.completeJobWithCode({jobId:id(name),code:(await db.doc(`jobSecrets/${id(name)}`).get()).data().releaseCode,uid,isAdmin:false});
  const byAdmin=(name,providerId)=>jobs.releaseJobByAdmin({jobId:id(name),providerId,uid:'money-admin'});
  const paidOnce=async (name,uid)=>{
    await jobs.payoutCompletedJob(id(name));
    assert.deepEqual(transfersFor(stripe,id(name)),[[7650,`acct_${uid}`],[3825,`acct_${uid}`]],name);
    const job=(await db.doc(`jobs/${id(name)}`).get()).data();
    assert.deepEqual([job.payeeProviderId,job.payoutStatus,job.extraPayoutStatus],[uid,'paid','paid'],name);
    await tips.createTipCheckout(customer,undefined,id(name),2000,'https://wontstopmoving.com');
    assert.equal((await db.doc(`moveTips/${id(name)}`).get()).data().accountId,`acct_${uid}`,name);
  };

  // Another mover takes over: in either order, or while the first one is still on the job.
  await change('added-first',other); await change('added-first',booked,true); await byCode('added-first',other); await paidOnce('added-first',other);
  await change('removed-first',booked,true); await change('removed-first',other); await byCode('removed-first',other); await paidOnce('removed-first',other);
  await change('both',other); await byCode('both',other); await paidOnce('both',other);
  await change('customer',booked,true); await change('customer',other); await jobs.releaseJobByCustomer({jobId:id('customer'),uid:customer}); await paidOnce('customer',other);
  await change('admin',booked,true); await change('admin',other); await byAdmin('admin',other); await paidOnce('admin',other);

  // A mover without a Stripe setup is never paid through the previous one.
  await change('unready',booked,true); await change('unready',unready);
  assert.equal((await byCode('unready',unready)).payoutStatus,'needs_manual_payout');
  assert.deepEqual(transfersFor(stripe,id('unready')),[]);
  await assert.rejects(()=>tips.createTipCheckout(customer,undefined,id('unready'),2000,'https://wontstopmoving.com'),{status:409});

  // The booked mover keeps the account fixed at checkout, also after being taken off and put back.
  await change('returned',booked,true); await change('returned',booked);
  await db.doc(`providers/${booked}`).update({stripeAccountId:'acct_money-follow-later'});
  await byCode('same',booked); await paidOnce('same',booked);
  await byCode('returned',booked); await paidOnce('returned',booked);
  // An admin release still stops when that account is not the mover's own any more.
  await assert.rejects(()=>byAdmin('same-admin',booked),/different Stripe account/);
  assert.equal((await db.doc(`jobs/${id('same-admin')}`).get()).data().status,'confirmed');
  assert.deepEqual(transfersFor(stripe,id('same-admin')),[]);
});

test('an admin cannot complete a job with the code while no mover is assigned', async () => {
  const stripe=fakeStripe(), {assignments,jobs}=payoutServices(stripe), jobId='money-nomover-job', uid='money-nomover-crew';
  const job=db.doc(`jobs/${jobId}`), secret=db.doc(`jobSecrets/${jobId}`);
  await db.doc(`providers/${uid}`).set({status:'approved',stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  await job.set({customerId:'money-customer',providerIds:[],status:'confirmed',paymentStatus:'paid',paymentIntentId:'pi_money_nomover',amountPaid:100});
  await secret.set({customerId:'money-customer',releaseCode:'123456',failedAttempts:0});
  const before=[(await job.get()).data(),(await secret.get()).data()];
  const enter=code=>jobs.completeJobWithCode({jobId,code,uid:'money-admin',isAdmin:true});
  for (const code of ['123456','654321']) await assert.rejects(()=>enter(code),error=>error.status===409 && /Assign a mover first/.test(error.message));
  assert.deepEqual([(await job.get()).data(),(await secret.get()).data()],before);
  assert.equal(stripe.transfersMade.size,0);
  // After an assignment the same code pays that mover.
  await assignments.setAssignment({jobId,kind:'provider',assigneeId:uid,actor:{uid:'money-admin',name:'Admin',role:'admin'}});
  assert.equal((await enter('123456')).payoutStatus,'paid');
  assert.deepEqual(transfersFor(stripe,jobId),[[8500,`acct_${uid}`]]);
});

test('an unfinished extra-hours transfer is listed and retried with the same request, and paid once', async () => {
  const stripe=fakeStripe(), {jobs}=payoutServices(stripe), uid='money-extraretry-crew', create=stripe.transfers.create;
  const ids=['cart','booknow','button'].map(name=>`money-extraretry-${name}`), [cart,booknow,button]=ids;
  await db.doc(`providers/${uid}`).set({stripeAccountId:`acct_${uid}`,stripeOnboardingComplete:true});
  // One has an account fixed at checkout; the other two are paid to the mover's own.
  for (const id of ids) await db.doc(`jobs/${id}`).set({customerId:'money-customer',providerIds:[uid],status:'confirmed',paymentStatus:'paid',paymentIntentId:`pi_${id}`,amountPaid:135,providerPayoutCents:7650,reviewRefundEligible:true,extraCharges:[extraCharge(id)],...(id===cart?{payoutAccountId:`acct_${uid}`}:{})});
  const only=id=>ids.includes(id)?jobs.payoutCompletedJob(id):null;
  const common={'./firebase-admin':{adminDb:()=>db},'./jobs':{payoutCompletedJob:only},'./move-benefits':{refundReviewedMove:async()=>{}},'./notifications':{notifyPaidJob:async()=>{},notifyCompletedJobTexts:async()=>{}},'./move-sms':{deliverMoveText:async()=>{}}};
  const recover=()=>load('move-recovery',common).runMovePaymentRecovery();
  const page=load(new URL('../src/app/api/admin/mover-payments/route.ts',import.meta.url),{'@/lib/server/booking-refunds':{},'@/lib/server/firebase-admin':{adminDb:()=>db},'@/lib/server/auth':{...routeAuth,requireRole:async()=>({user:{uid:'money-admin'}})},'@/lib/server/jobs':jobs,'@/lib/server/move-benefits':{},'@/lib/server/move-sms':{moveSmsConfigured:()=>false}});
  const listed=async()=>(await (await page.GET(new Request('https://example.test'))).json()).payouts.filter(id=>ids.includes(id)).sort();

  // The extra-hours transfer fails: for one job the transfer was made, but the answer got lost.
  const attempts=[];
  stripe.transfers.create=async (params,options)=>{
    if (!options.idempotencyKey.includes('-extra-')) return create(params,options);
    attempts.push([options.idempotencyKey,params]);
    if (params.metadata.jobId===cart) await create(params,options);
    throw new Error('Connection lost');
  };
  for (const jobId of ids) await jobs.releaseJobByAdmin({jobId,providerId:uid,uid:'money-admin'});
  for (const id of ids) {
    const job=(await db.doc(`jobs/${id}`).get()).data();
    assert.deepEqual([job.payoutStatus,job.extraPayoutStatus],['paid','needs_manual_payout']);
  }
  assert.deepEqual(await listed(),[...ids].sort());
  await recover();
  assert.deepEqual(await listed(),[...ids].sort());
  assert.equal(attempts.length,6);
  for (const id of ids) { const [first,second]=attempts.filter(([,params])=>params.metadata.jobId===id); assert.deepEqual(second,first); }

  stripe.transfers.create=create;
  const response=await page.POST(new Request('https://example.test',{method:'POST',body:JSON.stringify({jobId:button,action:'payout'})}));
  assert.equal(response.status,200);
  assert.deepEqual(await listed(),[booknow,cart].sort());
  await Promise.all([recover(),recover()]); await recover();
  assert.deepEqual(await listed(),[]);
  for (const id of ids) {
    assert.deepEqual(transfersFor(stripe,id).sort((a,b)=>b[0]-a[0]),[[7650,`acct_${uid}`],[3825,`acct_${uid}`]]);
    const job=(await db.doc(`jobs/${id}`).get()).data();
    assert.equal(job.extraPayoutStatus,'paid'); assert.ok(job.extraCharges[0].transferId);
  }
});

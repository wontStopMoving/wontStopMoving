import { BUSINESS_CONTACT } from '@/lib/business-contact';
import { randomInt, timingSafeEqual } from "node:crypto";
import type Stripe from "stripe";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin";
import { HttpError, isId } from "./auth";
import { enqueueEmail, notifyPaidJob, notifyCompletedJobTexts } from "./notifications";
import { confirmShopOrder } from './shop';
import { routeNewJob } from './routing';
import { recordReferralForPaidQuote } from "./referrals";
import { confirmGiftCardOrder, grantMoveCredit, checkoutCreditHeld, verifyJobCredit, releaseCheckoutCredit } from './rewards';
import { stripe } from "@/lib/stripe";
import { confirmMoverOrder } from './mover-orders';
import { confirmTipCheckout } from './move-benefits';
import { moneyOperation } from './money-operation';
import { sendGuestPasswordEmail } from './guest-account';
import { payExtraCharges } from './extra-hours';
import { payoutAccount } from './payout-account';
import { formatMoveDate, moveDayBegun } from '@/lib/move-details';

/**
 * Server-side job lifecycle. Jobs are created, confirmed and completed only
 * here. Release codes live in `jobSecrets/{jobId}`, which only the customer
 * and admins can read, never on the job document that providers can see.
 */

/** Providers receive 85% of what the customer paid; W3Develops retains its 15% platform fee. */
export const PROVIDER_SHARE = 0.85;
const MAX_CODE_ATTEMPTS = 5;

const newReleaseCode = () => String(randomInt(100000, 1000000));

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

/** The checkout named in a return link from Stripe. Links can be cut short or made up. */
export async function returnedCheckout(sessionId: unknown) {
  if (typeof sessionId !== 'string' || !/^cs_[A-Za-z0-9_]{10,200}$/.test(sessionId)) throw new HttpError(400, 'Invalid checkout session.');
  try { return await stripe.checkout.sessions.retrieve(sessionId); }
  catch (error) {
    if ((error as { code?: string }).code === 'resource_missing') throw new HttpError(404, 'Checkout not found.');
    throw error;
  }
}

/**
 * Marks a paid Stripe Checkout session's job as confirmed. Safe to call more
 * than once (from both the webhook and the customer's return page).
 */
export async function confirmPaidCheckout(session: Stripe.Checkout.Session): Promise<{ jobId: string | null }> {
  // Supplies shop orders share the checkout confirmation paths (webhook and return page).
  if (session.metadata?.type === "shop") { await confirmShopOrder(session); return { jobId: null }; }
  if (session.metadata?.type === "giftcard") { await confirmGiftCardOrder(session); return { jobId: null }; }
  if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return { jobId: null };
  if (session.metadata?.flow === 'move_tip') { await confirmTipCheckout(session); return { jobId: session.metadata.jobId || null }; }
  if (session.metadata?.flow === 'mover_cart') {
    const result = await confirmMoverOrder(session);
    // Guest checkout (#151): invite them to set a password for their new account.
    if (session.metadata.guest === 'true' && session.metadata.customerId) {
      try { await sendGuestPasswordEmail(session.metadata.customerId, session.metadata.origin || undefined); }
      catch (error) { console.error('Guest password email failed', session.metadata.customerId, error); }
    }
    return result;
  }
  const md = session.metadata || {};
  const customerId = md.customerId;
  if (!customerId) throw new HttpError(400, "Payment is missing its customer.");

  const db = adminDb();
  const payment = {
    status: "confirmed",
    paymentStatus: "paid",
    checkoutSessionId: session.id,
    paymentIntentId: idOf(session.payment_intent as any),
    stripeCustomerId: idOf(session.customer as any),
    amountPaid: (session.amount_total || 0) / 100,
    paidAt: FieldValue.serverTimestamp(),
  };

  if (md.flow === "booking" && md.jobId) {
    const jobRef = db.doc(`jobs/${md.jobId}`);
    const secretRef = db.doc(`jobSecrets/${md.jobId}`);
    await db.runTransaction(async (tx) => {
      const [job, secret] = await Promise.all([tx.get(jobRef), tx.get(secretRef)]);
      if (!job.exists) throw new HttpError(404, "Booking not found.");
      const data = job.data()!;
      if (data.customerId !== customerId) throw new HttpError(403, "This payment belongs to another account.");
      if (data.checkoutSessionId && data.checkoutSessionId !== session.id) {
        throw new HttpError(409, "This booking was paid with a different checkout.");
      }
      if (data.paymentStatus === "paid") return;
      const credit = Number(data.creditApplied || 0);
      if (credit > 0) await checkoutCreditHeld(tx, customerId, `checkout-${session.id}`, credit);
      if (Math.round((Number(session.amount_total || 0) / 100 + credit) * 100) !== Math.round(Number(data.price) * 100)) throw new HttpError(409, 'Payment amount does not match this booking.');
      if (session.payment_status === 'no_payment_required' && (!(credit > 0) || session.amount_total !== 0 || session.status !== 'complete')) throw new HttpError(409, 'This booking has not been paid.');
      tx.update(jobRef, payment);
      if (!secret.exists) tx.set(secretRef, { customerId, releaseCode: newReleaseCode(), failedAttempts: 0 });
    });
    await notifyPaidJob(md.jobId);
    return { jobId: md.jobId };
  }

  if (md.quoteId) {
    const jobId = `job_quote_${md.quoteId}`;
    const quoteRef = db.doc(`quotes/${md.quoteId}`);
    const jobRef = db.doc(`jobs/${jobId}`);
    const secretRef = db.doc(`jobSecrets/${jobId}`);
    const termsRef = db.doc(`checkoutTerms/${session.id}`);
    await db.runTransaction(async (tx) => {
      const [quote, job, secret, checkoutTerms] = await Promise.all([tx.get(quoteRef), tx.get(jobRef), tx.get(secretRef), tx.get(termsRef)]);
      if (!quote.exists) throw new HttpError(404, "Quote not found.");
      const q = quote.data()!;
      if (q.customerId !== customerId) throw new HttpError(403, "This payment belongs to another account.");
      if (job.exists && job.data()?.paymentStatus === "paid") return;
      // The customer's browser chose this provider, so honor it only for one we approved.
      // Otherwise the booking stays unassigned and routeNewJob picks the closest.
      const preferred = isId(q.preferredProviderId) ? await tx.get(db.doc(`providers/${q.preferredProviderId}`)) : null;
      const providerIds = preferred?.data()?.status === 'approved' ? [preferred.id] : [];
      // Each attempt keeps its own consent record. A delayed payment must not
      // inherit the terms from a later Checkout attempt on the same quote.
      const acceptance = checkoutTerms.data()?.termsAcceptance;
      if (md.termsVersion && (!checkoutTerms.exists || checkoutTerms.data()?.customerId !== customerId || checkoutTerms.data()?.quoteId !== md.quoteId || acceptance?.version !== md.termsVersion || acceptance?.acceptedBy !== customerId)) {
        throw new Error('Checkout terms record is missing or does not match this payment.');
      }
      const credit = Number(md.creditApplied || 0);
      const funding = checkoutTerms.data() || { customerId, quoteId: md.quoteId };
      if (credit > 0) {
        const held = await checkoutCreditHeld(tx, customerId, `checkout-${session.id}`, credit);
        if (funding.totalCents === undefined) {
          Object.assign(funding, { totalCents: Math.round((Number(session.amount_total || 0) / 100 + credit) * 100), creditApplied: credit, giftApplied: Number(held.giftApplied || 0) });
          tx.set(termsRef, funding, { merge: true });
        }
        if (funding.creditApplied !== credit || Math.round((Number(session.amount_total || 0) / 100 + credit) * 100) !== funding.totalCents || Number(held.giftApplied || 0) !== funding.giftApplied) throw new HttpError(409, 'Credit funding does not match checkout.');
      }
      if (session.payment_status === 'no_payment_required' && (!(credit > 0) || session.amount_total !== 0 || session.status !== 'complete')) throw new HttpError(409, 'This booking has not been paid.');
      let details: Record<string, any> = {};
      try {
        details = typeof q.details === "string" ? JSON.parse(q.details) : q.details || {};
      } catch {
        details = {};
      }
      tx.set(
        jobRef,
        {
          id: jobId,
          customerId,
          quoteId: md.quoteId,
          state: q.state || details.state || "California",
          moveDate: q.moveDate || details.moveDate || "",
          pickupAddress: q.pickupAddress || q.pickupZip || details.pickupZip || "",
          dropoffAddress: q.dropoffAddress || q.dropoffZip || details.dropoffZip || "",
          moveSize: md.moveSize || q.moveSize || details.moveSize || "studio",
          specialItems: q.specialItems || details.specialItems || "",
          ...(q.isCustomQuote ? { serviceDescription: q.description, quotedPricing: q.pricing } : {}),
          price: payment.amountPaid + Number(md.creditApplied || 0),
          // Move credit the customer used; the platform funds it, so the mover is paid on the full price.
          creditApplied: Number(md.creditApplied || 0),
          giftApplied: Number(funding?.giftApplied || 0),
          creditLedgerKey: credit ? `checkout-${session.id}` : null,
          employeeIds: [],
          providerIds,
          createdAt: FieldValue.serverTimestamp(),
          ...(md.termsVersion && acceptance ? { termsAcceptance: acceptance } : {}),
          ...payment,
        },
        { merge: true }
      );
      tx.update(quoteRef, { status: "processed", paymentStatus: "paid", checkoutSessionId: session.id, paymentFailedAt: FieldValue.delete() });
      if (!secret.exists) tx.set(secretRef, { customerId, releaseCode: newReleaseCode(), failedAttempts: 0 });
    });
    await notifyPaidJob(jobId);
    await routeNewJob(jobId); // Closest available provider/agent, with a backup (never throws).
    await recordReferralForPaidQuote(md.quoteId, jobId);
    return { jobId };
  }

  throw new HttpError(400, "Payment is missing its booking details.");
}

/** A failed attempt never downgrades a paid booking or a newer Checkout attempt. */
export async function recordFailedCheckout(session: Stripe.Checkout.Session) {
  if (session.payment_status === 'paid' || session.payment_status === 'no_payment_required') return;
  if (session.metadata?.type === 'shop' || session.metadata?.type === 'giftcard') return; // Unpaid shop and gift card orders simply stay pending.
  const md = session.metadata || {};
  if (!isId(md.customerId)) throw new HttpError(400, 'Payment is missing its customer.');
  if (md.flow === 'mover_cart') { await releaseCheckoutCredit(session); return; }
  const booking = md.flow === 'booking' && isId(md.jobId);
  const quote = md.flow === 'quote' && isId(md.quoteId);
  if (!booking && !quote) throw new HttpError(400, 'Payment is missing its booking details.');
  const ref = adminDb().doc(booking ? `jobs/${md.jobId}` : `quotes/${md.quoteId}`);
  await adminDb().runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new HttpError(404, 'Booking or quote not found.');
    const data = snapshot.data()!;
    if (data.customerId !== md.customerId) throw new HttpError(403, 'This payment belongs to another account.');
    if (data.paymentStatus === 'paid' || data.status === 'processed' ||
        ['confirmed', 'in-progress', 'completed', 'cancelled', 'expired'].includes(data.status)) return;
    if (data.checkoutSessionId && data.checkoutSessionId !== session.id) return;
    if (data.paymentStatus === 'failed') return;
    tx.update(ref, {
      ...(booking ? { status: 'payment_failed' } : {}),
      checkoutSessionId: session.id,
      paymentStatus: 'failed',
      paymentFailedAt: FieldValue.serverTimestamp(),
    });
  });
  await releaseCheckoutCredit(session);
}

function codesMatch(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export type CompletionResult = {
  payoutStatus: "paid" | "needs_manual_payout";
  transferId: string | null;
};

/** Asks the customer to review their mover once the job is complete. Never throws. */
async function requestReview(jobId: string) {
  try {
    const db = adminDb();
    const job = (await db.doc(`jobs/${jobId}`).get()).data();
    if (!job?.customerId) return;
    const customer = (await db.doc(`users/${job.customerId}`).get()).data();
    if (!customer?.email) return;
    await enqueueEmail(`review-request:${jobId}`, {
      category: "review", referenceId: jobId, to: customer.email,
      subject: "How did your move go?",
      text: `Hi ${customer.name || "there"},\n\nThanks for moving with Wont Stop Moving. How did it go? Rating your mover takes 30 seconds and helps other families choose with confidence:\nhttps://wontstopmoving.com/dashboard/customer/moves/${jobId}\n\nIf anything wasn't right, reply to this email or call ${BUSINESS_CONTACT.phoneNumeric} and we'll make it right.\n\nWont Stop Moving`,
    });
  } catch (error) {
    console.error("Review request failed", jobId, error);
  }
}

/** What every release writes on the job: it is completed, and this provider gets the payout. */
const releasedJob = (completedBy: string, payeeUid?: string) => ({
  status: "completed",
  completedAt: FieldValue.serverTimestamp(),
  completedBy,
  payoutStatus: "processing",
  payeeProviderId: payeeUid || null,
  releaseConfirmedAt: FieldValue.serverTimestamp(),
  completionTextsPending: true,
});

/** What follows every release: the review request, the customer's move credit and the payout. */
async function payReleasedJob(jobId: string): Promise<CompletionResult> {
  await requestReview(jobId);
  // Marketplace reviews earn an original-method refund, not move-credit rewards.
  if (!(await adminDb().doc(`jobs/${jobId}`).get()).data()?.reviewRefundEligible) await grantMoveCredit(jobId);
  return payoutCompletedJob(jobId);
}

/**
 * Completes a job when the assigned provider (or an admin) enters the
 * customer's release code, then pays the provider 85% of what the customer
 * actually paid, to the Stripe account stored on the provider's own record.
 * Providers can do this from the move date on, admins at any time.
 */
export async function completeJobWithCode(params: {
  jobId: string;
  code: string;
  uid: string;
  isAdmin: boolean;
}): Promise<CompletionResult> {
  const { jobId, code, uid, isAdmin } = params;
  const db = adminDb();
  const jobRef = db.doc(`jobs/${jobId}`);
  const secretRef = db.doc(`jobSecrets/${jobId}`);

  const outcome = await db.runTransaction(async (tx) => {
    const [job, secret] = await Promise.all([tx.get(jobRef), tx.get(secretRef)]);
    if (!job.exists || !secret.exists) throw new HttpError(404, "Job not found.");
    const data = job.data()!;
    const providerIds: string[] = Array.isArray(data.providerIds) ? data.providerIds : [];
    if (!isAdmin && !providerIds.includes(uid)) throw new HttpError(403, "You are not assigned to this job.");
    if (data.paymentStatus !== "paid" || data.paymentHold) throw new HttpError(409, "This job isn't available for release. Contact support.");
    if (data.status === "completed" || data.status === "cancelled") {
      throw new HttpError(409, `This job is already ${data.status}.`);
    }
    if (!providerIds[0]) throw new HttpError(409, "Assign a mover first. There is nobody to pay yet.");
    // Before the code itself, so an early try uses up no attempt and doesn't say whether the code is right.
    if (!isAdmin && !moveDayBegun(data.moveDate)) {
      throw new HttpError(409, `The payment code works from the move date on: ${formatMoveDate(data.moveDate)}. If the move was done earlier, contact support to correct the date.`);
    }
    const s = secret.data()!;
    const attempts = Number(s.failedAttempts || 0);
    if (attempts >= MAX_CODE_ATTEMPTS) {
      throw new HttpError(423, "Too many incorrect codes. Contact support to release this job.");
    }
    if (!codesMatch(String(s.releaseCode), code)) {
      tx.update(secretRef, { failedAttempts: attempts + 1 });
      return { ok: false as const, remaining: MAX_CODE_ATTEMPTS - attempts - 1 };
    }
    const payeeUid = isAdmin ? providerIds[0] : uid;
    tx.update(jobRef, releasedJob(uid, payeeUid));
    return {
      ok: true as const,
      payeeUid,
      amountPaid: Number(data.amountPaid || 0) + Number(data.creditApplied || 0),
      paymentIntentId: data.paymentIntentId as string | null,
    };
  });

  if (!outcome.ok) {
    throw new HttpError(
      400,
      outcome.remaining > 0
        ? `That code doesn't match. ${outcome.remaining} attempt${outcome.remaining === 1 ? "" : "s"} left.`
        : "Too many incorrect codes. Contact support to release this job."
    );
  }

  return payReleasedJob(jobId);
}

/**
 * The customer releases payment to their crew from the app (#152), instead of
 * reading the release code to them. Same checks and payout as the code path;
 * only the job's own customer can do it, and not before the move date.
 */
export async function releaseJobByCustomer(params: { jobId: string; uid: string }): Promise<CompletionResult> {
  const { jobId, uid } = params;
  const db = adminDb();
  const jobRef = db.doc(`jobs/${jobId}`);
  await db.runTransaction(async (tx) => {
    const job = await tx.get(jobRef);
    if (!job.exists) throw new HttpError(404, "Job not found.");
    const data = job.data()!;
    if (data.customerId !== uid) throw new HttpError(403, "This move belongs to another account.");
    if (data.paymentStatus !== "paid" || data.paymentHold) throw new HttpError(409, "This move isn't available for release. Contact support.");
    if (data.status === "completed" || data.status === "cancelled") throw new HttpError(409, `This move is already ${data.status}.`);
    const providerIds: string[] = Array.isArray(data.providerIds) ? data.providerIds : [];
    if (!providerIds[0]) throw new HttpError(409, "No crew is assigned to this move yet.");
    const today = new Date().toISOString().slice(0, 10);
    if (typeof data.moveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.moveDate) && data.moveDate > today) {
      throw new HttpError(409, "You can release payment on or after your move date.");
    }
    tx.update(jobRef, { ...releasedJob(uid, providerIds[0]), releasedByCustomer: true });
  });
  return payReleasedJob(jobId);
}

/**
 * An admin releases the payment without the customer's code, for example after
 * five wrong ones. Same payout as the code path, on any date. It goes to the
 * first assigned provider, and only if that is the one the admin confirmed.
 * The caller checks the role.
 */
export async function releaseJobByAdmin(params: { jobId: string; providerId: string; uid: string }): Promise<CompletionResult> {
  const { jobId, providerId, uid } = params;
  const db = adminDb();
  const jobRef = db.doc(`jobs/${jobId}`);
  await db.runTransaction(async (tx) => {
    const data = (await tx.get(jobRef)).data();
    if (!data) throw new HttpError(404, "Job not found.");
    if (data.status === "completed" || data.status === "cancelled") throw new HttpError(409, `This job is already ${data.status}.`);
    if (data.paymentStatus !== "paid") throw new HttpError(409, "The customer hasn't paid for this job, so there is nothing to release.");
    if (data.paymentHold) throw new HttpError(409, "This payment is on hold because of a refund or a dispute. Check it in Stripe.");
    const payeeUid = Array.isArray(data.providerIds) ? data.providerIds[0] : undefined;
    if (!payeeUid) throw new HttpError(409, "Assign a mover first. There is nobody to pay yet.");
    if (payeeUid !== providerId) throw new HttpError(409, "Another mover is assigned now. Check who gets the payment and try again.");
    // An account fixed at checkout for this mover has to be the one they still use.
    const ownAccount = (await tx.get(db.doc(`providers/${payeeUid}`))).data()?.stripeAccountId;
    if (await payoutAccount(jobId, data, { id: payeeUid, accountId: ownAccount }, ref => tx.get(ref)) !== ownAccount) {
      throw new HttpError(409, "This booking's payout is set to a different Stripe account than the assigned mover's. Correct that before releasing it.");
    }
    tx.update(jobRef, { ...releasedJob(uid, payeeUid), releasedByAdmin: true });
  });
  return payReleasedJob(jobId);
}

/** Safe recovery for interrupted transfers. A stale ambiguous operation is held for manual reconciliation. */
export async function payoutCompletedJob(jobId: string): Promise<CompletionResult> {
  const db = adminDb(), jobRef = db.doc(`jobs/${jobId}`), data = (await jobRef.get()).data();
  if (!data || data.status !== 'completed' || data.paymentStatus !== 'paid' || data.paymentHold || !data.releaseConfirmedAt) throw new HttpError(409, 'This move needs payment review before payout.');
  const payeeUid = data.payeeProviderId;
  const provider = payeeUid ? await db.doc(`providers/${payeeUid}`).get() : null;
  const accountId = provider?.data()?.stripeAccountId as string | undefined;
  const destination = payeeUid ? await payoutAccount(jobId, data, { id: payeeUid, accountId }) : undefined;
  if (data.payoutTransferId) {
    // Extra hours accepted on this job are paid from their own charges (#153).
    if (Array.isArray(data.extraCharges) && data.extraCharges.length && destination) await payExtraCharges(jobId, destination);
    return { payoutStatus: 'paid', transferId: data.payoutTransferId };
  }
  let transferId: string | null = null;
  try {
    // Extra hours (#153) are charged and paid out separately from their own charges,
    // so the base payout comes only from the original booking payment.
    const extraCents = Array.isArray(data.extraCharges) ? data.extraCharges.reduce((sum: number, c: { cents?: number }) => sum + Number(c.cents || 0), 0) : 0;
    const cents = data.providerPayoutCents ?? Math.round((Math.round((Number(data.amountPaid || 0) + Number(data.creditApplied || 0)) * 100) - extraCents) * PROVIDER_SHARE);
    if (destination && accountId?.startsWith("acct_") && provider?.data()?.stripeOnboardingComplete && cents > 0) {
      const transfer = await moneyOperation(db, `payout-${jobId}`, {
          amount: cents,
          currency: "usd",
          destination,
          description: `85% payout for job ${jobId}`,
          metadata: { jobId, providerId: payeeUid },
        }, async (request, key) => {
          await verifyJobCredit(data);
          const pi = data.paymentIntentId ? await stripe.paymentIntents.retrieve(data.paymentIntentId, { expand: ['latest_charge'] }) : null;
          if (!pi && (!(data.creditApplied > 0) || data.amountPaid !== 0)) throw new Error('PAYMENT_REQUIRES_REVIEW');
          const charge = pi && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
          if (pi && (pi.status !== 'succeeded' || !charge || charge.disputed || pi.currency !== 'usd')) throw new Error('PAYMENT_REQUIRES_REVIEW');
          if (charge && charge.amount_refunded > 0) {
            const allocations = await db.collection('jobs').where('paymentIntentId', '==', data.paymentIntentId).get();
            const knownReviewRefunds = allocations.docs.reduce((sum, job) => sum + (job.data().reviewRefundStatus === 'refunded' && job.data().reviewRefundId ? Number(job.data().reviewRefundCents || 0) : 0) + (job.data().bookingRefundStatus === 'refunded' && job.data().bookingRefundId ? Number(job.data().bookingRefundCardCents || 0) : 0), 0);
            if (charge.amount_refunded !== knownReviewRefunds) throw new Error('PARTIAL_REFUND_REQUIRES_REVIEW');
          }
          const current = await stripe.v2.core.accounts.retrieve(String(request.destination), { include: ['configuration.recipient'] });
          if (current.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status !== 'active') throw new Error('RECIPIENT_NOT_READY');
          return stripe.transfers.create({ ...request, ...(!(data.creditApplied > 0) && charge ? { source_transaction: charge.id } : {}) } as unknown as Stripe.TransferCreateParams, { idempotencyKey: key });
        });
      transferId = transfer.id;
      if (Array.isArray(data.extraCharges) && data.extraCharges.length) await payExtraCharges(jobId, destination);
    }
  } catch {
    console.error(`Payout for job ${jobId} needs manual review.`);
  }

  const payoutStatus = transferId ? "paid" : "needs_manual_payout";
  await jobRef.update({ payoutStatus, payoutTransferId: transferId });
  try { await notifyCompletedJobTexts(jobId); } catch { console.error('Completion texts need attention', jobId); }
  return { payoutStatus, transferId };
}

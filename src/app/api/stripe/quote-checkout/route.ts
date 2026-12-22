import { isDeepStrictEqual } from "node:util";
import { NextResponse } from "next/server";
import { checkoutDiscountDecision, claimedDiscountTypes } from "@/lib/discount-verification";
import { getDiscountVerification } from "@/lib/server/discount-verification";
import { FieldValue } from 'firebase-admin/firestore';
import { stripe } from "@/lib/stripe";
import { calculateMoveTotal, isMoveTier } from "@/lib/pricing";
import { zipRoadMiles } from "@/lib/server/distance";
import { adminDb } from "@/lib/server/firebase-admin";
import { errorResponse, getRole, HttpError, isId, readJson, requireRole, requireStripe, siteOrigin } from "@/lib/server/auth";
import { requireCurrentTerms, bookingTermsAcceptance } from '@/lib/server/terms';
import { TERMS_VERSION } from '@/lib/terms';
import { customQuoteSchema } from '@/lib/custom-quotes';
import { BUSINESS_CONTACT } from '@/lib/business-contact';
import { creditBreakdown } from '@/lib/rewards';
import { applyCredit, getWallet, releaseCheckoutCredit } from '@/lib/server/rewards';

/**
 * Pays for a quote. The move size, add-ons and discounts are read from the
 * customer's own quote on the server, and the total is calculated here.
 */
/**
 * An admin-set price (#127), which already reflects any discount staff agreed to.
 * Honored only when it carries the record /api/admin/quotes writes: adjustedBy is a
 * current admin and the latest price adjustment by them set this exact total.
 * Anything else is ignored and the price is calculated.
 */
async function adminSetTotal(q: FirebaseFirestore.DocumentData): Promise<number | null> {
  if (q.isCustomQuote || typeof q.adjustedTotal !== 'number' || !(q.adjustedTotal > 0)) return null;
  if (!isId(q.adjustedBy) || !Array.isArray(q.adjustments)) return null;
  const last: { by?: unknown; to?: unknown } | undefined = [...q.adjustments].reverse().find((a: { type?: unknown } | null) => a?.type === 'price');
  if (!last || last.by !== q.adjustedBy || last.to !== q.adjustedTotal) return null;
  return (await getRole(q.adjustedBy)) === 'admin' ? q.adjustedTotal : null;
}

/** Everything on a quote that its price depends on. */
const PRICE_FIELDS = ['moveSize', 'details', 'tier', 'pickupZip', 'dropoffZip', 'pricing', 'adjustedTotal', 'adjustedBy', 'adjustments'];

export async function POST(req: Request) {
  try {
    const { user } = await requireRole(req, ["customer", "admin"]);
    const body = await readJson(req);
    requireCurrentTerms(body);
    const { quoteId } = body;
    if (!isId(quoteId)) throw new HttpError(400, "Choose a quote.");

    const quote = await adminDb().doc(`quotes/${quoteId}`).get();
    if (!quote.exists) throw new HttpError(404, "Quote not found.");
    const q = quote.data()!;
    if (q.customerId !== user.uid) throw new HttpError(403, "This quote belongs to another account.");
    if (q.status === "processed" || q.status === "expired") throw new HttpError(409, `This quote is ${q.status}.`);
    if (q.isCustomQuote && (!q.expiresAt || q.expiresAt.toMillis() <= Date.now())) throw new HttpError(409, 'This quote has expired.');
    if (q.isCustomQuote && q.pricing?.type !== 'fixed') throw new HttpError(409, 'Hourly estimates need a finalized fixed-price quote before payment.');
    if (q.isCustomQuote && !customQuoteSchema.safeParse({ name: q.name, email: q.email, description: q.description, pickupAddress: q.pickupAddress, dropoffAddress: q.dropoffAddress, moveDate: q.moveDate, expiresAt: q.expiresAt.toDate().toISOString(), pricing: q.pricing }).success) throw new HttpError(409, 'This quote needs review before payment.');

    let details: Record<string, any> = {};
    try {
      details = typeof q.details === "string" ? JSON.parse(q.details) : q.details || {};
    } catch {
      details = {};
    }
    const moveSize = String(q.moveSize || details.moveSize || "studio");
    const addOns = Object.entries(details.addOns || {})
      .filter(([, active]) => active)
      .map(([key]) => key);
    // Student, military and senior discounts apply only once staff have verified proof.
    // An admin-set price (#127) replaces the calculated one for standard quotes.
    const adjusted = await adminSetTotal(q);
    // Distance from the quote's ZIP codes, worked out here (never trusted from the browser).
    const miles = zipRoadMiles(q.pickupZip || details.pickupZip, q.dropoffZip || details.dropoffZip);
    // Without it the price has no mileage in it, however long the move is. Staff set the price first.
    if (miles === null && !q.isCustomQuote && adjusted === null) {
      throw new HttpError(409, `We don’t know the distance between your ZIP codes, so we need to confirm your price before you can book. Call ${BUSINESS_CONTACT.phoneDisplay} and we’ll set it with you.`, 'distance_unknown');
    }
    const discount = q.isCustomQuote || adjusted !== null
      ? { blocked: false as const, applyDiscount: false }
      : checkoutDiscountDecision({ claimed: claimedDiscountTypes(details), verification: await getDiscountVerification(user.uid), acceptFullPrice: body.acceptFullPrice === true });
    const total = q.isCustomQuote ? q.pricing.total : adjusted ?? calculateMoveTotal(moveSize, addOns, {
      isStudent: !discount.blocked && discount.applyDiscount,
      // Service tier the customer chose (#144); anything unknown prices as standard.
      tier: isMoveTier(q.tier) ? q.tier : isMoveTier(details.tier) ? details.tier : undefined,
      isExpress: !!details.addOns?.express,
      miles,
    });

    if (q.checkoutSessionId && q.paymentStatus === 'pending') {
      requireStripe();
      let existing = await stripe.checkout.sessions.retrieve(q.checkoutSessionId);
      if (existing.payment_status === 'paid' || existing.payment_status === 'no_payment_required') {
        if (existing.status !== 'open') throw new HttpError(409, 'This quote has already been paid. Open your moves dashboard.');
      }
      if (existing.status === 'open') {
        const heldCreditCents = Math.round(Number(existing.metadata?.creditApplied ?? 0) * 100);
        const samePrice = existing.amount_subtotal !== null &&
          existing.amount_subtotal + heldCreditCents === Math.round(total * 100);
        if (!discount.blocked && samePrice && existing.url) return NextResponse.json({ url: existing.url });
        try {
          existing = await stripe.checkout.sessions.expire(existing.id);
        } catch (error) {
          // It can complete or expire between retrieval and expiration. Only replace an expired session.
          existing = await stripe.checkout.sessions.retrieve(existing.id);
          if (existing.status === 'open') throw error;
        }
      }
      if (existing.status !== 'expired') throw new HttpError(409, 'Your payment is still processing. Please wait before retrying.');
      await releaseCheckoutCredit(existing);
    }
    if (discount.blocked) {
      throw new HttpError(409, 'Your quote includes a student, military or senior discount that we haven’t verified yet. Upload your proof to keep the 5% off, or continue at the full price.', 'discount_unverified');
    }

    const db = adminDb();
    const balance = body.useCredit === true ? await getWallet(user.uid) : { balance: 0, giftBalance: 0 };
    const funding = creditBreakdown(total, balance.balance, balance.giftBalance);
    const credit = funding.credit;
    const charge = Math.round((total - credit) * 100);

    const origin = siteOrigin(req);
    requireStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: user.email,
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: q.isCustomQuote ? 'Custom moving quote' : `${moveSize.toUpperCase()} Professional Move`,
              description: `${q.isCustomQuote ? q.description.slice(0, 440) : `Wont Stop Moving relocation with ${addOns.length} add-on${addOns.length === 1 ? "" : "s"}.`}${credit ? ` $${credit.toFixed(2)} move credit applied.` : ''}`,
            },
            unit_amount: charge,
          },
          quantity: 1,
        },
      ],
      metadata: { flow: "quote", quoteId, customerId: user.uid, moveSize, termsVersion: TERMS_VERSION, ...(credit ? { creditApplied: credit.toFixed(2) } : {}) },
      // Held credit comes back when an unpaid checkout expires, so don't hold it for a whole day.
      ...(credit ? { expires_at: Math.floor(Date.now() / 1000) + 60 * 60 } : {}),
      success_url: `${origin}/dashboard/customer/moves?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/dashboard/customer/quotes?cancelled=true`,
    });
    try {
    await db.runTransaction(async tx => {
      const current = (await tx.get(quote.ref)).data();
      if (!current || current.status === 'processed' || current.status === 'expired' || current.paymentStatus === 'paid' || (current.isCustomQuote && current.expiresAt.toMillis() <= Date.now())) throw new HttpError(409, 'This quote is no longer available.');
      if (current.paymentStatus === 'pending' && current.checkoutSessionId && current.checkoutSessionId !== q.checkoutSessionId) throw new HttpError(409, 'Another checkout already exists. Try again to open it.');
      // The total was worked out from the first read, so a change to the move since then needs a new price.
      if (PRICE_FIELDS.some(field => !isDeepStrictEqual(current[field], q[field]))) throw new HttpError(409, 'This quote just changed. Please try again.');
      if (credit) await applyCredit(tx, user.uid, -credit, 'checkout', `checkout-${session.id}`, { quoteId, sessionId: session.id, giftApplied: funding.gift });
      const acceptance = bookingTermsAcceptance(user.uid);
      tx.set(db.doc(`checkoutTerms/${session.id}`), { customerId: user.uid, quoteId, termsAcceptance: acceptance, totalCents: Math.round(total * 100), creditApplied: credit, giftApplied: funding.gift });
      tx.update(quote.ref, { checkoutSessionId: session.id, paymentStatus: 'pending', paymentFailedAt: FieldValue.delete(), bookingTermsAcceptance: acceptance });
    });
    } catch(error) { await stripe.checkout.sessions.expire(session.id).catch(() => {}); throw error; }
    return NextResponse.json({ url: session.url });
  } catch (error) {
    return errorResponse(error);
  }
}

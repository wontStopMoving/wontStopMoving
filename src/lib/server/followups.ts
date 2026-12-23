import { BUSINESS_CONTACT } from '@/lib/business-contact';
import { createHash, randomBytes } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { adminAuth, adminDb } from './firebase-admin';
import { enqueueEmail } from './notifications';
import { allowShared } from './rate-limit';
import { zipRoadMiles } from './distance';
import { moveSizeLabel } from '@/lib/pricing';
import { dueFollowUpStep, followUpEmail, FOLLOW_UP_MAX_AGE_HOURS, quoteEmailFacts } from '@/lib/quote-followups';

const ORIGIN = 'https://wontstopmoving.com';
const PHONE = BUSINESS_CONTACT.phoneNumeric;
const MAX_PER_RUN = 50;

/** Suppression list key: a hash, so the list never stores raw addresses as IDs. */
export const suppressionId = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

/**
 * Quote emails go to the sign-in address of the customer's account, never to
 * the address typed into the quote. Empty for leads without an account.
 */
export async function quoteRecipient(customerId: unknown): Promise<string> {
  if (typeof customerId !== 'string' || !customerId) return '';
  try {
    return (await adminAuth().getUser(customerId)).email?.trim().toLowerCase() || '';
  } catch (error) {
    if ((error as { code?: string }).code === 'auth/user-not-found') return '';
    throw error;
  }
}

/**
 * Sends the follow-up emails that are due. Run hourly by Cloud Scheduler.
 * Each step is keyed per quote, so a retry or overlap never sends twice.
 */
export async function runQuoteFollowUps(nowMs = Date.now()) {
  const db = adminDb();
  const since = Timestamp.fromMillis(nowMs - FOLLOW_UP_MAX_AGE_HOURS * 3600000);
  const snap = await db.collection('quotes').where('createdAt', '>=', since).limit(1000).get();
  let sent = 0, skipped = 0, failed = 0;
  for (const doc of snap.docs) {
    if (sent >= MAX_PER_RUN) break;
    const q = doc.data();
    // Website audit leads are saved as quotes too. They have no account and no move to book.
    if (q.isCustomQuote || !q.customerId) continue;
    // Without a known distance there is nothing to book until staff set a price.
    if (!q.adjustedTotal && zipRoadMiles(q.pickupZip, q.dropoffZip) === null) continue;
    const base = { createdAtMs: q.createdAt?.toMillis?.() ?? null, sentStep: Number(q.followUpStep || 0), hasEmail: true, booked: q.status === 'processed' || q.paymentStatus === 'paid', lost: q.leadStatus === 'lost', stopped: q.followUpsStopped === true, suppressed: false };
    if (dueFollowUpStep(base, nowMs) === null) continue;
    try {
      const email = await quoteRecipient(q.customerId);
      const suppressed = !!email && (await db.doc(`emailSuppressions/${suppressionId(email)}`).get()).exists;
      const step = dueFollowUpStep({ ...base, hasEmail: !!email, suppressed }, nowMs);
      // One reminder a day per customer, however many quotes they have open.
      if (step === null || !(await allowShared(`quote-reminder:${q.customerId}`, 1, 24 * 3600000))) { skipped++; continue; }
      // One unsubscribe token per quote, kept on the quote (server-only field).
      const token = await db.runTransaction(async tx => {
        const current = (await tx.get(doc.ref)).data() || {};
        if (Number(current.followUpStep || 0) >= step) return null; // Another run got here first.
        const t = typeof current.followUpToken === 'string' ? current.followUpToken : randomBytes(18).toString('hex');
        tx.update(doc.ref, { followUpToken: t, followUpStep: step, followUpSentAt: FieldValue.serverTimestamp() });
        return t;
      });
      if (!token) { skipped++; continue; }
      const params = `q=${encodeURIComponent(doc.id)}&t=${token}`;
      const message = followUpEmail(step, { ...quoteEmailFacts(q), moveLabel: moveSizeLabel(q.moveSize) || 'Your move' }, { bookUrl: `${ORIGIN}/dashboard/customer/quotes`, quoteUrl: `${ORIGIN}/quote`, unsubscribeUrl: `${ORIGIN}/unsubscribe?${params}`, phone: PHONE, postalAddress: process.env.BUSINESS_POSTAL_ADDRESS });
      await enqueueEmail(`followup:${doc.id}:${step}`, { category: 'follow-up', referenceId: doc.id, to: email, ...message, unsubscribeUrl: `${ORIGIN}/api/unsubscribe?${params}` });
      sent++;
    } catch (error) {
      failed++;
      console.error('Quote follow-up failed', doc.id, error);
    }
  }
  return { checked: snap.size, sent, skipped, failed };
}

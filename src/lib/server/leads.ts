import { BUSINESS_CONTACT } from '@/lib/business-contact';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { adminDb } from './firebase-admin';
import { enqueueEmail } from './notifications';
import { quoteRecipient } from './followups';
import { allowShared } from './rate-limit';
import { moveSizeLabel } from '@/lib/pricing';
import { quoteEmailFacts } from '@/lib/quote-followups';
import { queueInformationalText } from './move-sms';
import { zipRoadMiles } from './distance';

/**
 * Leads are customer quote requests (`quotes` that aren't admin-made custom
 * quotes). Lead-tracking fields live on the quote and are written only by the
 * server: leadStatus ('lost' when closed out), assignedTo, firstContactAt,
 * lastContactAt, lostReason, leadNotifiedAt.
 */
export const LEAD_FIELDS = ['leadStatus', 'assignedTo', 'assignedAt', 'firstContactAt', 'lastContactAt', 'lostReason', 'leadNotifiedAt'];

const ORIGIN = 'https://wontstopmoving.com';
const PHONE = BUSINESS_CONTACT.phoneNumeric;

/**
 * Speed to lead: thank the customer at once and alert the team. Each email is
 * keyed by quote, so repeated calls never send twice. `mayText` is false once
 * the visitor has used up the day's form texts. Never throws.
 */
export async function notifyNewLead(quoteId: string, mayText: boolean) {
  try {
    const ref = adminDb().doc(`quotes/${quoteId}`);
    const q = (await ref.get()).data();
    if (!q || q.isCustomQuote || q.leadNotifiedAt) return;
    // Anyone can sign up and save quotes. After the first few a day they only show in the lead inbox.
    if (!(await allowShared(`quote-emails:${q.customerId}`, 5, 24 * 3600_000))) return;
    const to = await quoteRecipient(q.customerId);
    const { name, route, moveDate, total } = quoteEmailFacts(q);
    const distanceKnown = zipRoadMiles(q.pickupZip, q.dropoffZip) !== null;
    if (to) {
      await enqueueEmail(`lead-ack:${quoteId}`, {
        category: 'lead', referenceId: quoteId, to,
        subject: 'Your Wont Stop Moving estimate',
        text: `Hi ${name},\n\nThanks for your request. Here's your instant estimate:\n\n${moveSizeLabel(q.moveSize) || 'Move'}, ${route}\nMove date: ${moveDate || 'not set'}\nEstimated total: $${total.toLocaleString()}\n\n${distanceKnown ? 'You can review it and book online any time:' : "We don't know the distance between your ZIP codes, so this has no mileage in it yet. We'll confirm your price with you, and then you can book. Review your request any time:"}\n${ORIGIN}/dashboard/customer/quotes\n\nA member of our team may call you shortly to confirm the details. Questions? Call ${PHONE} or reply to this email.\n\nWhen you book, your mover is paid only after you confirm the job is done.\n\nWont Stop Moving`,
      });
    }
    await enqueueEmail(`lead-alert:${quoteId}`, {
      category: 'lead', referenceId: quoteId, to: process.env.ADMIN_NOTIFICATION_EMAIL || 'jonathan@w3develops.org',
      subject: 'New lead: move quote request',
      text: `A customer requested a moving quote. Open the signed-in quote to review the details and prepare a reply.${distanceKnown ? '' : " We don't know the distance of this move, so the customer can't book until you set a price."}\n\n${ORIGIN}/dashboard/admin/quotes/${encodeURIComponent(quoteId)}\n\nWont Stop Moving`,
    });
    await ref.update({ leadNotifiedAt: FieldValue.serverTimestamp() });
    if (mayText && q.customerId) await queueInformationalText(`quote-ack:${quoteId}`, `user:${q.customerId}`, {kind:'quote',id:quoteId}, 'WontStopMoving: Your moving quote request has been received. Review it at https://wontstopmoving.com/dashboard/customer/quotes. Reply HELP for assistance or STOP to opt out.');
  } catch (error) {
    console.error('Lead notification failed', quoteId, error);
  }
}

/** Records a contact attempt on a lead (first contact time is kept). */
export async function markLeadContacted(db: Firestore, quoteId: string, uid: string) {
  const ref = db.doc(`quotes/${quoteId}`);
  await db.runTransaction(async tx => {
    const q = (await tx.get(ref)).data();
    if (!q || q.isCustomQuote) return;
    tx.update(ref, {
      ...(q.firstContactAt ? {} : { firstContactAt: FieldValue.serverTimestamp() }),
      lastContactAt: FieldValue.serverTimestamp(),
      ...(q.assignedTo ? {} : { assignedTo: uid, assignedAt: FieldValue.serverTimestamp() }),
      ...(q.leadStatus === 'lost' ? {} : { leadStatus: 'contacted' }),
    });
  });
}

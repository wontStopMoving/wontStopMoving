import type { DocumentData, DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';
import { adminDb } from './firebase-admin';

/**
 * The Stripe account a job pays. A cart booking fixes it at checkout for the
 * mover the customer booked. If another mover is paid for the job, it is that
 * mover's own account. Pass `read` to do the lookup inside a transaction.
 */
export async function payoutAccount(
  jobId: string, job: DocumentData, payee: { id: string; accountId?: string },
  read: (ref: DocumentReference) => Promise<DocumentSnapshot> = ref => ref.get(),
): Promise<string | undefined> {
  if (!job.payoutAccountId) return payee.accountId;
  const order = job.orderId ? (await read(adminDb().doc(`moverOrders/${job.orderId}`))).data() : undefined;
  const booked = order?.items?.find((item: { jobId: string; providerId: string }) => item.jobId === jobId);
  return booked && booked.providerId !== payee.id ? payee.accountId : job.payoutAccountId;
}

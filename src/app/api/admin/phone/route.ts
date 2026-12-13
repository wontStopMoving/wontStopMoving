import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/server/firebase-admin';
import { errorResponse, HttpError, isId, readJson, requireRole } from '@/lib/server/auth';
import { knownCaller } from '@/lib/server/phone';
import { normalizeSmsPhone } from '@/lib/sms-consent';

/** Phone inbox and call log (#159), plus the caller blocklist (#182). */
const digits = (phone: string) => phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const privateHeaders = { 'Cache-Control': 'private, no-store' };

export async function GET(req: Request) { try {
  await requireRole(req, ['admin']);
  const db = adminDb();
  const itemId = new URL(req.url).searchParams.get('itemId');
  if (itemId !== null) {
    if (!isId(itemId)) throw new HttpError(400, 'Choose a phone inbox entry.');
    const entry = (await db.collection('phoneInbox').doc(itemId).get()).data();
    if (!entry) throw new HttpError(404, 'Phone inbox entry not found.');
    const phone = normalizeSmsPhone(entry.phone);
    const match = phone ? await knownCaller(phone) : null;
    const capturedAccount = entry.knownName || entry.knownRole
      ? { name: entry.knownName || '', role: entry.knownRole || '' }
      : null;
    return NextResponse.json({ account: match ?? capturedAccount, callerName: entry.callerName || null }, { headers: privateHeaders });
  }

  const [inbox, blocked] = await Promise.all([db.collection('phoneInbox').orderBy('createdAt', 'desc').limit(100).get(), db.collection('phoneBlocklist').limit(500).get()]);
  const blockedSet = new Set(blocked.docs.map(d => d.id));
  return NextResponse.json({ items: inbox.docs.map(d => { const x = d.data(); return {
    id: d.id, kind: x.kind, phone: x.phone, body: x.body || '', mediaCount: x.mediaCount || 0, status: x.status,
    choice: x.choice || null, knownName: x.knownName || null, knownRole: x.knownRole || null, callerName: x.callerName || null,
    queueSeconds: x.queueSeconds ?? null, blocked: !!x.phone && blockedSet.has(digits(x.phone)),
    spamRestored: x.status === 'likely_spam' && Boolean(x.spamRestoredAt),
    createdAt: x.createdAt?.toDate?.().toISOString() || null, answeredAt: x.answeredAt?.toDate?.().toISOString() || null,
  }; }) }, { headers: privateHeaders });
} catch (error) { return errorResponse(error); } }

export async function POST(req: Request) { try {
  const { user } = await requireRole(req, ['admin']);
  const { action, phone, itemId } = await readJson(req);
  const db = adminDb();
  if (action === 'restore-spam') {
    if (!isId(itemId)) throw new HttpError(400, 'Choose a phone inbox entry.');
    const entryRef = db.collection('phoneInbox').doc(itemId);
    await db.runTransaction(async transaction => {
      const entry = (await transaction.get(entryRef)).data();
      if (!entry) throw new HttpError(404, 'Phone inbox entry not found.');
      if (entry.kind !== 'call' || entry.status !== 'likely_spam') {
        throw new HttpError(409, 'This call is no longer marked as likely spam.');
      }
      if (!entry.spamRestoredAt) {
        // Keep the original call outcome so webhook retries cannot undo an admin's decision.
        transaction.update(entryRef, { spamRestoredBy: user.uid, spamRestoredAt: FieldValue.serverTimestamp() });
      }
    });
    return NextResponse.json({ ok: true });
  }
  const normalized = normalizeSmsPhone(phone);
  if (!normalized) throw new HttpError(400, 'Choose a phone number.');
  const ref = db.doc(`phoneBlocklist/${digits(normalized)}`);
  if (action === 'block') await ref.set({ phone: normalized, blockedBy: user.uid, blockedAt: FieldValue.serverTimestamp() });
  else if (action === 'unblock') await ref.delete();
  else throw new HttpError(400, 'Choose an action.');
  return NextResponse.json({ ok: true });
} catch (error) { return errorResponse(error); } }

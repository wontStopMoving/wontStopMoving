import { FieldValue, type Firestore } from 'firebase-admin/firestore';

/**
 * Staff notes about a lead (call notes, playbook answers) are internal. They
 * live in `leadStaffNotes/{quoteId}`, which only the server can read or write
 * (firestore.rules denies every client). They used to be appended to the
 * customer's own quote as `leadNotes`, which the customer can read, so the
 * inbox still shows any legacy copy until `migrateLegacyLeadNotes` moves it.
 */
export const LEAD_STAFF_NOTES = 'leadStaffNotes';

export type StaffNote = { text: string; by: string; byName: string; at: number };

const clean = (raw: unknown): StaffNote | null => {
  const n = raw as Partial<Record<keyof StaffNote, unknown>> | null;
  if (!n || typeof n !== 'object' || typeof n.text !== 'string' || !n.text) return null;
  return { text: n.text, by: typeof n.by === 'string' ? n.by : '', byName: typeof n.byName === 'string' && n.byName ? n.byName : 'Staff', at: Number(n.at || 0) };
};
const key = (n: StaffNote) => `${n.at}\u0000${n.by}\u0000${n.text}`;

/** Union of note lists without duplicates, oldest first. */
export function mergeStaffNotes(...lists: unknown[]): StaffNote[] {
  const seen = new Map<string, StaffNote>();
  for (const list of lists) for (const raw of Array.isArray(list) ? list : []) {
    const n = clean(raw);
    if (n && !seen.has(key(n))) seen.set(key(n), n);
  }
  return [...seen.values()].sort((a, b) => a.at - b.at);
}

export async function addStaffNote(db: Firestore, quoteId: string, note: StaffNote) {
  await db.doc(`${LEAD_STAFF_NOTES}/${quoteId}`).set({ quoteId, notes: FieldValue.arrayUnion(note), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
}

/** Notes for many leads at once, keyed by quote ID. */
export async function readStaffNotes(db: Firestore, quoteIds: string[]): Promise<Record<string, StaffNote[]>> {
  const out: Record<string, StaffNote[]> = {};
  for (let i = 0; i < quoteIds.length; i += 300) {
    const refs = quoteIds.slice(i, i + 300).map(id => db.doc(`${LEAD_STAFF_NOTES}/${id}`));
    if (!refs.length) continue;
    for (const snap of await db.getAll(...refs)) if (snap.exists) out[snap.id] = mergeStaffNotes(snap.data()?.notes);
  }
  return out;
}

/**
 * Moves every legacy `quotes/{id}.leadNotes` array into `leadStaffNotes/{id}`
 * and deletes the field from the quote. Each quote is handled in its own
 * transaction: the field is removed only after every note is in the staff
 * document. Safe to run more than once.
 */
export async function migrateLegacyLeadNotes(db: Firestore, { dryRun = false } = {}) {
  const snap = await db.collection('quotes').where('leadNotes', '!=', null).get();
  const result = { quotes: 0, notes: 0, moved: 0, dryRun };
  for (const doc of snap.docs) {
    const legacy = mergeStaffNotes(doc.data().leadNotes);
    if (!Array.isArray(doc.data().leadNotes)) continue;
    result.quotes++; result.notes += legacy.length;
    if (dryRun) continue;
    await db.runTransaction(async tx => {
      const quoteRef = doc.ref, staffRef = db.doc(`${LEAD_STAFF_NOTES}/${doc.id}`);
      const [quote, staff] = await Promise.all([tx.get(quoteRef), tx.get(staffRef)]);
      const current = mergeStaffNotes(quote.data()?.leadNotes);
      const merged = mergeStaffNotes(staff.data()?.notes, current);
      const kept = new Set(merged.map(key));
      if (!current.every(n => kept.has(key(n)))) throw new Error(`Note copy check failed for quote ${doc.id}`);
      tx.set(staffRef, { quoteId: doc.id, notes: merged, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      tx.update(quoteRef, { leadNotes: FieldValue.delete() });
    });
    result.moved++;
  }
  return result;
}

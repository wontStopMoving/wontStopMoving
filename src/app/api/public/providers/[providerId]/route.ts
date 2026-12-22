import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/firebase-admin';
import { isId } from '@/lib/server/auth';
import { insuranceCertificate } from '@/lib/document-link';
import { insuranceStatus } from '@/lib/mover-profile';

/**
 * Public marketplace profile for one approved provider.
 *
 * Provider documents hold private details (email, phone, home address, exact
 * coordinates, Stripe and onboarding data), so browsers no longer read them
 * directly (see firestore.rules). This returns only the fields the public
 * profile page shows. Pending and suspended providers are not public.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ providerId: string }> }) {
  const { providerId } = await params;
  const notFound = () => NextResponse.json({ error: 'Provider not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  if (!isId(providerId)) return notFound();
  try {
    const db = adminDb();
    const [snap, compliance] = await Promise.all([db.doc(`providers/${providerId}`).get(), db.doc(`providerCompliance/${providerId}`).get()]);
    const p = snap.data();
    if (!p || p.status !== 'approved') return notFound();
    return NextResponse.json({
      id: providerId,
      businessName: String(p.businessName || 'Moving provider').slice(0, 160),
      bio: String(p.bio || '').slice(0, 2000),
      services: Array.isArray(p.services) ? p.services.filter((s: unknown) => typeof s === 'string').slice(0, 20) : [],
      status: 'approved',
      hourlyRate: typeof p.hourlyRate === 'number' ? p.hourlyRate : null,
      minimumHours: typeof p.minimumHours === 'number' ? p.minimumHours : null,
      hasServiceArea: Boolean(p.location) || (Array.isArray(p.serviceAreaCities) && p.serviceAreaCities.length > 0),
      // Badges come from what staff recorded: a current insurance check and a clear screening. Approval alone earns neither.
      insuranceVerified: insuranceStatus(compliance.data(), insuranceCertificate(p, providerId)) === 'checked',
      backgroundClear: compliance.data()?.backgroundStatus === 'clear',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Mover lookup failed', error);
    return NextResponse.json({ error: 'Provider lookup is temporarily unavailable.' }, { status: 503 });
  }
}

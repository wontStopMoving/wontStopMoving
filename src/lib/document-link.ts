import { firebaseConfig } from '@/firebase/config';

/**
 * Providers and applicants save the links to their own documents, so a saved
 * link can be any text. Returns it only when it opens a file in that person's
 * own folder in our storage. firestore.rules checks new links the same way.
 */
export function uploadedDocumentUrl(link: unknown, ownerId: string): string | null {
  if (typeof link !== 'string') return null;
  const match = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([a-z0-9.-]+)\/o\/(?:verifications|providers|applicants)%2F([A-Za-z0-9_-]+)%2F[-A-Za-z0-9._~!*()%?=&]+$/.exec(link);
  return match && match[1] === firebaseConfig.storageBucket && match[2] === ownerId ? link : null;
}

/** A mover's insurance certificate, when it is a file they uploaded. */
export const insuranceCertificate = (provider: { onboarding?: { insuranceUrl?: unknown }; insuranceDocs?: unknown }, uid: string) =>
  uploadedDocumentUrl(provider.onboarding?.insuranceUrl || provider.insuranceDocs, uid);

/** The type of an ID or insurance document we accept, or null. storage.rules (isDocument) decides the same way. */
export function documentType(file: { name: string; type: string; size: number }): string | null {
  // Some browsers don't recognize iPhone photos and leave their type empty.
  const type = file.type || (/\.hei[cf]$/i.test(file.name) ? 'image/heic' : '');
  return file.size < 10 * 1024 * 1024 && /^(image\/(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff)|application\/pdf)$/.test(type) ? type : null;
}

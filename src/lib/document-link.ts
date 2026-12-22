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

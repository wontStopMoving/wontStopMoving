import { ensureAppCheck, initializeFirebase } from "@/firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";

// Keep in step with isDocument() in storage.rules.
const DOCUMENT_TYPES = /^(image\/(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff)|application\/pdf)$/;
const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Uploads an ID or COI verification file to `verifications/{uid}/...` and
 * returns its link. Throws if it wasn't stored, so nobody is told a document
 * is on file when staff can't open it.
 */
export async function uploadVerificationDocument(
  uid: string,
  docKey: string,
  file: File
): Promise<string> {
  if (!DOCUMENT_TYPES.test(file.type) || file.size >= MAX_BYTES) {
    throw new Error("Choose a photo (JPG, PNG, WebP or HEIC) or a PDF under 10 MB.");
  }
  const { firebaseApp, storage } = initializeFirebase();
  ensureAppCheck(firebaseApp);
  // Give up on a dead connection after 30 seconds of retries. A slow upload still finishes.
  storage.maxUploadRetryTime = 30_000;
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storageRef = ref(storage, `verifications/${uid}/${docKey}_${Date.now()}_${safeName}`);
  const snapshot = await uploadBytes(storageRef, file, { contentType: file.type });
  return getDownloadURL(snapshot.ref);
}

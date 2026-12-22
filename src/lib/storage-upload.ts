import { ensureAppCheck, initializeFirebase } from "@/firebase";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { documentType } from "@/lib/document-link";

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
  const contentType = documentType(file);
  if (!contentType) throw new Error("Choose a photo (JPG, PNG, WebP or HEIC) or a PDF under 10 MB.");
  const { firebaseApp, storage } = initializeFirebase();
  ensureAppCheck(firebaseApp);
  // Give up on a dead connection after 30 seconds of retries. A slow upload still finishes.
  storage.maxUploadRetryTime = 30_000;
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storageRef = ref(storage, `verifications/${uid}/${docKey}_${Date.now()}_${safeName}`);
  const snapshot = await uploadBytes(storageRef, file, { contentType });
  return getDownloadURL(snapshot.ref);
}

import { ensureAppCheck } from "@/firebase/app-check";
import { ref, uploadBytes, getDownloadURL, type FirebaseStorage } from "firebase/storage";
import { documentType } from "@/lib/document-link";

/**
 * Uploads an ID or COI verification file to `verifications/{uid}/...` and
 * returns the link and exact object path from the same completed upload.
 */
export async function uploadVerificationDocument(
  storage: FirebaseStorage,
  uid: string,
  docKey: string,
  file: File
): Promise<{ downloadURL: string; storagePath: string }> {
  const contentType = documentType(file);
  if (!contentType) throw new Error("Choose a photo (JPG, PNG, WebP or HEIC) or a PDF under 10 MB.");
  ensureAppCheck(storage.app);
  // Give up on a dead connection after 30 seconds of retries. A slow upload still finishes.
  storage.maxUploadRetryTime = 30_000;
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storageRef = ref(storage, `verifications/${uid}/${docKey}_${Date.now()}_${safeName}`);
  const snapshot = await uploadBytes(storageRef, file, { contentType });
  return { downloadURL: await getDownloadURL(snapshot.ref), storagePath: snapshot.ref.fullPath };
}

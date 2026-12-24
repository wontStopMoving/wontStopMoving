// Cloud Storage rules: who can read and write uploaded documents and photos.
// Run with the Firestore emulator too (admins are looked up there):
//   firebase emulators:exec --only firestore,storage --project demo-wsm "node --import ./tests/register-paths.mjs --test tests/storage-rules.test.mjs"
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { deleteObject, getBytes, listAll, ref, uploadBytes } from 'firebase/storage';
import { documentType } from '../src/lib/document-link.ts';
import { uploadVerificationDocument } from '../src/lib/storage-upload.ts';

const emulator = (name, fallback) => { const [host, port] = (process.env[name] || fallback).split(':'); return { host, port: Number(port) }; };
let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-wsm',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), ...emulator('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8180') },
    storage: { rules: readFileSync('storage.rules', 'utf8'), ...emulator('FIREBASE_STORAGE_EMULATOR_HOST', '127.0.0.1:9299') },
  });
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'users/boss'), { role: 'admin' });
    await setDoc(doc(ctx.firestore(), 'users/other'), { role: 'provider' });
    for (const path of [...DOCUMENT_FOLDERS.map(f => `${f}/owner/on-file.jpg`), 'claims/owner/job1/on-file.jpg', 'registry/private.json']) await uploadBytes(ref(ctx.storage(), path), bytes(8), { contentType: 'image/jpeg' });
  });
});
after(async () => { await env?.clearStorage(); await env?.cleanup(); });

const DOCUMENT_FOLDERS = ['verifications', 'providers', 'applicants'];
const ACCEPTED = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif', 'image/bmp', 'image/tiff', 'application/pdf'];
const REFUSED = ['image/svg+xml', 'image/svg+xml; charset=utf-8', 'IMAGE/SVG+XML', 'text/html', 'application/xhtml+xml', 'text/javascript', 'application/zip', 'application/octet-stream', 'image/'];
const MB = 1024 * 1024;
const bytes = size => new Uint8Array(size);
const as = uid => env.authenticatedContext(uid).storage();
const put = (storage, path, contentType = 'image/jpeg', size = 8) => uploadBytes(ref(storage, path), bytes(size), { contentType });

for (const folder of DOCUMENT_FOLDERS) {
  test(`${folder}: only the owner and admins can read or add documents`, async () => {
    const path = `${folder}/owner/on-file.jpg`;
    for (const uid of ['owner', 'boss']) {
      await assertSucceeds(getBytes(ref(as(uid), path)));
      await assertSucceeds(put(as(uid), `${folder}/owner/from-${uid}.jpg`));
    }
    for (const storage of [as('other'), env.unauthenticatedContext().storage()]) {
      await assertFails(getBytes(ref(storage, path)));
      await assertFails(listAll(ref(storage, `${folder}/owner`)));
      await assertFails(put(storage, `${folder}/owner/planted.jpg`));
    }
  });

  test(`${folder}: photos and PDFs under 10 MB only, never a file that can carry scripts`, async () => {
    for (const [i, type] of ACCEPTED.entries()) await assertSucceeds(put(as('owner'), `${folder}/owner/ok-${i}`, type));
    for (const type of REFUSED) await assertFails(put(as('owner'), `${folder}/owner/bad`, type));
    await assertFails(put(as('owner'), `${folder}/owner/big.jpg`, 'image/jpeg', 10 * MB));
  });

  test(`${folder}: a document on file cannot be replaced or deleted, so what staff checked is what stays`, async () => {
    for (const storage of [as('owner'), as('other'), as('boss'), env.unauthenticatedContext().storage()]) {
      await assertFails(put(storage, `${folder}/owner/on-file.jpg`));
      await assertFails(deleteObject(ref(storage, `${folder}/owner/on-file.jpg`)));
    }
  });
}

test('verification link and saved path identify the same stored file after filename cleanup', async () => {
  // The rules test environment returns a compat wrapper. Use the same modular SDK as the site.
  const storage = ref(as('owner')).storage;
  const file = new File([bytes(8)], 'policy (new).pdf', { type: 'application/pdf' });
  const { downloadURL, storagePath } = await uploadVerificationDocument(storage, 'owner', 'insurance', file);
  assert.match(storagePath, /^verifications\/owner\/insurance_\d+_policy__new_\.pdf$/);
  assert.equal(decodeURIComponent(new URL(downloadURL).pathname.split('/o/')[1]), storagePath);
  assert.deepEqual(new Uint8Array(await getBytes(ref(storage, storagePath))), bytes(8));
});

test('the upload pages accept exactly what the rules accept, and recognize iPhone photos without a type', () => {
  for (const type of ACCEPTED) assert.equal(documentType({ name: 'id', type, size: 8 }), type);
  for (const type of REFUSED) assert.equal(documentType({ name: 'id', type, size: 8 }), null, type);
  assert.equal(documentType({ name: 'id.jpg', type: 'image/jpeg', size: 10 * MB }), null);
  assert.equal(documentType({ name: 'IMG_0001.HEIC', type: '', size: 8 }), 'image/heic');
  assert.equal(documentType({ name: 'page.html', type: '', size: 8 }), null);
});

test('claim photos: the customer adds them, admins can see them, nobody can change them', async () => {
  const path = 'claims/owner/job1/on-file.jpg';
  for (const uid of ['owner', 'boss']) await assertSucceeds(getBytes(ref(as(uid), path)));
  for (const storage of [as('other'), env.unauthenticatedContext().storage()]) {
    await assertFails(getBytes(ref(storage, path)));
    await assertFails(put(storage, 'claims/owner/job1/planted.jpg'));
  }
  await assertSucceeds(put(as('owner'), 'claims/owner/job1/new.png', 'image/png'));
  for (const type of ['image/svg+xml', 'text/html', 'application/pdf']) await assertFails(put(as('owner'), 'claims/owner/job1/bad', type));
  await assertFails(put(as('owner'), 'claims/owner/job1/big.jpg', 'image/jpeg', 10 * MB));
  for (const uid of ['owner', 'other', 'boss']) {
    await assertFails(put(as(uid), path));
    await assertFails(deleteObject(ref(as(uid), path)));
  }
});

test('every other path in the bucket is closed, including the mover registry', async () => {
  for (const uid of ['owner', 'boss']) {
    await assertFails(getBytes(ref(as(uid), 'registry/private.json')));
    for (const path of ['registry/planted.json', 'planted.jpg', 'claims/owner/planted.jpg', 'claims/owner/job1/deeper/planted.jpg']) await assertFails(put(as(uid), path));
  }
});

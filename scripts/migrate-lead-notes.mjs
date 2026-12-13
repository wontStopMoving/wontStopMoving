// One-off: move legacy staff notes from quotes/{id}.leadNotes (readable by the
// customer) to the server-only leadStaffNotes/{id}, then delete the field.
//   Dry run:  node --import ./tests/register-paths.mjs scripts/migrate-lead-notes.mjs --project <id>
//   Apply:    node --import ./tests/register-paths.mjs scripts/migrate-lead-notes.mjs --project <id> --apply
// Uses Application Default Credentials. Prints counts only, never note text.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { migrateLegacyLeadNotes } from '../src/lib/server/lead-staff-notes.ts';

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const projectId = arg('--project') || process.env.GCLOUD_PROJECT;
if (!projectId) throw new Error('Pass --project <firebase project id>.');
const apply = process.argv.includes('--apply');
initializeApp({ projectId });
const before = await migrateLegacyLeadNotes(getFirestore(), { dryRun: true });
console.log(JSON.stringify({ projectId, before }));
if (apply) {
  console.log(JSON.stringify({ applied: await migrateLegacyLeadNotes(getFirestore()) }));
  console.log(JSON.stringify({ after: await migrateLegacyLeadNotes(getFirestore(), { dryRun: true }) }));
}

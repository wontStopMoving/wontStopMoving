import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Stops unless every emulator is on this machine, so tests can never touch live data. */
export function requireEmulators(...names) {
  if (!names.every(name => /^127\.0\.0\.1:\d+$/.test(process.env[name] || ''))) {
    throw new Error('Run this through firebase emulators:exec --only auth,firestore,storage --project demo-wsm.');
  }
}

/** Starts the built site on 127.0.0.1 with made-up settings and waits until it answers. */
export async function startServer(port, env = {}) {
  const base = `http://127.0.0.1:${port}`;
  // An older copy that still runs there would be tested instead.
  if (await fetch(base).then(() => true, () => false)) throw new Error(`Port ${port} is taken. Stop the server that uses it.`);
  // Registry files go to a temp folder instead of Cloud Storage during tests.
  const registryDir = mkdtempSync(join(tmpdir(), 'wsm-registry-'));
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
    env: { ...process.env, GCLOUD_PROJECT: 'demo-wsm', STORAGE_BUCKET: 'demo-wsm.appspot.com', NEXT_PUBLIC_MARKETPLACE_CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_placeholder_key_required', STRIPE_WEBHOOK_SECRET: 'whsec_integration_test', STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_connect_integration_test',
      // Never send real email from tests, even when .env.local holds Zoho credentials:
      // a placeholder password marks mail as not configured, and the host is unroutable.
      EMAIL_DELIVERY_PROVIDER: 'zoho', ZOHO_SMTP_USER: 'test@example.com', ZOHO_SMTP_PASS: 'test-placeholder', ZOHO_SMTP_HOST: '127.0.0.1', ZOHO_SMTP_PORT: '9', ADMIN_NOTIFICATION_EMAIL: 'admin-alerts@example.com', TWILIO_ACCOUNT_SID: 'AC' + '1'.repeat(32), TWILIO_AUTH_TOKEN: 'wsm-test-webhook-token', TWILIO_FROM_NUMBER: '+18887416683', TWILIO_TOLL_FREE_VERIFIED: 'false', TWILIO_VOICE_ENABLED: 'false', TWILIO_VOICEMAIL_ENABLED: 'false',
      CRON_SERVICE_ACCOUNT: 'scheduler@example.iam.gserviceaccount.com', GEMINI_API_KEY: '', TYPESAFE_API_KEY: '', REGISTRY_LOCAL_DIR: registryDir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-400_000); });
  // SIGTERM can leave a server running that waits for a stopped emulator.
  const running = { base, registryDir, logs: () => logs, stop: () => server.kill('SIGKILL') };
  process.on('exit', running.stop); // Also when the tests crash.
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt++) {
    try { if ((await fetch(`${base}/api/admin/support`)).status === 401) return running; } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  running.stop();
  throw new Error(`Local test server did not start. ${logs}`);
}

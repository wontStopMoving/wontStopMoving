import { spawn } from 'node:child_process';
import { requireEmulators, startServer } from './local-server.mjs';

requireEmulators('FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST');
const site = await startServer(9014);
try {
  const tests = spawn(process.execPath, ['--import', './tests/register-paths.mjs', '--test', '--test-concurrency=1', 'tests/rules.test.mjs', 'tests/storage-rules.test.mjs', 'tests/rate-limit.test.mjs', 'tests/discount-verification.test.mjs', 'tests/ses-infrastructure.test.mjs', 'tests/support-integration.test.mjs', 'tests/marketplace-payments.test.mjs', 'tests/sms-integration.test.mjs', 'tests/phone-ivr.test.mjs', 'tests/admin-providers.test.mjs'], {
    env: { ...process.env, GCLOUD_PROJECT: 'demo-wsm', SUPPORT_TEST_BASE_URL: site.base, REGISTRY_LOCAL_DIR: site.registryDir, EMAIL_DELIVERY_PROVIDER: 'zoho', ZOHO_SMTP_USER: 'test@example.com', ZOHO_SMTP_PASS: 'test-placeholder', ZOHO_SMTP_HOST: '127.0.0.1', ZOHO_SMTP_PORT: '9' }, stdio: 'inherit',
  });
  process.exitCode = await new Promise(resolve => tests.on('exit', code => resolve(code ?? 1)));
  if (process.exitCode) console.error(site.logs().slice(-12_000));
} finally { site.stop(); }

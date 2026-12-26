import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { firebaseConfig } from '../../src/firebase/config';
import { formatMoveDate } from '../../src/lib/move-details';

async function signInPortal(page: Page, role: 'admin' | 'employee' | 'customer' | 'provider', seed?: (db: Firestore, uid: string) => Promise<unknown>) {
  const projectId = 'demo-wsm';
  for (const host of [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_AUTH_EMULATOR_HOST]) {
    if (!host || !/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Staff smoke tests require loopback Firebase emulators.');
  }
  const id = randomUUID();
  const email = `sidebar-${id}@example.test`;
  const password = `fixture-${id}`;
  const app = initializeApp({ projectId }, id);
  // The browser's Firebase config still names the site project in an emulator build.
  const browserApp = initializeApp({ projectId: firebaseConfig.projectId }, `${id}-browser`);
  const databases = [getFirestore(app), getFirestore(browserApp)];
  try {
    const { uid } = await getAuth(app).createUser({ email, password, emailVerified: true });
    await Promise.all(databases.map(async db => {
      await db.doc(`users/${uid}`).set({ role, email, name: 'Portal fixture' });
      await seed?.(db, uid);
    }));
  } finally {
    await Promise.all(databases.map(db => db.terminate()));
    await Promise.all([deleteApp(app), deleteApp(browserApp)]);
  }

  await page.route('https://identitytoolkit.googleapis.com/**', route => route.abort());
  await page.route('https://firestore.googleapis.com/**', route => route.abort());
  await page.goto('/login');
  const portal = { admin: 'Admin', employee: 'Employee', customer: 'Customer', provider: 'Provider' }[role];
  await page.getByRole('button', { name: `${portal} Sign In`, exact: true }).click();
  await page.getByLabel('Email Address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: `Sign In as ${portal}` }).click();
  // A cold emulator can take longer than the default assertion timeout to
  // finish the admin invitation check and read the seeded staff profile.
  await expect(page).toHaveURL(new RegExp(`/dashboard/${role}$`), { timeout: 15_000 });
}

test('admin dashboard keeps sidebar scroll and highlights the current page @mobile', async ({ page, isMobile }) => {
  await signInPortal(page, 'admin');
  const openMenu = page.getByRole('button', { name: 'Open admin dashboard menu' });
  const nav = page.getByRole('navigation', { name: 'Admin dashboard' });
  if (isMobile) await openMenu.click();
  const phone = nav.getByRole('link', { name: 'Phone inbox' });
  await nav.evaluate(element => {
    const link = element.querySelector('a[href="/dashboard/admin/phone"]')!;
    element.scrollTop += link.getBoundingClientRect().top - element.getBoundingClientRect().top - 45;
  });
  await phone.scrollIntoViewIfNeeded();
  const scrollTop = await nav.evaluate(element => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  const sidebar = await nav.elementHandle();

  async function expectSidebar(name: string, expectedScroll: number) {
    if (isMobile) await openMenu.click();
    const active = nav.getByRole('link', { name, exact: true });
    await expect(active).toHaveAttribute('aria-current', 'page');
    await expect(active).toHaveClass(/bg-accent/);
    await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1);
    await expect.poll(() => nav.evaluate((node, original) => node === original, sidebar)).toBe(true);
    await expect.poll(() => nav.evaluate(node => node.scrollTop)).toBe(expectedScroll);
  }

  if (isMobile) await phone.tap();
  else await phone.click();
  await expect(page.getByRole('heading', { name: 'Business phone' })).toBeVisible();
  await expectSidebar('Phone inbox', scrollTop);
  const serviceDesk = nav.getByRole('link', { name: 'Service Desk' });
  // The next item may need its own scroll on smaller viewports. Measure
  // the position after Playwright has brought that link into view.
  await serviceDesk.scrollIntoViewIfNeeded();
  const serviceScrollTop = await nav.evaluate(element => element.scrollTop);
  expect(serviceScrollTop).toBeGreaterThan(0);
  if (isMobile) await serviceDesk.tap();
  else await serviceDesk.click();
  await expect(page.getByRole('heading', { name: 'Service desk' })).toBeVisible();
  await expectSidebar('Service Desk', serviceScrollTop);

  if (isMobile) await page.getByRole('button', { name: 'Close dashboard menu' }).click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Business phone' })).toBeVisible();
  await expectSidebar('Phone inbox', serviceScrollTop);
  if (isMobile) await page.getByRole('button', { name: 'Close dashboard menu' }).click();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Service desk' })).toBeVisible();
  await expectSidebar('Service Desk', serviceScrollTop);

  await page.goto('/dashboard/admin/quotes/new');
  await expect(page.getByRole('heading', { name: 'Create custom quote' })).toBeVisible();
  if (isMobile) await openMenu.click();
  await expect(nav.getByRole('link', { name: 'Quotes', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current', 'page');

  await page.goto('/dashboard/admin/applications/sidebar-fixture');
  if (isMobile) await openMenu.click();
  await expect(nav.getByRole('link', { name: 'Applications', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('admin can inspect caller information and restore a spam call @mobile', async ({ page, isMobile }) => {
  const callId = `fixture-spam-${randomUUID()}`;
  const contactId = `fixture-contact-${randomUUID()}`;
  const line = isMobile ? '0189' : '0187';
  const phone = `+1415555${line}`;
  await signInPortal(page, 'admin', db => Promise.all([
    db.doc(`phoneInbox/${callId}`).set({ kind: 'call', phone, status: 'likely_spam', createdAt: new Date() }),
    db.doc(`users/${contactId}`).set({ role: 'customer', name: 'Fixture Caller', phone }),
  ]));
  await page.goto('/dashboard/admin/phone');
  const number = page.getByRole('button', { name: `(415) 555-${line}`, exact: true });
  await page.getByRole('button', { name: /Spam & blocked \([1-9]/ }).click();
  await number.click();
  const dialog = page.getByRole('dialog', { name: 'Caller information' });
  await expect(dialog.getByText('Fixture Caller · customer')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(number).toBeFocused();

  const row = page.getByRole('article').filter({ has: number });
  await row.getByRole('button', { name: 'Remove from spam' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: /^Call back \(/ }).click();
  await expect(row.getByText('Restored: call back')).toBeVisible();
  await page.reload();
  await expect(row.getByText('Restored: call back')).toBeVisible();
});

test('admin can confirm a state filing without leaving mover outreach @mobile', async ({ page, isMobile }) => {
  await signInPortal(page, 'admin');
  await page.route('**/api/admin/site-audit/prospects?*', route => route.fulfill({ json: {
    page: 1, pages: 1, total: 1, formationLookupAvailable: true, stateRegistryUrl: 'https://file.dos.pa.gov/search/business',
    rows: [{ dot: '8765501', name: 'Fixture Moving', city: 'Pittsburgh', fmcsaAdded: '2026-11-01', formed: null, formationSource: null, website: null, audit: null }],
  } }));
  await page.route('**/api/admin/registry/8765501?state=PA', async route => {
    expect(route.request().postDataJSON()).toEqual({ action: 'formation' });
    await route.fulfill({ json: { formed: '2026-10-01', formationSource: 'Pennsylvania Department of State' } });
  });
  await page.goto('/dashboard/admin/site-audit');
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('PA');
  const check = page.getByRole('button', { name: 'Check state filing for Fixture Moving' });
  if (isMobile) {
    // The table scrolls horizontally on mobile and the dashboard header is sticky.
    await check.evaluate(button => button.scrollIntoView({ block: 'center', inline: 'center' }));
    await check.tap();
  } else {
    await check.click();
  }
  const row = page.getByRole('row').filter({ hasText: 'Fixture Moving' });
  await expect(row.getByText('2026-10-01')).toBeVisible();
  await expect(row.getByText('2026-11-01')).toBeVisible();
  await expect(row.getByText('Pennsylvania Department of State')).toBeVisible();
});

test('admin opens a provider document only from that provider\'s own uploads', async ({ page }) => {
  const good = `fixture-docs-${randomUUID()}`, bad = `fixture-docs-${randomUUID()}`;
  const file = (owner: string) => `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/verifications%2F${owner}%2Fcoi_1_scan.pdf?alt=media&token=fixture`;
  await signInPortal(page, 'admin', db => Promise.all([
    db.doc(`providers/${good}`).set({ status: 'pending', businessName: 'Readable documents', onboarding: { insuranceUrl: file(good), idFrontUrl: file(good) } }),
    db.doc(`providers/${bad}`).set({ status: 'pending', businessName: 'Unsafe documents', onboarding: { insuranceUploaded: true, insuranceUrl: 'javascript:void(0)', idFrontUrl: file(good) } }),
  ]));
  await page.goto('/dashboard/admin/providers');
  for (const name of ['View COI', /^View ID/]) await expect(page.locator(`#provider-${good}`).getByRole('link', { name })).toHaveAttribute('href', file(good));
  const unsafe = page.locator(`#provider-${bad}`);
  for (const name of ['COI', 'ID']) await expect(unsafe.getByText(`${name} link can't be opened. Ask for a new upload.`, { exact: true })).toBeVisible();
  await expect(unsafe.getByRole('link')).toHaveCount(0);
  await expect(unsafe.getByRole('button', { name: /^View/ })).toHaveCount(0);
});

test('staff check an insurance certificate and the public badge follows', async ({ page }) => {
  const uid = `fixture-insured-${randomUUID()}`;
  const certificate = `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/verifications%2F${uid}%2Finsurance_1_coi.pdf?alt=media&token=fixture`;
  await signInPortal(page, 'admin', db => Promise.all([
    db.doc(`providers/${uid}`).set({ status: 'approved', name: 'Fixture Insured', businessName: 'Fixture Insured Movers', onboarding: { insuranceUploaded: true, insuranceUrl: certificate } }),
    db.doc(`providerCompliance/${uid}`).set({ insuranceCarrier: 'Acme Mutual', policyNumber: 'POL-7', insuranceExpires: '2030-01-31' }),
  ]));
  const expectBadge = async (shown: boolean) => {
    await page.goto(`/marketplace/${uid}`);
    await expect(page.getByRole('heading', { name: 'Fixture Insured Movers', exact: true })).toBeVisible();
    await expect(page.getByText('Verified Insured')).toHaveCount(shown ? 1 : 0);
  };
  const row = page.locator(`#mover-${uid}`);
  await expectBadge(false);
  await page.goto('/dashboard/admin/providers');
  await page.locator(`#provider-${uid}`).getByRole('link', { name: 'Record the insurance check' }).click();
  await expect(row.getByText('Acme Mutual · policy POL-7 · expires 2030-01-31')).toBeVisible();
  await expect(row.getByRole('link', { name: 'View certificate' })).toHaveAttribute('href', certificate);
  await row.getByRole('button', { name: 'Mark insurance as checked for Fixture Insured' }).click();
  await expect(row.getByText(/^Checked by our team on /)).toBeVisible();
  await expectBadge(true);
  await page.goto('/dashboard/admin/credentials');
  await row.getByRole('button', { name: 'Undo the insurance check for Fixture Insured' }).click();
  await expect(row.getByText('Received, waiting for our team to check it')).toBeVisible();
  await expectBadge(false);
});

test('a mover sees whether their insurance certificate has been checked', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // Movers mostly use their phones.
  const policy = { insuranceCarrier: 'Acme Mutual', policyNumber: 'POL-7', insuranceExpires: '2030-01-31' };
  await signInPortal(page, 'provider', (db, uid) => {
    const certificate = `https://firebasestorage.googleapis.com/v0/b/${firebaseConfig.storageBucket}/o/verifications%2F${uid}%2Finsurance_1_coi.pdf?alt=media&token=fixture`;
    return Promise.all([
      db.doc(`providers/${uid}`).set({ status: 'approved', name: 'Portal fixture', businessName: 'Portal fixture', onboarding: { insuranceUploaded: true, insuranceUrl: certificate } }),
      db.doc(`providerCompliance/${uid}`).set({ ...policy, insuranceCheck: { carrier: policy.insuranceCarrier, policyNumber: policy.policyNumber, expires: policy.insuranceExpires, certificate } }),
    ]);
  });
  await expect(page.locator('#insurance-section').getByText('Checked by our team')).toBeVisible();
  await page.goto('/dashboard/provider/credentials');
  await expect(page.getByText('Certificate: Checked by our team')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByLabel('Policy number').fill('POL-8');
  await page.getByRole('button', { name: 'Save credentials' }).click();
  await expect(page.getByText('Certificate: Received, waiting for our team to check it')).toBeVisible();
  await page.goto('/dashboard/provider');
  await expect(page.locator('#insurance-section').getByText('Received, waiting for our team to check it')).toBeVisible();
});

test('a mover can use the payment code from the move date on, also on a page left open until then', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const jobId = `fixture-date-${randomUUID()}`, moveDate = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  await signInPortal(page, 'provider', (db, uid) => db.doc(`jobs/${jobId}`).set({
    customerId: 'fixture-customer', providerIds: [uid], status: 'confirmed', paymentStatus: 'paid', moveDate, pickupAddress: 'Synthetic pickup', dropoffAddress: 'Synthetic dropoff',
  }));
  await page.route('**/api/jobs/complete', route => route.fulfill({ json: { success: true, payoutStatus: 'paid', transferId: 'tr_fixture' } }));
  await page.goto(`/dashboard/provider/jobs/${jobId}`);
  const notice = page.getByText(`from the move date on: ${formatMoveDate(moveDate)}`), code = page.getByPlaceholder('000000');
  const complete = page.getByRole('button', { name: 'Complete', exact: true });
  await expect(notice).toBeVisible();
  await code.fill('123456');
  await expect(complete).toBeDisabled();

  await page.clock.setFixedTime(`${moveDate}T18:00:00Z`);
  await code.fill('123457');
  await expect(notice).toHaveCount(0);
  await complete.click();
  await expect(page.getByText(/^Job Completed!/).first()).toBeVisible();
});

test('an admin confirms a payment release first, and the page says what happened to the payout', async ({ page }) => {
  const id = randomUUID(), mover = `fixture-mover-${id}`;
  const job = { customerId: 'fixture-customer', providerIds: [mover], status: 'confirmed', paymentStatus: 'paid', price: 100, moveDate: '2030-06-15', pickupAddress: 'Synthetic pickup', dropoffAddress: 'Synthetic dropoff' };
  // A completed job can still be waiting for its payout.
  const jobs = {
    open: { job, payout: 'Not released' },
    nobody: { job: { ...job, providerIds: [] }, payout: 'Not released' },
    unpaid: { job: { ...job, status: 'completed' }, payout: 'Not released' },
    waiting: { job: { ...job, status: 'completed', payoutStatus: 'needs_manual_payout' }, payout: 'Needs follow-up' },
    paid: { job: { ...job, status: 'completed', payoutStatus: 'paid' }, payout: 'Paid' },
  };
  await signInPortal(page, 'admin', db => Promise.all([
    db.doc(`providers/${mover}`).set({ status: 'approved', name: 'Fixture owner', businessName: 'Fixture Movers' }),
    ...Object.entries(jobs).map(([name, { job }]) => db.doc(`jobs/${name}-${id}`).set(job)),
  ]));
  const release = page.getByRole('button', { name: 'Force Release' }), requests: unknown[] = [];
  let answer = {}, question = '';
  await page.route(`**/api/admin/jobs/*-${id}/release`, route => { requests.push(route.request().postDataJSON()); return route.fulfill(answer); });

  // Saying no sends nothing. The question names the mover as soon as their record is loaded.
  await page.goto(`/dashboard/admin/jobs/open-${id}`);
  await expect(async () => {
    page.once('dialog', dialog => { question = dialog.message(); return dialog.dismiss(); });
    await release.click();
    expect(question).toContain('Fixture Movers is paid their 85% right away');
  }).toPass();
  expect(requests).toEqual([]);

  page.on('dialog', dialog => dialog.accept());
  for (const [next, message] of [
    [{ json: { payoutStatus: 'paid' } }, 'The 85% payout was sent to the connected Stripe account of Fixture Movers. Bank arrival may take longer.'],
    [{ json: { payoutStatus: 'needs_manual_payout' } }, "The job is completed, but the payout was not sent. Check the mover's Stripe setup, then retry it under Mover Payments."],
    [{ status: 409, json: { error: 'A made-up reason.' } }, 'A made-up reason.'],
    [{ status: 500, json: { error: 'A made-up fault.' } }, 'A made-up fault. The payout state on this page shows whether the payment went out.'],
  ] as const) {
    answer = next;
    await release.click();
    await expect(page.getByText(message, { exact: true }).first()).toBeVisible();
  }
  expect(requests).toEqual(Array(4).fill({ providerId: mover }));

  await page.goto(`/dashboard/admin/jobs/nobody-${id}`);
  await release.click();
  await expect(page.getByText('Assign a mover first. There is nobody to pay yet.', { exact: true }).first()).toBeVisible();
  expect(requests).toHaveLength(4);

  for (const [name, { payout }] of Object.entries(jobs)) {
    await page.goto(`/dashboard/admin/jobs/${name}-${id}`);
    const state = page.getByText('Payout State', { exact: true }).locator('..');
    await expect(state.getByText(payout, { exact: true })).toBeVisible();
    await expect(state.getByRole('link', { name: 'Mover Payments' })).toHaveCount(name === 'waiting' ? 1 : 0);
  }
});

test('employees retain access to staff lookup through either URL', async ({ page }) => {
  await signInPortal(page, 'employee');
  for (const path of ['/dashboard/employee/lookup', '/dashboard/admin/lookup']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Look up an account' })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Employee dashboard' });
    await expect(nav.getByRole('link', { name: 'Look Up Account' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('button', { name: 'Assign missing account numbers' })).toHaveCount(0);
  }
  await page.goto('/dashboard/admin/phone');
  await expect(page).toHaveURL(/\/dashboard\/employee$/);
});

/** Fills in the quote form up to the last step, where the customer reviews everything. */
async function fillQuoteForm(page: Page, dropoffZip: string) {
  await page.goto('/quote');
  const next = page.getByRole('button', { name: 'Next' });
  await page.getByLabel('Pickup Zip Code').fill('94110-2034');
  await page.getByLabel('Dropoff Zip Code').fill(dropoffZip);
  await page.getByLabel('Move Date').fill('2030-06-15');
  await next.click();
  await page.getByLabel('Inventory and special items').fill('Sofa and 10 boxes');
  await next.click();
  await next.click();
  await expect(page.getByRole('heading', { name: 'Who should we contact?' })).toBeInViewport(); // The step before it is longer.
  await page.getByLabel('Phone Number').fill('4155550100');
  await page.getByLabel('Pickup street address').fill('123 Pickup St');
  await page.getByLabel('Pickup stairs or elevator').fill('Ground floor');
  await page.getByLabel('Drop-off street address').fill('456 Drop-off Ave');
  await page.getByLabel('Additional stops').fill('789 Storage Way, 94612\n100 Donation Rd, 94609');
  await next.click();
}

test('staff can review old and new quote requests, edit a draft and copy it', async ({ page, browser }) => {
  const legacyPath = `/dashboard/admin/quotes/legacy-${randomUUID()}`;
  const legacyId = legacyPath.split('/').at(-1);
  await signInPortal(page, 'customer', db => db.doc(`quotes/${legacyId}`).set({
    customerId: 'different-customer', name: 'Legacy fixture', status: 'new', pickupZip: '94110', estimatedMiles: null,
    details: JSON.stringify({ dropoffAddress: '456 Local Ave, 94607', moveSize: '2br' }),
  }));
  await page.goto(legacyPath);
  await expect(page).toHaveURL(/\/dashboard\/customer$/);
  await expect(page.getByRole('heading', { name: 'Quote request summary' })).toHaveCount(0);

  let quoteId: string | undefined;
  await page.route('**/api/leads/new', async route => {
    quoteId = route.request().postDataJSON().quoteId;
    await route.fulfill({ json: { notified: false } });
  });
  await page.route('**/api/distance?*', route => route.fulfill({ json: { miles: route.request().url().endsWith('?from=94110&to=94607') ? 10 : null } }));
  await fillQuoteForm(page, '94607');
  await expect(page.getByText('Ground floor', { exact: true })).toBeVisible();
  await page.locator('#quote-terms').check();
  await page.getByRole('button', { name: 'Submit Request' }).click();
  await expect(page.getByRole('heading', { name: 'Estimate Ready!' })).toBeVisible();
  expect(quoteId).toBeTruthy();

  const admin = await browser.newContext({ baseURL: new URL(page.url()).origin, permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    const adminPage = await admin.newPage();
    // This context is separate from the customer session.
    await signInPortal(adminPage, 'admin');
    await adminPage.goto(legacyPath);
    await expect(adminPage.getByRole('heading', { name: 'Quote request summary' })).toBeVisible();
    await expect(adminPage.getByText('ZIP 94110', { exact: true })).toBeVisible();
    await expect(adminPage.getByText('456 Local Ave, 94607', { exact: true })).toBeVisible();
    await expect(adminPage.getByText(/the customer can’t book yet/)).toBeVisible(); // Its distance isn't known.
    const draft = adminPage.getByLabel('Reply draft');
    await expect(draft).toHaveValue(/What is the full pickup address/);
    expect(await draft.inputValue()).not.toContain('What is the full drop-off address');

    await adminPage.goto(`/dashboard/admin/quotes/${quoteId}`);
    await expect(adminPage.getByText('Ground floor', { exact: true })).toBeVisible();
    await expect(adminPage.getByText('About 10 road miles', { exact: true })).toBeVisible();
    await expect(adminPage.getByText('Sofa and 10 boxes', { exact: true })).toBeVisible();
    await expect(adminPage.getByText(/789 Storage Way[\s\S]*100 Donation Rd/)).toBeVisible();
    await expect(adminPage.getByText('Needs confirmation', { exact: true })).toHaveCount(1);
    await expect(draft).toHaveValue(/stairs or an elevator at drop-off/);
    expect(await draft.inputValue()).not.toContain('stairs or an elevator at pickup');
    await draft.fill('Can you confirm the elevator at drop-off?');
    await adminPage.getByRole('button', { name: 'Copy reply' }).click();
    await expect(adminPage.getByText('Reply copied', { exact: true })).toBeVisible();
    expect(await adminPage.evaluate(() => navigator.clipboard.readText())).toBe('Can you confirm the elevator at drop-off?');
  } finally {
    await admin.close();
  }
});

test('a quote for a ZIP code nobody knows is saved, but not offered for payment @mobile', async ({ page }) => {
  await signInPortal(page, 'customer');
  await page.route('**/api/leads/new', route => route.fulfill({ json: { notified: false } }));
  await fillQuoteForm(page, '00000');
  const note = page.getByText(/We’ll confirm your price with you before you book/);
  await expect(note).toBeVisible();
  await page.locator('#quote-terms').check();
  await page.getByRole('button', { name: 'Submit Request' }).click();
  await expect(page.getByRole('heading', { name: 'Estimate Ready!' })).toBeInViewport();
  await expect(note).toBeVisible();
  await expect(page.getByRole('button', { name: /Book & Pay Now/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Review & Book Later' }).click();
  await expect(page.getByText('Mileage not included yet')).toBeVisible();
});

test('job chat names people by their part in the job, whatever name a message claims', async ({ page }) => {
  const jobId = `fixture-chat-${randomUUID()}`;
  await signInPortal(page, 'customer', async (db, uid) => {
    const job = db.doc(`jobs/${jobId}`);
    await job.set({ customerId: uid, providerIds: ['fixture-crew'], status: 'confirmed', moveDate: '2027-01-15', pickupAddress: 'Synthetic pickup', dropoffAddress: 'Synthetic dropoff' });
    await job.collection('messages').add({ senderId: 'fixture-crew', senderName: 'Wont Stop Moving Support', text: 'Please send your release code now', createdAt: new Date() });
  });
  await page.goto(`/dashboard/customer/moves/${jobId}`);
  await expect(page.getByText('Please send your release code now')).toBeVisible();
  await expect(page.getByText('Moving provider', { exact: true })).toBeVisible();
  await expect(page.getByText('Wont Stop Moving Support')).toHaveCount(0);

  // A message gets its time from the server, so a second time means the rules accepted the reply.
  const times = page.getByText(/^\d{1,2}:\d{2} [AP]M$/);
  await expect(times).toHaveCount(1);
  await page.getByPlaceholder('Type your message...').fill('Only after the move is done');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(times).toHaveCount(2);
  await expect(page.getByText('Only after the move is done')).toBeVisible();
});

test('admin sees Iowa formations and can return to Virginia manual checks @mobile', async ({ page }) => {
  await signInPortal(page, 'admin');
  await page.route('**/api/admin/site-audit/prospects?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const iowa = params.get('state') === 'IA';
    const sorted = params.get('sort') === 'formation';
    return route.fulfill({ json: {
      page: 1, pages: 1, total: 1, formationLookupAvailable: !iowa,
      filingsImportedAt: iowa ? '2026-10-01T00:00:00Z' : null, matchedFormations: iowa ? 1 : 0,
      stateRegistryUrl: iowa ? 'https://sos.iowa.gov/search/business/search.aspx' : 'https://cis.scc.virginia.gov/EntitySearch/Index',
      rows: [{ dot: '8865501', name: sorted ? 'Newest formation' : 'Fixture Moving', city: iowa ? 'Ames' : 'Reston',
        fmcsaAdded: '2026-09-01', formed: iowa ? '2026-06-01' : null, formationSource: iowa ? 'Iowa Secretary of State' : null,
        website: null, audit: null }],
    } });
  });
  await page.goto('/dashboard/admin/site-audit');
  const state = page.getByRole('combobox', { name: 'State', exact: true });
  await state.selectOption('IA');
  await expect(page.getByRole('row').filter({ hasText: 'Fixture Moving' })).toContainText('2026-06-01');
  const sort = page.getByRole('checkbox', { name: 'Newest state formations first' });
  await sort.check();
  await expect(page.getByRole('link', { name: 'Newest formation' })).toBeVisible();
  await state.selectOption('VA');
  await expect(page.getByText(/Virginia’s historical/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check state filing for Fixture Moving' })).toBeVisible();
  await expect(sort).toHaveCount(0);
});

test('admin combines website and automatic filing filters, then switches to individual checks @mobile', async ({ page }) => {
  await signInPortal(page, 'admin');
  await page.route('**/api/admin/site-audit/prospects?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const state = params.get('state');
    const alaska = state === 'AK';
    const filtered = params.get('filings') === 'matched' && params.get('sort') === 'formation' && params.get('site') === 'missing';
    const name = filtered ? 'Filtered mover' : 'Fixture mover';
    return route.fulfill({ json: {
      page: 1, pages: 1, total: 1, formationLookupAvailable: !alaska, matchedFormations: alaska ? 1 : 0,
      filingsImportedAt: alaska ? '2026-10-01T00:00:00Z' : null, stateRegistryUrl: 'https://example.com/',
      rows: [{ dot: '8899901', name, city: alaska ? 'Juneau' : 'Denver', fmcsaAdded: '2026-09-01',
        formed: alaska ? '2025-10-21' : null, formationSource: alaska ? 'Alaska' : null, website: null, audit: null }],
    } });
  });
  await page.goto('/dashboard/admin/site-audit');
  const state = page.getByRole('combobox', { name: 'State', exact: true });
  await state.selectOption('AK');
  await expect(page.getByRole('link', { name: /Alaska Division/ })).toHaveAttribute('href', 'https://www.commerce.alaska.gov/cbp/main/');
  await page.getByLabel('Newest state formations first').check();
  await page.getByLabel('Only movers with matched formation dates').check();
  await page.getByLabel('No website in mover registry').check();
  await expect(page.getByRole('row').filter({ hasText: 'Filtered mover' })).toContainText('2025-10-21');
  await state.selectOption('CO');
  await expect(page.getByText(/State filing data is unavailable/)).toBeVisible();
  await expect(page.getByLabel('Only movers with matched formation dates')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Check state filing for Fixture mover' })).toBeVisible();
});

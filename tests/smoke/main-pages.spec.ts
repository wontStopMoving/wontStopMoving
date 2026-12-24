import { test, expect } from '@playwright/test';

// Main public pages. Each test clicks the way a visitor would, so a broken
// link, button or page shows up in CI before it ships.

test('home page loads with the call button and Book Now @mobile', async ({ page, isMobile }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Wont Stop Moving/i);
  await expect(page.locator('header a[href="tel:+18887416683"]:visible').first()).toBeVisible();
  // On phones, Book Now and the full call button live in the menu.
  if (isMobile) await page.locator('header button:has(svg.lucide-menu)').click();
  await expect(page.getByRole('link', { name: /book now/i }).locator('visible=true').first()).toBeVisible();
});

test('booking pages distinguish checkout from mover payout @mobile', async ({ page }) => {
  for (const pathname of ['/', '/book']) {
    await page.goto(pathname);
    const timing = page.getByText('Pay at Booking', { exact: true });
    await expect(timing).toBeVisible();
    await expect(page.getByText(/Movers Paid After the Job/)).toBeVisible();
    await expect(page.getByText('Pay After', { exact: true })).toHaveCount(0);
    expect(await timing.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await expect(page.getByText(/Share your payment code when the job is done/)).toBeVisible();
  await page.goto('/locations/california/oakland');
  await expect(page.getByText('Review Your Price Before Booking')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Request Quote' })).toHaveAttribute('href', '/quote');
});

test('Find Movers in the nav opens the mover search', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Find Movers' }).first().click();
  await expect(page).toHaveURL(/\/movers/);
  await expect(page.getByRole('heading', { name: /find your moving crew/i })).toBeVisible();
});

test('quote form: step 1 validates, then moves on to move size', async ({ page }) => {
  await page.goto('/quote');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Invalid Zip').first()).toBeVisible();
  await page.getByPlaceholder('e.g. 75201').fill('94110');
  await page.getByPlaceholder('e.g. 10001').fill('94607');
  await page.getByLabel('Move Date').fill('2030-06-15');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { name: 'What are we moving?' })).toBeVisible();
});

test('marketplace address search returns an answer @mobile', async ({ page }) => {
  await page.goto('/marketplace');
  await page.getByLabel('Your address').fill('San Francisco, CA');
  await page.getByRole('button', { name: /show providers/i }).click();
  await expect(page.getByText(/(provider|providers) near|No providers within/i)).toBeVisible({ timeout: 20_000 });
});

test('login portal opens the customer sign-in form', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: /customer sign in/i }).first().click();
  await expect(page.locator('input[type="email"]')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();
});

test('unknown pages show the 404 with a way home @mobile', async ({ page }) => {
  const res = await page.goto('/this-page-does-not-exist');
  expect(res?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: /this page moved out/i })).toBeVisible();
  await page.getByRole('link', { name: /back to homepage/i }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('contact and terms pages render', async ({ page }) => {
  await page.goto('/contact');
  await expect(page.getByText('REGIONAL HEADQUARTERS')).toBeVisible();
  await page.goto('/terms');
  await expect(page.getByText(/Effective November \d+, 2026/)).toBeVisible();
});

test('headline font loading keeps the mover form and city booking links in place @mobile', async ({ page }) => {
  for (const [path, selector] of [
    ['/', 'main form'],
    ['/locations/california/san-francisco', 'main a[href="/book"]'],
  ]) {
    await page.goto(path);
    const target = page.locator(selector).first();
    await expect(target).toBeVisible();
    if (path !== '/') await expect(page.getByRole('link', { name: 'Request Quote' })).toHaveAttribute('href', '/quote');

    // Compare the same layout with and without the headline font, regardless of network timing.
    const shift = await target.evaluate(async element => {
      await document.fonts.ready;
      const heading = document.querySelector('main h1') as HTMLElement;
      const top = element.getBoundingClientRect().top;
      const original = heading.style.fontFamily;
      heading.style.fontFamily = getComputedStyle(heading).fontFamily.split(',').slice(1).join(',');
      const fallbackTop = element.getBoundingClientRect().top;
      heading.style.fontFamily = original;
      return Math.abs(top - fallbackTop);
    });
    expect(shift, path).toBeLessThanOrEqual(1);
  }
});

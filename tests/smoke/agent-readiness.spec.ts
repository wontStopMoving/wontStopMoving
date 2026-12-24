import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

const signal = 'search=yes, ai-input=yes, ai-train=yes';

test('homepage negotiates Markdown without changing browser or RSC responses', async ({ request }) => {
  const markdown = await request.get('/', { headers: { Accept: 'text/markdown' } });
  expect(markdown.ok()).toBe(true);
  expect(markdown.headers()['content-type']).toMatch(/^text\/markdown\b/);
  expect(markdown.headers()['vary']).toMatch(/\bAccept\b/i);
  expect(markdown.headers()['cache-control']).toContain('no-store');
  expect(markdown.headers()['content-signal']).toBe(signal);
  expect(await markdown.text()).toMatch(/^# Wont Stop Moving\b/);
  expect(await (await request.get('/home.md')).text()).toBe(await markdown.text());

  const head = await request.head('/', { headers: { Accept: 'TEXT/MARKDOWN;q=0.7, */*;q=0.2' } });
  expect(head.ok()).toBe(true);
  expect(head.headers()['content-type']).toMatch(/^text\/markdown\b/);
  expect(await head.text()).toBe('');

  for (const accept of ['text/html', 'text/markdown;q=0.1, text/html', 'text/markdown;q=0, */*']) {
    const html = await request.get('/', { headers: { Accept: accept } });
    expect(html.ok()).toBe(true);
    expect(html.headers()['content-type']).toMatch(/^text\/html\b/);
    expect(html.headers()['vary']).toMatch(/\bAccept\b/i);
    expect(html.headers()['vary']).toMatch(/\bRSC\b/i);
    expect(html.headers()['cache-control']).toMatch(/\bs-maxage=[1-9]\d*/);
    expect(html.headers()['link']).toContain('rel="api-catalog"');
    expect(html.headers()['content-signal']).toBe(signal);
  }

  const afterHtml = await request.get('/', { headers: { Accept: 'text/markdown' } });
  expect(afterHtml.headers()['content-type']).toMatch(/^text\/markdown\b/);

  const flight = await request.get('/?_rsc=agent-readiness', { headers: { Accept: 'text/markdown', RSC: '1' } });
  expect(flight.headers()['content-type']).not.toMatch(/^text\/markdown\b/);
  const directBookingPage = await request.get('/locations', { headers: { Accept: 'text/markdown' } });
  expect(directBookingPage.ok()).toBe(true);
  expect(directBookingPage.headers()['content-type']).toMatch(/^text\/html\b/);
  const robots = await request.get('/robots.txt');
  expect(await robots.text()).toContain(`Content-Signal: ${signal}`);
  expect(await robots.text()).toContain('Disallow: /dashboard');
});

test('discovery describes a working read-only coverage API and an actual skill', async ({ request }) => {
  const catalog = await request.get('/.well-known/api-catalog');
  expect(catalog.ok()).toBe(true);
  expect(catalog.headers()['content-type']).toContain('application/linkset+json');
  const { linkset } = await catalog.json();
  expect(linkset[0].anchor).toBe('https://wontstopmoving.com/api/movers/locations');
  const spec = await request.get(new URL(linkset[0]['service-desc'][0].href).pathname);
  expect(spec.ok()).toBe(true);
  const { paths } = await spec.json();
  expect(Object.keys(paths)).toEqual(['/api/movers/locations']);
  expect(Object.keys(paths['/api/movers/locations'])).toEqual(['get']);
  const coverage = await request.get('/api/movers/locations?region=az');
  expect(coverage.ok()).toBe(true);
  expect((await coverage.json()).cities).toContainEqual({ name: 'Queen Creek', slug: 'queen-creek' });
  expect((await request.get('/api/movers/locations?region=constructor')).status()).toBe(404);

  const ard = await request.get('/.well-known/ard.json');
  const alias = await request.get('/.well-known/ai-catalog.json');
  expect(ard.ok()).toBe(true);
  expect(alias.ok()).toBe(true);
  expect((await alias.json())).toEqual(await ard.json());
  const indexPath = '/.well-known/agent-skills/index.json';
  const index = await request.get(indexPath);
  expect(index.ok()).toBe(true);
  const { skills: [entry] } = await index.json();
  const skillPath = new URL(entry.url, `https://wontstopmoving.com${indexPath}`).pathname;
  expect((await ard.json()).entries[0].url).toBe(`https://wontstopmoving.com${skillPath}`);
  const skill = await request.get(skillPath);
  expect(skill.ok()).toBe(true);
  const skillBody = await skill.text();
  expect(skillBody).toContain('name: find-moving-resources');
  expect(entry.digest).toBe(`sha256:${createHash('sha256').update(skillBody).digest('hex')}`);
});

test('homepage registers a read-only WebMCP tool with public links', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, 'modelContext', {
      value: {
        async registerTool(tool: { name: string; annotations: object; execute: () => Promise<unknown> }) {
          document.documentElement.dataset.webMcpTool = JSON.stringify({
            name: tool.name, annotations: tool.annotations, output: await tool.execute(),
          });
        },
      },
    });
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-web-mcp-tool', /get_public_moving_guides/);
  const tool = JSON.parse(await page.locator('html').getAttribute('data-web-mcp-tool') ?? '{}');
  expect(tool.annotations.readOnlyHint).toBe(true);
  expect(tool.output.structuredContent.contentSignal).toBe(signal);
  expect(tool.output.structuredContent.guides.map(({ url }: { url: string }) => url)).toEqual(
    expect.arrayContaining(['https://wontstopmoving.com/movers', 'https://wontstopmoving.com/locations']),
  );
});

test('production CSP blocks scripts from an unapproved origin', async ({ page }) => {
  const response = await page.goto('/book');
  expect(response?.ok()).toBe(true);
  const policy = response?.headers()['content-security-policy'];
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("script-src 'self'");
  expect(policy).not.toContain("'unsafe-eval'");
  const reportOnly = response?.headers()['content-security-policy-report-only'];
  expect(reportOnly).toMatch(/connect-src 'self'[^;]* https:\/\/www\.google\.com\/recaptcha\/(?: |;|$)/);

  await page.route('https://unapproved-script.invalid/**', route => route.abort());
  const blocked = await page.evaluate(() => new Promise<boolean>(resolve => {
    const script = document.createElement('script');
    script.src = 'https://unapproved-script.invalid/test.js';
    const timer = window.setTimeout(() => {
      window.removeEventListener('securitypolicyviolation', checkViolation);
      resolve(false);
    }, 3000);
    function checkViolation(event: SecurityPolicyViolationEvent) {
      if (event.disposition !== 'enforce' || !event.blockedURI.startsWith('https://unapproved-script.invalid')) return;
      window.clearTimeout(timer);
      window.removeEventListener('securitypolicyviolation', checkViolation);
      resolve(event.effectiveDirective.startsWith('script-src'));
    }
    window.addEventListener('securitypolicyviolation', checkViolation);
    document.head.append(script);
  }));
  expect(blocked).toBe(true);
});

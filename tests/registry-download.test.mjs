import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

// Exercise the actual Bash and curl pipeline without cloud credentials or live downloads.
const { jobs } = parse(await readFile('.github/workflows/registry-import.yml', 'utf8'));
const download = jobs.import.steps.find(step => step.name.startsWith('Download the census'));
const fakeToken = 'test-only-synthetic-dot-value';
const stub = `class GoogleAuth {
  async getClient() {
    return {request: async ({url}) => {
      if (!url.endsWith('/secrets/SODA_APP_TOKEN/versions/latest:access') || process.env.MODE === 'denied') {
        throw new Error('sensitive error hidden');
      }
      const token = process.env.MODE === 'invalid' ? 'bad token' : '${fakeToken}';
      return {data: {payload: {data: Buffer.from(token).toString('base64')}}};
    }};
  }
}`;

for (const mode of ['enabled', 'disabled', 'denied', 'invalid', 'redirect', 'html', 'empty', 'retry']) {
  test(`DOT download — ${mode}`, { timeout: 20000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'dot-import-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const requests = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      requests.push({ path: url.pathname, token: req.headers['x-app-token'] });
      if (url.pathname === '/meta') return res.end('{}');
      if (mode === 'redirect') return res.writeHead(302, { location: '/other' }).end();
      if (mode === 'html') return res.end('<html>maintenance</html>\n');
      if (mode === 'retry' && requests.length <= 3) {
        return res.writeHead(requests.length === 2 ? 429 : 503, { 'Retry-After': '1' }).end();
      }
      const rows = url.searchParams.get('$offset') === '0' ? '1,A\n2,B\n' : '3,C\n';
      res.end('"DOT_NUMBER","NAME"\n' + (mode === 'empty' ? '' : rows));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const host = `http://127.0.0.1:${server.address().port}`;
    const script = download.run
      .replace("import { GoogleAuth } from 'google-auth-library';", stub)
      .replaceAll('https://data.transportation.gov', host);
    assert.ok(script.includes(stub) && script.includes(host));
    const child = spawn('bash', ['-c', script], {
      cwd: dir, env: {
        PATH: process.env.PATH, HOME: dir, MODE: mode, RUNNER_TEMP: dir, PAGE: '2',
        META_URL: host + '/meta', USE_DOT_TOKEN: String(mode !== 'disabled'),
      },
    });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
    const [status] = await once(child, 'close');
    assert.ok(!log.replace(`::add-mask::${fakeToken}\n`, '').includes(fakeToken));
    assert.ok(!log.includes('sensitive error hidden'));
    assert.deepEqual(requests[0], { path: '/meta', token: undefined });
    for (const req of requests.slice(1)) {
      assert.match(req.path, /^\/resource\/(az4n-8mr2|6eyk-hxee)\.csv$/);
      assert.equal(req.token, mode === 'disabled' ? undefined : fakeToken);
    }
    if (['denied', 'invalid', 'redirect', 'html', 'empty'].includes(mode)) {
      assert.notEqual(status, 0);
      assert.equal(requests.length, ['denied', 'invalid'].includes(mode) ? 1 : 2);
    } else {
      assert.equal(status, 0, log);
      assert.equal(requests.length, mode === 'retry' ? 7 : 5);
      for (const file of ['census', 'authority']) {
        assert.equal(await readFile(join(dir, 'dot', file + '.csv'), 'utf8'), '"DOT_NUMBER","NAME"\n1,A\n2,B\n3,C\n');
      }
    }
  });
}

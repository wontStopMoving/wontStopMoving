/**
 * Security tests of the API, on this machine only: the built site runs offline
 * on the Firebase emulators with made-up records. See docs/security-testing.md.
 *
 *   npm run test:api                    who may call each route, and requests the routes do not expect
 *     --only "POST /api/support"        only this route (can be repeated)
 *     --fuzz                            also random requests to the public routes
 *     --seconds 300 --seed 7            for how long, and which ones
 *   npm run test:api -- --self-test     proves that the tests fail when something is wrong
 */
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { parseArgs } from 'node:util';
import { requireEmulators, startServer } from '../local-server.mjs';
import { accessChecks, PROBLEMS, requestChecks, requestsSent } from './checks.mjs';
import { reset, signIn } from './fixtures.mjs';
import { fuzzPublicApi } from './fuzz.mjs';
import { REQUESTS } from './requests.mjs';

const { values: options } = parseArgs({ options: {
  fuzz: { type: 'boolean' }, seconds: { type: 'string', default: '60' }, seed: { type: 'string', default: String(Date.now() % 1e6) }, only: { type: 'string', multiple: true },
  'self-test': { type: 'boolean' }, 'broken-server': { type: 'boolean' },
} });
const directory = 'api-report', PORT = 9030, findings = new Map(), started = Date.now();
let generated = 0;

/** Starts the emulators, and these tests again inside them. */
function runInEmulators() {
  const script = [process.execPath, ...process.execArgv, ...process.argv.slice(1)].map(part => `'${part.replaceAll("'", "'\\''")}'`).join(' ');
  return spawnSync('npx', ['--yes', 'firebase-tools@15.34.2', 'emulators:exec', '--log-verbosity', 'SILENT', '--only', 'auth,firestore,storage', '--project', 'demo-wsm', script], { stdio: 'inherit' }).status ?? 1;
}

/** Several requests can show the same problem. The report has one line for it, with the first request that did. */
function report(problem, operation, detail) {
  const known = findings.get(`${problem} ${operation}`);
  if (known) known.times++;
  else findings.set(`${problem} ${operation}`, { problem, operation, detail, times: 1 });
}

/** A copy of the site with a database of its own, so that several can be tested at once. */
async function startPart(number) {
  const projectId = `demo-wsm-${number}`, names = ['newcomer', 'admin', 'agent', 'customer', 'employee', 'new employee', 'provider', ...Array.from({ length: 12 }, (_, n) => `customer ${n}`)];
  const tokens = Object.fromEntries(await Promise.all(names.map(async name => [name, await signIn(projectId, name)])));
  const site = await startServer(PORT + number, { GCLOUD_PROJECT: projectId, NODE_OPTIONS: `--import ${new URL('./offline.mjs', import.meta.url)}`, STRIPE_SECRET_KEY: 'sk_test_local' });
  return { ...site, tokens, reset: () => reset(projectId) };
}

/** A server with one of every fault: it lets everyone in, trips over odd text, shows its own files and refuses a good review. */
async function startBrokenServer() {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; }).on('end', () => {
      const trips = body.includes('constructor'), refuses = request.url === '/api/reviews' && body.includes('Great crew');
      response.writeHead(trips ? 500 : refuses ? 400 : 200, { 'Content-Type': 'application/json' });
      response.end(trips ? '{"error":"TypeError in /src/lib/reviews.ts"}' : '{}');
    });
  }).listen(PORT, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${PORT}`, tokens: {}, reset: () => {}, logs: () => '', stop: () => server.close() };
}

async function runChecks() {
  const only = operation => !options.only || options.only.includes(operation);
  // Dates in the examples that must stay close to today.
  const requests = JSON.parse(JSON.stringify(REQUESTS).replaceAll('NEXT_WEEK', new Date(Date.now() + 7 * 24 * 3600_000).toISOString()));
  const checks = [...accessChecks({ report, only }), ...requestChecks({ requests, report, only })];
  if (!checks.length) throw new Error(`There is no route ${options.only.join(', ')}`);
  if (options.fuzz) checks.unshift(async part => { await part.reset(); generated = await fuzzPublicApi({ base: part.base, directory, report, ...options }); });

  if (!options['broken-server']) requireEmulators('FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_STORAGE_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST');
  const count = Math.min(checks.length, 4, Math.ceil(availableParallelism() / 2));
  const parts = await Promise.all(options['broken-server'] ? [startBrokenServer()] : Array.from({ length: count }, (_, number) => startPart(number)));
  const left = checks.values();
  // Each part takes the next check as soon as it is done with the one before.
  try { await Promise.all(parts.map(async part => { for (const check of left) await check(part); })); } finally {
    writeFileSync(`${directory}/server.log`, parts.map(part => part.logs()).join('\n'));
    for (const part of parts) part.stop();
  }
}

/**
 * The repository is public, and so are its test logs and reports. On GitHub
 * they name the route and the kind of problem. The request that shows it is
 * only given when the tests run on your own computer.
 */
function writeReport(stopped) {
  const order = ['critical', 'high', 'medium', 'low'], onGitHub = process.env.GITHUB_ACTIONS === 'true';
  // A route that is tested alone gets the same random requests first, and all of the time.
  const seconds = options.only ? options.seconds : Math.ceil(options.seconds / 6);
  const list = [...findings.values()].map(({ problem, operation, detail, times }) => ({
    severity: PROBLEMS[problem].severity, route: operation, problem: PROBLEMS[problem].title, times, fix: PROBLEMS[problem].fix,
    reproduce: `npm run test:api -- --only "${operation}"${options.fuzz ? ` --fuzz --seconds ${seconds} --seed ${options.seed}` : ''}`,
    ...(!onGitHub && { detail }),
  })).sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.route.localeCompare(b.route));
  const summary = `${stopped ? `The tests stopped before they were done: ${stopped.message.split('\n')[0]} Until then: ` : ''}${list.length || 'No'} problem${list.length === 1 ? '' : 's'} found with ${(requestsSent() + generated).toLocaleString('en-US')} requests in ${Math.round((Date.now() - started) / 1000)} seconds.`;
  writeFileSync(`${directory}/report.json`, JSON.stringify({ summary, ...(options.fuzz && { seconds: Number(options.seconds), seed: Number(options.seed) }), findings: list }, null, 2));
  const rows = list.map(finding => `| ${finding.severity} | \`${finding.route}\` | ${finding.problem} (${finding.times}×) | ${finding.fix} | \`${finding.reproduce}\` |`);
  writeFileSync(`${directory}/report.md`, ['## API security tests', '', summary, ...(rows.length ? ['', '| Severity | Route | Problem | What to do | See the request on your own computer |', '|---|---|---|---|---|', ...rows] : []), ''].join('\n'));
  for (const finding of list) console.log(`${finding.severity.toUpperCase().padEnd(8)} ${finding.route}: ${finding.problem} (${finding.times}×)${finding.detail ? `\n         ${finding.detail}` : ''}`);
  console.log(`${summary} Report: ${directory}/report.md`);
  return list.length;
}

/** Runs the tests on the broken server. They must fail, and their report must have every kind of problem. */
function selfTest() {
  const routes = ['POST /api/reviews', 'GET /api/distance'].flatMap(route => ['--only', route]);
  const run = spawnSync(process.execPath, [...process.execArgv, import.meta.filename, '--broken-server', '--fuzz', '--seconds', '5', ...routes], { encoding: 'utf8' });
  const reported = JSON.parse(readFileSync(`${directory}/report.json`, 'utf8')).findings.map(({ problem }) => problem);
  const missed = Object.values(PROBLEMS).map(({ title }) => title).filter(title => !reported.includes(title));
  if (run.status !== 1 || missed.length) {
    console.error(`The tests should have failed on the broken server, and reported: ${missed.join(', ') || 'what they did'}. Exit code ${run.status}.\n${run.stdout}${run.stderr}`);
    return 1;
  }
  console.log('The tests failed on a broken server and reported every kind of problem, as they should.');
  rmSync(directory, { recursive: true });
  return 0;
}

rmSync(directory, { recursive: true, force: true });
mkdirSync(directory);
if (options['self-test']) process.exit(selfTest());
if (!options['broken-server'] && !process.env.FIRESTORE_EMULATOR_HOST) process.exit(runInEmulators());
const stopped = await runChecks().catch(error => error);
const problems = writeReport(stopped);
if (stopped) throw stopped;
process.exit(problems ? 1 : 0);

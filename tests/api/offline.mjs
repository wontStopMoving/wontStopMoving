/**
 * Loaded into the local server during API tests (node --import), so nothing it
 * does can reach another machine. The few services the public API calls get
 * fixed, made-up answers; every other outside address is refused.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

const isLocal = host => ['127.0.0.1', '::1', 'localhost'].includes(String(host ?? 'localhost').replace(/^\[|\]$/g, ''));
const refusal = (host, code = 'ECONNREFUSED') => Object.assign(new Error(`${code} ${host}: API tests run offline`), { code });

// The backstop. Every TCP connection ends up here, whichever library opened it.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === 'object' ? first : { host: typeof args[1] === 'string' ? args[1] : undefined };
  if (options.path || isLocal(options.host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(refusal(options.host)));
  return this;
};

// Host names: only the made-up ones exist. example.* names are reserved, so they can never be real websites.
const HOSTS = { 'fixture-mover.example': '93.184.215.14', 'fixture-private.example': '10.0.0.5' };
const resolveHost = (host, options = {}) => {
  if (!Object.hasOwn(HOSTS, host)) throw Object.assign(refusal(host, 'ENOTFOUND'), { hostname: host });
  const answer = { address: HOSTS[host], family: 4 };
  return options?.all ? [answer] : answer;
};
const { lookup } = dns, lookupPromise = dns.promises.lookup;
dns.lookup = (host, options, callback = options) => {
  if (isLocal(host) || net.isIP(host)) return lookup(host, options, callback);
  let answer, error = null;
  try { answer = resolveHost(host, options); } catch (e) { error = e; }
  process.nextTick(() => (error ? callback(error) : Array.isArray(answer) ? callback(null, answer) : callback(null, answer.address, answer.family)));
};
dns.promises.lookup = async (host, options) => (isLocal(host) || net.isIP(host) ? lookupPromise(host, options) : resolveHost(host, options));
for (const name of Object.keys(dns.promises).filter(key => /^(resolve|reverse|lookupService)/.test(key))) {
  dns.promises[name] = async host => { throw refusal(host, 'ENOTFOUND'); };
  dns[name] = (host, ...rest) => process.nextTick(() => rest.at(-1)(refusal(host, 'ENOTFOUND')));
}

// Federal moving company data, the US Census geocoder and one website to audit.
const COMPANY = { dot_number: '1234567', legal_name: 'FIXTURE MOVING LLC', dba_name: 'FIXTURE MOVERS', phy_city: 'DALLAS', phy_state: 'TX', status_code: 'A', power_units: '4', total_drivers: '6', add_date: '20150401', carrier_operation: 'A', crgo_household: 'X', safety_rating: 'S' };
const SODA = {
  'az4n-8mr2': params => (/nothing/i.test(params.get('$q') || '') || /'(0|404)'/.test(params.get('$where') || '') ? [] : [COMPANY]),
  '6eyk-hxee': () => [{ docket_number: 'MC123456', common_stat: 'A', contract_stat: 'N', broker_stat: 'N', hhg_chk: 'Y' }],
  'qh9u-swkp': () => [{ mod_col_1: 'BIPD', name_company: 'FIXTURE INSURANCE', policy_no: 'FIX-1', max_cov_amount: '750', effective_date: '01/02/2026' }],
  'sa6p-acbp': () => [],
};
const PAGE = `<!doctype html><html><head><title>Fixture Movers | Dallas, TX</title><meta name="description" content="Local movers in Dallas."></head>
<body><h1>Fixture Movers</h1><p>USDOT 1234567. Call (214) 555-0100 or write to hello@fixture-mover.example.</p><a href="/quote">Get a quote</a></body></html>`;
const SERVICES = {
  'data.transportation.gov': url => Response.json(SODA[url.pathname.match(/resource\/([\w-]+)\.json/)?.[1]]?.(url.searchParams) ?? []),
  'geocoding.geo.census.gov': url => Response.json({ result: { addressMatches: /main/i.test(url.searchParams.get('address') || '') ? [{ matchedAddress: '100 MAIN ST, DALLAS, TX, 75202', coordinates: { x: -96.8, y: 32.78 }, addressComponents: { city: 'DALLAS', state: 'TX' } }] : [] } }),
  'fixture-mover.example': url => (url.pathname === '/' ? new Response(PAGE, { headers: { 'Content-Type': 'text/html' } }) : new Response('Not found', { status: 404 })),
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (isLocal(url.hostname)) return realFetch(input, init);
  if (Object.hasOwn(SERVICES, url.hostname)) return SERVICES[url.hostname](url);
  throw new TypeError('fetch failed', { cause: refusal(url.hostname) });
};

// Stripe uses node:https, so its requests are sent to this stand-in instead. Nothing here is ever paid.
const SESSION = { id: 'cs_test_fixtureguestunpaid', object: 'checkout.session', status: 'open', payment_status: 'unpaid', url: 'https://checkout.stripe.com/c/pay/cs_test_fixtureguestunpaid', metadata: { flow: 'mover_cart', guest: 'true' } };
const PAYMENT = { id: 'pi_fixture', object: 'payment_intent', status: 'succeeded', currency: 'usd', amount: 50_000, amount_received: 50_000, customer: 'cus_fixture', payment_method: { id: 'pm_fixture', type: 'card' }, setup_future_usage: 'off_session', latest_charge: { id: 'ch_fixture', object: 'charge', amount: 50_000, amount_refunded: 0, disputed: false } };
const READY = { configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { status: 'active' } } } } } };
const STRIPE = [
  ['GET', /^\/v1\/checkout\/sessions\/cs_test_fixtureguestunpaid$/, () => SESSION],
  ['POST', /^\/v1\/checkout\/sessions$/, () => SESSION],
  ['POST', /^\/v1\/checkout\/sessions\/\w+\/expire$/, () => ({ ...SESSION, status: 'expired' })],
  ['GET', /^\/v1\/payment_intents\/pi_fixture$/, () => PAYMENT],
  ['POST', /^\/v1\/payment_intents$/, () => PAYMENT],
  ['POST', /^\/v1\/customers$/, () => ({ id: 'cus_fixture', object: 'customer' })],
  ['POST', /^\/v1\/transfers$/, () => ({ id: 'tr_fixture', object: 'transfer' })],
  ['POST', /^\/v1\/refunds$/, () => ({ id: 're_fixture', object: 'refund', status: 'succeeded' })],
  ['POST', /^\/v1\/accounts$/, () => ({ id: 'acct_fixture', object: 'account' })],
  ['GET', /^\/v1\/accounts\/acct_\w+$/, id => ({ id, object: 'account', details_submitted: true, payouts_enabled: true, charges_enabled: true, requirements: {} })],
  ['POST', /^\/v1\/account_links$/, () => ({ object: 'account_link', url: 'https://connect.stripe.com/setup/fixture' })],
  ['GET', /^\/v1\/balance$/, () => ({ object: 'balance', livemode: false, available: [], pending: [] })],
  ['GET', /^\/v2\/core\/accounts\/acct_\w+$/, id => ({ id, object: 'v2.core.account', ...READY })],
];
const stripe = http.createServer((request, response) => {
  request.resume();
  const { pathname } = new URL(request.url, 'http://127.0.0.1'), id = pathname.split('/').at(-1);
  const found = STRIPE.find(([method, path]) => method === request.method && path.test(pathname))?.[2](id);
  response.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(found ?? { error: { type: 'invalid_request_error', code: 'resource_missing', message: `No such object: '${id}'` } }));
});
stripe.listen(0, '127.0.0.1').unref();
const httpsRequest = https.request;
https.request = (options, ...rest) => (options?.host === 'api.stripe.com'
  ? http.request({ ...options, protocol: 'http:', host: '127.0.0.1', port: stripe.address().port, agent: undefined }, ...rest)
  : httpsRequest(options, ...rest));

syncBuiltinESMExports();

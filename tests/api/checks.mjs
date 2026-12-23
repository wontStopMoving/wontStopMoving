import { ROLES, ROUTES } from './routes.mjs';

/** Things only a server knows. The made-up records say PRIVATE wherever a visitor must not look. */
export const INTERNAL = /PRIVATE|node_modules|\.next\/|\/src\/|\bat \S+ \(|\b(?:Type|Reference|Range|Syntax|Firebase|Stripe\w*)Error\b|FIRESTORE|PERMISSION_DENIED|INVALID_ARGUMENT|firebase-adminsdk|sk_test_|whsec_|ECONNREFUSED/;

/** Everything these tests can report. `fix` is what to do about it. */
export const PROBLEMS = {
  access: { severity: 'critical', title: 'Lets in someone it should turn away', fix: 'Call requireRole or requireUser before the route does anything else.' },
  leak: { severity: 'high', title: 'Shows something internal', fix: 'Answer with errorResponse, and send back only the fields the caller needs.' },
  crash: { severity: 'medium', title: 'Server error for a request it does not expect', fix: 'Check the value before using it, and answer with an HttpError the visitor understands.' },
  example: { severity: 'low', title: 'Refuses a request that should work', fix: 'If the route changed on purpose, update its example in requests.mjs or public-api.yaml.' },
  mismatch: { severity: 'low', title: 'Does not do what its description says', fix: 'Correct the route, or tests/api/public-api.yaml when the new behavior is right.' },
};

let visitors = 0;
export const requestsSent = () => visitors;

async function call(base, operation, { token, params = {}, query, body, raw = body && JSON.stringify(body), type = 'application/json' } = {}) {
  const [method, route] = operation.split(' '), visitor = ++visitors;
  const search = query && Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
  const response = await fetch(base + route.replace(/\[(\w+)\]/g, (_, name) => encodeURIComponent(params[name] ?? 'missing-record')) + search, {
    method, redirect: 'manual', signal: AbortSignal.timeout(20_000), body: raw,
    // Each request comes from another visitor, or most answers would be "too many requests".
    headers: { 'X-Forwarded-For': `2001:db8:${(visitor >> 16).toString(16)}:${(visitor & 0xffff).toString(16)}::1`, ...(token && { Authorization: `Bearer ${token}` }), ...(raw !== undefined && { 'Content-Type': type }) },
  });
  return { status: response.status, text: await response.text() };
}

/** Each route turns away strangers, broken sign-ins and every kind of account that is not on its list. */
export function accessChecks({ report, only }) {
  const operations = Object.entries(ROUTES).flatMap(([route, methods]) => Object.entries(methods).map(([method, who]) => [`${method} ${route}`, who]));
  return operations.filter(([operation, who]) => who !== 'public' && only(operation)).map(([operation, who]) => async ({ base, tokens }) => {
    const refused = who === 'webhook' ? [400, 401, 403] : [401];
    const callers = who === 'page' ? [['a stranger', undefined, [200]]] : [['a stranger', undefined, refused], ['a broken sign-in', 'not-a-token', refused]];
    if (who === 'scheduler' || who === 'webhook') callers.push(['an admin', tokens.admin, refused]);
    if (Array.isArray(who)) callers.push(['an account without a role', tokens.newcomer, [403]], ...ROLES.filter(role => !who.includes(role)).map(role => [`a wrong role (${role})`, tokens[role], [403]]));
    for (const [caller, token, expected] of callers) {
      const { status, text } = await call(base, operation, { token, ...(!operation.startsWith('GET') && { body: {} }), ...(operation.includes('/twilio/') && { raw: 'AccountSid=AC1', type: 'application/x-www-form-urlencoded' }) });
      if (!expected.includes(status)) report(who === 'page' ? 'example' : 'access', operation, `${caller} got ${status}, not ${expected.join(' or ')}`);
      if (INTERNAL.test(text)) report('leak', operation, `to ${caller}: ${text.match(INTERNAL)[0]}`);
    }
  });
}

const deep = JSON.parse('['.repeat(500) + ']'.repeat(500));
const WRONG = [null, true, -1, 0.5, 1e308, '', ' ', '\u00a0x ', 'x'.repeat(20_000), [], {}, { toString: 1 }, [null], [{}], ['a', ['b']], deep, '__proto__', 'constructor', '../../x', 'a/b', '\u0000', '\ud800', '2035-02-31', '-000001-01-01'];
const BROKEN = ['', '{', 'null', '[]', '"text"', '42', '[null]', '{"__proto__":{"role":"admin"}}', '{"action":{}}', '{"id":"__x__"}', JSON.stringify(deep)];
const WRONG_IDS = ['__x__', '..', 'a/b', '\u0000', '\u{1f69a}', 'constructor', 'x'.repeat(2000)];

/** Every single value inside a request, with a function that replaces it. */
function* places(value, path = [], replace = next => next) {
  if (path.length) yield [path.join('.'), replace];
  if (value && typeof value === 'object') for (const key of Object.keys(value)) yield* places(value[key], [...path, key], next => replace(Array.isArray(value) ? value.with(key, next) : { ...value, [key]: next }));
}

/** Requests a route does not expect never cause a server error or show something internal. */
export function requestChecks({ requests, report, only }) {
  const send = async ({ base, tokens, reset }, operation, options, what) => {
    const answer = await call(base, operation, options).catch(error => ({ status: 0, text: String(error.name) }));
    if (answer.status === 0 || answer.status >= 500) report('crash', operation, `${what}: ${answer.status || answer.text}`);
    // Staff may see customers' and movers' details, which the made-up records mark PRIVATE.
    const shown = (options.token && [tokens.admin, tokens.employee].includes(options.token) ? answer.text.replaceAll('PRIVATE', '') : answer.text).match(INTERNAL);
    if (shown) report('leak', operation, `${what}: ${shown[0]}`);
    if (answer.status > 0 && answer.status < 300) await reset();
    return answer;
  };
  const short = value => JSON.stringify(value).slice(0, 40);

  const broken = Object.entries(ROUTES).flatMap(([route, methods]) => Object.entries(methods).filter(([, who]) => !['page', 'scheduler', 'webhook'].includes(who)).map(([method, who]) => [`${method} ${route}`, who]));
  const examples = requests.filter(([operation]) => only(operation));
  return [
    ...broken.filter(([operation]) => only(operation)).map(([operation, who]) => async part => {
      await part.reset();
      const token = part.tokens[Array.isArray(who) ? who[0] : who === 'public' ? 'a stranger' : 'customer'], params = requests.find(([known]) => known === operation)?.[3]?.params, get = operation.startsWith('GET');
      for (const [, name] of operation.matchAll(/\[(\w+)\]/g)) for (const wrong of WRONG_IDS) await send(part, operation, { token, params: { ...params, [name]: wrong }, ...(!get && { body: {} }) }, `${name} = ${short(wrong)}`);
      if (!get) for (const raw of BROKEN) await send(part, operation, { token, raw, params }, `body ${raw.slice(0, 40) || '(empty)'}`);
    }),
    ...examples.map(([operation, sender, values, { params, inQuery = operation.startsWith('GET'), perAccount } = {}]) => async part => {
      let sent = 0;
      const options = next => ({ token: part.tokens[perAccount ? `${sender} ${Math.floor(sent++ / perAccount)}` : sender], params, ...(inQuery ? { query: next } : { body: next }) });
      await part.reset();
      const { status, text } = await send(part, operation, options(values), 'the example');
      if (status < 200 || status > 299) report('example', operation, `${short(values)} got ${status} ${text.slice(0, 120)}`);
      for (const [place, replace] of places(values)) for (const wrong of WRONG) {
        if (inQuery && typeof wrong !== 'string') continue;
        await send(part, operation, options(replace(wrong)), `${values.action ? `${values.action}, ` : ''}${place} = ${short(wrong)}`);
      }
    }),
  ];
}

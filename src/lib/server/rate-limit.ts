import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/server/firebase-admin';

/**
 * Rate limiting for public and abuse-prone endpoints.
 *
 * `allow` is per server instance (in memory): cheap, good enough to keep one
 * visitor from hammering the free government APIs we depend on. `allowShared`
 * counts in Firestore, so it holds across instances and restarts; use it where
 * a bypass costs money or enables guessing (checkout, gift cards).
 */

/**
 * How many trusted proxies append to X-Forwarded-For in front of the app.
 * Firebase App Hosting's Google load balancer appends "<peer-ip>,<lb-ip>",
 * so the direct visitor is the second entry from the right (1 hop).
 */
function trustedProxyHops(): number {
  const n = Number(process.env.TRUSTED_PROXY_HOPS ?? 1);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 1;
}

/**
 * The caller's IP, taken from the right-hand side of X-Forwarded-For: entries
 * on the left are whatever the client sent and can't be trusted.
 */
export function clientIpFromHeaders(
  headers: Headers,
  hops = trustedProxyHops(),
  edgeSecret = process.env.WSM_CLOUDFLARE_EDGE_SECRET,
): string {
  // Cloudflare overwrites this marker for apex requests. The App Hosting URL
  // can still be reached directly, where any caller can supply these headers.
  const marker = headers.get('x-wsm-edge-auth');
  const visitor = headers.get('cf-connecting-ip')?.trim();
  if (edgeSecret && marker && visitor && isIP(visitor)) {
    const expected = Buffer.from(edgeSecret);
    const received = Buffer.from(marker);
    if (received.length === expected.length && timingSafeEqual(received, expected)) return visitor;
  }

  const chain = (headers.get('x-forwarded-for') || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (chain.length) {
    const ip = chain[Math.max(0, chain.length - 1 - hops)];
    if (isIP(ip)) return ip;
  }
  // No forwarding header: only in local development (no proxy in front).
  return 'unknown';
}

/**
 * Who a request counts for. One IPv6 connection can use every address with the
 * same first four groups, so those count as one visitor.
 */
export function clientIp(req: Request) {
  const ip = clientIpFromHeaders(req.headers);
  if (isIP(ip) !== 6) return ip;
  const [start, end = []] = ip.split('::').map(half => half.split(':').filter(Boolean));
  const network = [...start, ...Array(8 - start.length - end.length).fill('0'), ...end].slice(0, 4).join(':');
  return network === '0:0:0:0' ? ip : network; // ::ffff:203.0.113.7 is one IPv4 visitor.
}

const hits = new Map<string, number[]>();
export function allow(key: string, limit: number, windowMs: number) {
  const now = Date.now(), list = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= limit) { hits.set(key, list); return false; }
  list.push(now); hits.set(key, list);
  if (hits.size > 20000) hits.delete(hits.keys().next().value!);
  return true;
}

/**
 * Fixed-window limit shared by every instance, stored in `rateLimits/*`
 * (server-only: the Firestore rules' default deny closes it to browsers).
 * `expiresAt` lets a Firestore TTL policy clean old windows up.
 * Fails closed: if Firestore can't count, the request is refused.
 */
export async function allowShared(key: string, limit: number, windowMs: number): Promise<boolean> {
  const window = Math.floor(Date.now() / windowMs);
  const id = `${createHash('sha256').update(key).digest('hex').slice(0, 40)}-${window}`;
  const ref = adminDb().collection('rateLimits').doc(id);
  try {
    return await adminDb().runTransaction(async tx => {
      const count = Number((await tx.get(ref)).data()?.count || 0);
      if (count >= limit) return false;
      tx.set(ref, {
        count: FieldValue.increment(1),
        expiresAt: Timestamp.fromMillis((window + 2) * windowMs),
      }, { merge: true });
      return true;
    });
  } catch (error) {
    console.error('Shared rate limiter unavailable:', error);
    return false;
  }
}

/**
 * Forms accept any phone number, so one visitor can only set off texts from a
 * few forms a day. The form itself still saves; only its texts are skipped.
 */
export const allowFormTexts = (req: Request) => allowShared(`form-texts:${clientIp(req)}`, 5, 24 * 3600_000);

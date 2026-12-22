import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/server/firebase-admin';
import { errorResponse, HttpError, isId, readJson, requireRole } from '@/lib/server/auth';
import { emailRecipientId } from '@/lib/server/email-outbox';
import { enqueueEmail } from '@/lib/server/notifications';

export const maxDuration = 60;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_BATCH = 10;
const FIX_PACK_LINK = 'https://buy.stripe.com/8x2eVfejMbS7eUB7i6cV201';
const TURNKEY_LINK = 'https://buy.stripe.com/3cI8wR2B46xNfYF8macV202';

interface OutreachItem {
  to: string;
  subject?: string;
  body?: string;
  auditId?: string;
  companyName?: string;
  url?: string;
  score?: number;
  grade?: string;
  topGaps?: string[];
  resend?: boolean;
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** One email from a request, keeping only values of the kind we expect. */
function toItem(raw: unknown): OutreachItem {
  const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    to: text(item.to) ?? '', subject: text(item.subject), body: text(item.body), auditId: text(item.auditId),
    companyName: text(item.companyName), url: text(item.url), grade: text(item.grade),
    score: typeof item.score === 'number' ? item.score : undefined,
    topGaps: Array.isArray(item.topGaps) ? item.topGaps.filter(gap => typeof gap === 'string') : undefined,
    resend: item.resend === true,
  };
}

function buildDefaultMessage(item: OutreachItem) {
  const company = (item.companyName || 'your moving company').trim();
  const url = (item.url || '').trim();
  const score = typeof item.score === 'number' ? item.score : 0;
  const grade = item.grade || 'D';
  const gaps = Array.isArray(item.topGaps) && item.topGaps.length
    ? item.topGaps.slice(0, 3).map((g, i) => `${i + 1}. ${g}`).join('\n')
    : '1. Interactive Moving Cost Estimator\n2. Google MovingCompany Schema\n3. /llms.txt AI Search Readiness';

  const subject = (item.subject || `Quick website scorecard for ${company} (${score}/100) + 3 fast booking fixes`).slice(0, 160);
  const body = (item.body || `Hi ${company} team,

I run Wont Stop Moving (wontstopmoving.com) and just ran a quick 21-point web & AI-search check on ${url || 'your website'}. Your site scored ${score}/100 (Grade ${grade}).

Since shared leads on Angi/Thumbtack average ~$500 per booked move, fixing a few leaks on your own site is usually the cheapest way to capture more direct bookings. Top gaps spotted:

${gaps}

I already generated your custom /llms.txt file (so ChatGPT & Google AI Overviews cite you accurately), your MovingCompany Google schema, and a live preview of an upgraded site with a 30-second moving cost calculator for ${company}.

- 48-Hr Conversion & AI Fix Pack ($149 flat): ${FIX_PACK_LINK}
- Turnkey Moving Website Launch ($499, $0/mo Cloudflare hosting): ${TURNKEY_LINK}

Reply if you'd like me to send over your full 1-page scorecard + preview link for free.

Best,
Jonathan
wontstopmoving.com/audit`).slice(0, 6000);

  return { subject, body };
}

async function sendOne(item: OutreachItem, adminEmail: string) {
  const to = item.to.trim().toLowerCase();
  if (!EMAIL_RE.test(to)) {
    return { to, auditId: item.auditId || null, outcome: 'invalid_email', error: 'Invalid recipient email address.' };
  }

  const db = adminDb();
  const recipientHash = emailRecipientId(to);

  // Respect global email suppressions (bounces, complaints, unsubscribes)
  const suppressed = await db.doc(`emailSuppressions/${recipientHash}`).get();
  if (suppressed.exists) {
    return { to, auditId: item.auditId || null, outcome: 'suppressed', error: 'Recipient is unsubscribed or suppressed.' };
  }

  // Dedupe guard: avoid accidentally emailing the same address twice unless explicit resend=true
  const dedupeRef = db.doc(`siteAuditOutreach/${recipientHash}`);
  const existing = await dedupeRef.get();
  if (existing.exists && !item.resend) {
    return {
      to,
      auditId: item.auditId || null,
      outcome: 'already_sent',
      error: `Already emailed ${to} previously (enable Resend to override).`,
    };
  }

  const token = randomBytes(20).toString('hex');
  await db.doc(`siteAuditOptOut/${token}`).set({
    email: to,
    auditId: item.auditId || null,
    createdAt: FieldValue.serverTimestamp(),
  });
  const unsubscribeUrl = `https://wontstopmoving.com/api/public/site-audit/unsubscribe?t=${token}`;

  const { subject, body } = buildDefaultMessage(item);
  const fullText = `${body}\n\n---\nDon't want website audit emails from Wont Stop Moving? One-click unsubscribe: ${unsubscribeUrl}`;

  const outboxKey = item.resend
    ? `site-audit-outreach:${recipientHash}:${Date.now()}`
    : `site-audit-outreach:${recipientHash}`;

  const { id: outboxId, status } = await enqueueEmail(outboxKey, {
    to,
    subject,
    text: fullText,
    category: 'site_audit_outreach',
    referenceId: item.auditId || recipientHash.slice(0, 16),
    unsubscribeUrl,
  });

  const sentAtIso = new Date().toISOString();
  const writes: Promise<unknown>[] = [
    dedupeRef.set(
      {
        to,
        subject,
        auditId: item.auditId || null,
        companyName: item.companyName || null,
        url: item.url || null,
        score: typeof item.score === 'number' ? item.score : null,
        outboxId,
        status,
        sentBy: adminEmail,
        sentAt: FieldValue.serverTimestamp(),
        sentAtIso,
      },
      { merge: true }
    ),
  ];

  if (isId(item.auditId)) {
    writes.push(
      db.doc(`siteAudits/${item.auditId}`).set(
        {
          contactEmail: to,
          lastOutreachTo: to,
          lastOutreachStatus: status,
          lastOutreachSentAt: sentAtIso,
          lastOutreachOutboxId: outboxId,
        },
        { merge: true }
      )
    );
  }
  await Promise.all(writes);

  return { to, auditId: item.auditId || null, outcome: 'processed', status, outboxId, sentAt: sentAtIso };
}

export async function POST(req: Request) {
  try {
    const actor = await requireRole(req, ['admin']);
    const body = await readJson(req);
    const adminEmail = actor.user.email || actor.user.uid;

    // Batch mode (Auto-Submit selected prospects, capped at 10 per click)
    if (Array.isArray(body.batch)) {
      const items = body.batch.slice(0, MAX_BATCH).map(toItem);
      if (!items.length) throw new HttpError(400, 'Select at least one prospect with an email address.');
      const results = [];
      for (const item of items) {
        results.push(await sendOne(item, adminEmail));
      }
      const sent = results.filter((r) => r.outcome === 'processed' && (r.status === 'sent' || r.status === 'accepted')).length;
      const queued = results.filter((r) => r.outcome === 'processed' && r.status !== 'sent' && r.status !== 'accepted').length;
      const skipped = results.filter((r) => r.outcome !== 'processed').length;
      return NextResponse.json(
        { mode: 'batch', total: results.length, sent, queued, skipped, results },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    // Single mode (Review & Send or 1-Click Send)
    const result = await sendOne(toItem(body), adminEmail);
    if (result.outcome !== 'processed') {
      return NextResponse.json({ error: result.error, ...result }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}

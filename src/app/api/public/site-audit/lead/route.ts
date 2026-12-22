import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/server/firebase-admin';
import { allow, clientIp } from '@/lib/server/rate-limit';
import { errorResponse, readJson } from '@/lib/server/auth';
import { AuditError, normalizeAuditUrl, runSiteAudit } from '@/lib/site-auditor';

export const maxDuration = 30;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Captures a moving company owner's lead from /audit, writes to `quotes` (so it appears
 * immediately in /dashboard/admin/leads) and `siteAuditLeads`, and returns their unlocked
 * starter llms.txt + MovingCompany JSON-LD files.
 */
export async function POST(req: Request) {
  try {
    const ip = clientIp(req);
    if (!allow(`public-site-audit-lead:${ip}`, 10, 60 * 60 * 1000)) {
      return NextResponse.json(
        { error: 'Too many requests. Please wait before requesting another Fix Pack preview.' },
        { status: 429, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const body = await readJson(req);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 160) : '';
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 32) : '';
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';

    if (!EMAIL_RE.test(email)) {
      return NextResponse.json({ error: 'Enter a valid work email address.' }, { status: 400 });
    }
    if (name.length < 2) {
      return NextResponse.json({ error: 'Enter your name or company name.' }, { status: 400 });
    }

    const parsed = normalizeAuditUrl(rawUrl);
    const report = await runSiteAudit({ url: parsed.href });
    const failed = report.checks.filter((c) => !c.pass);

    const db = adminDb();
    const notes = `Site Audit Lead (${report.score}/100 Grade ${report.grade}) — ${report.url} — ${failed.length} gaps: ${failed
      .slice(0, 3)
      .map((c) => c.title)
      .join(', ')}`;

    await Promise.all([
      db.collection('quotes').add({
        name,
        email,
        phone,
        moveSize: 'Site Audit ($149 / $499)',
        pickupAddress: report.url,
        dropoffAddress: report.city,
        status: 'new',
        leadStatus: 'new',
        source: 'site-audit',
        utmSource: 'site-audit',
        auditScore: report.score,
        auditGrade: report.grade,
        specialItems: notes,
        createdAt: FieldValue.serverTimestamp(),
      }),
      db.collection('siteAuditLeads').add({
        name,
        email,
        phone,
        url: report.url,
        companyName: report.companyName,
        city: report.city,
        score: report.score,
        grade: report.grade,
        failedCount: failed.length,
        createdAt: FieldValue.serverTimestamp(),
      }),
    ]);

    return NextResponse.json(
      {
        unlocked: true,
        companyName: report.companyName,
        score: report.score,
        grade: report.grade,
        llmsTxt: report.deliverables.llmsTxt,
        jsonLd: report.deliverables.jsonLd,
        robotsTxt: report.deliverables.robotsTxt,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    if (error instanceof AuditError) return NextResponse.json({ error: error.message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    return errorResponse(error);
  }
}

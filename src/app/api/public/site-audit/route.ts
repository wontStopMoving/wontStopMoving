import { NextResponse } from 'next/server';
import { allow, clientIp } from '@/lib/server/rate-limit';
import { errorResponse, readJson } from '@/lib/server/auth';
import { AuditError, runSiteAudit } from '@/lib/site-auditor';

export const maxDuration = 30;

/**
 * Public, rate-limited moving website grader endpoint powering /audit.
 * Returns the 21-point scorecard while keeping downloadable Fix Pack files gated behind lead unlock.
 */
export async function POST(req: Request) {
  try {
    const ip = clientIp(req);
    if (!allow(`public-site-audit:${ip}`, 10, 60 * 60 * 1000)) {
      return NextResponse.json(
        { error: 'Scan limit reached (10 free audits per hour). Try again shortly or contact our team.' },
        { status: 429, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const body = await readJson(req);
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (!url) {
      return NextResponse.json(
        { error: 'Enter your moving company website URL (e.g., https://yourmovers.com).' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const report = await runSiteAudit({ url });
    return NextResponse.json(
      {
        auditedAt: report.auditedAt,
        url: report.url,
        companyName: report.companyName,
        city: report.city,
        usdot: report.usdot,
        ttfbMs: report.ttfbMs,
        htmlKb: report.htmlKb,
        score: report.score,
        grade: report.grade,
        pillars: report.pillars,
        checks: report.checks,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    if (error instanceof AuditError) return NextResponse.json({ error: error.message }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    return errorResponse(error);
  }
}

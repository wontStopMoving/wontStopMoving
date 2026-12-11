import { NextResponse } from 'next/server';
import { filterMovers, sortMovers, US_STATES } from '@/lib/registry';
import { errorResponse, HttpError, requireRole } from '@/lib/server/auth';
import { adminDb } from '@/lib/server/firebase-admin';
import { enrichmentFor } from '@/lib/server/registry-enrich';
import { loadState } from '@/lib/server/registry-store';
import { matchedFormation, SOS_FREE_STATES, sosSearchUrl } from '@/lib/server/sos';
import { docIdForAudit } from '@/lib/server/site-audit-store';

const PAGE_SIZE = 20;

export interface RegistryProspect {
  dot: string;
  name: string;
  city: string;
  fmcsaAdded: string;
  formed: string | null;
  formationSource: string | null;
  website: string | null;
  audit: { score: number; auditedAt: string; outreachStatus: string | null } | null;
}

export interface RegistryProspectPage {
  rows: RegistryProspect[];
  page: number;
  pages: number;
  total: number;
  formationLookupAvailable: boolean;
  stateRegistryUrl: string;
}

export async function GET(req: Request) {
  try {
    await requireRole(req, ['admin']);
    const params = new URL(req.url).searchParams;
    const state = params.get('state')?.toUpperCase() ?? '';
    if (!US_STATES.includes(state)) throw new HttpError(400, 'Choose a U.S. state or territory.');

    const requestedPage = Number(params.get('page') ?? '1');
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) throw new HttpError(400, 'Invalid page.');

    // Filter by the registry listing. A saved audit or later enrichment may still have a website.
    const movers = sortMovers(filterMovers(await loadState(state), { states: [state], noSite: params.get('site') === 'missing' }), 'newest');
    const total = movers.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(requestedPage, pages);
    const selected = movers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const enrichment = await enrichmentFor(selected.map(mover => mover.dot));
    const candidates = selected.map(mover => {
      const extra = enrichment.get(mover.dot);
      const website = extra?.site || mover.site;
      return {
        mover, website, ...matchedFormation(mover, extra?.sos),
        dotId: docIdForAudit('', mover.dot),
        hostId: website ? docIdForAudit(website) : null,
      };
    });

    const collection = adminDb().collection('siteAudits');
    const ids = new Set(candidates.flatMap(({ dotId, hostId }) => hostId ? [dotId, hostId] : [dotId]));
    const snapshots = ids.size ? await adminDb().getAll(...Array.from(ids, id => collection.doc(id))) : [];
    const audits = new Map(snapshots.map(snap => [snap.id, snap.data()]));
    const rows: RegistryProspect[] = candidates.map(({ mover, website, formed, formationSource, dotId, hostId }) => {
      const hostAudit = hostId ? audits.get(hostId) : undefined;
      const reportedDot = typeof hostAudit?.usdot === 'string' ? hostAudit.usdot.match(/\bUSDOT\s*#?\s*(\d+)/i)?.[1] : undefined;
      const audit = audits.get(dotId) ?? (reportedDot === mover.dot ? hostAudit : undefined);
      return {
        dot: mover.dot,
        name: mover.dba || mover.name,
        city: mover.city,
        fmcsaAdded: mover.added,
        formed,
        formationSource,
        website: audit?.url || website || null,
        audit: audit ? {
          score: Number(audit.score ?? 0),
          auditedAt: String(audit.auditedAt ?? ''),
          outreachStatus: typeof audit.lastOutreachStatus === 'string' ? audit.lastOutreachStatus : null,
        } : null,
      };
    });

    return NextResponse.json({ rows, page, pages, total, formationLookupAvailable: SOS_FREE_STATES.includes(state), stateRegistryUrl: sosSearchUrl(state) } satisfies RegistryProspectPage, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

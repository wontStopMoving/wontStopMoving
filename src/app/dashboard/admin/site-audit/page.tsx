'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Mail,
  Printer,
  SearchCheck,
  Send,
  Sparkles,
  XCircle,
  Zap,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { useAuth } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { RegistryProspects } from './registry-prospects';
import type { AuditDeliverables, MoverSiteConfig, SiteAuditReport } from '@/lib/site-auditor';

type WorkspaceTab = 'scorecard' | 'outreach' | 'deliverables' | 'preview' | 'saved';
type DeliverableKey = Exclude<keyof AuditDeliverables, 'outreachSubject' | 'outreachBody'>;
type FindingFilter = 'all' | 'fail' | 'pass';
type AuditReportWithId = SiteAuditReport & { auditId?: string | null };

interface SavedSiteAudit {
  id: string;
  url: string;
  companyName: string;
  city: string;
  dot: string | null;
  usdot: string;
  contactEmail: string | null;
  score: number;
  grade: SiteAuditReport['grade'];
  failedCount: number;
  topGaps: string[];
  ttfbMs: number;
  auditedAt: string;
  lastOutreachTo: string | null;
  lastOutreachStatus: string | null;
  lastOutreachSentAt: string | null;
}

interface TrackedCompetitorLite {
  id: string;
  name: string;
  website: string;
  location: string;
}

const DELIVERABLE_META: { key: DeliverableKey; label: string; filename: string }[] = [
  { key: 'llmsTxt', label: 'llms.txt', filename: 'llms.txt' },
  { key: 'jsonLd', label: 'MovingCompany Schema', filename: 'moving-company-schema.html' },
  { key: 'robotsTxt', label: 'robots.txt (AI Signals)', filename: 'robots.txt' },
  { key: 'outreachDraft', label: 'Outreach Draft (Review Only)', filename: 'outreach-draft.txt' },
  { key: 'siteConfig', label: 'site.config.json', filename: 'site.config.json' },
];

const SIZE_TABLE = {
  studio: { label: 'Studio / 1-Room', movers: 2, baseHours: 2.5, mult: 1.0 },
  '1br': { label: '1-Bedroom Apt', movers: 2, baseHours: 3.5, mult: 1.0 },
  '2br': { label: '2-Bedroom Home/Apt', movers: 3, baseHours: 4.5, mult: 1.25 },
  '3br': { label: '3-Bedroom Home', movers: 3, baseHours: 6.5, mult: 1.25 },
  '4br': { label: '4+ Bedroom Home', movers: 4, baseHours: 8.5, mult: 1.55 },
  commercial: { label: 'Small Office / Commercial', movers: 3, baseHours: 5.5, mult: 1.3 },
} as const;

type HomeSizeKey = keyof typeof SIZE_TABLE;

function scoreTone(score: number) {
  if (score >= 80) return 'text-emerald-600';
  if (score >= 60) return 'text-amber-600';
  return 'text-red-600';
}

function gradeBadgeClass(grade: SiteAuditReport['grade']) {
  if (grade === 'A' || grade === 'B') return 'bg-emerald-100 text-emerald-800 hover:bg-emerald-100';
  if (grade === 'C') return 'bg-amber-100 text-amber-800 hover:bg-amber-100';
  return 'bg-red-100 text-red-800 hover:bg-red-100';
}

function TemplateUpgradePreview({ config }: { config: MoverSiteConfig }) {
  const [sizeKey, setSizeKey] = useState<HomeSizeKey>('2br');
  const [miles, setMiles] = useState(15);
  const [stairs, setStairs] = useState<'ground' | 'stairs1' | 'stairs3'>('ground');
  const [packing, setPacking] = useState(false);

  const estimate = useMemo(() => {
    const size = SIZE_TABLE[sizeKey];
    const accessExtra = stairs === 'ground' ? 0 : stairs === 'stairs1' ? 0.5 : 1.25;
    const travelHours = miles <= 20 ? 0.5 : Number((miles / 38).toFixed(1));
    const minHours = Number((size.baseHours + accessExtra + travelHours).toFixed(1));
    const maxHours = Number((minHours + 1.0).toFixed(1));
    const effectiveRate = Math.round(config.hourlyRate * size.mult);
    const packingFee = packing ? 165 : 0;
    const mileageFee = miles > 30 ? Math.round((miles - 30) * 1.85) : 0;
    const low = Math.round(minHours * effectiveRate + packingFee + mileageFee);
    const high = Math.round(maxHours * effectiveRate + packingFee + mileageFee);
    return { size, minHours, maxHours, effectiveRate, low, high };
  }, [sizeKey, miles, stairs, packing, config.hourlyRate]);

  return (
    <div className="rounded-xl border bg-white overflow-hidden shadow-sm">
      <div className="bg-slate-900 text-slate-100 px-5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
        <span>{config.usdot ? `${config.usdot} · Licensed & Insured` : 'Licensed & Insured Moving Services'}</span>
        <span className="font-bold text-amber-300">
          {config.phone ? `Call ${config.phone}` : config.email}
        </span>
      </div>

      <div className="border-b px-6 py-4 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div>
          <p className="font-black text-lg text-slate-900 leading-tight">{config.companyName}</p>
          <p className="text-xs text-muted-foreground">Serving {config.city}</p>
        </div>
        <div className="flex items-center gap-3 text-xs font-semibold text-slate-600">
          <span>Cost Estimator</span>
          <span>Services</span>
          <span>Service Areas</span>
          <Badge className="bg-teal-700 text-white hover:bg-teal-700">Get Instant Quote</Badge>
        </div>
      </div>

      <div className="p-6 lg:p-8 bg-gradient-to-b from-teal-50/70 to-white grid lg:grid-cols-2 gap-8 items-start">
        <div className="space-y-4">
          <Badge className="bg-teal-100 text-teal-900 hover:bg-teal-100">
            No Hidden Stair Fees · Refundable 48-Hr Deposit
          </Badge>
          <h2 className="text-3xl font-black tracking-tight text-slate-900 leading-tight">
            Licensed {config.city} Movers with Transparent Pricing
          </h2>
          <p className="text-sm text-slate-600">
            Skip shared lead sites and endless follow-up spam. Get an honest ballpark estimate in 30 seconds, lock in your crew online, and move with verified professionals.
          </p>
          <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
            <li>Transparent <strong>${config.hourlyRate}/hr</strong> 2-mover crew + equipped 26ft truck</li>
            <li><strong>${config.deposit}</strong> booking deposit credited 100% toward your final bill</li>
            <li>Full cargo protection, wardrobe boxes, and COI available on request</li>
          </ul>
          <div className="flex flex-wrap gap-2 pt-2">
            {config.serviceAreas.map((area) => (
              <span key={area} className="text-xs font-semibold px-3 py-1 rounded-full bg-white border text-slate-700">
                Movers in {area}
              </span>
            ))}
          </div>
        </div>

        <Card className="border-slate-300 shadow-md">
          <CardHeader className="pb-3 flex flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">30-Second Moving Cost Estimator</CardTitle>
            <Badge className="bg-amber-100 text-amber-900 hover:bg-amber-100">Live Preview</Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              <span>Home / Office Size</span>
              <select
                value={sizeKey}
                onChange={(e) => setSizeKey(e.target.value as HomeSizeKey)}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal"
              >
                {Object.entries(SIZE_TABLE).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label} ({v.movers} movers · ~{v.baseHours} hrs)
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              <span>Distance Between Locations: <strong>{miles} miles</strong></span>
              <input
                type="range"
                min={2}
                max={150}
                value={miles}
                onChange={(e) => setMiles(Number(e.target.value))}
                className="w-full accent-teal-700"
              />
            </label>

            <label className="block space-y-1 text-xs font-semibold text-slate-700">
              <span>Access / Stairs</span>
              <select
                value={stairs}
                onChange={(e) => setStairs(e.target.value as 'ground' | 'stairs1' | 'stairs3')}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-normal"
              >
                <option value="ground">Ground Floor / Elevator (+0 hrs)</option>
                <option value="stairs1">1–2 Flights of Stairs (+0.5 hrs)</option>
                <option value="stairs3">3+ Flights / Long Carry (+1.25 hrs)</option>
              </select>
            </label>

            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input type="checkbox" checked={packing} onChange={(e) => setPacking(e.target.checked)} />
              <span>Add Full Packing &amp; Materials (+$165 flat)</span>
            </label>

            <div className="border-t pt-3 flex items-baseline justify-between gap-2">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold">
                  Estimated Total Range
                </p>
                <p className="text-2xl font-black text-slate-900 tabular-nums">
                  ${estimate.low.toLocaleString()} – ${estimate.high.toLocaleString()}
                </p>
              </div>
              <div className="text-right text-xs">
                <p className="font-bold text-teal-700">
                  {estimate.size.movers} Movers (${estimate.effectiveRate}/hr)
                </p>
                <p className="text-muted-foreground">~{estimate.minHours} – {estimate.maxHours} hrs</p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Preview only — ready to deploy as a $499 turnkey site with Stripe Checkout deposit (${config.deposit}).
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function AdminSiteAuditPage() {
  const auth = useAuth();
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<AuditReportWithId | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('saved');
  const [findingFilter, setFindingFilter] = useState<FindingFilter>('all');
  const [deliverableKey, setDeliverableKey] = useState<DeliverableKey>('llmsTxt');
  const [copied, setCopied] = useState(false);
  const [visitors, setVisitors] = useState(400);
  const [avgMove, setAvgMove] = useState(1200);
  const [competitors, setCompetitors] = useState<TrackedCompetitorLite[]>([]);
  const [savedAudits, setSavedAudits] = useState<SavedSiteAudit[]>([]);

  // Outreach send state (Review & Send + 1-Click Auto-Send + Batch)
  const [sendTo, setSendTo] = useState('');
  const [sendSubject, setSendSubject] = useState('');
  const [sendBody, setSendBody] = useState('');
  const [allowResend, setAllowResend] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendNotice, setSendNotice] = useState('');
  const [sendError, setSendError] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const loadSavedAudits = useCallback(() => {
    void apiFetch<{ audits?: SavedSiteAudit[] }>(auth, '/api/admin/site-audit')
      .then((d) => setSavedAudits(d.audits || []))
      .catch(() => {
        // Ignore transient history read issues
      });
  }, [auth]);

  const hydrateComposer = useCallback((res: AuditReportWithId) => {
    setSendTo(res.contactEmail || '');
    setSendSubject(res.deliverables.outreachSubject);
    setSendBody(res.deliverables.outreachBody);
    setAllowResend(false);
    setSendNotice('');
    setSendError('');
  }, []);

  const runAudit = useCallback(
    async (payload: { url: string; dot?: string; companyName?: string; email?: string }) => {
      setLoading(true);
      setError('');
      try {
        const res = await apiFetch<AuditReportWithId>(auth, '/api/admin/site-audit', payload);
        setReport(res);
        hydrateComposer(res);
        setTab('scorecard');
        loadSavedAudits();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Site audit failed.');
      } finally {
        setLoading(false);
      }
    },
    [auth, loadSavedAudits, hydrateComposer]
  );

  // Auto-audit query params (?url=...&dot=...&name=...&email=...) from FMCSA Registry; otherwise show real Saved Audits queue
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialUrl = params.get('url');
    const initialDot = params.get('dot') || undefined;
    const initialName = params.get('name') || undefined;
    const initialEmail = params.get('email') || undefined;
    if (initialUrl) {
      setUrlInput(initialUrl);
      void runAudit({ url: initialUrl, dot: initialDot, companyName: initialName, email: initialEmail });
    }
    loadSavedAudits();
    void apiFetch<{ competitors?: TrackedCompetitorLite[] }>(auth, '/api/admin/competitors')
      .then((d) => {
        const withSites = (d.competitors || []).filter((c) => c.website && /^https?:\/\//i.test(c.website));
        setCompetitors(withSites.slice(0, 8));
      })
      .catch(() => {
        // Optional helper list; ignore if unavailable
      });
  }, [auth, runAudit, loadSavedAudits]);

  const sendOutreachSingle = useCallback(
    async (opts: {
      to: string;
      subject?: string;
      body?: string;
      auditId?: string | null;
      companyName?: string;
      url?: string;
      score?: number;
      grade?: string;
      topGaps?: string[];
      resend?: boolean;
    }) => {
      setSending(true);
      setSendNotice('');
      setSendError('');
      try {
        const res = await apiFetch<{ status: string; to: string; outboxId: string }>(
          auth,
          '/api/admin/site-audit/send',
          {
            to: opts.to.trim(),
            subject: opts.subject,
            body: opts.body,
            auditId: opts.auditId || undefined,
            companyName: opts.companyName,
            url: opts.url,
            score: opts.score,
            grade: opts.grade,
            topGaps: opts.topGaps,
            resend: opts.resend === true,
          }
        );
        setSendNotice(`Outreach email to ${res.to} processed (status: ${res.status}). Logged in Admin → Emails.`);
        loadSavedAudits();
      } catch (err) {
        setSendError(err instanceof Error ? err.message : 'Could not send outreach email.');
      } finally {
        setSending(false);
      }
    },
    [auth, loadSavedAudits]
  );

  const sendBatchSelected = useCallback(async () => {
    const rows = savedAudits.filter((r) => selectedIds.includes(r.id) && r.contactEmail);
    if (!rows.length) {
      setSendError('Select at least one saved audit that has a contact email.');
      return;
    }
    setSending(true);
    setSendNotice('');
    setSendError('');
    try {
      const res = await apiFetch<{ sent: number; queued: number; skipped: number; total: number }>(
        auth,
        '/api/admin/site-audit/send',
        {
          batch: rows.slice(0, 10).map((r) => ({
            auditId: r.id,
            to: r.contactEmail,
            companyName: r.companyName,
            url: r.url,
            score: r.score,
            grade: r.grade,
            topGaps: r.topGaps,
          })),
        }
      );
      setSendNotice(
        `Batch complete (${res.total} processed): ${res.sent} sent, ${res.queued} queued, ${res.skipped} skipped (already sent or suppressed).`
      );
      setSelectedIds([]);
      loadSavedAudits();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Batch send failed.');
    } finally {
      setSending(false);
    }
  }, [auth, savedAudits, selectedIds, loadSavedAudits]);

  const readyToBatch = useMemo(
    () => savedAudits.filter((r) => r.contactEmail && !r.lastOutreachSentAt),
    [savedAudits]
  );

  const filteredChecks = useMemo(() => {
    if (!report) return [];
    if (findingFilter === 'fail') return report.checks.filter((c) => !c.pass);
    if (findingFilter === 'pass') return report.checks.filter((c) => c.pass);
    return report.checks;
  }, [report, findingFilter]);

  const roi = useMemo(() => {
    if (!report) return { missedBookings: 0, lostDollars: 0 };
    const scoreGap = Math.max(0, 92 - report.score) / 100;
    const missedBookings = Math.max(0, Math.round(visitors * 0.032 * scoreGap));
    return { missedBookings, lostDollars: missedBookings * avgMove };
  }, [report, visitors, avgMove]);

  const activeDeliverableText = useMemo(() => {
    if (!report) return '';
    if (deliverableKey === 'siteConfig') {
      return JSON.stringify(report.deliverables.siteConfig, null, 2);
    }
    return report.deliverables[deliverableKey];
  }, [report, deliverableKey]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeDeliverableText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('Could not copy to clipboard — select and copy from the box below.');
    }
  };

  const handleDownload = () => {
    const meta = DELIVERABLE_META.find((m) => m.key === deliverableKey);
    const blob = new Blob([activeDeliverableText], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = meta?.filename || 'deliverable.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const passedCount = report ? report.checks.filter((c) => c.pass).length : 0;
  const failedCount = report ? report.checks.length - passedCount : 0;

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <SearchCheck className="h-6 w-6 text-accent" />
            <h1 className="text-3xl font-bold tracking-tight">Site Audit</h1>
          </div>
          <p className="text-muted-foreground max-w-2xl">
            Audit any moving company website across 21 conversion, FMCSA trust, local SEO, and AI-readiness checks—then export a $149 Fix Pack or preview a $499 turnkey site upgrade.
          </p>
        </div>
        {report && (
          <div className="flex flex-wrap gap-2 print:hidden">
            {report.mode === 'live' && sendTo && (
              <Button
                disabled={sending}
                onClick={() =>
                  void sendOutreachSingle({
                    to: sendTo,
                    subject: report.deliverables.outreachSubject,
                    body: report.deliverables.outreachBody,
                    auditId: report.auditId,
                    companyName: report.companyName,
                    url: report.url,
                    score: report.score,
                    grade: report.grade,
                  })
                }
                className="gap-2 bg-teal-700 hover:bg-teal-800"
              >
                <Zap className="h-4 w-4" />
                {sending ? 'Sending…' : `1-Click Send (${sendTo})`}
              </Button>
            )}
            <Button variant="secondary" onClick={() => setTab('outreach')} className="gap-2">
              <Mail className="h-4 w-4" />
              Review &amp; Send Email
            </Button>
            <Button variant="outline" onClick={() => window.print()} className="gap-2">
              <Printer className="h-4 w-4" />
              Print / Save PDF
            </Button>
          </div>
        )}
      </div>

      {/* URL Scanner Bar */}
      <Card className="bg-white print:hidden">
        <CardContent className="p-5 space-y-4">
          <form method="post"
            className="flex flex-wrap gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!urlInput.trim()) {
                setError('Enter a moving company website URL or click one of the quick-scan chips below.');
                return;
              }
              void runAudit({ url: urlInput.trim() });
            }}
          >
            <Input
              className="flex-1 min-w-[260px]"
              placeholder="https://example-movers.com"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              aria-label="Moving company website URL"
            />
            <Button type="submit" disabled={loading} className="gap-2">
              <SearchCheck className="h-4 w-4" />
              {loading ? 'Scanning…' : 'Run 21-Point Audit'}
            </Button>
          </form>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-muted-foreground">Our Sites:</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading}
              onClick={() => {
                setUrlInput('https://wontstopmoving.com');
                void runAudit({ url: 'https://wontstopmoving.com' });
              }}
            >
              wontstopmoving.com
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading}
              onClick={() => {
                setUrlInput('https://amovingservice.com');
                void runAudit({ url: 'https://amovingservice.com' });
              }}
            >
              amovingservice.com
            </Button>
            <Button asChild type="button" size="sm" variant="outline" className="ml-auto">
              <Link href="/dashboard/admin/movers">Browse FMCSA Mover Registry →</Link>
            </Button>
          </div>

          {competitors.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs pt-2 border-t">
              <span className="font-semibold text-muted-foreground">Tracked Competitors:</span>
              {competitors.map((c) => (
                <Button
                  key={c.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 border"
                  disabled={loading}
                  onClick={() => {
                    setUrlInput(c.website);
                    void runAudit({ url: c.website });
                  }}
                >
                  {c.name}
                </Button>
              ))}
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </p>
          )}
        </CardContent>
      </Card>

      <RegistryProspects />

      {/* Outreach Status Banners */}
      {sendNotice && (
        <p role="status" className="text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2.5 flex items-center justify-between gap-2 print:hidden">
          <span>{sendNotice}</span>
          <Link href="/dashboard/admin/emails" className="underline text-xs font-bold shrink-0">
            Open Admin → Emails
          </Link>
        </p>
      )}
      {sendError && (
        <p role="alert" className="text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 print:hidden">
          {sendError}
        </p>
      )}

      {/* Workspace Tabs */}
      <div className="flex flex-wrap gap-2 print:hidden" role="tablist" aria-label="Site audit views">
        {report && (
          <>
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'scorecard'}
              variant={tab === 'scorecard' ? 'default' : 'outline'}
              onClick={() => setTab('scorecard')}
            >
              Scorecard &amp; Findings ({report.score}/100)
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'outreach'}
              variant={tab === 'outreach' ? 'default' : 'outline'}
              onClick={() => setTab('outreach')}
              className="gap-1.5"
            >
              <Send className="h-4 w-4" />
              Send Outreach
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'deliverables'}
              variant={tab === 'deliverables' ? 'default' : 'outline'}
              onClick={() => setTab('deliverables')}
            >
              $149 Fix Pack Deliverables
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={tab === 'preview'}
              variant={tab === 'preview' ? 'default' : 'outline'}
              onClick={() => setTab('preview')}
              className="gap-1.5"
            >
              <Sparkles className="h-4 w-4" />
              $499 Upgraded Site Preview
            </Button>
          </>
        )}
        <Button
          type="button"
          role="tab"
          aria-selected={tab === 'saved'}
          variant={tab === 'saved' ? 'default' : 'outline'}
          onClick={() => setTab('saved')}
        >
          Saved Audits ({savedAudits.length})
        </Button>
      </div>

      {report && tab === 'scorecard' && (
            <div className="space-y-6">
              {/* Top Scorecard + Pillars + ROI */}
              <div className="grid lg:grid-cols-3 gap-6">
                <Card className="bg-white">
                  <CardContent className="p-6 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="secondary">Live Scan (HTTP {report.httpStatus || 200})</Badge>
                      <Badge className={gradeBadgeClass(report.grade)}>Grade {report.grade}</Badge>
                    </div>
                    <div>
                      <h2 className="text-xl font-black leading-tight">{report.companyName}</h2>
                      <a
                        href={report.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-muted-foreground hover:underline inline-flex items-center gap-1 break-all mt-0.5"
                      >
                        {report.url}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    </div>
                    <div className="py-3 text-center rounded-xl bg-slate-50 border">
                      <p className={`text-5xl font-black tabular-nums ${scoreTone(report.score)}`}>{report.score}</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        out of 100 · {passedCount} / {report.checks.length} checks passed
                      </p>
                    </div>
                    <dl className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3 rounded-lg">
                      <div>
                        <dt className="text-muted-foreground uppercase">City</dt>
                        <dd className="font-semibold mt-0.5">{report.city}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground uppercase">USDOT</dt>
                        <dd className="font-semibold mt-0.5">{report.usdot}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground uppercase">Response</dt>
                        <dd className="font-semibold mt-0.5">{report.ttfbMs} ms</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground uppercase">HTML Size</dt>
                        <dd className="font-semibold mt-0.5">{report.htmlKb} KB</dd>
                      </div>
                    </dl>
                  </CardContent>
                </Card>

                <div className="lg:col-span-2 space-y-6">
                  <Card className="bg-white">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg">4-Pillar Score Breakdown</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {Object.values(report.pillars).map((pillar) => {
                        const pct = Math.round((pillar.earned / pillar.max) * 100);
                        return (
                          <div key={pillar.label} className="space-y-1.5">
                            <div className="flex justify-between text-sm font-semibold tabular-nums">
                              <span>{pillar.label}</span>
                              <span>
                                {pillar.earned} / {pillar.max} pts ({pct}%)
                              </span>
                            </div>
                            <Progress value={pct} className="h-2.5" />
                          </div>
                        );
                      })}
                    </CardContent>
                  </Card>

                  <Card className="bg-white">
                    <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                      <CardTitle className="text-lg">Estimated Monthly Revenue Leakage</CardTitle>
                      <Badge className="bg-amber-100 text-amber-900 hover:bg-amber-100">Sales ROI Tool</Badge>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <p className="text-xs text-muted-foreground">
                        Shared leads on Angi/Thumbtack average ~$500 per booked move. Adjust assumptions to illustrate the payback of a $149 Fix Pack or $499 website upgrade.
                      </p>
                      <div className="grid sm:grid-cols-2 gap-4 text-xs print:hidden">
                        <label className="space-y-1">
                          <span>Monthly Website Visitors: <strong>{visitors.toLocaleString()}</strong></span>
                          <input
                            type="range"
                            min={100}
                            max={2000}
                            step={50}
                            value={visitors}
                            onChange={(e) => setVisitors(Number(e.target.value))}
                            className="w-full accent-accent"
                          />
                        </label>
                        <label className="space-y-1">
                          <span>Avg Move Value: <strong>${avgMove.toLocaleString()}</strong></span>
                          <input
                            type="range"
                            min={500}
                            max={4000}
                            step={100}
                            value={avgMove}
                            onChange={(e) => setAvgMove(Number(e.target.value))}
                            className="w-full accent-accent"
                          />
                        </label>
                      </div>
                      <div className="grid sm:grid-cols-3 gap-3">
                        <div className="rounded-lg border bg-slate-50 p-3">
                          <p className="text-xs text-muted-foreground">Est. Missed Bookings</p>
                          <p className="text-xl font-black text-red-600 tabular-nums">{roi.missedBookings} / mo</p>
                        </div>
                        <div className="rounded-lg border bg-slate-50 p-3">
                          <p className="text-xs text-muted-foreground">Est. Monthly Leakage</p>
                          <p className="text-xl font-black text-red-600 tabular-nums">${roi.lostDollars.toLocaleString()}</p>
                        </div>
                        <div className="rounded-lg border bg-slate-50 p-3">
                          <p className="text-xs text-muted-foreground">$149 Fix Pack Payback</p>
                          <p className="text-xl font-black text-emerald-700 tabular-nums">
                            {roi.missedBookings >= 1 ? `${(avgMove / 149).toFixed(1)}× on 1 move` : 'Already strong'}
                          </p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>

              {/* 21-Point Findings */}
              <Card className="bg-white">
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                  <div>
                    <CardTitle className="text-lg">21-Point Findings</CardTitle>
                    <p className="text-xs text-muted-foreground mt-0.5">Click any finding to inspect diagnosis and fix.</p>
                  </div>
                  <div className="flex gap-2 print:hidden">
                    <Button size="sm" variant={findingFilter === 'all' ? 'default' : 'outline'} onClick={() => setFindingFilter('all')}>
                      All ({report.checks.length})
                    </Button>
                    <Button size="sm" variant={findingFilter === 'fail' ? 'default' : 'outline'} onClick={() => setFindingFilter('fail')}>
                      Failed ({failedCount})
                    </Button>
                    <Button size="sm" variant={findingFilter === 'pass' ? 'default' : 'outline'} onClick={() => setFindingFilter('pass')}>
                      Passed ({passedCount})
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  {filteredChecks.map((check) => (
                    <details
                      key={check.id}
                      open={!check.pass && check.impact === 'High'}
                      className="rounded-lg border bg-white px-4 py-3"
                    >
                      <summary className="cursor-pointer list-none flex flex-wrap items-center gap-2.5 text-sm font-semibold">
                        {check.pass ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        ) : (
                          <XCircle className="h-4 w-4 text-red-600 shrink-0" />
                        )}
                        <span>{check.title}</span>
                        <span className="ml-auto text-xs font-medium text-muted-foreground">
                          {check.impact} Impact · {check.pass ? check.weight : 0}/{check.weight} pts
                        </span>
                      </summary>
                      <div className="mt-2 pl-6 space-y-2 text-sm text-muted-foreground">
                        <p>{check.detail}</p>
                        {!check.pass && (
                          <p className="rounded-md bg-teal-50 border-l-4 border-teal-700 px-3 py-2 text-teal-950 text-xs">
                            <strong>Fix:</strong> {check.fix}
                          </p>
                        )}
                      </div>
                    </details>
                  ))}
                </CardContent>
              </Card>
            </div>
          )}

          {report && tab === 'outreach' && (
            <Card className="bg-white">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                <div>
                  <CardTitle className="text-lg">Send Scorecard Outreach — {report.companyName}</CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Sends via your Wont Stop Moving outbox (Zoho/SES) with automatic suppression checks, duplicate-send protection, and one-click unsubscribe.
                  </p>
                </div>
                <Button
                  type="button"
                  disabled={sending || !sendTo.trim()}
                  onClick={() =>
                    void sendOutreachSingle({
                      to: sendTo,
                      subject: report.deliverables.outreachSubject,
                      body: report.deliverables.outreachBody,
                      auditId: report.auditId,
                      companyName: report.companyName,
                      url: report.url,
                      score: report.score,
                      grade: report.grade,
                      resend: allowResend,
                    })
                  }
                  className="gap-1.5 bg-teal-700 hover:bg-teal-800"
                >
                  <Zap className="h-4 w-4" />
                  {sending ? 'Sending…' : 'Auto-Send Default Email'}
                </Button>
              </CardHeader>
              <CardContent className="space-y-4">
                <form method="post"
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!sendTo.trim()) {
                      setSendError('Enter the prospect’s email address first.');
                      return;
                    }
                    void sendOutreachSingle({
                      to: sendTo,
                      subject: sendSubject,
                      body: sendBody,
                      auditId: report.auditId,
                      companyName: report.companyName,
                      url: report.url,
                      score: report.score,
                      grade: report.grade,
                      resend: allowResend,
                    });
                  }}
                >
                  <div className="grid sm:grid-cols-2 gap-4">
                    <label className="block space-y-1 text-xs font-semibold">
                      <span>Recipient Email {report.contactEmail ? '(Auto-detected)' : '(Enter manually)'}</span>
                      <Input
                        type="email"
                        required
                        placeholder="owner@movingcompany.com"
                        value={sendTo}
                        onChange={(e) => setSendTo(e.target.value)}
                      />
                    </label>
                    <label className="block space-y-1 text-xs font-semibold">
                      <span>Subject Line</span>
                      <Input
                        required
                        value={sendSubject}
                        onChange={(e) => setSendSubject(e.target.value)}
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs font-semibold">
                    <span>Email Body (Includes your live $149 &amp; $499 Stripe Payment Links; one-click unsubscribe is appended automatically)</span>
                    <Textarea
                      rows={13}
                      required
                      value={sendBody}
                      onChange={(e) => setSendBody(e.target.value)}
                      className="font-mono text-xs leading-relaxed"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t">
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowResend}
                        onChange={(e) => setAllowResend(e.target.checked)}
                      />
                      <span>Allow resending if this address was already emailed before</span>
                    </label>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSendSubject(report.deliverables.outreachSubject);
                          setSendBody(report.deliverables.outreachBody);
                        }}
                      >
                        Reset to Default
                      </Button>
                      <Button type="submit" disabled={sending} className="gap-1.5">
                        <Send className="h-4 w-4" />
                        {sending ? 'Sending…' : 'Review & Send Email'}
                      </Button>
                    </div>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          {report && tab === 'deliverables' && (
            <Card className="bg-white">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                <div>
                  <CardTitle className="text-lg">Auto-Generated Fix Pack for {report.companyName}</CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Draft outreach is never sent automatically—review and approve before sending.
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => void handleCopy()} className="gap-1.5">
                    <Copy className="h-4 w-4" />
                    {copied ? 'Copied!' : 'Copy File'}
                  </Button>
                  <Button size="sm" onClick={handleDownload} className="gap-1.5">
                    <Download className="h-4 w-4" />
                    Download
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap gap-2">
                  {DELIVERABLE_META.map((item) => (
                    <Button
                      key={item.key}
                      type="button"
                      size="sm"
                      variant={deliverableKey === item.key ? 'default' : 'outline'}
                      onClick={() => setDeliverableKey(item.key)}
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
                <pre className="rounded-xl bg-slate-950 text-slate-100 p-4 text-xs overflow-x-auto max-h-[440px] leading-relaxed">
                  <code>{activeDeliverableText}</code>
                </pre>
              </CardContent>
            </Card>
          )}

          {report && tab === 'preview' && <TemplateUpgradePreview config={report.deliverables.siteConfig} />}

          {tab === 'saved' && (
            <Card className="bg-white">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
                <div>
                  <CardTitle className="text-lg">Saved Moving Website Audits (Lowest Score First)</CardTitle>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Use <strong>1-Click Send</strong> or check up to 10 ready prospects and click <strong>Auto-Submit Selected</strong>—or click <strong>Review</strong> to edit before sending.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={readyToBatch.length === 0}
                    onClick={() =>
                      setSelectedIds(
                        selectedIds.length === Math.min(readyToBatch.length, 10)
                          ? []
                          : readyToBatch.slice(0, 10).map((r) => r.id)
                      )
                    }
                  >
                    {selectedIds.length > 0 ? 'Clear Selection' : `Select Ready (${Math.min(readyToBatch.length, 10)})`}
                  </Button>
                  <Button
                    size="sm"
                    disabled={sending || selectedIds.length === 0}
                    onClick={() => void sendBatchSelected()}
                    className="gap-1.5 bg-teal-700 hover:bg-teal-800"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    {sending ? 'Sending…' : `Auto-Submit Selected (${selectedIds.length})`}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-0 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      <th className="p-3 w-8"></th>
                      <th className="p-3 font-medium">Company</th>
                      <th className="p-3 font-medium">Score</th>
                      <th className="p-3 font-medium">Contact Email</th>
                      <th className="p-3 font-medium">Outreach</th>
                      <th className="p-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedAudits.map((row) => {
                      const canBatch = Boolean(row.contactEmail && !row.lastOutreachSentAt);
                      const checked = selectedIds.includes(row.id);
                      return (
                        <tr key={row.id} className="border-b last:border-0 hover:bg-slate-50">
                          <td className="p-3">
                            <input
                              type="checkbox"
                              disabled={!canBatch}
                              checked={checked}
                              aria-label={`Select ${row.companyName}`}
                              onChange={(e) =>
                                setSelectedIds((prev) =>
                                  e.target.checked
                                    ? [...prev, row.id].slice(0, 10)
                                    : prev.filter((id) => id !== row.id)
                                )
                              }
                            />
                          </td>
                          <td className="p-3">
                            <p className="font-bold text-primary">{row.companyName}</p>
                            <p className="text-xs text-muted-foreground">
                              {row.city} · {row.url.replace(/^https?:\/\//, '')}
                              {row.dot ? ` · DOT ${row.dot}` : ''}
                            </p>
                          </td>
                          <td className="p-3">
                            <Badge className={gradeBadgeClass(row.grade)}>
                              {row.score}/100 ({row.grade})
                            </Badge>
                          </td>
                          <td className="p-3 text-xs">
                            {row.contactEmail || <span className="text-muted-foreground">Not detected</span>}
                          </td>
                          <td className="p-3 text-xs">
                            {row.lastOutreachSentAt ? (
                              <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                                {row.lastOutreachStatus || 'Sent'} ✓
                              </Badge>
                            ) : row.contactEmail ? (
                              <Badge variant="outline">Ready</Badge>
                            ) : (
                              <span className="text-muted-foreground">Needs email</span>
                            )}
                          </td>
                          <td className="p-3 text-right">
                            <div className="flex justify-end gap-1.5">
                              {row.contactEmail && !row.lastOutreachSentAt && (
                                <Button
                                  size="sm"
                                  disabled={sending}
                                  className="h-7 text-xs bg-teal-700 hover:bg-teal-800"
                                  onClick={() =>
                                    void sendOutreachSingle({
                                      auditId: row.id,
                                      to: row.contactEmail!,
                                      companyName: row.companyName,
                                      url: row.url,
                                      score: row.score,
                                      grade: row.grade,
                                      topGaps: row.topGaps,
                                    })
                                  }
                                >
                                  1-Click Send
                                </Button>
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                className="h-7 text-xs"
                                disabled={loading}
                                onClick={async () => {
                                  setUrlInput(row.url);
                                  await runAudit({
                                    url: row.url,
                                    dot: row.dot || undefined,
                                    companyName: row.companyName,
                                    email: row.contactEmail || undefined,
                                  });
                                  setTab('outreach');
                                }}
                              >
                                Review
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                disabled={loading}
                                onClick={() => {
                                  setUrlInput(row.url);
                                  void runAudit({
                                    url: row.url,
                                    dot: row.dot || undefined,
                                    companyName: row.companyName,
                                    email: row.contactEmail || undefined,
                                  });
                                }}
                              >
                                Re-Audit
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {savedAudits.length === 0 && (
                      <tr>
                        <td colSpan={6} className="p-6 text-center text-muted-foreground">
                          No live website audits saved yet. Scan any mover URL above or click &ldquo;Audit&rdquo; in Mover Registry.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
    </div>
  );
}

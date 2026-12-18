'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  Copy,
  Lock,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import type { AuditCheck, AuditPillarKey, AuditPillarSummary } from '@/lib/site-auditor';

interface PublicAuditResponse {
  auditedAt: string;
  url: string;
  companyName: string;
  city: string;
  usdot: string;
  ttfbMs: number;
  htmlKb: number;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  pillars: Record<AuditPillarKey, AuditPillarSummary>;
  checks: AuditCheck[];
}

interface UnlockedFiles {
  llmsTxt: string;
  jsonLd: string;
  robotsTxt: string;
}

const FIX_PACK_URL =
  process.env.NEXT_PUBLIC_STRIPE_FIX_PACK_URL || 'https://buy.stripe.com/8x2eVfejMbS7eUB7i6cV201';
const TURNKEY_SITE_URL =
  process.env.NEXT_PUBLIC_STRIPE_TURNKEY_SITE_URL || 'https://buy.stripe.com/3cI8wR2B46xNfYF8macV202';

function gradeBadgeClass(grade: PublicAuditResponse['grade']) {
  if (grade === 'A' || grade === 'B') return 'bg-emerald-100 text-emerald-800 hover:bg-emerald-100';
  if (grade === 'C') return 'bg-amber-100 text-amber-800 hover:bg-amber-100';
  return 'bg-red-100 text-red-800 hover:bg-red-100';
}

export default function PublicSiteAuditPage() {
  const [url, setUrl] = useState('');
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState<PublicAuditResponse | null>(null);

  const [leadName, setLeadName] = useState('');
  const [leadEmail, setLeadEmail] = useState('');
  const [leadPhone, setLeadPhone] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [unlocked, setUnlocked] = useState<UnlockedFiles | null>(null);
  const [copiedKey, setCopiedKey] = useState('');

  async function handleScan(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) {
      setError('Enter your moving company website URL (e.g., yourmovers.com).');
      return;
    }
    setScanning(true);
    setError('');
    setUnlocked(null);
    try {
      const res = await fetch('/api/public/site-audit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not audit that website.');
      setReport(data as PublicAuditResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not audit that website.');
    } finally {
      setScanning(false);
    }
  }

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!report) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await fetch('/api/public/site-audit/lead', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: leadName.trim(),
          email: leadEmail.trim(),
          phone: leadPhone.trim(),
          url: report.url,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not unlock files.');
      setUnlocked({ llmsTxt: data.llmsTxt, jsonLd: data.jsonLd, robotsTxt: data.robotsTxt });
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : 'Could not unlock files.');
    } finally {
      setUnlocking(false);
    }
  }

  async function copySnippet(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1500);
    } catch {
      // ignore
    }
  }

  const failedChecks = report ? report.checks.filter((c) => !c.pass) : [];

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-slate-900 text-white border-b border-white/10">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <Link href="/" className="font-black text-lg tracking-tight">
            Wont Stop <span className="text-amber-400">Moving</span>
          </Link>
          <div className="flex items-center gap-3 text-sm">
            <Link href="/movers" className="text-slate-300 hover:text-white">Mover Directory</Link>
            <Link href="/contact" className="text-slate-300 hover:text-white">Contact</Link>
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-10 space-y-8">
        {/* Hero Scanner */}
        <section className="rounded-2xl bg-white border shadow-sm p-6 sm:p-10 space-y-6">
          <div className="space-y-3 max-w-3xl">
            <Badge className="bg-teal-100 text-teal-900 hover:bg-teal-100">
              Free 21-Point Moving Website &amp; AI-Readiness Grader
            </Badge>
            <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900">
              Stop Paying $500/Move to Shared Lead Sites. Grade Your Own Website in 5 Seconds.
            </h1>
            <p className="text-slate-600">
              Check your moving company website for quote-funnel friction, USDOT trust signals, local Google SEO, and AI search readiness (<code>llms.txt</code> + <code>MovingCompany</code> schema for ChatGPT, Claude, and Google AI Overviews).
            </p>
          </div>

          <form method="post" onSubmit={handleScan} className="flex flex-wrap gap-3">
            <Input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://your-moving-company.com"
              className="flex-1 min-w-[260px] h-12 text-base"
              aria-label="Your moving company website URL"
            />
            <Button type="submit" disabled={scanning} size="lg" className="h-12 px-6 gap-2">
              <SearchCheck className="h-5 w-5" />
              {scanning ? 'Scanning Website…' : 'Grade My Website Free'}
            </Button>
          </form>

          {error && (
            <p role="alert" className="text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
              {error}
            </p>
          )}
        </section>

        {/* Results */}
        {report && (
          <div className="space-y-6">
            <div className="grid md:grid-cols-3 gap-6">
              <Card className="bg-white">
                <CardContent className="p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Overall Score</span>
                    <Badge className={gradeBadgeClass(report.grade)}>Grade {report.grade}</Badge>
                  </div>
                  <div className="text-center py-4 rounded-xl bg-slate-50 border">
                    <p className="text-5xl font-black text-slate-900 tabular-nums">{report.score}</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      out of 100 · {failedChecks.length} booking/SEO gaps found
                    </p>
                  </div>
                  <div className="text-xs space-y-1 text-muted-foreground">
                    <p className="font-bold text-slate-900 text-sm">{report.companyName}</p>
                    <p className="break-all">{report.url}</p>
                    <p>Response: {report.ttfbMs} ms · Size: {report.htmlKb} KB</p>
                  </div>
                </CardContent>
              </Card>

              <Card className="md:col-span-2 bg-white">
                <CardHeader className="pb-3">
                  <CardTitle className="text-lg">4-Pillar Moving Revenue Breakdown</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {Object.values(report.pillars).map((p) => {
                    const pct = Math.round((p.earned / p.max) * 100);
                    return (
                      <div key={p.label} className="space-y-1.5">
                        <div className="flex justify-between text-sm font-semibold tabular-nums">
                          <span>{p.label}</span>
                          <span>{p.earned} / {p.max} pts ({pct}%)</span>
                        </div>
                        <Progress value={pct} className="h-2.5" />
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </div>

            {/* Key Findings */}
            <Card className="bg-white">
              <CardHeader>
                <CardTitle className="text-lg">Your 21-Point Audit Breakdown</CardTitle>
              </CardHeader>
              <CardContent className="grid sm:grid-cols-2 gap-3">
                {report.checks.map((c) => (
                  <div key={c.id} className="rounded-lg border p-3.5 space-y-1">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      {c.pass ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-600 shrink-0" />
                      )}
                      <span>{c.title}</span>
                    </div>
                    <p className="text-xs text-muted-foreground pl-6">{c.detail}</p>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Lead Capture Unlock Box */}
            <Card className="bg-slate-900 text-white border-slate-800">
              <CardContent className="p-6 sm:p-8 space-y-5">
                {!unlocked ? (
                  <>
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-300">
                        <Lock className="h-4 w-4" />
                        Free Instant Starter Kit
                      </div>
                      <h2 className="text-2xl font-black">
                        Unlock Your Custom <code>llms.txt</code> + Google <code>MovingCompany</code> Schema
                      </h2>
                      <p className="text-sm text-slate-300 max-w-2xl">
                        Enter your work email to reveal copy-paste AI search and Google schema files tailored to <strong>{report.companyName}</strong>.
                      </p>
                    </div>
                    <form method="post" onSubmit={handleUnlock} className="grid sm:grid-cols-4 gap-3">
                      <Input
                        required
                        placeholder="Your name"
                        value={leadName}
                        onChange={(e) => setLeadName(e.target.value)}
                        className="bg-white text-slate-900"
                      />
                      <Input
                        required
                        type="email"
                        placeholder="you@movingcompany.com"
                        value={leadEmail}
                        onChange={(e) => setLeadEmail(e.target.value)}
                        className="bg-white text-slate-900"
                      />
                      <Input
                        type="tel"
                        placeholder="Phone (optional)"
                        value={leadPhone}
                        onChange={(e) => setLeadPhone(e.target.value)}
                        className="bg-white text-slate-900"
                      />
                      <Button type="submit" disabled={unlocking} className="bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold">
                        {unlocking ? 'Unlocking…' : 'Unlock Files Free'}
                      </Button>
                    </form>
                    {unlockError && <p className="text-sm text-red-300">{unlockError}</p>}
                  </>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 text-emerald-300 font-bold">
                      <ShieldCheck className="h-5 w-5" />
                      Starter Files Unlocked for {report.companyName}
                    </div>
                    {([
                      ['llmsTxt', 'llms.txt (Place in site root)', unlocked.llmsTxt],
                      ['jsonLd', 'MovingCompany JSON-LD Schema (Paste inside <head>)', unlocked.jsonLd],
                      ['robotsTxt', 'robots.txt (AI Search Content-Signal)', unlocked.robotsTxt],
                    ] as const).map(([key, title, code]) => (
                      <div key={key} className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-200">{title}</span>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void copySnippet(key, code)}
                            className="h-7 text-xs gap-1"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            {copiedKey === key ? 'Copied!' : 'Copy'}
                          </Button>
                        </div>
                        <pre className="text-xs text-slate-300 overflow-x-auto max-h-56">
                          <code>{code}</code>
                        </pre>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* Productized Offers ($149 Fix Pack / $499 Turnkey Site) */}
        <section className="grid md:grid-cols-2 gap-6">
          <Card className="bg-white">
            <CardHeader>
              <div className="flex items-baseline justify-between">
                <CardTitle>48-Hour Conversion &amp; AI Fix Pack</CardTitle>
                <span className="text-2xl font-black text-teal-700">$149</span>
              </div>
              <p className="text-xs text-muted-foreground">One-time flat fee · 1 direct booking pays for it 3× over</p>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2 text-sm text-slate-700 list-disc pl-5">
                <li>Custom <code>llms.txt</code> + <code>robots.txt</code> Cloudflare Content-Signals</li>
                <li>Google <code>MovingCompany</code> JSON-LD Schema installed/delivered</li>
                <li>USDOT/MC trust bar &amp; mobile tap-to-call conversion fixes</li>
                <li>Prioritized 1-page PDF scorecard + 48-hour delivery</li>
              </ul>
              <Button asChild className="w-full gap-2">
                <a href={FIX_PACK_URL} target={FIX_PACK_URL.startsWith('http') ? '_blank' : undefined} rel="noreferrer">
                  Order $149 Fix Pack
                  <ArrowRight className="h-4 w-4" />
                </a>
              </Button>
            </CardContent>
          </Card>

          <Card className="bg-white border-teal-600 ring-1 ring-teal-600/20">
            <CardHeader>
              <div className="flex items-baseline justify-between">
                <CardTitle className="flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-teal-700" />
                  Turnkey Moving Website Launch
                </CardTitle>
                <span className="text-2xl font-black text-teal-700">$499</span>
              </div>
              <p className="text-xs text-muted-foreground">Hosted at $0/month on Cloudflare Pages · No agency lock-in</p>
            </CardHeader>
            <CardContent className="space-y-4">
              <ul className="space-y-2 text-sm text-slate-700 list-disc pl-5">
                <li>Complete high-converting static site scoring 95+/100</li>
                <li>Built-in 30-second interactive Moving Cost &amp; Crew Estimator</li>
                <li>Local SEO city pages + FMCSA/USDOT trust bar + Stripe deposit link</li>
                <li>Optional $49/mo Care &amp; Monthly Re-Audit plan</li>
              </ul>
              <Button asChild className="w-full gap-2 bg-teal-700 hover:bg-teal-800">
                <a href={TURNKEY_SITE_URL} target={TURNKEY_SITE_URL.startsWith('http') ? '_blank' : undefined} rel="noreferrer">
                  Launch $499 Turnkey Site
                  <ArrowRight className="h-4 w-4" />
                </a>
              </Button>
            </CardContent>
          </Card>
        </section>
      </main>
    </div>
  );
}

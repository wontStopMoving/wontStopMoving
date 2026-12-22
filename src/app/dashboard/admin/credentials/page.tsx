'use client';

import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { BACKGROUND_STATUSES, INSURANCE_STATUSES, type BackgroundStatus, type InsuranceCheck, type InsuranceStatus, type Issue, type MoverProfile } from '@/lib/mover-profile';

type Mover = { uid: string; insurance: { status: InsuranceStatus; certificate: string | null; checkedAt: string | null }; name: string; email: string; status: string; stripeReady: boolean; profile: MoverProfile & { backgroundConsentAt: string | null }; issues: Issue[]; blocking: boolean };

function Credentials() {
  const auth = useAuth();
  const [movers, setMovers] = useState<Mover[] | null>(null);
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    try { setMovers((await apiFetch<{ movers: Mover[] }>(auth, '/api/admin/credentials')).movers); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Could not load.'); }
  }, [auth]);
  useEffect(() => { void load(); }, [load]);
  // Links from the approvals page name a mover, who isn't on the page until the list loads.
  const loaded = movers !== null;
  useEffect(() => { if (loaded) document.getElementById(window.location.hash.slice(1))?.scrollIntoView(); }, [loaded]);
  const record = async (uid: string, result: { backgroundStatus: BackgroundStatus } | { insurance: InsuranceCheck | null }) => {
    try { await apiFetch(auth, '/api/admin/credentials', { uid, ...result }); setNotice('Saved.'); await load(); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'That didn’t work.'); }
  };
  const blocked = (movers || []).filter(m => m.blocking).length;
  const waiting = (movers || []).filter(m => m.insurance.status === 'waiting').length;
  return (
    <div className="p-4 sm:p-8 space-y-6 max-w-5xl">
      <div>
        <h1 className="text-3xl font-black text-primary uppercase">Mover credentials</h1>
        <p className="text-muted-foreground">License, insurance and background checks for every mover. Movers keep these up to date themselves; record background check results here after ordering them with your screening provider.</p>
        <p className="text-muted-foreground mt-2">To check insurance, open the certificate and compare it with the policy details the mover entered. Customers see “Verified Insured” only after you mark it as checked, and only until the policy expires or the mover changes something.</p>
        {movers && <p className="font-bold mt-2">{blocked} of {movers.length} movers have something blocking new jobs · {waiting} insurance certificate{waiting === 1 ? '' : 's'} to check</p>}
      </div>
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {!movers ? <p>Loading…</p> : <ul className="space-y-3">{movers.map(m => (
        <li key={m.uid} id={`mover-${m.uid}`} className="bg-white rounded-xl p-4 space-y-2 scroll-mt-24">
          <div className="flex flex-wrap justify-between gap-2">
            <div>
              <p className="font-bold">{m.name || m.email} {m.blocking ? <Badge className="bg-red-100 text-red-800 border-none">blocked</Badge> : <Badge className="bg-green-100 text-green-800 border-none">ready</Badge>}</p>
              <p className="text-xs text-muted-foreground">{m.email} · {m.status}{m.profile.usdot ? ` · USDOT ${m.profile.usdot}` : ''} · payouts {m.stripeReady ? 'ready' : 'not set up'}</p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              Background check
              <select aria-label={`Background check for ${m.name}`} className="h-9 rounded-md border px-2 text-sm bg-white" value={m.profile.backgroundStatus} onChange={e => void record(m.uid, { backgroundStatus: e.target.value as BackgroundStatus })}>
                {(Object.keys(BACKGROUND_STATUSES) as BackgroundStatus[]).map(s => <option key={s} value={s}>{BACKGROUND_STATUSES[s]}</option>)}
              </select>
            </label>
          </div>
          <Insurance mover={m} onRecord={insurance => void record(m.uid, { insurance })} />
          {m.issues.length > 0 && <ul className="text-xs list-disc pl-5">{m.issues.map(i => <li key={i.field + i.message} className={i.blocking ? 'text-red-700' : 'text-amber-700'}>{i.message}</li>)}</ul>}
        </li>
      ))}</ul>}
    </div>
  );
}

/** The certificate next to what the mover typed in, and the button that says they match. */
function Insurance({ mover: { name, email, profile: p, insurance }, onRecord }: { mover: Mover; onRecord: (check: InsuranceCheck | null) => void }) {
  const { status, certificate } = insurance;
  const who = name || email;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-slate-50 p-3 text-sm">
      <p><b>Insurance:</b> {p.insuranceCarrier || 'no company entered'} · policy {p.policyNumber || 'not entered'} · expires {p.insuranceExpires || 'not entered'}</p>
      {certificate && <a href={certificate} target="_blank" rel="noopener noreferrer" className="font-bold text-accent underline">View certificate</a>}
      <span className={status === 'checked' ? 'text-green-700' : 'text-amber-800'}>{INSURANCE_STATUSES[status]}{status === 'checked' && insurance.checkedAt ? ` on ${new Date(insurance.checkedAt).toLocaleDateString()}` : ''}</span>
      {status === 'waiting' && certificate && p.insuranceCarrier && p.policyNumber && p.insuranceExpires && (
        <Button size="sm" variant="outline" aria-label={`Mark insurance as checked for ${who}`} onClick={() => onRecord({ carrier: p.insuranceCarrier, policyNumber: p.policyNumber, expires: p.insuranceExpires, certificate })}>Mark as checked</Button>
      )}
      {status === 'checked' && <Button size="sm" variant="ghost" aria-label={`Undo the insurance check for ${who}`} onClick={() => onRecord(null)}>Undo</Button>}
    </div>
  );
}

export default function AdminCredentialsPage() { return <Credentials />; }

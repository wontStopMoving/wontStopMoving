'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { FILING_SOURCES } from '@/lib/state-filings';
import { US_STATES } from '@/lib/registry';
import type { RegistryProspect, RegistryProspectPage } from '@/app/api/admin/site-audit/prospects/route';

type FormationResult = Pick<RegistryProspect, 'formed' | 'formationSource'>;

export function RegistryProspects() {
  const auth = useAuth();
  const [state, setState] = useState('');
  const [noRegistrySite, setNoRegistrySite] = useState(false);
  const [newestFormations, setNewestFormations] = useState(false);
  const [matchedOnly, setMatchedOnly] = useState(false);
  const source = FILING_SOURCES[state];
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<RegistryProspectPage | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [checking, setChecking] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, FormationResult | { error: string }>>({});

  useEffect(() => {
    if (!state) return;
    let current = true;
    const params = new URLSearchParams({ state, page: String(page), site: noRegistrySite ? 'missing' : 'all' });
    if (matchedOnly) params.set('filings', 'matched');
    if (newestFormations) params.set('sort', 'formation');
    void apiFetch<RegistryProspectPage>(auth, `/api/admin/site-audit/prospects?${params}`)
      .then(data => { if (current) setResult(data); })
      .catch(err => { if (current) setError(err instanceof Error ? err.message : 'Could not load registry prospects.'); });
    return () => { current = false; };
  }, [auth, state, noRegistrySite, newestFormations, matchedOnly, page, retry]);

  function clearResults() {
    setResult(null);
    setError('');
  }

  async function checkFormation(dot: string) {
    const key = `${state}:${dot}`;
    setChecking(key);
    try {
      const filing = await apiFetch<FormationResult>(auth, `/api/admin/registry/${encodeURIComponent(dot)}?state=${state}`, { action: 'formation' });
      setChecks(previous => ({ ...previous, [key]: filing }));
    } catch (error) {
      setChecks(previous => ({ ...previous, [key]: { error: error instanceof Error ? error.message : 'State registry lookup failed.' } }));
    } finally {
      setChecking(null);
    }
  }

  return (
    <Card className="print:hidden">
      <CardHeader>
        <CardTitle>Mover outreach prospects</CardTitle>
        <p className="text-sm text-muted-foreground">Browse likely movers by state. FMCSA dates show when carriers joined the federal registry. State formation dates come from business filings matched by name.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm">
            State
            <select className="rounded-md border bg-background px-3 py-2" value={state} onChange={event => {
              setState(event.target.value);
              setNewestFormations(false);
              setMatchedOnly(false);
              setPage(1);
              clearResults();
            }}>
              <option value="">Choose a state</option>
              {US_STATES.map(code => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={noRegistrySite} onChange={event => {
              setNoRegistrySite(event.target.checked);
              setPage(1);
              clearResults();
            }} />
            No website in mover registry
          </label>
          {source && (result?.filingsImportedAt || (!result && (newestFormations || matchedOnly))) && <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={newestFormations} onChange={event => {
                setNewestFormations(event.target.checked);
                setPage(1);
                clearResults();
              }} />
              Newest state formations first
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={matchedOnly} onChange={event => {
                setMatchedOnly(event.target.checked);
                setPage(1);
                clearResults();
              }} />
              Only movers with matched formation dates
            </label>
          </>}
        </div>
        {error && (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button size="sm" variant="outline" onClick={() => {
              clearResults();
              setRetry(value => value + 1);
            }}>Retry</Button>
          </div>
        )}
        {state && !result && !error && <p role="status" className="text-sm text-muted-foreground">Loading registry prospects…</p>}
        {result && <p role="status" className="text-sm text-muted-foreground">{result.total.toLocaleString()} matching movers</p>}
        {result && source && (
          <p className="text-sm text-muted-foreground">
            {result.filingsImportedAt ? <>
              {result.matchedFormations} domestic formation dates matched by legal name on {result.filingsImportedAt.slice(0, 10)} using data from{' '}
              <a className="underline" href={source.url} target="_blank" rel="noopener noreferrer">{source.name}</a>
              {state === 'IA' && <> (<a className="underline" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)</>}.
              {result.formationLookupAvailable && ' The automatic search covers moving-related names. Check other names individually.'}
            </> : 'State filing data is unavailable. Showing newest FMCSA records first.'}
          </p>
        )}
        {result && state === 'VA' && (
          <p className="text-sm text-muted-foreground">
            Virginia’s historical LLC and corporation records may omit newer filings. Check the current state registry before outreach.
          </p>
        )}
        {result && <a className="text-sm underline" href={result.stateRegistryUrl} target="_blank" rel="noopener noreferrer">Search the {state} business registry</a>}
        {!!result?.rows.length && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b">
                  <tr>
                    <th scope="col" className="p-2">Mover</th>
                    <th scope="col" className="p-2">FMCSA added</th>
                    <th scope="col" className="p-2">State formation</th>
                    <th scope="col" className="p-2">Website</th>
                    <th scope="col" className="p-2">Saved audit</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map(row => {
                    const key = `${state}:${row.dot}`;
                    const lookup = checks[key];
                    const error = lookup && 'error' in lookup ? lookup.error : null;
                    const filing = lookup && 'formed' in lookup ? lookup : row;
                    return (
                    <tr key={row.dot} className="border-b align-top">
                      <td className="p-2">
                        <Link className="font-semibold underline" href={`/dashboard/admin/movers?dot=${encodeURIComponent(row.dot)}&state=${state}`}>{row.name}</Link>
                        <p className="text-xs text-muted-foreground">{row.city}, {state} · USDOT {row.dot}</p>
                      </td>
                      <td className="p-2 whitespace-nowrap">{row.fmcsaAdded || 'Unknown'}</td>
                      <td className="min-w-36 p-2">
                        {filing.formed ? <>
                          <p className="whitespace-nowrap">{filing.formed}</p>
                          {filing.formationSource && <p className="text-xs text-muted-foreground">{filing.formationSource}</p>}
                        </> : lookup && !error ? <p role="status" className="text-xs text-muted-foreground">No confirmed formation date</p>
                          : result.formationLookupAvailable ? <>
                            {error && <p role="alert" className="mb-1 text-xs text-destructive">{error}</p>}
                            <Button size="sm" variant="outline" disabled={checking !== null} aria-label={`Check state filing for ${row.name}`} onClick={() => void checkFormation(row.dot)}>
                              {checking === key ? 'Checking…' : 'Check state filing'}
                            </Button>
                          </> : 'Unknown'}
                      </td>
                      <td className="p-2 break-all">{row.website || 'No known website'}</td>
                      <td className="p-2">
                        {row.audit ? (
                          <>
                            <p>{row.audit.score}/100 · {row.audit.auditedAt.slice(0, 10)}</p>
                            {row.audit.outreachStatus && <p className="text-xs text-muted-foreground">Outreach: {row.audit.outreachStatus}</p>}
                          </>
                        ) : 'Needs review'}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {result.pages > 1 && (
              <div className="flex items-center gap-3 text-sm">
                <Button size="sm" variant="outline" disabled={result.page === 1} onClick={() => {
                  setPage(result.page - 1);
                  clearResults();
                }}>Previous</Button>
                <span>Page {result.page} of {result.pages}</span>
                <Button size="sm" variant="outline" disabled={result.page === result.pages} onClick={() => {
                  setPage(result.page + 1);
                  clearResults();
                }}>Next</Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

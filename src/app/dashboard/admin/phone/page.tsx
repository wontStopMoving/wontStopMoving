'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useAuth } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PhoneIncoming, PhoneMissed, ShieldOff, MessageSquare, PhoneCall } from 'lucide-react';

type Item = { id: string; kind: string; phone: string; body: string; mediaCount: number; status: string; choice: string | null; knownName: string | null; knownRole: string | null; callerName: string | null; queueSeconds: number | null; blocked: boolean; spamRestored: boolean; createdAt: string | null; answeredAt: string | null };
type CallerDetails = { account: { name: string; role: string } | null; callerName: string | null };
const STATUS: Record<string, { label: string; tone: string }> = {
  answered: { label: 'Answered', tone: 'bg-green-100 text-green-800' },
  ringing: { label: 'Ringing', tone: 'bg-blue-100 text-blue-800' },
  menu: { label: 'In menu', tone: 'bg-slate-100 text-slate-700' },
  missed: { label: 'Missed: call back', tone: 'bg-red-100 text-red-800' },
  caller_hung_up: { label: 'Hung up on hold: call back', tone: 'bg-amber-100 text-amber-800' },
  likely_spam: { label: 'No key pressed (likely spam)', tone: 'bg-slate-100 text-slate-500' },
  restored: { label: 'Restored: call back', tone: 'bg-amber-100 text-amber-800' },
  blocked: { label: 'Blocked', tone: 'bg-slate-200 text-slate-600' },
};
const CHOICE: Record<string, string> = { booking: 'Book a move', dispatch: 'Provider dispatch', support: 'Customer support' };
const pretty = (p: string) => { const d = p.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p || 'Unknown'; };
const FILTERS = [['callback', 'Call back'], ['calls', 'Calls'], ['texts', 'Texts'], ['spam', 'Spam & blocked'], ['all', 'All']] as const;
type Filter = typeof FILTERS[number][0];

const isSpam = (item: Item) => item.status === 'likely_spam' && !item.spamRestored;
const needsCallback = (item: Item) => item.kind === 'call' && !item.blocked &&
  (item.spamRestored || item.status === 'missed' || item.status === 'caller_hung_up');

function matchesFilter(item: Item, filter: Filter) {
  switch (filter) {
    case 'callback': return needsCallback(item);
    case 'calls': return item.kind === 'call' && !isSpam(item);
    case 'texts': return item.kind === 'sms';
    case 'spam': return isSpam(item) || item.status === 'blocked' || item.blocked;
    case 'all': return true;
  }
}

function CallerInfo({ item }: { item: Item }) {
  const auth = useAuth();
  const [details, setDetails] = useState<CallerDetails | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    apiFetch<CallerDetails>(auth, `/api/admin/phone?itemId=${encodeURIComponent(item.id)}`)
      .then(result => { if (!cancelled) setDetails(result); })
      .catch(() => { if (!cancelled) setError('Could not look up this number. Close the dialog and try again.'); });
    return () => { cancelled = true; };
  }, [auth, item.id]);

  if (error) return <p role="alert" className="text-sm text-red-700">{error}</p>;
  if (!details) return <p role="status" className="text-sm">Looking up caller…</p>;

  return <dl className="space-y-3 text-sm">
    <div>
      <dt className="font-semibold">Matching account</dt>
      <dd>{details.account ? [details.account.name, details.account.role].filter(Boolean).join(' · ') : 'No account found for this number.'}</dd>
    </div>
    {details.callerName && <div>
      <dt className="font-semibold">Caller ID name</dt>
      <dd>{details.callerName}</dd>
    </div>}
  </dl>;
}

/** Business phone call log and text inbox (#159, #182). */
export default function AdminPhonePage() {
  const auth = useAuth();
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('callback');
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const load = useCallback(async () => { try { setItems((await apiFetch<{ items: Item[] }>(auth, '/api/admin/phone')).items); setError(''); } catch (e) { setError(e instanceof Error ? e.message : 'Could not load the phone log.'); } }, [auth]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30000); return () => clearInterval(t); }, [load]);
  const shown = useMemo(() => items.filter(item => matchesFilter(item, filter)), [items, filter]);

  async function update(item: Item, action: 'block' | 'unblock' | 'restore-spam') {
    if (action === 'block' && !confirm(`Block ${pretty(item.phone)}? Their calls will be rejected.`)) return;
    setBusy(true);
    setAnnouncement('');
    try {
      const body = action === 'restore-spam' ? { action, itemId: item.id } : { action, phone: item.phone };
      await apiFetch(auth, '/api/admin/phone', body);
      await load();
      if (action === 'restore-spam') setAnnouncement(`Call from ${pretty(item.phone)} removed from spam.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work.');
    } finally {
      setBusy(false);
    }
  }
  return <main className="space-y-5 max-w-4xl">
    <h1 className="text-3xl font-bold">Business phone</h1>
    <p className="text-sm text-muted-foreground">Calls and texts to {'1-888-741-MOVE'}, newest first. Missed and restored calls show under Call back. Refreshes every 30 seconds.</p>
    <div className="flex flex-wrap gap-2">{FILTERS.map(([value, label]) => <Button key={value} size="sm" aria-pressed={filter === value} variant={filter === value ? 'default' : 'outline'} onClick={() => setFilter(value)}>{label} ({items.filter(item => matchesFilter(item, value)).length})</Button>)}<Button size="sm" variant="ghost" onClick={() => void load()}>Refresh</Button></div>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    <p role="status" className="sr-only">{announcement}</p>
    {!shown.length && !error && <p className="text-muted-foreground">Nothing here.</p>}
    {shown.map(item => { const st = STATUS[item.spamRestored ? 'restored' : item.status] || { label: item.status, tone: 'bg-slate-100 text-slate-700' }; return <article key={item.id} className={`border rounded-xl bg-white p-4 space-y-2 ${needsCallback(item) ? 'border-red-300' : ''}`}>
      <div className="flex flex-wrap items-center gap-2">
        {item.kind === 'sms' ? <MessageSquare className="h-4 w-4" /> : needsCallback(item) ? <PhoneMissed className="h-4 w-4 text-red-600" /> : <PhoneIncoming className="h-4 w-4" />}
        <h2 className="font-bold">{item.phone ? <Dialog>
          <DialogTrigger asChild><button type="button" className="underline underline-offset-4">{pretty(item.phone)}</button></DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Caller information</DialogTitle>
              <DialogDescription>{pretty(item.phone)}</DialogDescription>
            </DialogHeader>
            <CallerInfo item={item} />
          </DialogContent>
        </Dialog> : 'Unknown caller'}</h2>
        {(item.knownName || item.callerName) && <span className="text-sm text-muted-foreground">{item.knownName || item.callerName}{item.knownRole ? ` (${item.knownRole})` : ''}</span>}
        {item.kind === 'call' && <Badge className={`${st.tone} border-none`}>{st.label}</Badge>}
        {item.choice && <Badge variant="outline">{CHOICE[item.choice] || item.choice}</Badge>}
        {item.blocked && <Badge variant="secondary">Blocked</Badge>}
      </div>
      <p className="text-xs text-muted-foreground">{item.createdAt ? new Date(item.createdAt).toLocaleString() : ''}{item.queueSeconds ? ` · waited ${item.queueSeconds}s` : ''}{item.kind === 'sms' && item.status ? ` · ${item.status}` : ''}</p>
      {item.body && <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p>}
      {item.mediaCount > 0 && <p className="text-sm">Contains {item.mediaCount} media attachment(s). View them securely in Twilio.</p>}
      <div className="flex flex-wrap gap-2">
        {item.phone && <>
          <Button asChild size="sm"><a href={`tel:${item.phone}`}><PhoneCall className="h-3.5 w-3.5 mr-1" />Call back</a></Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void update(item, item.blocked ? 'unblock' : 'block')}><ShieldOff className="h-3.5 w-3.5 mr-1" />{item.blocked ? 'Unblock' : 'Block number'}</Button>
        </>}
        {item.kind === 'call' && isSpam(item) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void update(item, 'restore-spam')}>Remove from spam</Button>}
      </div>
    </article>; })}
  </main>;
}

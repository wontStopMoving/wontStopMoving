'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { MOVE_PRICING } from '@/lib/pricing';

type QuoteFields = {
  name?: unknown;
  moveDate?: unknown;
  moveSize?: unknown;
  pickupAddress?: unknown;
  dropoffAddress?: unknown;
  pickupZip?: unknown;
  dropoffZip?: unknown;
  pickupAccess?: unknown;
  dropoffAccess?: unknown;
  additionalStops?: unknown;
  specialItems?: unknown;
  estimatedMiles?: unknown;
};

function clean(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function QuoteRequestSummary({ quote, details, submitted }: {
  quote: QuoteFields;
  details?: QuoteFields;
  submitted?: string;
}) {
  const { toast } = useToast();
  const draftField = useRef<HTMLTextAreaElement>(null);
  const [editedDraft, setEditedDraft] = useState<string | null>(null);

  const read = (key: keyof QuoteFields) => clean(quote[key]) || clean(details?.[key]);
  const moveSize = read('moveSize');
  const fields = [
    { label: 'Move date', value: read('moveDate'), question: 'What date would you like to move, or are your dates flexible?' },
    { label: 'Pickup', value: read('pickupAddress'), zip: read('pickupZip'), question: 'What is the full pickup address, including any unit number?' },
    { label: 'Drop-off', value: read('dropoffAddress'), zip: read('dropoffZip'), question: 'What is the full drop-off address, including any unit number?' },
    // Older quotes have no distance saved.
    ...(quote.estimatedMiles === undefined ? [] : [{ label: 'Distance', value: typeof quote.estimatedMiles === 'number' ? `About ${quote.estimatedMiles.toLocaleString()} road miles` : '', question: 'We don’t know the distance of your move. Are both ZIP codes right?' }]),
    { label: 'Pickup access', value: read('pickupAccess'), question: 'Are there stairs or an elevator at pickup? If there are stairs, how many flights?' },
    { label: 'Drop-off access', value: read('dropoffAccess'), question: 'Are there stairs or an elevator at drop-off? If there are stairs, how many flights?' },
    { label: 'Inventory and special items', value: read('specialItems'), question: 'Could you share a short list of large items and anything that needs special handling?' },
  ];
  const missing = fields.filter(field => !field.value);
  const firstName = read('name').split(/\s+/)[0];
  const draft = editedDraft ?? [
    firstName ? `Hi ${firstName},` : 'Hi there,',
    'Thanks for requesting a quote from Wont Stop Moving.',
    missing.length
      ? ['Could you confirm the following so we can review your move?', ...missing.map(field => `- ${field.question}`)].join('\n')
      : 'We have the details you shared and will follow up with next steps.',
    'Thanks,\nWont Stop Moving',
  ].join('\n\n');

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      toast({ title: 'Reply copied' });
    } catch {
      draftField.current?.focus();
      draftField.current?.select();
      toast({ title: 'Copy the selected reply with your keyboard or device menu.' });
    }
  };

  return (
    <Card className="border-none shadow-sm">
      <CardHeader>
        <CardTitle><h2>Quote request summary</h2></CardTitle>
        {submitted && <p className="text-sm text-muted-foreground">Submitted {submitted}</p>}
      </CardHeader>
      <CardContent className="space-y-6">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {fields.map(({ label, value, zip }) => (
            <div key={label} className="min-w-0">
              <dt className="text-sm font-semibold">{label}</dt>
              <dd className="whitespace-pre-line break-words text-sm">
                {value || <>
                  {zip && <span className="mr-2">ZIP {zip}</span>}
                  <span className="font-medium text-amber-800">Needs confirmation</span>
                </>}
              </dd>
            </div>
          ))}
          {moveSize && <div>
            <dt className="text-sm font-semibold">Move size</dt>
            <dd className="break-words text-sm">{Object.hasOwn(MOVE_PRICING, moveSize) ? MOVE_PRICING[moveSize].description : moveSize}</dd>
          </div>}
          <div className="min-w-0">
            <dt className="text-sm font-semibold">Additional stops</dt>
            <dd className="whitespace-pre-line break-words text-sm">{read('additionalStops') || 'None listed'}</dd>
          </div>
        </dl>

        <div className="space-y-3 border-t pt-4">
          <Label htmlFor="quote-reply-draft">Reply draft</Label>
          <Textarea id="quote-reply-draft" ref={draftField} rows={10} value={draft} onChange={event => setEditedDraft(event.target.value)} />
          <Button type="button" variant="outline" disabled={!draft.trim()} onClick={copyDraft}>Copy reply</Button>
        </div>
      </CardContent>
    </Card>
  );
}

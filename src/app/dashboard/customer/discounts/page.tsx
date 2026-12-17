"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BadgePercent, CheckCircle2, Clock, Upload, XCircle } from "lucide-react";
import { CustomerLayout } from "@/components/layout/customer-layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useAuth, useUser } from "@/firebase";
import { apiFetch } from "@/lib/api-client";
import { DISCOUNT_PROOF_MAX_BYTES, DISCOUNT_TYPES, type DiscountType } from "@/lib/discount-verification";
import { useToast } from "@/hooks/use-toast";

type Verification = {
  type: DiscountType;
  status: "pending" | "approved" | "rejected";
  expiresAt: number | null;
  submittedAt: number | null;
  reviewedAt: number | null;
  rejectionReason: string | null;
  active: boolean;
  canRetryUpload: boolean;
} | null;

const date = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : "");

export default function CustomerDiscountsPage() {
  const auth = useAuth();
  const { user } = useUser();
  const { toast } = useToast();
  const [verification, setVerification] = useState<Verification | undefined>(undefined);
  const [type, setType] = useState<DiscountType>("student");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    apiFetch<{ verification: Verification }>(auth, "/api/discounts/verification")
      .then(r => { setVerification(r.verification); if (r.verification) setType(r.verification.type); })
      .catch(() => setVerification(null));
  }, [auth]);
  useEffect(() => { if (user) load(); }, [user, load]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((type !== "military" && !file) || !auth.currentUser) return;
    if (type !== "military" && file && file.size > DISCOUNT_PROOF_MAX_BYTES) {
      toast({ variant: "destructive", title: "That file is too large", description: "Upload one under 10 MB." });
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set("type", type);
      if (type !== "military" && file) form.set("file", file);
      const res = await fetch("/api/discounts/verification", {
        method: "POST",
        headers: { Authorization: `Bearer ${await auth.currentUser.getIdToken()}` },
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Upload failed.");
      toast(type === "military"
        ? { title: "In-person check requested", description: "Contact us to arrange your check." }
        : { title: "Proof sent", description: "We’ll review it, usually within one business day." });
      setFile(null);
      load();
    } catch (err) {
      toast({ variant: "destructive", title: "Couldn’t send the request", description: err instanceof Error ? err.message : "" });
    } finally {
      setBusy(false);
    }
  };

  const canUpload = verification !== undefined && !verification?.active &&
    (verification?.status !== "pending" || verification.canRetryUpload);

  return (
    <CustomerLayout>
      <div className="max-w-2xl mx-auto space-y-6">
        <div>
          <h1 className="text-3xl font-black text-primary uppercase flex items-center gap-2"><BadgePercent className="h-7 w-7" /> Discounts</h1>
          <p className="text-muted-foreground mt-1">
            Students, military members and veterans, and seniors 62 and older get 5% off a move. Once verified, select your discount on each quote to apply it at checkout.
          </p>
        </div>

        {verification === undefined ? <p>Loading…</p> : verification && (
          <Card role="status">
            <CardContent className="pt-6 flex gap-3 items-start">
              {verification.active ? <CheckCircle2 className="h-6 w-6 text-green-600 shrink-0" /> :
                verification.status === "pending" ? <Clock className="h-6 w-6 text-amber-600 shrink-0" /> :
                <XCircle className="h-6 w-6 text-red-600 shrink-0" />}
              <div className="space-y-1">
                {verification.active && <>
                  <p className="font-bold">{DISCOUNT_TYPES[verification.type].label} discount verified</p>
                  <p className="text-sm text-muted-foreground">5% comes off when you pay for a quote{verification.expiresAt ? `, until ${date(verification.expiresAt)}` : ""}.</p>
                  <Link href="/dashboard/customer/quotes" className="text-sm font-bold text-accent underline">Go to my quotes</Link>
                </>}
                {verification.status === "pending" && <>
                  <p className="font-bold">{verification.type === "military" ? "In-person check requested" : verification.canRetryUpload ? "Proof upload incomplete" : `We’re reviewing your ${DISCOUNT_TYPES[verification.type].label.toLowerCase()} proof`}</p>
                  {verification.type === "military" && <Link className="text-sm font-semibold underline" href="/contact">Contact us to arrange your check</Link>}
                  <p className="text-sm text-muted-foreground">Sent {date(verification.submittedAt)}. We usually review within one business day. You can replace the document below if you sent the wrong one.</p>
                </>}
                {verification.status === "rejected" && <>
                  <p className="font-bold">We couldn’t verify that document</p>
                  {verification.rejectionReason && <p className="text-sm">{verification.rejectionReason}</p>}
                  <p className="text-sm text-muted-foreground">Send a clearer or different document below.</p>
                </>}
                {verification.status === "approved" && !verification.active && <>
                  <p className="font-bold">Your verification expired on {date(verification.expiresAt)}</p>
                  <p className="text-sm text-muted-foreground">Send current proof below to keep the discount.</p>
                </>}
              </div>
            </CardContent>
          </Card>
        )}

        {canUpload && (
          <Card>
            <CardHeader>
              <CardTitle>Request verification</CardTitle>
              <CardDescription>
                For student and senior discounts, send one redacted photo or PDF up to 10 MB. Staff remove it from active storage after review. The storage provider can retain a recoverable copy for seven days.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form method="post" onSubmit={submit} className="space-y-5">
                <fieldset className="space-y-2">
                  <legend className="text-sm font-bold mb-1">Which discount?</legend>
                  {(Object.keys(DISCOUNT_TYPES) as DiscountType[]).map(t => (
                    <label key={t} className={`flex gap-3 p-3 rounded-lg border cursor-pointer ${type === t ? "border-accent bg-accent/5" : "border-gray-200"}`}>
                      <input type="radio" name="type" value={t} checked={type === t} disabled={verification?.canRetryUpload && t !== type} onChange={() => { setFile(null); setType(t); }} className="mt-1" />
                      <span>
                        <span className="font-bold block">{DISCOUNT_TYPES[t].label}</span>
                        <span className="text-xs text-muted-foreground">{DISCOUNT_TYPES[t].proof}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {type !== "military" && <div className="space-y-2">
                  <Label htmlFor="proof">Photo or PDF</Label>
                  <input
                    id="proof"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    onChange={e => setFile(e.target.files?.[0] || null)}
                    className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-2 file:text-white"
                  />
                </div>}
                <Button type="submit" disabled={(type !== "military" && !file) || busy} className="w-full">
                  <Upload className="h-4 w-4 mr-2" /> {busy ? "Sending…" : type === "military" ? "Request in-person check" : "Send for review"}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}
      </div>
    </CustomerLayout>
  );
}

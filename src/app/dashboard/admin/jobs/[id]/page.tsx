"use client";

import { apiFetch, ApiError } from "@/lib/api-client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useDoc, useMemoFirebase, useFirestore, useAuth } from "@/firebase";
import { doc } from "firebase/firestore";
import { DispatchSuggestions } from "@/components/admin/dispatch-suggestions";
import { MoveDetailsEditor } from "@/components/jobs/move-details-editor";
import { JobTeamPanel } from "@/components/jobs/job-team-panel";
import { OverflowPartners } from "@/components/jobs/overflow-partners";
import { formatMoveDate } from "@/lib/move-details";
import { ArrowLeft, MapPin, DollarSign, Key, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/hooks/use-toast";

/** What happened to the mover's 85%. A completed job can still be waiting for its payout. */
const PAYOUT_STATES: Record<string, { label: string; className: string }> = {
  processing: { label: "Processing", className: "bg-orange-500 hover:bg-orange-600" },
  needs_manual_payout: { label: "Needs follow-up", className: "bg-red-500 hover:bg-red-600" },
  paid: { label: "Paid", className: "bg-green-500 hover:bg-green-600" },
};

export default function AdminJobDetailsPage() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const firestore = useFirestore();
  const auth = useAuth();
  const { toast } = useToast();
  const [updating, setUpdating] = useState(false);

  const jobRef = useMemoFirebase(() => {
    if (!firestore || !id) return null;
    return doc(firestore, "jobs", id);
  }, [firestore, id]);

  const { data: job, isLoading: jobLoading } = useDoc(jobRef);

  const secretRef = useMemoFirebase(() => {
    if (!firestore || !id) return null;
    return doc(firestore, "jobSecrets", id);
  }, [firestore, id]);
  const { data: jobSecret } = useDoc(secretRef);

  // The payout goes to the first assigned mover.
  const payeeId = job?.providerIds?.[0];
  const payeeRef = useMemoFirebase(() => {
    if (!firestore || !payeeId) return null;
    return doc(firestore, "providers", payeeId);
  }, [firestore, payeeId]);
  const { data: payee } = useDoc(payeeRef);

  const handleReleasePayment = async () => {
    if (!payeeId) {
      toast({ variant: "destructive", title: "Payment not released", description: "Assign a mover first. There is nobody to pay yet." });
      return;
    }
    // Right after a change of mover, `payee` can still be the previous one.
    const mover = (payee?.id === payeeId && (payee.businessName || payee.name)) || "the assigned mover";
    if (!window.confirm(`Release this payment without the customer's code? The job is completed and ${mover} is paid their 85% right away. This can't be undone.`)) return;
    setUpdating(true);
    try {
      const result = await apiFetch<{ payoutStatus: string }>(auth, `/api/admin/jobs/${id}/release`, { providerId: payeeId });
      toast(result.payoutStatus === "paid"
        ? { title: "Payment sent", description: `The 85% payout was sent to the connected Stripe account of ${mover}. Bank arrival may take longer.` }
        : { title: "Payout needs follow-up", description: "The job is completed, but the payout was not sent. Check the mover's Stripe setup, then retry it under Mover Payments." });
    } catch (error) {
      // Below 500 the server refused. Otherwise the payment may have gone out before the error.
      const refused = error instanceof ApiError && error.status < 500;
      const reason = error instanceof ApiError ? error.message : "The server didn't answer.";
      toast({
        variant: "destructive",
        title: refused ? "Payment not released" : "Release not confirmed",
        description: refused ? reason : `${reason} The payout state on this page shows whether the payment went out.`,
      });
    } finally {
      setUpdating(false);
    }
  };

  const handleRefundJob = async () => {
    if (!jobRef || !job) return;
    if (!window.confirm('Cancel this move and refund its full payment? Gift-card value returns to gift-card balance, promotional rewards return as rewards, and card payments return to the original card. This is available only before funds are released.')) return;
    setUpdating(true);
    try {
      const result = await apiFetch<{status:string}>(auth, `/api/admin/jobs/${id}/refund`, {confirmFullRefund:true});
      toast({ title: result.status === 'refunded' ? 'Booking refunded' : 'Refund needs follow-up', description: result.status === 'refunded' ? 'The refund was issued to the original payment types. Card refunds may take time to appear.' : 'The move is cancelled and funds remain held. Review its refund status before retrying.' });
    } catch (error) {
      toast({ variant: "destructive", title: "Action Failed", description: error instanceof Error ? error.message : "Could not refund job." });
    } finally {
      setUpdating(false);
    }
  };

  if (jobLoading) {
    return (
        <div className="p-20 text-center animate-pulse font-black text-muted-foreground uppercase tracking-widest text-xs">
          Loading Job Details...
        </div>
    );
  }

  if (!job) {
    return (
        <div className="p-20 text-center font-bold text-red-500 uppercase">Job not found.</div>
    );
  }

  const payout = PAYOUT_STATES[job.payoutStatus];

  return (
      <div className="space-y-6 animate-fade-in max-w-5xl mx-auto">
        <div className="flex items-center gap-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/dashboard/admin/jobs"><ArrowLeft className="h-5 w-5" /></Link>
          </Button>
          <h1 className="text-3xl font-black text-primary uppercase">Job <span className="text-accent">{job.id.slice(0, 8)}</span></h1>
          <Badge className="uppercase text-[10px] font-black">{job.status}</Badge>
        </div>

        <MoveDetailsEditor jobId={id} job={job} />

        <div className="grid md:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><MapPin className="h-5 w-5 text-accent" /> Logistics Info</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="text-xs font-bold text-muted-foreground uppercase">Pickup</p>
                <p className="font-medium text-sm">{job.pickupAddress}</p>
              </div>
              <div>
                <p className="text-xs font-bold text-muted-foreground uppercase">Drop-off</p>
                <p className="font-medium text-sm">{job.dropoffAddress}</p>
              </div>
              <div>
                <p className="text-xs font-bold text-muted-foreground uppercase">Date</p>
                <p className="font-medium text-sm">
                  {formatMoveDate(job.moveDate)}{job.moveTime ? ` · ${job.moveTime}` : ""}
                </p>
              </div>
              {job.hoursReserved && (
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase">Reserved Time</p>
                  <p className="font-medium text-sm">{job.hoursReserved} Hours</p>
                </div>
              )}
              {job.moveSize && (
                <div>
                  <p className="text-xs font-bold text-muted-foreground uppercase">Size</p>
                  <p className="font-medium text-sm capitalize">{job.moveSize}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Payment and payout card */}
          <Card className="border-2 border-accent/20 bg-accent/5">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-accent"><DollarSign className="h-5 w-5" /> Payment & Payout</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex justify-between items-center py-2 border-b border-accent/10">
                <p className="text-xs font-bold text-muted-foreground uppercase">Captured Value</p>
                <p className="font-black text-xl text-slate-900">${job.price?.toLocaleString() || "0"}.00</p>
              </div>
              
              <div className="flex justify-between items-center py-2 border-b border-accent/10">
                <p className="text-xs font-bold text-muted-foreground uppercase">Release Code</p>
                {jobSecret?.releaseCode ? (
                  <p className="font-black text-lg tracking-[0.2em]">{jobSecret.releaseCode}</p>
                ) : (
                  <Badge variant="outline" className="text-[10px] uppercase">Not Generated</Badge>
                )}
              </div>

              <div className="flex justify-between items-center py-2 border-b border-accent/10">
                <p className="text-xs font-bold text-muted-foreground uppercase">Payout State</p>
                {payout ? (
                  <div className="flex items-center gap-2">
                    {job.payoutStatus !== "paid" && <Link href="/dashboard/admin/mover-payments" className="text-xs font-bold underline">Mover Payments</Link>}
                    <Badge className={`${payout.className} text-[10px] uppercase`}>{payout.label}</Badge>
                  </div>
                ) : (
                  <Badge variant="outline" className="text-[10px] uppercase">Not released</Badge>
                )}
              </div>

              {(job.status === 'confirmed' || job.status === 'in-progress') && (
                <div className="pt-4 flex gap-2">
                  <Button 
                    variant="outline" 
                    className="flex-1 border-accent text-accent hover:bg-accent hover:text-white uppercase tracking-widest text-[10px] font-black"
                    onClick={handleReleasePayment}
                    disabled={updating}
                  >
                    <Key className="w-4 h-4 mr-2" /> Force Release
                  </Button>
                  <Button 
                    variant="destructive" 
                    className="flex-1 uppercase tracking-widest text-[10px] font-black"
                    onClick={handleRefundJob}
                    disabled={updating}
                  >
                    <ShieldAlert className="w-4 h-4 mr-2" /> Refund
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <DispatchSuggestions jobId={id} />

        <OverflowPartners jobId={id} />

        <JobTeamPanel jobId={id} admin refreshKey={JSON.stringify([job.providerIds, job.employeeIds, job.agentAssignments])} />
      </div>
  );
}

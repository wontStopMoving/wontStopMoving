import { NextResponse } from "next/server";
import { confirmPaidCheckout, returnedCheckout } from "@/lib/server/jobs";
import { errorResponse, readJson, requireRoleFromToken, requireStripe, requireUser } from "@/lib/server/auth";

/** Called when the customer returns from Stripe. Only the paying customer (or an admin) can check a session. */
export async function POST(req: Request) {
  try {
    const user = await requireUser(req);
    requireStripe();
    const session = await returnedCheckout((await readJson(req)).sessionId);
    if (session.metadata?.customerId !== user.uid) {
      await requireRoleFromToken(req.headers.get('authorization')?.slice(7), ['admin']);
    }
    const { jobId } = await confirmPaidCheckout(session);
    return NextResponse.json({ paymentStatus: session.payment_status === 'no_payment_required' && jobId ? 'paid' : session.payment_status, jobId, flow: session.metadata?.flow || null });
  } catch (error) {
    return errorResponse(error);
  }
}

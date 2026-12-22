import { NextResponse } from 'next/server';
import { checkMoverCart, createMoverCheckout } from '@/lib/server/mover-checkout';
import { guestCustomer } from '@/lib/server/guest-account';
import { errorResponse, HttpError, readJson, siteOrigin } from '@/lib/server/auth';
import { allowShared, clientIp } from '@/lib/server/rate-limit';

/** Pay for a mover cart without signing in (#151). The account is created from these details. */
export async function POST(req: Request) {
  try {
    if (!(await allowShared(`guest-checkout:${clientIp(req)}`, 10, 3600_000))) throw new HttpError(429, 'Too many checkout attempts. Try again later or call us.');
    const body = await readJson(req);
    // Check the cart first, so a booking that can't go ahead doesn't leave an account behind.
    const checked = await checkMoverCart(body);
    const { uid, email } = await guestCustomer({ name: body.name, email: body.email, phone: body.contactPhone });
    // Spending an account's credit takes a sign-in, and a returning guest is known only by email.
    return NextResponse.json(await createMoverCheckout(uid, email, { ...body, useCredit: false }, siteOrigin(req), { guest: true, checked }));
  } catch (error) { return errorResponse(error); }
}

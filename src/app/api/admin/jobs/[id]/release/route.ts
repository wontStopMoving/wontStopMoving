import { NextResponse } from 'next/server';
import { releaseJobByAdmin } from '@/lib/server/jobs';
import { errorResponse, HttpError, isId, readJson, requireRole, requireStripe } from '@/lib/server/auth';

/**
 * Force Release on the admin job page: completes the job and pays its mover
 * without the customer's code. `providerId` is the mover the admin confirmed.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user } = await requireRole(req, ['admin']);
    requireStripe();
    const { id } = await params, { providerId } = await readJson(req);
    if (!isId(id) || !isId(providerId)) throw new HttpError(400, 'Confirm which mover is paid.');
    return NextResponse.json(await releaseJobByAdmin({ jobId: id, providerId, uid: user.uid }));
  } catch (error) {
    return errorResponse(error);
  }
}

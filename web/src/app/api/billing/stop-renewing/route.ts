import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { tooManyTries } from '@/lib/billing';
import { requestOriginOk } from '@/lib/origin';
import { stopRenewal } from '@/lib/stopRenewing';
import { db } from '@/lib/supabase';
import { isPaidTier } from '@/lib/tiers';

export const runtime = 'nodejs';

/** Stop the plan from renewing. Owner only, never the admin's read-only view, only from our own pages. The plan itself (tier, end date) is never changed here. */
export async function POST(req: NextRequest) {
  if (!requestOriginOk(req)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (session.readOnly) return NextResponse.json({ error: 'read_only', message: 'Read-only admin view: nothing can be changed here.' }, { status: 403 });
  if (session.role !== 'owner') return NextResponse.json({ error: 'owner_only', message: 'Only the business owner can change the plan.' }, { status: 403 });
  if (tooManyTries(`stop:${session.business_id}`)) return NextResponse.json({ error: 'slow_down', message: 'Too many tries. Please wait a few minutes.' }, { status: 429 });

  const b = session.business as unknown as { id: string; name: string; subscription_tier: string; subscription_expires_at: string; paystack_subscription_code?: string | null };
  if (!isPaidTier(b.subscription_tier) || !b.paystack_subscription_code)
    return NextResponse.json({ error: 'nothing_to_stop', message: 'This plan does not renew by itself, so there is nothing to stop.' }, { status: 409 });
  const code = b.paystack_subscription_code;
  try {
    await stopRenewal(code);
  } catch (e) {
    console.error('[stop-renewing]', b.id, (e as Error).message);
    return NextResponse.json({ error: 'failed', message: 'I could not stop it just now. Nothing has changed and you have not been charged. Please try again in a few minutes.' }, { status: 502 });
  }
  const { error } = await db.from('businesses').update({ paystack_subscription_code: null }).eq('id', b.id).eq('paystack_subscription_code', code);
  if (error) console.error('[stop-renewing] stopped at Paystack but not saved:', b.id, error.message);
  return NextResponse.json({ ok: true, end: b.subscription_expires_at }, { headers: { 'cache-control': 'no-store' } });
}

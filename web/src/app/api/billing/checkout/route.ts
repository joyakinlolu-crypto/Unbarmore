import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { INTERVALS, PAY_METHODS, startCheckout, tooManyTries, type Interval, type PayMethod } from '@/lib/billing';
import { db } from '@/lib/supabase';
import { isPaidTier } from '@/lib/tiers';

export const runtime = 'nodejs';

/** Start paying for a plan from the web app. Only the logged-in owner, never the admin's read-only view, and only from this site. */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  if (session.readOnly) return NextResponse.json({ error: 'read_only', message: 'Read-only admin view: nothing can be paid here.' }, { status: 403 });

  // Only our own pages may start a payment (a page on another site must not be able to).
  const origin = req.headers.get('origin');
  if (origin && origin !== req.nextUrl.origin) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return NextResponse.json({ error: 'bad_request' }, { status: 415 });

  const body = (await req.json().catch(() => null)) as { tier?: unknown; interval?: unknown; method?: unknown } | null;
  const tier = body?.tier, interval = body?.interval;
  if (typeof tier !== 'string' || !isPaidTier(tier) || typeof interval !== 'string' || !(INTERVALS as readonly string[]).includes(interval))
    return NextResponse.json({ error: 'bad_request', message: 'Pick a plan and monthly or yearly.' }, { status: 400 });
  const method = body?.method === undefined ? 'card' : body.method;
  if (typeof method !== 'string' || !(PAY_METHODS as readonly string[]).includes(method)) return NextResponse.json({ error: 'bad_request', message: 'Pick card or bank transfer.' }, { status: 400 });
  if (tooManyTries(session.business_id)) return NextResponse.json({ error: 'slow_down', message: 'Too many tries. Please wait a few minutes.' }, { status: 429 });

  const { data } = await db.from('businesses').select('*').eq('id', session.business_id).maybeSingle();
  if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const result = await startCheckout(data as never, tier, interval as Interval, (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, ''), method as PayMethod);
  // Remember that this shop was given a payment link, for the admin's Revenue page. Never blocks or delays the payment, and never changes what is sent back.
  if (result.ok) {
    try {
      const { error } = await db.from('checkout_attempts').insert({ business_id: session.business_id, tier, cycle: interval, method, source: 'web', amount_ngn: result.amountNgn, paystack_reference: result.reference });
      if (error) console.error('[checkout_attempts] not saved:', error.message);
    } catch (e) { console.error('[checkout_attempts] not saved:', (e as Error).message); }
  }
  return result.ok
    ? NextResponse.json({ url: result.url, amountNgn: result.amountNgn }, { headers: { 'cache-control': 'no-store' } })
    : NextResponse.json({ error: result.code, message: result.message }, { status: result.code === 'failed' ? 502 : 409 });
}

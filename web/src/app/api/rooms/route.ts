import { NextResponse, type NextRequest } from 'next/server';
import { getAnySession } from '@/lib/auth';
import { botConfigured, callBot } from '@/lib/botApi';
import { requestOriginOk } from '@/lib/origin';

export const runtime = 'nodejs';

/** What each action may carry. Nothing else is forwarded, and the business and the person come ONLY from the login. */
const FIELDS: Record<string, string[]> = {
  board: [], open: ['request_id', 'label', 'guest', 'phone', 'nights', 'rate', 'deposit', 'method'], charge: ['request_id', 'label', 'item', 'qty', 'amount'],
  deposit: ['request_id', 'label', 'amount', 'method'], name: ['label', 'guest'], phone: ['label', 'phone'], checkout: ['request_id', 'label', 'pay', 'paid_amount'], cancel: ['label'], remove: ['label', 'item_id', 'what'],
};

/** Room bills from the app, for the owner and for staff. The WhatsApp side applies who may do what. */
export async function POST(req: NextRequest) {
  const no = (status: number, code: string, message: string) => NextResponse.json({ ok: false, code, message }, { status });
  if (!requestOriginOk(req)) return no(403, 'forbidden', 'Please use the app.');
  const session = await getAnySession();
  if (!session) return no(401, 'unauthorized', 'Please log in again.');
  if (session.readOnly) return no(403, 'read_only', 'Read-only admin view: nothing can be changed here.');
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return no(415, 'invalid', 'Please try again.');
  if (!botConfigured()) return no(503, 'not_ready', 'Room bills in the app are not switched on yet. Please use WhatsApp for now.');

  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = typeof b?.action === 'string' && b.action in FIELDS ? b.action : null;
  if (!b || !action) return no(400, 'invalid', 'Please check what you entered and try again.');
  const picked = Object.fromEntries(FIELDS[action]!.filter((k) => b[k] !== undefined && b[k] !== null && b[k] !== '').map((k) => [k, b[k]]));

  const { status, json } = await callBot<Record<string, unknown>>('/internal/tabs', { business_id: session.business_id, user_id: session.sub, action, ...picked }, 25_000);
  if (!json) return no(502, 'failed', 'We could not do that. Please check the board and try again.');
  const out = Object.fromEntries(['ok', 'code', 'message', 'board', 'already'].filter((k) => k in json).map((k) => [k, json[k]]));
  return NextResponse.json(out, { status: status === 401 ? 502 : status, headers: { 'cache-control': 'no-store' } });
}

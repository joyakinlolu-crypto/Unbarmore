import { NextResponse, type NextRequest } from 'next/server';
import { getAnySession } from '@/lib/auth';
import { botConfigured, callBot } from '@/lib/botApi';
import { requestOriginOk } from '@/lib/origin';

export const runtime = 'nodejs';

interface BotAnswer { ok: boolean; code?: string; message?: string; repeat?: string; saved?: unknown[]; notes?: string[]; already?: boolean }

/** Record a sale, expense or customer payment from the app. The WhatsApp side does the work with the same rules as a WhatsApp entry. The business and the person come ONLY from the login. */
export async function POST(req: NextRequest) {
  if (!requestOriginOk(req)) return NextResponse.json({ ok: false, code: 'forbidden', message: 'Please use the app.' }, { status: 403 });
  const session = await getAnySession();       // the owner or a staff member: the WhatsApp side applies what each may do
  if (!session) return NextResponse.json({ ok: false, code: 'unauthorized', message: 'Please log in again.' }, { status: 401 });
  if (session.readOnly) return NextResponse.json({ ok: false, code: 'read_only', message: 'Read-only admin view: nothing can be recorded here.' }, { status: 403 });
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return NextResponse.json({ ok: false, code: 'invalid', message: 'Please try again.' }, { status: 415 });

  const body = (await req.json().catch(() => null)) as { request_id?: unknown; allow_repeat?: unknown; entry?: unknown; replace_transaction_id?: unknown } | null;
  const requestId = typeof body?.request_id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.request_id) ? body.request_id : null;
  if (!body || !requestId || !body.entry || typeof body.entry !== 'object' || Array.isArray(body.entry)) return NextResponse.json({ ok: false, code: 'invalid', message: 'Please check the entry and try again.' }, { status: 400 });
  if (!botConfigured()) return NextResponse.json({ ok: false, code: 'not_ready', message: 'Recording in the app is not switched on yet. Please send it on WhatsApp for now.' }, { status: 503 });

  const { status, json } = await callBot<BotAnswer>('/internal/record', {
    business_id: session.business_id, user_id: session.sub, request_id: requestId, allow_repeat: body.allow_repeat === true, entry: body.entry,
    ...(typeof body.replace_transaction_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.replace_transaction_id) ? { replace_transaction_id: body.replace_transaction_id } : {}),
  });
  if (!json) return NextResponse.json({ ok: false, code: 'failed', message: 'We could not save that. Nothing was recorded. Please try again.' }, { status: 502 });
  // Pass on only what the page needs, never anything else the other side said.
  const out = { ok: json.ok === true, code: json.code, message: json.message, repeat: json.repeat, saved: json.saved, notes: json.notes, already: json.already };
  return NextResponse.json(out, { status: status === 401 ? 502 : status, headers: { 'cache-control': 'no-store' } });
}

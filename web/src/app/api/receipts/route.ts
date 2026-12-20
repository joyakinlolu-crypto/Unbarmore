import { NextResponse, type NextRequest } from 'next/server';
import { getAnySession } from '@/lib/auth';
import { botConfigured, callBot } from '@/lib/botApi';
import { requestOriginOk } from '@/lib/origin';

export const runtime = 'nodejs';

interface BotAnswer { ok: boolean; code?: string; message?: string; url?: string; filename?: string; sent?: boolean }

/** Make a customer receipt for an entry, to open and print or to send to the owner's own WhatsApp. The WhatsApp side makes it with the same maker and rules as a WhatsApp receipt. */
export async function POST(req: NextRequest) {
  if (!requestOriginOk(req)) return NextResponse.json({ ok: false, code: 'forbidden', message: 'Please use the app.' }, { status: 403 });
  const session = await getAnySession();       // the owner or a staff member: the WhatsApp side applies what each may do
  if (!session) return NextResponse.json({ ok: false, code: 'unauthorized', message: 'Please log in again.' }, { status: 401 });
  if (session.readOnly) return NextResponse.json({ ok: false, code: 'read_only', message: 'Read-only admin view: no receipts can be made here.' }, { status: 403 });
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return NextResponse.json({ ok: false, code: 'invalid', message: 'Please try again.' }, { status: 415 });

  const body = (await req.json().catch(() => null)) as { transaction_id?: unknown; deliver?: unknown } | null;
  const id = typeof body?.transaction_id === 'string' && /^[0-9a-f-]{36}$/i.test(body.transaction_id) ? body.transaction_id : null;
  const deliver = body?.deliver === 'app' || body?.deliver === 'whatsapp' ? body.deliver : null;
  if (!id || !deliver) return NextResponse.json({ ok: false, code: 'invalid', message: 'I can not find that entry.' }, { status: 400 });
  if (!botConfigured()) return NextResponse.json({ ok: false, code: 'not_ready', message: 'Receipts in the app are not switched on yet. Please ask for it on WhatsApp for now (send RECEIPT).' }, { status: 503 });

  const { status, json } = await callBot<BotAnswer>('/internal/receipt', { business_id: session.business_id, user_id: session.sub, transaction_id: id, deliver });
  if (!json) return NextResponse.json({ ok: false, code: 'failed', message: 'We could not make that receipt. Please try again.' }, { status: 502 });
  const out = { ok: json.ok === true, code: json.code, message: json.message, url: json.url, filename: json.filename, sent: json.sent };
  return NextResponse.json(out, { status: status === 401 ? 502 : status, headers: { 'cache-control': 'no-store' } });
}

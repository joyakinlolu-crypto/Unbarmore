import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { botConfigured, callBot } from '@/lib/botApi';
import { tooManyImportTries } from '@/lib/importRules';
import { requestOriginOk } from '@/lib/origin';

export const runtime = 'nodejs';

const ID = /^[0-9a-f-]{36}$/i, RID = /^[A-Za-z0-9_-]{8,64}$/;
const METHODS = ['cash', 'transfer', 'pos'];
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
/** A payment plan: 2 to 6 parts. null = none sent; false = sent but not usable (refused, never silently dropped). */
function planOf(v: unknown): { amount?: number; days: number; label?: string }[] | null | false {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length < 2 || v.length > 6) return false;
  const out: { amount?: number; days: number; label?: string }[] = [];
  for (const p of v as Record<string, unknown>[]) {
    const days = int(p?.days); const amount = p?.amount === undefined || p?.amount === null ? undefined : int(p.amount);
    if (days === undefined || days < 0 || days > 365 || (p?.amount !== undefined && p?.amount !== null && (amount === undefined || amount < 1))) return false;
    out.push({ ...(amount !== undefined ? { amount } : {}), days, ...(text(p?.label, 24) ? { label: text(p?.label, 24) } : {}) });
  }
  return out;
}

/** Invoices from the app, owner only. The WhatsApp side makes and changes them with the same functions WhatsApp uses. The business and the person come ONLY from the login. */
export async function POST(req: NextRequest) {
  const no = (status: number, code: string, message: string) => NextResponse.json({ ok: false, code, message }, { status });
  if (!requestOriginOk(req)) return no(403, 'forbidden', 'Please use the app.');
  const session = await getSession();                       // the OWNER session: staff never get one
  if (!session) return no(401, 'unauthorized', 'Please log in again.');
  if (session.readOnly) return no(403, 'read_only', 'Read-only admin view: nothing can be changed here.');
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return no(415, 'invalid', 'Please try again.');
  if (tooManyImportTries(`inv:${session.business_id}`)) return no(429, 'slow_down', 'Too many tries. Please wait a minute.');
  if (!botConfigured()) return no(503, 'not_ready', 'Invoices in the app are not switched on yet. Please use WhatsApp for now.');

  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const a = b?.action;
  let payload: Record<string, unknown> | null = null;
  const plan = a === 'create' ? planOf(b?.plan) : null;
  if (a === 'list') payload = { action: a };
  else if (a === 'create' && plan !== false && typeof b?.request_id === 'string' && RID.test(b.request_id) && Array.isArray(b.lines) && b.lines.length >= 1 && b.lines.length <= 15 && text(b.customer, 60) && text(b.customer, 60)!.length >= 2) {
    payload = {
      action: a, request_id: b.request_id, customer: text(b.customer, 60), phone: text(b.phone, 30), address: text(b.address, 200), email: text(b.email, 120), delivery: int(b.delivery), discount: int(b.discount),
      vat_percent: typeof b.vat_percent === 'number' && b.vat_percent > 0 && b.vat_percent <= 100 ? Math.round(b.vat_percent * 100) / 100 : undefined, valid_days: int(b.valid_days), note: text(b.note, 160), ...(plan ? { plan } : {}),
      lines: (b.lines as Record<string, unknown>[]).map((l) => ({ item: text(l?.item, 60) ?? '', detail: text(l?.detail, 60), qty: typeof l?.qty === 'number' ? l.qty : 0, unit: int(l?.unit) ?? 0 })),
    };
  }
  else if (a === 'pdf' && typeof b?.id === 'string' && ID.test(b.id) && (b.deliver === 'app' || b.deliver === 'whatsapp')) payload = { action: a, id: b.id, deliver: b.deliver };
  else if (a === 'paid' && typeof b?.id === 'string' && ID.test(b.id) && METHODS.includes(String(b.method))) payload = { action: a, id: b.id, method: b.method, amount: int(b.amount) };
  else if (a === 'extend' && typeof b?.id === 'string' && ID.test(b.id) && int(b.days)) payload = { action: a, id: b.id, days: b.days };
  else if (a === 'cancel' && typeof b?.id === 'string' && ID.test(b.id)) payload = { action: a, id: b.id };
  if (!payload) return no(400, 'invalid', 'Please check what you entered and try again.');

  const { status, json } = await callBot<Record<string, unknown>>('/internal/invoices', { business_id: session.business_id, user_id: session.sub, ...payload }, 40_000);
  if (!json) return no(502, 'failed', 'We could not do that. Please check your invoices and try again.');
  const out = Object.fromEntries(['ok', 'code', 'message', 'invoices', 'url', 'filename', 'sent', 'already', 'canExtend'].filter((k) => k in json).map((k) => [k, json[k]]));
  return NextResponse.json(out, { status: status === 401 ? 502 : status, headers: { 'cache-control': 'no-store' } });
}

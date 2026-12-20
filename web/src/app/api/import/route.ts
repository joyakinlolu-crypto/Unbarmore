import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/lib/auth';
import { botConfigured, callBot } from '@/lib/botApi';
import { tooManyImportTries } from '@/lib/importRules';
import { requestOriginOk } from '@/lib/origin';

export const runtime = 'nodejs';

const MAX_BASE64 = 3_000_000;       // a 2 MB file is about 2.8 MB written this way
const ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Add customers or products from the app: check what was typed (preview), save it (commit), or put it back (undo). The WhatsApp side does the work with the same readers and rules
 * WhatsApp uses. The business and the person come ONLY from the login.
 */
export async function POST(req: NextRequest) {
  const no = (status: number, code: string, message: string) => NextResponse.json({ ok: false, code, message }, { status });
  if (!requestOriginOk(req)) return no(403, 'forbidden', 'Please use the app.');
  const session = await getSession();
  if (!session) return no(401, 'unauthorized', 'Please log in again.');
  if (session.readOnly) return no(403, 'read_only', 'Read-only admin view: nothing can be added here.');
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return no(415, 'invalid', 'Please try again.');
  if (tooManyImportTries(session.business_id)) return no(429, 'slow_down', 'Too many tries. Please wait a minute.');
  if (!botConfigured()) return no(503, 'not_ready', 'Adding from the app is not switched on yet. Please send your list on WhatsApp for now.');

  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = b?.action;
  const kind = b?.kind === 'customers' || b?.kind === 'products' ? b.kind : null;
  const rows = Array.isArray(b?.rows) ? (b!.rows as unknown[]).slice(0, 3000) : null;
  let payload: Record<string, unknown> | null = null;
  if (action === 'preview' && kind && rows) payload = { action, kind, rows };
  else if (action === 'preview_file' && typeof b?.filename === 'string' && typeof b?.data_base64 === 'string' && b.data_base64.length <= MAX_BASE64) payload = { action, filename: b.filename.slice(0, 120), data_base64: b.data_base64 };
  else if (action === 'commit' && kind && rows && typeof b?.request_id === 'string' && ID.test(b.request_id)) payload = { action, kind, rows, request_id: b.request_id };
  else if (action === 'undo' && typeof b?.undo_token === 'string' && /^[0-9a-f]{8}$/.test(b.undo_token)) payload = { action, undo_token: b.undo_token };
  if (!payload) return no(400, 'invalid', 'Please check what you entered and try again.');

  const { status, json } = await callBot<Record<string, unknown>>('/internal/import', { business_id: session.business_id, user_id: session.sub, ...payload }, 30_000);
  if (!json) return no(502, 'failed', 'We could not do that. Nothing was saved. Please try again.');
  // Pass on only what the page needs.
  const keep = ['ok', 'code', 'message', 'kind', 'total', 'fresh', 'existing', 'changes', 'withPhone', 'withPrice', 'withCost', 'withStock', 'skipped', 'warnings', 'sample', 'rows', 'saved', 'created', 'updated', 'phones', 'undo_token', 'undone', 'already'];
  const out = Object.fromEntries(keep.filter((k) => k in json).map((k) => [k, json[k]]));
  return NextResponse.json(out, { status: status === 401 ? 502 : status, headers: { 'cache-control': 'no-store' } });
}

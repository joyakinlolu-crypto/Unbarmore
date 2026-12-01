/**
 * A tiny HTTP stand-in for BOTH Supabase (PostgREST + storage) and the WhatsApp Cloud API, so PRODUCTION code (unmodified, using the real
 * supabase-js and the real fetch calls) can run in a real child process that a test then kills. Point SUPABASE_URL and WHATSAPP_GRAPH_BASE at `url`.
 *
 *  - tables are in memory; simple filters (eq / neq / is / in) work; unique columns can be declared (a violation answers 409 + code 23505, like Postgres)
 *  - rpc calls go to `opts.rpc(name, args)`; the default answers `true` for consume_*, `null` otherwise. Tests wire this to REAL Postgres.
 *  - every WhatsApp message "sent" is recorded in `sent`; every request in `calls`
 * It implements only what the tests need. It is not PostgREST.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeApiOptions {
  port?: number;                                                 // fixed port (a test that must set SUPABASE_URL before importing production code)
  unique?: Record<string, string[]>;
  rpc?: (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown;
  owner?: (phone: string) => Record<string, unknown> | null;      // the business_users row (with embedded `businesses`) for a phone
  beforeSend?: (to: string, body: Record<string, unknown>) => void | Promise<void>;
  failSendsTo?: Set<string>;
  storageBytes?: Buffer;                                         // what a storage download returns (default: a few bytes). Give it a real image to run real image/video code.
  down?: () => boolean;                                          // true = the database/storage are UNAVAILABLE (503); WhatsApp keeps answering
  defaults?: Record<string, Record<string, unknown>>;                // column defaults the real database would fill in on insert (e.g. video_jobs.status = 'queued')
  writeTable?: (method: string, table: string, params: URLSearchParams, body: unknown) => Promise<boolean>;   // handle chosen writes elsewhere (e.g. real Postgres): return true when handled
  readTable?: (table: string, params: URLSearchParams) => Promise<Record<string, unknown>[] | undefined>;   // forward chosen table reads elsewhere (e.g. to real Postgres)
}
export interface FakeApi {
  url: string;
  tables: Record<string, Record<string, unknown>[]>;
  sent: { to: string; body: Record<string, any> }[];
  calls: { method: string; path: string; body?: unknown }[];
  rpcCalls: { name: string; args: Record<string, unknown> }[];
  uploads: Record<string, Buffer>;                               // every storage upload, by path: the real bytes the application stored
  close(): Promise<void>;
}

const now = () => new Date().toISOString();
export const defaultOwner = (phone: string) => ({
  id: 'u1', business_id: 'b1', phone_number: phone, full_name: 'Ada', role: 'owner', is_active: true,
  businesses: { id: 'b1', name: 'Ada Fabrics', owner_phone: phone, subscription_tier: 'starter_5k', created_at: now(), trial_ends_at: now(), subscription_expires_at: now(), logo_url: 'none', videos_used_this_month: 0, video_credits: 0 },
});

function matches(row: Record<string, unknown>, params: URLSearchParams): boolean {
  for (const [k, v] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
    const m = /^(eq|neq|is|in)\.(.*)$/.exec(v); if (!m) continue;
    const [, op, arg] = m; const cell = row[k];
    if (op === 'eq' && String(cell) !== arg) return false;
    if (op === 'neq' && String(cell) === arg) return false;
    if (op === 'is') { const want = arg === 'null' ? null : arg === 'true'; if ((cell ?? null) !== want) return false; }
    if (op === 'in' && !arg!.replace(/[()"]/g, '').split(',').includes(String(cell))) return false;
  }
  return true;
}

export async function startFakeApi(opts: FakeApiOptions = {}): Promise<FakeApi> {
  const api: FakeApi = { url: '', tables: {}, sent: [], calls: [], rpcCalls: [], uploads: {}, close: async () => undefined };
  let seq = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: any; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
    const u = new URL(req.url ?? '/', 'http://x'); const method = req.method ?? 'GET';
    api.calls.push({ method, path: u.pathname, body });
    const json = (status: number, data: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
    const single = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
    const send = (rows: Record<string, unknown>[], status = 200) => {
      if (single) return rows.length === 1 ? json(status, rows[0]) : json(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: null, hint: null });
      return json(status, rows);
    };
    try {
      // ───────── WhatsApp Cloud API
      if (method === 'POST' && /\/messages$/.test(u.pathname) && !u.pathname.startsWith('/rest/')) {
        if (body?.status === 'read') return json(200, { success: true });
        const to = String(body?.to ?? '');
        await opts.beforeSend?.(to, body);
        if (opts.failSendsTo?.has(to)) return json(400, { error: { message: 'Re-engagement message', code: 131047 } });
        api.sent.push({ to, body });
        return json(200, { messages: [{ id: `wamid.out${++seq}` }] });
      }
      if (method === 'GET' && u.pathname.startsWith('/media/')) { res.writeHead(200, { 'content-type': 'image/jpeg' }); return void res.end(Buffer.from('jpegbytes')); }
      if (method === 'GET' && /^\/[A-Za-z0-9_-]+$/.test(u.pathname) && !u.pathname.startsWith('/rest')) return json(200, { url: `${api.url}/media${u.pathname}`, mime_type: 'image/jpeg', file_size: 9 });
      if (opts.down?.() && (u.pathname.startsWith('/rest/') || u.pathname.startsWith('/storage/'))) return json(503, { message: 'Service Unavailable', code: 'PGRST000', details: null, hint: null });
      // ───────── Supabase storage
      if (u.pathname.startsWith('/storage/v1/object/sign/')) return json(200, { signedURL: `/object/sign${u.pathname.slice('/storage/v1/object/sign'.length)}?token=t` });
      if (u.pathname.startsWith('/storage/v1/object/')) {
        if (method === 'GET') { res.writeHead(200, { 'content-type': 'image/png' }); return void res.end(opts.storageBytes ?? Buffer.from('jpegbytes')); }
        api.uploads[decodeURIComponent(u.pathname.replace('/storage/v1/object/', ''))] = Buffer.concat(chunks);
        return json(200, { Key: u.pathname });
      }
      // ───────── PostgREST
      const rpc = /^\/rest\/v1\/rpc\/(.+)$/.exec(u.pathname);
      if (rpc && method === 'POST') {
        const name = rpc[1]!; api.rpcCalls.push({ name, args: body ?? {} });
        const out = opts.rpc ? await opts.rpc(name, body ?? {}) : (name.startsWith('consume') ? true : null);
        if (out && typeof out === 'object' && '__httpError' in (out as object)) { const e = (out as { __httpError: { status: number; body: unknown } }).__httpError; return json(e.status, e.body); }
        return json(200, out ?? null);
      }
      const t = /^\/rest\/v1\/([^/]+)$/.exec(u.pathname);
      if (t) {
        const table = t[1]!; const rows = (api.tables[table] ??= []);
        if (method === 'GET') {
          const forwarded = await opts.readTable?.(table, u.searchParams);
          if (forwarded) return send(forwarded);
          let found = rows.filter((r) => matches(r, u.searchParams));
          if (table === 'business_users') {
            const phone = u.searchParams.get('phone_number')?.replace(/^eq\./, '');
            const row = phone ? (opts.owner ?? defaultOwner)(phone) : null;
            found = row ? [row] : [];
          }
          return send(found);
        }
        if (method !== 'GET' && (await opts.writeTable?.(method, table, u.searchParams, body))) { res.writeHead(204); return void res.end(); }
        if (method === 'POST') {
          const items: Record<string, unknown>[] = Array.isArray(body) ? body : [body];
          const keys = opts.unique?.[table] ?? [];
          const out: Record<string, unknown>[] = [];
          for (const it of items) {
            const clash = keys.length ? rows.find((r) => keys.every((k) => r[k] !== undefined && r[k] === it[k])) : undefined;
            if (clash) {
              if (String(req.headers.prefer ?? '').includes('merge-duplicates')) { Object.assign(clash, it); out.push(clash); continue; }
              return json(409, { code: '23505', message: `duplicate key value violates unique constraint on ${table}`, details: null, hint: null });
            }
            const row = { id: `${table}-${++seq}`, ...(opts.defaults?.[table] ?? {}), ...it }; rows.push(row); out.push(row);
          }
          return String(req.headers.prefer ?? '').includes('return=representation') ? send(out, 201) : void (res.writeHead(201), res.end());
        }
        if (method === 'PATCH') { const hit = rows.filter((r) => matches(r, u.searchParams)); hit.forEach((r) => Object.assign(r, body)); return String(req.headers.prefer ?? '').includes('return=representation') ? send(hit) : void (res.writeHead(204), res.end()); }
        if (method === 'DELETE') { const keep = rows.filter((r) => !matches(r, u.searchParams)); const n = rows.length - keep.length; api.tables[table] = keep; return String(req.headers.prefer ?? '').includes('return=representation') ? json(200, []) : void (res.writeHead(204), res.end(), n); }
      }
      return json(404, { code: 'FAKE404', message: `fake api: nothing for ${method} ${u.pathname}` });
    } catch (e) { return json(500, { code: 'FAKE500', message: String((e as Error)?.message ?? e) }); }
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); });
  return api;
}

/**
 * A small in-memory stand-in for the Supabase client, speaking the query dialect the outreach code uses: select (with count/head), insert, upsert (ignoreDuplicates),
 * update, delete, and eq / neq / in / is / lt / lte / gte / not / order / limit / maybeSingle. Unique rules answer like Postgres (error code 23505).
 * It is NOT PostgREST; it exists so production code can be exercised without a network. `tables` is exposed for arranging and checking.
 */
type Row = Record<string, any>;
export interface MemDb { tables: Record<string, Row[]>; from(t: string): any; seq: number; reset(): void; failTables: Set<string>; missingColumns: Record<string, string[]> }
const UNIQUE: Record<string, { cols: string[]; partial?: string }[]> = {
  outbound_log: [{ cols: ['business_id', 'kind', 'period_key'] }],
  outreach_leads: [{ cols: ['phone_e164'] }, { cols: ['code'] }, { cols: ['source_platform', 'source_ref'], partial: 'source_ref' }],
};
const DEFAULTS: Record<string, () => Row> = {
  quotes: () => ({ status: 'open', paid_method: null, paid_at: null, created_at: new Date().toISOString() }),
  tabs: () => ({ status: 'open', opened_at: new Date().toISOString(), closed_at: null, checkout_batch_id: null, closed_by_user_id: null, expected_end: null }),
  tab_items: () => ({ created_at: new Date().toISOString(), voided_at: null }),
  tab_payments: () => ({ created_at: new Date().toISOString() }),
  outreach_leads: () => ({ status: 'queued', sequence_step: 0, is_whatsapp_valid: null, source_platform: 'google_maps', source_ref: null, category: null, city_area: null, dropped_on: null, dropped_step: null, drop_no: null, opened_at: null, last_opened_at: null, last_contacted_at: null, next_followup_at: null, opt_out_reason: null, converted_user_id: null, converted_business_id: null, converted_at: null, last_active_signal: null, created_at: new Date().toISOString() }),
  outreach_runs: () => ({ usd: 0, status: 'started', items_found: 0, leads_added: 0, started_at: new Date().toISOString() }),
};

export function makeMemDb(): MemDb {
  const db: MemDb = { tables: {}, seq: 0, failTables: new Set(), missingColumns: {}, reset() { db.tables = {}; db.seq = 0; db.failTables.clear(); db.missingColumns = {}; }, from(t: string) { return builder(t); } };
  const rows = (t: string) => (db.tables[t] ??= []);
  const conflicts = (t: string, r: Row, ignore?: Row): string | null => {
    for (const u of UNIQUE[t] ?? []) {
      if (u.partial && (r[u.partial] === null || r[u.partial] === undefined)) continue;
      if (rows(t).some((x) => x !== ignore && u.cols.every((c) => x[c] === r[c]))) return u.cols.join(',');
    }
    return null;
  };
  const builder = (t: string) => {
    const f: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select'; let payload: any = null; let opts: any = {};
    let ord: { c: string; asc: boolean } | null = null; let lim = 1000; let head = false; let wantCount = false; let returning = false; let badCol: string | null = null;
    const run = (): { data: any; error: any; count?: number } => {
      if (db.failTables.has(t)) return { data: null, error: { message: `relation "${t}" does not exist`, code: '42P01' } };
      // A column that is not there yet (a migration not run): filtering or updating on it is an error, like the real database
      const gone2 = badCol ?? (op === 'update' ? (db.missingColumns[t] ?? []).find((c) => c in (payload ?? {})) : null);
      if (gone2) return { data: null, error: { code: '42703', message: `column "${gone2}" of relation "${t}" does not exist` } };
      if (op === 'insert' || op === 'upsert') {
        const list: Row[] = Array.isArray(payload) ? payload : [payload];
        const gone = (db.missingColumns[t] ?? []).find((c) => list.some((p) => c in p));
        if (gone) return { data: null, error: { code: 'PGRST204', message: `Could not find the '${gone}' column of '${t}' in the schema cache` } };
        const made: Row[] = [];
        for (const p of list) {
          const row: Row = { id: `${t.slice(0, 3)}-${++db.seq}`, ...(DEFAULTS[t]?.() ?? {}), ...p };
          if (op === 'upsert' && opts.onConflict && rows(t).some((x) => x[opts.onConflict] === row[opts.onConflict])) { if (opts.ignoreDuplicates) continue; }
          const c = conflicts(t, row);
          if (c) return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint (${c})` } };
          rows(t).push(row); made.push(row);
        }
        return { data: returning ? made.map((r) => ({ ...r })) : null, error: null };
      }
      const hit = rows(t).filter((r) => f.every((x) => x(r)));
      if (op === 'update') { hit.forEach((r) => Object.assign(r, payload)); return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null }; }
      if (op === 'delete') { db.tables[t] = rows(t).filter((r) => !hit.includes(r)); return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null }; }
      const sorted = ord ? [...hit].sort((a, b) => { const x = a[ord!.c], y = b[ord!.c]; const c = x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : x < y ? -1 : 1; return ord!.asc ? c : -c; }) : hit;
      if (wantCount) return { data: head ? null : sorted.slice(0, lim).map((r) => ({ ...r })), error: null, count: hit.length };
      return { data: sorted.slice(0, lim).map((r) => ({ ...r })), error: null };
    };
    const q: any = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => { if (op === 'select') { wantCount = !!o?.count; head = !!o?.head; } else returning = true; return q; },
      insert: (p: any) => { op = 'insert'; payload = p; return q; }, upsert: (p: any, o: any) => { op = 'upsert'; payload = p; opts = o ?? {}; return q; },
      update: (p: any) => { op = 'update'; payload = p; return q; }, delete: () => { op = 'delete'; return q; },
      eq: (c: string, v: any) => { f.push((r) => r[c] === v); return q; }, neq: (c: string, v: any) => { f.push((r) => r[c] !== v); return q; },
      in: (c: string, vs: any[]) => { f.push((r) => vs.includes(r[c])); return q; },
      is: (c: string, v: any) => { if ((db.missingColumns[t] ?? []).includes(c)) badCol = c; f.push((r) => (r[c] ?? null) === v); return q; },
      lt: (c: string, v: any) => { f.push((r) => r[c] !== null && r[c] !== undefined && r[c] < v); return q; }, lte: (c: string, v: any) => { f.push((r) => r[c] !== null && r[c] !== undefined && r[c] <= v); return q; },
      gte: (c: string, v: any) => { f.push((r) => r[c] !== null && r[c] !== undefined && r[c] >= v); return q; },
      not: (c: string, o: string, v: any) => { if (o === 'is') f.push((r) => (r[c] ?? null) !== v); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { ord = { c, asc: o?.ascending !== false }; return q; }, limit: (n: number) => { lim = n; return q; },
      maybeSingle: () => { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); },
      single: () => { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }); },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return db;
}

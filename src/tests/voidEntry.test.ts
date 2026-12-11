import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});
const store = vi.hoisted(() => ({ tx: [] as Record<string, any>[], touched: [] as string[], rpcs: [] as Record<string, any>[], rpcError: false }));
vi.mock('../db/supabase.js', () => {
  const chain = () => {
    const f: ((r: any) => boolean)[] = []; let ord = false; let lim = 1000;
    const run = () => { const rows = store.tx.filter((r) => f.every((x) => x(r))); const out = ord ? [...rows].sort((a, b) => String(b.confirmed_at).localeCompare(String(a.confirmed_at))) : rows; return { data: out.slice(0, lim).map((r) => ({ ...r })), error: null }; };
    const q: any = {
      select: () => q, eq: (c: string, v: any) => { f.push((r) => r[c] === v); return q; }, gte: (c: string, v: any) => { f.push((r) => String(r[c]) >= String(v)); return q; },
      order: () => { ord = true; return q; }, limit: (n: number) => { lim = n; return q; }, then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return { db: {
    from: (t: string) => { store.touched.push(t); if (t !== 'transactions') throw new Error(`unexpected table ${t}`); return chain(); },
    rpc: async (name: string, args: Record<string, any>) => {
      store.rpcs.push({ name, ...args });
      if (store.rpcError) return { data: null, error: { message: 'down' } };
      const cutoff = Date.now() - args.p_max_age_days * 86_400_000;
      const hit = store.tx.filter((r) => r.batch_id === args.p_batch_id && r.business_id === args.p_business_id && r.status === 'confirmed' && Date.parse(r.confirmed_at) > cutoff);
      hit.forEach((r) => { r.status = 'undone'; r.voided_by_user_id = args.p_user_id; });
      return { data: hit.length, error: null };
    },
  } };
});

import { confirmVoid, fixRecordReply, keepEntryReply, proposeVoid, removeEntryReply } from '../flows/voidEntry.js';
import { buttonCapability } from '../lib/permissions.js';

const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Acenook', google_sheet_id: null } } as never;
const ownerSheet = { ...(owner as object), business: { id: 'b1', name: 'Acenook', google_sheet_id: 'sheet1' } } as never;
const staff = { phone: '2348000000002', isStaff: true, user: { id: 'u2' }, business: { id: 'b1', name: 'Acenook', staff_can_record_expenses_and_restock: true } } as never;
const other = { phone: '2348000000003', isStaff: false, user: { id: 'u3' }, business: { id: 'b2', name: 'Other' } } as never;
const payload = (r: { toPayload(): any }) => r.toPayload();
const txt = (r: { toPayload(): any }) => { const p = payload(r); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const rows = (r: { toPayload(): any }) => (payload(r).interactive?.action?.sections?.[0]?.rows ?? []) as { id: string; title: string; description: string }[];
const btnIds = (r: { toPayload(): any }) => (payload(r).interactive?.action?.buttons ?? []).map((b: any) => b.reply.id as string);
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
let n = 0;
function line(over: Record<string, unknown> = {}) {
  const t = { id: `tx${++n}`, business_id: 'b1', batch_id: `batch${n}`, tx_type: 'sale', description: '1 × Land (1 Acre at Akaran)', total_amount_ngn: 6000000, amount_paid_ngn: 500000, balance_due_ngn: 5500000, quantity: 1, transaction_date: ago(3), confirmed_at: ago(3), status: 'confirmed', customers: { name: 'IBRAHIM AMOS LAMI' }, ...over };
  store.tx.push(t); return t;
}
beforeEach(() => { store.tx = []; store.touched = []; store.rpcs = []; store.rpcError = false; n = 0; });

describe('REMOVE ENTRY: pick the entry', () => {
  it('lists the newest saved entries, one row per saved message, ready to tap', async () => {
    line({ description: '1 × Land (1 Acre at Akaran)', confirmed_at: ago(4) });
    line({ description: '1 × item', customers: null, confirmed_at: ago(3) });
    line({ description: '2 × Lace', total_amount_ngn: 100000, confirmed_at: ago(40), customers: { name: 'Mama Tunde' } });
    const r = await removeEntryReply(owner);
    expect(txt(r)).toMatch(/Which entry should I remove\?/); expect(txt(r)).toMatch(/last 90 days/);
    const list = rows(r);
    expect(list).toHaveLength(3); expect(list[0]!.title).toMatch(/₦6m 1 × item/); expect(list[0]!.id).toMatch(/^VOIDPICK:batch2$/);
    expect(list[0]!.description).toMatch(/sale/); expect(list[1]!.description).toMatch(/IBRAHIM AMOS LAMI/);
    for (const x of list) expect(x.title.length).toBeLessThanOrEqual(24);
  });
  it('several lines saved together are ONE row', async () => {
    line({ batch_id: 'same', description: '1 × Lace', total_amount_ngn: 3000 }); line({ batch_id: 'same', tx_type: 'expense', description: 'fuel', total_amount_ngn: 500 });
    const list = rows(await removeEntryReply(owner)); expect(list).toHaveLength(1); expect(list[0]!.title).toMatch(/2 entries/);
  });
  it('REMOVE ENTRY 6m shows only entries of that amount; none found says so', async () => {
    line({ total_amount_ngn: 6000000 }); line({ total_amount_ngn: 11500, description: 'Oyin Ado' });
    expect(rows(await removeEntryReply(owner, '6m'))).toHaveLength(1);
    expect(txt(await removeEntryReply(owner, '777k'))).toMatch(/no entry of ₦777,000 in the last 90 days/);
  });
  it('shows only this shop\'s entries, only confirmed ones, and nothing older than 90 days', async () => {
    line({ business_id: 'b2' }); line({ status: 'undone' }); line({ status: 'pending_confirm' }); line({ confirmed_at: ago(120), transaction_date: ago(120) });
    expect(txt(await removeEntryReply(owner))).toMatch(/no saved entries in the last 90 days/);
  });
  it('staff cannot even see the list, and nothing is read for them', async () => {
    line(); const r = await removeEntryReply(staff);
    expect(txt(r)).toMatch(/for the business owner/); expect(store.touched).toEqual([]);
  });
});

describe('the card says exactly what removing will do', () => {
  it('the sale from the screenshot (₦6,000,000 "item", ₦5,500,000 still owed, no customer)', async () => {
    const t = line({ description: '1 × item', customers: null });
    const r = await proposeVoid(owner, t.batch_id);
    expect(txt(r)).toMatch(/Remove this entry\?/); expect(txt(r)).toMatch(/1 × item · ₦6,000,000/);
    expect(txt(r)).toMatch(/takes ₦6,000,000 out of your sales, puts the stock back/); expect(txt(r)).toMatch(/Money already received for a sale stays/);
    expect(btnIds(r)).toEqual([`VOIDYES:${t.batch_id}`, `VOIDNO:${t.batch_id}`]); expect(store.rpcs).toHaveLength(0);          // nothing removed yet
  });
  it('a sale with a customer who owes: says what happens to the debt; expenses, stock and payments each say their own', async () => {
    const sale = line({ description: '1 × Land', batch_id: 'b-sale' });
    expect(txt(await proposeVoid(owner, 'b-sale'))).toMatch(/reduces what IBRAHIM AMOS LAMI owes by ₦5,500,000/); void sale;
    line({ batch_id: 'b-exp', tx_type: 'expense', description: 'fuel', total_amount_ngn: 5000, customers: null });
    expect(txt(await proposeVoid(owner, 'b-exp'))).toMatch(/takes ₦5,000 out of your expenses/);
    line({ batch_id: 'b-rs', tx_type: 'restock', description: '5 × Lace', total_amount_ngn: 40000, customers: null });
    expect(txt(await proposeVoid(owner, 'b-rs'))).toMatch(/lowers the stock/);
    line({ batch_id: 'b-dp', tx_type: 'debt_repayment', description: 'payment', total_amount_ngn: 4000 });
    expect(txt(await proposeVoid(owner, 'b-dp'))).toMatch(/puts back the ₦4,000 the customer owes you/);
  });
  it('an entry that is gone, too old, or another shop\'s gets "could not find" and no buttons', async () => {
    line({ batch_id: 'old', confirmed_at: ago(100), transaction_date: ago(100) }); line({ batch_id: 'theirs', business_id: 'b2' });
    for (const id of ['old', 'theirs', 'nope']) { const r = await proposeVoid(owner, id); expect(txt(r)).toMatch(/could not find that entry/); expect(btnIds(r)).toEqual([]); }
  });
  it('Keep it changes nothing', async () => { expect(txt(await keepEntryReply(owner))).toMatch(/Kept\. Nothing was changed/); expect(store.rpcs).toHaveLength(0); });
});

describe('Yes, remove', () => {
  it('removes the whole saved message once, recording who asked, and tells the owner it is corrected', async () => {
    const t = line();
    const r = await confirmVoid(owner, t.batch_id);
    expect(txt(r)).toMatch(/✅ Removed\. Your sales, stock and balances are corrected\./); expect(txt(r)).toMatch(/send it now/);
    expect(store.rpcs).toEqual([{ name: 'void_batch', p_business_id: 'b1', p_batch_id: t.batch_id, p_user_id: 'u1', p_reason: 'removed by the owner', p_max_age_days: 90 }]);
    expect(t.status).toBe('undone');
  });
  it('a second tap (or a repeat) removes nothing more and says so', async () => {
    const t = line(); await confirmVoid(owner, t.batch_id);
    expect(txt(await confirmVoid(owner, t.batch_id))).toMatch(/already removed.*Nothing was changed/s);
  });
  it('several lines: says how many', async () => { line({ batch_id: 'm' }); line({ batch_id: 'm' }); expect(txt(await confirmVoid(owner, 'm'))).toMatch(/Removed 2 entries/); });
  it('another shop cannot remove it by sending the batch id (the database call is scoped to the caller\'s own shop)', async () => {
    const t = line(); const r = await confirmVoid(other, t.batch_id);
    expect(txt(r)).toMatch(/already removed, or it is older than 90 days/); expect(t.status).toBe('confirmed'); expect(store.rpcs[0]!.p_business_id).toBe('b2');
  });
  it('older than 90 days is refused by the database too (even if the card was somehow shown)', async () => {
    const t = line({ confirmed_at: ago(100) }); expect(txt(await confirmVoid(owner, t.batch_id))).toMatch(/older than 90 days/); expect(t.status).toBe('confirmed');
  });
  it('a database failure changes nothing and says so', async () => { const t = line(); store.rpcError = true; expect(txt(await confirmVoid(owner, t.batch_id))).toMatch(/Nothing was changed/); expect(t.status).toBe('confirmed'); });
  it('staff cannot remove, even with the staff-expenses switch on', async () => { const t = line(); expect(txt(await confirmVoid(staff, t.batch_id))).toMatch(/for the business owner/); expect(store.rpcs).toHaveLength(0); expect(t.status).toBe('confirmed'); });
  it('a Growth shop with a Google Sheet is told the sheet keeps its old row', async () => { const t = line(); expect(txt(await confirmVoid(ownerSheet, t.batch_id))).toMatch(/Google Sheet keeps its old row/); });
  it('the buttons are classified owner-only', () => { for (const b of ['VOIDPICK:x', 'VOIDYES:x', 'VOIDNO:x']) expect(buttonCapability(b)).toBe('void_entries'); });
});

describe('"Fix this record" from the app', () => {
  it('finds the exact entry the app row meant and offers to remove it, with the next step', async () => {
    const t = line({ description: '1 × item', customers: null, transaction_date: '2026-12-07T10:00:00Z', confirmed_at: ago(3) });
    line({ description: '1 × Land (1 Acre at Akaran)', transaction_date: '2026-12-07T10:00:00Z' });
    const r = await fixRecordReply(owner, '1 × item on 2026-12-07');
    expect(txt(r)).toMatch(/You asked to fix this record\. To correct it: remove it, then send the right entry\./); expect(btnIds(r)).toEqual([`VOIDYES:${t.batch_id}`, `VOIDNO:${t.batch_id}`]);
  });
  it('if it cannot tell which one, it shows the list instead of guessing', async () => {
    line({ description: '1 × item', transaction_date: '2026-12-07T10:00:00Z' }); line({ description: '1 × item', transaction_date: '2026-12-07T11:00:00Z' });
    expect(rows(await fixRecordReply(owner, '1 × item on 2026-12-07'))).toHaveLength(2);
    expect(rows(await fixRecordReply(owner, 'something odd'))).toHaveLength(2);
  });
});

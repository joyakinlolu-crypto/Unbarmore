import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

/* A tiny in-memory database with the four tables MY BILLS touches. The ledger's own confirm step is replaced by a stand-in (see confirmAndRespond below). */
const db = vi.hoisted(() => ({
  t: { recurring_bills: [] as Record<string, any>[], recurring_occurrences: [] as Record<string, any>[], transactions: [] as Record<string, any>[], outbound_log: [] as Record<string, any>[] },
  seq: 0, writes: [] as { table: string; op: string; payload: any }[], failOccurrences: false, wall: false, remindersOff: false,
}));
vi.mock('../db/supabase.js', () => {
  const chain = (name: keyof typeof db.t) => {
    const f: ((r: any) => boolean)[] = []; let op: 'select' | 'insert' | 'update' | 'delete' = 'select'; let patch: any = null; let ord: { c: string; asc: boolean } | null = null; let lim = 5000; let sel = false;
    const run = () => {
      if (db.failOccurrences && name === 'recurring_occurrences') return { data: null, error: { message: 'relation does not exist' } };
      if (op === 'insert') {
        const row = { id: `${name.slice(0, 3)}${++db.seq}`, status: name === 'recurring_occurrences' ? 'open' : undefined, closed: false, ...patch };
        if (name === 'recurring_occurrences' && db.t.recurring_occurrences.some((o) => o.bill_id === row.bill_id && o.due_date === row.due_date)) return { data: null, error: { code: '23505', message: 'dup' } };
        if (name === 'outbound_log' && db.t.outbound_log.some((o) => o.kind === row.kind && o.period_key === row.period_key && o.business_id === row.business_id)) return { data: null, error: { code: '23505', message: 'dup' } };
        db.t[name].push(row); db.writes.push({ table: name, op: 'insert', payload: patch }); return { data: [{ id: row.id }], error: null };
      }
      const rows = db.t[name].filter((r) => f.every((x) => x(r)));
      if (op === 'update') { rows.forEach((r) => Object.assign(r, patch)); db.writes.push({ table: name, op: 'update', payload: patch }); return { data: rows.map((r) => ({ id: r.id })), error: null }; }
      if (op === 'delete') { db.t[name] = db.t[name].filter((r) => !rows.includes(r)); return { data: null, error: null }; }
      const out = ord ? [...rows].sort((a, b) => (String(a[ord!.c]) < String(b[ord!.c]) ? -1 : 1) * (ord!.asc ? 1 : -1)) : rows;
      void sel; return { data: out.slice(0, lim).map((r) => ({ ...r })), error: null };
    };
    const q: any = {
      select: () => { sel = true; return q; }, insert: (p: any) => { op = 'insert'; patch = p; return q; }, update: (p: any) => { op = 'update'; patch = p; return q; }, delete: () => { op = 'delete'; return q; },
      eq: (c: string, v: any) => { f.push((r) => r[c] === v); return q; }, neq: (c: string, v: any) => { f.push((r) => r[c] !== v); return q; },
      is: (c: string, v: any) => { f.push((r) => (r[c] ?? null) === v); return q; }, in: (c: string, vs: any[]) => { f.push((r) => vs.includes(r[c])); return q; },
      gte: (c: string, v: any) => { f.push((r) => String(r[c]) >= String(v)); return q; },
      order: (c: string, o?: { ascending?: boolean }) => { ord = { c, asc: o?.ascending !== false }; return q; }, limit: (n: number) => { lim = n; return q; },
      maybeSingle: () => Promise.resolve({ data: run().data?.[0] ?? null, error: null }), single: () => Promise.resolve({ data: run().data?.[0] ?? null, error: null }),
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  };
  return {
    db: { from: (t: string) => { if (!(t in db.t)) throw new Error(`unexpected table ${t}`); return chain(t as keyof typeof db.t); } },
    createPendingBatch: async (actor: any, _src: string, drafts: any[]) => {
      const batchId = `batch${++db.seq}`;
      const rows = drafts.map((d) => ({ id: `tx${++db.seq}`, business_id: actor.business.id, batch_id: batchId, tx_type: d.tx_type, category: d.category, description: d.description, total_amount_ngn: d.total_amount_ngn, status: 'pending_confirm', recurring_occurrence_id: null, transaction_date: new Date().toISOString(), confirmed_at: null }));
      db.t.transactions.push(...rows); db.writes.push({ table: 'transactions', op: 'insert(createPendingBatch)', payload: drafts }); return { batchId, rows };
    },
    undoBatch: async (batchId: string) => { db.t.transactions.filter((r) => r.batch_id === batchId).forEach((r) => { r.status = 'undone'; }); return true; },
    claimOutbound: async (businessId: string, kind: string, key: string) => { if (db.t.outbound_log.some((o) => o.business_id === businessId && o.kind === kind && o.period_key === key)) return false; db.t.outbound_log.push({ business_id: businessId, kind, period_key: key }); return true; },
    releaseOutbound: async (businessId: string, kind: string, key: string) => { db.t.outbound_log = db.t.outbound_log.filter((o) => !(o.business_id === businessId && o.kind === kind && o.period_key === key)); },
  };
});
/** Stand-in for the ledger's confirm step: it confirms the batch (unless the entry allowance is "used up") and answers with the ledger's own kind of message. */
vi.mock('../flows/ledger.js', async () => {
  const { reply } = await import('../services/whatsapp.js');
  return {
    confirmAndRespond: async (actor: any, batchId: string) => {
      const rows = db.t.transactions.filter((r) => r.batch_id === batchId);
      if (db.wall) { rows.forEach((r) => { r.status = 'undone'; }); return reply(actor.phone).text('You have used all your entries this month.'); }
      rows.forEach((r) => { r.status = 'confirmed'; r.confirmed_at = new Date().toISOString(); });
      return reply(actor.phone).text('✅ Saved', ...rows.map((r) => `• ${r.description}: ₦${Number(r.total_amount_ngn).toLocaleString('en-NG')}`)).button(`TXU:${batchId}`, '↩️ Undo');
    },
  };
});
vi.mock('../flows/reminders.js', () => ({ remindersOff: async () => db.remindersOff }));

import { askPartAmount, billAmountReply, billReminderReply, doneBill, findCandidate, linkExpense, payBill, payBillByName, sendBillReminders, skipBill, unlinkExpense } from '../flows/billPayments.js';
import { billsProfitNote } from '../flows/billsNote.js';
import { currentPeriod, liveBills, loadStates } from '../flows/billData.js';
import { myBillsReply } from '../flows/bills.js';
import type { KV } from '../flows/records.js';
import fs from 'node:fs';

type K = KV & { get(k: string): Promise<string | null> };
const mk = () => { const m = new Map<string, string>(); const kv: K = { set: async (k: string, v: string) => { m.set(k, v); }, get: async (k: string) => m.get(k) ?? null, getdel: async (k: string) => { const v = m.get(k) ?? null; m.delete(k); return v; } }; return { m, kv }; };
const owner = { phone: '2348000000001', isStaff: false, user: { id: 'u1' }, business: { id: 'b1', name: 'Ada Shop' } } as never;
const staffOn = { phone: '2348000000002', isStaff: true, user: { id: 'u2' }, business: { id: 'b1', name: 'Ada Shop', staff_can_record_expenses_and_restock: true } } as never;
const staffOff = { phone: '2348000000002', isStaff: true, user: { id: 'u2' }, business: { id: 'b1', name: 'Ada Shop', staff_can_record_expenses_and_restock: false } } as never;
const biz = { id: 'b1', name: 'Ada Shop', owner_phone: '2348000000001' } as never;
const txt = (r: { toPayload(): any }) => { const p = r.toPayload(); return p.type === 'interactive' ? p.interactive.body.text : p.text.body; };
const btns = (r: { toPayload(): any }) => (r.toPayload().interactive?.action?.buttons ?? []).map((b: any) => b.reply.id as string);
const sent: { to: string; body: any }[] = [];
const setToday = (iso: string) => vi.setSystemTime(new Date(`${iso}T09:00:00+01:00`));

function bill(over: Record<string, unknown> = {}) {
  const b = { id: `bill${++db.seq}`, business_id: 'b1', name: 'Shop rent', name_key: 'shop rent', category: 'Rent/Utilities', expected_amount_ngn: 600000, amount_is_estimate: false, frequency: 'yearly', next_due_date: '2027-03-01', anchor_day: 1, ends_on: null, status: 'active', tracking_from: '2026-12-09', ...over };
  db.t.recurring_bills.push(b); return b;
}
const ledgerRows = () => db.t.transactions;
const expense = (over: Record<string, unknown> = {}) => { const t = { id: `tx${++db.seq}`, business_id: 'b1', batch_id: `old${db.seq}`, tx_type: 'expense', category: 'Rent/Utilities', description: 'paid rent', total_amount_ngn: 600000, status: 'confirmed', recurring_occurrence_id: null, transaction_date: '2027-02-20T10:00:00Z', confirmed_at: '2027-02-20T10:00:00Z', ...over }; db.t.transactions.push(t); return t; };
const state = async () => { const bs = await liveBills('b1'); const st = await loadStates('b1', bs); return { b: bs[0]!, cur: currentPeriod(bs[0]!, st), st }; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); setToday('2027-02-20');
  db.t = { recurring_bills: [], recurring_occurrences: [], transactions: [], outbound_log: [] }; db.seq = 0; db.writes = []; db.failOccurrences = false; db.wall = false; db.remindersOff = false;
  sent.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { const b = JSON.parse(init.body); sent.push({ to: b.to, body: b }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.1' }] }) }; }));
});
const sentText = () => sent.map((s) => JSON.stringify(s.body)).join('\n');

describe('Paid: one tap records ONE normal expense and links it', () => {
  it('pays the whole balance through the ledger path; the expense is an ordinary expense row carrying only a link', async () => {
    const b = bill();
    const r = await payBill(owner, b.id, '2027-03-01', null);
    expect(ledgerRows()).toHaveLength(1);
    expect(ledgerRows()[0]).toMatchObject({ tx_type: 'expense', category: 'Rent/Utilities', description: 'Shop rent', total_amount_ngn: 600000, status: 'confirmed' });
    expect(ledgerRows()[0]!.recurring_occurrence_id).toBe(db.t.recurring_occurrences[0]!.id);
    expect(db.t.recurring_occurrences[0]).toMatchObject({ bill_id: b.id, due_date: '2027-03-01', expected_amount_ngn: 600000 });
    expect(txt(r)).toMatch(/Saved/); expect(btns(r)).toEqual([expect.stringMatching(/^TXU:/)]);             // the ledger's own Undo button
    expect(txt(r)).toMatch(/Shop rent.*next due Wed, 1 Mar 2028/s);
  });
  it('the only things written to transactions are the ledger\'s pending entry and the link: no amount or status is ever edited here', async () => {
    const b = bill(); await payBill(owner, b.id, null, 250000);
    const txWrites = db.writes.filter((w) => w.table === 'transactions');
    expect(txWrites.map((w) => w.op)).toEqual(['insert(createPendingBatch)', 'update']);
    expect(Object.keys(txWrites[1]!.payload)).toEqual(['recurring_occurrence_id']);
  });
  it('a part payment records only what was paid and leaves the balance', async () => {
    const b = bill();
    const r = await payBill(owner, b.id, null, 250000);
    expect(ledgerRows()[0]!.total_amount_ngn).toBe(250000);
    expect(txt(r)).toMatch(/₦250,000 of ₦600,000 recorded\. Balance ₦350,000/);
    const { cur } = await state(); expect(cur!.due).toBe('2027-03-01'); expect(cur!.occ!.paid).toBe(250000);
    const r2 = await payBill(owner, b.id, null, null);                                   // pay the rest
    expect(ledgerRows().map((t) => t.total_amount_ngn)).toEqual([250000, 350000]);
    expect(txt(r2)).toMatch(/next due Wed, 1 Mar 2028/);
  });
  it('Part paid asks for the amount, and the next message that is only an amount is the payment', async () => {
    const b = bill(); const k = mk();
    expect(txt(await askPartAmount(owner, k.kv, b.id, '2027-03-01'))).toMatch(/How much did you pay for \*Shop rent\*\?.*Balance: ₦600,000/s);
    expect(await billAmountReply(owner, k.kv, 'sold 2 lace 15k')).toBeNull();           // not mistaken for an amount
    expect(await billAmountReply(owner, k.kv, 'hello')).toBeNull();
    expect(ledgerRows()).toHaveLength(0);
    const r = await billAmountReply(owner, k.kv, '₦300,000');
    expect(txt(r!)).toMatch(/Saved/); expect(ledgerRows()[0]!.total_amount_ngn).toBe(300000); expect(k.m.has('billamt:2348000000001')).toBe(false);
    expect(await billAmountReply(owner, k.kv, '5k')).toBeNull();                         // nothing awaited any more
  });
  it('CANCEL stops the question; nothing is recorded', async () => {
    const b = bill(); const k = mk(); await askPartAmount(owner, k.kv, b.id, '2027-03-01');
    expect(txt((await billAmountReply(owner, k.kv, 'cancel'))!)).toMatch(/Nothing was recorded/); expect(ledgerRows()).toHaveLength(0);
  });
  it('BILL PAID rent 300k and BILL PAID rent', async () => {
    bill();
    await payBillByName(owner, 'rent 300k'); expect(ledgerRows()[0]!.total_amount_ngn).toBe(300000);
    await payBillByName(owner, 'rent'); expect(ledgerRows()[1]!.total_amount_ngn).toBe(300000);
  });
  it('an old reminder button (the bill has moved on) is refused and nothing is recorded', async () => {
    const b = bill({ next_due_date: '2027-03-01' });
    expect(txt(await payBill(owner, b.id, '2026-03-01', null))).toMatch(/out of date/); expect(ledgerRows()).toHaveLength(0);
  });
  it('after the entry allowance is used up the ledger says so, nothing is recorded and no "recorded" line is added', async () => {
    const b = bill(); db.wall = true;
    const r = await payBill(owner, b.id, null, null);
    expect(txt(r)).toMatch(/used all your entries/); expect(txt(r)).not.toMatch(/🧾/);        // no bill line: nothing was recorded expect(ledgerRows().every((t) => t.status === 'undone')).toBe(true);
    expect((await state()).cur!.due).toBe('2027-03-01');                                // still open
  });
  it('UNDO of the payment reopens the bill by itself (what is owed is computed from confirmed payments)', async () => {
    const b = bill(); await payBill(owner, b.id, null, null);
    expect((await state()).cur!.due).toBe('2028-03-01');
    ledgerRows()[0]!.status = 'undone';                                                   // the ledger's own Undo
    const s = await state(); expect(s.cur!.due).toBe('2027-03-01'); expect(s.cur!.occ!.paid).toBe(0);
  });
  it('an "about" bill closes on its first payment, whatever the real amount', async () => {
    const b = bill({ name: 'Electricity', name_key: 'electricity', frequency: 'monthly', next_due_date: '2027-03-05', anchor_day: 5, expected_amount_ngn: 20000, amount_is_estimate: true });
    await payBill(owner, b.id, null, 23500);
    const s = await state(); expect(s.cur!.due).toBe('2027-04-05'); expect(ledgerRows()[0]!.total_amount_ngn).toBe(23500);
  });
  it('a rent increase after a period started does not change what that period expects', async () => {
    const b = bill(); await payBill(owner, b.id, null, 250000);
    b.expected_amount_ngn = 700000;
    const s = await state(); expect(s.cur!.occ!.expected).toBe(600000);
  });
  it('the stored date only moves past a payment once it can no longer be undone', async () => {
    const b = bill(); await payBill(owner, b.id, null, null);
    await myBillsReply(owner); expect(b.next_due_date).toBe('2027-03-01');                // just paid: Undo is still possible
    vi.setSystemTime(new Date('2027-02-20T09:30:00+01:00'));
    await myBillsReply(owner); expect(b.next_due_date).toBe('2028-03-01');
  });
  it('another shop\'s bill cannot be paid', async () => {
    const b = bill({ business_id: 'b2' });
    expect(txt(await payBill(owner, b.id, null, null))).toMatch(/could not find that bill/); expect(ledgerRows()).toHaveLength(0);
  });
  it('a bad amount is refused', async () => { const b = bill(); expect(txt(await payBill(owner, b.id, null, 5_000_000_000))).toMatch(/could not use that amount/); expect(ledgerRows()).toHaveLength(0); });
  it('MY BILLS shows the balance of a part-paid bill and "overdue" only after the date', async () => {
    const b = bill(); await payBill(owner, b.id, null, 250000);
    expect(txt(await myBillsReply(owner))).toMatch(/₦250,000 of ₦600,000 recorded · balance ₦350,000/);
    setToday('2027-03-10'); expect(txt(await myBillsReply(owner))).toMatch(/⚠️ overdue: was due 1 Mar \(9 days ago\)/);
  });
});

describe('staff: the existing expense permission decides who can record a payment', () => {
  it('with the owner\'s switch on, staff can record a payment but must name the amount, and see no balance or bill list', async () => {
    bill();
    expect(txt(await payBillByName(staffOn, 'rent'))).toMatch(/how much was paid/);
    const r = await payBillByName(staffOn, 'rent 50k');
    expect(ledgerRows()[0]!.total_amount_ngn).toBe(50000); expect(txt(r)).toMatch(/Saved/); expect(txt(r)).not.toMatch(/Balance|600,000|next due/);
    expect(txt(await payBillByName(staffOn, 'pizza 5k'))).toMatch(/could not find that bill/);
  });
  it('with the switch off staff cannot record a payment at all', async () => {
    const b = bill();
    expect(txt(await payBill(staffOff, b.id, null, 5000))).toMatch(/permission/i); expect(txt(await payBillByName(staffOff, 'rent 5k'))).toMatch(/permission/i); expect(ledgerRows()).toHaveLength(0);
  });
  it('staff can never skip, finish, link, unlink or set up a bill', async () => {
    const b = bill(); const tx = expense();
    for (const r of [await skipBill(staffOn, { id: b.id }), await doneBill(staffOn, 'rent'), await linkExpense(staffOn, tx.id, b.id, '2027-03-01'), await unlinkExpense(staffOn, tx.id)]) expect(txt(r)).toMatch(/for the business owner/);
    expect(db.t.recurring_occurrences).toHaveLength(0); expect(tx.recurring_occurrence_id).toBeNull();
  });
});

describe('an expense the owner already recorded: counted, never duplicated', () => {
  it('a recorded payment of about the right amount, same category, unlinked, in range, is offered', async () => {
    const b = bill(); expense({ total_amount_ngn: 590000 });
    const c = await findCandidate('b1', b as never, '2027-03-01', 600000, '2027-02-20');
    expect(c).toMatchObject({ amount: 590000 });
  });
  it('not offered: wrong category, amount far off, already linked to a bill, not confirmed, or far too early', async () => {
    const b = bill();
    expense({ category: 'Marketing' }); expense({ total_amount_ngn: 100000 }); expense({ recurring_occurrence_id: 'occX' }); expense({ status: 'pending_confirm' }); expense({ transaction_date: '2026-06-01T10:00:00Z' });
    expect(await findCandidate('b1', b as never, '2027-03-01', 600000, '2027-02-20')).toBeNull();
  });
  it('Yes, that was it: links the existing expense and creates NO new one', async () => {
    const b = bill(); const tx = expense();
    const r = await linkExpense(owner, tx.id, b.id, '2027-03-01');
    expect(ledgerRows()).toHaveLength(1);                                                // still the one expense
    expect(tx.recurring_occurrence_id).toBe(db.t.recurring_occurrences[0]!.id);
    expect(db.writes.filter((w) => w.table === 'transactions').map((w) => Object.keys(w.payload))).toEqual([['recurring_occurrence_id']]);
    expect(txt(r)).toMatch(/nothing is counted twice/); expect(txt(r)).toMatch(/next due Wed, 1 Mar 2028/); expect(btns(r)).toEqual([`BILLUNLINK:${tx.id}`]);
  });
  it('Wrong one: undoes the link without touching the expense', async () => {
    const b = bill(); const tx = expense(); await linkExpense(owner, tx.id, b.id, '2027-03-01');
    expect(txt(await unlinkExpense(owner, tx.id))).toMatch(/Your expenses were not changed/); expect(tx.recurring_occurrence_id).toBeNull(); expect(tx.total_amount_ngn).toBe(600000);
    expect((await state()).cur!.due).toBe('2027-03-01');
  });
  it('refuses: an expense already counted for a bill, another shop\'s expense, a sale, an unconfirmed entry', async () => {
    const b = bill();
    expect(txt(await linkExpense(owner, expense({ recurring_occurrence_id: 'occX' }).id, b.id, '2027-03-01'))).toMatch(/already counted/);
    expect(txt(await linkExpense(owner, expense({ business_id: 'b2' }).id, b.id, '2027-03-01'))).toMatch(/could not find that payment/);
    expect(txt(await linkExpense(owner, expense({ tx_type: 'sale' }).id, b.id, '2027-03-01'))).toMatch(/could not find that payment/);
    expect(txt(await linkExpense(owner, expense({ status: 'pending_confirm' }).id, b.id, '2027-03-01'))).toMatch(/could not find that payment/);
  });
  it('a stale link button for an earlier period is refused', async () => { const b = bill(); const tx = expense(); expect(txt(await linkExpense(owner, tx.id, b.id, '2026-03-01'))).toMatch(/out of date/); expect(tx.recurring_occurrence_id).toBeNull(); });
});

describe('skip, and "that is all I will pay"', () => {
  it('Not this time passes over the period: no expense, the next one is shown, and it can be paid after all', async () => {
    const b = bill();
    const r = await skipBill(owner, { id: b.id, due: '2027-03-01' });
    expect(txt(r)).toMatch(/Skipped \*Shop rent\*.*Next due Wed, 1 Mar 2028/s); expect(ledgerRows()).toHaveLength(0);
    expect((await state()).cur!.due).toBe('2028-03-01');
  });
  it('is refused when something was already paid for that period', async () => { const b = bill(); await payBill(owner, b.id, null, 100000); expect(txt(await skipBill(owner, { id: b.id }))).toMatch(/already has ₦100,000 recorded/); });
  it('DONE closes a part-paid period at what was paid; with nothing paid it points to SKIP', async () => {
    const b = bill(); expect(txt(await doneBill(owner, 'rent'))).toMatch(/Nothing is recorded yet/);
    await payBill(owner, b.id, null, 400000);
    expect(txt(await doneBill(owner, 'rent'))).toMatch(/finished for Mon, 1 Mar 2027 at ₦400,000.*Next due Wed, 1 Mar 2028/s);
    expect((await state()).cur!.due).toBe('2028-03-01');
    ledgerRows()[0]!.status = 'undone'; expect((await state()).cur!.due).toBe('2027-03-01');   // the payment undone: no longer finished
  });
});

describe('reminders follow the bill\'s own frequency and date', () => {
  it('a yearly rent due 1 March sends nothing until it is within 60 days', async () => {
    bill();
    for (const d of ['2026-12-09', '2026-12-20', '2026-12-30']) { setToday(d); expect(await sendBillReminders(biz, d)).toBe(0); }   // 82, 71 and 61 days away: silent
    expect(sent).toHaveLength(0);
  });
  it('60 days before: one reminder with Paid / Part paid / Not this time and a save-up hint; the same stage never repeats', async () => {
    bill(); setToday('2026-12-31');
    expect(await sendBillReminders(biz, '2026-12-31')).toBe(1);
    const body = JSON.stringify(sent[0]!.body);
    expect(body).toMatch(/Shop rent.*is due in about 2 months/); expect(body).toMatch(/Put aside about ₦50,000 a month/);
    expect(body).toMatch(/BILLPAY:bill\d+:2027-03-01/); expect(body).toMatch(/BILLPART:/); expect(body).toMatch(/BILLSKIP:/);
    expect(await sendBillReminders(biz, '2026-12-31')).toBe(0); setToday('2027-01-05'); expect(await sendBillReminders(biz, '2027-01-05')).toBe(0);   // same stage, still once
  });
  it('a quiet day loses nothing: first seen at 45 days still sends the 60-day stage, once', async () => {
    bill(); setToday('2027-01-15'); expect(await sendBillReminders(biz, '2027-01-15')).toBe(1); expect(await sendBillReminders(biz, '2027-01-16')).toBe(0);
  });
  it('then 30, 7 and 0 days, then late', async () => {
    bill(); let n = 0;
    for (const d of ['2027-01-15', '2027-01-30', '2027-02-22', '2027-03-01', '2027-03-02']) { setToday(d); n += await sendBillReminders(biz, d); }
    expect(n).toBe(5); expect(sentText()).toMatch(/was due yesterday|was due/);
  });
  it('a paid bill gets no reminder; the next period waits for its own window', async () => {
    const b = bill(); await payBill(owner, b.id, null, null); sent.length = 0;
    setToday('2027-03-01'); expect(await sendBillReminders(biz, '2027-03-01')).toBe(0);
  });
  it('a part-paid bill reminds with the balance', async () => {
    const b = bill(); await payBill(owner, b.id, null, 250000); sent.length = 0; setToday('2027-03-01');
    await sendBillReminders(biz, '2027-03-01'); expect(sentText()).toMatch(/₦250,000 is already recorded\. Balance ₦350,000/);
  });
  it('an earlier expense that looks like the payment is offered first ("That was it"), instead of asking for a new payment', async () => {
    bill(); expense(); setToday('2027-03-01'); await sendBillReminders(biz, '2027-03-01');
    expect(sentText()).toMatch(/I found a payment you recorded/); expect(sentText()).toMatch(/BILLLINK:tx\d+:bill\d+:2027-03-01/);
  });
  it('paused and stopped bills are silent', async () => { bill({ status: 'paused' }); setToday('2027-03-01'); expect(await sendBillReminders(biz, '2027-03-01')).toBe(0); });
  it('"stop reminders" is respected', async () => { bill(); db.remindersOff = true; setToday('2027-03-01'); expect(await sendBillReminders(biz, '2027-03-01')).toBe(0); });
  it('at most three bill messages a morning; the rest wait for tomorrow', async () => {
    for (let i = 0; i < 5; i++) bill({ name: `Bill ${i}x`, name_key: `bill ${i}x`, frequency: 'monthly', next_due_date: '2027-02-21', anchor_day: 21 });
    expect(await sendBillReminders(biz, '2027-02-20')).toBe(3); setToday('2027-02-21'); expect(await sendBillReminders(biz, '2027-02-21')).toBe(3);
  });
  it('a failed send gives the claim back so tomorrow can try again', async () => {
    bill({ frequency: 'monthly', next_due_date: '2027-02-21', anchor_day: 21 });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    expect(await sendBillReminders(biz, '2027-02-20')).toBe(0); expect(db.t.outbound_log).toHaveLength(0);
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => { sent.push({ to: 'x', body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'w' }] }) }; }));
    expect(await sendBillReminders(biz, '2027-02-20')).toBe(1);
  });
  it('a lease about to end asks what to do, once', async () => {
    bill({ ends_on: '2027-03-15', next_due_date: '2027-03-01' }); setToday('2027-02-20');
    await sendBillReminders(biz, '2027-02-20'); expect(sentText()).toMatch(/The end date for \*Shop rent\* is/); expect(sentText()).toMatch(/Renewing\?.*Leaving\?/s);
    const before = sent.length; await sendBillReminders(biz, '2027-02-20'); expect(sent.length).toBe(before);
  });
  it('after the lease ends there are no more reminders', async () => { bill({ ends_on: '2026-12-31' }); setToday('2027-03-01'); expect(await sendBillReminders(biz, '2027-03-01')).toBe(0); });
  it('the reminder buttons fit WhatsApp (3 buttons, titles under 21 characters), also for a big amount', () => {
    const r = billReminderReply('2348000000001', { ...(bill({ expected_amount_ngn: 150000000 }) as never as Parameters<typeof billReminderReply>[1]) }, '2027-03-01', undefined, '2027-03-01', null);
    const t = r.toPayload() as any; expect(t.interactive.action.buttons).toHaveLength(3); for (const b of t.interactive.action.buttons) expect(b.reply.title.length).toBeLessThanOrEqual(20);
  });
});

describe('the profit note (never changes a number)', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00+01:00`);
  it('appears for the period that contains the due date, and only then', async () => {
    bill(); setToday('2027-03-20');
    const march = await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01'));
    expect(march[0]).toMatch(/Profit may look higher than it is: Shop rent \(₦600,000, due 1 Mar\) is not recorded as paid/);
    for (const [f, t] of [['2027-01-01', '2027-02-01'], ['2027-02-01', '2027-03-01'], ['2027-04-01', '2027-05-01']]) expect(await billsProfitNote('b1', day(f!), day(t!)), f).toEqual([]);
  });
  it('not before the due date, even for a period that includes it', async () => { bill(); setToday('2027-02-20'); expect(await billsProfitNote('b1', day('2027-02-01'), day('2027-04-01'))).toEqual([]); });
  it('disappears once the payment is recorded, and comes back if it is undone', async () => {
    const b = bill(); setToday('2027-03-20'); await payBill(owner, b.id, null, null);
    expect(await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01'))).toEqual([]);
    ledgerRows()[0]!.status = 'undone'; expect((await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01')))[0]).toMatch(/not recorded as paid/);
  });
  it('part-paid says so honestly, and a skipped period is not mentioned', async () => {
    const b = bill(); setToday('2027-03-20'); await payBill(owner, b.id, null, 200000);
    expect((await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01')))[0]).toMatch(/₦200,000 of ₦600,000 recorded.*only partly recorded/);
    db.t.recurring_occurrences[0]!.status = 'skipped'; expect(await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01'))).toEqual([]);
  });
  it('says nothing for paused bills, for periods before the bill was set up, or if the tables are missing', async () => {
    bill({ status: 'paused' }); setToday('2027-03-20'); expect(await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01'))).toEqual([]);
    db.t.recurring_bills = []; bill({ tracking_from: '2027-03-10' }); expect(await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01'))).toEqual([]);
    db.t.recurring_bills = []; bill(); db.failOccurrences = true; expect(Array.isArray(await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01')))).toBe(true);
  });
  it('lists at most three and counts the rest', async () => {
    for (let i = 0; i < 5; i++) bill({ name: `Bill ${i}x`, name_key: `bill ${i}x`, frequency: 'monthly', next_due_date: '2027-03-05', anchor_day: 5 });
    setToday('2027-03-20'); expect((await billsProfitNote('b1', day('2027-03-01'), day('2027-04-01')))[0]).toMatch(/and 2 more are not recorded as paid/);
  });
});

describe('guard rails in the source', () => {
  const src = fs.readFileSync(new URL('../flows/billPayments.ts', import.meta.url), 'utf8');
  it('the only edit this feature ever makes to an expense is the link; amounts and status are never written', () => {
    const updates = [...src.matchAll(/from\('transactions'\)\.update\(\{([^}]*)\}/g)].map((m) => m[1]!.trim());
    expect(updates.length).toBeGreaterThan(0); for (const u of updates) expect(u).toMatch(/^recurring_occurrence_id:/);
    expect(src).not.toMatch(/\.delete\(\)/);
  });
  it('uses the existing ledger path and no second ledger', () => { expect(src).toMatch(/createPendingBatch/); expect(src).toMatch(/confirmAndRespond/); expect(src).not.toMatch(/confirm_batch|ledger_summary|from\('expenses'\)/); });
});

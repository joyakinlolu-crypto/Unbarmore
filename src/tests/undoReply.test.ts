/** UNDO: the success message must not also say "Nothing to undo" (it used to: both texts were built on the same reply). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));
vi.mock('../flows/insights.js', () => ({ todayLine: async () => '📊 Today: Sales ₦0 · Spent ₦0 · Profit ₦0' }));
vi.mock('../flows/staffNotices.js', () => ({ notifyOwner: vi.fn(async () => 'sent') }));
vi.mock('../db/supabase.js', async (orig) => {
  const real = await orig<typeof import('../db/supabase.js')>();
  const { mem } = await import('./helpers/memDbSingleton.js');
  return { ...real, undoBatch: vi.fn(async (id: string) => { let n = 0; for (const r of mem.tables.transactions ?? []) if (r.batch_id === id && r.status !== 'undone') { r.status = 'undone'; n++; } return n > 0; }), refundQuota: vi.fn(async () => undefined), undoCharge: async (_o: string, f: () => Promise<unknown>) => { await f(); } };
});

import { mem } from './helpers/memDbSingleton.js';
import { undoAndRespond } from '../flows/ledger.js';

const body = (r: { toPayload(): Record<string, any> }) => { const p = r.toPayload() as any; return String(p.text?.body ?? p.interactive?.body?.text ?? ''); };
const actor = (staff = false) => ({ phone: '2348000000001', isStaff: staff, user: { id: 'u1' }, business: { id: 'b1', subscription_tier: 'growth_15k' } }) as never;
beforeEach(() => { mem.reset(); mem.tables.transactions = [{ id: 't1', business_id: 'b1', batch_id: 'bt1', status: 'confirmed', tx_type: 'sale', source_channel: 'whatsapp_text', logged_by_user_id: 'u1' }]; });

describe('UNDO replies', () => {
  it('a good undo says it was reversed, with today\'s line, and does NOT also say "Nothing to undo"', async () => {
    const t = body(await undoAndRespond(actor(), 'bt1'));
    expect(t).toContain('Reversed'); expect(t).toContain('Today:'); expect(t).not.toContain('Nothing to undo'); expect(t).not.toContain('REMOVE ENTRY');
  });
  it('a staff member\'s good undo is clean too', async () => {
    const t = body(await undoAndRespond(actor(true), 'bt1'));
    expect(t).toContain('Reversed'); expect(t).not.toContain('Nothing to undo');
  });
  it('nothing to undo (no entry, already undone, another shop\'s): only the "nothing to undo" words, never "Reversed"', async () => {
    expect(body(await undoAndRespond(actor(), null))).not.toContain('Reversed');
    mem.tables.transactions![0]!.status = 'undone';
    const again = body(await undoAndRespond(actor(), 'bt1')); expect(again).toContain('Nothing to undo'); expect(again).not.toContain('Reversed');
    mem.tables.transactions![0]!.status = 'confirmed'; mem.tables.transactions![0]!.business_id = 'other';
    const other = body(await undoAndRespond(actor(), 'bt1')); expect(other).toContain('Nothing to undo'); expect(other).not.toContain('Reversed');
  });
});

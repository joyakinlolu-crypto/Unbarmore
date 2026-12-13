import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => { Object.assign(process.env, { SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x', WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x' }); });
vi.mock('@supabase/supabase-js', async () => { const { mem } = await import('./helpers/memDbSingleton.js'); return { createClient: () => mem }; });
vi.mock('ioredis', () => ({ Redis: class { on() { return this; } } }));
vi.mock('bullmq', () => ({ Queue: class { add = vi.fn(); upsertJobScheduler = vi.fn(); }, Worker: class { on() { return this; } }, DelayedError: class extends Error {} }));

import { mem } from './helpers/memDbSingleton.js';
import { duplicateText, duplicateWarning, looksLikeRepeat, type PriorEntry } from '../flows/duplicateWarning.js';
import type { TxnDraft } from '../db/supabase.js';

const NOW = new Date('2026-12-14T12:00:00Z');                                  // 1:00 PM in Nigeria
const mins = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const draft = (over: Partial<TxnDraft> = {}) => ({ tx_type: 'sale', description: '2 gowns', total_amount_ngn: 6_000_000, ...over }) as Pick<TxnDraft, 'tx_type' | 'description' | 'total_amount_ngn'>;
const prior = (over: Partial<PriorEntry> = {}): PriorEntry => ({ batch_id: 'b1', tx_type: 'sale', description: '2 gowns', total_amount_ngn: 6_000_000, status: 'confirmed', created_at: mins(120), ...over });

describe('what counts as a repeat', () => {
  it('same kind, same amount, same words (any case or punctuation)', () => {
    expect(looksLikeRepeat(draft(), prior(), NOW)).toBe(true);
    expect(looksLikeRepeat(draft({ description: 'Sold 2 Gowns!' }), prior({ description: 'sold 2 gowns' }), NOW)).toBe(true);
  });
  it('different amount, different kind, or different words (when it was not just saved) is a different entry', () => {
    expect(looksLikeRepeat(draft({ total_amount_ngn: 6_000_001 }), prior(), NOW)).toBe(false);
    expect(looksLikeRepeat(draft({ tx_type: 'expense' }), prior(), NOW)).toBe(false);
    expect(looksLikeRepeat(draft({ description: '5 shirts' }), prior(), NOW)).toBe(false);
    expect(looksLikeRepeat(draft({ total_amount_ngn: 0 }), prior({ total_amount_ngn: 0 }), NOW)).toBe(false);
  });
  it('the same amount and kind saved in the last 15 minutes counts even if the words differ (typed, then voice-noted)', () => {
    expect(looksLikeRepeat(draft({ description: 'gowns' }), prior({ created_at: mins(5) }), NOW)).toBe(true);
    expect(looksLikeRepeat(draft({ description: 'gowns' }), prior({ created_at: mins(16) }), NOW)).toBe(false);
  });
});

describe('the note', () => {
  it('says what is already there, when, and that nothing is saved until Confirm', () => {
    const t = duplicateText([draft()], [prior()], NOW)!;
    expect(t).toContain('Looks like a repeat'); expect(t).toContain('₦6,000,000 sale'); expect(t).toContain('already saved the same today at 11:00 AM'); expect(t).toContain('nothing is saved until you tap Confirm');
  });
  it('says "waiting" for an entry that has not been confirmed yet, and "yesterday" for last night', () => {
    expect(duplicateText([draft()], [prior({ status: 'pending_confirm', created_at: mins(3) })], NOW)).toContain('already have waiting the same today');
    expect(duplicateText([draft()], [prior({ created_at: new Date('2026-12-13T16:30:00Z').toISOString() })], NOW)).toContain('yesterday at 5:30 PM');
  });
  it('nothing to say when nothing matches; one earlier entry is never matched by two new ones; each repeat gets its own line', () => {
    expect(duplicateText([draft()], [], NOW)).toBeNull();
    expect(duplicateText([draft({ total_amount_ngn: 10 })], [prior()], NOW)).toBeNull();
    expect(duplicateText([draft(), draft()], [prior()], NOW)!.match(/•/g)).toHaveLength(1);
    expect(duplicateText([draft(), draft({ tx_type: 'expense', description: 'fuel', total_amount_ngn: 5000 })], [prior(), prior({ tx_type: 'expense', description: 'fuel', total_amount_ngn: 5000 })], NOW)!.match(/•/g)).toHaveLength(2);
  });
});

describe('reading what is already saved', () => {
  beforeEach(() => { mem.reset(); });
  const row = (over: Record<string, unknown>) => ({ id: `t${Math.random()}`, business_id: 'biz1', batch_id: 'old', tx_type: 'sale', description: '2 gowns', total_amount_ngn: 6_000_000, status: 'confirmed', created_at: mins(120), ...over });
  it('finds a saved or waiting entry of the last 24 hours for THIS business, and ignores the batch being proposed', async () => {
    mem.tables.transactions = [row({}), row({ id: 'mine', batch_id: 'new1', created_at: mins(0) })];
    expect(await duplicateWarning('biz1', [draft()], 'new1', NOW)).toContain('already saved');
    mem.tables.transactions = [row({ id: 'mine', batch_id: 'new1', created_at: mins(0) })];
    expect(await duplicateWarning('biz1', [draft()], 'new1', NOW)).toBeNull();
  });
  it('ignores other businesses, undone entries, and entries older than 24 hours', async () => {
    mem.tables.transactions = [row({ business_id: 'other' }), row({ status: 'undone' }), row({ created_at: mins(25 * 60) })];
    expect(await duplicateWarning('biz1', [draft()], 'new1', NOW)).toBeNull();
  });
  it('never throws into the owner\'s message if the lookup fails (the caller also guards it)', async () => {
    mem.failTables.add('transactions');
    await expect(duplicateWarning('biz1', [draft()], 'new1', NOW)).resolves.toBeNull();
  });
});

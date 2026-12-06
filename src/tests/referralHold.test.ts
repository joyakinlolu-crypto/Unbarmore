import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REFERRAL } from '../config/plans.js';
import { parseReversalEvent, toSummary, walletLines } from '../lib/referralHold.js';

describe('refund / dispute payloads', () => {
  it('reads the original payment reference and the refunded amount (kobo → naira) from refund events', () => {
    expect(parseReversalEvent({ event: 'refund.processed', data: { transaction_reference: 'T123', amount: '1000000', currency: 'NGN' } }))
      .toEqual({ reference: 'T123', kind: 'refund', event: 'refund.processed', amountNgn: 10000 });
  });
  it('reads a dispute whose transaction is nested', () => {
    expect(parseReversalEvent({ event: 'charge.dispute.create', data: { transaction: { reference: 'T9' } } })?.reference).toBe('T9');
  });
  it('ignores other events, and returns null (not a guess) when no reference is found', () => {
    expect(parseReversalEvent({ event: 'charge.success', data: { reference: 'x' } })).toBeNull();
    expect(parseReversalEvent({ event: 'refund.pending', data: { amount: '5' } })).toBeNull();
  });
});

describe('what the owner sees', () => {
  const s = toSummary({ available: 2500, pending: 3000, disputed: 0, withdrawn: 7000, payout_pending: 0, reversed: 1500, review: 0, held: [{ amount: 3000, available_at: '2026-12-20T10:00:00Z' }] })!;
  it('keeps pending apart from available, with the release date', () => {
    const t = walletLines(s).join('\n');
    expect(t).toContain('Available to withdraw: *₦2,500*');
    expect(t).toContain('Pending: *₦3,000* (not withdrawable yet)');
    expect(t).toContain('becomes available on 20 Dec');
    expect(t).toContain('Withdrawn so far: ₦7,000');
    expect(t).toContain('Cancelled');
  });
  it('shows no pending line when nothing is pending', () => {
    expect(walletLines({ ...s, pending: 0, held: [] }).join('\n')).not.toContain('Pending');
  });
});

describe('the copies of the hold days agree', () => {
  it('TypeScript, web copy and migration 033 all say 14 / 30', () => {
    expect(REFERRAL.HOLD_DAYS).toEqual({ monthly: 14, annual: 30 });
    expect(readFileSync('web/src/lib/referral.ts', 'utf8')).toContain('HOLD_DAYS = { monthly: 14, annual: 30 }');
    const sql = readFileSync('supabase/migrations/033_referral_hold_and_reversals.sql', 'utf8');
    expect(sql).toContain("INTERVAL '30 days' ELSE INTERVAL '14 days'");
  });
});

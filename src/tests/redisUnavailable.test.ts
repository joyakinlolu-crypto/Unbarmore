/**
 * WHAT HAPPENS TO "SEND AT MOST ONCE" WHEN REDIS IS UNAVAILABLE. Redis points at a port nobody listens on.
 * Documented behaviour (docs/OPERATIONS.md): the duplicate-message guard for NOTIFICATIONS fails OPEN: the message is sent anyway, so a retry in that window CAN
 * deliver the same notification twice. A duplicated message is chosen over a silent one. The duplicate-DELIVERY guard for inbound messages does not use Redis
 * (it is the processed_messages table in Postgres), and the money lifecycle's own queue throws instead of guessing.
 */
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://127.0.0.1:1',                       // nothing listens here
  });
});
import { __sendOnceRedis, sendOnce } from '../lib/sendOnce.js';
import { queueLedgerAction, settleScopeSafely, __ledgerActionsRedis } from '../lib/ledgerActions.js';

describe('Redis unavailable', () => {
  it('notifications FAIL OPEN: the message is sent (never swallowed), and a retry in the same outage sends it again (a duplicate, by design)', async () => {
    let sent = 0;
    const first = await sendOnce('t:outage', async () => { sent += 1; return 'ok'; });
    const retry = await sendOnce('t:outage', async () => { sent += 1; return 'ok'; });
    expect(first).toEqual({ sent: true, value: 'ok' }); expect(retry).toEqual({ sent: true, value: 'ok' }); expect(sent).toBe(2);
  }, 30_000);
  it('a send that itself fails still throws (so the job can retry): failing open never hides a real error', async () => {
    await expect(sendOnce('t:outage2', async () => { throw new Error('WhatsApp 500'); })).rejects.toThrow('WhatsApp 500');
  }, 30_000);
  it('the settlement queue refuses to guess: with the database down AND Redis down the settlement throws, so the job retries (and nothing is refunded)', async () => {
    await expect(queueLedgerAction('msg:x', 'settle', null)).rejects.toThrow();
  }, 30_000);
  it('settleScopeSafely with the database unreachable and Redis down throws SettlementUnavailableError', async () => {
    await expect(settleScopeSafely('msg:y', null)).rejects.toMatchObject({ name: 'SettlementUnavailableError' });
  }, 60_000);
  it('cleanup', async () => { __sendOnceRedis().disconnect(); __ledgerActionsRedis().disconnect(); });
});

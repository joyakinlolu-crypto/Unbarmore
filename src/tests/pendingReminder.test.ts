import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
    REDIS_URL: 'redis://localhost:6379',
  });
});

import { pendingLines } from '../flows/pendingReminder.js';

const p = (entries: number, batches = 1) => ({ entries, batches, newestBatch: entries ? 'b1' : null });

describe('9 PM: entries waiting for Confirm', () => {
  it('says nothing when nothing is waiting', () => expect(pendingLines(p(0), 3)).toEqual([]));
  it('names the entries and that they are not counted yet', () => {
    const t = pendingLines(p(2), 1).join('\n');
    expect(t).toContain('*2 entries*');
    expect(t).toContain('waiting for your ✅ *Confirm*');
    expect(t).toContain('not in your sales or profit');
    expect(t).not.toContain('Nothing is *confirmed*');
  });
  it('when nothing at all was confirmed today, says so instead of "nothing recorded"', () => {
    expect(pendingLines(p(1), 0).join('\n')).toContain('Nothing is *confirmed* yet today.');
  });
  it('one entry reads in the singular', () => expect(pendingLines(p(1), 2).join('\n')).toContain('*1 entry* you logged is waiting'));
  it('several batches: tells her to tap the latest and that the rest follow tomorrow', () => {
    expect(pendingLines(p(5, 3), 1).join('\n')).toContain('Tap Confirm for the latest one now');
    expect(pendingLines(p(2, 1), 1).join('\n')).not.toContain('Tap Confirm for the latest');
  });
});

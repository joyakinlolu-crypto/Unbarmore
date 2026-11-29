import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.assign(process.env, {
    SUPABASE_URL: 'http://x.co', SUPABASE_SERVICE_ROLE_KEY: 'x', WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: 'x',
    WHATSAPP_DISPLAY_NUMBER: '2348000000000', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'verify-token-123', GEMINI_API_KEY: 'x',
  });
});

import { estimateMinutes, etaLine } from '../lib/eta.js';
import { isStuck, STUCK_AFTER_HOURS } from '../jobs/stuckVideos.js';
import { CLEANUP_BUCKETS, RETENTION_DAYS, selectExpired, type StoredFile } from '../jobs/storageCleanup.js';

describe('honest wait estimate', () => {
  it('nobody ahead: about 2 minutes, like before', () => {
    expect(estimateMinutes(0)).toBe(2);
    expect(etaLine(0)).toMatch(/about 2 minutes/); expect(etaLine(0)).not.toMatch(/busy/);
  });
  it('grows with the line when videos are made one at a time', () => {
    expect(estimateMinutes(5, 1)).toBe(12);
    expect(etaLine(5, 1)).toMatch(/5 videos are ahead of yours/); expect(etaLine(5, 1)).toMatch(/about 12 minutes/);
    expect(etaLine(1, 1)).toMatch(/1 video is ahead/);
  });
  it('shrinks by itself on a bigger server (more at once), with no code change', () => {
    expect(estimateMinutes(6, 3)).toBeLessThan(estimateMinutes(6, 1));
    expect(estimateMinutes(6, 3)).toBe(6);              // 6 ahead, 3 at a time: 2 rounds ahead + its own = 3 rounds × 2 min
  });
  it('long waits are said in hours; nonsense inputs are safe', () => {
    expect(etaLine(60, 1)).toMatch(/about 2 hours/);
    expect(estimateMinutes(-3, 0, 2)).toBe(2);
    expect(estimateMinutes(Number.NaN as number, 1)).toBeGreaterThanOrEqual(1);
  });
});

describe('a video that never finishes is given up on', () => {
  const now = Date.parse('2026-12-01T12:00:00Z'), ago = (h: number) => new Date(now - h * 3_600_000).toISOString();
  it('only queued or processing videos older than the limit', () => {
    expect(isStuck('queued', ago(STUCK_AFTER_HOURS + 0.1), now)).toBe(true);
    expect(isStuck('processing', ago(STUCK_AFTER_HOURS + 1), now)).toBe(true);
    expect(isStuck('queued', ago(STUCK_AFTER_HOURS - 0.5), now)).toBe(false);
    expect(isStuck('completed', ago(100), now)).toBe(false);
    expect(isStuck('failed', ago(100), now)).toBe(false);
  });
  it('gives up long before WhatsApp\'s 24-hour window closes, so the owner can still be told', () => expect(STUCK_AFTER_HOURS).toBeLessThan(12));
});

describe('storage cleanup never touches what must be kept', () => {
  const day = 86_400_000, now = Date.parse('2026-12-01T00:00:00Z'), cutoff = now - RETENTION_DAYS * day;
  const f = (name: string, daysOld: number, id: string | null = 'x'): StoredFile => ({ name, id, created_at: new Date(now - daysOld * day).toISOString() });
  it('deletes old generated files and keeps recent ones', () => {
    const out = selectExpired([f('a.mp4', 60), f('b.mp4', 10), f('c.png', 46), f('d.png', 44)], 'shop1', cutoff);
    expect(out).toEqual(['shop1/a.mp4', 'shop1/c.png']);
  });
  it('never deletes a logo, however old', () => {
    expect(selectExpired([f('logo.png', 400), f('logo-auto.png', 400), f('Logo.PNG', 400), f('video-logo-x.png', 400)], 'shop1', cutoff)).toEqual(['shop1/video-logo-x.png']);
  });
  it('skips folders and files with no date', () => {
    expect(selectExpired([f('flyers', 400, null), { name: 'x.png', id: 'x', created_at: null }, { name: 'y.png', id: 'y' }], 'shop1', cutoff)).toEqual([]);
  });
  it('builds paths for sub-folders', () => expect(selectExpired([f('1.png', 90)], 'shop1/flyers', cutoff)).toEqual(['shop1/flyers/1.png']));
  it('only ever looks in the buckets for generated media: never the receipts bucket', () => {
    expect([...CLEANUP_BUCKETS]).toEqual(['videos', 'cleaned-images', 'raw-images']);
    expect(CLEANUP_BUCKETS as readonly string[]).not.toContain('pdf-receipts');
  });
  it('keeps files for 45 days by default', () => expect(RETENTION_DAYS).toBe(45));
});

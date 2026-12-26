/** Admin: the new layout, the check-in messages (approved wording), and "Send to my prospecting line" (the bot picks the recipient; the website can not). */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ admin: true, shop: { id: '11111111-1111-4111-8111-111111111111', name: 'Ada Fabrics' } as Record<string, unknown> | null, calls: [] as { path: string; body: unknown }[], bot: { status: 200, json: { ok: true, to_tail: '4567' } as unknown }, audits: [] as unknown[][], path: '/admin' }));
vi.mock('@/lib/admin', () => ({ requireAdmin: async () => { if (!h.admin) throw new Error('REDIRECT:/admin/login'); }, audit: async (...a: unknown[]) => { h.audits.push(a); }, endAdminSession: async () => undefined, endViewAs: async () => undefined, startViewAs: async () => undefined }));
vi.mock('@/lib/supabase', () => ({ db: { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.shop, error: null }) }; return q; } } }));
vi.mock('@/lib/botApi', () => ({ callBot: async (path: string, body: unknown) => { h.calls.push({ path, body }); return h.bot; } }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); }, usePathname: () => h.path }));

import { checkInMessage, handoffNote } from '@/lib/checkIn';
import { sendCheckIn } from '@/app/admin/(console)/actions';
import AdminNav, { adminTab } from '@/components/AdminNav';
import CheckIn from '@/components/CheckIn';
import AdminMore from '@/app/admin/(console)/more/page';

const ID = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { h.admin = true; h.shop = { id: ID, name: 'Ada Fabrics' }; h.calls = []; h.bot = { status: 200, json: { ok: true, to_tail: '4567' } }; h.audits = []; h.path = '/admin'; });

describe('the check-in message fits what the shop has done (approved wording)', () => {
  it('1 to 3 days, nothing recorded', () => {
    expect(checkInMessage({ name: 'Ada Fabrics', status: 'never_started', ageDays: 2 })).toBe('Hi Ada Fabrics, this is Joy from Unbarmore. I saw you signed up 2 days ago but nothing is recorded yet. Is something in the way? The quickest start is a voice note to the bot, like "sold 2 bags of rice 30k cash". Tell me what you sell and I will show you exactly what to send.');
    expect(checkInMessage({ name: 'Ada', status: 'never_started', ageDays: 1 })).toContain('signed up 1 day ago');
  });
  it('4 days or more, nothing recorded', () => {
    expect(checkInMessage({ name: 'Ada Fabrics', status: 'never_started', ageDays: 9 })).toBe('Hi Ada Fabrics, Joy from Unbarmore here. You signed up 9 days ago and nothing is recorded yet, so I want to ask honestly: what stopped you? Was it time, not sure how to use it, or it does not fit your business? Any answer helps me, and if you are not sure how, I can walk you through it in 2 minutes.');
  });
  it('used it, then went quiet', () => {
    expect(checkInMessage({ name: 'Ada Fabrics', status: 'stalled', ageDays: 30 })).toBe('Hi Ada Fabrics, Joy from Unbarmore. You were recording for a while and then it stopped. Did something go wrong, or did it not help enough? Your records are all still safe.');
  });
  it('anyone else gets a plain opening to finish; the sender name can change', () => {
    expect(checkInMessage({ name: 'Ada', status: 'habit', ageDays: 30 })).toBe('Hi Ada, this is Joy from Unbarmore. ');
    expect(checkInMessage({ name: 'Ada', status: 'stalled', ageDays: 30 }, 'Tunde')).toContain('Tunde from Unbarmore');
  });
});

describe('Send to my prospecting line', () => {
  it('asks the bot with the shop id and the message only (never a phone number), and logs it', async () => {
    const r = await sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy from Unbarmore.');
    expect(r).toEqual({ ok: true, to_tail: '4567' });
    expect(h.calls).toEqual([{ path: '/internal/handoff', body: { business_id: ID, message: 'Hi Ada Fabrics, this is Joy from Unbarmore.' } }]);
    expect(h.audits[0]?.[0]).toBe('check_in'); expect(h.audits[0]?.[2]).toEqual({ sent: true });
  });
  it('not an admin: nothing is sent', async () => {
    h.admin = false; await expect(sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy.')).rejects.toThrow('REDIRECT:/admin/login'); expect(h.calls).toHaveLength(0);
  });
  it('a bad id, an empty message or an unknown shop: nothing is sent', async () => {
    expect((await sendCheckIn('nope', 'Hi Ada Fabrics, this is Joy.')).ok).toBe(false);
    expect((await sendCheckIn(ID, 'hi')).ok).toBe(false);
    h.shop = null; expect((await sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy.')).ok).toBe(false);
    expect(h.calls).toHaveLength(0);
  });
  it('the window is closed: the reason comes back and the admin is told what to do', async () => {
    h.bot = { status: 409, json: { ok: false, reason: 'window_closed' } };
    const r = await sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy.');
    expect(handoffNote(r)).toContain('Send "Hi" to the bot from that line, then try again.');
    expect(h.audits[0]?.[2]).toEqual({ sent: false, reason: 'window_closed' });
  });
  it('the bot is down: "could not be reached", not a silent failure', async () => {
    h.bot = { status: 502, json: null };
    expect(handoffNote(await sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy.'))).toContain('could not be reached');
  });
});

describe('the check-in box', () => {
  it('shows the message to edit, the main button, and the plain link with the same message', () => {
    const html = renderToStaticMarkup(<CheckIn id={ID} phone="2348031234567" initial="Hi Ada, this is Joy from Unbarmore." />);
    expect(html).toContain('Message (you can change it)'); expect(html).toContain('Hi Ada, this is Joy from Unbarmore.');
    expect(html).toContain('📲 Send to my prospecting line'); expect(html).toContain(`https://wa.me/2348031234567?text=${encodeURIComponent('Hi Ada, this is Joy from Unbarmore.')}`);
  });
  it('in a list it starts closed, as one small Message button', () => {
    const html = renderToStaticMarkup(<CheckIn id={ID} phone="2348031234567" initial="Hi" compact />);
    expect(html).toContain('💬 Message'); expect(html).not.toContain('textarea');
  });
});

describe('the new admin layout', () => {
  it('four places: Today, Shops, Money (revenue and payouts), More; pages reached from More light up More', () => {
    expect(adminTab('/admin')).toBe('today'); expect(adminTab('/admin/shops/abc')).toBe('shops'); expect(adminTab('/admin/revenue')).toBe('money'); expect(adminTab('/admin/payouts')).toBe('money');
    for (const p of ['/admin/more', '/admin/referrals', '/admin/audit']) expect(adminTab(p)).toBe('more');
    h.path = '/admin/audit'; const html = renderToStaticMarkup(<AdminNav />);
    for (const l of ['Today', 'Shops', 'Money', 'More']) expect(html).toContain(`>${l}</a>`);
    expect(html.match(/aria-current="page"/g)).toHaveLength(2);           // the top tabs and the bottom bar, both on More
  });
  it('More lists payouts, referrals and the activity log', () => {
    const html = renderToStaticMarkup(<AdminMore />);
    for (const href of ['/admin/payouts', '/admin/referrals', '/admin/audit']) expect(html).toContain(`href="${href}"`);
  });
});

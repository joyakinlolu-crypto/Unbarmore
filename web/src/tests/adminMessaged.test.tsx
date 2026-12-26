/** Admin: shops already messaged are remembered (any way it was sent), wait 7 days, and come back with "Message again"; the status numbers open the shops behind them. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ admin: true, shop: { id: '11111111-1111-4111-8111-111111111111', name: 'Ada Fabrics' } as Record<string, unknown> | null, audits: [] as unknown[][], revalidated: [] as string[] }));
vi.mock('@/lib/admin', () => ({ requireAdmin: async () => { if (!h.admin) throw new Error('REDIRECT:/admin/login'); }, audit: async (...a: unknown[]) => { h.audits.push(a); }, endAdminSession: async () => undefined, endViewAs: async () => undefined, startViewAs: async () => undefined }));
vi.mock('@/lib/supabase', () => ({ db: { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: h.shop, error: null }) }; return q; } } }));
vi.mock('@/lib/botApi', () => ({ callBot: async () => ({ status: 200, json: { ok: true, to_tail: '4567' } }) }));
vi.mock('next/cache', () => ({ revalidatePath: (p: string) => { h.revalidated.push(p); } }));
vi.mock('next/navigation', () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); }, usePathname: () => '/admin' }));

import { checkInState, daysAgo, isCheckIn, STATUS_MEANS } from '@/lib/adminMetrics';
import { noteCheckIn, sendCheckIn } from '@/app/admin/(console)/actions';
import AttentionList from '@/components/AttentionList';
import CheckIn from '@/components/CheckIn';

const ID = '11111111-1111-4111-8111-111111111111';
const ago = (d: number) => new Date(Date.now() - d * 86_400_000 - 60_000).toISOString();
beforeEach(() => { h.admin = true; h.shop = { id: ID, name: 'Ada Fabrics' }; h.audits = []; h.revalidated = []; });

describe('what counts as messaged', () => {
  it('sent to the prospecting line, opened on this phone, or marked by hand; a send that failed does not count', () => {
    expect(isCheckIn({ action: 'check_in', detail: { sent: true } })).toBe(true);
    expect(isCheckIn({ action: 'check_in', detail: { sent: false, reason: 'window_closed' } })).toBe(false);
    expect(isCheckIn({ action: 'check_in_opened', detail: {} })).toBe(true); expect(isCheckIn({ action: 'check_in_marked', detail: {} })).toBe(true);
    expect(isCheckIn({ action: 'view_as', detail: {} })).toBe(false);
  });
  it('waiting for 7 days, then "message again"', () => {
    expect(checkInState(null)).toBe('none'); expect(checkInState(ago(2))).toBe('waiting'); expect(checkInState(ago(6))).toBe('waiting'); expect(checkInState(ago(8))).toBe('again');
    expect(daysAgo(ago(0))).toBe('today'); expect(daysAgo(ago(1))).toBe('yesterday'); expect(daysAgo(ago(9))).toBe('9 days ago');
  });
});

describe('the lists on Today', () => {
  const items = [
    { id: 'a1', name: 'Kemi Hair', note: '5d old', message: 'Hi Kemi', phone: '2348051112222', lastMessagedAt: null },
    { id: 'b2', name: 'Bayo Phones', note: '2d old', message: 'Hi Bayo', phone: '2348063334444', lastMessagedAt: ago(2), timesMessaged: 1 },
    { id: 'c3', name: 'Tola Foods', note: '12d old', message: 'Hi Tola', phone: '2348070000000', lastMessagedAt: ago(9), timesMessaged: 2 },
  ];
  it('a shop messaged 2 days ago moves to "Messaged, waiting" with no Message button; one messaged 9 days ago comes back with "Message again"', () => {
    const html = renderToStaticMarkup(<AttentionList title="🔴 Signed up, never recorded anything" empty="Everyone has started." items={items} />);
    expect(html).toContain('2 to message');
    const [top, waiting] = html.split('⏳ Messaged, waiting');
    expect(top).toContain('Kemi Hair'); expect(top).toContain('💬 Message</button>');
    expect(top).toContain('Tola Foods'); expect(top).toContain('Messaged 9 days ago, no change yet'); expect(top).toContain('💬 Message again');
    expect(top).not.toContain('Bayo Phones');
    expect(waiting).toContain('(1)'); expect(waiting).toContain('Bayo Phones'); expect(waiting).toContain('messaged 2 days ago'); expect(waiting).not.toContain('Message</button>');
  });
  it('everyone messaged: it says so instead of an empty list', () => {
    const html = renderToStaticMarkup(<AttentionList title="x" empty="none" items={[items[1]!]} />);
    expect(html).toContain('Everyone here has been messaged.'); expect(html).not.toContain('to message</span>');
  });
});

describe('remembering a message sent any way', () => {
  it('"Open on this phone" and "I already messaged them" are both saved, and Today refreshes', async () => {
    expect(await noteCheckIn(ID, 'opened')).toEqual({ ok: true }); expect(h.audits[0]?.[0]).toBe('check_in_opened');
    expect(await noteCheckIn(ID, 'marked')).toEqual({ ok: true }); expect(h.audits[1]?.[0]).toBe('check_in_marked');
    expect(h.revalidated).toContain('/admin');
  });
  it('a sent check-in refreshes Today too', async () => {
    await sendCheckIn(ID, 'Hi Ada Fabrics, this is Joy.'); expect(h.revalidated).toContain('/admin');
  });
  it('not an admin, a bad id, an unknown way or an unknown shop: nothing is saved', async () => {
    h.admin = false; await expect(noteCheckIn(ID, 'marked')).rejects.toThrow('REDIRECT'); h.admin = true;
    expect((await noteCheckIn('nope', 'marked')).ok).toBe(false);
    expect((await noteCheckIn(ID, 'sent' as never)).ok).toBe(false);
    h.shop = null; expect((await noteCheckIn(ID, 'marked')).ok).toBe(false);
    expect(h.audits).toHaveLength(0);
  });
  it('the box offers "I already messaged them"', () => {
    expect(renderToStaticMarkup(<CheckIn id={ID} phone="2348031234567" initial="Hi Ada, this is Joy." />)).toContain('✅ I already messaged them');
  });
});

describe('what each status means is written down', () => {
  it('Trying, Habit and the others each have one plain line', () => {
    expect(STATUS_MEANS.trying).toBe('Recorded on 1 to 3 of the last 7 days'); expect(STATUS_MEANS.habit).toBe('Recorded on 4 or more of the last 7 days');
    expect(Object.keys(STATUS_MEANS).sort()).toEqual(['habit', 'never_started', 'new', 'stalled', 'trying']);
  });
});

describe('"They replied"', () => {
  it('is saved as a reply (not a new message), and the waiting list shows it instead of the button', async () => {
    expect(await noteCheckIn(ID, 'replied')).toEqual({ ok: true }); expect(h.audits[0]?.[0]).toBe('check_in_replied');
    expect(isCheckIn({ action: 'check_in_replied', detail: {} })).toBe(true);
    const item = { id: 'b2', name: 'Bayo Phones', note: '2d old', message: 'Hi', phone: null, lastMessagedAt: ago(2), timesMessaged: 1 };
    const before = renderToStaticMarkup(<AttentionList title="x" empty="none" items={[item]} />);
    expect(before).toContain('They replied</button>');
    const after = renderToStaticMarkup(<AttentionList title="x" empty="none" items={[{ ...item, repliedAt: ago(1) }]} />);
    expect(after).toContain('💬 replied yesterday'); expect(after).not.toContain('They replied</button>');
  });
});


/** The floating "+ Entry" / "Log" buttons must never sit on top of a page's own typing box (the advisor), and that typing box must be easy to see. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ path: '/dashboard' as string | null }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path }));

import Chat from '@/components/Chat';
import FloatingActions, { floatingHidden, NO_FLOATING_ON } from '@/components/FloatingActions';

const shown = (showEntry = true) => renderToStaticMarkup(<FloatingActions showEntry={showEntry} waLink="https://wa.me/2348000000000?text=Hi" />);
beforeEach(() => { nav.path = '/dashboard'; });

describe('floating buttons', () => {
  it('shown on the everyday pages, both buttons', () => {
    for (const p of ['/dashboard', '/ledger', '/charts', '/plans', '/settings', '/referrals']) { nav.path = p; const h = shown(); expect(h, p).toContain('＋ Entry'); expect(h, p).toContain('Log'); }
  });
  it('NOT shown on the advisor, so they can not cover the typing bar (also with a trailing path or query-less variants)', () => {
    for (const p of ['/advisor', '/advisor/']) { nav.path = p; expect(shown(), p).toBe(''); }
    expect(floatingHidden('/advisor/x')).toBe(true); expect(floatingHidden('/advisors')).toBe(false); expect(floatingHidden('/dashboard/advisor')).toBe(false); expect(floatingHidden(null)).toBe(false);
    expect(NO_FLOATING_ON).toEqual(['/advisor']);
  });
  it('the admin read-only view still gets no "+ Entry", only "Log"', () => { const h = shown(false); expect(h).not.toContain('＋ Entry'); expect(h).toContain('Log'); });
});

describe('the advisor typing bar', () => {
  const html = renderToStaticMarkup(<Chat name="Ada Fabrics" initial={[]} tier="starter_5k" bot="2348000000000" freeLeft={null} freeLimit={3} prefill="" />);
  it('has a clear label and prompt, a visible border and a Send button with a word on it, not only an icon', () => {
    expect(html).toContain('placeholder="Type your question here…"'); expect(html).toContain('aria-label="Type your question for the advisor"');
    expect(html).toContain('border-2 border-slate-300'); expect(html).toContain('min-h-12'); expect(html).toMatch(/<button[^>]*>.*Send<\/button>/s);
  });
  it('a shop that used up its free chats is told to upgrade in the same box', () => {
    const h = renderToStaticMarkup(<Chat name="Ada" initial={[]} tier="free_limited" bot="2348000000000" freeLeft={0} freeLimit={3} prefill="" />);
    expect(h).toContain('Upgrade to keep chatting'); expect(h).toContain('disabled');
  });
});

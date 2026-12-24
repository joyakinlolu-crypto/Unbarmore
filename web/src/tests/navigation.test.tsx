/** The bottom bar: Home, Ledger, a raised + (three ways to record), Stock, More. Nothing floats over the page. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ path: '/dashboard' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.path }));
vi.hoisted(() => { process.env.JWT_SECRET = 'x'.repeat(40); process.env.SUPABASE_URL = 'http://x.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; });
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ requireSession: async () => ({ business: { id: 'b1' } }) }));
vi.mock('@/lib/whatsapp', () => ({ botNumber: () => '2348000000000' }));

import Nav, { activeTab } from '@/components/Nav';
import More from '@/app/(app)/more/page';

describe('the bottom bar', () => {
  const html = (readOnly = false) => renderToStaticMarkup(<Nav waLink="https://wa.me/2348000000000?text=Hi" readOnly={readOnly} />);
  it('five slots in this order: Home, Ledger, the + button, Stock, More', () => {
    const h = html(); const at = (x: string) => h.indexOf(x);
    expect(at('>Home<')).toBeLessThan(at('>Ledger<')); expect(at('>Ledger<')).toBeLessThan(at('aria-label="Record something"')); expect(at('aria-label="Record something"')).toBeLessThan(at('>Stock<')); expect(at('>Stock<')).toBeLessThan(at('>More<'));
    for (const old of ['Overview', '>Charts<', '>Advisor<', '>Money<', '>Settings<']) expect(h, old).not.toContain(old);
  });
  it("the admin's read-only view has no + button", () => { expect(html(true)).not.toContain('aria-label="Record something"'); });
  it('each page lights up the right tab; pages reached from More light up More', () => {
    expect(activeTab('/dashboard')).toBe('home'); expect(activeTab('/ledger')).toBe('ledger'); expect(activeTab('/stock')).toBe('stock');
    for (const p of ['/more', '/month', '/charts', '/advisor', '/invoices', '/referrals', '/settings', '/plans']) expect(activeTab(p), p).toBe('more');
    expect(activeTab('/entry')).toBeNull(); expect(activeTab('/stockists')).toBeNull();
    nav.path = '/stock'; expect(html()).toMatch(/aria-current="page"[^>]*href="\/stock"|href="\/stock"[^>]*aria-current="page"/);
  });
});

describe('More', () => {
  it('lists everything that is not an everyday tab, each to its page; Help opens WhatsApp', async () => {
    const h = renderToStaticMarkup(await More());
    for (const [label, href] of [['Who owes me', '/ledger?tab=debtors'], ['Customers', '/ledger?tab=customers'], ['Invoices', '/invoices'], ['This month', '/month'], ['Charts and reports', '/charts'], ['Ask your advisor', '/advisor'], ['Refer and earn', '/referrals'], ['Plans', '/plans'], ['Settings', '/settings']])
      { expect(h, label).toContain(label); expect(h, label).toContain(`href="${href}"`); }
    expect(h).toContain('wa.me/2348000000000?text=HELP');
  });
});

describe('every signed-in page is behind the login gate and never cached', () => {
  it('the gate and the no-cache list both cover the new pages and the ones that were missing', async () => {
    const fs = await import('node:fs'); const proxy = fs.readFileSync(new URL('../proxy.ts', import.meta.url), 'utf8'); const cfg = fs.readFileSync(new URL('../../next.config.ts', import.meta.url), 'utf8');
    for (const p of ['/stock', '/more', '/month', '/entry', '/invoices', '/referrals', '/plans', '/import', '/rooms', '/dashboard', '/ledger']) { expect(proxy, p).toContain(`'${p}/:path*'`); expect(cfg, p).toContain(`'${p}/:path*'`); }
  });
});

describe('the form opens on what was tapped, and the Ledger has no sub-tabs', () => {
  it('"Record an expense" opens the form on Expense; anything unknown opens on Sale', async () => {
    const { default: EntryForm } = await import('@/components/EntryForm');
    const tab = (h: string, label: string) => new RegExp(`aria-selected="true"[^>]*>${label}<`).test(h);
    expect(tab(renderToStaticMarkup(<EntryForm customers={[]} owing={[]} start="expense" />), 'Expense')).toBe(true);
    expect(tab(renderToStaticMarkup(<EntryForm customers={[]} owing={[]} />), 'Sale')).toBe(true);
  });
  it('the Ledger page has a title instead of the old four sub-tabs, and the old stock tab sends you to /stock', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../app/(app)/ledger/page.tsx', import.meta.url), 'utf8');
    expect(src).not.toContain('>Transactions</Link>'); expect(src).toContain("if (sp.tab === 'stock') redirect('/stock');");
    const entry = (await import('node:fs')).readFileSync(new URL('../app/(app)/entry/page.tsx', import.meta.url), 'utf8'); expect(entry).toContain('start={start}');
    // Going from "Record a sale" to "Record an expense" reuses the page: the form must start fresh for what was tapped, or it stays on Sale (a real bug, seen on a phone).
    expect(entry).toMatch(/<EntryForm key=\{`\$\{start\}/);
  });
});

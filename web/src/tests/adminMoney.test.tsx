/** Admin Money: Revenue and Payouts are one place; payouts waiting come first with the total and a one-tap PAID / REJECT to the bot. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ payouts: [] as Record<string, unknown>[] }));
vi.mock('@/lib/adminData', () => ({ loadPayouts: async () => h.payouts }));
vi.hoisted(() => { process.env.WHATSAPP_DISPLAY_NUMBER = '2348000000000'; });

import Payouts from '@/app/admin/(console)/payouts/page';
import MoneyTabs from '@/components/MoneyTabs';

const P = (ref: string, status: string, amount: number, name = 'Ada Fabrics') => ({ ref, amount_ngn: String(amount), bank_name: 'GTBank', account_number: '0123456789', status, created_at: '2026-12-20T10:00:00Z', businesses: { name, owner_phone: '2348031234567' } });
beforeEach(() => { h.payouts = []; });

describe('Payouts', () => {
  it('waiting ones first, with the total, the bank details, and PAID / REJECT typed for the bot; done ones folded away', async () => {
    h.payouts = [P('WD-AAA111', 'paid', 2000, 'Old Shop'), P('WD-BBB222', 'requested', 3000), P('WD-CCC333', 'requested', 2000, 'Kemi Hair')];
    const html = renderToStaticMarkup(await Payouts());
    expect(html).toContain('Waiting to be paid'); expect(html).toContain('₦5,000'); expect(html).toContain('2 requests');
    expect(html).toContain('0123456789'); expect(html).toContain('GTBank');
    expect(html).toContain(`https://wa.me/2348000000000?text=${encodeURIComponent('PAID WD-BBB222')}`); expect(html).toContain(`https://wa.me/2348000000000?text=${encodeURIComponent('REJECT WD-CCC333')}`);
    const [top, folded] = html.split('Done (1)');
    expect(top).toContain('Kemi Hair'); expect(top).not.toContain('Old Shop'); expect(folded).toContain('Old Shop'); expect(folded).not.toContain('PAID WD-AAA111');
  });
  it('nothing yet: says so', async () => {
    const html = renderToStaticMarkup(await Payouts());
    expect(html).toContain('No payout requests yet.'); expect(html).toContain('Nothing waiting.');
  });
});

describe('Money tabs', () => {
  it('Revenue and Payouts, with how many are waiting', () => {
    const html = renderToStaticMarkup(<MoneyTabs on="payouts" waiting={2} />);
    expect(html).toContain('href="/admin/revenue"'); expect(html).toContain('Payouts · 2 waiting'); expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<MoneyTabs on="revenue" waiting={0} />)).toContain('>Payouts</a>');
  });
});

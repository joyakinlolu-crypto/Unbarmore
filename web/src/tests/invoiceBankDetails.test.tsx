/** Invoices: where customers pay. Settings saves it with the same strict check as WhatsApp; the Invoices page says when it is missing. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const h = vi.hoisted(() => ({ readOnly: false, pay: null as string | null, updates: [] as Record<string, unknown>[] }));
vi.mock('@/lib/auth', () => ({ READ_ONLY_MESSAGE: 'Read-only admin view: nothing can be changed here.', requireSession: async () => ({ readOnly: h.readOnly, business: { id: 'b1', pay_details: h.pay, studio_theme: 'clean_minimalist', subscription_tier: 'trial' } }) }));
vi.mock('@/lib/supabase', () => ({ db: { from: () => ({ update: (a: Record<string, unknown>) => { h.updates.push(a); return { eq: async () => ({ error: null }) }; } }) } }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('@/lib/botApi', () => ({ botConfigured: () => true }));
vi.mock('@/components/InvoicesBoard', () => ({ default: () => <div>board</div> }));

import { bankDetailsOk } from '@/lib/bankDetails';
import { savePayDetails } from '@/app/(app)/settings/actions';
import Invoices from '@/app/(app)/invoices/page';

const form = (pay: string) => { const f = new FormData(); f.set('pay', pay); return f; };
beforeEach(() => { h.readOnly = false; h.pay = null; h.updates = []; });

describe('bank details check (same as WhatsApp)', () => {
  it('a bank and ONE 10-digit account number; not a phone number, not two accounts, not a number alone', () => {
    for (const t of ['GTBank 0123456789 Ada Fabrics', 'Opay 8101234567', 'Access Bank 0123 456 789']) expect(bankDetailsOk(t), t).toBe(true);
    for (const t of ['08031234567 Ada', '0123456789', 'GTBank 0123456789 and 9876543210', 'my account']) expect(bankDetailsOk(t), t).toBe(false);
  });
});

describe('Settings: where customers pay you', () => {
  it('saves good details, refuses doubtful ones, clears when empty, and the admin view can not change it', async () => {
    expect(await savePayDetails(null, form('GTBank 0123456789 Ada Fabrics'))).toEqual({ ok: true, message: 'Saved ✅ Every new invoice now shows where to pay.' });
    expect(h.updates[0]).toMatchObject({ pay_details: 'GTBank 0123456789 Ada Fabrics' });
    expect((await savePayDetails(null, form('08031234567'))).ok).toBe(false); expect(h.updates).toHaveLength(1);
    expect(await savePayDetails(null, form(''))).toMatchObject({ ok: true }); expect(h.updates[1]).toMatchObject({ pay_details: null });
    h.readOnly = true; expect((await savePayDetails(null, form('GTBank 0123456789 Ada'))).ok).toBe(false); expect(h.updates).toHaveLength(2);
  });
});

describe('Invoices page', () => {
  it('says when bank details are missing, with a link to add them; silent once they are saved', async () => {
    let html = renderToStaticMarkup(await Invoices());
    expect(html).toContain('Your invoices do not show where to pay yet.'); expect(html).toContain('href="/settings#bank"');
    h.pay = 'GTBank 0123456789 Ada Fabrics'; html = renderToStaticMarkup(await Invoices());
    expect(html).not.toContain('do not show where to pay');
  });
});

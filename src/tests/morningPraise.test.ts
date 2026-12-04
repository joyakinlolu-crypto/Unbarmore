import { describe, expect, it } from 'vitest';
import { praiseLines } from '../lib/morningPraise.js';

const t = (f: Parameters<typeof praiseLines>[0]) => praiseLines(f).join('\n');

describe('7 AM thumbs-up and hints', () => {
  it('a day above her usual is praised with the real difference', () => {
    const x = t({ revenue: 95_000, avgDaily: 60_000 });
    expect(x).toContain('Well done!');
    expect(x).toContain('₦35,000 above your usual day');
  });
  it('a steady day is praised as steady', () => expect(t({ revenue: 62_000, avgDaily: 60_000 })).toContain('good, steady day'));
  it('a slower day is never scolded: thanks, and a fresh start', () => {
    const x = t({ revenue: 20_000, avgDaily: 60_000 });
    expect(x).toContain('slower day than your usual');
    expect(x).toContain('new chance');
    expect(x).not.toMatch(/above your usual|Well done!/);
  });
  it('a new shop with nothing to compare with still gets a thumbs-up', () => expect(t({ revenue: 10_000, avgDaily: null })).toContain('Well done!'));
  it('only spending logged: thanked for it, asked for sales, no hints', () => {
    const x = t({ revenue: 0 });
    expect(x).toContain('writing down your spending');
    expect(x).not.toContain('To sell more today');
  });
  it('hints come from her own numbers: the best seller with its real price, plus the thank-you', () => {
    const x = t({ revenue: 100_000, avgDaily: 50_000, top: { name: 'Lace', qty: 5, revenue: 100_000 } });
    expect(x).toContain('To sell more today');
    expect(x).toContain('Push *Lace* again');
    expect(x).toContain('_flyer Lace 20k_');
    expect(x).toContain('ask each to tell one friend');
    expect((x.match(/^• /gm) ?? []).length).toBe(2);
  });
  it('an odd unit price is written in full', () => expect(t({ revenue: 87_500, top: { name: 'Honey', qty: 5, revenue: 87_500 } })).toContain('_flyer Honey 17500_'));
  it('a service shop is told to show its work, never to push a product', () => {
    const x = t({ revenue: 40_000, avgDaily: 30_000, service: true, top: { name: 'Braiding', qty: 2, revenue: 40_000 } });
    expect(x).toContain('post a photo on your WhatsApp Status');
    expect(x).not.toContain('Push *Braiding*');
    expect(x).not.toContain('_flyer');
  });
  it('no best seller: just the one hint, no empty bullet', () => {
    const x = t({ revenue: 40_000, avgDaily: 30_000 });
    expect((x.match(/^• /gm) ?? []).length).toBe(1);
  });
  it('Monday: last week against the week before', () => {
    expect(t({ revenue: 1, week: { revenue: 400_000, prev: 300_000 } })).toContain('Last week: ₦400,000*, up ₦100,000');
    expect(t({ revenue: 1, week: { revenue: 200_000, prev: 300_000 } })).toContain('₦100,000 less than the week before');
    expect(t({ revenue: 1, week: { revenue: 302_000, prev: 300_000 } })).toContain('steady');
    expect(t({ revenue: 1, week: { revenue: 50_000, prev: 0 } })).toContain('Last week: ₦50,000');
    expect(t({ revenue: 1, week: { revenue: 0, prev: 100_000 } })).not.toContain('Last week');
  });
});

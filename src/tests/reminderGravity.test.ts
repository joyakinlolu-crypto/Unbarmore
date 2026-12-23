import { describe, expect, it } from 'vitest';
import { PART_PAYMENT_FROM_NGN, TONE_LABEL, reminderText, toneForAge, type ReminderLang } from '../lib/debtReminders.js';

const base = { customer: 'Femi Ade', business: 'Ada Fabrics' };
const LANGS: ReminderLang[] = ['english', 'pidgin', 'yoruba'];
const PART_MARK: Record<ReminderLang, string> = { english: 'hard to send at once', pidgin: 'no easy to pay at once', yoruba: 'apá kan' };

describe('how firm a debt reminder is: by how long it has waited', () => {
  it('gentle under a week, firm from 7 days, final from 30 days, in every language', () => {
    expect([toneForAge(0), toneForAge(6), toneForAge(7), toneForAge(29), toneForAge(30), toneForAge(90)]).toEqual(['soft', 'soft', 'firm', 'firm', 'final', 'final']);
    expect(TONE_LABEL).toEqual({ soft: 'Gentle reminder', firm: 'Firm reminder', final: 'Final reminder' });
    expect(reminderText({ ...base, amountNgn: 20_000, days: 3 })).toContain('small reminder'); expect(reminderText({ ...base, amountNgn: 20_000, days: 10 })).toContain('pending for 10 days'); expect(reminderText({ ...base, amountNgn: 20_000, days: 40 })).toContain('outstanding for 40 days');
  });
});

describe('what a big debt adds: an offer to take part of it today', () => {
  it('a firm or final reminder for ₦50,000 or more offers part-payment, in every language; the boundary is exactly ₦50,000', () => {
    expect(PART_PAYMENT_FROM_NGN).toBe(50_000);
    for (const lang of LANGS) for (const days of [7, 20, 30, 60]) {
      expect(reminderText({ ...base, amountNgn: 50_000, days, lang }), `${lang} ${days}d at 50,000`).toContain(PART_MARK[lang]);
      expect(reminderText({ ...base, amountNgn: 49_999, days, lang }), `${lang} ${days}d at 49,999`).not.toContain(PART_MARK[lang]);
    }
  });
  it('a gentle reminder never offers it, however big: the first message is not the time to talk about instalments', () => {
    for (const lang of LANGS) for (const amt of [50_000, 500_000]) expect(reminderText({ ...base, amountNgn: amt, days: 3, lang }), `${lang} ${amt}`).not.toContain(PART_MARK[lang]);
  });
  it('the offer reads as part of the message, before the thanks, and the amount and the name are still there', () => {
    const t = reminderText({ ...base, amountNgn: 120_000, days: 14 });
    expect(t).toBe('Hello Femi, this is Ada Fabrics. Your balance of ₦120,000 has been pending for 14 days. Please settle it today, or tell me the day you will, so I can plan. If the full amount is hard to send at once, please send part of it today and tell me the day for the rest. Thank you.');
    const f = reminderText({ ...base, amountNgn: 120_000, days: 45 }); expect(f.endsWith('tell me the day for the rest. I appreciate you.')).toBe(true);
  });
  it('a small old debt is exactly as it was before (no offer, same words)', () => {
    expect(reminderText({ ...base, amountNgn: 14_000, days: 14 })).toBe('Hello Femi, this is Ada Fabrics. Your balance of ₦14,000 has been pending for 14 days. Please settle it today, or tell me the day you will, so I can plan. Thank you.');
  });
});

describe('the website\'s copy gives the same words as the bot', () => {
  it('on every language, age and size', async () => {
    const web = await import('../../web/src/lib/debtReminders.ts' as string) as { reminderText: typeof reminderText; reminderDraft: (o: Record<string, unknown>) => { tone: string; label: string; offersPart: boolean; text: string }; PART_PAYMENT_FROM_NGN: number; TONE_LABEL: typeof TONE_LABEL };
    expect(web.PART_PAYMENT_FROM_NGN).toBe(PART_PAYMENT_FROM_NGN); expect(web.TONE_LABEL).toEqual(TONE_LABEL);
    for (const lang of LANGS) for (const days of [0, 3, 6, 7, 29, 30, 120]) for (const amountNgn of [1_500, 49_999, 50_000, 780_000]) {
      const o = { ...base, amountNgn, days, lang };
      expect(web.reminderText(o), JSON.stringify(o)).toBe(reminderText(o));
      expect(web.reminderDraft(o).text).toBe(reminderText(o)); expect(web.reminderDraft(o).tone).toBe(toneForAge(days));
    }
  });
});

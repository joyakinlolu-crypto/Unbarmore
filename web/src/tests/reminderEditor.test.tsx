import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReminderButton from '@/components/ReminderButton';
import { reminderDraft } from '@/lib/debtReminders';

describe('what the reminder editor starts from', () => {
  it('the tone, label and whether it offers part-payment follow the age and the size of the debt', () => {
    const d = (days: number, amountNgn: number) => reminderDraft({ customer: 'Femi Ade', amountNgn, business: 'Ada Fabrics', days });
    expect(d(2, 14_000)).toMatchObject({ tone: 'soft', label: 'Gentle reminder', offersPart: false });
    expect(d(10, 14_000)).toMatchObject({ tone: 'firm', label: 'Firm reminder', offersPart: false });
    expect(d(10, 80_000)).toMatchObject({ tone: 'firm', offersPart: true }); expect(d(45, 80_000)).toMatchObject({ tone: 'final', label: 'Final reminder', offersPart: true }); expect(d(2, 800_000).offersPart).toBe(false);
    expect(d(45, 80_000).text).toContain('₦80,000'); expect(d(45, 80_000).text).toContain('Femi'); expect(d(45, 80_000).text).not.toContain('Ade');
  });
  it('before it is tapped it is just the green button (icon or the "Remind" pill) and sends nothing', () => {
    const icon = renderToStaticMarkup(<ReminderButton name="Femi Ade" amountNgn={14_000} days={10} business="Ada Fabrics" phone="2348031234567" />);
    expect(icon).toContain('aria-label="Write a reminder to Femi Ade"'); expect(icon).not.toContain('wa.me'); expect(icon).not.toContain('dialog');
    const pill = renderToStaticMarkup(<ReminderButton name="Femi Ade" amountNgn={14_000} days={10} business="Ada Fabrics" phone={null} label="Remind" />);
    expect(pill).toContain('>Remind<'); expect(pill).not.toContain('wa.me');
  });
});

/** A customer saved under a placeholder ("clarification_needed") is shown as "No name given" and never gets a Remind button. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReminderButton from '@/components/ReminderButton';
import { isPlaceholderName, realBuyerName, shownName } from '@/lib/placeholderName';

describe('no reminder for a made-up person', () => {
  const html = (name: string) => renderToStaticMarkup(<ReminderButton name={name} amountNgn={213900} days={21} business="AsoEwa Fabrics" phone="2348031234567" />);
  it('a real customer gets the Remind button; a placeholder or field name gets nothing at all', () => {
    expect(html('Mama Tunde')).toContain('<button');
    for (const n of ['clarification_needed', 'Clarification Needed', 'unknown', 'customer_name', 'N/A', '']) expect(html(n), n).toBe('');
  });
  it('lists show "No name given" for a placeholder and the real name otherwise', () => {
    expect(shownName('clarification_needed')).toBe('No name given'); expect(shownName('Mama Tunde')).toBe('Mama Tunde'); expect(shownName(null)).toBe('No name given');
    expect(isPlaceholderName('Chike_Obi')).toBe(false); expect(realBuyerName('mama_tunde_fabrics')).toBe('mama_tunde_fabrics');
  });
});

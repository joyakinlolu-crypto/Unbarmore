import { ngn } from './money.js';

/**
 * The warm part of the 7 AM note: a real thumbs-up for yesterday (compared with her own usual day, never with anyone else), on Mondays last week against the week
 * before, and one or two hints picked from her OWN numbers. No AI: everything here is a true statement about her records, free, and the same every time. Pure.
 */
export interface PraiseFacts {
  /** Yesterday's confirmed sales. */
  revenue: number;
  /** Her average sales per day over the 7 days before yesterday (null = a new shop, nothing to compare with). */
  avgDaily?: number | null;
  /** Yesterday's best seller. */
  top?: { name: string; qty: number; revenue: number } | null;
  /** A shop that sells services has no products to push, so its hint is about showing its work. */
  service?: boolean;
  /** Monday only: last week's sales and the week before. */
  week?: { revenue: number; prev: number } | null;
}

const priceOf = (t: { qty: number; revenue: number }): string => {
  const unit = t.qty > 0 ? Math.round(t.revenue / t.qty) : 0;
  return unit > 0 ? ` ${unit % 1000 === 0 ? `${unit / 1000}k` : unit}` : '';
};

export function praiseLines(f: PraiseFacts): string[] {
  const out: string[] = [];
  if (f.revenue <= 0) {
    out.push('👍 Well done for writing down your spending. Tell me today\'s sales too, and I will show what you really make.');
  } else {
    const a = f.avgDaily ?? 0;
    if (a > 0 && f.revenue >= a * 1.1) out.push(`👍 *Well done!* Yesterday was ${ngn(f.revenue - a)} above your usual day. Keep that energy today. 💪`);
    else if (a > 0 && f.revenue >= a * 0.9) out.push('👍 *A good, steady day.* Right on your usual. Steady days build a business. 💪');
    else if (a > 0) out.push('👍 Thank you for recording it. Yesterday was a slower day than your usual, and every business has those. Today is a new chance. 💪');
    else out.push('👍 *Well done!* Yesterday\'s sales are recorded. Keep it up. 💪');
  }
  if (f.week && f.week.revenue > 0) {
    const { revenue: r, prev: p } = f.week;
    out.push(p > 0 && r >= p * 1.05 ? `📅 *Last week: ${ngn(r)}*, up ${ngn(r - p)} on the week before. Well done! 🎉`
      : p > 0 && r <= p * 0.95 ? `📅 Last week: ${ngn(r)}, ${ngn(p - r)} less than the week before. Let us make this week better.`
      : p > 0 ? `📅 Last week: ${ngn(r)}, steady. 👍`
      : `📅 Last week: ${ngn(r)}. 👍`);
  }
  if (f.revenue > 0) {
    const hints = [
      f.service ? 'Show your best work: post a photo on your WhatsApp Status today and tell people you have openings.'
        : f.top ? `Push *${f.top.name}* again: send its photo with _flyer ${f.top.name}${priceOf(f.top)}_ and I will make the flyer for your Status.` : null,
      'Send a quick thank-you to yesterday\'s customers and ask each to tell one friend. A happy customer is your cheapest advert.',
    ].filter((h): h is string => !!h).slice(0, 2);
    out.push('', '💡 *To sell more today:*', ...hints.map((h) => `• ${h}`));
  }
  return out;
}

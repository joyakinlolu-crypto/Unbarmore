import { ngn } from './money.js';

/**
 * The words the owner posts WITH the video (WhatsApp Status, a group, a customer chat). Built from facts the owner gave and the video's own hook:
 * no extra AI call, nothing invented (no ratings, no "limited stock", no discounts), and prices in digits, not spoken words.
 * It is sent as the video's own caption, so forwarding the video carries it along, and it never contains instructions.
 */
export function postText(a: { hook: string | null; productName: string; priceNgn: number | null; delivery: string | null; shopPhone: string | null; shopName: string }): string {
  const hook = (a.hook ?? '').trim().replace(/[\s.!?]+$/, '');
  const lines = [
    hook ? `🔥 ${hook}!` : '',
    `*${a.productName}*${a.priceNgn ? ` — ${ngn(a.priceNgn)}` : ''}`,
    (a.delivery ?? '').trim() ? `🚚 ${(a.delivery ?? '').trim()}` : '',
    a.shopPhone ? `📲 Order on WhatsApp: ${a.shopPhone}` : `📲 Message ${a.shopName} on WhatsApp to order`,
  ].filter(Boolean);
  return lines.join('\n').slice(0, 900);
}

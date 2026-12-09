import { postText, promoLine } from './videoPost.js';

/**
 * The words to post WITH a flyer (the same idea as the video's post-ready caption): the product, the price, how to order, and a one-line headline that matches the
 * look the owner chose. Built from facts the owner gave, with no AI call and nothing invented (no ratings, no "limited stock", no discounts). Sent as the picture's own
 * caption, so forwarding or posting the picture carries it along, and it never contains instructions.
 */
const HEADLINE: [RegExp, string][] = [[/sale|flash/i, 'Flash sale'], [/new/i, 'New arrival'], [/stock|restock/i, 'Back in stock']];
export const headlineFor = (tag: string | undefined): string => HEADLINE.find(([re]) => re.test(tag ?? ''))?.[1] ?? 'Available now';

export function flyerPostText(a: { name: string; priceNgn: number | null; tag?: string; shopPhone: string | null; shopName: string; promo?: { botNumber: string; referralCode: string } | null }): string {
  return postText({ hook: headlineFor(a.tag), productName: a.name, priceNgn: a.priceNgn, delivery: null, shopPhone: a.shopPhone, shopName: a.shopName, promo: a.promo ?? null });
}
export { promoLine };

/**
 * The invoice's money on the page, worked out exactly as the WhatsApp side works it out (src/lib/quote.ts quoteBreakdown): items − discount + delivery, then VAT on all of that,
 * every figure whole naira. The bot works it out again when the invoice is saved, so this is only the preview.
 */
export interface BillLine { qty: number; unit: number }
export function billOf(lines: BillLine[], delivery: number, discount: number, vatPercent: number) {
  const subtotal = lines.reduce((a, l) => a + Math.round(l.qty * l.unit), 0);
  const discountTooBig = discount > 0 && discount >= subtotal;
  const off = Math.min(Math.max(0, Math.round(discount)), subtotal);
  const fee = Math.max(0, Math.round(delivery));
  const pct = Math.min(100, Math.max(0, Math.round(vatPercent * 100) / 100));
  const vat = Math.round(((subtotal - off + fee) * pct) / 100);
  return { subtotal, discount: off, delivery: fee, vatPercent: pct, vat, total: subtotal - off + fee + vat, discountTooBig };
}

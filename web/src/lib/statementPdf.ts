import 'server-only';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { ngn } from './format';
import { MONEY_IN_OUT_LABEL, NOT_A_BALANCE, profitStatusFor } from './profit';

export interface MonthlyStatement {
  businessName: string; rcNumber: string | null; monthLabel: string;
  revenue: number; expenses: number; restock: number; netProfit: number; cashIn: number; debtCollected: number;
  /** Cost of goods sold and sales with no cost price; omitted on an older database (then netProfit is only cash left). */
  cogs?: number; unpriced?: number;
  categories: { category: string; amount: number }[];
  topProducts: { name: string; qty: number; revenue: number }[];
  debtors: { name: string; amount: number }[];
}

const FONTS = path.join(process.cwd(), 'assets', 'fonts'); // DejaVu: built-in PDF fonts have no ₦ glyph

export function monthlyStatementPdf(s: MonthlyStatement): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Statement ${s.monthLabel}`, Producer: 'Unbarmore' } });
    doc.registerFont('r', path.join(FONTS, 'DejaVuSans.ttf'));
    doc.registerFont('b', path.join(FONTS, 'DejaVuSans-Bold.ttf'));
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const x = 48, w = doc.page.width - 96;
    doc.font('b').fontSize(18).fillColor('#1E3A8A').text(s.businessName, x, 48);
    if (s.rcNumber) doc.font('r').fontSize(9).fillColor('#64748B').text(`RC ${s.rcNumber}`);
    doc.font('b').fontSize(11).fillColor('#2563EB').text(`INCOME & EXPENSE STATEMENT — ${s.monthLabel}`, x, 48, { width: w, align: 'right' });
    doc.moveDown(2.5);

    const row = (l: string, r: string, bold = false, color = '#1E293B') => {
      const y = doc.y;
      doc.font(bold ? 'b' : 'r').fontSize(10).fillColor(color).text(l, x, y, { width: w * 0.7 });
      doc.text(r, x + w * 0.7, y, { width: w * 0.3, align: 'right' });
      doc.x = x; doc.moveDown(0.35);
    };
    const h = (t: string) => { doc.moveDown(0.8); doc.font('b').fontSize(12).fillColor('#1E3A8A').text(t, x); doc.moveDown(0.4); };

    h('Summary');
    const paidSales = Math.min(s.revenue, Math.max(0, s.cashIn - s.debtCollected));
    const owed = Math.max(0, s.revenue - paidSales);
    const credit = owed > 0;
    // MONEY IN HAND comes first. Sold-on-credit is shown as owed, never as received.
    if (credit || s.debtCollected > 0) {
      row('Sold in the month', ngn(s.revenue));
      row('Money received', ngn(s.cashIn), true);
      if (s.debtCollected > 0) row('…of which old debts collected', ngn(s.debtCollected));
      if (credit) row('Sold on credit, still owed', ngn(owed), false, '#B45309');
    } else {
      row('Sales (revenue)', ngn(s.revenue));
      row('Money received', ngn(s.cashIn));
    }
    // The profit that would be shown (on the paid part when credit is outstanding), and the rule that decides whether we may show it.
    const cogsPaid = s.cogs !== undefined ? (s.revenue > 0 ? s.cogs * (paidSales / s.revenue) : s.cogs) : 0;
    const profit = s.cogs === undefined ? 0 : credit ? Math.round(paidSales - cogsPaid - s.expenses) : s.netProfit;
    const k = credit && s.revenue > 0 ? paidSales / s.revenue : 1;
    const status = s.cogs === undefined ? 'cash' : profitStatusFor(profit, (s.unpriced ?? 0) * k, s.revenue * k);
    if (s.cogs !== undefined && status === 'unknown') {
      // The missing costs are too big to give a profit figure: NO figure. Say what is missing and what to do.
      row('Operating expenses (rent, fuel, staff…)', ngn(s.expenses));
      row('Memo: stock purchases (on the shelf, not a cost)', ngn(s.restock));
      doc.font('b').fontSize(10).fillColor('#B45309').text("Profit: I can't calculate your actual profit yet.", x);
      doc.font('r').fontSize(9).fillColor('#B45309').text(`Please add the cost price of the goods you sell. ${ngn(s.unpriced ?? 0)} of the ${ngn(s.revenue)} sold has no cost price recorded.`, x); doc.moveDown(0.4);
    } else if (s.cogs !== undefined) {
      row('Cost of the goods sold' + (credit ? ' (paid part)' : ''), ngn(credit ? cogsPaid : s.cogs));
      row('Operating expenses (rent, fuel, staff…)', ngn(s.expenses));
      row(`${credit ? 'Profit so far (money received only)' : status === 'partial' ? 'Profit (up to)' : 'Net profit'}`, ngn(profit), true, profit >= 0 ? '#059669' : '#E11D48');
      if (status === 'partial') row('…range, because some costs are missing', `${ngn(profit - (s.unpriced ?? 0) * k)} to ${ngn(profit)}`);
      row('Memo: stock purchases (on the shelf, not a cost)', ngn(s.restock));
      if (credit) { doc.font('r').fontSize(8).fillColor('#64748B').text('Sales that are not paid yet are not counted as profit until the money comes in.', x); doc.moveDown(0.4); }
      if ((s.unpriced ?? 0) > 0) { doc.font('r').fontSize(8).fillColor('#B45309').text(`${ngn(s.unpriced ?? 0)} of sales have no cost price recorded, so the real profit is lower than the top of the range.`, x); doc.moveDown(0.4); }
    } else {
      row('Operating expenses', ngn(s.expenses));
      row('Stock purchases', ngn(s.restock));
      row(`${MONEY_IN_OUT_LABEL}`, ngn(s.cashIn - s.expenses - s.restock), true, s.cashIn - s.expenses - s.restock >= 0 ? '#059669' : '#E11D48');
      doc.font('r').fontSize(8).fillColor('#64748B').text(`${NOT_A_BALANCE} Cost prices are not set up yet, so profit is not shown.`, x); doc.moveDown(0.4);
    }
    if (s.categories.length) { h('Expenses by category'); s.categories.forEach((c) => row(c.category, ngn(c.amount))); }
    if (s.topProducts.length) { h('Best sellers (money received)'); s.topProducts.forEach((p) => row(`${p.name} × ${p.qty}`, ngn(p.revenue))); }
    if (s.debtors.length) { h('Customers owing (as of today)'); s.debtors.forEach((d) => row(d.name, ngn(d.amount))); }

    doc.font('r').fontSize(7).fillColor('#94A3B8')
      .text('Generated from records logged on WhatsApp via Unbarmore (unbarmore.com). Figures are owner-reported; not an audited statement.', x, doc.page.height - 60, { width: w, align: 'center' });
    doc.end();
  });
}

import 'server-only';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { ngn } from './format';
import { MONEY_IN_OUT_LABEL, NOT_A_BALANCE, profitStatusFor } from './profit';
import { statementLines, type StatementTx } from './statementRows';

export interface MonthlyStatement {
  businessName: string; rcNumber: string | null; monthLabel: string;
  revenue: number; expenses: number; restock: number; netProfit: number; cashIn: number; debtCollected: number;
  /** Cost of goods sold and sales with no cost price; omitted on an older database (then netProfit is only cash left). */
  cogs?: number; unpriced?: number;
  categories: { category: string; amount: number }[];
  topProducts: { name: string; qty: number; revenue: number }[];
  debtors: { name: string; amount: number }[];
  /** Every confirmed entry of the period, listed line by line like a bank statement. */
  entries?: StatementTx[];
  /** The period as printed: "01 Dec 2026 to 21 Dec 2026". */
  periodLabel?: string;
  /** Date the statement was made, as printed. */
  issuedOn?: string;
  /** The business's own logo (PNG or JPEG bytes), when it has one. Without it the statement shows just the name, as before. */
  logo?: Buffer | null;
}

const FONTS = path.join(process.cwd(), 'assets', 'fonts'); // DejaVu: built-in PDF fonts have no ₦ glyph
const INK = '#1E293B', MUTED = '#64748B', NAVY = '#1E3A8A', LINE = '#E2E8F0', TINT = '#F1F5F9', GREEN = '#059669', RED = '#E11D48', AMBER = '#B45309';

export function monthlyStatementPdf(s: MonthlyStatement): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const M = 40;
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `Statement ${s.monthLabel}`, Producer: 'Unbarmore' } });
    doc.registerFont('r', path.join(FONTS, 'DejaVuSans.ttf'));
    doc.registerFont('b', path.join(FONTS, 'DejaVuSans-Bold.ttf'));
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const x = M, w = doc.page.width - M * 2, bottom = doc.page.height - 56;
    const room = (h: number) => { if (doc.y + h > bottom) { doc.addPage(); doc.y = M; } };
    const h = (t: string) => { room(40); doc.moveDown(0.9); doc.font('b').fontSize(11).fillColor(NAVY).text(t, x, doc.y); doc.moveDown(0.3); };
    const row = (l: string, r: string, bold = false, color = INK) => {
      room(16); const y = doc.y;
      doc.font(bold ? 'b' : 'r').fontSize(9.5).fillColor(color).text(l, x, y, { width: w * 0.68 });
      doc.text(r, x + w * 0.68, y, { width: w * 0.32, align: 'right' });
      doc.x = x; doc.y = y + 15;
    };
    const small = (t: string, color = MUTED) => { room(14); doc.font('r').fontSize(8).fillColor(color).text(t, x, doc.y, { width: w }); doc.moveDown(0.3); };

    // ───── Header ─────
    let nameX = x, nameW = w * 0.58;
    if (s.logo) {
      try { doc.image(s.logo, x, M - 2, { fit: [48, 48], valign: 'center' }); nameX = x + 58; nameW = w * 0.58 - 58; } catch { /* not a usable image: just the name */ }
    }
    doc.font('b').fontSize(19).fillColor(NAVY).text(s.businessName, nameX, nameX === x ? M : M + 6, { width: nameW });
    if (s.rcNumber) doc.font('r').fontSize(9).fillColor(MUTED).text(`RC ${s.rcNumber}`, nameX, doc.y, { width: nameW });
    doc.font('b').fontSize(12).fillColor('#2563EB').text('STATEMENT OF ACCOUNT', x, M + 2, { width: w, align: 'right' });
    doc.font('r').fontSize(9).fillColor(MUTED).text('Income & Expense Statement', x, M + 18, { width: w, align: 'right' });
    doc.y = Math.max(doc.y, M + (s.logo ? 52 : 40)) + 14;

    // ───── Account details, like the top of a bank statement ─────
    const entries = s.entries ?? [];
    const L = statementLines(entries);
    const boxY = doc.y;
    doc.roundedRect(x, boxY, w, 56, 6).fillColor(TINT).fill();
    const info: [string, string][] = [['Account name', s.businessName], ['Statement period', s.periodLabel ?? s.monthLabel], ['Date issued', s.issuedOn ?? ''], ['Entries listed', String(L.shown)]];
    info.forEach(([k, v], i) => {
      const cx = x + 12 + (i % 2) * (w / 2), cy = boxY + 9 + Math.floor(i / 2) * 24;
      doc.font('r').fontSize(7.5).fillColor(MUTED).text(k.toUpperCase(), cx, cy, { width: w / 2 - 20 });
      doc.font('b').fontSize(9.5).fillColor(INK).text(v, cx, cy + 9, { width: w / 2 - 20, lineBreak: false });
    });
    doc.y = boxY + 68;

    // ───── The four figures that matter, in a row ─────
    const paidSales = Math.min(s.revenue, Math.max(0, s.cashIn - s.debtCollected));
    const owed = Math.max(0, s.revenue - paidSales);
    const credit = owed > 0;
    const cogsPaid = s.cogs !== undefined ? (s.revenue > 0 ? s.cogs * (paidSales / s.revenue) : s.cogs) : 0;
    const profit = s.cogs === undefined ? 0 : credit ? Math.round(paidSales - cogsPaid - s.expenses) : s.netProfit;
    const k = credit && s.revenue > 0 ? paidSales / s.revenue : 1;
    const status = s.cogs === undefined ? 'cash' : profitStatusFor(profit, (s.unpriced ?? 0) * k, s.revenue * k);
    const moneyIn = L.truncated ? s.cashIn : L.totalIn, moneyOut = L.truncated ? s.expenses + s.restock : L.totalOut;
    const tiles: [string, string, string][] = [
      ['Money received', ngn(moneyIn), GREEN],
      ['Money out', ngn(moneyOut), RED],
      ['Still owed to you', ngn(owed), owed > 0 ? AMBER : INK],
      status === 'unknown' || status === 'cash' ? ['Profit', 'Not yet', MUTED] : [credit ? 'Profit so far' : 'Profit', `${status === 'partial' ? 'up to ' : ''}${ngn(profit)}`, profit >= 0 ? GREEN : RED],
    ];
    const tw = (w - 18) / 4, ty = doc.y;
    tiles.forEach(([label, v, color], i) => {
      const tx = x + i * (tw + 6);
      doc.roundedRect(tx, ty, tw, 46, 5).lineWidth(0.8).strokeColor(LINE).stroke();
      doc.font('r').fontSize(7.5).fillColor(MUTED).text(label.toUpperCase(), tx + 8, ty + 8, { width: tw - 14, lineBreak: false });
      doc.font('b').fontSize(status === 'partial' && i === 3 ? 10.5 : 12).fillColor(color).text(v, tx + 8, ty + 23, { width: tw - 14, lineBreak: false });
    });
    doc.y = ty + 56; doc.x = x;

    // ───── Transactions table ─────
    h('Transactions');
    const cols = [{ k: 'Date', w: 72, a: 'left' as const }, { k: 'Details', w: 168, a: 'left' as const }, { k: 'Paid by', w: 46, a: 'left' as const }, { k: 'Money in', w: 74, a: 'right' as const }, { k: 'Money out', w: 74, a: 'right' as const }, { k: 'Running total', w: w - 72 - 168 - 46 - 74 - 74, a: 'right' as const }];
    const xs = cols.reduce<number[]>((a, c, i) => [...a, i === 0 ? x : a[i - 1]! + cols[i - 1]!.w], []);
    const head = () => {
      const y = doc.y;
      doc.rect(x, y, w, 18).fillColor(NAVY).fill();
      cols.forEach((c, i) => doc.font('b').fontSize(8).fillColor('#FFFFFF').text(c.k, xs[i]! + 5, y + 5, { width: c.w - 10, align: c.a, lineBreak: false }));
      doc.y = y + 18; doc.x = x;
    };
    if (L.lines.length === 0) { small('No entries in this period.'); }
    else {
      room(60); head();
      L.lines.forEach((t, idx) => {
        doc.font('r').fontSize(8.5);
        const dh = doc.heightOfString(t.details, { width: cols[1]!.w - 10 });
        doc.fontSize(7);
        const nh = t.note ? doc.heightOfString(t.note, { width: cols[1]!.w - 10 }) + 1 : 0;
        const rh = Math.max(16, dh + nh + 8);
        if (doc.y + rh > bottom) { doc.addPage(); doc.y = M; head(); }
        const y = doc.y;
        if (idx % 2 === 1) doc.rect(x, y, w, rh).fillColor('#F8FAFC').fill();
        doc.font('r').fontSize(8).fillColor(INK).text(t.date, xs[0]! + 5, y + 4, { width: cols[0]!.w - 6, lineBreak: false });
        doc.text(t.details, xs[1]! + 5, y + 4, { width: cols[1]!.w - 10 });
        if (t.note) doc.font('r').fontSize(7).fillColor(t.note.startsWith('Stock') ? MUTED : AMBER).text(t.note, xs[1]! + 5, y + 4 + dh, { width: cols[1]!.w - 10 });
        doc.font('r').fontSize(8).fillColor(MUTED).text(t.method, xs[2]! + 5, y + 4, { width: cols[2]!.w - 6, lineBreak: false });
        doc.font('r').fontSize(8.5).fillColor(GREEN).text(t.moneyIn > 0 ? ngn(t.moneyIn) : '', xs[3]! + 5, y + 4, { width: cols[3]!.w - 10, align: 'right', lineBreak: false });
        doc.fillColor(RED).text(t.moneyOut > 0 ? ngn(t.moneyOut) : '', xs[4]! + 5, y + 4, { width: cols[4]!.w - 10, align: 'right', lineBreak: false });
        doc.fillColor(t.running < 0 ? RED : INK).text(`${t.running < 0 ? '-' : ''}${ngn(Math.abs(t.running))}`, xs[5]! + 5, y + 4, { width: cols[5]!.w - 10, align: 'right', lineBreak: false });
        doc.moveTo(x, y + rh).lineTo(x + w, y + rh).lineWidth(0.4).strokeColor(LINE).stroke();
        doc.y = y + rh; doc.x = x;
      });
      room(24);
      const ty2 = doc.y;
      doc.rect(x, ty2, w, 20).fillColor(TINT).fill();
      doc.font('b').fontSize(8.5).fillColor(INK).text('TOTALS', xs[1]! + 5, ty2 + 6, { width: 120, lineBreak: false });
      doc.fillColor(GREEN).text(ngn(L.totalIn), xs[3]! + 5, ty2 + 6, { width: cols[3]!.w - 10, align: 'right', lineBreak: false });
      doc.fillColor(RED).text(ngn(L.totalOut), xs[4]! + 5, ty2 + 6, { width: cols[4]!.w - 10, align: 'right', lineBreak: false });
      doc.fillColor(INK).text(`${L.totalIn - L.totalOut < 0 ? '-' : ''}${ngn(Math.abs(L.totalIn - L.totalOut))}`, xs[5]! + 5, ty2 + 6, { width: cols[5]!.w - 10, align: 'right', lineBreak: false });
      doc.y = ty2 + 26; doc.x = x;
      small(`Running total = money in minus money out, as recorded. ${NOT_A_BALANCE} A sale on credit counts only what was paid; what is still owed is noted under it and is not money received.`);
      if (L.truncated) small(`Only the first ${L.shown} entries are listed. The figures above come from all of them. Download a shorter period to see every line.`, AMBER);
    }

    // ───── Profit summary (the working behind the profit figure) ─────
    h('Profit summary');
    if (credit || s.debtCollected > 0) {
      row('Sold in the month', ngn(s.revenue));
      row('Money received', ngn(s.cashIn), true);
      if (s.debtCollected > 0) row('…of which old debts collected', ngn(s.debtCollected));
      if (credit) row('Sold on credit, still owed', ngn(owed), false, AMBER);
    } else {
      row('Sales (revenue)', ngn(s.revenue));
      row('Money received', ngn(s.cashIn));
    }
    if (s.cogs !== undefined && status === 'unknown') {
      row('Operating expenses (rent, fuel, staff…)', ngn(s.expenses));
      row('Memo: stock purchases (on the shelf, not a cost)', ngn(s.restock));
      room(40); doc.font('b').fontSize(9.5).fillColor(AMBER).text("Profit: I can't calculate your actual profit yet.", x);
      doc.font('r').fontSize(8.5).fillColor(AMBER).text(`Please add the cost price of the goods you sell. ${ngn(s.unpriced ?? 0)} of the ${ngn(s.revenue)} sold has no cost price recorded.`, x); doc.moveDown(0.3);
    } else if (s.cogs !== undefined) {
      row('Cost of the goods sold' + (credit ? ' (paid part)' : ''), ngn(credit ? cogsPaid : s.cogs));
      row('Operating expenses (rent, fuel, staff…)', ngn(s.expenses));
      row(`${credit ? 'Profit so far (money received only)' : status === 'partial' ? 'Profit (up to)' : 'Net profit'}`, ngn(profit), true, profit >= 0 ? GREEN : RED);
      if (status === 'partial') row('…range, because some costs are missing', `${ngn(profit - (s.unpriced ?? 0) * k)} to ${ngn(profit)}`);
      row('Memo: stock purchases (on the shelf, not a cost)', ngn(s.restock));
      if (credit) small('Sales that are not paid yet are not counted as profit until the money comes in.');
      if ((s.unpriced ?? 0) > 0) small(`${ngn(s.unpriced ?? 0)} of sales have no cost price recorded, so the real profit is lower than the top of the range. Add the cost prices in the app (Money, Stock, Add or update products).`, AMBER);
    } else {
      row('Operating expenses', ngn(s.expenses));
      row('Stock purchases', ngn(s.restock));
      row(`${MONEY_IN_OUT_LABEL}`, ngn(s.cashIn - s.expenses - s.restock), true, s.cashIn - s.expenses - s.restock >= 0 ? GREEN : RED);
      small(`${NOT_A_BALANCE} Cost prices are not set up yet, so profit is not shown.`);
    }
    if (s.categories.length) { h('Expenses by category'); s.categories.forEach((c) => row(c.category, ngn(c.amount))); }
    if (s.topProducts.length) { h('Best sellers (money received)'); s.topProducts.forEach((p) => row(`${p.name} × ${p.qty}`, ngn(p.revenue))); }
    if (s.debtors.length) { h('Customers owing you (as of today)'); s.debtors.forEach((d) => row(d.name, ngn(d.amount))); }

    // ───── Footer on every page ─────
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;           // so writing in the footer never starts a new page
      doc.moveTo(x, doc.page.height - 44).lineTo(x + w, doc.page.height - 44).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font('r').fontSize(7).fillColor('#94A3B8')
        .text('Made by Unbarmore (unbarmore.com) from the owner\'s records. Not an audited statement.', x, doc.page.height - 38, { width: w * 0.78, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, x, doc.page.height - 38, { width: w, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

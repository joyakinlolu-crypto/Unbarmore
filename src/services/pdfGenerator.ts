import PDFDocument from 'pdfkit';
import path from 'node:path';
import { ngn } from '../lib/money.js';
import { profitStatusFor } from '../lib/profit.js';
import { tint as tintOf } from '../lib/brandColour.js';
import { statementLines, type StatementTx } from '../lib/statementRows.js';

// Bundled DejaVu: built-in PDF fonts (Helvetica) have no ₦ glyph.
const FONT_DIR = path.resolve('assets/fonts');
const REG = path.join(FONT_DIR, 'DejaVuSans.ttf');
const BOLD = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf');

const BRAND = { ink: '#0B1F17', green: '#0E7A4F', muted: '#6B7280', line: '#E5E7EB', stamp: '#0E7A4F', red: '#B42318' };

function render(build: (doc: PDFKit.PDFDocument) => void, size: 'A5' | 'A4', opts: { margin?: number; pages?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size, margin: opts.margin ?? (size === 'A5' ? 32 : 48), bufferPages: opts.pages ?? false, info: { Producer: 'Unbarmore', Creator: 'unbarmore.com' } });
    doc.registerFont('reg', REG);
    doc.registerFont('bold', BOLD);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

/** Letters for the name-as-logo monogram: "AsoEwa Fabrics" → "AF". */
function monogram(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'U';
  return (words.length === 1 ? words[0]!.slice(0, 2) : words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** "2 × Lace (blue, size 14)" → { name: 'Lace', detail: 'blue, size 14' }. The quantity has its own column, so the "2 ×" is dropped. */
export function splitItem(description: string): { name: string; detail: string | null } {
  const m = description.match(/^\s*(?:\d+(?:\.\d+)?\s*[×x]\s*)?(.*?)\s*(?:\(([^()]{1,80})\))?\s*$/i);
  return { name: (m?.[1] || description).trim(), detail: m?.[2]?.trim() || null };
}

/** Brand block: the owner's logo, or (no logo) a green monogram badge. Always followed by the business name. */
function header(doc: PDFKit.PDFDocument, title: string, businessName: string, rcNumber: string | null, logo?: Buffer | null, contact?: string | null, brand?: string | null) {
  const accent = brand ?? BRAND.green;   // the owner's brand colour (Starter and Growth), else the default green
  const w = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const x = doc.page.margins.left;
  const y0 = doc.page.margins.top;
  const S = 40; // logo box
  let drewLogo = false;
  if (logo) {
    try { doc.image(logo, x, y0, { fit: [S, S], valign: 'center' }); drewLogo = true; } catch { /* not a usable image: fall back to the monogram */ }
  }
  if (!drewLogo) {
    doc.roundedRect(x, y0, S, S, 9).fillColor(accent).fill();
    doc.font('bold').fontSize(16).fillColor('#FFFFFF').text(monogram(businessName), x, y0 + S / 2 - 9, { width: S, align: 'center', lineBreak: false });
  }
  const tx = x + S + 10;
  // Long names shrink (15pt down to 10pt) and, if still too wide, are cut with "…" — never wrapped onto the lines below.
  const maxW = w * 0.62 - S;
  let size = 15; doc.font('bold');
  while (size > 10 && doc.fontSize(size).widthOfString(businessName) > maxW) size -= 0.5;
  let shown = businessName;
  while (shown.length > 3 && doc.fontSize(size).widthOfString(shown) > maxW) shown = shown.slice(0, -2).trimEnd() + '…';
  doc.fontSize(size).fillColor(BRAND.ink).text(shown, tx, y0 + (rcNumber ? 4 : 11), { lineBreak: false });
  if (rcNumber) doc.font('reg').fontSize(8).fillColor(BRAND.muted).text(`RC ${rcNumber}`, tx, y0 + 24, { width: w * 0.5, lineBreak: false });
  if (contact) doc.font('reg').fontSize(7.5).fillColor(BRAND.muted).text(contact.slice(0, 90), tx, y0 + (rcNumber ? 34 : 28), { width: w * 0.66, lineBreak: false });
  doc.font('bold').fontSize(11).fillColor(accent).text(title, x, y0, { width: w, align: 'right' });
  doc.y = y0 + S + (contact ? 18 : 12);
  doc.moveTo(x, doc.y).lineTo(x + w, doc.y).strokeColor(BRAND.line).stroke();
  doc.x = x;
  doc.moveDown(0.8);
}

/** Invitation printed on customer-facing receipts: the owner's customers are the next owners. Omitted on the no-watermark plan. */
export interface Promo { botNumber: string; referralCode: string; businessName?: string }

function footer(doc: PDFKit.PDFDocument, promo?: Promo | null) {
  const w = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const y = doc.page.height - doc.page.margins.bottom - 12;
  if (promo) {
    const link = `https://wa.me/${promo.botNumber}?text=${encodeURIComponent(`Hi Unbarmore, I was referred by ${promo.businessName ?? 'a shop owner'} (${promo.referralCode})`)}`;
    doc.font('bold').fontSize(8).fillColor(BRAND.green)
      .text(`Run your shop on WhatsApp. Try Unbarmore free: wa.me/${promo.botNumber}`, doc.page.margins.left, y - 22, { width: w, align: 'center', lineBreak: false, link, underline: true });
    doc.font('reg').fontSize(7).fillColor(BRAND.muted)
      .text(promo.businessName ? `Say you were referred by ${promo.businessName.length > 30 ? promo.businessName.slice(0, 29).trimEnd() + '…' : promo.businessName} (code ${promo.referralCode})` : `Use code ${promo.referralCode}`, doc.page.margins.left, y - 11, { width: w, align: 'center', lineBreak: false });
  }
  doc.font('reg').fontSize(7).fillColor(BRAND.muted)
    .text('Generated on WhatsApp with Unbarmore · unbarmore.com', doc.page.margins.left, y, { width: w, align: 'center', lineBreak: false });
}

// ───────────── Receipt (A5) ─────────────

export interface ReceiptInput {
  businessName: string;
  rcNumber: string | null;
  receiptNumber: string;
  dateWat: string;
  customerName: string | null;
  /** The customer's phone, printed beside their name. */
  customerPhone?: string | null;
  /** "Tel 0803 123 4567 · 12 Bode Street, Ibadan": the business issuing the receipt. */
  businessContact?: string | null;
  lines: { description: string; quantity: number; unitPrice: number | null; amount: number }[];
  amountPaid: number;
  paymentMethod: string;
  staffName?: string | null;
  /** Customer's total outstanding debt AFTER this entry. Omit → falls back to this sale's unpaid part. */
  remainingBalance?: number;
  /** Date the remaining balance is as at, e.g. "20 Nov 2026". */
  balanceAsAt?: string;
  /** 'total' (default): the customer's whole balance. 'entry': only this sale's unpaid part. 'hidden': draw no balance box (a payment receipt made by staff). */
  balanceScope?: 'total' | 'entry' | 'hidden';
  /** Set unless the plan has no watermark. */
  promo?: Promo | null;
  /** Owner's logo (PNG/JPEG bytes). Omitted → the business name is drawn as the logo. */
  logo?: Buffer | null;
  /** The owner's brand colour as #rrggbb (Starter and Growth). Omitted → the default green. */
  brand?: string | null;
}

export function receiptPdf(r: ReceiptInput): Promise<Buffer> {
  return render((doc) => {
    header(doc, `RECEIPT\n#${r.receiptNumber}`, r.businessName, r.rcNumber, r.logo, r.businessContact, r.brand);
    const x = doc.page.margins.left;
    const w = doc.page.width - x - doc.page.margins.right;

    doc.font('reg').fontSize(9).fillColor(BRAND.muted);
    doc.text(`Date: ${r.dateWat}`);
    doc.text(`Issued to: ${[r.customerName ?? 'Walk-in customer', r.customerPhone].filter(Boolean).join(' · ')}`);
    if (r.staffName) doc.text(`Served by: ${r.staffName}`);
    doc.moveDown();

    const cols = [x, x + w * 0.5, x + w * 0.62, x + w * 0.8];
    const row = (cells: string[], font: 'reg' | 'bold', color = BRAND.ink, detail?: string | null) => {
      const y = doc.y;
      doc.font(font).fontSize(9).fillColor(color);
      doc.text(cells[0]!, cols[0], y, { width: w * 0.48 });
      if (detail) { doc.font('reg').fontSize(7.5).fillColor(BRAND.muted).text(detail, cols[0], doc.y, { width: w * 0.48 }); doc.font(font).fontSize(9).fillColor(color); }
      const h = doc.y - y;
      doc.text(cells[1]!, cols[1], y, { width: w * 0.1, align: 'right' });
      doc.text(cells[2]!, cols[2], y, { width: w * 0.16, align: 'right' });
      doc.text(cells[3]!, cols[3], y, { width: w * 0.2, align: 'right' });
      doc.y = y + Math.max(h, 12) + 4;
      doc.x = x;
    };
    row(['Item', 'Qty', 'Unit', 'Amount'], 'bold', BRAND.muted);
    for (const l of r.lines) { const it = splitItem(l.description); row([it.name, String(l.quantity), l.unitPrice ? ngn(l.unitPrice) : '—', ngn(l.amount)], 'reg', BRAND.ink, it.detail); }

    const total = r.lines.reduce((s, l) => s + l.amount, 0);
    const balance = Math.max(0, total - r.amountPaid);
    doc.moveTo(x, doc.y).lineTo(x + w, doc.y).strokeColor(BRAND.line).stroke();
    doc.moveDown(0.5);
    const kv = (k: string, v: string, bold = false, color = BRAND.ink) => {
      const y = doc.y;
      doc.font(bold ? 'bold' : 'reg').fontSize(bold ? 11 : 9).fillColor(color);
      doc.text(k, x + w * 0.45, y, { width: w * 0.3, align: 'right' });
      doc.text(v, x + w * 0.75, y, { width: w * 0.25, align: 'right' });
      doc.x = x;
    };
    kv('Total', ngn(total), true);
    kv(`Amount paid (${r.paymentMethod})`, ngn(r.amountPaid));
    const remaining = r.remainingBalance ?? balance;

    // Remaining debt balance — shown so the customer sees where they stand (staff receipts: this sale only, or nothing: see receipts.ts).
    const hideBalance = r.balanceScope === 'hidden';
    doc.moveDown(0.6);
    const boxY = doc.y;
    if (!hideBalance) {
    doc.roundedRect(x + w * 0.35, boxY, w * 0.65, 34, 6).fillColor(remaining > 0 ? '#FEF3F2' : '#ECFDF3').fill();
    doc.font('bold').fontSize(9).fillColor(remaining > 0 ? BRAND.red : BRAND.stamp)
      .text(`${r.balanceScope === 'entry' ? 'BALANCE ON THIS SALE' : 'REMAINING BALANCE'}${r.balanceAsAt ? ` (as at ${r.balanceAsAt})` : ''}`, x + w * 0.35 + 8, boxY + 6, { width: w * 0.65 - 16 });
    doc.font('bold').fontSize(13).text(remaining > 0 ? ngn(remaining) : 'NIL — fully paid', x + w * 0.35 + 8, boxY + 17, { width: w * 0.65 - 16 });
    doc.y = boxY + 44; doc.x = x;
    }

    // PAID stamp — only when the customer owes nothing.
    if (!hideBalance && remaining === 0) {
      const cx = x + w * 0.2;
      const cy = boxY + 20;
      doc.save().rotate(-14, { origin: [cx, cy] });
      doc.roundedRect(cx - 55, cy - 20, 110, 40, 6).lineWidth(2.5).strokeColor(BRAND.stamp).opacity(0.85).stroke();
      doc.font('bold').fontSize(24).fillColor(BRAND.stamp).text('PAID', cx - 55, cy - 13, { width: 110, align: 'center' });
      doc.restore().opacity(1);
    }
    doc.font('reg').fontSize(9).fillColor(BRAND.muted).text('Thank you for your patronage.', x, doc.y + 8, { width: w, align: 'center' });
    footer(doc, r.promo);
  }, 'A5');
}

// ───────────── Invoice (A5): what Nigerian shops call a quotation ─────────────

export interface QuoteInput {
  businessName: string; rcNumber: string | null; logo?: Buffer | null;
  quoteLabel: string; dateWat: string; customerName: string | null; customerPhone?: string | null; customerAddress?: string | null; customerEmail?: string | null; businessContact?: string | null;
  /** Payment plan lines, e.g. "Deposit: ₦53,500 on issue". */
  planLines?: string[];
  lines: { item: string; detail?: string | null; qty: number; unit: number; amount: number }[];
  deliveryFee: number; total: number;
  /** Shown (with the items' subtotal) only when there is a discount or VAT. */
  discount?: number; vatPercent?: number; vat?: number; subtotal?: number;
  /** "Thu 4 Dec". Omitted on plans without a validity window. */
  validUntilLabel?: string | null;
  payDetails?: string | null;
  note?: string | null;
  /** Set unless the plan has no watermark. */
  promo?: Promo | null;
  /** The owner's brand colour as #rrggbb (Starter and Growth). Omitted → the default green. */
  brand?: string | null;
}

export function quotePdf(q: QuoteInput): Promise<Buffer> {
  return render((doc) => {
    const accent = q.brand ?? BRAND.green;
    header(doc, `INVOICE\n${q.quoteLabel}`, q.businessName, q.rcNumber, q.logo, q.businessContact, q.brand);
    const x = doc.page.margins.left;
    const w = doc.page.width - x - doc.page.margins.right;

    doc.font('reg').fontSize(9).fillColor(BRAND.muted);
    doc.text(`Date: ${q.dateWat}`);
    doc.text(`Billed to: ${[q.customerName ?? 'Valued customer', q.customerPhone].filter(Boolean).join(' · ')}`);
    if (q.customerAddress) doc.text(q.customerAddress, { width: doc.page.width - doc.page.margins.left - doc.page.margins.right });
    if (q.customerEmail) doc.text(q.customerEmail);
    if (q.validUntilLabel) { doc.font('bold').fillColor(BRAND.red).text(`Valid until: ${q.validUntilLabel}`); }
    doc.moveDown();

    const cols = [x, x + w * 0.5, x + w * 0.62, x + w * 0.8];
    const row = (cells: string[], font: 'reg' | 'bold', color = BRAND.ink, detail?: string | null) => {
      const y = doc.y;
      doc.font(font).fontSize(9).fillColor(color);
      doc.text(cells[0]!, cols[0], y, { width: w * 0.48 });
      if (detail) { doc.font('reg').fontSize(7.5).fillColor(BRAND.muted).text(detail, cols[0], doc.y, { width: w * 0.48 }); doc.font(font).fontSize(9).fillColor(color); }
      const h = doc.y - y;
      doc.text(cells[1]!, cols[1], y, { width: w * 0.1, align: 'right' });
      doc.text(cells[2]!, cols[2], y, { width: w * 0.16, align: 'right' });
      doc.text(cells[3]!, cols[3], y, { width: w * 0.2, align: 'right' });
      doc.y = y + Math.max(h, 12) + 4;
      doc.x = x;
    };
    row(['Item', 'Qty', 'Unit', 'Amount'], 'bold', BRAND.muted);
    for (const l of q.lines) row([l.item, String(l.qty), ngn(l.unit), ngn(l.amount)], 'reg', BRAND.ink, l.detail);
    if (q.deliveryFee > 0) row(['Delivery', '1', ngn(q.deliveryFee), ngn(q.deliveryFee)], 'reg');

    doc.moveTo(x, doc.y).lineTo(x + w, doc.y).strokeColor(BRAND.line).stroke();
    doc.moveDown(0.5);
    // Subtotal, discount and VAT lines only when there is a discount or VAT (an ordinary invoice looks exactly as before)
    if ((q.discount ?? 0) > 0 || (q.vat ?? 0) > 0) {
      const sum = (label: string, value: string, color: string = BRAND.ink) => { const sy = doc.y; doc.font('reg').fontSize(9).fillColor(color); doc.text(label, x + w * 0.3, sy, { width: w * 0.4, align: 'right' }); doc.text(value, x + w * 0.7, sy, { width: w * 0.3, align: 'right' }); doc.y = sy + 13; doc.x = x; };
      sum('Items', ngn(q.subtotal ?? q.lines.reduce((a, l) => a + l.amount, 0)));
      if ((q.discount ?? 0) > 0) sum('Discount', `-${ngn(q.discount!)}`, BRAND.red);
      if ((q.vat ?? 0) > 0) sum(`VAT (${q.vatPercent}%)`, ngn(q.vat!));
      doc.moveDown(0.3);
    }
    const y = doc.y;
    doc.font('bold').fontSize(12).fillColor(BRAND.ink);
    doc.text('TOTAL TO PAY', x + w * 0.3, y, { width: w * 0.4, align: 'right' });
    doc.text(ngn(q.total), x + w * 0.7, y, { width: w * 0.3, align: 'right' });
    doc.x = x; doc.moveDown(1);

    if (q.planLines?.length) {
      doc.font('bold').fontSize(8).fillColor(accent).text('PAYMENT PLAN', x, doc.y, { width: w });
      for (const l of q.planLines) doc.font('reg').fontSize(9).fillColor(BRAND.ink).text(`• ${l}`, x + 6, doc.y + 2, { width: w - 6 });
      doc.x = x; doc.moveDown(0.8);
    }
    if (q.payDetails) {
      const boxY = doc.y;
      doc.roundedRect(x, boxY, w, 40, 6).fillColor(q.brand ? tintOf(q.brand) : '#ECFDF3').fill();
      doc.font('bold').fontSize(8).fillColor(accent).text('PAY TO', x + 8, boxY + 6, { width: w - 16 });
      doc.font('bold').fontSize(10).fillColor(BRAND.ink).text(q.payDetails, x + 8, boxY + 18, { width: w - 16, lineBreak: false });
      doc.y = boxY + 50; doc.x = x;
    }
    if (q.note) doc.font('reg').fontSize(8).fillColor(BRAND.muted).text(q.note, x, doc.y, { width: w });
    doc.font('reg').fontSize(9).fillColor(BRAND.muted).text('Thank you for your business.', x, doc.y + 6, { width: w, align: 'center' });
    footer(doc, q.promo);
  }, 'A5');
}

// ───────────── Statement (A4): listed line by line, like a bank statement ─────────────

export interface StatementInput {
  logo?: Buffer | null;
  businessName: string;
  rcNumber: string | null;
  periodLabel: string;
  revenue: number;
  expenses: number;
  restock: number;
  netProfit: number;
  /** Cost of goods sold; with trueProfit=false the netProfit is only cash left (older database). */
  cogs?: number;
  unpriced?: number;
  trueProfit?: boolean;
  cashIn: number;
  debtCollected: number;
  expenseByCategory: { category: string; amount: number; changePct: number | null }[];
  topProducts: { name: string; qty: number; revenue: number }[];
  debtors: { name: string; amount: number; days: number }[];
  deadStock: { name: string; qty: number; days: number }[];
  valueRecovered: number;
  /** Every confirmed entry of the period. Listed with money in, money out and a running total. */
  entries?: StatementTx[];
  /** Date the statement was made, as printed ("21 Dec 2026"). */
  issuedOn?: string;
}

export function weeklyStatementPdf(s: StatementInput): Promise<Buffer> {
  return render((doc) => {
    const M = doc.page.margins.left;
    const x = M, w = doc.page.width - M * 2, bottom = doc.page.height - 56;
    const INK = BRAND.ink, MUTED = BRAND.muted, NAVY = '#1E3A8A', LINE = BRAND.line, TINT = '#F1F5F9', GREEN = '#059669', RED = '#E11D48', AMBER = '#B45309';
    const room = (h: number) => { if (doc.y + h > bottom) { doc.addPage(); doc.y = M; } };
    const sec = (t: string) => { room(40); doc.moveDown(0.9); doc.font('bold').fontSize(11).fillColor(NAVY).text(t, x, doc.y); doc.moveDown(0.3); };
    const line = (left: string, right: string, color: string = INK, bold = false) => {
      room(16); const y = doc.y;
      doc.font(bold ? 'bold' : 'reg').fontSize(9.5).fillColor(color).text(left, x, y, { width: w * 0.68 });
      doc.text(right, x + w * 0.68, y, { width: w * 0.32, align: 'right' });
      doc.x = x; doc.y = y + 15;
    };
    const small = (t: string, color: string = MUTED) => { room(14); doc.font('reg').fontSize(8).fillColor(color).text(t, x, doc.y, { width: w }); doc.moveDown(0.3); };

    // ───── Header: logo (or the name's monogram), name, and the title ─────
    const S = 48;
    let drew = false;
    if (s.logo) { try { doc.image(s.logo, x, M - 2, { fit: [S, S], valign: 'center' }); drew = true; } catch { /* not a usable image: the monogram instead */ } }
    if (!drew) {
      doc.roundedRect(x, M - 2, S, S, 9).fillColor(BRAND.green).fill();
      doc.font('bold').fontSize(18).fillColor('#FFFFFF').text(monogram(s.businessName), x, M - 2 + S / 2 - 10, { width: S, align: 'center', lineBreak: false });
    }
    const tx = x + S + 10, tw = w * 0.6 - S;
    doc.font('bold').fontSize(17).fillColor(NAVY).text(s.businessName, tx, M + 4, { width: tw });
    if (s.rcNumber) doc.font('reg').fontSize(9).fillColor(MUTED).text(`RC ${s.rcNumber}`, tx, doc.y, { width: tw });
    doc.font('bold').fontSize(12).fillColor('#2563EB').text('STATEMENT OF ACCOUNT', x, M + 2, { width: w, align: 'right' });
    doc.font('reg').fontSize(9).fillColor(MUTED).text('Income & Expense Statement', x, M + 18, { width: w, align: 'right' });
    doc.y = Math.max(doc.y, M + S + 4) + 14;

    // ───── Account details ─────
    const L = statementLines(s.entries ?? []);
    const bY = doc.y;
    doc.roundedRect(x, bY, w, 56, 6).fillColor(TINT).fill();
    ([['Account name', s.businessName], ['Statement period', s.periodLabel], ['Date issued', s.issuedOn ?? ''], ['Entries listed', String(L.shown)]] as [string, string][]).forEach(([k, v], i) => {
      const cx = x + 12 + (i % 2) * (w / 2), cy = bY + 9 + Math.floor(i / 2) * 24;
      doc.font('reg').fontSize(7.5).fillColor(MUTED).text(k.toUpperCase(), cx, cy, { width: w / 2 - 20 });
      doc.font('bold').fontSize(9.5).fillColor(INK).text(v, cx, cy + 9, { width: w / 2 - 20, lineBreak: false });
    });
    doc.y = bY + 68;

    // ───── The four figures that matter ─────
    const real = s.trueProfit !== false && s.cogs !== undefined;
    const paidSales = Math.min(s.revenue, Math.max(0, s.cashIn - s.debtCollected));
    const owed = Math.max(0, s.revenue - paidSales);       // sold on credit and not paid yet: profit is counted on the paid part only
    const scale = owed > 0 && s.revenue > 0 ? paidSales / s.revenue : 1;
    const status = real ? profitStatusFor(s.netProfit, (s.unpriced ?? 0) * scale, s.revenue * scale) : 'exact';
    const unknownProfit = real && status === 'unknown';
    const moneyIn = L.truncated || !(s.entries?.length) ? s.cashIn : L.totalIn, moneyOut = L.truncated || !(s.entries?.length) ? s.expenses + s.restock : L.totalOut;
    const tiles: [string, string, string][] = [
      ['Money received', ngn(moneyIn), GREEN], ['Money out', ngn(moneyOut), RED], ['Still owed to you', ngn(owed), owed > 0 ? AMBER : INK],
      real && !unknownProfit ? [owed > 0 ? 'Profit so far' : 'Profit', `${status === 'partial' ? 'up to ' : ''}${ngn(s.netProfit)}`, s.netProfit >= 0 ? GREEN : RED] : ['Profit', 'Not yet', MUTED],
    ];
    const tW = (w - 18) / 4, tY = doc.y;
    tiles.forEach(([label, v, color], i) => {
      const tx2 = x + i * (tW + 6);
      doc.roundedRect(tx2, tY, tW, 46, 5).lineWidth(0.8).strokeColor(LINE).stroke();
      doc.font('reg').fontSize(7.5).fillColor(MUTED).text(label.toUpperCase(), tx2 + 8, tY + 8, { width: tW - 14, lineBreak: false });
      doc.font('bold').fontSize(status === 'partial' && i === 3 ? 10.5 : 12).fillColor(color).text(v, tx2 + 8, tY + 23, { width: tW - 14, lineBreak: false });
    });
    doc.y = tY + 56; doc.x = x;

    // ───── Transactions ─────
    sec('Transactions');
    const cols = [{ k: 'Date', w: 72, a: 'left' as const }, { k: 'Details', w: 168, a: 'left' as const }, { k: 'Paid by', w: 46, a: 'left' as const }, { k: 'Money in', w: 74, a: 'right' as const }, { k: 'Money out', w: 74, a: 'right' as const }, { k: 'Running total', w: w - 72 - 168 - 46 - 74 - 74, a: 'right' as const }];
    const xs = cols.reduce<number[]>((a, c, i) => [...a, i === 0 ? x : a[i - 1]! + cols[i - 1]!.w], []);
    const head = () => {
      const y = doc.y;
      doc.rect(x, y, w, 18).fillColor(NAVY).fill();
      cols.forEach((c, i) => doc.font('bold').fontSize(8).fillColor('#FFFFFF').text(c.k, xs[i]! + 5, y + 5, { width: c.w - 10, align: c.a, lineBreak: false }));
      doc.y = y + 18; doc.x = x;
    };
    if (L.lines.length === 0) small(s.entries ? 'No entries in this period.' : 'The individual entries are not listed on this statement.');
    else {
      room(60); head();
      L.lines.forEach((t, idx) => {
        doc.font('reg').fontSize(8.5);
        const dh = doc.heightOfString(t.details, { width: cols[1]!.w - 10 });
        doc.fontSize(7);
        const nh = t.note ? doc.heightOfString(t.note, { width: cols[1]!.w - 10 }) + 1 : 0;
        const rh = Math.max(16, dh + nh + 8);
        if (doc.y + rh > bottom) { doc.addPage(); doc.y = M; head(); }
        const y = doc.y;
        if (idx % 2 === 1) doc.rect(x, y, w, rh).fillColor('#F8FAFC').fill();
        doc.font('reg').fontSize(8).fillColor(INK).text(t.date, xs[0]! + 5, y + 4, { width: cols[0]!.w - 6, lineBreak: false });
        doc.fontSize(8.5).text(t.details, xs[1]! + 5, y + 4, { width: cols[1]!.w - 10 });
        if (t.note) doc.font('reg').fontSize(7).fillColor(t.note.startsWith('Stock') ? MUTED : AMBER).text(t.note, xs[1]! + 5, y + 4 + dh, { width: cols[1]!.w - 10 });
        doc.font('reg').fontSize(8).fillColor(MUTED).text(t.method, xs[2]! + 5, y + 4, { width: cols[2]!.w - 6, lineBreak: false });
        doc.fontSize(8.5).fillColor(GREEN).text(t.moneyIn > 0 ? ngn(t.moneyIn) : '', xs[3]! + 5, y + 4, { width: cols[3]!.w - 10, align: 'right', lineBreak: false });
        doc.fillColor(RED).text(t.moneyOut > 0 ? ngn(t.moneyOut) : '', xs[4]! + 5, y + 4, { width: cols[4]!.w - 10, align: 'right', lineBreak: false });
        doc.fillColor(t.running < 0 ? RED : INK).text(`${t.running < 0 ? '-' : ''}${ngn(Math.abs(t.running))}`, xs[5]! + 5, y + 4, { width: cols[5]!.w - 10, align: 'right', lineBreak: false });
        doc.moveTo(x, y + rh).lineTo(x + w, y + rh).lineWidth(0.4).strokeColor(LINE).stroke();
        doc.y = y + rh; doc.x = x;
      });
      room(24);
      const y2 = doc.y;
      doc.rect(x, y2, w, 20).fillColor(TINT).fill();
      doc.font('bold').fontSize(8.5).fillColor(INK).text('TOTALS', xs[1]! + 5, y2 + 6, { width: 120, lineBreak: false });
      doc.fillColor(GREEN).text(ngn(L.totalIn), xs[3]! + 5, y2 + 6, { width: cols[3]!.w - 10, align: 'right', lineBreak: false });
      doc.fillColor(RED).text(ngn(L.totalOut), xs[4]! + 5, y2 + 6, { width: cols[4]!.w - 10, align: 'right', lineBreak: false });
      doc.fillColor(INK).text(`${L.totalIn - L.totalOut < 0 ? '-' : ''}${ngn(Math.abs(L.totalIn - L.totalOut))}`, xs[5]! + 5, y2 + 6, { width: cols[5]!.w - 10, align: 'right', lineBreak: false });
      doc.y = y2 + 26; doc.x = x;
      small('Running total = money in minus money out, as recorded. This is not your bank or cash balance. A sale on credit counts only what was paid; what is still owed is noted under it and is not money received.');
      if (L.truncated) small(`Only the first ${L.shown} entries are listed. The figures above come from all of them.`, AMBER);
    }

    // ───── Profit summary ─────
    sec('Profit summary');
    if (owed > 0 || s.debtCollected > 0) {
      line('Sold in the period', ngn(s.revenue)); line('Money received', ngn(s.cashIn), INK, true);
      if (s.debtCollected > 0) line('…of which old debts collected', ngn(s.debtCollected));
      if (owed > 0) line('Sold on credit, still owed', ngn(owed), AMBER);
    } else { line('Sales (revenue)', ngn(s.revenue)); line('Money received', ngn(s.cashIn)); }
    if (real && unknownProfit) {
      line('Running costs', ngn(s.expenses)); line('Memo: stock bought (on the shelf, not a cost)', ngn(s.restock));
      room(40); doc.font('bold').fontSize(9.5).fillColor(AMBER).text("Profit: I can't calculate your actual profit yet.", x);
      doc.font('reg').fontSize(8.5).fillColor(AMBER).text(`Please add the cost price of the goods you sell. ${ngn(s.unpriced ?? 0)} of the ${ngn(s.revenue)} sold has no cost price yet.`, x); doc.moveDown(0.3);
    } else if (real) {
      const cogsPaid = owed > 0 && s.revenue > 0 ? (s.cogs ?? 0) * (paidSales / s.revenue) : (s.cogs ?? 0);
      line(`Cost of the goods sold${owed > 0 ? ' (paid part)' : ''}`, ngn(cogsPaid)); line('Running costs (rent, fuel, staff…)', ngn(s.expenses));
      line(owed > 0 ? 'Profit so far (money received only)' : status === 'partial' ? 'Profit (up to)' : 'Net profit', ngn(s.netProfit), s.netProfit >= 0 ? GREEN : RED, true);
      if (status === 'partial') line('…range, because some costs are missing', `${ngn(s.netProfit - (s.unpriced ?? 0) * scale)} to ${ngn(s.netProfit)}`);
      line('Memo: stock bought (on the shelf, not a cost)', ngn(s.restock));
      if (owed > 0) small('Sales that are not paid yet are not counted as profit until the money comes in.');
      if ((s.unpriced ?? 0) > 0) small(`${ngn(s.unpriced ?? 0)} of sales have no cost price yet, so the real profit is lower than the top of the range. Tell me what your goods cost, for example: lace costs me 15k.`, AMBER);
    } else {
      line('Expenses', ngn(s.expenses)); line('Stock bought', ngn(s.restock));
      line('Money in minus money out (as recorded)', ngn(s.cashIn - s.expenses - s.restock), s.cashIn - s.expenses - s.restock >= 0 ? GREEN : RED, true);
      small('This is not your bank or cash balance. Cost prices are not set up yet, so profit is not shown.');
    }
    if (s.valueRecovered > 0) line('Estimated margin protected by price updates (all-time, an estimate, not cash)', ngn(s.valueRecovered), GREEN);

    if (s.expenseByCategory.length) {
      sec('Expenses by category');
      for (const e of s.expenseByCategory) {
        const flag = e.changePct !== null && e.changePct > 20 ? `  ▲ ${Math.round(e.changePct)}% vs last week` : '';
        line(`${e.category}${flag}`, ngn(e.amount), flag ? RED : INK);
      }
    }
    if (s.topProducts.length) { sec('Best sellers (money received)'); for (const p of s.topProducts) line(`${p.name} × ${p.qty}`, ngn(p.revenue)); }
    if (s.debtors.length) { sec('Customers owing you'); for (const d of s.debtors) line(`${d.name} (${d.days} days)`, ngn(d.amount), d.days > 14 ? RED : INK); }
    if (s.deadStock.length) { sec('Goods not selling (no sale in 21+ days)'); for (const d of s.deadStock) line(`${d.name} — ${d.qty} left`, `${d.days} days`); }

    // ───── Footer on every page ─────
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      doc.page.margins.bottom = 0;
      doc.moveTo(x, doc.page.height - 44).lineTo(x + w, doc.page.height - 44).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.font('reg').fontSize(7).fillColor('#94A3B8')
        .text('Made on WhatsApp with Unbarmore (unbarmore.com) from the owner\'s records. Not an audited statement.', x, doc.page.height - 38, { width: w * 0.78, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, x, doc.page.height - 38, { width: w, align: 'right', lineBreak: false });
    }
  }, 'A4', { margin: 40, pages: true });
}

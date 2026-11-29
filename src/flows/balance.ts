import { db, type Actor } from '../db/supabase.js';
import { ngn } from '../lib/money.js';
import { waLink } from '../lib/waLink.js';
import { statementMessage, type StatementLine } from '../lib/balanceStatement.js';
import { reply, type Reply } from '../services/whatsapp.js';

const likeSafe = (s: string) => s.replace(/[%_\\,()]/g, ' ').trim();

/** BALANCE Mama Tunde → what she owes + a tap-to-send statement for her own chat. */
export async function balanceReply(actor: Actor, nameRaw: string): Promise<Reply> {
  const name = likeSafe(nameRaw);
  const { data } = await db.from('customers').select('id, name, phone_number, outstanding_debt_ngn')
    .eq('business_id', actor.business.id).ilike('name', `%${name}%`).limit(5);
  const rows = (data ?? []) as { id: string; name: string; phone_number: string | null; outstanding_debt_ngn: number }[];
  if (!rows.length) return reply(actor.phone).text(`I can't find a customer called *${nameRaw}*. Send *MY CLIENTS* to see your list. Name them when you log a sale, like _sold 2 lace 50k to Mama Tunde_.`);
  const exact = rows.filter((r) => r.name.toLowerCase() === name.toLowerCase());
  const pick = exact.length === 1 ? exact[0]! : rows.length === 1 ? rows[0]! : null;
  if (!pick) return reply(actor.phone).text(`Which one? ${rows.map((r) => `*${r.name}*`).join(', ')}. Send *BALANCE* with the full name.`);

  const { data: tx } = await db.from('transactions').select('tx_type, description, total_amount_ngn, amount_paid_ngn, transaction_date')
    .eq('business_id', actor.business.id).eq('customer_id', pick.id).eq('status', 'confirmed')
    .in('tx_type', ['sale', 'debt_repayment']).order('transaction_date', { ascending: false }).limit(5);
  const lines: StatementLine[] = ((tx ?? []) as Record<string, unknown>[]).map((t) => ({
    date: String(t.transaction_date), kind: t.tx_type === 'debt_repayment' ? 'payment' : 'sale', text: String(t.description ?? 'Purchase'),
    total: Number(t.total_amount_ngn), paid: Number(t.amount_paid_ngn) || (t.tx_type === 'debt_repayment' ? Number(t.total_amount_ngn) : 0),
  }));
  const owes = Number(pick.outstanding_debt_ngn);
  const msg = statementMessage({ customer: pick.name, business: actor.business.name, owes, lines });
  const link = waLink(pick.phone_number, msg);
  return reply(actor.phone).text(
    owes > 0 ? `*${pick.name}* owes you *${ngn(owes)}*.` : `*${pick.name}* owes you nothing. ✅`,
    link ? `👉 Tap to send her the statement: ${link}` : `${msg}\n\n_(no number saved: copy this. Tell me _${pick.name}'s number is 0803…_ and next time it opens her chat.)_`,
  );
}

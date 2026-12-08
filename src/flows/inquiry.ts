import { db, type Actor } from '../db/supabase.js';
import { alertAdmin } from '../lib/alerts.js';
import { addDaysYmd, agoText, customerKey, describeInquiry, firstFollowUpOn, isDue, isFinished, matchesName, MAX_OPEN, nextAfterNudge, nudgeText, sameCustomer, type OpenInquiry } from '../lib/inquiry.js';
import { ngn, watDateKey } from '../lib/money.js';
import { normalisePhone, waLink } from '../lib/waLink.js';
import { reply, type Reply } from '../services/whatsapp.js';

const NOT_READY = 'Inquiries need a quick update on my side. The team has been told. Please try again in a little while.';
const missingTable = (e: { code?: string; message?: string } | null | undefined) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|Could not find the table/i.test(e.message ?? ''));

/** What the brain hands over for RECORD_INQUIRY. */
export interface InquiryInput { customer_name?: string; customer_phone?: string; item?: string; quoted_ngn?: number; note?: string; follow_up_on?: string }

const rowOf = (r: Record<string, unknown>): OpenInquiry => ({
  id: String(r.id), customer_name: String(r.customer_name), customer_phone: (r.customer_phone as string | null) ?? null, item: String(r.item),
  quoted_ngn: r.quoted_ngn === null || r.quoted_ngn === undefined ? null : Number(r.quoted_ngn), created_at: String(r.created_at),
  next_follow_up_on: (r.next_follow_up_on as string | null) ?? null, nudges_sent: Number(r.nudges_sent ?? 0),
});

/** The owner told us someone asked. Saved as open, with the first follow-up day, and said back in one short message (with a way to remove it). */
export async function recordInquiry(actor: Actor, input: InquiryInput, source: 'text' | 'voice'): Promise<Reply> {
  const name = (input.customer_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const item = (input.item ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (name.length < 2 || item.length < 2) {
    return reply(actor.phone).text('Tell me who asked and what they asked about, like: _Chinedu asked for 3 bags of rice, I told him 30k each_.');
  }
  const today = watDateKey();
  const { count, error: ce } = await db.from('inquiries').select('id', { count: 'exact', head: true }).eq('business_id', actor.business.id).eq('status', 'open');
  if (ce) { if (missingTable(ce)) { void alertAdmin('system', 'Inquiry notebook used but migration 036 is not applied', `${actor.business.name}`, { key: 'inq-036', cooldownS: 86_400 }); return reply(actor.phone).text(NOT_READY); } throw new Error(`[inquiry] ${ce.message}`); }
  if ((count ?? 0) >= MAX_OPEN) return reply(actor.phone).text(`You have ${MAX_OPEN} open inquiries already. Close some first: say *INQUIRIES* to see them, then *DROP name* or *WON name*.`);
  const quoted = typeof input.quoted_ngn === 'number' && input.quoted_ngn >= 0 && input.quoted_ngn < 1e9 ? Math.round(input.quoted_ngn) : null;
  const phone = input.customer_phone ? normalisePhone(input.customer_phone) : null;
  const when = firstFollowUpOn(today, input.follow_up_on);
  const ins = await db.from('inquiries').insert({
    business_id: actor.business.id, customer_name: name, customer_key: customerKey(name), customer_phone: phone, item, quoted_ngn: quoted,
    note: (input.note ?? '').trim().slice(0, 160) || null, source, next_follow_up_on: when,
  }).select('id').single();
  if (ins.error) { if (missingTable(ins.error)) return reply(actor.phone).text(NOT_READY); throw new Error(`[inquiry] ${ins.error.message}`); }
  const dayWord = new Date(`${when}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return reply(actor.phone)
    .text(`📝 *Noted:* ${name} asked about ${describeInquiry({ item, quoted_ngn: quoted })}.`, `I will remind you to follow up on *${dayWord}*.${phone ? '' : ' (If you have their number, say it and I will keep it.)'}`, 'If they buy, just record the sale and I will close this for you.')
    .button(`INQX:${String(ins.data.id)}`, '🗑️ Remove');
}

/** The owner removed one by button. Only their own. */
export async function removeInquiry(actor: Actor, id: string | undefined): Promise<Reply> {
  if (!id) return reply(actor.phone).text('Thanks! I could not match that.');
  const { data, error } = await db.from('inquiries').update({ status: 'lost', closed_at: new Date().toISOString() }).eq('id', id).eq('business_id', actor.business.id).eq('status', 'open').select('customer_name').maybeSingle();
  if (error) return reply(actor.phone).text(missingTable(error) ? NOT_READY : 'I could not remove that. Please try again.');
  return reply(actor.phone).text(data ? `🗑️ Removed: ${data.customer_name}.` : 'That one is already closed.');
}

export async function openInquiries(businessId: string, limit = 12): Promise<OpenInquiry[]> {
  const { data, error } = await db.from('inquiries').select('id, customer_name, customer_phone, item, quoted_ngn, created_at, next_follow_up_on, nudges_sent')
    .eq('business_id', businessId).eq('status', 'open').order('created_at', { ascending: false }).limit(limit);
  if (error) return [];
  return ((data ?? []) as Record<string, unknown>[]).map(rowOf);
}

/** INQUIRIES: everything still open, newest first, each with its tap-to-send link, and what inquiries have been worth lately. */
export async function inquiriesReply(actor: Actor, business: string = actor.business.name): Promise<Reply> {
  const list = await openInquiries(actor.business.id, 10);
  const today = watDateKey();
  const stats = await inquiryWeek(actor.business.id, addDaysYmd(today, -7), today).catch(() => null);
  const head = stats && stats.opened > 0 ? [`📈 *Last 7 days:* ${stats.opened} inquir${stats.opened === 1 ? 'y' : 'ies'}, ${stats.won} became ${stats.won === 1 ? 'a sale' : 'sales'}${stats.wonNgn ? ` (${ngn(stats.wonNgn)})` : ''}${stats.lost ? `, ${stats.lost} got no answer${stats.lostQuotedNgn ? ` (about ${ngn(stats.lostQuotedNgn)})` : ''}` : ''}.`, ''] : [];
  if (!list.length) return reply(actor.phone).text(...head, '🙋 *No open inquiries.*', 'When someone asks your price and does not buy, tell me: _Chinedu asked for 3 bags of rice, I told him 30k each_. I will remind you to follow up.');
  const lines = list.map((i) => {
    const link = waLink(i.customer_phone, nudgeText({ customer: i.customer_name, item: i.item, quotedNgn: i.quoted_ngn, nudge: i.nudges_sent >= 1 ? 2 : 1, business }));
    return `• *${i.customer_name}*: ${describeInquiry(i)}, ${agoText(i.created_at, today)}${link ? `\n   👉 ${link}` : ''}`;
  });
  return reply(actor.phone).text(...head, `🙋 *Open inquiries (${list.length})*`, ...lines, '', 'When they buy, record the sale and I close it. Not interested? Say *DROP name*. Bought? Say *WON name*.');
}

/** WON name / DROP name. null when nobody open matches, so the message carries on as before. */
export async function closeByName(actor: Actor, typed: string, outcome: 'won' | 'lost'): Promise<Reply | null> {
  const list = await openInquiries(actor.business.id, 100);
  const hit = list.filter((i) => matchesName(i.customer_name, typed));
  if (!hit.length) return null;
  const { error } = await db.from('inquiries').update({ status: outcome, closed_at: new Date().toISOString() }).in('id', hit.map((i) => i.id)).eq('business_id', actor.business.id).eq('status', 'open');
  if (error) return reply(actor.phone).text('I could not update that. Please try again.');
  return reply(actor.phone).text(outcome === 'won' ? `🎯 ${hit.map((i) => i.customer_name).join(', ')}: marked as a sale. Well done!` : `👍 ${hit.map((i) => i.customer_name).join(', ')}: closed.`);
}

/** A sale was confirmed: any open inquiry from the same person becomes won. Returns the names closed (for one line in the confirmation). Never throws. */
export async function winInquiriesFor(businessId: string, sales: { name: string; amount: number }[]): Promise<string[]> {
  try {
    const named = sales.filter((s) => s.name && s.name.trim());
    if (!named.length) return [];
    const list = await openInquiries(businessId, 100);
    const won: string[] = [];
    for (const i of list) {
      const s = named.find((x) => sameCustomer(i.customer_name, x.name));
      if (!s) continue;
      const { error } = await db.from('inquiries').update({ status: 'won', closed_at: new Date().toISOString(), won_ngn: Math.round(s.amount) }).eq('id', i.id).eq('business_id', businessId).eq('status', 'open');
      if (!error) won.push(i.customer_name);
    }
    return won;
  } catch { return []; }
}

export interface InquiryDue extends OpenInquiry { nudge: 1 | 2; link: string | null; text: string }

/** For the morning note: the inquiries due today (at most 3, oldest first). Inquiries that have had both nudges and gone silent are closed here as "no answer". Read-mostly; never throws. */
export async function dueInquiries(biz: { id: string; name: string }, today = watDateKey()): Promise<InquiryDue[]> {
  try {
    const { data, error } = await db.from('inquiries').select('id, customer_name, customer_phone, item, quoted_ngn, created_at, next_follow_up_on, nudges_sent')
      .eq('business_id', biz.id).eq('status', 'open').lte('next_follow_up_on', today).order('created_at', { ascending: true }).limit(20);
    if (error) return [];
    const rows = ((data ?? []) as Record<string, unknown>[]).map(rowOf).filter((i) => isDue(i, today));
    const finished = rows.filter(isFinished);
    if (finished.length) await db.from('inquiries').update({ status: 'lost', closed_at: new Date().toISOString() }).in('id', finished.map((i) => i.id)).eq('business_id', biz.id).eq('status', 'open');
    return rows.filter((i) => !isFinished(i)).slice(0, 3).map((i): InquiryDue => {
      const nudge = i.nudges_sent >= 1 ? 2 : 1;
      const text = nudgeText({ customer: i.customer_name, item: i.item, quotedNgn: i.quoted_ngn, nudge, business: biz.name });
      return { ...i, nudge, text, link: waLink(i.customer_phone, text) };
    });
  } catch { return []; }
}

/** After the morning note went out: count the nudge and schedule the next step. */
export async function markInquiriesNudged(ids: string[], today = watDateKey()): Promise<void> {
  for (const id of ids) {
    try {
      const { data } = await db.from('inquiries').select('nudges_sent').eq('id', id).maybeSingle();
      const n = Number(data?.nudges_sent ?? 0) + 1;
      await db.from('inquiries').update({ nudges_sent: n, next_follow_up_on: nextAfterNudge(today, n) }).eq('id', id).eq('status', 'open');
    } catch { /* the next morning simply shows it again */ }
  }
}

export interface InquiryWeek { opened: number; won: number; wonNgn: number; lost: number; lostQuotedNgn: number }
/** Inquiries opened in [fromYmd, toYmd) and how they ended so far. For the Monday line and INQUIRIES. */
export async function inquiryWeek(businessId: string, fromYmd: string, toYmd: string): Promise<InquiryWeek> {
  const { data } = await db.from('inquiries').select('status, quoted_ngn, won_ngn').eq('business_id', businessId).gte('created_at', `${fromYmd}T00:00:00Z`).lt('created_at', `${toYmd}T00:00:00Z`).limit(500);
  const rows = (data ?? []) as { status: string; quoted_ngn: string | null; won_ngn: string | null }[];
  const won = rows.filter((r) => r.status === 'won'), lost = rows.filter((r) => r.status === 'lost');
  return { opened: rows.length, won: won.length, wonNgn: won.reduce((t, r) => t + Number(r.won_ngn ?? 0), 0), lost: lost.length, lostQuotedNgn: lost.reduce((t, r) => t + Number(r.quoted_ngn ?? 0), 0) };
}

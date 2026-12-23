/**
 * Debt reminder wording for the website: the SAME words as the bot (src/lib/debtReminders.ts; a test in the bot's suite keeps them identical).
 * How firm it is depends on how long the debt has been waiting; whether it offers part-payment depends on how big it is. The owner can edit it before it goes anywhere.
 * The Yoruba lines are plain, respectful wording; have a native speaker read them before wide release.
 */
import { ngn } from './format';

export type ReminderLang = 'english' | 'pidgin' | 'yoruba';
export type ReminderTone = 'soft' | 'firm' | 'final';

export const toneForAge = (days: number): ReminderTone => (days >= 30 ? 'final' : days >= 7 ? 'firm' : 'soft');

export const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

/** From this amount, a firm or final reminder also offers to take part of it today: a big debt is easier to settle in pieces than in one go. */
export const PART_PAYMENT_FROM_NGN = 50_000;
export const TONE_LABEL: Record<ReminderTone, string> = { soft: 'Gentle reminder', firm: 'Firm reminder', final: 'Final reminder' };
const PART: Record<ReminderLang, string> = {
  english: ' If the full amount is hard to send at once, please send part of it today and tell me the day for the rest.',
  pidgin: ' If the whole no easy to pay at once, abeg send part today and tell me the day wey you go pay the rest.',
  yoruba: ' Tí kò bá rọrùn láti san gbogbo rẹ̀ lẹ́ẹ̀kan, ẹ jọ̀wọ́ ẹ san apá kan lónìí, kí ẹ sì sọ ọjọ́ tí ẹ máa san ìyókù.',
};

interface Vars { name: string; amount: string; biz: string; days: number; part: string }

const T: Record<ReminderLang, Record<ReminderTone, (v: Vars) => string>> = {
  english: {
    soft: (v) => `Hello ${v.name}, hope you're doing well! A small reminder about the ${v.amount} balance with ${v.biz}. Please send it when you can. Thank you 🙏`,
    firm: (v) => `Hello ${v.name}, this is ${v.biz}. Your balance of ${v.amount} has been pending for ${v.days} days. Please settle it today, or tell me the day you will, so I can plan.${v.part} Thank you.`,
    final: (v) => `Hello ${v.name}, ${v.biz} here. Your ${v.amount} has been outstanding for ${v.days} days and I really need it settled. Please pay today or call me so we agree a date.${v.part} I appreciate you.`,
  },
  pidgin: {
    soft: (v) => `Hello ${v.name}, how far? Na small reminder for the ${v.amount} balance for ${v.biz}. Abeg send am when you fit. Thank you 🙏`,
    firm: (v) => `Hello ${v.name}, na ${v.biz} dey talk. Your ${v.amount} don reach ${v.days} days. Abeg settle am today, or tell me which day you go pay, make I fit plan.${v.part} Thank you.`,
    final: (v) => `${v.name}, na ${v.biz}. Your ${v.amount} don dey for ${v.days} days now and I need am. Abeg pay today or call me make we agree one day.${v.part} I appreciate you.`,
  },
  yoruba: {
    soft: (v) => `Pẹlẹ o ${v.name}, ìrántí kékeré ni fún ${v.amount} tí ẹ jẹ ${v.biz}. Ẹ jọ̀wọ́, ẹ san án nígbà tí ẹ bá lè. Ẹ ṣé 🙏`,
    firm: (v) => `Pẹlẹ o ${v.name}, ${v.biz} ni. ${v.amount} tí ẹ jẹ ti pé ọjọ́ ${v.days}. Ẹ jọ̀wọ́, ẹ san án lónìí tàbí kí ẹ sọ ọjọ́ tí ẹ máa san, kí n lè ṣètò.${v.part} Ẹ ṣé.`,
    final: (v) => `${v.name}, ${v.biz} ni. ${v.amount} yín ti pé ọjọ́ ${v.days} báyìí, mo sì nílò rẹ̀. Ẹ jọ̀wọ́, ẹ san án lónìí tàbí kí ẹ pè mí ká fi ọjọ́ sí i.${v.part} Mo mọrírì yín.`,
  },
};

export function reminderText(o: { customer: string; amountNgn: number; business: string; days: number; lang?: ReminderLang }): string {
  const days = Math.max(0, Math.round(o.days));
  const lang = o.lang ?? 'english', tone = toneForAge(days);
  // How firm it is depends on how long the debt has been waiting; whether it offers part-payment depends on how big it is (never on a gentle reminder).
  return T[lang][tone]({ name: firstName(o.customer), amount: ngn(o.amountNgn), biz: o.business, days, part: tone !== 'soft' && o.amountNgn >= PART_PAYMENT_FROM_NGN ? PART[lang] : '' });
}


/** What the editor shows: the tone, its label, whether it offers part-payment, and the message itself. */
export function reminderDraft(o: { customer: string; amountNgn: number; business: string; days: number; lang?: ReminderLang }): { tone: ReminderTone; label: string; offersPart: boolean; text: string } {
  const days = Math.max(0, Math.round(o.days)), tone = toneForAge(days);
  return { tone, label: TONE_LABEL[tone], offersPart: tone !== 'soft' && o.amountNgn >= PART_PAYMENT_FROM_NGN, text: reminderText({ ...o, days }) };
}

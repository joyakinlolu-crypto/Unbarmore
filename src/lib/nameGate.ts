import { isUnnamed } from './businessName.js';
import { reply, type Reply } from '../services/whatsapp.js';

/**
 * The business name is asked AFTER the first win, so a brand-new shop is still called "My Business". A receipt or invoice must never go to a customer
 * under that placeholder: ask for the name first, in one short message, before anything is used up or drawn. Pure apart from building the reply.
 */
export const needsBusinessName = (b: { name: string | null | undefined }): boolean => isUnnamed(b.name);

/** The name is asked softly on the 3rd and 6th reply after onboarding ends (reply 1 is the first win itself). */
export const nameAskDue = (repliesSinceOnboarding: number): boolean => repliesSinceOnboarding === 3 || repliesSinceOnboarding === 6;

export function nameFirstReply(actor: { phone: string; isStaff: boolean }, what: 'receipt' | 'invoice'): Reply {
  return actor.isStaff
    ? reply(actor.phone).text(`The owner needs to set the business name first, so it shows on the ${what}. Please ask them.`)
    : reply(actor.phone).text(`🧾 What name should be on your ${what}? Reply like: _my business is Ada Fabrics_. Then ask for the ${what} again. Nothing has been used up.`);
}

/**
 * "What do you sell or do?" is asked in words a few replies AFTER the first win (sign-up is one tap), on the first reply from the 5th on that is free to carry it:
 * not the reply that already carries the business-name question, and only when nothing else is waiting for an answer. Asked once.
 */
export const ABOUT_ASK_FROM_REPLY = 5;
export const aboutAskDue = (repliesSinceOnboarding: number, nameAskedNow: boolean, sessionIsIdle: boolean): boolean => repliesSinceOnboarding >= ABOUT_ASK_FROM_REPLY && !nameAskedNow && sessionIsIdle;

/**
 * "How did you hear about Unbarmore?" moved out of sign-up (30 Dec 2026: questions before the first result lost one in five new shops). It is asked once,
 * from the 8th reply after sign-up, on a reply that carries no other question and no buttons of its own, and only when nothing else is waiting for an answer.
 */
export const HEARD_ASK_FROM_REPLY = 8;
export const heardAskDue = (repliesSinceOnboarding: number, otherAskNow: boolean, sessionIsIdle: boolean, replyHasButtons: boolean): boolean =>
  repliesSinceOnboarding >= HEARD_ASK_FROM_REPLY && !otherAskNow && sessionIsIdle && !replyHasButtons;

/** The welcome, when the very first message was handled as work: one line at the end of that reply. */
export const welcomeTail = (trialDays: number): string[] => ['', `👋 *Welcome to Unbarmore!* You have *${trialDays} days free*, no card. Keep sending me sales, expenses and debts like this, by voice note or text.`];

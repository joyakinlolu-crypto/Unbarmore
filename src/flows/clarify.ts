import { reply, type Reply } from '../services/whatsapp.js';
import type { Actor } from '../db/supabase.js';
import { answerQuery } from './insights.js';
import { chaseDebtsReply } from './reports.js';
import { customerMessagesReply } from './clients.js';

/**
 * Words that mean more than one thing get a question with buttons, never a silent guess.
 * "balance"          -> money owed to you / cash today / this month's numbers
 * "clients to follow" -> chase who owes you / win back who stopped buying
 * Owners only: all of it is business money.
 */
export function balanceMenu(actor: Actor): Reply {
  return reply(actor.phone)
    .text('💰 *Which balance do you mean?*', 'Tap one:')
    .button('QRY:owed', '💸 Who owes me')
    .button('QRY:cash', '💵 Cash today')
    .button('QRY:month', '📊 This month');
}

export function followUpMenu(actor: Actor): Reply {
  return reply(actor.phone)
    .text('📞 *Who do you want to follow up?*', 'Tap one and I will write the messages for you:')
    .button('QRY:chase', '💸 Who owes me')
    .button('QRY:winback', '👋 Stopped buying');
}

/** [QRY:x] buttons from the two menus above. */
export async function clarifyAnswer(actor: Actor, what: string | undefined): Promise<Reply | null> {
  switch (what) {
    case 'owed': return reply(actor.phone).text(await answerQuery(actor, { kind: 'debtors' }));
    case 'cash': return reply(actor.phone).text(await answerQuery(actor, { kind: 'cash_today' }));
    case 'month': return reply(actor.phone).text(await answerQuery(actor, { kind: 'profit', period: 'this_month' }));
    case 'chase': return chaseDebtsReply(actor);
    case 'winback': return customerMessagesReply(actor, 'winback');
    default: return null;
  }
}

/** "what is my balance", "my balance", "check balance please" — no customer named (a named one is the BALANCE <name> command). */
export const BALANCE_ASK = /^(?:(?:what(?:'s|s| is| are)|show(?: me)?|check|tell me|see|give me|abeg show(?: me)?|how much is)\s+)?(?:my\s+|the\s+|our\s+)?(?:account\s+|business\s+|shop\s+|current\s+|total\s+)?(?:balance|bal)(?:\s+(?:now|today|please|pls|abeg|for me))?[\s?!.]*$/i;

/** "clients to follow", "who should I follow up", "who to call", "follow up list" */
export const FOLLOW_UP_ASK = new RegExp(
  '^(?:' + [
    '(?:who|which\\s+(?:clients?|customers?|buyers?|people))\\s+(?:should|must|do|can|am|to|need to|na)\\s*(?:i\\s+)?(?:to\\s+)?(?:follow(?:\\s*up)?|call|contact|reach(?:\\s+out)?|check\\s+on|remind|chase)(?:\\s+(?:up|today|now|on))*',
    '(?:my\\s+|the\\s+|any\\s+)?(?:clients?|customers?|buyers?|people|leads?)\\s+(?:to|i\\s+(?:should|must|need to|go))\\s+(?:follow(?:\\s*up)?|call|contact|reach(?:\\s+out)?|chase)(?:\\s+(?:up|today|now|on))*',
    '(?:my\\s+|the\\s+|today\'?s\\s+)?follow[\\s-]?ups?(?:\\s+(?:list|clients?|customers?|today))?',
    '(?:who|which\\s+(?:clients?|customers?|buyers?))\\s+(?:should|must|do)\\s+(?:i\\s+)?(?:be\\s+)?(?:calling|following\\s+up)',
  ].join('|') + ')[\\s?!.]*$', 'i');

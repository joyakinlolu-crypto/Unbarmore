/**
 * Is this short message just a PERSON'S NAME ("Ibrahim Amos Lamidi", "Mama Tunde", "Ada")? Used when the bot has just asked "who is the customer?" and the owner
 * answers with only the name: that answer belongs to the entry that is waiting, it is not a new entry and not a new customer to add.
 * Deliberately strict: letters, spaces, . ' - only; 1 to 5 words; no digits; and not one of the words people send as commands.
 */
const COMMANDISH = /^(?:undo|cancel|stop|menu|help|hi|hello|hey|yes|no|ok|okay|confirm|edit|skip|receipt|receipts|plans?|refer|wallet|balance|statement|chase|clients|thanks?|thank you|sold|bought|paid)$/i;

export function looksLikePersonName(text: string | null | undefined): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length < 2 || t.length > 40) return false;
  if (!/^[\p{L}][\p{L} .'’-]*$/u.test(t)) return false;
  const words = t.split(' ');
  if (words.length > 5) return false;
  if (words.some((w) => COMMANDISH.test(w)) && words.length <= 2) return false;
  return true;
}

const NOT_NAME_WORDS = new Set(['what', 'whats', 'is', 'are', 'was', 'the', 'my', 'your', 'how', 'who', 'whom', 'when', 'where', 'why', 'which', 'show', 'send', 'give', 'make', 'tell', 'please', 'pls', 'abeg', 'profit', 'sales', 'sale', 'sold', 'bought', 'balance', 'debt', 'debts', 'owe', 'owes', 'today', 'yesterday', 'tomorrow', 'week', 'month', 'plans', 'plan', 'price', 'prices', 'cost', 'costs', 'i', 'you', 'we', 'they', 'can', 'do', 'does', 'did', 'have', 'has', 'want', 'need', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'about', 'not', 'no', 'yes', 'ok', 'okay', 'thanks', 'thank']);
/** A stricter check for "the bot just asked who this is": at most 3 words, none of the everyday words of a question or a command. "what is my profit today" is not a name. */
export function looksLikeShortName(text: string | null | undefined): boolean {
  if (!looksLikePersonName(text)) return false;
  const words = (text ?? '').trim().toLowerCase().split(/\s+/);
  return words.length <= 3 && !words.some((w) => NOT_NAME_WORDS.has(w.replace(/[.'’-]/g, '')));
}

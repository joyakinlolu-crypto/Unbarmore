/**
 * The same strict check the bot uses (src/flows/payouts.ts parseBankDetails): one bank name and ONE 10-digit account number. An 11-digit phone number is not
 * an account number. This decides where a customer sends real money, so a doubtful entry is refused, not guessed. Pure.
 */
const TEN = /(?<![0-9])[0-9]{10}(?![0-9])/g;
export function bankDetailsOk(input: string): boolean {
  let text = input.trim();
  let found = text.match(TEN);
  if (!found) { text = text.replace(/(?<=[0-9])[ -](?=[0-9])/g, ''); found = text.match(TEN); }
  if (!found || new Set(found).size !== 1) return false;
  const bank = text.replace(found[0]!, ' ').replace(/bank\s*name\s*[:\-]?/gi, ' ').replace(/(^|\s)bank\s*[:\-]/gi, ' ')
    .replace(/\b(account|acct|a\/c|number|no|nuban|name|my|is|the|pls|please)\b\.?/gi, ' ').replace(/[:;,()\-_/\\|]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^[\p{L}][\p{L} &.']{1,39}$/u.test(bank);
}

/**
 * Nigerian MOBILE numbers only, as 234XXXXXXXXXX (no +, no leading 0). Landlines (01, 02, 08x-xxxxxx), toll-free (0800), premium (0700) and anything with the wrong
 * number of digits are refused: a business listing often shows a landline or two numbers in one field, and only a mobile can be messaged on WhatsApp.
 * Mobile prefixes (the three digits after the 0): 701-709, 802-809, 810-819, 901-909, 911-919.
 */
const MOBILE = /^(?:70[1-9]|80[2-9]|81\d|90[1-9]|91[1-9])\d{7}$/;

/** One number in any common spelling ("0803 123 4567", "+234 803 123 4567", "(0803) 1234567", "803-123-4567") → "2348031234567", or null. */
export function normaliseNgMobile(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  let national: string | null = null;
  if (d.length === 13 && d.startsWith('234')) national = d.slice(3);
  else if (d.length === 14 && d.startsWith('2340')) national = d.slice(4);        // "+234 0803 …": the trunk zero kept by mistake
  else if (d.length === 11 && d.startsWith('0')) national = d.slice(1);
  else if (d.length === 10) national = d;
  if (!national || !MOBILE.test(national)) return null;
  if (/(\d)\1{6}$/.test(national)) return null;                                  // 0803 0000000: not a real number
  return `234${national}`;
}

/** A listing's phone field can hold several numbers ("0803 123 4567, 0701 234 5678" or "01 234 5678 / 0803 …"). The first that is a real mobile wins. */
export function firstNgMobile(field: string | null | undefined): string | null {
  const text = String(field ?? '');
  for (const part of text.split(/[,;|/\n]|\s+or\s+|\s+and\s+|\s{3,}/i)) {
    const one = normaliseNgMobile(part);
    if (one) return one;
    const digits = part.replace(/\D/g, '');
    if (digits.length === 22 || digits.length === 20 || digits.length === 26) {  // two numbers run together with only spaces between them
      const half = digits.length / 2;
      const a = normaliseNgMobile(digits.slice(0, half)) ?? normaliseNgMobile(digits.slice(half));
      if (a) return a;
    }
  }
  return null;
}

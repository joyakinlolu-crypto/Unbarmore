/** Accepts what a customer actually pastes: the whole login link, the link with extra words around it, or just the 64-character code. */
export function extractToken(input: string | null | undefined): string | null {
  const t = String(input ?? '').trim();
  if (/^[a-f0-9]{64}$/i.test(t)) return t.toLowerCase();
  const m = /[?&]token=([a-f0-9]{64})(?![a-f0-9])/i.exec(t);
  return m ? m[1]!.toLowerCase() : null;
}

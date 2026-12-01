/**
 * "Did this request come from our own pages?" for routes that change something using the login cookie.
 * Browsers always send Origin on a POST/DELETE. A form sent from a page with `Referrer-Policy: no-referrer` (our login-confirm page) sends
 * `Origin: null`, so in that case we rely on Sec-Fetch-Site. Requests with neither header (old browsers, curl) are let through, because the
 * cookie is SameSite=Lax and so is not sent on cross-site POSTs anyway; this check is the second lock, not the only one.
 */
export interface OriginInput { origin?: string | null; secFetchSite?: string | null; host?: string | null; forwardedHost?: string | null }

export function isSameOrigin({ origin, secFetchSite, host, forwardedHost }: OriginInput): boolean {
  if (origin && origin !== 'null') {
    let h: string;
    try { h = new URL(origin).host; } catch { return false; }
    const want = [forwardedHost, host].filter(Boolean).map((x) => String(x).split(',')[0]!.trim());
    return want.includes(h);
  }
  if (secFetchSite) return secFetchSite === 'same-origin' || secFetchSite === 'none';
  return !origin; // Origin "null" with no Sec-Fetch-Site: unknown, refuse
}

export const requestOriginOk = (req: Request): boolean =>
  isSameOrigin({ origin: req.headers.get('origin'), secFetchSite: req.headers.get('sec-fetch-site'), host: req.headers.get('host'), forwardedHost: req.headers.get('x-forwarded-host') });

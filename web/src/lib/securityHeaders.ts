/**
 * Headers every page and route is sent with. These are the ones that can never break the app (they restrict who may frame it, what a stray <base> or form can do, and what the browser
 * may use), so they are safe to switch on without a nonce setup. A full script policy would need Next's nonces and is a separate piece of work.
 */
export const SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Never framed, no injected <base>, forms only post to this site, no plugins.
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  // HTTPS only, for a year, on every subdomain (Vercel already does this for its own domains; this makes it explicit for ours).
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  // The app never needs these; a compromised script could not switch them on.
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

/**
 * What the service worker may and may not keep. Pure functions so tests can pin the privacy rule:
 * an authenticated page, an API answer or a login link must NEVER be written to a cache a different person on the same phone could read.
 * The only things cached are the offline page, the build's own static files and fonts.
 */
export const PRIVATE_PREFIXES = ['/api/', '/auth/'];
/** Caches earlier versions of the app created. The new worker deletes them when it takes over, so nobody keeps old pages. */
export const LEGACY_CACHES = ['pages', 'noop-net'];

export const isPrivatePath = (pathname: string): boolean => PRIVATE_PREFIXES.some((p) => pathname.startsWith(p));
/** Files that are identical for every customer: the build's own scripts/styles, app icons, fonts. */
export const isPublicStatic = (pathname: string): boolean =>
  pathname.startsWith('/_next/static/') || pathname.startsWith('/icons/') || pathname === '/logo.png' || /\.(?:woff2?|ttf|otf)$/i.test(pathname);
export const isLegacyCache = (name: string): boolean => LEGACY_CACHES.includes(name);

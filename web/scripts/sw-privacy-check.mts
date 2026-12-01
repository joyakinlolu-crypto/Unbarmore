/**
 * Real-browser check of the service worker's privacy rule. Run AFTER `npm run build` (needs the production build and Playwright's Chromium):
 *   cd web && npx tsx scripts/sw-privacy-check.mts
 * It signs in with a throw-away cookie against a fake database, visits four signed-in pages with the worker active, then reports what ended up in
 * Cache Storage. PASS = leakedSignedInPaths is [], oldPagesCacheDeleted is true, offlineShowsOfflinePage is true.
 * (Run against the previous worker it reports all four pages leaked: that is the control that shows this check can fail.)
 */
// Real Chromium against a production build: does the service worker keep any signed-in page, and does it delete an old "pages" cache?
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { SignJWT } from 'jose';
import { startFakeApi, defaultOwner } from '../../src/tests/helpers/fakeApi';
const require = createRequire(new URL('../package.json', import.meta.url));
const { chromium } = require('playwright');

const SECRET = 'k'.repeat(40), PORT = 3999;
const api = await startFakeApi({ readTable: async (t) => (t === 'business_users' ? [{ ...defaultOwner('2348000000001'), id: 'u1' }] : undefined) });
const server = spawn('npx', ['next', 'start', '-p', String(PORT)], { cwd: new URL('..', import.meta.url).pathname, env: { ...process.env, SUPABASE_URL: api.url, SUPABASE_SERVICE_ROLE_KEY: 'x', JWT_SECRET: SECRET, NODE_ENV: 'production' }, stdio: 'pipe' });
await new Promise<void>((res) => { server.stdout!.on('data', (d) => /Ready|ready/.test(String(d)) && res()); setTimeout(res, 15000); });
const cookie = await new SignJWT({ business_id: 'b1', role: 'owner' }).setProtectedHeader({ alg: 'HS256' }).setSubject('u1').setIssuedAt().setIssuer('unbarmore').setExpirationTime('1d').sign(new TextEncoder().encode(SECRET));

const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.addCookies([{ name: 'unbarmore_session', value: cookie, url: `http://localhost:${PORT}` }]);
// An older app version left signed-in pages in a cache called "pages": plant one BEFORE the new worker starts.
await ctx.addInitScript(() => { if (location.pathname === '/offline') { void caches.open('pages').then((c) => c.put('/settings', new Response('OLD SECRET PAGE'))); } });
const page = await ctx.newPage(); page.setDefaultTimeout(8000); page.setDefaultNavigationTimeout(8000);
const base = `http://localhost:${PORT}`;
console.error('step offline'); await page.goto(`${base}/offline`);
console.error('goto done', await page.evaluate(async () => { const r = await Promise.race([navigator.serviceWorker.ready.then(() => 'ready'), new Promise((x) => setTimeout(() => x('NOT READY'), 6000))]); return r + ' regs=' + (await navigator.serviceWorker.getRegistrations()).length; }));
await page.waitForTimeout(1500);
const keysAfterActivate: string[] = await page.evaluate(() => caches.keys());

let ok = 0; const statuses: Record<string, number> = {};
for (const p of ['/settings', '/dashboard', '/ledger', '/advisor']) {
  const r = await page.goto(base + p); statuses[p] = r!.status(); if (r!.status() === 200) ok++;
  await page.waitForTimeout(500);
  await page.reload(); await page.waitForTimeout(500);   // second load is under service-worker control
}
const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
const cached: Record<string, string[]> = await page.evaluate(async () => { const o: Record<string, string[]> = {}; for (const k of await caches.keys()) o[k] = (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname); return o; });
const everyCachedPath = Object.values(cached).flat();
const leaked = everyCachedPath.filter((p) => /^\/(settings|dashboard|ledger|advisor|charts|api\/|auth\/)/.test(p));

console.error('step offline-nav'); await ctx.setOffline(true);
let offlineBody = '';
try { await page.goto(`${base}/settings`, { waitUntil: 'domcontentloaded' }); offlineBody = (await page.content()).replace(/\s+/g, ' ').slice(0, 4000); } catch (e) { offlineBody = 'NAVIGATION FAILED: ' + String(e).slice(0, 120); }
const showsOffline = /offline/i.test(offlineBody) && !/OLD SECRET PAGE/.test(offlineBody);

console.log(JSON.stringify({ statuses, pagesReturning200: ok, controlledBySW: controlled, cachesAfterFirstActivate: keysAfterActivate, oldPagesCacheDeleted: !keysAfterActivate.includes('pages'), cachedPathsCount: everyCachedPath.length, leakedSignedInPaths: leaked, offlineShowsOfflinePage: showsOffline, offlineSnippet: offlineBody.slice(0, 200) }, null, 1));
await browser.close(); server.kill(); await api.close(); process.exit(0);

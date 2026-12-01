import { CacheFirst, ExpirationPlugin, NetworkOnly, Serwist, type PrecacheEntry, type SerwistGlobalConfig } from 'serwist';
import { isLegacyCache, isPrivatePath, isPublicStatic } from '@/lib/swRules';

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig { __SW_MANIFEST: (PrecacheEntry | string)[] | undefined }
}
declare const self: ServiceWorkerGlobalScope;

// PRIVACY RULE: pages and API answers are NEVER cached. A shop's sales figures must not sit in a cache that the next person to use the phone
// (or a different login on the same browser) could be shown. Earlier versions cached pages by address, not by person: that was removed.
// What stays: the offline page (precached), files that are the same for everyone, and fonts.
const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    { matcher: ({ url }) => isPrivatePath(url.pathname), handler: new NetworkOnly({ networkTimeoutSeconds: 10 }) },
    { matcher: ({ url }) => isPublicStatic(url.pathname), handler: new CacheFirst({ cacheName: 'static', plugins: [new ExpirationPlugin({ maxEntries: 80, maxAgeSeconds: 30 * 86400 })] }) },
    // Pages: straight to the network. If it fails, the fallback below shows the offline screen, never an old page.
    { matcher: ({ request }) => request.mode === 'navigate', handler: new NetworkOnly({ networkTimeoutSeconds: 15 }) },
  ],
  fallbacks: { entries: [{ url: '/offline', matcher: ({ request }) => request.destination === 'document' }] },
});

// When this version takes over, delete any page caches an older version left on the phone.
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => { for (const k of await caches.keys()) if (isLegacyCache(k)) await caches.delete(k); })());
});

serwist.addEventListeners();

// ───────────── Push: the evening "money today" note and the Sunday report ping ─────────────
interface PushData { title?: string; body?: string; url?: string; tag?: string }

self.addEventListener('push', (event) => {
  let d: PushData = {};
  try { d = event.data?.json() ?? {}; } catch { d = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(d.title || 'Unbarmore', {
    body: d.body ?? '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: d.tag, // a newer note of the same kind replaces the old one instead of stacking
    data: { url: d.url?.startsWith('/') ? d.url : '/dashboard' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data as { url?: string } | undefined)?.url ?? '/dashboard', self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = open.find((c) => c.url.startsWith(self.location.origin));
    if (same) { await same.focus(); if ('navigate' in same) await (same as WindowClient).navigate(url); }
    else await self.clients.openWindow(url);
  })());
});

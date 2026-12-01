import type { NextConfig } from 'next';
import withSerwistInit from '@serwist/next';

const withSerwist = withSerwistInit({
  swSrc: 'src/sw.ts',
  swDest: 'public/sw.js',
  disable: process.env.NODE_ENV === 'development',
  additionalPrecacheEntries: [{ url: '/offline', revision: process.env.VERCEL_GIT_COMMIT_SHA ?? 'v1' }],
});

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: ['pdfkit'],
  // pdfkit reads its font data from disk; make sure the bundled fonts ship with the serverless function.
  outputFileTracingIncludes: { '/api/export': ['./assets/fonts/**/*'] },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      // Signed-in pages and the API are for one person: no browser, proxy or CDN may keep a copy.
      ...['/dashboard/:path*', '/advisor/:path*', '/charts/:path*', '/ledger/:path*', '/settings/:path*', '/api/:path*', '/auth/:path*', '/login', '/admin/:path*']
        .map((source) => ({ source, headers: [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }] })),
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
    ];
  },
};

export default withSerwist(config);

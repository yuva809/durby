import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// Read at build time for rewrites; see docs/adr/0001-monorepo-tooling.md. In staging, Caddy routes
// /api/* to the API directly, so this rewrite only serves local dev.
const apiUrl = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  // Self-contained server (apps/web/Dockerfile); tracing from the repo root picks up workspace packages.
  output: 'standalone',
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  // Local two-domain demo (docs/platform/web-shell.md): durby.localhost, partner-demo.localhost.
  allowedDevOrigins: ['*.localhost'],
  // `next upgrade --agent=security`: keep to security patch releases.
  experimental: { agentUpgrade: 'security' },
  // Guest booking pages may be framed by restaurants' own websites (embed.js, R2.6b); nothing else may (Caddy
  // sends X-Frame-Options DENY for the rest). Here too so local runs behave like the server.
  headers() {
    return Promise.resolve([
      {
        source: '/b/:path*',
        headers: [{ key: 'Content-Security-Policy', value: 'frame-ancestors *' }],
      },
      {
        source: '/((?!b/).*)',
        headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }],
      },
      { source: '/embed.js', headers: [{ key: 'Cache-Control', value: 'public, max-age=300' }] },
    ]);
  },
  // The marketing site (durby.tech) and old bookmarks link to /sign-in; the sign-in page is /login.
  redirects() {
    return Promise.resolve([
      { source: '/sign-in', destination: '/login', permanent: true },
      { source: '/signin', destination: '/login', permanent: true },
    ]);
  },
  rewrites() {
    return Promise.resolve([{ source: '/api/v1/:path*', destination: `${apiUrl}/api/v1/:path*` }]);
  },
};

export default nextConfig;

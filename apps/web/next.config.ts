import type { NextConfig } from 'next';

// Same-origin API proxy: the browser always calls `/api/...` on whatever host it
// loaded the app from (localhost, LAN IP, or the public domain), and the Next
// server forwards to the Fastify API container. This avoids baking a host into
// the client bundle (NEXT_PUBLIC_* is fixed at build time).
const apiOrigin = process.env.INTERNAL_API_URL ?? 'http://api:4000';

const nextConfig: NextConfig = {
  transpilePackages: ['@clipper/shared'],
  reactStrictMode: true,
  experimental: {
    // Next truncates request bodies on rewrite routes at 10MB by default, which
    // silently kills large audio uploads proxied to the API. Match the API limit.
    middlewareClientMaxBodySize: Number(process.env.MAX_UPLOAD_BYTES ?? 209715200),
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  },
};

export default nextConfig;

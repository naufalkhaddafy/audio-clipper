import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@clipper/shared'],
  reactStrictMode: true,
};

export default nextConfig;

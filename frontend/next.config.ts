import type { NextConfig } from 'next';
const config: NextConfig = {
  distDir: process.env.BIOS_NEXT_DIST_DIR || ".next",
  transpilePackages: ['@bios/backend', '@plc/protocol', '@plc/trust'],
  devIndicators: false,
  async rewrites() {
    return [{ source: '/api/bios/:path*', destination: `${process.env.BIOS_BACKEND_URL || 'http://127.0.0.1:3001'}/api/:path*` }];
  },
};
export default config;

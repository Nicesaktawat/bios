import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const browser = process.env.BIOS_BROWSER_CHANNEL;
const url = 'http://127.0.0.1:3310';
const api = 'http://127.0.0.1:3311';
const temp = mkdtempSync(join(tmpdir(), 'bios-e2e-'));

export default defineConfig({
  testDir: './frontend/tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 90000,
  use: { baseURL: url, channel: browser, trace: 'retain-on-failure' },
  webServer: [
    { command: 'bun run chain:local', wait: { stdout: /Local chain ready/ }, timeout: 60000, gracefulShutdown: { signal: 'SIGINT', timeout: 3000 } },
    {
      command: 'cd backend && npx next dev --hostname 127.0.0.1 --port 3311',
      url: api + '/api/health',
      env: { BIOS_DEMO_MODE: 'true', BIOS_DEMO_DB: join(temp, 'coordination.sqlite'), BIOS_NEXT_DIST_DIR: '.next-e2e', BIOS_PUBLIC_ORIGIN: url },
      timeout: 60000,
    },
    {
      command: 'cd frontend && npx next dev --hostname 127.0.0.1 --port 3310',
      url,
      env: { BIOS_BACKEND_URL: api, BIOS_NEXT_DIST_DIR: '.next-e2e', NEXT_PUBLIC_BIOS_CHAIN_ID: '31337', NEXT_PUBLIC_BIOS_RPC_URL: 'http://127.0.0.1:8545', NEXT_PUBLIC_CONVEX_URL: '', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: '' },
      timeout: 60000,
    },
  ],
});

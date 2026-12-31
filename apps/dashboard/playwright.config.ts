import { defineConfig } from '@playwright/test';

/**
 * Drives the production build the way it is served: by the gateway, on one
 * origin, against a real Postgres and Redis. Needs `npm run build` first.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 20_000,
  forbidOnly: process.env.CI !== undefined,
  use: { baseURL: 'http://localhost:3199', trace: 'retain-on-failure' },
  webServer: {
    command: 'node ../gateway/dist/server.js',
    url: 'http://localhost:3199/ready',
    env: {
      PORT: '3199', STATIC_ROOT: 'dist', ENABLED_PROVIDERS: 'mock,mock-standby',
      PII_REDACTION: 'true', DEMO_ACCOUNT: 'true', JOBS_ENABLED: 'false', LOG_LEVEL: 'warn',
      // The mock provider and local databases only; never a production process.
      NODE_ENV: 'test',
    },
  },
});

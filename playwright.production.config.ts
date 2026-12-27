import { defineConfig } from '@playwright/test';
import development from './playwright.config';

// Only serve the supplied dist/. Never rebuild it or reuse a possibly stale server.
const baseURL = 'http://localhost:4174/pp-virtual-board/';
export default defineConfig({
  ...development,
  testIgnore: [],
  testMatch: '**/production.spec.ts',
  outputDir: 'test-results/production',
  use: { ...development.use, baseURL },
  webServer: { command: 'npm run preview', url: baseURL, reuseExistingServer: false, timeout: 120_000 },
});

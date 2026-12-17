import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.mjs',
  timeout: 20000,
  use: {
    baseURL: 'http://localhost:1435',
    viewport: { width: 1320, height: 840 },
    launchOptions: { executablePath: process.env.ALPTY_BROWSER },
  },
  webServer: { command: 'npm run dev', url: 'http://localhost:1435', reuseExistingServer: true },
})

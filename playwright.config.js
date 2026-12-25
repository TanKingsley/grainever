const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './apps/desktop/e2e',
  timeout: 30000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:1420',
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 900 },
  },
  webServer: {
    command: 'pnpm --filter @grainever/desktop dev --host 127.0.0.1 --port 1420',
    url: 'http://localhost:1420',
    reuseExistingServer: true,
    timeout: 120000,
  },
});

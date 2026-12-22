import { defineConfig } from '@playwright/test';

/**
 * e2e del panel: levanta `npm run panel:demo` (datos simulados, sin WhatsApp) y lo recorre con Chromium.
 *   npm run e2e
 * En Windows, la primera vez: npx playwright install chromium
 */
const PORT = Number(process.env.E2E_PORT ?? 3456);

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'off', locale: 'es-CL' },
  webServer: {
    command: `npx tsx src/scripts/panel-demo.ts --puerto ${PORT}`,
    url: `http://127.0.0.1:${PORT}/salud`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { PANEL_HOST: '127.0.0.1', LOG_LEVEL: 'silent' },
  },
});

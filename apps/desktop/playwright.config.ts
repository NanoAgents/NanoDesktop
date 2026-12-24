import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * Browser E2E against the deterministic UI Lab host (`?lab=demo`): no Tauri,
 * no native harness, no model turns. `lab-built` and `prod-csp` use the
 * production build under the app's real Content-Security-Policy. `lab` keeps the
 * Vite dev server for the specs that reach into source modules: there every
 * page load fetches hundreds of modules, so it is much slower.
 *
 * Local runs use the installed Microsoft Edge so nothing is downloaded; CI
 * installs Playwright's bundled Chromium. `PIUI_E2E_CHANNEL` overrides the
 * channel (`chromium` selects the bundled browser).
 */
const ci = Boolean(process.env.CI);
const labPort = Number(process.env.PIUI_E2E_LAB_PORT ?? 5391);
const prodPort = Number(process.env.PIUI_E2E_PROD_PORT ?? 5392);
const channelSetting = process.env.PIUI_E2E_CHANNEL ?? (ci ? 'chromium' : 'msedge');
const channel = channelSetting === 'chromium' ? undefined : channelSetting;

/** Specs that import or intercept `/src/...` modules, or frame a plugin panel from the dev server. */
const devSpecs = readdirSync(join(import.meta.dirname, 'e2e'))
  .filter((name) => name.endsWith('.spec.ts') && !name.endsWith('csp.spec.ts'))
  .filter((name) => /['"`*]\/src\/|piui-plugin/.test(readFileSync(join(import.meta.dirname, 'e2e', name), 'utf8')));

/** One case of screens.spec.ts frames a plugin panel; the rest of that spec does not. */
const pluginPanelScreen = /chat-plugin-renderer/;

/** Start only the servers of the projects this invocation runs. */
const requestedProjects = process.argv.flatMap((argument, index, all) =>
  argument === '--project' ? [all[index + 1] ?? ''] : argument.startsWith('--project=') ? [argument.slice('--project='.length)] : [],
);
const runs = (project: string): boolean => requestedProjects.length === 0 || requestedProjects.includes(project);

const browser = { ...devices['Desktop Chrome'], channel, viewport: { width: 1280, height: 860 } };

export default defineConfig({
  testDir: './e2e',
  // Warms the dev server's lazy views; skipped when only prod-csp runs.
  globalSetup: runs('lab') || runs('lab-panel') ? './e2e/global-setup.ts' : undefined,
  outputDir: './test-results/playwright',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: Number(process.env.PIUI_E2E_WORKERS ?? (ci ? 2 : 4)),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: ci
    ? [['list'], ['github'], ['html', { outputFolder: 'playwright-report', open: 'never' }]]
    : [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    timezoneId: 'UTC',
  },
  projects: [
    {
      name: 'lab',
      testMatch: devSpecs.map((name) => `**/${name}`),
      use: { ...browser, baseURL: `http://127.0.0.1:${labPort}` },
    },
    {
      name: 'lab-panel',
      testMatch: /screens\.spec\.ts/,
      grep: pluginPanelScreen,
      use: { ...browser, baseURL: `http://127.0.0.1:${labPort}` },
    },
    {
      name: 'lab-built',
      testIgnore: [/csp\.spec\.ts/, ...devSpecs.map((name) => `**/${name}`)],
      grepInvert: pluginPanelScreen,
      use: { ...browser, baseURL: `http://127.0.0.1:${prodPort}` },
    },
    {
      name: 'prod-csp',
      testMatch: /csp\.spec\.ts/,
      use: { ...browser, baseURL: `http://127.0.0.1:${prodPort}` },
    },
  ],
  webServer: [
    ...(runs('lab') || runs('lab-panel')
      ? [{
          command: `pnpm exec vite --host 127.0.0.1 --port ${labPort} --strictPort`,
          url: `http://127.0.0.1:${labPort}/`,
          reuseExistingServer: !ci,
          timeout: 120_000,
          stdout: 'ignore' as const,
          stderr: 'pipe' as const,
        }]
      : []),
    ...(runs('prod-csp') || runs('lab-built')
      ? [{
          // Serves dist/ with the CSP from tauri.conf.json; builds it first unless
          // PIUI_E2E_PREBUILT says `pnpm build` has just run.
          command: `node e2e/serve-dist.mjs --port ${prodPort}${process.env.PIUI_E2E_PREBUILT ? ' --no-build' : ''}`,
          url: `http://127.0.0.1:${prodPort}/`,
          reuseExistingServer: false,
          timeout: 300_000,
          stdout: 'pipe' as const,
          stderr: 'pipe' as const,
        }]
      : []),
  ],
});

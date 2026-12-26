import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, '../../..');

const inheritedEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) {
    inheritedEnv[key] = value;
  }
}

export default defineConfig({
  testDir: '.',
  outputDir: '/tmp/scswiki-playwright-test-results',
  reporter: 'list',
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: 'http://127.0.0.1:4179',
    trace: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'pnpm exec vitepress dev docs --host 127.0.0.1 --port 4179',
    cwd: repoRoot,
    url: 'http://127.0.0.1:4179',
    env: {
      ...inheritedEnv,
      VITE_SCS_API_MOCK: '1',
      VITE_SCS_ASSISTANT_API_BASE: '/__scs',
    },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});

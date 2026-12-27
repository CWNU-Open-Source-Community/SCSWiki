import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  test: {
    // Suites start databases and wait for real deadlines, which are asserted inside the tests.
    testTimeout: 20_000,
    include: [
      'scripts/tests/**/*.test.ts',
      'packages/shared/test/**/*.test.ts',
      'packages/cli/test/**/*.test.ts',
      'assistant-api/tests/{unit,db,api}/**/*.test.ts',
      'docs/.vitepress/tests/**/*.test.ts',
    ],
    exclude: ['docs/.vitepress/tests/e2e/**'],
  },
});

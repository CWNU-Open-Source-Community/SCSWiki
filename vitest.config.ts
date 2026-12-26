import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  test: {
    include: [
      'scripts/tests/**/*.test.ts',
      'packages/shared/test/**/*.test.ts',
      'assistant-api/tests/{unit,db,api}/**/*.test.ts',
      'docs/.vitepress/tests/**/*.test.ts',
    ],
    exclude: ['docs/.vitepress/tests/e2e/**'],
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['assistant-api/tests/pg/**/*.test.ts'],
  },
});

import { defineConfig } from 'vitest/config';

// The packed CLI against the real API and PostgreSQL. Needs a server and is not part of `pnpm check`.
export default defineConfig({
  test: {
    // One scenario packs the CLI, starts processes and uploads files of up to 90 MiB.
    testTimeout: 180_000,
    hookTimeout: 180_000,
    include: ['assistant-api/tests/cli/**/*.test.ts'],
    globalSetup: ['assistant-api/tests/pg/require-server.ts'],
  },
});

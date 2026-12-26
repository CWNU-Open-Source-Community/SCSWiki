import { defineConfig } from 'vitest/config';

// Lock races, plus every database-backed suite once more on a real server instead of PGlite.
export default defineConfig({
  test: {
    testTimeout: 20_000,
    include: ['assistant-api/tests/{pg,db,api}/**/*.test.ts'],
    globalSetup: ['assistant-api/tests/pg/require-server.ts'],
  },
});

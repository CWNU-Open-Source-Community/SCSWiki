import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './assistant-api/src/db/schema/index.ts',
  out: './assistant-api/drizzle',
  dialect: 'postgresql',
  breakpoints: true,
});

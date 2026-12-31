import { defineConfig } from 'vitest/config';

// Tests that need a real, migrated PostgreSQL database (DATABASE_URL).
export default defineConfig({
  root: __dirname,
  test: { include: ['test/**/*.dbtest.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
});

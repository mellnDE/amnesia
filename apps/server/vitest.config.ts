import { defineConfig } from 'vitest/config';

/**
 * Same limits as the root config when the server tests are run from this folder (`cd apps/server && npx vitest run …`).
 * Without it Vitest used its defaults (5 s per test): slow tests timed out and ran on in the background, where they
 * disturbed later tests of the same file (R3-F01).
 */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    setupFiles: ['../../vitest.setup.ts'],
  },
});

import { defineConfig } from 'vitest/config';

// Unit tests for the pure logic. Kept apart from vite.config.ts so the PWA and
// Tailwind plugins don't load for tests.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    unstubGlobals: true,
  },
});

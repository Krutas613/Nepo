import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'sim',
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Property and multi-year tests take up to ~4 s idle; the 5 s default fails on a loaded machine.
    testTimeout: 30_000,
  },
});

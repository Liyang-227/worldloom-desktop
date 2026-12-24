import { defineConfig } from '@playwright/test'

/**
 * Electron E2E suite: real production build (out/), isolated userData per test,
 * one worker at a time so window focus and local mock servers never race.
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 75_000,
  expect: { timeout: 12_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    trace: 'retain-on-failure'
  }
})

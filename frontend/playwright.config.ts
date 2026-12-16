import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests (E16-S07, 08-frontend §13) against a running stack: the production compose stack (proxy on
 * http://localhost:8080, the default) or `./run-dev.sh` + `npm run dev` (E2E_BASE_URL=http://localhost:5173).
 * They log in as the bootstrap admin (E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD) to prepare their own data. On a stack
 * with a two-factor key, the admin's TOTP secret too (E2E_ADMIN_TOTP_SECRET: the contract harness's .env has it as
 * HARNESS_ADMIN_TOTP_SECRET).
 * E2E_CHROMIUM points at an installed Chromium instead of Playwright's own (`npx playwright install chromium`).
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",                 // not *.test.ts: those are Vitest's
  globalSetup: "./e2e/global-setup.ts",     // #1813: the bootstrap admin's own account set up first, once
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    // #844: on CI only screenshots, uploaded when something fails; traces (and HAR) carry the session's cookies
    trace: process.env.CI ? "off" : "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});

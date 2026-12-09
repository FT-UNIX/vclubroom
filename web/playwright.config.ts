import { defineConfig, devices } from "@playwright/test";

/**
 * The Next.js app's end-to-end tests (E43-S03), against a running stack whose proxy sends pages to it: the production
 * compose stack with COMPOSE_PROFILES=next and NEXT_PAGES=1 (.env.example). E2E_BASE_URL is its proxy (default
 * http://localhost:8080). They log in as the bootstrap admin (E2E_ADMIN_USERNAME / E2E_ADMIN_PASSWORD) to prepare
 * their own data. E2E_CHROMIUM points at an installed Chromium instead of Playwright's own.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",                 // not *.test.ts: those are Vitest's
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,                               // the suites share the admin, its codes and nginx's 5 logins a minute
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:8080",
    trace: "retain-on-failure",
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});

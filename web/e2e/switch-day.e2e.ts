import { expect, test } from "@playwright/test";

/**
 * PW-3 (#1611, SWW-2): a carried-over login past the 1.5.0 cut (the proxy lets its cookie through) lands on Log in with
 * why, not as an anonymous visitor. It needs a stack with CLUBROOM_CUTOVER_AT in the past and a session the old
 * backend made before it: E2E_ENDED_SESSION_COOKIE is that session's cookie, as "NAME=value". Without it, skipped.
 */
const ended = process.env.E2E_ENDED_SESSION_COOKIE;

test.describe("switch day (#1611)", () => {
  test.skip(!ended, "needs E2E_ENDED_SESSION_COOKIE from a stack past its cut-over");

  for (const page of ["/", "/clubs/new"]) {
    test(`an ended carried-over login opening ${page} goes to Log in, saying Clubroom was updated`, async ({ browser, baseURL }) => {
      const [name, ...rest] = ended!.split("=");
      const context = await browser.newContext();
      await context.addCookies([{ name: name!, value: rest.join("="), url: baseURL! }]);
      const tab = await context.newPage();
      await tab.goto(page);
      await expect(tab).toHaveURL(/\/login\?ended=update/);
      await expect(tab.getByText("We've updated Clubroom. Log in again to carry on.")).toBeVisible();
      await context.close();
    });
  }
});

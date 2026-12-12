import { execFileSync } from "node:child_process";
import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * E43 #834: the pages the shell's counts are shared with hydrate without a mismatch, whatever the timing. The counts
 * are asked on the server with a 300 ms limit and left out when slower; the browser then fetches them as soon as the
 * shell hydrates, often before the page does. Here the API is made slow on purpose: the Java backend is paused while
 * the server renders, and goes on 0.8 s later, past the counts' limit, before the page's own 2 s. The browser's
 * fetches are quick again by then. No page may log React's #418.
 *
 * E2E_BACKEND_CONTAINER names the stack's Java container; without it these tests are skipped. They always leave it running.
 */
test.describe.configure({ mode: "serial" });

const BACKEND = process.env.E2E_BACKEND_CONTAINER;
const suffix = Date.now().toString(36);
const PASSWORD = "Hydrate-e2e-1";
let member: APIRequestContext;

test.beforeAll(async ({ baseURL }) => {
  test.skip(!BACKEND, "E2E_BACKEND_CONTAINER isn't set");
  const admin = await adminSession(baseURL!);
  const id = (await admin.send("POST", "/api/admin/users", { username: `hydrate${suffix}`, displayName: "Hy Drate", temporaryPassword: PASSWORD })).id;
  member = (await sessionAs(baseURL!, `hydrate${suffix}`, PASSWORD)).api;
  // Something for every count to show: a friend request waiting (People), and its notification (the bell)
  await admin.send("POST", "/api/me/friend-requests", { userId: id });
  await expect.poll(async () => (await (await member.get("/api/notifications/unread-count")).json()).count).toBeGreaterThan(0);
});

test.afterAll(async () => {
  await member?.dispose();
});

for (const path of ["/notifications", "/people", "/messages"]) {
  test(`${path} hydrates without a mismatch when the shell's counts miss their limit`, async ({ browser, baseURL }) => {
    test.setTimeout(90_000);
    for (let round = 0; round < 3; round++) {                             // the race was timing's: more than one try
      const page = await (await browser.newContext({ storageState: await member.storageState() })).newPage();
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(error.message));
      page.on("console", (message) => { if (message.type() === "error" && /#418|#423|#425|hydrat/i.test(message.text())) problems.push(message.text()); });
      try {
        execFileSync("docker", ["pause", BACKEND!]);
        const going = page.goto(path, { waitUntil: "networkidle" });
        await new Promise((ok) => setTimeout(ok, 800));
        execFileSync("docker", ["unpause", BACKEND!]);
        expect((await going)?.status(), path).toBe(200);
      } finally {
        try { execFileSync("docker", ["unpause", BACKEND!]); } catch { /* not paused */ }
      }
      await page.waitForTimeout(1_000);                                    // late boundaries hydrate too
      expect(problems, `${path}, round ${round + 1}`).toEqual([]);
      // and right after, the live counts: hydrating as the server did never hides them for long
      await expect(page.getByRole("button", { name: /^Notifications, \d+ unread/ }).first(), path).toBeVisible();
      await page.context().close();
    }
    const visitor = await request.newContext({ baseURL });                 // and Java is answering again
    await expect.poll(async () => (await visitor.get("/api/auth/csrf")).ok()).toBe(true);
    await visitor.dispose();
  });
}

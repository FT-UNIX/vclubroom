import { execFileSync } from "node:child_process";
import { type APIRequestContext, type Browser, expect, request, test } from "@playwright/test";
import { allowDuring, containerLog } from "./log-gate";
import { adminSession, sessionAs } from "./session";

/**
 * E43-S20 (#828): pages still come when the API doesn't. Server code gives up on an API call after 2 s (3 s for public
 * data), so a hung API (a long GC pause, a stuck pool) can't hold a page: before, every page sent nothing until nginx
 * gave up, and the whole site froze. Here the Java backend is paused (requests hang), then stopped (refused). Every
 * page must still send its HTML in time and show its own loading or retry state, and all comes back with the API.
 *
 * E2E_BACKEND_CONTAINER names the stack's Java container (e43s03-stack-backend-1); without it these tests are skipped.
 * They always leave it running. The server's timeout and error lines are allowed during these tests only (log-gate.ts).
 */
test.describe.configure({ mode: "serial" });

const BACKEND = process.env.E2E_BACKEND_CONTAINER;
const FRONTEND = process.env.E2E_FRONTEND_CONTAINER;
const EXPECTED_LINES = /^API (timeout|error): /;
const suffix = Date.now().toString(36);
const PASSWORD = "Apidown-e2e-1";
const club = { slug: "", name: `E2E Api Down ${suffix}` };
let member: APIRequestContext;

/** Member pages across the areas, a club's, and public ones (served by the Rust services: they don't wait on Java). */
const PAGES = () => ["/", "/calendar", "/community", "/messages", "/people", "/notifications", "/settings/profile", "/support",
  `/c/${club.slug}`, "/clubs", "/rules"];

/**
 * How soon each page's HTML must come with the API down: the server's 2 s limit on the API, then the render. Before the
 * limit, pages took 60 to 90 s. The render's share is up to 1 s on a quiet machine, but over 2 s under load (load 25 on
 * the harness), so the bar has room for that. It still fails a page left waiting on nginx, as before the limit. That each
 * call waits once, and the calls together, shows in the server's log: one "after 2000 ms" line a call.
 */
const PAGE_LIMIT_MS = 6_000;

const docker = (...args: string[]) => execFileSync("docker", args, { stdio: "ignore" });

/** Until Java answers again, as a visitor would ask it. */
async function untilJavaAnswers(baseURL: string) {
  const visitor = await request.newContext({ baseURL });
  await expect.poll(async () => (await visitor.get("/api/auth/csrf").catch(() => undefined))?.ok() ?? false,
    { timeout: 180_000, intervals: [2_000] }).toBe(true);
  await visitor.dispose();
}

/** Each page sends its HTML within `limit` ms, and shows something in its main area: never a blank page. */
async function pagesStillCome(browser: Browser, limit: number) {
  const context = await browser.newContext({ storageState: await member.storageState() });
  for (const path of PAGES()) {
    const page = await context.newPage();
    const started = Date.now();
    const response = await page.goto(path, { waitUntil: "domcontentloaded", timeout: limit + 10_000 });
    const took = Date.now() - started;
    console.log(`${path}: ${response?.status()} in ${took} ms`);
    expect(response?.status(), path).toBeLessThan(500);
    expect(took, `${path}: its HTML in ${took} ms`).toBeLessThan(limit);
    await expect(page.locator("main"), path).toBeVisible();
    await page.close();
  }
  await context.close();
}

test.beforeAll(async ({ baseURL }) => {
  test.skip(!BACKEND, "E2E_BACKEND_CONTAINER isn't set");
  const admin = await adminSession(baseURL!);
  await admin.send("POST", "/api/admin/users", { username: `apidown${suffix}`, displayName: "Api Down", temporaryPassword: PASSWORD });
  member = (await sessionAs(baseURL!, `apidown${suffix}`, PASSWORD)).api;     // logged in while Java answers
  const visitor = await request.newContext({ baseURL });
  const [category] = await (await visitor.get("/api/public/categories")).json();
  await visitor.dispose();
  const { id } = await admin.send("POST", "/api/clubs", { name: club.name, category });
  club.slug = (await admin.send("POST", `/api/admin/clubs/${id}/approve`, {})).slug;
});

test.afterAll(async () => {
  await member?.dispose();
});

test("a hung API holds no page: each comes in time, and all is back once the API answers", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);                                                   // its own budget: it can't eat the run's
  const from = new Date();
  try {
    docker("pause", BACKEND!);
    await pagesStillCome(browser, PAGE_LIMIT_MS);
  } finally {
    try { docker("unpause", BACKEND!); } catch { /* wasn't paused */ }
    allowDuring(EXPECTED_LINES, from, new Date(Date.now() + 2_000));         // also when a page failed; a line comes just after
    await untilJavaAnswers(baseURL!);              // even when a page was late: the next suites never meet a Java still waking
  }
  if (FRONTEND) {
    await new Promise((ok) => setTimeout(ok, 2_000));
    // The server gave up and said so, once per call, without a stack
    const log = containerLog(FRONTEND, from);
    expect(log).toMatch(/API timeout: GET \/api\/me after 2000 ms/);
    expect(log).not.toMatch(/^\s+at /m);
  }

  const page = await (await browser.newContext({ storageState: await member.storageState() })).newPage();
  await page.goto("/settings/profile", { waitUntil: "networkidle" });
  await expect(page.getByLabel("About you")).toBeVisible();                 // the page's own data, from the API again
  await page.context().close();
});

test("a stopped API: each page still comes in time, and all is back once it starts", async ({ browser, baseURL }) => {
  test.setTimeout(300_000);                                                   // Java takes its time to start again
  const from = new Date();
  try {
    docker("stop", BACKEND!);
    // Not refused at once: nginx connects to the stopped container's address, which doesn't answer, and waits its
    // connect timeout (60 s by default for Java, flagged from #828). So it's the hung case again, held to the same 2 s by the app
    await pagesStillCome(browser, PAGE_LIMIT_MS);
  } finally {
    docker("start", BACKEND!);
    allowDuring(EXPECTED_LINES, from, new Date(Date.now() + 2_000));
    await untilJavaAnswers(baseURL!);              // even when a page was late: the next suites never meet a Java still starting
  }

  const page = await (await browser.newContext({ storageState: await member.storageState() })).newPage();
  await page.goto("/settings/profile", { waitUntil: "networkidle" });
  await expect(page.getByLabel("About you")).toBeVisible();                 // the session outlived the restart (Redis)
  await page.context().close();
});

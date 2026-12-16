import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { ADMIN, PASSWORD, sessionAs, waitForSpaces } from "./session";

/**
 * #1778: the first screens a person meets, checked by axe (WCAG 2.2 A and AA rules), and a keyboard journey through
 * the focus rules (FV-6, A2-22, A2-25, A2-26/27). The data is made through the API first, with a unique suffix, as
 * join-and-post does, so the test can run again on the same database. CI is the gate.
 */

const suffix = Date.now().toString(36);
const owner = { username: `e2e-a11y-owner-${suffix}`, name: `A11y Owner ${suffix}` };
const student = { username: `e2e-a11y-student-${suffix}`, name: `A11y Student ${suffix}` };
let base = "";
let clubSlug = "";
let chatPath = "";

/**
 * Serious and critical violations fail the test. One already on main that this branch doesn't fix goes here with its
 * issue, page by page, so the test passes on today's main and fails on anything new.
 */
const KNOWN: { page: string; rule: string; issue: string }[] = [];

test.beforeAll(async ({ baseURL }) => {
  base = baseURL!;
  const admin = await sessionAs(base, ADMIN.username, ADMIN.password);
  for (const person of [owner, student]) {
    await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
  }
  const founder = await sessionAs(base, owner.username, PASSWORD);
  const club = await founder.send("POST", "/api/clubs", { name: `A11y Club ${suffix}`, category: "Tech" });
  clubSlug = club.slug;
  await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {});
  await waitForSpaces(founder.api, club.id);
  await founder.send("PATCH", `/api/clubs/${club.id}`, { joinPolicy: "OPEN" });
  // a chat with a message and a reply that quotes it, for the quote's jump
  const spaces = (await (await founder.api.get(`/api/clubs/${club.id}/spaces`)).json()) as
    { slug: string; channels?: { id: string; slug: string; type: string }[] }[];
  const space = spaces.find((s) => s.channels?.some((c) => c.type === "CHAT"))!;
  const chat = space.channels!.find((c) => c.type === "CHAT")!;
  chatPath = `/c/${clubSlug}/s/${space.slug}/${chat.slug}`;
  const first = await founder.send("POST", `/api/channels/${chat.id}/messages`, { body: `The plan for Friday ${suffix}`, clientNonce: crypto.randomUUID() });
  await founder.send("POST", `/api/channels/${chat.id}/messages`, { body: "Who's in?", clientNonce: crypto.randomUUID(), replyToId: first.id });
});

/** Logs the browser in as someone through the API's session cookies (two-factor included, for the admin). */
async function signIn(context: BrowserContext, username: string, password: string) {
  const session = await sessionAs(base, username, password);
  await context.addCookies((await session.api.storageState()).cookies);
}

async function expectNoSeriousViolations(page: Page, name: string) {
  await expect(page.locator("main")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const serious = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .filter((v) => !KNOWN.some((k) => k.page === name && k.rule === v.id));
  const report = serious.map((v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 5).map((n) => n.target.join(" ")).join("\n  ")}`);
  expect(report, `${name}: serious or critical axe violations`).toEqual([]);
}

test("the first screens have no serious accessibility violations (axe)", async ({ page, context }) => {
  await signIn(context, student.username, PASSWORD);
  for (const [name, path] of [["Home", "/"], ["a club", `/c/${clubSlug}`], ["a channel", chatPath], ["Messages", "/messages"],
    ["Settings", "/settings/profile"]] as const) {
    await page.goto(path);
    await expectNoSeriousViolations(page, name);
  }
});

test("the admin console has no serious accessibility violations (axe)", async ({ page, context }) => {
  await signIn(context, ADMIN.username, ADMIN.password);
  await page.goto("/admin");
  await expectNoSeriousViolations(page, "Admin");
});

/** Tab until `target` has focus (a keyboard user's way there), within a bound. */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>) {
  for (let i = 0; i < 80 && !(await target.evaluate((el) => el === document.activeElement).catch(() => false)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("a keyboard journey keeps focus where the person is (#1778)", async ({ page, context }) => {
  await signIn(context, student.username, PASSWORD);

  // A2-25: Join becomes "Member", and focus follows it
  await page.goto(`/c/${clubSlug}`);
  const join = page.getByRole("button", { name: "Join club" });
  await tabTo(page, join);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /Member/ })).toBeFocused();

  // FV-6: a message's menu opened with Enter starts on its first item; Escape goes back to the button
  await page.goto(chatPath);
  const message = page.locator("li[id^='message-']").filter({ hasText: "Who's in?" });
  await message.hover();
  const more = message.getByRole("button", { name: "More actions" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  // A2-22: the quote takes focus to the message it answers
  const quote = message.getByRole("button", { name: /The plan for Friday/ });
  await quote.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("li[id^='message-']").filter({ hasText: `The plan for Friday ${suffix}` }).first()).toBeFocused();

  // A2-26/27: two-factor setup's step takes focus, and Cancel goes back to Turn on
  await page.goto("/settings/security");
  await page.getByLabel("Your password, to confirm it's you").fill(PASSWORD);
  const turnOn = page.getByRole("button", { name: "Turn on two-factor login" });
  await turnOn.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Scan this QR code with your authenticator app.")).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Turn on two-factor login" })).toBeFocused();
});

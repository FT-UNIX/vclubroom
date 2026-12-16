import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { ADMIN, makePerson, PASSWORD, type Session, sessionAs, waitForSpaces } from "./session";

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
// one login per person for the whole file: the proxy lets an address log in only 5 times a minute
let adminSession: Session;
let studentSession: Session;

/**
 * Serious and critical violations fail the test. One already on main that this branch doesn't fix goes here with its
 * issue, page by page, so the test passes on today's main and fails on anything new.
 */
const KNOWN: { page: string; rule: string; issue: string }[] = [
  // #1816: the account menu trigger's name ("Account menu, Online") leaves out the initials it shows, on every page
  ...["Home", "a club", "a channel", "Messages", "Settings"].map((page) => ({ page, rule: "label-content-name-mismatch", issue: "#1816" })),
  // #1817: Home's "start a club" link is told apart by colour only
  { page: "Home", rule: "link-in-text-block", issue: "#1817" },
];

test.beforeAll(async ({ baseURL }) => {
  base = baseURL!;
  const admin = await sessionAs(base, ADMIN.username, ADMIN.password);
  adminSession = admin;
  const founder = await makePerson(admin, base, owner);
  studentSession = await makePerson(admin, base, student);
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

/** Signs the browser in with a session made in beforeAll (its cookies), so no test logs in again. */
async function signIn(context: BrowserContext, session: Session) {
  await context.addCookies(await session.cookies());
}

/** The serious and critical axe violations on the page, less the KNOWN ones, as lines for the report. */
async function seriousViolations(page: Page, name: string): Promise<string[]> {
  await expect(page.locator("main")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const serious = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .filter((v) => !KNOWN.some((k) => k.page === name && k.rule === v.id));
  return serious.map((v) => `${name}: ${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 5).map((n) => `${n.target.join(" ")}  ${n.html.slice(0, 160)}`).join("\n  ")}`);
}

test("the first screens have no serious accessibility violations (axe)", async ({ page, context }) => {
  await signIn(context, studentSession);
  // every page is scanned before the test says what it found, so one page's findings never hide another's
  const report: string[] = [];
  for (const [name, path] of [["Home", "/"], ["a club", `/c/${clubSlug}`], ["a channel", chatPath], ["Messages", "/messages"],
    ["Settings", "/settings/profile"]] as const) {
    await page.goto(path);
    report.push(...await seriousViolations(page, name));
  }
  expect(report, "serious or critical axe violations").toEqual([]);
});

test("the admin console has no serious accessibility violations (axe)", async ({ page, context }) => {
  await signIn(context, adminSession);
  await page.goto("/admin");
  expect(await seriousViolations(page, "Admin"), "serious or critical axe violations").toEqual([]);
});

/** Tab until `target` has focus (a keyboard user's way there), within a bound. */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>) {
  for (let i = 0; i < 80 && !(await target.evaluate((el) => el === document.activeElement).catch(() => false)); i++) {
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("a keyboard journey keeps focus where the person is (#1778)", async ({ page, context }) => {
  await signIn(context, studentSession);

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

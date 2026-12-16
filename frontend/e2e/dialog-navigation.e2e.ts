import { type BrowserContext, expect, test } from "@playwright/test";
import { ADMIN, makePerson, type Session, sessionAs, waitForSpaces } from "./session";

/**
 * #1867 (and #1856's LV-1, LV-2): a dialog that ends by navigating lands on the new page. The Back layer used to take
 * the dialog's history entry with history.back() while the router was still loading the new page's code, which popped
 * the navigation away: Go to Ownership stayed on the club, and leaving from a channel stayed in the channel.
 */
const suffix = Date.now().toString(36);
let founder: Session;
let student: Session;
let slug = "";
let chatPath = "";

test.beforeAll(async ({ baseURL }) => {
  const admin = await sessionAs(baseURL!, ADMIN.username, ADMIN.password);
  founder = await makePerson(admin, baseURL!, { username: `e2e-nav-owner-${suffix}`, name: `Nav Owner ${suffix}` });
  student = await makePerson(admin, baseURL!, { username: `e2e-nav-student-${suffix}`, name: `Nav Student ${suffix}` });
  const club = await founder.send("POST", "/api/clubs", { name: `Nav Club ${suffix}`, category: "Tech" });
  slug = club.slug;
  await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {});
  await waitForSpaces(founder.api, club.id);
  await founder.send("PATCH", `/api/clubs/${club.id}`, { joinPolicy: "OPEN" });
  await student.send("POST", `/api/clubs/${club.id}/join`, {});
  const spaces = (await (await founder.api.get(`/api/clubs/${club.id}/spaces`)).json()) as
    { slug: string; channels?: { slug: string; type: string }[] }[];
  const space = spaces.find((s) => s.channels?.some((c) => c.type === "CHAT"))!;
  chatPath = `/c/${slug}/s/${space.slug}/${space.channels!.find((c) => c.type === "CHAT")!.slug}`;
});

async function signIn(context: BrowserContext, session: Session) {
  await context.addCookies(await session.cookies());
}

test("the only owner's Go to Ownership lands on Settings › Ownership (#1856, #1867)", async ({ page, context }) => {
  await signIn(context, founder);
  await page.goto(`/c/${slug}`);
  await page.getByRole("button", { name: /Member|Owner/ }).first().click();
  await page.getByRole("menuitem", { name: /Leave club/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `You're the only owner of Nav Club ${suffix}` })).toBeVisible();
  await dialog.getByRole("button", { name: "Go to Ownership" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${slug}/settings/ownership$`));
  await page.waitForTimeout(1_000);                                                  // nothing pops it back
  await expect(page).toHaveURL(new RegExp(`/c/${slug}/settings/ownership$`));
});

test("a member leaving from a channel lands on the club's home (LV-2, #1867)", async ({ page, context }) => {
  await signIn(context, student);
  await page.goto(chatPath);
  await page.getByRole("button", { name: /Member/ }).first().click();
  await page.getByRole("menuitem", { name: /Leave club/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Leave club" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${slug}$`));
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(new RegExp(`/c/${slug}$`));
  await page.getByRole("button", { name: "Undo" }).click();                          // nothing actually leaves
});

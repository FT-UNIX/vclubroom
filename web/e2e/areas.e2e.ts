import { type APIRequestContext, type Browser, expect, type Page, request, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * E43-S19 (#827): one thing done in each area that the other suites only open, on the Next.js app, the way a
 * member does it: answer an event, see it on the calendar, join by an invite link, post in the community, save
 * settings, ask for help, read notifications, request a club. Also the pages no other suite opens. The bootstrap
 * admin owns the club; one member does the rest, so the suite logs in twice.
 */
test.describe.configure({ mode: "serial" });

const suffix = Date.now().toString(36);
const PASSWORD = "Areas-e2e-1";
const member = { username: `areas${suffix}`, name: "Area Walker", id: "" };
const club = { id: "", slug: "", name: `E2E Areas ${suffix}`, spaceId: "" };
let admin: Awaited<ReturnType<typeof adminSession>>;
let memberApi: APIRequestContext;
let memberSend: Awaited<ReturnType<typeof sessionAs>>["send"];
let eventId = "";
let invitePath = "";

async function signedIn(browser: Browser, api: APIRequestContext): Promise<Page> {
  return (await browser.newContext({ storageState: await api.storageState() })).newPage();
}

/** Console errors and uncaught exceptions on the page (a failed resource load aside). */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  return problems;
}

/** A page opened as a person would: a 200, no error page, nothing in the console. */
async function open(page: Page, path: string, problems: string[]) {
  const response = await page.goto(path, { waitUntil: "networkidle" });       // late hydration errors too
  expect(response?.status(), path).toBe(200);
  await expect(page.locator("main"), path).not.toContainText("Something went wrong");
  expect(problems, path).toEqual([]);
}

test.beforeAll(async ({ baseURL }) => {
  admin = await adminSession(baseURL!);
  member.id = (await admin.send("POST", "/api/admin/users", { username: member.username, displayName: member.name, temporaryPassword: PASSWORD })).id;
  ({ api: memberApi, send: memberSend } = await sessionAs(baseURL!, member.username, PASSWORD));

  const visitor = await request.newContext({ baseURL });
  const [category] = await (await visitor.get("/api/public/categories")).json();
  await visitor.dispose();
  club.id = (await admin.send("POST", "/api/clubs", { name: club.name, category })).id;
  club.slug = (await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {})).slug;
  await expect.poll(async () => ((await (await admin.api.get(`/api/clubs/${club.id}/spaces`)).json()) as unknown[]).length,
    { message: "the new club's spaces" }).toBeGreaterThan(0);
  club.spaceId = (await (await admin.api.get(`/api/clubs/${club.id}/spaces`)).json())[0].id;

  const startsAt = new Date(Date.now() + 3 * 86_400_000);
  startsAt.setUTCHours(17, 0, 0, 0);
  eventId = (await admin.send("POST", `/api/clubs/${club.id}/events`, { spaceId: club.spaceId, title: `Areas evening ${suffix}`,
    location: "Cluster 1", startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 7_200_000).toISOString() })).id;
  const link = await admin.send("POST", `/api/clubs/${club.id}/invite-links`, { expiresInHours: 24, maxUses: 5 });
  invitePath = link.path;                                                     // /invite/{token}
});

test("joining a club by its invite link", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  expect(invitePath).toMatch(/^\/invite\//);
  await open(page, invitePath, problems);
  await page.getByRole("button", { name: `Join ${club.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${club.slug}`));
  await expect(page.getByRole("heading", { name: club.name }).first()).toBeVisible();
  const membership = await (await memberApi.get(`/api/clubs/${club.id}/membership/me`)).json();
  expect(membership.member).toBe(true);
  expect(problems).toEqual([]);
});

test("answering an event, and finding it on the calendar", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  await open(page, `/events/${eventId}`, problems);
  await expect(page.getByRole("heading", { name: `Areas evening ${suffix}` })).toBeVisible();
  const answers = page.getByRole("group", { name: "Your answer" });
  await answers.getByRole("button", { name: /^Going/ }).click();
  await expect(answers.getByRole("button", { name: /^Going/ })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await (await memberApi.get(`/api/events/${eventId}`)).json()).myRsvp).toBe("GOING");

  await open(page, "/calendar", problems);
  await expect(page.getByText(`Areas evening ${suffix}`).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("posting in the community, and opening the post", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  const text = `Hello from the areas walk ${suffix}`;
  const topic = `Areas ${suffix}`;
  await admin.send("POST", "/api/admin/community/topics", { name: topic });   // a post goes in a topic
  await open(page, "/community", problems);
  await page.getByRole("textbox", { name: "Write a post" }).fill(text);
  await page.getByRole("combobox", { name: "Topic" }).click();
  await page.getByRole("option", { name: topic }).click();
  await page.getByRole("button", { name: "Post", exact: true }).click();
  const post = page.getByRole("list", { name: "Community posts" }).getByRole("listitem").filter({ hasText: text });
  await expect(post).toBeVisible();
  await post.getByRole("link", { name: /^Replies:/ }).click();                 // its replies open it, on its own page
  await expect(page).toHaveURL(/\/community\/posts\/[^/]+$/);
  await expect(page.getByRole("main").getByText(text).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("saving a profile setting, and seeing it after a reload", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  const bio = `Walks every area ${suffix}`;
  await open(page, "/settings/profile", problems);
  const form = page.locator("form").filter({ has: page.getByLabel("About you") });   // each section saves on its own
  await form.getByLabel("About you").fill(bio);
  await form.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => JSON.stringify(await (await memberApi.get(`/api/users/by-login/${member.username}/profile`)).json())).toContain(bio);
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByLabel("About you")).toHaveValue(bio);
  expect(problems).toEqual([]);
});

test("asking for help: a new request opens on its own page", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  const title = `Areas question ${suffix}`;
  await open(page, "/support/new", problems);
  await page.getByRole("radio", { name: /^Question/ }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Details").fill("Asked through the form by the e2e test.");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page).toHaveURL(/\/support\/\d+$/);
  await expect(page.getByText(title).first()).toBeVisible();
  expect(problems).toEqual([]);
});

test("a notification, read on the notifications page", async ({ browser }) => {
  await admin.send("POST", "/api/me/friend-requests", { userId: member.id });
  await expect.poll(async () => (await (await memberApi.get("/api/notifications/unread-count")).json()).count ?? 0).toBeGreaterThan(0);
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  await open(page, "/notifications", problems);
  const list = page.getByRole("main");
  await expect(list.getByText(/friend/i).first()).toBeVisible();
  await list.getByText(/friend/i).first().click();
  await expect.poll(async () => (await (await memberApi.get("/api/notifications/unread-count")).json()).count ?? 0).toBe(0);
  expect(problems).toEqual([]);
});

test("requesting a club from the form", async ({ browser }) => {
  const page = await signedIn(browser, memberApi);
  const problems = watch(page);
  const name = `E2E Requested ${suffix}`;
  await open(page, "/clubs/new", problems);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option").first().click();
  await page.getByRole("button", { name: "Next" }).click();                   // the basics, then the description
  await page.getByLabel("Description").fill("A club the e2e test asks for, through the form, to see the request arrive.");
  await page.getByRole("button", { name: "Next" }).click();                   // then the preview
  await page.getByRole("button", { name: "Submit for review" }).click();
  await expect.poll(async () => JSON.stringify(await (await admin.api.get("/api/admin/clubs?status=PENDING_APPROVAL")).json())).toContain(name);
  expect(problems).toEqual([]);
});

test("the pages no other suite opens answer and render", async ({ browser }) => {
  const posts = await (await memberApi.get("/api/community/posts")).json();
  const postId = (posts.items ?? posts.content ?? posts)[0]?.id;
  const page = await signedIn(browser, admin.api);
  const problems = watch(page);
  for (const path of [`/community/posts/${postId}`, "/community/reports", "/status", "/whats-new", "/rules"]) await open(page, path, problems);

  const visitor = await browser.newPage();
  const quiet = watch(visitor);
  for (const path of ["/forgot-password", "/cant-log-in", "/reset-password?token=not-a-real-token"]) await open(visitor, path, quiet);
});

test.afterAll(async () => {
  await memberApi?.dispose();                                               // not the admin's: later suites share it
  void memberSend;
});

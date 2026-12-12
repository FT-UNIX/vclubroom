import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * The club pages on the Next.js app (E43-S05). The key flow of the single-page app (frontend/e2e/join-and-post.e2e.ts,
 * E16-S07): a student joins an OPEN club, posts in its forum and finds the post on the club's home page. Then every
 * club route as its owner: it answers, renders its frame from the server's data, and runs without an error. The data
 * is made through the API, with a unique suffix, so the suite runs again and again on the same database.
 */
test.describe.configure({ mode: "serial" });

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const owner = { username: `e2e-owner-${suffix}`, name: `E2E Owner ${suffix}` };
const student = { username: `e2e-student-${suffix}`, name: `E2E Student ${suffix}` };
const club = { id: "", slug: "", name: `E2E Club ${suffix}` };
let ownerApi: APIRequestContext;
let studentApi: APIRequestContext;
let channelPath = "";
let forumId = "";
let postId = "";

/** A browser signed in with an API session's cookies: no login form, so nginx's 5 logins a minute aren't spent. */
async function signedIn(browser: Browser, api: APIRequestContext): Promise<Page> {
  const context = await browser.newContext({ storageState: await api.storageState() });
  return context.newPage();
}

/** Errors a page throws or logs (a hydration mismatch is one), but not the browser's line for a 4xx document. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
  return problems;
}

test.beforeAll(async ({ baseURL }) => {
  const admin = await adminSession(baseURL!);
  for (const person of [owner, student]) {
    await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
  }
  const founder = await sessionAs(baseURL!, owner.username, PASSWORD);
  ownerApi = founder.api;
  const requested = await founder.send("POST", "/api/clubs", { name: club.name, category: "Tech" });
  club.id = requested.id;
  club.slug = (await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {})).slug;
  await expect.poll(async () => ((await (await ownerApi.get(`/api/clubs/${club.id}/spaces`)).json()) as unknown[]).length,
    { message: "the club's default space", timeout: 15_000 }).toBeGreaterThan(0);
  await founder.send("PATCH", `/api/clubs/${club.id}`, { joinPolicy: "OPEN" });
  const [space] = await (await ownerApi.get(`/api/clubs/${club.id}/spaces`)).json();
  type Channel = { id: string; type: string; slug: string };
  const chat = space.channels.find((channel: Channel) => channel.type === "CHAT") ?? space.channels[0];
  forumId = (space.channels.find((channel: Channel) => channel.type === "FORUM") ?? space.channels[0]).id;
  channelPath = `/c/${club.slug}/s/${space.slug}/${chat.slug}`;
  studentApi = (await sessionAs(baseURL!, student.username, PASSWORD)).api;
});

test("a student joins an open club, posts, and sees the post on the club page", async ({ browser }) => {
  const text = `Hello from the e2e test ${suffix}`;
  const page = await signedIn(browser, studentApi);
  const problems = watch(page);

  await page.goto(`/c/${club.slug}`);
  await page.getByRole("button", { name: "Join club" }).click();
  await expect(page.getByRole("button", { name: /Member/ })).toBeVisible();

  await page.getByRole("navigation", { name: "Spaces" }).getByRole("link", { name: "Posts" }).click();
  await page.getByRole("textbox", { name: "Write a post" }).fill(text);
  await page.getByRole("button", { name: "Post", exact: true }).click();
  await expect(page.getByText(text)).toBeVisible();

  await page.goto(`/c/${club.slug}`);
  await expect(page.getByRole("region", { name: "Latest posts" }).getByText(text)).toBeVisible();
  expect(problems).toEqual([]);

  const posts = await (await studentApi.get(`/api/channels/${forumId}/posts?limit=1`)).json();
  postId = posts.items?.[0]?.id ?? "";
});

test("the club's frame comes from the server: its name and tabs are in the HTML", async () => {
  const response = await ownerApi.get(`/c/${club.slug}/events`);
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain(`<title>${club.name} · Clubroom</title>`);
  expect(html).toContain(club.name);
  for (const tab of ["Channels", "Events", "Goals", "About"]) expect(html).toContain(`>${tab}<`);
});

test("a page's own first data comes from the server too: the latest posts, the members", async () => {
  const home = await (await ownerApi.get(`/c/${club.slug}`)).text();
  expect(home).toContain(`Hello from the e2e test ${suffix}`);
  const members = await (await ownerApi.get(`/c/${club.slug}/members`)).text();
  expect(members).toContain(student.name);
});

test("every club route answers and renders without an error", async ({ browser }) => {
  const page = await signedIn(browser, ownerApi);
  const problems = watch(page);
  const routes = ["", "/channels", "/about", "/events", "/goals", "/members", "/history", "/settings", "/settings/profile",
    "/settings/requests", "/settings/invites", "/settings/roles", "/settings/groups", "/settings/spaces", "/settings/emoji",
    "/settings/ownership", "/settings/reports"].map((rest) => `/c/${club.slug}${rest}`);
  for (const path of [...routes, channelPath, "/calendar", "/clubs/new"]) {
    const response = await page.goto(path, { waitUntil: "networkidle" });   // late hydration errors too
    expect(response?.status(), path).toBe(200);
    await expect(page.locator("main"), path).not.toContainText("Something went wrong");
    if (path.startsWith("/c/")) await expect(page.getByRole("heading", { name: club.name }).first(), path).toBeVisible();
    expect(problems, path).toEqual([]);
  }
});

test("club settings open their first tab, mark the open one, and move between tabs", async ({ browser }) => {
  const page = await signedIn(browser, ownerApi);
  await page.goto(`/c/${club.slug}/settings`);
  await expect(page).toHaveURL(new RegExp(`/c/${club.slug}/settings/profile$`));
  const tabs = page.getByRole("navigation", { name: "Club settings" });
  await expect(tabs.getByRole("link", { name: "Profile" })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("link", { name: "Roles" }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${club.slug}/settings/roles$`));
  await expect(tabs.getByRole("link", { name: "Roles" })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: "Profile" })).not.toHaveAttribute("aria-current", "page");
});

test("a post's address opens it in its club, and a visitor is sent to log in", async ({ browser, baseURL }) => {
  test.skip(!postId, "no post from the first test");
  const page = await signedIn(browser, ownerApi);
  await page.goto(`/posts/${postId}`);
  await expect(page).toHaveURL(new RegExp(`/c/${club.slug}/`));

  const visitor = await browser.newPage();
  await visitor.goto(`${baseURL}/c/${club.slug}/events`);
  await expect(visitor).toHaveURL(new RegExp(`/login\\?returnTo=${encodeURIComponent(`/c/${club.slug}/events`)}`));
});

test("a manager's event form loads when it opens", async ({ browser }) => {
  const page = await signedIn(browser, ownerApi);
  const problems = watch(page);
  await page.goto(`/c/${club.slug}/events`);
  await page.getByRole("button", { name: "New event" }).click();
  const dialog = page.getByRole("dialog", { name: "New event" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "New event" }).click();
  await expect(dialog).toBeVisible();
  expect(problems).toEqual([]);
});

test("Events opens on the List, loads the Month grid when picked, and remembers it (PT-15, E43-S15)", async ({ browser }) => {
  const page = await signedIn(browser, ownerApi);
  const problems = watch(page);
  await page.goto(`/c/${club.slug}/events`, { waitUntil: "networkidle" });
  const views = page.getByRole("group", { name: "View" });
  await expect(views.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  const grid = page.getByRole("table", { name: /\d{4}$/ });            // FullCalendar's month grid ("December 2026")
  await expect(grid).toHaveCount(0);                                    // no FullCalendar for the List
  await views.getByRole("button", { name: "Month" }).click();
  await expect(grid).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "Month" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click();
  await expect(grid).toHaveCount(0);
  expect(problems).toEqual([]);
});

import { type APIRequestContext, type Browser, expect, type Page, test } from "@playwright/test";
import { adminSession, sessionAs } from "./session";

/**
 * The people pages on the Next.js app (E43-S06): Community, a thread, Messages and a conversation, People, profiles
 * and their follow lists. Two people made through the API become friends and share a conversation; one writes and the
 * other, with the conversation open, sees it arrive live. Unique suffixes, so the suite runs again and again.
 */
test.describe.configure({ mode: "serial" });

const PASSWORD = "e2e-temporary-pass";
const suffix = Date.now().toString(36);
const ana = { id: "", username: `e2e-ana-${suffix}`, name: `E2E Ana ${suffix}` };
const ben = { id: "", username: `e2e-ben-${suffix}`, name: `E2E Ben ${suffix}` };
let anaApi: APIRequestContext;
let benApi: APIRequestContext;
let conversationId = "";
let postId = "";
const postText = `A community hello from the e2e test ${suffix}`;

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
  for (const person of [ana, ben]) {
    const made = await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: PASSWORD });
    person.id = made.id ?? made.person?.id ?? made.user?.id ?? "";
  }
  const a = await sessionAs(baseURL!, ana.username, PASSWORD);
  const b = await sessionAs(baseURL!, ben.username, PASSWORD);
  anaApi = a.api;
  benApi = b.api;
  if (!ana.id) ana.id = (await (await anaApi.get("/api/me")).json()).id;
  if (!ben.id) ben.id = (await (await benApi.get("/api/me")).json()).id;

  await a.send("POST", "/api/me/friend-requests", { userId: ben.id });
  const { received } = await (await benApi.get("/api/me/friend-requests")).json();
  await b.send("POST", `/api/me/friend-requests/${received[0].id}/accept`, {});

  conversationId = (await a.send("POST", "/api/conversations", { userIds: [ben.id] })).id;
  const [topic] = await (await anaApi.get("/api/community/topics")).json();
  postId = (await a.send("POST", "/api/community/posts", { topicId: topic.id, body: postText })).id;
});

test("each page's first data is in the server's HTML", async () => {
  expect(await (await anaApi.get("/people")).text()).toContain(ben.name);
  expect(await (await anaApi.get(`/u/${ben.username}`)).text()).toContain(ben.name);
  expect(await (await anaApi.get("/messages")).text()).toContain(ben.name);
  expect(await (await anaApi.get("/community")).text()).toContain(postText);
  expect(await (await anaApi.get(`/community/posts/${postId}`)).text()).toContain(postText);
});

test("every people route answers and renders without an error", async ({ browser }) => {
  const page = await signedIn(browser, anaApi);
  const problems = watch(page);
  for (const path of ["/community", `/community/posts/${postId}`, "/messages", `/messages/${conversationId}`, "/people",
    "/people/requests", `/u/${ben.username}`, `/u/${ben.username}/followers`, `/u/${ben.username}/following`]) {
    const response = await page.goto(path, { waitUntil: "networkidle" });   // late hydration errors too
    expect(response?.status(), path).toBe(200);
    await expect(page.locator("main"), path).not.toContainText("Something went wrong");
    expect(problems, path).toEqual([]);
  }
});

test("a message arrives live in the other person's open conversation", async ({ browser }) => {
  const text = `Live from the e2e test ${suffix}`;
  const reader = await signedIn(browser, benApi);
  const readerProblems = watch(reader);
  // Settled first, so a late hydration error is caught here (the shell's counts once made the list a skeleton on the
  // server and a list in the browser, a #418; useHydrated)
  await reader.goto(`/messages/${conversationId}`, { waitUntil: "networkidle" });
  await expect(reader.getByRole("textbox", { name: /message/i })).toBeVisible();

  const writer = await signedIn(browser, anaApi);
  await writer.goto(`/messages/${conversationId}`, { waitUntil: "networkidle" });   // typing before hydration is lost
  await writer.getByRole("textbox", { name: /message/i }).fill(text);
  await writer.getByRole("button", { name: "Send" }).click();
  await expect(writer.getByRole("list", { name: "Messages" }).getByText(text)).toBeVisible();

  // No reload: the realtime push puts it in the open thread
  await expect(reader.getByRole("list", { name: "Messages" }).getByText(text)).toBeVisible({ timeout: 15_000 });
  expect(readerProblems).toEqual([]);
});

test("old /feed links land on their new pages", async ({ browser }) => {
  const page = await signedIn(browser, anaApi);
  await page.goto("/feed?tab=community");
  await expect(page).toHaveURL(/\/community$/);
  await page.goto("/feed");
  await expect(page).toHaveURL(/\/#for-you$/);
});

test("the menu: my places | other people's, and a friend request badged on People, or on Messages on a phone (PM-1)", async ({ browser, baseURL }) => {
  const admin = await adminSession(baseURL!);
  const cy = { username: `e2e-cy-${suffix}`, name: `E2E Cy ${suffix}` };
  await admin.send("POST", "/api/admin/users", { username: cy.username, displayName: cy.name, temporaryPassword: PASSWORD });
  await (await sessionAs(baseURL!, cy.username, PASSWORD)).send("POST", "/api/me/friend-requests", { userId: ana.id });

  const page = await signedIn(browser, anaApi);
  const problems = watch(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/", { waitUntil: "networkidle" });
  const top = page.getByRole("banner").getByRole("navigation", { name: "Main" });
  await expect(top.getByRole("link")).toHaveText(["Home", "Clubs", "Calendar", "Community", /^Messages/, /^People/]);
  await expect(top.getByRole("link", { name: "People, 1 friend request" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = page.locator("[data-bottom-tabs]");
  await expect(tabs.getByRole("link")).toHaveText(["Home", "Clubs", "Calendar", "Community", /^Messages/]);
  await expect(tabs.getByRole("link", { name: /^Messages, (\d+ unread conversations?, )?1 friend request$/ })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Community" })).toHaveText("Community");      // no badge
  expect(problems).toEqual([]);
});

test("Community is the forum only on a phone, with a one-time note for whoever used its People section (PM-7)", async ({ browser }) => {
  const page = await signedIn(browser, anaApi);
  const problems = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/community", { waitUntil: "networkidle" });
  await expect(page.getByRole("navigation", { name: "Community" })).toHaveCount(0);       // E59-S03's chips are gone
  await expect(page.getByText("People is now in Messages.")).toHaveCount(0);
  // E59-S03 remembered the Community tab's last section in this tab's session
  await page.evaluate(() => sessionStorage.setItem("community-section", "/people"));
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("People is now in Messages.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open People" })).toHaveAttribute("href", "/people");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("People is now in Messages.")).toHaveCount(0);
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("People is now in Messages.")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("People from Messages on a phone: the button, Messages marked current, and back (PM-3, PM-5)", async ({ browser }) => {
  const page = await signedIn(browser, anaApi);
  const problems = watch(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/messages", { waitUntil: "networkidle" });
  await expect(page.getByText("Chats", { exact: true })).toBeVisible();
  // Cy's request from the menu test is still waiting: People opens Requests
  await page.getByRole("link", { name: "People, 1 friend request" }).click();
  await expect(page).toHaveURL(/\/people\/requests$/);
  await expect(page.locator("[data-bottom-tabs]").getByRole("link", { name: /^Messages/ })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Back to Messages" }).click();
  await expect(page).toHaveURL(/\/messages$/);
  // From anywhere else (a notification, a fresh load) back goes to Messages too
  await page.goto("/people/requests", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Back to Messages" }).click();
  await expect(page).toHaveURL(/\/messages$/);
  expect(problems).toEqual([]);
});

test("a live count misses nothing while its subscription reaches the server (#753)", async ({ browser, baseURL }) => {
  // The browser's SUBSCRIBE to the notifications queue is held, as a slow server would take a moment to register it:
  // the first resync reads 0, the notification is stored and pushed to nobody, then the subscription arrives. The
  // second resync, on the RECEIPT or after a wait, finds it. Last in the file: it adds a request to Ana's count.
  const page = await signedIn(browser, anaApi);
  let release!: () => void;
  const held = new Promise<void>((done) => { release = done; });
  let holding!: () => void;
  const subscribing = new Promise<void>((done) => { holding = done; });
  await page.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((frame) => {
      if (String(frame).startsWith("SUBSCRIBE") && String(frame).includes("/user/queue/notifications")) {
        holding();
        void held.then(() => server.send(frame));
      } else server.send(frame);
    });
    server.onMessage((frame) => ws.send(frame));
  });
  const counts: number[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/notifications/unread-count")) counts.push((await response.json()).count);
  });
  await page.goto("/");
  await subscribing;
  await expect.poll(() => counts.length).toBeGreaterThanOrEqual(2);     // the first load, and the resync at once
  const bell = page.getByRole("button", { name: /^Notifications/ });
  const before = await bell.getAttribute("aria-label");

  const admin = await adminSession(baseURL!);
  await admin.send("POST", "/api/me/friend-requests", { userId: ana.id });
  await expect.poll(async () => (await (await anaApi.get("/api/notifications/unread-count")).json()).count).toBeGreaterThan(counts.at(-1)!);
  await page.waitForTimeout(500);                                       // its push went out, to no subscription yet
  await expect(bell).toHaveAttribute("aria-label", before!);
  release();
  await expect(bell).not.toHaveAttribute("aria-label", before!, { timeout: 10_000 });
});

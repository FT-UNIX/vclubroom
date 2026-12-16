import { type APIRequestContext, expect, request, test } from "@playwright/test";
import { adminSession } from "./session";

/**
 * The public pages on the Next.js app (E43-S04, release-1-5-gaps.md NX-4): their content in the HTML from the shared
 * copy, share previews, a real 404 for a club that isn't public, pages that read without JavaScript, and an edit that
 * shows at once after the refresh. One club, requested and approved by the bootstrap admin (its owner), so the suite
 * logs in once.
 */
test.describe.configure({ mode: "serial" });

const suffix = Date.now().toString(36);
const club = {
  id: "", slug: "",
  name: `E2E Robotics ${suffix}`,
  tagline: "We build small robots on Tuesdays.",
  description: "We build **small robots** and race them. Bring a laptop.",
};
let admin: Awaited<ReturnType<typeof adminSession>>;
let visitor: APIRequestContext;

/** A page's HTML as a visitor gets it, without cookies or JavaScript. */
async function html(path: string, status = 200): Promise<string> {
  const response = await visitor.get(path);
  expect(response.status(), `GET ${path}`).toBe(status);
  return response.text();
}

function meta(page: string, property: string): string | undefined {
  return page.match(new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)"`))?.[1]?.replaceAll("&amp;", "&");
}

/** A PNG's size from its header. */
async function pngSize(url: string): Promise<{ type: string; width: number; height: number }> {
  const response = await visitor.get(url);
  expect(response.ok(), `GET ${url}`).toBeTruthy();
  const bytes = await response.body();
  return { type: response.headers()["content-type"] ?? "", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test.beforeAll(async ({ baseURL }) => {
  admin = await adminSession(baseURL!);
  visitor = await request.newContext({ baseURL });
  const [category] = await (await visitor.get("/api/public/categories")).json();
  const requested = await admin.send("POST", "/api/clubs", { name: club.name, tagline: club.tagline, description: club.description, category, tags: ["robots"] });
  club.id = requested.id;
  club.slug = (await admin.send("POST", `/api/admin/clubs/${club.id}/approve`, {})).slug;
});

test("the directory and a club's profile come with their content, and the club's share preview", async () => {
  expect(await html(`/clubs?q=${suffix}`)).toContain(club.name);

  const page = await html(`/clubs/${club.slug}/about`);
  expect(page).toContain(club.tagline);
  expect(page).toContain("<strong>small robots</strong>");                         // the Markdown, rendered on the server
  expect(meta(page, "og:title")).toBe(`${club.name} · Clubroom`);
  expect(meta(page, "og:description")).toBe("We build small robots and race them. Bring a laptop.");
  expect(meta(page, "twitter:card")).toBe("summary_large_image");
  const image = meta(page, "og:image")!;
  expect(image).toMatch(new RegExp(`^https?://[^/]+/clubs/${club.slug}/about/opengraph-image`));   // absolute
  expect(await pngSize(new URL(image).pathname + new URL(image).search)).toEqual({ type: "image/png", width: 1200, height: 630 });

  // The other public pages share one preview
  const rules = await html("/rules");
  expect(meta(rules, "og:title")).toBe("Community rules · Clubroom");
  expect(await pngSize(new URL(meta(rules, "og:image")!).pathname)).toEqual({ type: "image/png", width: 1200, height: 630 });
});

test("a club that isn't public is a real 404, the same for any", async () => {
  const page = await html(`/clubs/no-such-club-${suffix}/about`, 404);
  expect(page).toContain("We couldn&#x27;t find that club.");
});

test("without JavaScript the public pages read fully, and joining is a link to log in", async ({ browser }) => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await page.goto(`/clubs/${club.slug}/about`);
  await expect(page.getByRole("heading", { level: 1, name: club.name })).toBeVisible();
  const join = page.getByRole("link", { name: /^Log in to (ask to )?join$/ });             // #1517: logged out, it says so
  expect(await join.getAttribute("href")).toBe(`/login?returnTo=${encodeURIComponent(`/c/${club.slug}?intent=join`)}`);

  await page.goto(`/clubs?q=${suffix}`);
  await expect(page.getByRole("link", { name: new RegExp(club.name) })).toBeVisible();
  for (const [path, heading] of [["/rules", "Community rules"], ["/privacy", "Privacy at Clubroom"], ["/whats-new", "What's new"], ["/status", "Status"], ["/developers/api", "Clubroom App API v1"]]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  }
});

test("an edit shows on the public pages once refreshed; until then they serve the shared copy", async () => {
  expect(await html(`/clubs/${club.slug}/about`)).toContain(club.tagline);
  const changed = `Now racing on Thursdays ${suffix}.`;
  await admin.send("PATCH", `/api/clubs/${club.id}`, { tagline: changed });
  expect(await html(`/clubs/${club.slug}/about`)).toContain(club.tagline);   // the copy every visitor shares, for a minute

  // Only a logged-in person on this site may ask for fresh data (refreshPublicPages, after the edit)
  expect((await visitor.post("/public-pages/refresh")).status()).toBe(403);
  expect((await visitor.post("/public-pages/refresh", { headers: { "x-clubroom-refresh": "1" } })).status()).toBe(401);
  expect((await admin.api.post("/public-pages/refresh", { headers: { "x-clubroom-refresh": "1" } })).status()).toBe(204);

  expect(await html(`/clubs/${club.slug}/about`)).toContain(changed);
});

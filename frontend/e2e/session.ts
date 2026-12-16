import { type APIRequestContext, expect, request } from "@playwright/test";
import { secondStep } from "./two-factor";

/** The e2e suite's shared set-up (E16-S07, #1778): API sessions as the SPA makes them, to prepare each test's data. */

export const ADMIN = { username: process.env.E2E_ADMIN_USERNAME ?? "admin", password: process.env.E2E_ADMIN_PASSWORD ?? "change-me-admin" };
/** The password every test person ends with; they're made with TEMPORARY_PASSWORD and change it first (makePerson). */
export const PASSWORD = "e2e-chosen-pass-1";
const TEMPORARY_PASSWORD = "e2e-temporary-pass";

/** An API session like the SPA's: the XSRF cookie from /api/auth/csrf, sent back in X-XSRF-TOKEN. */
export async function sessionAs(baseURL: string, username: string, password: string) {
  const api = await request.newContext({ baseURL });
  await api.get("/api/auth/csrf");
  const xsrf = async () => ({ "X-XSRF-TOKEN": (await api.storageState()).cookies.find((c) => c.name === "XSRF-TOKEN")?.value ?? "" });
  const login = await api.post("/api/auth/login", { data: { username, password }, headers: await xsrf() });
  // On a stack with a two-factor key, the enrolled admin answers a code (#708).
  if (login.status() === 401 && (await login.json()).code === "TWO_FACTOR_REQUIRED") {
    const secret = process.env.E2E_ADMIN_TOTP_SECRET;
    expect(secret, "set E2E_ADMIN_TOTP_SECRET (the harness's .env has HARNESS_ADMIN_TOTP_SECRET)").toBeTruthy();
    const post = async (code: string) => api.post("/api/auth/two-factor", { data: { code }, headers: await xsrf() });
    expect(await secondStep(post, secret!), `the second step as ${username}`).toBeTruthy();
  } else {
    expect(login.ok(), `log in as ${username}`).toBeTruthy();
  }
  const send = async (method: "POST" | "PATCH" | "PUT", path: string, data: unknown) => {
    const response = await api.fetch(path, { method, data, headers: await xsrf() });
    expect(response.ok(), `${method} ${path}: ${response.status()} ${response.ok() ? "" : await response.text()}`).toBeTruthy();
    return response.status() === 204 ? null : response.json();
  };
  return { api, send };
}

/**
 * A person made by the admin, ready to use with PASSWORD. An admin-made account starts with a temporary password, and
 * the server answers every other request with 403 PASSWORD_CHANGE_REQUIRED until it's changed (#1778's first CI run).
 */
export async function makePerson(admin: { send: (method: "POST", path: string, data: unknown) => Promise<unknown> }, baseURL: string,
                                 person: { username: string; name: string }) {
  await admin.send("POST", "/api/admin/users", { username: person.username, displayName: person.name, temporaryPassword: TEMPORARY_PASSWORD });
  const first = await sessionAs(baseURL, person.username, TEMPORARY_PASSWORD);
  await first.send("PUT", "/api/me/password", { currentPassword: TEMPORARY_PASSWORD, newPassword: PASSWORD });
  await first.api.dispose();
}

export async function waitForSpaces(api: APIRequestContext, clubId: string) {
  await expect.poll(async () => ((await (await api.get(`/api/clubs/${clubId}/spaces`)).json()) as unknown[]).length,
    { message: "the club's default space", timeout: 15_000 }).toBeGreaterThan(0);
}

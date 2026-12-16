import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, request } from "@playwright/test";

// The suites' shared sessions (E43-S03, E43-S04): the bootstrap admin, people made through the API, their codes

export const ADMIN = { username: process.env.E2E_ADMIN_USERNAME ?? "admin", password: process.env.E2E_ADMIN_PASSWORD ?? "change-me-admin" };

/**
 * An API session like the browser's: the XSRF cookie from /api/auth/csrf, sent back in X-XSRF-TOKEN. With a second
 * factor, its code from `secret` after the password.
 */
export async function sessionAs(baseURL: string, username: string, password: string, secret?: string) {
  const api = await request.newContext({ baseURL });
  await api.get("/api/auth/csrf");
  const xsrf = async () => ({ "X-XSRF-TOKEN": (await api.storageState()).cookies.find((c) => c.name === "XSRF-TOKEN")?.value ?? "" });
  // nginx allows 5 logins a minute per address (frontend/nginx/default.conf): wait for a slot rather than fail
  let login = await api.post("/api/auth/login", { data: { username, password }, headers: await xsrf() });
  for (let tries = 0; (login.status() === 429 || login.status() === 503) && tries < 6; tries++) {
    await new Promise((ok) => setTimeout(ok, 15_000));
    login = await api.post("/api/auth/login", { data: { username, password }, headers: await xsrf() });
  }
  // With an authenticator the password step answers 401 TWO_FACTOR_REQUIRED, and the session waits for the code
  const waiting = login.status() === 401 && (await login.json()).code === "TWO_FACTOR_REQUIRED";
  expect(login.ok() || (waiting && !!secret), `log in as ${username}: ${login.status()}`).toBeTruthy();
  if (waiting && secret) {
    let second = await api.post("/api/auth/two-factor", { data: { code: totp(secret) }, headers: await xsrf() });
    if (!second.ok()) {
      // A code works once (replay protection): another suite may have just used this window's; wait for the next
      await new Promise((ok) => setTimeout(ok, 30_000 - (Date.now() % 30_000) + 500));
      second = await api.post("/api/auth/two-factor", { data: { code: totp(secret) }, headers: await xsrf() });
    }
    expect(second.ok(), `second factor for ${username}`).toBeTruthy();
  }
  const send = async (method: "POST" | "PATCH" | "PUT", path: string, data: unknown) => {
    const response = await api.fetch(path, { method, data, headers: await xsrf() });
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBeTruthy();
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  };
  return { api, send };
}

/** RFC 6238 with the authenticator defaults: SHA-1, 30 s, 6 digits. */
export function totp(base32: string, at = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

/**
 * The bootstrap admin, who needs a second factor where the stack has APP_TWO_FACTOR_KEY (E23-S03): given in
 * E2E_ADMIN_TOTP_SECRET, or set up here on a fresh stack, printing the secret for the next runs.
 */
export function adminSession(baseURL: string): ReturnType<typeof signInAdmin> {
  // One sign-in per worker, shared by the suites: the proxy allows 5 logins a minute (burst 5), and the sign-in suite's
  // own logins in the browser must fit after the others' (E43-S06)
  const cached = admins.get(baseURL) ?? signInAdmin(baseURL);
  admins.set(baseURL, cached);
  cached.catch(() => admins.delete(baseURL));
  return cached;
}

const admins = new Map<string, ReturnType<typeof signInAdmin>>();

/**
 * #844 (c): an ordinary member's session, made by the admin, for the checks that need a signed-in person but no admin
 * rights (member pages, forced colours). While the harness's admin is stuck in its own setup (#1841) every page it
 * opens is a setup screen, so those checks saw nothing. One per worker, as the admin's; its temporary password changed
 * first (an admin-made account answers 403 until then), in the session that's kept.
 */
export function memberSession(baseURL: string): Promise<Awaited<ReturnType<typeof sessionAs>>> {
  const cached = members.get(baseURL) ?? makeMember(baseURL);
  members.set(baseURL, cached);
  cached.catch(() => members.delete(baseURL));
  return cached;
}

const members = new Map<string, Promise<Awaited<ReturnType<typeof sessionAs>>>>();

async function makeMember(baseURL: string) {
  const admin = await adminSession(baseURL);
  const temporary = "Member-gates-temporary-1!";
  const username = `e2e-member-${Date.now().toString(36)}`;
  await admin.send("POST", "/api/admin/users", { username, displayName: "Marta Gates", temporaryPassword: temporary });
  const member = await sessionAs(baseURL, username, temporary);
  await member.send("PUT", "/api/me/password", { currentPassword: temporary, newPassword: "Member-gates-chosen-1!" });
  return member;
}

async function signInAdmin(baseURL: string) {
  // Kept for the next run against the same stack (Playwright empties test-results/ at the start of each run)
  const SAVED_SECRET = path.join(tmpdir(), `clubroom-e2e-admin-totp-${new URL(baseURL).host.replace(/[^a-z0-9]/gi, "-")}`);
  const known = process.env.E2E_ADMIN_TOTP_SECRET ?? (existsSync(SAVED_SECRET) ? readFileSync(SAVED_SECRET, "utf8") : undefined);
  const admin = await sessionAs(baseURL, ADMIN.username, ADMIN.password, known);
  const me = await (await admin.api.get("/api/me")).json();
  if (me.twoFactorSetupRequired) {
    const { secret } = await admin.send("POST", "/api/me/two-factor", { password: ADMIN.password });
    await admin.send("POST", "/api/me/two-factor/confirm", { code: totp(secret) });
    writeFileSync(SAVED_SECRET, secret, { mode: 0o600 });
    console.log(`The admin now has a second factor: run again with E2E_ADMIN_TOTP_SECRET=${secret}`);
  }
  return admin;
}


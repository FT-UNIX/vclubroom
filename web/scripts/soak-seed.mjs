// #829 (E43-S21): what the soak's signed-in visitors read. On a test stack (scripts/contract-harness.sh, its .env), as
// its admin: a member made with a temporary password, changed first, then a club of theirs, approved, with posts, chat
// messages and events, so the member pages draw real data. Writes shell assignments for scripts/soak.sh to SOAK_SEED_FILE,
// a file it creates with mode 0600 (and refuses to reuse); the session never goes to the output or a log:
//
//   SOAK_COOKIE_NAME='…' SOAK_SESSION='…' SOAK_CLUB='…'
//
// Env: BASE_URL, ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_TOTP_SECRET (the harness's HARNESS_* values), SOAK_SEED_FILE.
// Test data only.
import { createHmac, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:18080";
const TEMPORARY = "Soak-temporary-1!";
const PASSWORD = `soak-${randomBytes(6).toString("hex")}-pass`;
const SESSION_COOKIES = ["__Host-vc_session", "SESSION"];   // Rust's, else Java's

/** RFC 6238 with the authenticator defaults: SHA-1, 30 s, 6 digits (as web/e2e/session.ts). */
export function totp(base32, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of base32.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

/**
 * #907 (CodeQL js/clear-text-logging): a failure says which step and the HTTP status, in fixed words, never a response
 * body, a name or any value it was given; only these are printed when the seed stops.
 */
export class SeedError extends Error {
  constructor(step, status) {
    super(status === undefined ? step : `${step} (HTTP ${status})`);
    this.name = "SeedError";
  }
}

/**
 * #907 (CodeQL js/clear-text-logging): the values, as shell assignments, to a new file only its owner reads (0600; an
 * existing file is refused, never reused), never stdout; soak.sh sources it and deletes it. Each value single-quoted (a
 * Java SESSION is base64, so =, + and / happen); none may hold a quote.
 */
export function writeSeed(file, values) {
  const line = Object.entries(values).map(([key, value]) => {
    if (value.includes("'")) throw new SeedError(`a quote in ${key}`);
    return `${key}='${value}'`;
  }).join(" ");
  writeFileSync(file, `${line}\n`, { mode: 0o600, flag: "wx" });
}

/** A browser-like API session: its own cookies, the XSRF token sent back on writes. */
function session() {
  const jar = new Map();
  const take = (response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
  };
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
  async function call(method, path, body) {
    const response = await fetch(BASE + path, {
      method,
      headers: { cookie: cookie(), "content-type": "application/json", "x-xsrf-token": jar.get("XSRF-TOKEN") ?? "" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    take(response);
    const text = await response.text();
    return { status: response.status, json: text ? JSON.parse(text) : undefined };
  }
  async function send(step, method, path, body) {
    const answer = await call(method, path, body);
    if (answer.status >= 300) throw new SeedError(step, answer.status);
    return answer.json;
  }
  return { jar, call, send };
}

/** `who`: fixed words for the failure ("the admin", "the member"), never the username. */
async function logIn(who, username, password, secret) {
  const me = session();
  await me.call("GET", "/api/auth/csrf");
  let login = await me.call("POST", "/api/auth/login", { username, password });
  // nginx allows 5 logins a minute per address: wait for a slot rather than fail
  for (let tries = 0; (login.status === 429 || login.status === 503) && tries < 6; tries++) {
    await new Promise((ok) => setTimeout(ok, 15_000));
    login = await me.call("POST", "/api/auth/login", { username, password });
  }
  if (login.status === 401 && login.json?.code === "TWO_FACTOR_REQUIRED" && secret) {
    let second = await me.call("POST", "/api/auth/two-factor", { code: totp(secret) });
    if (second.status >= 300) {                                 // a code works once: wait for the next window's
      await new Promise((ok) => setTimeout(ok, 30_000 - (Date.now() % 30_000) + 500));
      second = await me.call("POST", "/api/auth/two-factor", { code: totp(secret) });
    }
    if (second.status >= 300) throw new SeedError(`${who}'s second factor was refused`, second.status);
  } else if (login.status >= 300) {
    throw new SeedError(`logging in as ${who} was refused`, login.status);
  }
  return me;
}

async function main() {
  const file = process.env.SOAK_SEED_FILE;
  if (!file) throw new SeedError("SOAK_SEED_FILE isn't set: where to write the session");
  const admin = await logIn("the admin", process.env.ADMIN_USERNAME ?? "admin", process.env.ADMIN_PASSWORD ?? "", process.env.ADMIN_TOTP_SECRET);
  const suffix = randomBytes(3).toString("hex");
  const username = `soak${suffix}`;
  await admin.send("making the member", "POST", "/api/admin/users", { username, displayName: `Soak Member ${suffix}`, temporaryPassword: TEMPORARY });
  const member = await logIn("the member", username, TEMPORARY);
  await member.send("changing the member's temporary password", "PUT", "/api/me/password", { currentPassword: TEMPORARY, newPassword: PASSWORD });

  const requested = await member.send("asking for the club", "POST", "/api/clubs", { name: `Soak Club ${suffix}`, category: "Tech" });
  const { slug } = await admin.send("approving the club", "POST", `/api/admin/clubs/${requested.id}/approve`, {});
  let spaces = [];
  for (let tries = 0; spaces.length === 0 && tries < 30; tries++) {        // the default space comes a moment later
    spaces = (await member.send("reading the club's spaces", "GET", `/api/clubs/${requested.id}/spaces`)) ?? [];
    if (spaces.length === 0) await new Promise((ok) => setTimeout(ok, 500));
  }
  const [space] = spaces;
  if (!space) throw new SeedError("the club's default space never came");
  const forum = space.channels.find((channel) => channel.type === "FORUM");
  const chat = space.channels.find((channel) => channel.type === "CHAT");
  for (let i = 1; forum && i <= 12; i++) {
    await member.send("posting in the forum", "POST", `/api/channels/${forum.id}/posts`, { title: `Soak post ${i}`, body: `Post ${i} of the soak test.\n\nWith **some** markdown.`, mediaIds: [] });
  }
  for (let i = 1; chat && i <= 40; i++) {
    await member.send("writing in the chat", "POST", `/api/channels/${chat.id}/messages`, { body: `Soak message ${i}`, mediaIds: [], clientNonce: `soak-${suffix}-${i}` });
  }
  const day = 24 * 60 * 60 * 1000;
  for (let i = 1; i <= 4; i++) {
    const startsAt = new Date(Date.now() + i * day);
    await member.send("scheduling an event", "POST", `/api/clubs/${requested.id}/events`, {
      spaceId: space.id, title: `Soak event ${i}`, location: "Lab", startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + 2 * 60 * 60 * 1000).toISOString(),
    });
  }

  const name = SESSION_COOKIES.find((cookie) => member.jar.has(cookie));
  if (!name) throw new SeedError("no session cookie after the member logged in");
  writeSeed(file, { SOAK_COOKIE_NAME: name, SOAK_SESSION: member.jar.get(name), SOAK_CLUB: slug });
  console.log(`seeded: a member and club ${slug}, with posts, chat and events`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // only our fixed words; anything else by its type alone (a network error's text could hold an address or a value)
  main().catch((error) => {
    console.error(`soak seed: ${error instanceof SeedError ? error.message : `an unexpected ${error?.name ?? "error"}`}`);
    process.exit(1);
  });
}

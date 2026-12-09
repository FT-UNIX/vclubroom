import { createHmac } from "node:crypto";

/**
 * The admin's second factor on a stack with a two-factor key (#708): the contract harness's `up` enrolls the bootstrap
 * admin once and keeps the TOTP secret in its .env as HARNESS_ADMIN_TOTP_SECRET; pass it here as E2E_ADMIN_TOTP_SECRET.
 * Java's TOTP: HMAC-SHA1, 6 digits, 30-second steps, the secret in base32. A code is good once, so a second sign-in in
 * the same 30 seconds waits for the next step.
 */

const PERIOD_MS = 30_000;

function base32(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of text.replace(/=+$/, "").toUpperCase()) {
    const index = alphabet.indexOf(c);
    if (index < 0) throw new Error("the TOTP secret isn't base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** The code for a 30-second step (RFC 6238). */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", base32(secret)).update(counter).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The last step this process sent a code for: the server takes each step once, and a refused code counts as a failed
 * attempt towards a lockout, so the next sign-in waits for a fresh step instead of sending a spent code. */
let lastStep = -1;

const nextStep = () => new Promise((resolve) => setTimeout(resolve, PERIOD_MS - (Date.now() % PERIOD_MS) + 200));

/**
 * The second step of a sign-in that answered 401 TWO_FACTOR_REQUIRED. Another process (the harness) may have used this
 * step's code already, so a refusal tries once more in the next step. Returns whether the server took a code.
 */
export async function secondStep(post: (code: string) => Promise<{ ok(): boolean }>, secret: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (Math.floor(Date.now() / PERIOD_MS) <= lastStep) await nextStep();
    lastStep = Math.floor(Date.now() / PERIOD_MS);
    if ((await post(totpAt(secret, lastStep))).ok()) return true;
    await nextStep();
  }
  return false;
}

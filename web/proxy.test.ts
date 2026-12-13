import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "./proxy";

/** NP-1 (#1128): an invite link is public, so a logged-out visitor or a crawler gets the page, not the login page. */
describe("proxy", () => {
  it("renders /invite/{code} for a visitor without a session", async () => {
    const response = await proxy(new NextRequest("http://localhost/invite/x"));
    expect(response.status).not.toBe(307);
    expect(response.headers.get("location")).toBeNull();
  });

  it("still sends a visitor without a session from a member page to log in", async () => {
    const response = await proxy(new NextRequest("http://localhost/messages"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toMatch(/\/login\?returnTo=%2Fmessages$/);
  });
});

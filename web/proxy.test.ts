import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "./proxy";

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

  // #1419: Next applies the matcher's source as a regex over the whole path
  const matched = (path: string) => new RegExp(`^${config.matcher[0]!.source}$`).test(path);

  it("runs on every page, even one whose path starts like an asset's", () => {
    for (const path of ["/logout", "/icons-x", "/healthzone", "/duckpond", "/manifesto", "/logo", "/messages", "/"]) {
      expect(matched(path), path).toBe(true);
    }
  });

  it("leaves the built assets and public files alone", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/healthz", "/favicon.svg", "/icons/icon-192.png",
      "/logo.svg", "/duck/happy.svg", "/duck-no-border.svg", "/theme-init.js", "/manifest.webmanifest"]) {
      expect(matched(path), path).toBe(false);
    }
  });
});

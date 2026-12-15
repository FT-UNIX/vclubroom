import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetClubs } from "./server/club-exists";
import { config, proxy } from "./proxy";

/** NP-1 (#1128): an invite link is public, so a logged-out visitor or a crawler gets the page, not the login page. */
describe("the page policy (cspFor, #1740)", () => {
  it("lets the live connection start its heartbeat Worker from a blob, and keeps scripts to Clubroom's own", async () => {
    const { cspFor } = await import("./proxy");
    const policy = cspFor("n0nce").split("; ");
    expect(policy).toContain("worker-src 'self' blob:");
    expect(policy).toContain("script-src 'self' 'nonce-n0nce'");
  });
});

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

  describe("a member's club link opened logged out (UXW-68, #1541)", () => {
    afterEach(() => { vi.unstubAllGlobals(); forgetClubs(); });
    const api = (status: number, body?: unknown) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status })));

    it("goes to the club's public page, which offers Log in back to the opened address", async () => {
      api(200, { clubId: "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b", slug: "robot-lab", name: "Robot Lab" });
      const response = await proxy(new NextRequest("http://localhost/c/robot-lab/events?view=list"));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toMatch(/\/clubs\/robot-lab\/about\?returnTo=%2Fc%2Frobot-lab%2Fevents%3Fview%3Dlist$/);
    });

    it("brings an old address back under the club's address now", async () => {
      api(200, { clubId: "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b", slug: "robot-lab", name: "Robot Lab" });
      const response = await proxy(new NextRequest("http://localhost/c/robots/events"));
      expect(response.headers.get("location")).toMatch(/\/clubs\/robot-lab\/about\?returnTo=%2Fc%2Frobot-lab%2Fevents$/);
    });

    it("lets a converted login's only cookie through to the page (#597 C1)", async () => {
      const request = new NextRequest("http://localhost/messages", { headers: { cookie: "__Host-vc_session=abc" } });
      expect((await proxy(request)).headers.get("location")).toBeNull();
    });

    it("sends a club with no public page to Log in, and so does a server that doesn't answer", async () => {
      api(404);
      expect((await proxy(new NextRequest("http://localhost/c/hidden-club"))).headers.get("location")).toMatch(/\/login\?returnTo=%2Fc%2Fhidden-club$/);
      forgetClubs();
      api(503);
      expect((await proxy(new NextRequest("http://localhost/c/robot-lab"))).headers.get("location")).toMatch(/\/login\?returnTo=%2Fc%2Frobot-lab$/);
    });
  });

  // #1419: Next applies the matcher's source as a regex over the whole path
  const matched = (path: string) => new RegExp(`^${config.matcher[0]!.source}$`).test(path);

  it("answers a club address with a malformed escape with the not-found page, never a 500 (#717)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    try {
      const response = await proxy(new NextRequest("http://localhost/clubs/%E0%A4%A/about"));
      expect(response.headers.get("x-middleware-rewrite")).toMatch(/\/_missing$/);
    } finally {
      vi.unstubAllGlobals();
      forgetClubs();
    }
  });

  it("runs on every page, even one whose path starts like an asset's", () => {
    for (const path of ["/logout", "/icons-x", "/healthzone", "/duckpond", "/manifesto", "/logo", "/messages", "/"]) {
      expect(matched(path), path).toBe(true);
    }
  });

  it("leaves the built assets and public files alone", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/healthz", "/favicon.svg", "/icons/icon-192.png",
      "/logo.svg", "/duck/happy.svg", "/theme-init.js", "/manifest.webmanifest"]) {
      expect(matched(path), path).toBe(false);
    }
  });
});

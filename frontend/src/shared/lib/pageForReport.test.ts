import { describe, expect, it } from "vitest";
import { tellUsHref } from "@/shared/ui/TellUsLink";
import { pageForReport } from "./pageForReport";

describe("the page a help request names (#1486)", () => {
  it("keeps the path and where on it, never a token", () => {
    expect(pageForReport("/invite/AbC123secret")).toBe("/invite/…");
    expect(pageForReport("/invite/AbC123secret/accept", "?x=1")).toBe("/invite/…/accept");
    expect(pageForReport("/reset-password", "?token=s3cret")).toBe("/reset-password");
    expect(pageForReport("/sign-in-link", "?token=s3cret&returnTo=/x")).toBe("/sign-in-link");
    expect(pageForReport("/settings/profile", "?tab=privacy&token=x")).toBe("/settings/profile?tab=privacy");
    expect(pageForReport("/people", "?q=ana&page=2")).toBe("/people?q=ana");
    expect(pageForReport("/c/chess-club")).toBe("/c/chess-club");
  });

  it("is what \"Tell us about it\" sends from the page it's on", () => {
    window.history.pushState({}, "", "/reset-password?token=s3cret#t=1");
    const from = new URLSearchParams(tellUsHref(true, { at: new Date(0) }).split("?")[1]).get("from");
    expect(from).toBe("/reset-password");
    window.history.pushState({}, "", "/");
  });
});

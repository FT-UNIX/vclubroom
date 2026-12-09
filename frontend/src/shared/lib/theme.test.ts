import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.resetModules();
  localStorage.clear();
  document.cookie = "vclubroom-theme=; path=/; max-age=0";
});

describe("the theme cookie (E43-S03, NX-1)", () => {
  it("is left alone on load, so a choice only the cookie knows isn't overwritten by the default", async () => {
    document.cookie = "vclubroom-theme=dark; path=/";
    await import("./theme");
    expect(document.cookie).toContain("vclubroom-theme=dark");
  });

  it("follows the choice when it changes, for the Next.js app's server", async () => {
    const { useThemeStore } = await import("./theme");
    useThemeStore.getState().setPreference("light");
    expect(document.cookie).toContain("vclubroom-theme=light");
    useThemeStore.getState().setPreference("system");
    expect(document.cookie).toContain("vclubroom-theme=system");
  });
});

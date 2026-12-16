import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersDark } from "./prefersDark";

const device = (dark: boolean) => vi.stubGlobal("matchMedia", (query: string) => ({ matches: dark && query === "(prefers-color-scheme: dark)" }));

afterEach(() => { vi.unstubAllGlobals(); document.cookie = "vclubroom-theme=; max-age=0; path=/"; });

describe("the global error page's theme (#1089, TL-44)", () => {
  it("follows the cookie's choice, as theme-init.js does", () => {
    device(false);
    document.cookie = "vclubroom-theme=dark; path=/";
    expect(prefersDark()).toBe(true);
    device(true);
    document.cookie = "vclubroom-theme=light; path=/";
    expect(prefersDark()).toBe(false);
  });

  it("follows the device for system, or with no cookie yet", () => {
    device(true);
    document.cookie = "vclubroom-theme=system; path=/";
    expect(prefersDark()).toBe(true);
    document.cookie = "vclubroom-theme=; max-age=0; path=/";
    expect(prefersDark()).toBe(true);
    device(false);
    expect(prefersDark()).toBe(false);
  });
});

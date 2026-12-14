import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import manifest from "../../../public/manifest.webmanifest?raw";
import html from "../../../index.html?raw";
import { listenForInstallPrompt, promptInstall, useCanInstall } from "./installPrompt";

describe("installable app (E42-S05)", () => {
  it("offers Install only once the browser does, and only once", async () => {
    const target = new EventTarget() as unknown as Window;
    listenForInstallPrompt(target);
    const { result } = renderHook(() => useCanInstall());
    expect(result.current).toBe(false);

    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: vi.fn().mockResolvedValue(undefined), userChoice: Promise.resolve({ outcome: "accepted" as const }),
    });
    act(() => { target.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);                                                  // no mini-infobar
    expect(result.current).toBe(true);

    let accepted = false;
    await act(async () => { accepted = await promptInstall(); });
    expect(event.prompt).toHaveBeenCalled();
    expect(accepted).toBe(true);
    expect(result.current).toBe(false);
  });

  it("the manifest and page say what the design asks for", () => {
    const m = JSON.parse(manifest);
    expect(m).toMatchObject({ id: "/", name: "Clubroom App", short_name: "Clubroom", start_url: "/?source=app", scope: "/",
      display: "standalone", theme_color: "#0f1222", background_color: "#0f1222" });
    expect(m.icons.map((i: { sizes: string; purpose: string }) => `${i.sizes} ${i.purpose}`)).toEqual(["192x192 any", "512x512 any", "512x512 maskable"]);
    expect(m.shortcuts.map((s: { url: string }) => s.url)).toEqual(["/messages", "/calendar"]);
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />');
    expect(html).toContain('media="(prefers-color-scheme: light)" content="#f5f6fb"');
    expect(html).toContain('media="(prefers-color-scheme: dark)" content="#0f1222"');
  });
});

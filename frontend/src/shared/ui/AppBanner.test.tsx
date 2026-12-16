import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { AppBanner, BANNER_RANK, resetAppBanners, useTopBanner } from "./AppBanner";
import { OfflineBanner } from "./OfflineBanner";

afterEach(() => {
  cleanup();
  act(resetAppBanners);
  delete (navigator as { onLine?: boolean }).onLine;               // back to the browser's own
});

let toggles: Record<string, (on: boolean) => void> = {};
function Banner({ name, rank, initially = true }: { name: string; rank: number; initially?: boolean }) {
  const [on, setOn] = useState(initially);
  toggles[name] = setOn;
  return on ? <AppBanner rank={rank}><p role="status">{name}</p></AppBanner> : null;
}
/** As UpdateBar: an always-mounted status whose sentence only the top banner may say. */
function Spoken({ wants }: { wants: boolean }) {
  const top = useTopBanner(BANNER_RANK.update, wants);
  return <p data-testid="spoken">{top ? "Clubroom was updated." : ""}</p>;
}

describe("one app banner at a time (HP-1, #1628)", () => {
  it("shows only the highest of two or three, and the next when it clears", () => {
    toggles = {};
    render(<>
      <Banner name="update" rank={BANNER_RANK.update} />
      <Banner name="trouble" rank={BANNER_RANK.trouble} />
      <Banner name="logout failed" rank={BANNER_RANK.logoutFailed} />
    </>);
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["logout failed"]);
    act(() => toggles["logout failed"]!(false));
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["trouble"]);
    act(() => toggles.trouble!(false));
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toEqual(["update"]);
  });

  it("keeps a lower banner's always-there sentence silent while a higher one shows", () => {
    toggles = {};
    render(<><Spoken wants /><Banner name="session end" rank={BANNER_RANK.sessionEnd} /></>);
    expect(screen.getByTestId("spoken").textContent).toBe("");
    act(() => toggles["session end"]!(false));
    expect(screen.getByTestId("spoken").textContent).toBe("Clubroom was updated.");
  });

  it("puts You're offline above everything, then says Back online for a moment", () => {
    toggles = {};
    let online = false;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
    render(<><OfflineBanner /><Banner name="logout failed" rank={BANNER_RANK.logoutFailed} /></>);
    const said = () => screen.getAllByRole("status").map((s) => s.textContent).filter(Boolean);
    expect(said()).toEqual(["You're offline. Messages will send when you're back."]);
    online = true;
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(said()).toEqual(["Back online."]);
  });

  it("keeps the offline banner's status region there before and after it speaks (WG-4, #1748)", () => {
    toggles = {};
    let online = true;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
    render(<OfflineBanner />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    online = false;
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByRole("status")).toBe(region);                       // the same element, now with its words
    expect(region.textContent).toBe("You're offline. Messages will send when you're back.");
  });

  it("pads the slot for the notch, so the banner's text clears it in landscape (PP-1)", () => {
    toggles = {};
    render(<Banner name="trouble" rank={BANNER_RANK.trouble} />);
    expect(document.querySelector("[data-app-banner]")!.className).toContain("[&>*]:pl-[max(1rem,var(--sa-left))]");
  });
});

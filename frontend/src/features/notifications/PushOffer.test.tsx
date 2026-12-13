import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mayOffer, notNow, PushOffer } from "./PushOffer";

const state = vi.hoisted(() => ({ push: "off", presence: "ONLINE", keyboard: false }));
vi.mock("@/shared/lib/useOnScreenKeyboard", () => ({ useOnScreenKeyboard: () => state.keyboard }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "u1" } }) }));
vi.mock("@/features/presence", () => ({ useMyPresence: () => ({ state: state.presence }) }));
vi.mock("./push", () => ({
  usePushState: () => ({ data: state.push }), useOnline: () => true, useTurnOnPush: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("./PushSettings", () => ({ InstallGuide: () => <p>Add Clubroom to your Home Screen</p>, sayOutcome: vi.fn() }));
vi.mock("./QuietHours", () => ({ useQuietHoursOffer: () => vi.fn() }));

const DAY = 86_400_000;
const offer = () => render(
  <QueryClientProvider client={new QueryClient()}><PushOffer moment="messages" text="Get a notification when Carol replies?" /></QueryClientProvider>,
);

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); state.push = "off"; state.presence = "ONLINE"; state.keyboard = false; });
afterEach(cleanup);

describe("PushOffer (PU-1)", () => {
  it("steps aside while the on-screen keyboard is up, and comes back after (F345-2)", () => {
    state.keyboard = true;
    const view = offer();
    expect(screen.queryByRole("region", { name: "Notification offer" })).toBeNull();
    state.keyboard = false;
    view.rerender(<QueryClientProvider client={new QueryClient()}><PushOffer moment="messages" text="Get a notification when Carol replies?" /></QueryClientProvider>);
    expect(screen.getByRole("region", { name: "Notification offer" })).toBeTruthy();
  });

  it("offers once per moment, as a region that doesn't take focus", () => {
    offer();
    expect(screen.getByRole("region", { name: "Notification offer" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
    cleanup();
    offer();
    expect(screen.queryByRole("region", { name: "Notification offer" })).toBeNull();   // shown already
  });

  it("never offers while Busy, when push is on or blocked, or in the first session", () => {
    state.presence = "BUSY";
    offer();
    expect(screen.queryByRole("region")).toBeNull();
    cleanup();
    state.presence = "ONLINE";
    for (const push of ["on", "blocked", "unsupported"]) {
      state.push = push;
      offer();
      expect(screen.queryByRole("region")).toBeNull();
      cleanup();
    }
    sessionStorage.setItem("clubroom.firstSession", "1");
    expect(mayOffer("u1", "events")).toBe(false);
  });

  it("Not now snoozes every card for 14 days, and the third stops them for good", () => {
    offer();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region")).toBeNull();
    const now = Date.now();
    expect(mayOffer("u1", "events", now + 13 * DAY)).toBe(false);
    expect(mayOffer("u1", "events", now + 15 * DAY)).toBe(true);
    notNow("u1"); notNow("u1");
    expect(mayOffer("u1", "events", now + 100 * DAY)).toBe(false);
  });

  it("on iPhone in the browser, Turn on opens the Home Screen guide (PU-2)", () => {
    state.push = "install";
    offer();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(screen.getByText("Add Clubroom to your Home Screen")).toBeTruthy();
  });

  it("says the offer once, politely, without taking focus, and gives focus back after Not now (KJ-1, KJ-2)", async () => {
    const returnFocus = vi.fn();
    const before = document.activeElement;
    render(<QueryClientProvider client={new QueryClient()}>
      <PushOffer moment="messages" text="Get a notification when Carol replies?" returnFocus={returnFocus}
                 spoken="Get a notification when Carol replies? Turn on is just above the message box." />
    </QueryClientProvider>);
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe("");                                   // there first, then filled: read once
    await vi.waitFor(() => expect(live?.textContent).toBe("Get a notification when Carol replies? Turn on is just above the message box."));
    expect(document.activeElement).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(returnFocus).toHaveBeenCalled();
    expect(live?.textContent).toBe("");
  });

  it("isn't said while the phone keyboard hides it, and is said once it shows (PC-2)", async () => {
    state.keyboard = true;
    const client = new QueryClient();
    // a new element each time: rerendering the same one lets React skip PushOffer, which then never reads the keyboard
    const el = () => <QueryClientProvider client={client}>
      <PushOffer moment="messages" text="Get a notification when Carol replies?" spoken="Spoken." />
    </QueryClientProvider>;
    const view = render(el());
    const live = () => document.querySelector('[aria-live="polite"]');
    await new Promise((r) => setTimeout(r, 250));
    expect(live()?.textContent).toBe("");
    state.keyboard = false;
    view.rerender(el());
    await vi.waitFor(() => expect(live()?.textContent).toBe("Spoken."));
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { QuietHoursCard, useQuietHoursOffer } from "./QuietHours";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

// the server keeps what's saved: a PUT changes what the next GET reads (F345-5 reads it again after each save)
let stored: Record<string, unknown> = {};
let devices: unknown[] = [{ id: "d1" }];
const settings = (quietHours?: object) => {
  stored = { showMessageText: true, quietHours };
  vi.mocked(api.GET).mockImplementation((async (path: string) =>
    ({ data: path === "/api/me/push-subscriptions" ? devices : { ...stored } })) as never);
};
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const LISBON = { timeZone: "Europe/Lisbon" };

beforeEach(() => {
  localStorage.clear();
  devices = [{ id: "d1" }];
  vi.mocked(api.PUT).mockImplementation(async (_path, init) => {
    stored = { ...stored, ...(init as { body: object }).body };
    return { data: {} } as never;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("Quiet hours in Settings (QH-1, #1315)", () => {
  it("shows no card and makes no offer while the server doesn't keep quiet hours (#1315)", async () => {
    settings(undefined);                                                    // a server from before #1315's backend
    wrap(<QuietHoursCard />);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByRole("heading", { name: "Quiet hours" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Pause push at night/ })).toBeNull();
  });

  it("is off by default, says what still comes through, and turns on at 23:00 to 08:00, Lisbon time", async () => {
    settings({ enabled: false, from: "23:00", to: "08:00", timeZone: "Europe/Lisbon" });   // the server's default
    wrap(<QuietHoursCard />);
    expect(await screen.findByRole("heading", { name: "Quiet hours" })).toBeTruthy();
    const toggle = await screen.findByRole("switch", { name: /Pause push at night/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Phone notifications and sounds wait until quiet hours end\. Emails still arrive, everything still shows in the\s+bell, and security notices still come through\./)).toBeTruthy();
    expect(screen.queryByLabelText("Quiet hours start")).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "08:00", ...LISBON } } }));
    expect((screen.getByLabelText("Quiet hours start") as HTMLInputElement).value).toBe("23:00");
    expect((screen.getByLabelText("Quiet hours end") as HTMLInputElement).value).toBe("08:00");
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Saved."));
  });

  it("saves a changed time, and only a whole one", async () => {
    settings({ enabled: true, from: "23:00", to: "08:00", ...LISBON });
    wrap(<QuietHoursCard />);
    const end = await screen.findByLabelText("Quiet hours end");
    fireEvent.change(end, { target: { value: "07:3" } });
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(end, { target: { value: "07:30" } });
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "07:30", ...LISBON } } }));
  });

  it("says a start and end at the same time at the field, and saves nothing", async () => {
    settings({ enabled: true, from: "23:00", to: "08:00", ...LISBON });
    wrap(<QuietHoursCard />);
    fireEvent.change(await screen.findByLabelText("Quiet hours end"), { target: { value: "23:00" } });
    expect(screen.getByRole("alert").textContent).toBe("Pick a start and an end, like 23:00 and 08:00. They can't be the same time.");
    expect(screen.getByLabelText("Quiet hours end").getAttribute("aria-invalid")).toBe("true");
    expect(api.PUT).not.toHaveBeenCalled();
  });

  it("puts the switch back and says so when it can't save", async () => {
    settings({ enabled: false, from: "23:00", to: "08:00", ...LISBON });
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(500, { status: 500 }));
    wrap(<QuietHoursCard />);
    fireEvent.click(await screen.findByRole("switch", { name: /Pause push at night/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save quiet hours. Try again."));
    await waitFor(() => expect(screen.getByRole("switch", { name: /Pause push at night/ }).getAttribute("aria-checked")).toBe("false"));
  });

  it("says it applies once a device has push on, when none has", async () => {
    devices = [];
    settings({ enabled: false, from: "23:00", to: "08:00", ...LISBON });
    wrap(<QuietHoursCard />);
    expect(await screen.findByText("Applies once a device has push on.")).toBeTruthy();
  });

  it("offline, says so and changes nothing", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    settings({ enabled: false, from: "23:00", to: "08:00", ...LISBON });
    wrap(<QuietHoursCard />);
    const toggle = await screen.findByRole("switch", { name: /Pause push at night/ });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("You're offline.")).toBeTruthy();
    fireEvent.click(toggle);
    expect(api.PUT).not.toHaveBeenCalled();
  });
});

describe("the offer after turning push on (QH-1)", () => {
  function Offer() {
    const offer = useQuietHoursOffer();
    return <button type="button" onClick={() => void offer()}>push turned on</button>;
  }

  it("asks once, and Turn on saves 23:00 to 08:00", async () => {
    settings({ enabled: false, from: "23:00", to: "08:00", ...LISBON });
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00",
      expect.objectContaining({ action: expect.objectContaining({ label: "Turn on" }), cancel: expect.objectContaining({ label: "Not now" }) })));
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "08:00", ...LISBON } } }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Quiet hours are on, 23:00 to 08:00. Change them in Settings › Notifications."));

    vi.mocked(toast).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00", expect.anything());   // never again
  });

  it("doesn't ask while the server doesn't keep quiet hours, and still asks once it does (#1315)", async () => {
    settings(undefined);
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00", expect.anything());
    cleanup();
    settings({ enabled: false, from: "23:00", to: "08:00", ...LISBON });     // the backend arrives: the offer wasn't spent
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00", expect.anything()));
  });

  it("doesn't ask when quiet hours are already on", async () => {
    settings({ enabled: true, from: "22:00", to: "07:00", ...LISBON });
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalled();
  });
});

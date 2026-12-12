import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { PeopleButton } from "./PeopleButton";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => { cleanup(); localStorage.clear(); });

function show(received: unknown[]) {
  vi.mocked(api.GET).mockResolvedValue({ data: { received, sent: [] } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><PeopleButton /></TestRouter></QueryClientProvider>);
}

describe("PeopleButton (PM-3, E59-S12)", () => {
  it("opens Requests with the waiting ones counted, and Friends without", async () => {
    show([{ id: "r1" }, { id: "r2" }]);
    const people = await screen.findByRole("link", { name: "People, 2 friend requests" });
    expect(people.getAttribute("href")).toBe("/people/requests");
    expect(people.textContent).toBe("People2");
    cleanup();
    show([]);
    expect((await screen.findByRole("link", { name: "People" })).getAttribute("href")).toBe("/people");
  });

  it("ends Community's People-moved note when used (PM-7)", async () => {
    localStorage.setItem("people-moved-hint", String(Date.now()));
    show([]);
    fireEvent.click(await screen.findByRole("link", { name: "People" }));
    expect(localStorage.getItem("people-moved-hint")).toBe("done");
  });
});

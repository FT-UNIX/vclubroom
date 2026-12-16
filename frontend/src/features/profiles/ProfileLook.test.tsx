import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ACCENTS, accentOf } from "./accents";
import { ProfileLookForm } from "./ProfileLookForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/media", () => ({ MediaPicker: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Profile look (E32-S09)", () => {
  it("picks an accent and saves by accent name, keeping the saved links", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { accent: "slate", links: [{ label: "GitHub", url: "https://github.com/me" }] } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { accent: "teal", links: [] } } as never);
    render(<QueryClientProvider client={new QueryClient()}><ProfileLookForm userId="me" /></QueryClientProvider>);

    await waitFor(() => expect((screen.getByRole("button", { name: "Save look" }) as HTMLButtonElement).disabled).toBe(true));   // R7B-6: nothing changed yet
    const teal = await screen.findByRole("button", { name: "Teal" });
    fireEvent.click(teal);
    // #1814 (FC-3): the chosen one carries a check and a border, not only a ring (forced colours drop box-shadows)
    expect(teal.getAttribute("aria-pressed")).toBe("true");
    expect(teal.querySelector("svg")).not.toBeNull();
    expect(teal.className.split(" ")).toContain("border-2");
    expect(screen.getByRole("button", { name: "Slate" }).querySelector("svg")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save look" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/look", { body: expect.objectContaining({
      accent: "teal", links: [{ label: "GitHub", url: "https://github.com/me" }] }) }));
  });

  it("falls back to slate for unknown or missing accents", () => {
    expect(accentOf(undefined)).toBe(ACCENTS.slate);
    expect(accentOf("neon")).toBe(ACCENTS.slate);
    expect(accentOf("duck").fill).toBe("#8A6400");
  });
});

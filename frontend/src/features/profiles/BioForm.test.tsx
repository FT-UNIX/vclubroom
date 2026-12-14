import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { BioForm } from "./BioForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BioForm", () => {
  it("starts from my bio, counts characters and saves", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { person: { login: "ada", bio: "Old bio" }, clubs: [] } } as never);
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><BioForm login="ada" /></TestRouter></QueryClientProvider>);

    const field = await screen.findByDisplayValue("Old bio");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);                     // nothing changed yet
    fireEvent.change(field, { target: { value: "x".repeat(501) } });
    expect(screen.getAllByText("1 character over").length).toBeGreaterThan(0);   // PP-1: never "501 / 500"
    expect(screen.queryByText("501 / 500")).toBeNull();
    fireEvent.click(save);                                                // enabled: says why instead of sending
    expect(screen.getByText("Use 500 characters or fewer. You're 1 over.")).toBeTruthy();   // PT-31
    expect(document.activeElement).toBe(field);
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "Chess and climbing." } });
    fireEvent.click(save);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/profile", { body: { bio: "Chess and climbing." } }));
  });
});

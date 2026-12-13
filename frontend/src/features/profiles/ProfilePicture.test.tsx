import { TestRouter } from "@/shared/navigation/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ProfilePictureForm } from "./ProfilePictureForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "me", login: "ana", displayName: "Ana Lopes" } }) }));
// the real limits (#1370: IMAGE_ACCEPT, PICTURE_HINT and the checks), only the upload mocked
vi.mock("@/features/media", async () => ({ ...(await vi.importActual<typeof import("@/features/media/limits")>("@/features/media/limits")), uploadMedia: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderWith(picture: object) {
  vi.mocked(api.GET).mockResolvedValue({ data: picture } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><ProfilePictureForm /></TestRouter></QueryClientProvider>);
}

describe("profile picture (E42-S01)", () => {
  it("shows where the picture comes from and only the choices that make sense", async () => {
    renderWith({ source: "FORTY_TWO", url: "https://cdn/42.jpg", fortyTwoUrl: "https://cdn/42.jpg", uploadedUrl: "https://media/up.png" });
    expect(await screen.findByText("From your 42 profile")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Change picture/ }));
    expect(await screen.findByRole("menuitem", { name: "Upload a picture" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Use my uploaded picture" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete uploaded picture…" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Use my 42 picture" })).toBeNull();          // it's the one showing
  });

  it("Remove picture switches to initials", async () => {
    renderWith({ source: "UPLOAD", url: "https://media/up.png", uploadedUrl: "https://media/up.png" });
    vi.mocked(api.PUT).mockResolvedValue({ data: { source: "INITIALS", uploadedUrl: "https://media/up.png" } } as never);
    fireEvent.click(await screen.findByRole("button", { name: "Remove picture" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/picture", { body: { source: "INITIALS" } }));
    expect(await screen.findByText("Initials")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove picture" })).toBeNull();
    const [text, options] = vi.mocked(toast).mock.calls[0]! as unknown as [string, { action: { label: string; onClick: () => void } }];
    expect(text).toBe("Picture removed.");
    options.action.onClick();                                                                   // Undo: back to the upload
    await waitFor(() => expect(api.PUT).toHaveBeenLastCalledWith("/api/me/picture", { body: { source: "UPLOAD" } }));
  });

  it("people without 42 or an upload only get to upload, and a chosen file opens the crop dialog", async () => {
    renderWith({ source: "INITIALS" });
    fireEvent.click(await screen.findByRole("button", { name: /Change picture/ }));
    expect(await screen.findByRole("menuitem", { name: "Upload a picture" })).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Picture file"), { target: { files: [new File(["x"], "me.png", { type: "image/png" })] } });
    expect(await screen.findByRole("heading", { name: "Crop your picture" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Zoom" })).toBeTruthy();
  });
});

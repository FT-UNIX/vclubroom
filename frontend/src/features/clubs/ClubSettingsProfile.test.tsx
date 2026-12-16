import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadMedia } from "@/features/media";
import { api } from "@/shared/api/client";
import { ClubSettingsProfile } from "./ClubSettingsProfile";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PATCH: vi.fn(), PUT: vi.fn() } }));
// the real limits (#1370: IMAGE_ACCEPT, PICTURE_HINT and the checks), only the upload mocked
vi.mock("@/features/media", async () => ({ ...(await vi.importActual<typeof import("@/features/media/limits")>("@/features/media/limits")), uploadMedia: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const club = vi.hoisted(() => ({ status: "ACTIVE" }));
vi.mock("./currentClub", () => ({
  useCurrentClub: () => ({
    id: "c1", slug: "photo-club", name: "Photo Club", tagline: "Golden hour", category: "Arts", description: "Walks",
    tags: ["photography"], status: club.status, joinPolicy: "APPROVAL",
  }),
}));

beforeEach(() => {
  vi.mocked(api.GET).mockResolvedValue({ data: ["Arts", "Games"] } as never);         // categories
  vi.mocked(api.PATCH).mockResolvedValue({ data: {} } as never);
  URL.createObjectURL = vi.fn(() => "blob:preview");                                 // not in jsdom
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  club.status = "ACTIVE";
});

function renderProfile() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/c/photo-club/settings/profile"><ClubSettingsProfile /></TestRouter></QueryClientProvider>);
}

describe("ClubSettingsProfile", () => {
  it("while waiting for approval offers only the picture, banner and description, with Save busy, not disabled (OC-1, #1475)", async () => {
    club.status = "PENDING_APPROVAL";
    renderProfile();
    expect(await screen.findByLabelText("Description (optional)")).toBeTruthy();
    for (const label of ["Name", "Tagline (optional)", "Category", "Tags (optional)"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByText(/change it under Address below/)).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Who can join" })).toBeNull();
    expect(screen.getByRole("button", { name: /Save changes/ }).hasAttribute("disabled")).toBe(false);
  });

  it("sends only what changed, with who can join a choice inside the form (R7B-17, #1465)", async () => {
    renderProfile();
    const tagline = await screen.findByLabelText("Tagline (optional)");
    expect((tagline as HTMLInputElement).value).toBe("Golden hour");

    fireEvent.change(tagline, { target: { value: "Every season" } });
    const choice = screen.getByRole("radiogroup", { name: "Who can join" });
    fireEvent.click(within(choice).getByRole("radio", { name: /Anyone, with one click/ }));
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/Saving this also lets in/)).toBeNull();      // nobody waiting: no line about them
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/clubs/{clubId}",
      { params: { path: { clubId: "c1" } }, body: { tagline: "Every season", joinPolicy: "OPEN" } }));
    expect(toast.success).toHaveBeenCalledWith("Club profile saved.");
  });

  it("asks first when Anyone would let in the people waiting, naming how many (GA-2, R7B-17)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve(
      path.includes("membership") ? { data: { member: true, owner: true, permissions: ["MEMBER_APPROVE"] } }
        : path.includes("join-requests") ? { data: [{ id: "r1" }, { id: "r2" }, { id: "r3" }] } : { data: ["Arts", "Games"] })) as never);
    renderProfile();
    const choice = await screen.findByRole("radiogroup", { name: "Who can join" });
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.some((call) => String((call as unknown[])[0]).includes("join-requests"))).toBe(true));
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(within(choice).getByRole("radio", { name: /Anyone, with one click/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("Saving this also lets in the 3 people waiting.")).toBeTruthy();   // only while people wait
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Let the 3 people waiting in?" })).toBeTruthy();
    expect(within(dialog).getByText(/^Saving lets them join .*Photo Club.* now\.$/)).toBeTruthy();
    expect(api.PATCH).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and let them in" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/clubs/{clubId}",
      { params: { path: { clubId: "c1" } }, body: { joinPolicy: "OPEN" } }));
    expect(toast.success).toHaveBeenCalledWith("Club profile saved.");
  });

  it("saves once when Save is pressed twice while the club rules still load", async () => {
    renderProfile();
    fireEvent.change(await screen.findByLabelText("Tagline (optional)"), { target: { value: "Every season" } });
    const save = screen.getByRole("button", { name: "Save changes" });
    fireEvent.click(save);
    fireEvent.click(save);                                       // the first Save still waits for zod
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(api.PATCH).toHaveBeenCalledTimes(1);
  });

  it("checks the form with the club rules, loaded on first use (#744), and sends nothing that breaks them", async () => {
    renderProfile();
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Ph" } });
    fireEvent.blur(name);
    expect(screen.queryByText("Use at least 3 characters.")).toBeNull();          // FM-4 (#1355): nothing before Save
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Use at least 3 characters.")).toBeTruthy();
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("uploads a new avatar at once and attaches it on save", async () => {
    vi.mocked(uploadMedia).mockResolvedValue("m1");
    renderProfile();

    const image = new File(["png"], "logo.png", { type: "image/png" });
    fireEvent.change(await screen.findByLabelText("Avatar file"), { target: { files: [image] } });
    expect(await screen.findByText("New avatar ready: save to use it.")).toBeTruthy();
    expect(uploadMedia).toHaveBeenCalledWith(image, "CLUB_AVATAR", expect.any(Function));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/clubs/{clubId}",
      { params: { path: { clubId: "c1" } }, body: { avatarMediaId: "m1" } }));
  });

  it("changes the address (E04-S05), refusing what isn't a valid address", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { slug: "photo-walks" } } as never);
    renderProfile();
    const address = await screen.findByLabelText("Club address");
    const button = screen.getByRole("button", { name: "Change address" });
    fireEvent.change(address, { target: { value: "Photo_Walks" } });
    expect(screen.getByText("Use 3 to 40 lowercase letters, digits and hyphens, not starting or ending with a hyphen.")).toBeTruthy();
    fireEvent.click(button);                                                         // #1702: pressable, the rule stays
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(address, { target: { value: "photo-walks" } });
    fireEvent.click(button);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/clubs/{clubId}/slug", { params: { path: { clubId: "c1" } }, body: { slug: "photo-walks" } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Address changed. Old links still work."));
  });
});

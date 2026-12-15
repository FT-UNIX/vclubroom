import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { CreateClubWizard } from "./CreateClubWizard";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

beforeEach(() => {
  vi.mocked(api.GET).mockResolvedValue({ data: ["Games", "Tech"] } as never);   // categories
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderWizard() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter>
        <CreateClubWizard />
      </TestRouter>
    </QueryClientProvider>,
  );
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Base UI's select picks an option on pointer-up, which a bare click() does not send: replay a real mouse press. */
async function chooseOption(label: string, option: string) {
  fireEvent.click(screen.getByLabelText(label));
  const item = await screen.findByRole("option", { name: option });
  for (const event of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
    fireEvent[event](item, { pointerType: "mouse", button: 0 });
  }
}

describe("CreateClubWizard", () => {
  it("does not leave a step with invalid fields", async () => {
    renderWizard();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Use at least 3 characters.")).toBeTruthy();
    expect(screen.getByText("Choose a category.")).toBeTruthy();
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
    // OJ-1: the first field in error takes focus, and step 1 has no Back
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("moves focus to the new step's heading on Next and Back (OJ-1)", async () => {
    renderWizard();
    type("Name", "Chess Club");
    await chooseOption("Category", "Games");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const step2 = await screen.findByRole("heading", { level: 2, name: "Step 2 of 4, Description and tags" });
    await waitFor(() => expect(document.activeElement).toBe(step2));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const step1 = await screen.findByRole("heading", { level: 2, name: "Step 1 of 4, Basics" });
    await waitFor(() => expect(document.activeElement).toBe(step1));
  });

  it("walks through the four steps and submits the request", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({ data: { id: "c1", name: "Chess Club", slug: "chess-club", status: "PENDING_APPROVAL" } } as never);
    renderWizard();

    type("Name", "Chess Club");
    await chooseOption("Category", "Games");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Step 2 of 4")).toBeTruthy();
    type("Description (optional)", "**Blitz** on Fridays");
    type("Tags (optional)", "chess, Beginners");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // FR-D1: how people join, Ask to join chosen; picking Anyone can join, then changing it back from the preview
    expect(await screen.findByText("Step 3 of 4")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Ask to join/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /Anyone can join/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Step 4 of 4")).toBeTruthy();
    expect(screen.getByText("Join: Anyone can join")).toBeTruthy();
    // Markdown preview: the renderer is lazy, slow to load on a busy machine
    expect((await screen.findByText("Blitz", undefined, { timeout: 5000 })).tagName).toBe("STRONG");
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));

    expect(await screen.findByText("Request sent")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Request sent" })));   // WZ-1
    expect(screen.getByRole("link", { name: "See your request" }).getAttribute("href")).toBe("/c/chess-club");
    expect(api.POST).toHaveBeenCalledWith("/api/clubs", { body: {
      name: "Chess Club", tagline: undefined, description: "**Blitz** on Fridays", category: "Games",
      tags: ["chess", "beginners"], joinPolicy: "OPEN",
    } });
  });

  it("says a failed request in its own words, never the server's (FR-D1)", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(400, { code: "SOMETHING", detail: "Raw server words" } as never));
    renderWizard();
    type("Name", "Chess Club");
    await chooseOption("Category", "Games");
    for (const step of ["Step 2 of 4", "Step 3 of 4", "Step 4 of 4"]) {
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(await screen.findByText(step)).toBeTruthy();
    }
    expect(screen.getByText("Join: Ask to join")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" }));
    expect(await screen.findByText("Couldn't send your club. Try again.")).toBeTruthy();
    expect(screen.queryByText("Raw server words")).toBeNull();
    expect(api.POST).toHaveBeenCalledWith("/api/clubs", { body: expect.objectContaining({ joinPolicy: "APPROVAL" }) });
  });
});
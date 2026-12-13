import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadForUpdate } from "@/shared/lib/useAppUpdate";
import { CommunityRoom } from "./LazyCommunityRoom";

vi.mock("./CommunityRoom", () => { throw new TypeError("Failed to fetch dynamically imported module"); });
vi.mock("@/shared/lib/appUpdate", () => ({ noteStaleCode: vi.fn() }));
vi.mock("@/shared/lib/useAppUpdate", () => ({ reloadForUpdate: vi.fn() }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Community chat, loaded when picked (F465-2)", () => {
  it("is heard as loading, then says it couldn't load the chat, with Try again", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { container } = render(<CommunityRoom topic={{ id: "t1", slug: "general", name: "General" } as never} />);
    expect(container.querySelector("[aria-busy='true']")?.textContent).toBe("Loading the chat");
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the chat.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("after a deploy, says Clubroom was updated, with Reload (F481-2)", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    render(<CommunityRoom topic={{ id: "t1", slug: "general", name: "General" } as never} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Clubroom was updated. Reload to see the chat.");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reloadForUpdate).toHaveBeenCalled();
  });
});

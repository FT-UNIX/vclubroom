import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clubExists, currentSlug, forgetClubs, knownSlug, learnClub } from "./club-exists";

const ID = "5f0c1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
const fetchMock = vi.fn();

beforeEach(() => {
  forgetClubs();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });

describe("a club's address, for the proxy (#821)", () => {
  it("gives the address now for an old one, asking the public API once a minute", async () => {
    fetchMock.mockResolvedValue(answer(200, { slug: "photo-walks", name: "Photo Walks" }));
    expect(await currentSlug("photo-club")).toBe("photo-walks");
    expect(await currentSlug("photo-club")).toBe("photo-walks");
    expect(await clubExists("photo-club")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/public\/clubs\/photo-club$/);
  });

  it("knows nothing of a club that isn't public, and says nothing when the API doesn't answer", async () => {
    fetchMock.mockResolvedValueOnce(answer(404));
    expect(await currentSlug("waiting-club")).toBeUndefined();
    expect(await clubExists("waiting-club")).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await currentSlug("other-club")).toBeUndefined();
    expect(await clubExists("other-club")).toBe(true);                 // the page decides
  });

  it("learns from a club page: an active club under its id, its address and the one asked, with no request", async () => {
    learnClub("photo-club", { id: ID, slug: "photo-walks", status: "ACTIVE" });
    expect(knownSlug(ID)).toBe("photo-walks");
    expect(await currentSlug("photo-club")).toBe("photo-walks");
    expect(await currentSlug("photo-walks")).toBe("photo-walks");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never learns a club waiting for approval, so no visitor finds its address", () => {
    learnClub(ID, { id: ID, slug: "secret-plans", status: "PENDING_APPROVAL" });
    expect(knownSlug(ID)).toBeUndefined();
    expect(knownSlug("secret-plans")).toBeUndefined();
  });

  it("forgets everything after an edit, and a kept answer ages out", async () => {
    vi.useFakeTimers();
    try {
      learnClub("photo-club", { id: ID, slug: "photo-walks", status: "ACTIVE" });
      forgetClubs();
      expect(knownSlug(ID)).toBeUndefined();
      learnClub("photo-club", { id: ID, slug: "photo-walks", status: "ACTIVE" });
      vi.advanceTimersByTime(61_000);
      expect(knownSlug(ID)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

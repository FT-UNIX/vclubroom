import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clubExists, forgetClubs, knownSlug, movedTo, ownAddress, publicClubAt } from "./club-exists";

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
  it("sends an old address to the one the public API gives, asking once a minute, and learns the club's id", async () => {
    fetchMock.mockResolvedValue(answer(200, { clubId: ID, slug: "photo-walks", name: "Photo Walks" }));
    expect(await movedTo("photo-club")).toBe("photo-walks");
    expect(await movedTo("photo-club")).toBe("photo-walks");
    expect(await clubExists("photo-club")).toBe(true);
    expect(knownSlug(ID)).toBe("photo-walks");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/public\/clubs\/photo-club$/);
  });

  it("leaves a current address alone, and knows nothing when the club isn't public or the API doesn't answer", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { clubId: ID, slug: "photo-walks" }));
    expect(await movedTo("photo-walks")).toBeUndefined();
    fetchMock.mockResolvedValueOnce(answer(404));
    expect(await movedTo("waiting-club")).toBeUndefined();
    expect(await clubExists("waiting-club")).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await movedTo("other-club")).toBeUndefined();
    expect(await clubExists("other-club")).toBe(true);                 // the page decides
  });

  it("a club's own address wins over an old one another club once had", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { clubId: ID, slug: "robots-and-more" }));   // A left "robotics"
    expect(await movedTo("robotics")).toBe("robots-and-more");
    ownAddress("robotics");                                            // B's page: "robotics" is B's own now
    expect(await movedTo("robotics")).toBeUndefined();
  });

  it("learns nothing a visitor couldn't from a member's club page: not existence, not an id", async () => {
    ownAddress("hidden-club");                                         // a member saw it; visitors may not (E55)
    fetchMock.mockResolvedValueOnce(answer(404));
    expect(await clubExists("hidden-club")).toBe(false);               // still asked publicly, still a 404
    expect(knownSlug(ID)).toBeUndefined();
  });

  it("forgets everything after an edit, and a kept answer ages out", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValue(answer(200, { clubId: ID, slug: "photo-walks" }));
      await movedTo("photo-club");
      forgetClubs();
      expect(knownSlug(ID)).toBeUndefined();
      await movedTo("photo-club");
      vi.advanceTimersByTime(61_000);
      expect(knownSlug(ID)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks with the visitor's address, for the API's per-address limit (#1467)", async () => {
    fetchMock.mockResolvedValue(answer(404));
    await movedTo("some-club", { "cf-connecting-ip": "203.0.113.7" });
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ "cf-connecting-ip": "203.0.113.7" });
  });

describe("a public club for a member's link opened logged out (UXW-68)", () => {
  it("gives its address now only when the API says it's public; none when missing or not answering", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { clubId: ID, slug: "photo-walks" }));
    expect(await publicClubAt("photo-club")).toBe("photo-walks");
    fetchMock.mockResolvedValueOnce(answer(404));
    expect(await publicClubAt("hidden")).toBeUndefined();
    fetchMock.mockResolvedValueOnce(answer(500));
    expect(await publicClubAt("down")).toBeUndefined();
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await publicClubAt("unreachable")).toBeUndefined();
  });
});
});

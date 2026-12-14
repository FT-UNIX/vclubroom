import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inviteMetadata } from "./invite-preview";

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => { vi.unstubAllGlobals(); fetchMock.mockReset(); });

const answer = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });
const club = { name: "Board Games Night", slug: "board-games", pictureUrl: null, tagline: null, memberCount: 48 };

/** #1128, DV2-10: an invite link's preview, the same as the backend's preview head. */
describe("inviteMetadata", () => {
  it("names a visible club, with its tagline or a line and the count from 10 members", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { state: "ACTIVE", club }));
    const meta = await inviteMetadata("tok");
    expect(meta.title).toBe("Board Games Night on Clubroom");
    expect(meta.description).toBe("Join Board Games Night, a club at 42 Lisboa. 48 members.");
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/public\/invites\/tok$/);

    fetchMock.mockResolvedValueOnce(answer(200, { state: "ACTIVE", club: { ...club, memberCount: null, tagline: "Dice and friends." } }));
    expect((await inviteMetadata("tok")).description).toBe("Dice and friends.");
  });

  it("says a pending club opens soon and an archived one isn't taking members", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { state: "PENDING", club }));
    expect((await inviteMetadata("tok")).description).toBe("Board Games Night is moving to Clubroom. Opens soon.");
    fetchMock.mockResolvedValueOnce(answer(200, { state: "ARCHIVED", club }));
    expect((await inviteMetadata("tok")).description).toBe("Board Games Night was archived, so it isn't taking members.");
  });

  it("gives a dead, hidden or unanswered link the neutral card, never the club's name", async () => {
    for (const reply of [answer(200, { state: "UNAVAILABLE", club: null }), answer(404), Promise.reject(new Error("down"))]) {
      fetchMock.mockReturnValueOnce(reply instanceof Promise ? reply : Promise.resolve(reply));
      const meta = await inviteMetadata("tok");
      expect(meta.title).toBe("Clubroom");
      expect(meta.description).toBe("Clubs and events at 42 Lisboa.");
    }
  });

  it("asks with the visitor's address (#1467)", async () => {
    fetchMock.mockResolvedValueOnce(answer(404));
    await inviteMetadata("tok", { "cf-connecting-ip": "203.0.113.7" });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ "cf-connecting-ip": "203.0.113.7" });
  });
});

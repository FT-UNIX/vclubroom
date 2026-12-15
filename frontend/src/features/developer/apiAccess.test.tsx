import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { accessOf } from "./ApiReferencePage";

afterEach(cleanup);
const text = (node: React.ReactNode) => render(<p>{node}</p>).container.textContent;

describe("who can call an endpoint, on the API docs (AP-1, #1700)", () => {
  it("names the token scope and what it covers", () => {
    const { scopes, line } = accessOf("/api/events/{eventId}", { security: [{ session: [] }, { bearer: ["events:read"] }] });
    expect(scopes).toEqual(["events:read"]);
    expect(text(line)).toBe("Token scope: events:read (Events, answers (Going, Maybe, Can't go) and calendars)");
  });

  it("says when no login is needed, and when only Clubroom itself can call it", () => {
    expect(accessOf("/api/public/clubs", {}).line).toBe("No login needed.");
    expect(accessOf("/api/me/password", { security: [{ session: [] }] }).line).toBe("Only from Clubroom itself: personal tokens can't call this.");
  });
});

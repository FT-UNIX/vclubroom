import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readDraft } from "@/shared/chat/placeDrafts";
import { clearSessionEnded, markSessionEnded, useMembersPage } from "./sessionEnded";
import { setSignedInAs } from "./signedInAs";
import { reloadOnSessionEnd } from "./reloadOnSessionEnd";

vi.mock("@/shared/chat/usePendingSends", () => ({
  keepUnsentAsDrafts: (read: (place: string) => string, write: (place: string, body: string) => void) => write("dm-1", ["not sent", read("dm-1")].filter(Boolean).join("\n\n")),
}));

function MembersPage() { useMembersPage(); return null; }

afterEach(() => { cleanup(); clearSessionEnded(); sessionStorage.clear(); setSignedInAs(undefined); });

describe("reloadOnSessionEnd (Next, #1436)", () => {
  it("saves the unsent messages, then sends a members' page to Log in with the way back", () => {
    setSignedInAs("u1");
    window.history.replaceState(null, "", "/messages/dm-1?x=1#m5");
    const go = { assign: vi.fn(), reload: vi.fn() };
    const stop = reloadOnSessionEnd(go);
    render(<MembersPage />);
    markSessionEnded();
    expect(readDraft("dm-1")).toBe("not sent");
    expect(go.assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fmessages%2Fdm-1%3Fx%3D1%23m5");
    expect(go.reload).not.toHaveBeenCalled();
    stop();
  });

  it("just loads a public page again", () => {
    const go = { assign: vi.fn(), reload: vi.fn() };
    const stop = reloadOnSessionEnd(go);
    markSessionEnded();
    expect(go.reload).toHaveBeenCalledTimes(1);
    expect(go.assign).not.toHaveBeenCalled();
    stop();
  });
});

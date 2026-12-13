import { afterEach, describe, expect, it, vi } from "vitest";
import { readDraft, writeDraft } from "@/shared/chat/placeDrafts";
import { logout } from "./logout";

afterEach(() => vi.unstubAllGlobals());

describe("logout (F1359-1, U-190 B)", () => {
  it("keeps the person's drafts: logging back in as them finds the draft again, and nobody else sees it", async () => {
    writeDraft("ana", "c1", "half a thought");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await logout();
    expect(readDraft("bea", "c1")).toBe("");                     // someone else in this tab
    expect(readDraft("ana", "c1")).toBe("half a thought");       // ana, back
  });
});

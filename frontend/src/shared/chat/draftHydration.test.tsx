import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { draftBoxProps, useDraftText, writeDraft } from "./placeDrafts";

function Box() {
  const [body, setBody, read] = useDraftText("c1");
  return <textarea aria-label="Write a message" {...draftBoxProps(read)} value={body} onChange={(e) => setBody(e.target.value)} />;
}

afterEach(() => { sessionStorage.clear(); setSignedInAs(undefined); document.body.innerHTML = ""; });

describe("a draft box in the Next app (HY-2, P1380-1, #1380)", () => {
  it("comes from the server empty, read-only and busy, then gets the draft and turns editable, with no mismatch", async () => {
    setSignedInAs("ada");
    writeDraft("c1", "half a thought");
    const host = document.createElement("div");
    host.innerHTML = renderToString(<Box />);                 // the server can't read this browser's storage
    document.body.append(host);
    const served = host.querySelector("textarea")!;
    expect(served.value).toBe("");
    expect(served.readOnly).toBe(true);                       // nothing typed now is lost when the draft arrives
    expect(served.getAttribute("aria-busy")).toBe("true");

    const recoverable = vi.fn();
    await act(async () => { hydrateRoot(host, <Box />, { onRecoverableError: recoverable }); });
    const box = host.querySelector("textarea")!;
    expect(recoverable).not.toHaveBeenCalled();               // the first client render matched the server's HTML
    expect(box.value).toBe("half a thought");
    expect(box.readOnly).toBe(false);
    expect(box.hasAttribute("aria-busy")).toBe(false);
    expect(sessionStorage.length).toBe(1);                    // the server's empty box never erased the draft
  });
});

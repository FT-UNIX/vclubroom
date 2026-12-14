import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { useDraftText } from "./placeDrafts";

function Box({ place }: { place: string }) {
  const [text, setText] = useDraftText(place);
  return (
    <>
      <textarea aria-label="Text" value={text} onChange={(event) => setText(event.target.value)} />
      <button onClick={() => setText("")}>Sent</button>
    </>
  );
}

beforeEach(() => { sessionStorage.clear(); setSignedInAs("u1"); });
afterEach(() => { cleanup(); setSignedInAs(undefined); });

describe("useDraftText (FUB-1, SO-1)", () => {
  it("keeps a composer's text across a reload, for this person and this place only", () => {
    const first = render(<Box place="post.c1" />);
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Half a post" } });
    first.unmount();                                                        // a reload, as far as the composer knows
    render(<Box place="post.c1" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("Half a post");
    cleanup();
    render(<Box place="post.c2" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("");
    cleanup();
    act(() => setSignedInAs("u2"));                                         // someone else in this tab
    render(<Box place="post.c1" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("");
  });

  it("clears the draft once it's sent", () => {
    const first = render(<Box place="comment.p1" />);
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Nice!" } });
    fireEvent.click(screen.getByRole("button", { name: "Sent" }));
    first.unmount();
    render(<Box place="comment.p1" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("");
  });

  it("follows the composer to another place with that place's own draft", () => {
    const { rerender } = render(<Box place="community.post.t1" />);
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "For topic one" } });
    rerender(<Box place="community.post.t2" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("");
    rerender(<Box place="community.post.t1" />);
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe("For topic one");
  });
});

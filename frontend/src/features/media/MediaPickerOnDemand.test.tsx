import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// deferredBoundary holds the real sonner (the test setup loads it first): watch that one
const { toast } = await vi.importActual<typeof import("sonner")>("sonner");

afterEach(() => {
  cleanup();
  vi.resetModules();
  vi.restoreAllMocks();
});

const photos = [new File(["a"], "a.png", { type: "image/png" }), new File(["b"], "b.jpg", { type: "image/jpeg" })];

/** The stand-in, with the real picker's code still on its way until `arrive`, or failing as a network failure does. */
async function standIn(how: "slow" | "fails") {
  let arrive!: () => void;
  const gate = new Promise<void>((resolve) => { arrive = resolve; });
  const module = await import("./MediaPickerOnDemand");
  module.setPickerImportForTests((how === "fails"
    ? () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/MediaPicker-1.js"))
    : () => gate.then(() => ({ MediaPicker: () => <p>the real picker</p> }))) as never);
  return { MediaPicker: module.MediaPicker, arrive };
}

describe("the media picker on first use (#1692, P1692-1)", () => {
  it("holds the post from the choice until the picker takes over, says what it's adding, and takes no second choice", async () => {
    const { MediaPicker, arrive } = await standIn("slow");
    const onChange = vi.fn();
    render(<MediaPicker purpose="POST_ATTACHMENT" picturesOnly onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: photos } });
    expect(onChange).toHaveBeenCalledWith([], true);                  // Post waits ("Uploading…")
    expect(screen.getByRole("status").textContent).toBe("Adding 2 photos…");
    expect(screen.getByRole("button", { name: /Choose an image/ }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => { arrive(); });
    expect(await screen.findByText("the real picker")).toBeTruthy();
  });

  it("lets go of the post when the picker can't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(toast, "error").mockImplementation(() => "");
    const { MediaPicker } = await standIn("fails");
    const onChange = vi.fn();
    render(<MediaPicker purpose="POST_ATTACHMENT" picturesOnly onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [photos[0]] } });
    expect(screen.getByRole("status").textContent).toBe("Adding 1 photo…");
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([], false));
    expect(screen.getByRole("button", { name: /Choose an image/ }).getAttribute("aria-disabled")).toBeNull();
  });
});

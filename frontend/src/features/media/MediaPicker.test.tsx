import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaPicker } from "./MediaPicker";
import { uploadMedia } from "./uploadMedia";
import { ApiError } from "@/shared/api/errors";

vi.mock("./uploadMedia", async (original) => ({ ...(await original<typeof import("./uploadMedia")>()), uploadMedia: vi.fn() }));

/** An upload that the test advances by hand: progress(p), done(id), fail(message), refuse(error). */
function controllableUpload() {
  const control: { progress: (p: number) => void; done: (id: string) => void; fail: (m: string) => void; refuse: (e: unknown) => void; signal?: AbortSignal } = {} as never;
  vi.mocked(uploadMedia).mockImplementationOnce((_file, _purpose, onProgress, signal) => new Promise((resolve, reject) => {
    control.signal = signal;
    control.progress = (p) => onProgress?.(p);
    control.done = resolve;
    control.fail = (m) => reject(new Error(m));
    control.refuse = reject;
  }));
  return control;
}

const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText("Choose files"), { target: { files } });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(uploadMedia).mockReset();         // an upload a test never started mustn't answer the next test's
});

describe("MediaPicker", () => {
  it("shows each upload's progress and reports the files that are ready", async () => {
    const upload = controllableUpload();
    const onChange = vi.fn();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={onChange} />);

    choose(new File(["v"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([], true));    // uploading
    act(() => upload.progress(40));
    expect(screen.getByRole("progressbar", { name: "Uploading clip.mp4" }).getAttribute("aria-valuenow")).toBe("40");

    await act(async () => upload.done("m1"));
    expect(screen.getByText(/· Uploaded$/)).toBeTruthy();
    expect(onChange).toHaveBeenLastCalledWith(["m1"], false);
  });

  it("refuses files that are too large or of the wrong kind before uploading", () => {
    render(<MediaPicker purpose="CLUB_AVATAR" onChange={vi.fn()} />);

    choose(new File(["v"], "clip.mp4", { type: "video/mp4" }));
    expect(screen.getByRole("alert").textContent?.trim()).toBe("clip.mp4 can't be uploaded here. Use JPG, PNG, GIF or WebP.");   // PT-32
    expect(screen.getByText("JPG, PNG, GIF or WebP, up to 10 MB.")).toBeTruthy();                                  // IV14-4
    const huge = new File(["x"], "huge.png", { type: "image/png" });
    Object.defineProperty(huge, "size", { value: 11 * 1024 * 1024 });
    choose(huge);
    expect(screen.getAllByRole("alert")[1]?.textContent?.trim()).toBe("huge.png is too big. Pictures can be up to 10 MB.");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();       // the file is the problem: nothing to retry
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it("refuses a kind of file the server won't take before sending it (PT-32)", () => {
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} />);
    choose(new File(["a"], "song.flac", { type: "audio/flac" }));
    expect(screen.getByRole("alert").textContent?.trim()).toBe("song.flac can't be uploaded here. Use a picture, video or audio file.");
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it("says the server's refusal in the picker's words, and removes files", async () => {
    const upload = controllableUpload();
    const onChange = vi.fn();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={onChange} />);

    choose(new File(["a"], "song.mp3", { type: "audio/mpeg" }));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalled());
    await act(async () => upload.refuse(new ApiError(415, { status: 415, code: "MEDIA_TYPE_NOT_ALLOWED", detail: "Unsupported file type audio/mpeg" })));
    expect(screen.getByRole("alert").textContent?.trim()).toBe("song.mp3 can't be uploaded here. Use a picture, video or audio file.");

    fireEvent.click(screen.getByRole("button", { name: "Remove song.mp3" }));
    expect(screen.queryByText(/song.mp3/)).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith([], false);
  });

  it("says a failed upload in words, with Try again for that file only (UP-1)", async () => {
    const first = controllableUpload();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} />);
    choose(new File(["v"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(uploadMedia).toHaveBeenCalled());
    await act(async () => first.fail("Upload failed (500)"));
    expect(screen.getByRole("alert").textContent?.trim()).toBe("Couldn't upload. Try again.");
    expect(screen.queryByText(/500/)).toBeNull();
    const again = controllableUpload();
    fireEvent.click(screen.getByRole("button", { name: "Try again: clip.mp4" }));
    expect(uploadMedia).toHaveBeenCalledTimes(2);
    await act(async () => again.done("m2"));
    expect(screen.getByText(/· Uploaded$/)).toBeTruthy();
  });

  it("cancels an upload when its file is removed, and says nothing about it (UP-2)", async () => {
    const upload = controllableUpload();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} />);
    choose(new File(["v"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(upload.signal).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Remove clip.mp4" }));
    expect(upload.signal?.aborted).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("cancels what's still uploading when the picker goes away (UP-2)", async () => {
    const upload = controllableUpload();
    const { unmount } = render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} />);
    choose(new File(["v"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(upload.signal).toBeDefined());
    unmount();
    expect(upload.signal?.aborted).toBe(true);
  });

  it("says a picture with too many pixels is too big to use, with the server's limit and no Try again (#1512)", async () => {
    const pixels = (detail?: string) => new ApiError(422, { status: 422, code: "MEDIA_TOO_MANY_PIXELS", ...(detail ? { detail } : {}) } as never);
    vi.mocked(uploadMedia).mockRejectedValueOnce(pixels("40 megapixels at most for this picture.")).mockRejectedValueOnce(pixels());
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} max={4} />);
    choose(new File(["x"], "huge.png", { type: "image/png" }));
    expect(await screen.findByText("This picture is too big to use. Choose one under 40 megapixels.")).toBeTruthy();
    choose(new File(["x"], "huger.png", { type: "image/png" }));
    expect(await screen.findByText("This picture is too big to use. Choose a smaller one.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Try again/ })).toBeNull();
  });

  it("cuts a long name in the middle, keeping its extension, with the size on its own line (PH-2)", async () => {
    controllableUpload();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={() => {}} />);
    choose(new File(["p"], "IMG_20261214_robotics_workshop_2041.jpg", { type: "image/jpeg" }));
    const name = await screen.findByTitle("IMG_20261214_robotics_workshop_2041.jpg");
    expect(name.querySelector(".truncate")?.textContent).toBe("IMG_20261214_robotics_workshop_");
    expect(name.querySelector(".shrink-0")?.textContent).toBe("2041.jpg");                  // the end and extension stay
    expect(name.querySelector(".sr-only")?.textContent).toBe("IMG_20261214_robotics_workshop_2041.jpg");
    expect(document.querySelector("[data-file-size]")?.textContent).toBe("1 KB");                // never "0.00 MB"
  });

  it("says too many files are waiting under the row, with Remove and no Try again (MEDIA_TOO_MANY_PENDING)", async () => {
    const upload = controllableUpload();
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={() => {}} />);
    choose(new File(["p"], "late.png", { type: "image/png" }));
    act(() => upload.refuse(new ApiError(429, { status: 429, code: "MEDIA_TOO_MANY_PENDING" })));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent?.trim()).toBe("You have too many files waiting to be sent. Send or remove some first, or try again in an hour.");
    expect(alert.className).toContain("col-span-full");
    expect(screen.queryByRole("button", { name: /^Try again/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove late.png" })).toBeTruthy();
  });

  it("says how many files were left out over the limit (#963)", async () => {
    vi.mocked(uploadMedia).mockImplementation(() => new Promise(() => {}));
    render(<MediaPicker purpose="POST_ATTACHMENT" onChange={vi.fn()} max={2} />);
    choose(...["a", "b", "c", "d"].map((n) => new File(["x"], `${n}.png`, { type: "image/png" })));
    expect(await screen.findByText("You can add up to 2 files at a time. 2 were left out.")).toBeTruthy();
  });
});

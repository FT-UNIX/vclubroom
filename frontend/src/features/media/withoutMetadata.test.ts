import { afterEach, describe, expect, it, vi } from "vitest";
import { dropMetadata, withoutMetadata } from "./withoutMetadata";

const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];

/** A JPEG as a phone writes it: JFIF, EXIF with a GPS position and the camera, IPTC, then the image data. */
const photo = new Uint8Array([
  0xff, 0xd8,
  ...segment(0xe0, ascii("JFIF\0\x01\x01")),
  ...segment(0xe1, ascii("Exif\0\0GPS 38.7369N 9.1427W Pixel 9")),
  ...segment(0xed, ascii("Photoshop 3.0\0IPTC Lisbon")),
  ...segment(0xfe, ascii("comment")),
  0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9,
]);
const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

async function read(file: File): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(file);
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("photos lose where and with what they were taken (#1468)", () => {
  it("a JPEG with GPS comes out with none, its picture data whole", async () => {
    const out = await withoutMetadata(new File([photo], "IMG_1234.jpg", { type: "image/jpeg" }));
    const bytes = await read(out);
    expect(text(bytes)).not.toMatch(/Exif|GPS|IPTC|Pixel|comment/);
    expect(text(bytes)).toContain("JFIF");                                  // how to show it stays
    expect(Array.from(bytes.slice(-11))).toEqual([0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9]);
    expect(out.name).toBe("IMG_1234.jpg");
    expect(out.type).toBe("image/jpeg");
  });

  it("draws it upright first, and drops what an encoder still wrote", async () => {
    const close = vi.fn();
    const decode = vi.fn().mockResolvedValue({ width: 4, height: 3, close });
    vi.stubGlobal("createImageBitmap", decode);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done) { done(new Blob([photo], { type: "image/jpeg" })); });
    const file = new File([photo], "IMG_1234.jpg", { type: "image/jpeg" });

    const out = await withoutMetadata(file);
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });   // the EXIF orientation, applied
    expect(drawImage).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(text(await read(out))).not.toMatch(/GPS/);
  });

  it("drops a PNG's EXIF and text chunks", () => {
    const chunk = (name: string, body: number[]) => [0, 0, 0, body.length, ...ascii(name), ...body, 0, 0, 0, 0];
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ...chunk("IHDR", [1, 2, 3]), ...chunk("eXIf", ascii("GPS")), ...chunk("tEXt", ascii("Camera")), ...chunk("IDAT", [9]),
      ...chunk("IEND", [])]);
    const out = text(dropMetadata(png, "image/png"));
    expect(out).not.toMatch(/eXIf|GPS|tEXt|Camera/);
    expect(out).toMatch(/IHDR[\s\S]*IDAT[\s\S]*IEND/);
  });

  it("leaves GIFs and videos as they are", async () => {
    const gif = new File(["GIF89a"], "party.gif", { type: "image/gif" });
    const clip = new File(["mp4"], "clip.mp4", { type: "video/mp4" });
    expect(await withoutMetadata(gif)).toBe(gif);
    expect(await withoutMetadata(clip)).toBe(clip);
  });
});

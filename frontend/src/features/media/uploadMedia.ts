import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { withoutMetadata } from "./withoutMetadata";

export type MediaPurpose = components["schemas"]["CreateUploadRequest"]["purpose"];

/** The proxy refused the bytes as too big (413, #1152): the picker says so in PT-32's words, naming the file. */
export class UploadTooLarge extends Error {
  constructor() {
    super("This file is too big to upload.");
    this.name = "UploadTooLarge";
  }
}

/** UP-2: the upload was cancelled (Remove, the picker closing): nothing to say. */
export const isAborted = (error: unknown) => error instanceof DOMException && error.name === "AbortError";
const aborted = () => new DOMException("The upload was cancelled.", "AbortError");

/** 1) ask for a slot  2) PUT the bytes to storage (presigned, through the proxy)  3) confirm. Returns the mediaId. */
export async function uploadMedia(picked: File, purpose: MediaPurpose,
                                  onProgress?: (percent: number) => void, signal?: AbortSignal,
                                  onPreparing?: (preparing: boolean) => void): Promise<string> {
  // #1468: no GPS or camera data leaves the device; profile pictures and emoji are already redrawn by their dialogs.
  // Drawing a big photo takes a moment: the row says "Preparing…", and Remove stops it
  let file = picked;
  if (purpose !== "PROFILE_PICTURE" && purpose !== "EMOJI") {
    onPreparing?.(true);
    try {
      file = await withoutMetadata(picked, signal);
    } finally {
      onPreparing?.(false);
    }
  }
  // UP-2: a cancelled upload stops at once (a removed 90 MB video stops spending mobile data); what was made of it
  // is left to the orphan cleanup
  if (signal?.aborted) throw aborted();
  const { data: slot } = await api.POST("/api/media/uploads", {
    body: { purpose, fileName: file.name, contentType: file.type, sizeBytes: file.size }, signal,
  });
  if (signal?.aborted) throw aborted();
  if (!slot?.mediaId || !slot.uploadUrl) throw new Error("No upload slot");
  await putWithProgress(slot.uploadUrl, file, slot.headers ?? {}, onProgress, signal);
  await api.POST("/api/media/{mediaId}/complete", { params: { path: { mediaId: slot.mediaId } }, signal });
  return slot.mediaId;
}

function putWithProgress(url: string, file: File, signedHeaders: Record<string, string[]>,
                         onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();               // fetch() has no upload progress events
    const abort = () => xhr.abort();
    signal?.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal?.removeEventListener("abort", abort);
    xhr.onabort = () => reject(aborted());
    xhr.open("PUT", url);
    Object.entries(signedHeaders).forEach(([name, values]) => {
      // Host and Content-Length are signed (#1512) but set by the browser, which refuses to take them from a page
      if (!["host", "content-length"].includes(name.toLowerCase())) xhr.setRequestHeader(name, values.join(","));
    });
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(xhr.status === 413 ? new UploadTooLarge() : new Error(`Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.send(file);
  });
}

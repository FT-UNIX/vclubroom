import { CircleAlertIcon, FileAudioIcon, FileVideoIcon, PaperclipIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, failureLine } from "@/shared/api/errors";
import { Button } from "@/shared/ui/button";
import { ANY_ACCEPT, ANY_HINT, IMAGE_ACCEPT, kindOf, PICTURE_HINT, problemWith, tooBig, wrongType } from "./limits";
import { isAborted, type MediaPurpose, uploadMedia, UploadTooLarge } from "./uploadMedia";
import { isolate } from "@/shared/lib/bidi";

export { kindOf } from "./limits";

const IMAGE_ONLY: MediaPurpose[] = ["CLUB_AVATAR", "CLUB_BANNER", "EVENT_COVER", "PROFILE_BANNER", "GROUP_PICTURE", "EMOJI"];

export interface Item {
  key: string;
  file: File;
  progress: number;
  status: "uploading" | "ready" | "error";
  mediaId?: string;
  error?: string;
  /** UP-1: the upload itself failed (not the file): Try again runs it again. */
  retry?: boolean;
  /** #1468: the photo is being drawn without its metadata, before the upload starts. */
  preparing?: boolean;
  previewUrl?: string;
}

/** UP-1 (PT-32): an upload's failure in words: too big names the file, the rest is failureText's. */
function uploadFailure(error: unknown, file: File, picturesOnly: boolean): string {
  const kind = kindOf(file) ?? "image";
  if (error instanceof UploadTooLarge) return tooBig(file.name, kind);
  return failureLine(error, "upload", { MEDIA_TYPE_NOT_ALLOWED: wrongType(file.name, picturesOnly), MEDIA_TOO_LARGE: tooBig(file.name, kind) });
}

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 ? 2 : 1)} MB`;

/**
 * The uploads behind a picker (E58-S04: the chat composer's paperclip uses it too): each file goes straight to storage
 * with its own progress. onChange gets the IDs of the files that are ready, and whether uploads are still running.
 */
export function useMediaUploads({ purpose, onChange, max, picturesOnly = IMAGE_ONLY.includes(purpose) }: {
  purpose: MediaPurpose; onChange: (mediaIds: string[], uploading: boolean) => void; max: number;
  /** Only pictures (a picker with an image-only accept, or an image-only purpose). */
  picturesOnly?: boolean;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const nextKey = useRef(0);          // not crypto.randomUUID(): it only exists on https or localhost
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });

  // Tell the parent only when the set of ready files, or "still uploading", actually changes.
  const readyKey = items.filter((i) => i.status === "ready").map((i) => i.mediaId).join(",");
  const uploading = items.some((i) => i.status === "uploading");
  useEffect(() => {
    onChangeRef.current(readyKey ? readyKey.split(",") : [], uploading);
  }, [readyKey, uploading]);

  // Free the image previews when the picker goes away, and (UP-2) cancel what's still uploading.
  const previews = useRef<string[]>([]);
  const running = useRef(new Map<string, AbortController>());
  useEffect(() => () => {
    previews.current.forEach((url) => URL.revokeObjectURL(url));
    running.current.forEach((controller) => controller.abort());
  }, []);

  function patch(key: string, change: Partial<Item>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...change } : item)));
  }

  const [leftOut, setLeftOut] = useState<string | null>(null);

  function addFiles(files: FileList | null) {
    const chosen = Array.from(files ?? []);
    const room = Math.max(max - items.length, 0);
    // #963 (phone-tasks.md:187): never drop files silently; say how many didn't fit
    const over = chosen.length - room;
    setLeftOut(over > 0 ? `You can add up to ${max} files at a time. ${over === 1 ? "1 was" : `${over} were`} left out.` : null);
    const added = chosen.slice(0, room).map((file): Item => {
      const problem = problemWith(file, picturesOnly);
      const previewUrl = !problem && kindOf(file) === "image" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(file) : undefined;
      if (previewUrl) previews.current.push(previewUrl);
      return { key: String(nextKey.current++), file, progress: 0, status: problem ? "error" : "uploading", error: problem ?? undefined, previewUrl };
    });
    setItems((current) => [...current, ...added]);
    added.filter((item) => item.status === "uploading").forEach(start);
  }

  function start(item: Item) {
    const controller = new AbortController();
    running.current.set(item.key, controller);
    uploadMedia(item.file, purpose, (progress) => patch(item.key, { progress }), controller.signal,
                (preparing) => patch(item.key, { preparing }))
      .then((mediaId) => patch(item.key, { status: "ready", progress: 100, mediaId }))
      .catch((error: unknown) => {
        if (isAborted(error)) return;                              // removed or closed: nothing to say
        // the file itself can't be used: no Try again (UP-3; #1512's too many pixels too)
        const unusable = error instanceof UploadTooLarge || (error instanceof ApiError && error.code === "MEDIA_TOO_MANY_PIXELS");
        patch(item.key, { status: "error", error: uploadFailure(error, item.file, picturesOnly), retry: !unusable });
      })
      .finally(() => { if (running.current.get(item.key) === controller) running.current.delete(item.key); });
  }

  /** UP-1: one file again; the others carry on. */
  function retry(key: string) {
    const item = items.find((i) => i.key === key);
    if (!item) return;
    patch(key, { status: "uploading", progress: 0, error: undefined, retry: undefined });
    start(item);
  }

  /** UP-2: removing a file while it uploads cancels the upload. */
  function remove(key: string) {
    running.current.get(key)?.abort();
    running.current.delete(key);
    setItems((current) => current.filter((item) => item.key !== key));
  }

  function clear() {
    running.current.forEach((controller) => controller.abort());
    running.current.clear();
    setItems([]);
  }

  return { items, addFiles, remove, retry, clear: () => { setLeftOut(null); clear(); }, full: items.length >= max, leftOut };
}

/**
 * Picks files and uploads each one straight to storage with its own progress bar (08-frontend §11.2).
 * onChange receives the IDs of the files that are ready, and whether uploads are still running
 * (a form should wait for them before submitting).
 */
export function MediaPicker({ purpose, onChange, max = 4, picturesOnly: only, compact = false }: {
  purpose: MediaPurpose;
  onChange: (mediaIds: string[], uploading: boolean) => void;
  max?: number;
  /** IV14-2: pictures only, whatever the purpose allows (a Community post). The accept list follows. */
  picturesOnly?: boolean;
  /** In a toolbar (the Community composer): on phones the button shows only its paperclip (E57-S07). */
  compact?: boolean;
}) {
  const picturesOnly = only ?? IMAGE_ONLY.includes(purpose);
  const { items, addFiles, remove, retry, leftOut } = useMediaUploads({ purpose, onChange, max, picturesOnly });
  const input = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        multiple
        accept={picturesOnly ? IMAGE_ACCEPT : ANY_ACCEPT}
        aria-label="Choose files"
        className="sr-only"
        tabIndex={-1}                                 // the button below is the control; one Tab stop, not two
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";                    // choosing the same file again fires onChange again
        }}
      />
      <Button type="button" variant="outline" size="sm" disabled={items.length >= max} onClick={() => input.current?.click()}>
        <PaperclipIcon aria-hidden="true" />
        <span className={compact ? "max-sm:sr-only" : undefined}>{picturesOnly ? "Choose an image" : "Add photos, videos or audio"}</span>
      </Button>
      {/* IV14-4: the limits before choosing */}
      {!compact && <p className="text-xs text-muted-foreground">{picturesOnly ? PICTURE_HINT : ANY_HINT}</p>}
      {leftOut && <p role="status" className="text-xs text-destructive-ink">{leftOut}</p>}
      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.key} data-file-row className="flex items-center gap-3 rounded-lg border p-2">
              <Thumbnail item={item} />
              <div data-file-text className="min-w-0 flex-1 space-y-1">
                <p data-file-name className="truncate text-sm">
                  {item.file.name} <span data-file-size className="text-muted-foreground">· {megabytes(item.file.size)}</span>
                </p>
                {item.status === "uploading" && item.preparing && <p className="text-xs text-muted-foreground">Preparing…</p>}
                {item.status === "uploading" && !item.preparing && (
                  <div
                    role="progressbar"
                    aria-label={`Uploading ${isolate(item.file.name)}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={item.progress}
                    className="h-1.5 overflow-hidden rounded-full bg-muted"
                  >
                    <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${item.progress}%` }} />
                  </div>
                )}
                {item.status === "ready" && <p className="text-xs text-muted-foreground">Uploaded</p>}
                {item.status === "error" && (
                  // UP-3 (PT-5): the alert icon with the words, in the readable red
                  <p role="alert" className="flex items-start gap-1 text-xs text-destructive-ink">
                    <CircleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" /> {item.error}
                  </p>
                )}
              </div>
              {item.status === "error" && item.retry && (
                <Button type="button" variant="outline" size="sm" aria-label={`Try again: ${isolate(item.file.name)}`} onClick={() => retry(item.key)}>
                  <RotateCwIcon aria-hidden="true" /> Try again
                </Button>
              )}
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${isolate(item.file.name)}`} onClick={() => remove(item.key)}>
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Thumbnail({ item }: { item: Item }) {
  const kind = kindOf(item.file);
  if (item.previewUrl) return <img src={item.previewUrl} alt="" className="size-10 rounded object-cover" />;
  const Icon = kind === "audio" ? FileAudioIcon : FileVideoIcon;
  return (
    <span className="flex size-10 items-center justify-center rounded bg-muted">
      <Icon className="size-5 text-muted-foreground" aria-hidden="true" />
    </span>
  );
}

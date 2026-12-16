import { CircleAlertIcon, FileAudioIcon, FileVideoIcon, PaperclipIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, failureLine } from "@/shared/api/errors";
import { cn } from "cn";
import { Button } from "@/shared/ui/button";
import { ANY_ACCEPT, ANY_HINT, IMAGE_ACCEPT, IMAGE_ONLY, kindOf, PICTURE_HINT, problemWith, tooBig, wrongType } from "./limits";
import { isAborted, type MediaPurpose, uploadMedia, UploadTooLarge } from "./uploadMedia";
import { isolate } from "@/shared/lib/bidi";

export { kindOf } from "./limits";


export interface Item {
  key: string;
  file: File;
  progress: number;
  status: "uploading" | "ready" | "error";
  mediaId?: string;
  error?: string;
  /** UP-1: the upload itself failed (not the file): Try again runs it again. */
  retry?: boolean;
  /** MEDIA_TOO_MANY_PENDING: said under the row at full width, with Remove and no Try again. */
  wide?: boolean;
  /** #1468: the photo is being drawn without its metadata, before the upload starts. */
  preparing?: boolean;
  previewUrl?: string;
}

/** UP-1 (PT-32): an upload's failure in words: too big names the file, the rest is failureText's. */
function uploadFailure(error: unknown, file: File, picturesOnly: boolean): string {
  const kind = kindOf(file) ?? "image";
  if (error instanceof UploadTooLarge) return tooBig(file.name, kind);
  return failureLine(error, "upload", {
    MEDIA_TYPE_NOT_ALLOWED: wrongType(file.name, picturesOnly), MEDIA_TOO_LARGE: tooBig(file.name, kind),
    MEDIA_TOO_MANY_PENDING: TOO_MANY_PENDING,
  });
}

/** failure-copy.md (#1512): the same file fails until earlier ones are sent, removed or expire, so no Try again. */
const TOO_MANY_PENDING = "You have too many files waiting to be sent. Send or remove some first, or try again in an hour.";
const tooManyPending = (error: unknown) => error instanceof ApiError && error.code === "MEDIA_TOO_MANY_PENDING";

/** "12 KB" under 1 MB (rounded up, "1 KB" at the least), then one decimal: "2.4 MB". Never "0.00 MB". */
const megabytes = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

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

  function addFiles(files: FileList | File[] | null) {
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
        const unusable = error instanceof UploadTooLarge || tooManyPending(error) || (error instanceof ApiError && error.code === "MEDIA_TOO_MANY_PIXELS");
        patch(item.key, {
          status: "error", error: uploadFailure(error, item.file, picturesOnly),
          retry: !unusable, wide: tooManyPending(error),
        });
      })
      .finally(() => { if (running.current.get(item.key) === controller) running.current.delete(item.key); });
  }

  /** UP-1: one file again; the others carry on. */
  function retry(key: string) {
    const item = items.find((i) => i.key === key);
    if (!item) return;
    patch(key, { status: "uploading", progress: 0, error: undefined, retry: undefined, wide: undefined });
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
export function MediaPicker({ purpose, onChange, max = 4, picturesOnly: only, compact = false, initialFiles }: {
  purpose: MediaPurpose;
  onChange: (mediaIds: string[], uploading: boolean) => void;
  max?: number;
  /** IV14-2: pictures only, whatever the purpose allows (a Community post). The accept list follows. */
  picturesOnly?: boolean;
  /** In a toolbar (the Community composer): on phones the button shows only its paperclip (E57-S07). */
  compact?: boolean;
  /** #1692: files chosen before this code was here (MediaPickerOnDemand), added once as it appears. */
  initialFiles?: File[];
}) {
  const picturesOnly = only ?? IMAGE_ONLY.includes(purpose);
  const { items, addFiles, remove, retry, leftOut } = useMediaUploads({ purpose, onChange, max, picturesOnly });
  const input = useRef<HTMLInputElement>(null);
  const handedOver = useRef(false);
  useEffect(() => {
    if (handedOver.current || !initialFiles?.length) return;
    handedOver.current = true;
    addFiles(initialFiles);
    input.current?.parentElement?.querySelector<HTMLButtonElement>("button")?.focus();   // focus stays on the button
  }, [initialFiles, addFiles]);

  return (
    // VS-4 (#1758): never wider than its place, so its button and hint wrap there at large text
    <div className="min-w-0 max-w-full space-y-2">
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
      {/* MD-4, VS-4 (#1758): its words wrap at large text instead of running past the card */}
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left" disabled={items.length >= max} onClick={() => input.current?.click()}>
        <PaperclipIcon aria-hidden="true" />
        <span className={compact ? "max-sm:sr-only" : undefined}>{picturesOnly ? "Choose an image" : "Add photos, videos or audio"}</span>
      </Button>
      {/* IV14-4: the limits before choosing */}
      {!compact && <p className="text-xs text-muted-foreground">{picturesOnly ? PICTURE_HINT : ANY_HINT}</p>}
      {leftOut && <p role="status" className="text-xs text-destructive-ink">{leftOut}</p>}
      {items.length > 0 && (
        <ul className="space-y-2">
          {items.map((item) => {
            const failure = item.status === "error" && (
              // UP-3 (PT-5): the alert icon with the words, in the readable red
              <p role="alert" className={cn("flex items-start gap-1 text-xs text-destructive-ink", item.wide && "col-span-full")}>
                <CircleAlertIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" /> {item.error}
              </p>
            );
            const tryAgain = item.status === "error" && item.retry && (
              // under the text on the phone, beside it from sm
              <Button type="button" variant="outline" size="sm" className="col-start-2 row-start-2 justify-self-start sm:col-start-3 sm:row-start-1"
                      aria-label={`Try again: ${isolate(item.file.name)}`} onClick={() => retry(item.key)}>
                <RotateCwIcon aria-hidden="true" /> Try again
              </Button>
            );
            const state = item.status === "uploading" && item.preparing ? "Preparing…" : item.status === "ready" ? "Uploaded" : null;
            return (
              // PH-1 (#1512): on the phone the row stacks: thumbnail, then the name, the size and how it's going, and Try
              // again under them; from sm it's one row. A full-width failure (too many waiting) goes under the row. A grid,
              // so Try again is one button that moves.
              <li key={item.key} data-file-row
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 rounded-lg border p-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:items-center">
                <Thumbnail item={item} />
                <div data-file-text className="col-start-2 row-start-1 min-w-0 space-y-1">
                  <FileName name={item.file.name} />
                  <p className="text-xs text-muted-foreground">
                    <span data-file-size className="whitespace-nowrap">{megabytes(item.file.size)}</span>{state && <> · {state}</>}
                  </p>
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
                  {!item.wide && failure}
                </div>
                {tryAgain}
                <Button type="button" variant="ghost" size="icon" className="col-start-3 row-start-1 sm:col-start-4"
                        aria-label={`Remove ${isolate(item.file.name)}`} onClick={() => remove(item.key)}>
                  <XIcon />
                </Button>
                {item.wide && failure}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * PT-8 (PH-2): a file name cut in the middle, keeping its end and extension ("IMG_20261214…2041.jpg"), on one line; the
 * whole name is its accessible name and title.
 */
export function FileName({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const keep = Math.min(name.length, (dot > 0 ? name.length - dot : 0) + 4);
  return (
    <p data-file-name title={name} className="flex min-w-0 text-sm">
      <span aria-hidden="true" className="truncate">{name.slice(0, name.length - keep)}</span>
      <span aria-hidden="true" className="shrink-0 whitespace-pre">{name.slice(name.length - keep)}</span>
      <span className="sr-only">{name}</span>
    </p>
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

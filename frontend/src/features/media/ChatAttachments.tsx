import { CircleAlertIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef } from "react";
import { cn } from "@/shared/lib/utils";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { Thumbnail, useMediaUploads } from "./MediaPicker";
import type { MediaPurpose } from "./uploadMedia";
import { ANY_ACCEPT } from "./limits";
import { isolate } from "@/shared/lib/bidi";

/**
 * A chat composer's attachments (E58-S04): a paperclip for inside the field, at its left, and a row of thumbnails above
 * it, each with its progress and a remove button. `clear` empties it after sending.
 */
export function useChatAttachments({ purpose = "CHAT_ATTACHMENT", max = 4, onChange }: {
  purpose?: MediaPurpose; max?: number; onChange: (mediaIds: string[], uploading: boolean) => void;
}) {
  const { items, addFiles, remove, retry, clear, full, leftOut } = useMediaUploads({ purpose, onChange, max });
  const failed = items.filter((item) => item.status === "error");
  const input = useRef<HTMLInputElement>(null);

  const button = (
    <>
      <input ref={input} type="file" multiple accept={ANY_ACCEPT} aria-label="Choose files" className="sr-only" tabIndex={-1}
             onChange={(event) => { addFiles(event.target.files); event.target.value = ""; }} />
      <button type="button" aria-label={full ? `Attach files (up to ${max})` : "Attach photos, videos or audio"} disabled={full}
              onClick={() => input.current?.click()}
              className={cn(HIT_AREA_44, "inline-flex size-9 large-text:max-h-[48px] large-text:max-w-[48px] shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50")}>
        <PaperclipIcon aria-hidden="true" className="size-[18px]" />
      </button>
    </>
  );

  const tray = (items.length > 0 || leftOut) && (
    <>
    {leftOut && <p role="status" className="px-1 pb-1 text-xs text-destructive-ink">{leftOut}</p>}
    {items.length > 0 && (
    <ul aria-label="Attachments" className="flex flex-wrap gap-2 px-1 pb-2">
      {items.map((item) => (
        <li key={item.key} className="relative">
          <span className={cn("block overflow-hidden rounded-lg border [&_img]:size-14 [&>span]:size-14", item.status === "error" && "border-destructive")}>
            <Thumbnail item={item} />
          </span>
          {item.status === "uploading" && (
            <span role="progressbar" aria-label={`Uploading ${isolate(item.file.name)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.progress}
                  className="absolute inset-x-1 bottom-1 h-1 overflow-hidden rounded-full bg-background/80">
              <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${item.progress}%` }} />
            </span>
          )}
          {item.status === "error" && <span role="alert" className="sr-only">{item.error}</span>}
          <button type="button" data-file-key={item.key} data-file-action="remove" aria-label={`Remove ${isolate(item.file.name)}`} onClick={() => remove(item.key)}
                  className={cn(HIT_AREA_44, "absolute -top-1.5 -right-1.5 inline-flex size-5 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm hover:text-foreground")}>
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        </li>
      ))}
      {items.filter((i) => i.status === "error").map((failed) => (
        // UP-1, UP-3: each failure in words with the alert icon, and Try again when the upload (not the file) failed
        <li key={`error-${failed.key}`} className="flex basis-full flex-wrap items-center gap-2 text-xs text-destructive-ink">
          <CircleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" /> {failed.error}
          {failed.retry && (
            <button type="button" data-file-key={failed.key} data-file-action="retry" onClick={() => retry(failed.key)} aria-label={`Try again: ${isolate(failed.file.name)}`}
                    className="font-semibold text-link underline-offset-4 hover:underline">Try again</button>
          )}
        </li>
      ))}
    </ul>
    )}
    </>
  );

  /** #963: put focus on the first failed file's Try again (or its Remove), so it can be fixed before sending. */
  function focusFailed() {
    const first = failed[0];
    if (!first) return;
    // by the row's key, not its label: a right-to-left or emoji name carries isolate's marks in the label
    const key = CSS.escape(first.key);
    const target = document.querySelector<HTMLElement>(`[data-file-key="${key}"][data-file-action="retry"]`)
      ?? document.querySelector<HTMLElement>(`[data-file-key="${key}"][data-file-action="remove"]`);
    target?.focus();
  }

  return { button, tray, clear, failed: failed.length, focusFailed };
}

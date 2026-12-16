import { PaperclipIcon } from "lucide-react";
import { type ComponentProps, lazy, Suspense, useMemo, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { ANY_ACCEPT, ANY_HINT, IMAGE_ACCEPT, IMAGE_ONLY, kindOf, PICTURE_HINT } from "./limits";
import type { MediaPicker as RealPicker } from "./MediaPicker";

let load = () => import("./MediaPicker");
/** For tests: how the real picker's code is fetched (a slow or failing load, say). */
export function setPickerImportForTests(next: typeof load) {
  load = next;
}
type Props = Omit<ComponentProps<typeof RealPicker>, "initialFiles">;

/**
 * #1692: the media picker loads on first use, off the first load of the pages that show it (Community's composer,
 * a forum post, an event, a profile). Until then the same button stands in, with its own file input, so the system's
 * file dialog still opens from the press itself (a browser won't open it after a download); the files chosen there go
 * to the real picker as it appears. Pointing at it or focusing it starts the download. If the code can't load, the
 * button stays and the boundary says so.
 * P1692-1: from the choice until the real picker takes over, the owner hears "uploading" (onChange([], true)), so
 * Post waits and a post can't go out without the photos just chosen; "Adding 2 photos…" says so under the button,
 * which is aria-disabled meanwhile, so a second choice can't replace the first. A failed load lets go (onChange([], false)).
 */
export function MediaPicker(props: Props) {
  const [chosen, setChosen] = useState<File[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  // a fresh lazy per attempt: React.lazy keeps a rejection, so a reused one would fail every later choice too
  const Real = useMemo(() => { void attempt; return lazy(() => load().then((m) => ({ default: m.MediaPicker }))); }, [attempt]);
  const input = useRef<HTMLInputElement>(null);
  const picturesOnly = props.picturesOnly ?? IMAGE_ONLY.includes(props.purpose);
  const warm = () => void load().catch(() => { /* the boundary says so when it's needed */ });
  const waiting = chosen !== null;
  const adding = chosen && (chosen.every((file) => kindOf(file) === "image")
    ? `Adding ${chosen.length} ${chosen.length === 1 ? "photo" : "photos"}…` : `Adding ${chosen.length} ${chosen.length === 1 ? "file" : "files"}…`);
  const light = (
    // VS-4, MD-4 (#1758): as MediaPicker, never wider than its place; its button and hint wrap at large text
    <div className="min-w-0 max-w-full space-y-2">
      <input ref={input} type="file" multiple accept={picturesOnly ? IMAGE_ACCEPT : ANY_ACCEPT} aria-label="Choose files" className="sr-only"
             tabIndex={-1} onChange={(event) => {
               const files = Array.from(event.target.files ?? []);
               event.target.value = "";
               if (!files.length) return;
               setChosen(files);
               props.onChange([], true);                                   // P1692-1: the owner holds Post
             }} />
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left"
              aria-disabled={waiting || undefined} onPointerEnter={warm} onFocus={warm}
              onClick={() => { if (!waiting) input.current?.click(); }}>
        <PaperclipIcon aria-hidden="true" />
        <span className={props.compact ? "max-sm:sr-only" : undefined}>{picturesOnly ? "Choose an image" : "Add photos, videos or audio"}</span>
      </Button>
      {!props.compact && <p className="text-xs text-muted-foreground">{picturesOnly ? PICTURE_HINT : ANY_HINT}</p>}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{adding}</p>
    </div>
  );
  if (!chosen) return light;
  return (
    <DeferredBoundary key={attempt} fallback={light} onFailed={() => { setChosen(null); setAttempt((n) => n + 1); props.onChange([], false); }}>
      <Suspense fallback={light}><Real {...props} initialFiles={chosen} /></Suspense>
    </DeferredBoundary>
  );
}

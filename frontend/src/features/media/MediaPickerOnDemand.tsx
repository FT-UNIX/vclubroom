import { PaperclipIcon } from "lucide-react";
import { type ComponentProps, lazy, Suspense, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import { ANY_ACCEPT, ANY_HINT, IMAGE_ACCEPT, IMAGE_ONLY, PICTURE_HINT } from "./limits";
import type { MediaPicker as RealPicker } from "./MediaPicker";

const load = () => import("./MediaPicker");
const Real = lazy(() => load().then((m) => ({ default: m.MediaPicker })));
type Props = Omit<ComponentProps<typeof RealPicker>, "initialFiles">;

/**
 * #1692: the media picker loads on first use, off the first load of the pages that show it (Community's composer,
 * a forum post, an event, a profile). Until then the same button stands in, with its own file input, so the system's
 * file dialog still opens from the press itself (a browser won't open it after a download); the files chosen there go
 * to the real picker as it appears. Pointing at it or focusing it starts the download. If the code can't load, the
 * button stays and the boundary says so.
 */
export function MediaPicker(props: Props) {
  const [chosen, setChosen] = useState<File[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const picturesOnly = props.picturesOnly ?? IMAGE_ONLY.includes(props.purpose);
  const warm = () => void load().catch(() => { /* the boundary says so when it's needed */ });
  const light = (
    <div className="space-y-2">
      <input ref={input} type="file" multiple accept={picturesOnly ? IMAGE_ACCEPT : ANY_ACCEPT} aria-label="Choose files" className="sr-only"
             tabIndex={-1} onChange={(event) => {
               const files = Array.from(event.target.files ?? []);
               event.target.value = "";
               if (files.length) setChosen(files);
             }} />
      <Button type="button" variant="outline" size="sm" onPointerEnter={warm} onFocus={warm} onClick={() => input.current?.click()}>
        <PaperclipIcon aria-hidden="true" />
        <span className={props.compact ? "max-sm:sr-only" : undefined}>{picturesOnly ? "Choose an image" : "Add photos, videos or audio"}</span>
      </Button>
      {!props.compact && <p className="text-xs text-muted-foreground">{picturesOnly ? PICTURE_HINT : ANY_HINT}</p>}
    </div>
  );
  if (!chosen) return light;
  return (
    <DeferredBoundary key={attempt} fallback={light} onFailed={() => { setChosen(null); setAttempt((n) => n + 1); }}>
      <Suspense fallback={light}><Real {...props} initialFiles={chosen} /></Suspense>
    </DeferredBoundary>
  );
}
